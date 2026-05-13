// Kralı Yakala engine tests
//
// Run with:  node krali-yakala-tests.js
//        or  bun krali-yakala-tests.js
//
// Tests cover:
//   - Adjacency (8-connected)
//   - canBeat / pointsFor outcomes
//   - Deduction: no5N propagation, yes5N constraints, crossover, must5, inconsistency
//   - The captured-cell bug regression
//   - 5-trap handling (resolveCardVsCell, applyFlip, applyCapture)
//   - cellValueDistribution: revealed/captured deltas, MUST5/SAFE branches,
//     marginal-count invariants, sums-to-1, board-wide value conservation
//   - Property-based: random ground-truth boards × random flip sequences,
//     verifying SAFE/MUST5/p5 invariants hold against the oracle.

const E = require('./krali-yakala-engine.js');

const W = 5, H = 5;
const STD_COUNTS = {1: 7, 2: 4, 3: 5, 4: 5, 5: 3, 'K': 1};
const STD_HAND = [1,1,1,1,1, 2,2, 3,3, 4, 5, 'K'];

let passed = 0;
let failed = 0;
const failureMsgs = [];

function assert(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    failureMsgs.push(msg);
    console.log('  ❌ ' + msg);
  }
}

function assertNear(a, b, eps, msg) {
  assert(Math.abs(a - b) < eps, `${msg} (got ${a}, expected ${b})`);
}

function test(name, fn) {
  console.log('\n▸ ' + name);
  const startPassed = passed, startFailed = failed;
  try {
    fn();
  } catch (e) {
    failed++;
    failureMsgs.push(`${name}: threw ${e.message}`);
    console.log('  ❌ THREW: ' + e.message);
    console.log(e.stack);
  }
  console.log(`  → ${passed - startPassed} passed, ${failed - startFailed} failed`);
}

function makeState(counts) {
  return E.createState({
    W, H,
    cardCounts: counts || STD_COUNTS,
    handTemplate: STD_HAND,
  });
}

// =====================================================================
// ADJACENCY
// =====================================================================
test('Adjacency: 8-connected corners have 3 neighbors', () => {
  assert(E.getNeighbors(0, W, H).length === 3, 'r1c1 has 3 neighbors');
  assert(E.getNeighbors(4, W, H).length === 3, 'r1c5 has 3 neighbors');
  assert(E.getNeighbors(20, W, H).length === 3, 'r5c1 has 3 neighbors');
  assert(E.getNeighbors(24, W, H).length === 3, 'r5c5 has 3 neighbors');
});

test('Adjacency: edges have 5 neighbors', () => {
  assert(E.getNeighbors(1, W, H).length === 5, 'r1c2 has 5 neighbors');
  assert(E.getNeighbors(5, W, H).length === 5, 'r2c1 has 5 neighbors');
  assert(E.getNeighbors(9, W, H).length === 5, 'r2c5 has 5 neighbors');
  assert(E.getNeighbors(22, W, H).length === 5, 'r5c3 has 5 neighbors');
});

test('Adjacency: interior cells have 8 neighbors', () => {
  for (const idx of [6, 7, 8, 11, 12, 13, 16, 17, 18]) {
    assert(E.getNeighbors(idx, W, H).length === 8,
      `${E.idxToLabel(idx, W)} has 8 neighbors`);
  }
});

test('Adjacency: includes diagonals', () => {
  const n0 = E.getNeighbors(0, W, H);
  assert(n0.includes(1), 'r1c1 → r1c2 (right)');
  assert(n0.includes(5), 'r1c1 → r2c1 (down)');
  assert(n0.includes(6), 'r1c1 → r2c2 (diagonal)');
});

// =====================================================================
// canBeat / pointsFor
// =====================================================================
test('canBeat: numeric outcomes', () => {
  assert(E.canBeat(2, 1) === 'win', '2 vs 1 = win');
  assert(E.canBeat(2, 2) === 'tie', '2 vs 2 = tie');
  assert(E.canBeat(2, 3) === 'lose', '2 vs 3 = lose');
  assert(E.canBeat(5, 4) === 'win', '5 vs 4 = win');
  assert(E.canBeat(5, 5) === 'tie', '5 vs 5 = tie');
});

test('canBeat: K behavior', () => {
  assert(E.canBeat('K', 'K') === 'win-king', 'K vs K = win-king');
  assert(E.canBeat('K', 5) === 'lose', 'K vs 5 = lose');
  assert(E.canBeat(5, 'K') === 'lose', '5 vs K = lose');
  assert(E.canBeat('K', 1) === 'lose', 'K vs 1 = lose (K only catches K)');
  assert(E.canBeat(1, 'K') === 'lose', '1 vs K = lose');
});

test('pointsFor: values', () => {
  assert(E.pointsFor(1) === 10, '1 = 10pts');
  assert(E.pointsFor(2) === 20, '2 = 20pts');
  assert(E.pointsFor(5) === 50, '5 = 50pts');
  assert(E.pointsFor('K') === 100, 'K = 100pts');
});

// =====================================================================
// DEDUCTION — single-reveal cases
// =====================================================================
test('Deduction: no5N at interior cell marks all 8 neighbors SAFE', () => {
  const s = makeState();
  s.board[6].value = 1;
  s.board[6].state = 'revealed';
  s.board[6].has5N = false;
  const r = E.runDeductions(s);
  assert(r.warning === null, 'No warnings');
  for (const n of E.getNeighbors(6, W, H)) {
    assert(s.board[n].safe === true,
      `${E.idxToLabel(n, W)} marked SAFE`);
    assert(s.board[n].p5 === 0, `${E.idxToLabel(n, W)} p5 = 0`);
  }
});

test('Deduction: no5N at CAPTURED cell still propagates (regression — user-reported bug)', () => {
  const s = makeState();
  s.board[15].value = 1;
  s.board[15].state = 'captured';
  s.board[15].has5N = false;
  const r = E.runDeductions(s);
  assert(r.warning === null, 'No warnings');
  for (const n of [10, 11, 16, 20, 21]) {
    assert(s.board[n].safe === true,
      `${E.idxToLabel(n, W)} marked SAFE (captured-cell propagation)`);
    assert(s.board[n].p5 === 0, `${E.idxToLabel(n, W)} p5 = 0`);
  }
});

test('Deduction: no5N at corner marks 3 neighbors SAFE', () => {
  const s = makeState();
  s.board[0].value = 2;
  s.board[0].state = 'revealed';
  s.board[0].has5N = false;
  E.runDeductions(s);
  for (const n of [1, 5, 6]) {
    assert(s.board[n].safe === true,
      `corner-neighbor ${E.idxToLabel(n, W)} SAFE`);
  }
});

test('Deduction: yes5N creates constraint group with elevated p5', () => {
  const s = makeState();
  s.board[0].value = 2;
  s.board[0].state = 'revealed';
  s.board[0].has5N = true;
  E.runDeductions(s);
  for (const n of [1, 5, 6]) {
    assert(s.board[n].safe === false,
      `${E.idxToLabel(n, W)} not marked SAFE`);
    assert(s.board[n].p5 > 0,
      `${E.idxToLabel(n, W)} has elevated p5`);
  }
  const constraintAvg = (s.board[1].p5 + s.board[5].p5 + s.board[6].p5) / 3;
  const farCellAvg = (s.board[10].p5 + s.board[14].p5 + s.board[20].p5 + s.board[24].p5) / 4;
  assert(constraintAvg > farCellAvg,
    `constraint-group avg p5 (${constraintAvg.toFixed(3)}) > far-cell avg (${farCellAvg.toFixed(3)})`);
});

test('Deduction: yes5N with one face-down neighbor → MUST5', () => {
  const s = makeState();
  s.board[0].value = 2; s.board[0].state = 'revealed'; s.board[0].has5N = true;
  s.board[1].value = 2; s.board[1].state = 'revealed'; s.board[1].has5N = null;
  s.board[5].value = 2; s.board[5].state = 'revealed'; s.board[5].has5N = null;
  E.runDeductions(s);
  assert(s.board[6].must5 === true,
    `r2c2 is MUST5 (only remaining candidate for r1c1's constraint)`);
  assert(s.board[6].p5 === 1, `r2c2 p5 = 1`);
});

test('Deduction: crossover narrows two yes5N constraints', () => {
  const counts = {1: 10, 2: 6, 3: 4, 4: 4, 5: 1, 'K': 0};
  const s = makeState(counts);
  s.board[0].value = 2; s.board[0].state = 'revealed'; s.board[0].has5N = true;
  s.board[2].value = 2; s.board[2].state = 'revealed'; s.board[2].has5N = true;
  E.runDeductions(s);
  assertNear(s.board[1].p5, 0.5, 0.001, 'r1c2 p5 ≈ 0.5');
  assertNear(s.board[6].p5, 0.5, 0.001, 'r2c2 p5 ≈ 0.5');
  assert(s.board[5].p5 === 0, 'r2c1 p5 = 0 (not in intersection)');
  assert(s.board[3].p5 === 0, 'r1c4 p5 = 0 (not in intersection)');
  assert(s.board[7].p5 === 0, 'r2c3 p5 = 0 (not in intersection)');
  assert(s.board[8].p5 === 0, 'r2c4 p5 = 0 (not in intersection)');
});

test('Deduction: yes5N satisfied by known 5 allows other neighbors SAFE', () => {
  const s = makeState();
  s.board[0].value = 2; s.board[0].state = 'revealed'; s.board[0].has5N = true;
  s.board[1].value = 5; s.board[1].state = 'captured';
  E.runDeductions(s);
  assert(s.board[5].must5 === false, 'r2c1 not forced to 5');
  assert(s.board[6].must5 === false, 'r2c2 not forced to 5');
});

test('Deduction: inconsistency — no5N next to known 5 → 0 placements', () => {
  const s = makeState();
  s.board[6].value = 3;
  s.board[6].state = 'revealed';
  s.board[6].has5N = false;
  s.board[0].value = 5;
  s.board[0].state = 'captured';
  const r = E.runDeductions(s);
  assert(r.validPlacements === 0, '0 valid placements');
  assert(r.warning !== null && r.warning.includes('Inconsistency'),
    'warning issued');
});

test('Deduction: global count — all unknowns must be 5 if count matches', () => {
  const c = {1: 7, 2: 4, 3: 5, 4: 5, 5: 3, 'K': 1};
  const s = makeState(c);
  const fillValues = [1,1,1,1,1,1,1, 2,2,2,2, 3,3,3,3,3, 4,4,4,4,4, 'K'];
  for (let i = 0; i < 22; i++) {
    s.board[i].state = 'captured';
    s.board[i].value = fillValues[i];
    s.board[i].has5N = null;
  }
  E.runDeductions(s);
  assert(s.board[22].must5 === true, 'r5c3 must be a 5 (global count)');
  assert(s.board[23].must5 === true, 'r5c4 must be a 5');
  assert(s.board[24].must5 === true, 'r5c5 must be a 5');
});

test('Deduction: zero hidden 5s → all unknowns SAFE', () => {
  const s = makeState();
  s.board[0].value = 5; s.board[0].state = 'captured'; s.board[0].has5N = null;
  s.board[12].value = 5; s.board[12].state = 'captured'; s.board[12].has5N = null;
  s.board[24].value = 5; s.board[24].state = 'captured'; s.board[24].has5N = null;
  E.runDeductions(s);
  for (let i = 0; i < 25; i++) {
    if (s.board[i].state === 'unknown') {
      assert(s.board[i].safe === true, `${E.idxToLabel(i, W)} safe (no hidden 5s)`);
      assert(s.board[i].p5 === 0, `${E.idxToLabel(i, W)} p5 = 0`);
      assert(s.board[i].trapRisk === 0, `${E.idxToLabel(i, W)} trapRisk = 0`);
    }
  }
});

// =====================================================================
// 5-TRAP HANDLING
// =====================================================================
test('5-trap (reference rule): trap → 0 points, 5 consumed, cell NOT captured', () => {
  const s = makeState();
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  const r = E.applyFlip(s, 12, 4, true, /*trapTriggered*/true);
  assert(r.outcome === '5-trap', `outcome is 5-trap (got ${r.outcome})`);
  assert(s.score === 0, `NO points awarded — trap negates win (got ${s.score})`);
  assert(s.hand[10].used === true, `5 hand card consumed by trap`);
  assert(s.board[12].state === 'revealed', `cell stays REVEALED, not captured`);
  assert(s.board[12].value === 4, `cell value recorded as 4`);
  assert(s.trappedFives === 1, `trappedFives incremented`);
  assert(s.board[12].trappedAdj === true, `cell marked trappedAdj`);
});

test('5-trap: WIN with trap=false → normal win, chain continues, no 5 consumed', () => {
  const s = makeState();
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  const r = E.applyFlip(s, 12, 4, true, /*trapTriggered*/false);
  assert(r.outcome === 'win', `outcome is win (got ${r.outcome})`);
  assert(s.score === 40, `+40 from win`);
  assert(s.hand[10].used === false, `5 still active (chain continues)`);
  assert(s.trappedFives === 0, `no trap recorded`);
});

test('5-trap: deduction decrements remaining hidden 5 count after trap', () => {
  const s = makeState();
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  assert(E.unknownCountOfValue(s, 5) === 3, `3 hidden 5s initially`);
  E.applyFlip(s, 12, 4, true, true);
  assert(E.unknownCountOfValue(s, 5) === 2, `2 hidden 5s after trap (got ${E.unknownCountOfValue(s, 5)})`);
});

test('5-trap: tie on 5 vs 5 is normal tie, no trap handling', () => {
  const s = makeState();
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  const r = E.applyFlip(s, 12, 5, true, false);
  assert(r.outcome === 'tie', `outcome is tie`);
  assert(s.score === 50, `+50 from tie`);
  assert(s.trappedFives === 0, `no trap recorded`);
});

test('5-trap: applyCapture also fires trap on face-up cell (no points, cell stays face-up)', () => {
  const s = makeState();
  s.board[12].value = 4;
  s.board[12].state = 'revealed';
  s.board[12].has5N = true;
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  const r = E.applyCapture(s, 12, /*trapTriggered*/true);
  assert(r.outcome === '5-trap', `face-up capture outcome 5-trap (got ${r.outcome})`);
  assert(s.score === 0, `NO points awarded`);
  assert(s.board[12].state === 'revealed', `cell stays REVEALED (not captured)`);
  assert(s.hand[10].used === true, `5 consumed by trap`);
  assert(s.trappedFives === 1, `trappedFives incremented`);
});

test('5-trap: trap satisfies constraint, future deductions consistent', () => {
  const s = makeState();
  for (let i = 0; i < 10; i++) s.hand[i].used = true;
  s.activeIdx = 10;
  E.applyFlip(s, 12, 4, true, true);
  const result = E.runDeductions(s);
  assert(result.warning === null, `no warning after trap`);
  const neighbors = E.getNeighbors(12, W, H);
  for (const n of neighbors) {
    if (s.board[n].state === 'unknown') {
      assert(!s.board[n].must5, `${E.idxToLabel(n, W)} not forced to be 5 (constraint already satisfied)`);
    }
  }
});

test('5-trap: trapRisk computed for face-up cells too', () => {
  const s = makeState();
  s.board[12].value = 4;
  s.board[12].state = 'revealed';
  s.board[12].has5N = null;
  E.runDeductions(s);
  assert(s.board[12].trapRisk !== null, `face-up cell has trapRisk computed (got ${s.board[12].trapRisk})`);
  assert(s.board[12].trapRisk > 0, `trapRisk > 0 since hidden 5s could be adjacent`);
});

// =====================================================================
// CELL VALUE DISTRIBUTION
// =====================================================================
test('cellValueDistribution: revealed cell returns delta on its value', () => {
  const s = makeState();
  s.board[12].value = 3;
  s.board[12].state = 'revealed';
  s.board[12].has5N = false;
  E.runDeductions(s);
  const d = E.cellValueDistribution(s, 12);
  assert(d[3] === 1, `revealed 3: dist[3] = 1`);
  for (const v of [1, 2, 4, 5, 'K']) {
    assert(d[v] === 0, `revealed 3: dist[${v}] = 0`);
  }
});

test('cellValueDistribution: captured cell returns delta on its value', () => {
  const s = makeState();
  s.board[7].value = 'K';
  s.board[7].state = 'captured';
  E.runDeductions(s);
  const d = E.cellValueDistribution(s, 7);
  assert(d['K'] === 1, `captured K: dist[K] = 1`);
  for (const v of [1, 2, 3, 4, 5]) {
    assert(d[v] === 0, `captured K: dist[${v}] = 0`);
  }
});

test('cellValueDistribution: initial empty state → marginal over counts', () => {
  // Fresh board, no flips. P(5) = 3/25 uniformly (uniform CSP). For non-5:
  // P(v | not 5) = count[v] / 22, P(v) = count[v] / 22 * 22/25 = count[v] / 25.
  const s = makeState();
  E.runDeductions(s);
  for (let i = 0; i < 25; i++) {
    const d = E.cellValueDistribution(s, i);
    assertNear(d[1], 7/25, 1e-9, `cell ${i}: P(1) = 7/25`);
    assertNear(d[2], 4/25, 1e-9, `cell ${i}: P(2) = 4/25`);
    assertNear(d[3], 5/25, 1e-9, `cell ${i}: P(3) = 5/25`);
    assertNear(d[4], 5/25, 1e-9, `cell ${i}: P(4) = 5/25`);
    assertNear(d[5], 3/25, 1e-9, `cell ${i}: P(5) = 3/25`);
    assertNear(d['K'], 1/25, 1e-9, `cell ${i}: P(K) = 1/25`);
  }
});

test('cellValueDistribution: MUST5 cell → {5: 1, rest: 0}', () => {
  const s = makeState();
  s.board[0].value = 2; s.board[0].state = 'revealed'; s.board[0].has5N = true;
  s.board[1].value = 2; s.board[1].state = 'revealed'; s.board[1].has5N = null;
  s.board[5].value = 2; s.board[5].state = 'revealed'; s.board[5].has5N = null;
  E.runDeductions(s);
  // r2c2 (idx 6) is MUST5
  const d = E.cellValueDistribution(s, 6);
  assert(d[5] === 1, `MUST5: dist[5] = 1`);
  for (const v of [1, 2, 3, 4, 'K']) {
    assert(d[v] === 0, `MUST5: dist[${v}] = 0`);
  }
});

test('cellValueDistribution: SAFE cell → P(5)=0, non-5 marginal', () => {
  const s = makeState();
  // Reveal r2c2 = 1 with no5N. All its 8 neighbors are SAFE.
  s.board[6].value = 1;
  s.board[6].state = 'revealed';
  s.board[6].has5N = false;
  E.runDeductions(s);
  // r1c1 (idx 0) is SAFE.
  const d = E.cellValueDistribution(s, 0);
  assert(d[5] === 0, `SAFE: dist[5] = 0`);
  // Non-5 mass = 1, distributed over remaining non-5 cards.
  // After revealing one 1, remaining: 1×6, 2×4, 3×5, 4×5, K×1 = 21 non-5 cards.
  assertNear(d[1], 6/21, 1e-9, `SAFE: P(1) = 6/21`);
  assertNear(d[2], 4/21, 1e-9, `SAFE: P(2) = 4/21`);
  assertNear(d[3], 5/21, 1e-9, `SAFE: P(3) = 5/21`);
  assertNear(d[4], 5/21, 1e-9, `SAFE: P(4) = 5/21`);
  assertNear(d['K'], 1/21, 1e-9, `SAFE: P(K) = 1/21`);
});

test('cellValueDistribution: sums to 1 for every face-down cell across many states', () => {
  const NUM_TRIALS = 50;
  let violations = 0;
  for (let trial = 0; trial < NUM_TRIALS; trial++) {
    const rng = E.makeRng(trial + 7);
    const gt = E.generateRandomGroundTruth(W, H, STD_COUNTS, rng);
    const s = makeState();
    // Flip 0..15 random cells from the ground truth
    const flips = Math.floor(rng() * 16);
    const order = Array.from({length: 25}, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let f = 0; f < flips; f++) {
      const idx = order[f];
      const v = gt[idx];
      const has5N = E.computeHas5N(gt, idx, W, H);
      s.board[idx].value = v;
      s.board[idx].state = 'revealed';
      s.board[idx].has5N = has5N;
    }
    E.runDeductions(s);
    for (let i = 0; i < 25; i++) {
      if (s.board[i].state !== 'unknown') continue;
      const d = E.cellValueDistribution(s, i);
      const sum = d[1] + d[2] + d[3] + d[4] + d[5] + d['K'];
      if (Math.abs(sum - 1) > 1e-9) {
        violations++;
        console.log(`  trial ${trial} cell ${i}: sum = ${sum}`);
      }
    }
  }
  assert(violations === 0, `${violations} cells with sum != 1 across ${NUM_TRIALS} trials`);
});

test('cellValueDistribution: board-wide sum of dist[v] equals remaining hidden count of v', () => {
  // For every value v, summing P(cell=v) over all face-down cells should equal
  // the number of cards of value v still hidden.
  const NUM_TRIALS = 50;
  let violations = 0;
  for (let trial = 0; trial < NUM_TRIALS; trial++) {
    const rng = E.makeRng(trial + 200);
    const gt = E.generateRandomGroundTruth(W, H, STD_COUNTS, rng);
    const s = makeState();
    const flips = Math.floor(rng() * 18);
    const order = Array.from({length: 25}, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let f = 0; f < flips; f++) {
      const idx = order[f];
      const v = gt[idx];
      const has5N = E.computeHas5N(gt, idx, W, H);
      s.board[idx].value = v;
      s.board[idx].state = 'revealed';
      s.board[idx].has5N = has5N;
    }
    E.runDeductions(s);
    const sums = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 'K': 0};
    for (let i = 0; i < 25; i++) {
      if (s.board[i].state !== 'unknown') continue;
      const d = E.cellValueDistribution(s, i);
      for (const v of [1, 2, 3, 4, 5, 'K']) sums[v] += d[v];
    }
    for (const v of [1, 2, 3, 4, 5, 'K']) {
      const expected = E.unknownCountOfValue(s, v);
      if (Math.abs(sums[v] - expected) > 1e-7) {
        violations++;
        console.log(`  trial ${trial} value ${v}: sum = ${sums[v].toFixed(4)}, expected ${expected}`);
      }
    }
  }
  assert(violations === 0, `${violations} board-wide value-conservation violations across ${NUM_TRIALS} trials`);
});

test('cellValueDistribution: zero hidden 5s left → P(5) = 0 everywhere', () => {
  const s = makeState();
  s.board[0].value = 5; s.board[0].state = 'captured';
  s.board[12].value = 5; s.board[12].state = 'captured';
  s.board[24].value = 5; s.board[24].state = 'captured';
  E.runDeductions(s);
  for (let i = 0; i < 25; i++) {
    if (s.board[i].state !== 'unknown') continue;
    const d = E.cellValueDistribution(s, i);
    assert(d[5] === 0, `${E.idxToLabel(i, W)}: P(5) = 0`);
    const sum = d[1] + d[2] + d[3] + d[4] + d['K'];
    assertNear(sum, 1, 1e-9, `${E.idxToLabel(i, W)}: non-5 mass sums to 1`);
  }
});

// =====================================================================
// PROPERTY-BASED — random ground truth × random flip orders
// =====================================================================
test('Property: deduction invariants hold over random boards', () => {
  const NUM_TRIALS = 100;
  const FLIPS_PER_TRIAL = 12;
  let totalChecks = 0;
  let violations = 0;
  const violationDetails = [];

  for (let trial = 0; trial < NUM_TRIALS; trial++) {
    const rng = E.makeRng(trial + 1);
    const groundTruth = E.generateRandomGroundTruth(W, H, STD_COUNTS, rng);
    const s = makeState();

    const order = Array.from({length: 25}, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    for (let f = 0; f < FLIPS_PER_TRIAL; f++) {
      const idx = order[f];
      if (s.board[idx].state !== 'unknown') continue;
      const v = groundTruth[idx];
      const has5N = E.computeHas5N(groundTruth, idx, W, H);
      s.board[idx].value = v;
      s.board[idx].state = 'revealed';
      s.board[idx].has5N = has5N;
      const r = E.runDeductions(s);
      if (r.warning) {
        violations++;
        violationDetails.push(`Trial ${trial} flip ${f}: unexpected warning: ${r.warning}`);
        continue;
      }

      for (let i = 0; i < 25; i++) {
        if (s.board[i].state === 'unknown' && s.board[i].safe) {
          totalChecks++;
          if (groundTruth[i] === 5) {
            violations++;
            violationDetails.push(`Trial ${trial} flip ${f}: ${E.idxToLabel(i, W)} marked SAFE but ground truth is 5`);
          }
        }
      }
      for (let i = 0; i < 25; i++) {
        if (s.board[i].state === 'unknown' && s.board[i].must5) {
          totalChecks++;
          if (groundTruth[i] !== 5) {
            violations++;
            violationDetails.push(`Trial ${trial} flip ${f}: ${E.idxToLabel(i, W)} marked MUST5 but ground truth is ${groundTruth[i]}`);
          }
        }
      }
      const unknowns = s.board.filter(c => c.state === 'unknown');
      const sumP5 = unknowns.reduce((acc, c) => acc + (c.p5 || 0), 0);
      const remFives = E.unknownCountOfValue(s, 5);
      if (Math.abs(sumP5 - remFives) > 0.0001) {
        violations++;
        violationDetails.push(`Trial ${trial} flip ${f}: sum(p5)=${sumP5.toFixed(4)} but remFives=${remFives}`);
      }
      for (const c of unknowns) {
        if (c.p5 !== null && (c.p5 < 0 || c.p5 > 1)) {
          violations++;
          violationDetails.push(`Trial ${trial} flip ${f}: invalid p5 ${c.p5}`);
        }
      }
    }
  }

  if (violations === 0) {
    passed++;
    console.log(`  ✓ ${NUM_TRIALS} trials × ${FLIPS_PER_TRIAL} flips, all invariants held (${totalChecks} safe/must5 checks)`);
  } else {
    failed++;
    failureMsgs.push(`Property test: ${violations} violations`);
    console.log(`  ❌ ${violations} violations across ${NUM_TRIALS} trials`);
    for (const d of violationDetails.slice(0, 10)) console.log(`     ${d}`);
    if (violationDetails.length > 10) console.log(`     ... and ${violationDetails.length - 10} more`);
  }
});

// =====================================================================
// REPORT
// =====================================================================
console.log('\n' + '='.repeat(60));
console.log(`TOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const f of failureMsgs) console.log('  - ' + f);
  process.exit(1);
} else {
  console.log('All tests passed.');
}
