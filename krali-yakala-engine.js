// Kralı Yakala — deduction + value-distribution engine
// Universal module — works in browser <script> and Node require / Bun.
//
// Exports `KraliYakalaEngine` (browser) or `module.exports` (Node).
//
// The engine does NOT recommend moves. It exposes two computations:
//
//   1. runDeductions(state)
//        Enumerates every 5-placement consistent with current has5N constraints.
//        Sets p5 / safe / must5 / trapRisk on each cell. Pure CSP.
//
//   2. cellValueDistribution(state, cellIdx)
//        Returns P(cell = v) for v in {1,2,3,4,5,K}, conditioned on the deduction
//        state. P(5) comes from the CSP; P(non-5 | not-5) is the remaining-count
//        marginal over hidden non-5 cards.
//
// Plus the state/action layer (applyFlip / applyCapture) the UI needs to log moves.
// The player reads the numbers and decides — the tool computes, it does not choose.

(function(globalScope) {
  'use strict';

  const VERSION = 'v9-distribution-only';

  // ============ Pure helpers ============

  function getNeighbors(idx, W, H) {
    // 8-connected adjacency (cardinals + diagonals)
    const r = Math.floor(idx / W);
    const c = idx % W;
    const out = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < H && nc >= 0 && nc < W) {
          out.push(nr * W + nc);
        }
      }
    }
    return out;
  }

  function canBeat(h, b) {
    if (h === 'K' && b === 'K') return 'win-king';
    if (h === 'K' || b === 'K') return 'lose';
    if (h > b) return 'win';
    if (h === b) return 'tie';
    return 'lose';
  }

  function pointsFor(v) { return v === 'K' ? 100 : v * 10; }

  function idxToLabel(idx, W) {
    return `r${Math.floor(idx/W)+1}c${idx%W+1}`;
  }

  // ============ State factories ============

  function createCell() {
    return {
      state: 'unknown',        // 'unknown' | 'revealed' | 'captured'
      value: null,             // 1..5 | 'K'
      has5N: null,             // boolean (set on flip)
      p5: null,                // probability of being a 5 (from CSP)
      pK: null,                // probability of being a K (uniform marginal)
      safe: false,             // p5 === 0
      must5: false,            // p5 === 1
      trapRisk: null,          // P(any face-down neighbor is a hidden 5)
      trappedAdj: false,       // this cell's has5N=true was satisfied by a trap-captured 5
    };
  }

  function createState({W, H, cardCounts, handTemplate}) {
    const total = W * H;
    return {
      W, H,
      cardCounts: Object.assign({}, cardCounts),
      board: Array.from({length: total}, createCell),
      hand: handTemplate.map(v => ({value: v, used: false})),
      activeIdx: 0,
      score: 0,
      gameOver: false,
      endReason: null,         // 'king_capture' | 'hand_exhausted' | null
      awardedRows: new Set(),
      trappedFives: 0,         // count of hidden 5s removed by 5-traps (position unknown)
    };
  }

  function unknownCountOfValue(state, v) {
    const total = state.cardCounts[v] || 0;
    const visible = state.board.filter(c => c.value === v && c.state !== 'unknown').length;
    let count = Math.max(0, total - visible);
    if (v === 5) count -= (state.trappedFives || 0);
    return Math.max(0, count);
  }

  // ============ Deduction engine (brute-force CSP enumeration) ============

  function runDeductions(state) {
    const {board, W, H} = state;
    const total = W * H;

    for (const c of board) {
      c.safe = false;
      c.must5 = false;
      c.p5 = null;
      c.pK = null;
      c.trapRisk = null;
    }

    const unknownIdx = [];
    for (let i = 0; i < total; i++) {
      if (board[i].state === 'unknown') unknownIdx.push(i);
    }
    if (unknownIdx.length === 0) {
      return { validPlacements: 0, warning: null };
    }

    const remFives = unknownCountOfValue(state, 5);
    const remKings = unknownCountOfValue(state, 'K');

    if (remFives > unknownIdx.length) {
      return {
        validPlacements: 0,
        warning: `Inconsistency: ${remFives} hidden 5s but only ${unknownIdx.length} unknowns.`,
      };
    }
    if (remFives === 0) {
      for (const i of unknownIdx) {
        board[i].safe = true;
        board[i].p5 = 0;
      }
      for (let i = 0; i < total; i++) {
        if (board[i].state !== 'captured') board[i].trapRisk = 0;
      }
      if (remKings > 0) {
        const pK = remKings / unknownIdx.length;
        for (const i of unknownIdx) board[i].pK = pK;
      } else {
        for (const i of unknownIdx) board[i].pK = 0;
      }
      return { validPlacements: 1, warning: null };
    }

    // Build has5N constraints from non-unknown cells.
    // Critical: cells in state 'captured' also contribute — has5N is permanent once set.
    const constraints = [];
    for (let i = 0; i < total; i++) {
      const cell = board[i];
      if (cell.state === 'unknown') continue;
      if (cell.has5N === null) continue;
      const neighbors = getNeighbors(i, W, H);
      const fdNeighbors = neighbors.filter(n => board[n].state === 'unknown');
      // knownFiveAdj: a revealed/captured 5 is adjacent, OR this cell's has5N=true
      // was satisfied by a 5-trap (the consumed 5's position is unknown but the
      // constraint is permanently satisfied).
      const knownFiveAdj = cell.trappedAdj || neighbors.some(n =>
        board[n].state !== 'unknown' && board[n].value === 5
      );
      constraints.push({
        idx: i,
        has5N: cell.has5N,
        fdSet: new Set(fdNeighbors),
        knownFiveAdj,
      });
    }

    for (const con of constraints) {
      if (con.has5N === false && con.knownFiveAdj) {
        return {
          validPlacements: 0,
          warning: `Inconsistency at ${idxToLabel(con.idx, W)}: marked no-5-neighbor but a known 5 is adjacent.`,
        };
      }
    }

    const validPlacements = [];
    const current = [];
    const N = unknownIdx.length;
    const K = remFives;

    function isValid(placement) {
      for (const con of constraints) {
        let satisfied = false;
        if (con.knownFiveAdj) {
          satisfied = true;
        } else {
          for (const fd of con.fdSet) {
            if (placement.has(fd)) { satisfied = true; break; }
          }
        }
        if (con.has5N === true && !satisfied) return false;
        if (con.has5N === false && satisfied) return false;
      }
      return true;
    }

    function enumerate(startIdx) {
      if (current.length === K) {
        const placement = new Set(current);
        if (isValid(placement)) validPlacements.push(placement);
        return;
      }
      for (let i = startIdx; i < N; i++) {
        if (N - i < K - current.length) break;
        current.push(unknownIdx[i]);
        enumerate(i + 1);
        current.pop();
      }
    }
    enumerate(0);

    if (validPlacements.length === 0) {
      return {
        validPlacements: 0,
        warning: `No valid 5 placement satisfies all constraints.`,
      };
    }

    for (const i of unknownIdx) {
      let count = 0;
      for (const p of validPlacements) if (p.has(i)) count++;
      board[i].p5 = count / validPlacements.length;
      if (board[i].p5 === 0) board[i].safe = true;
      else if (board[i].p5 === 1) board[i].must5 = true;
    }

    if (remKings > 0) {
      const kCandidates = unknownIdx.filter(i => !board[i].must5);
      const pK = kCandidates.length > 0 ? remKings / kCandidates.length : 0;
      for (const i of unknownIdx) {
        board[i].pK = board[i].must5 ? 0 : pK;
      }
    } else {
      for (const i of unknownIdx) board[i].pK = 0;
    }

    // Trap risk per cell (face-down or face-up — both can trigger the 5-trap when
    // played on with a 5). Probability that any current face-down neighbor is a hidden 5.
    for (let i = 0; i < total; i++) {
      const cell = board[i];
      if (cell.state === 'captured') { cell.trapRisk = null; continue; }
      const neighbors = getNeighbors(i, W, H);
      let trapCount = 0;
      for (const p of validPlacements) {
        for (const n of neighbors) {
          if (p.has(n)) { trapCount++; break; }
        }
      }
      cell.trapRisk = trapCount / validPlacements.length;
    }

    return { validPlacements: validPlacements.length, warning: null };
  }

  // Standalone placement enumerator. Does not mutate state.
  function enumerateValidPlacements(state) {
    const total = state.W * state.H;
    const unknownIdx = [];
    for (let i = 0; i < total; i++) {
      if (state.board[i].state === 'unknown') unknownIdx.push(i);
    }
    const remFives = unknownCountOfValue(state, 5);
    if (remFives === 0) return [new Set()];
    if (remFives > unknownIdx.length) return [];

    const constraints = [];
    for (let i = 0; i < total; i++) {
      const cell = state.board[i];
      if (cell.state === 'unknown') continue;
      if (cell.has5N === null) continue;
      const neighbors = getNeighbors(i, state.W, state.H);
      const fdNeighbors = neighbors.filter(n => state.board[n].state === 'unknown');
      const knownFiveAdj = cell.trappedAdj || neighbors.some(n =>
        state.board[n].state !== 'unknown' && state.board[n].value === 5
      );
      if (cell.has5N === false && knownFiveAdj) return [];
      constraints.push({ has5N: cell.has5N, fdSet: new Set(fdNeighbors), knownFiveAdj });
    }

    const valid = [];
    const cur = [];
    const N = unknownIdx.length;
    const K = remFives;
    function rec(start) {
      if (cur.length === K) {
        const p = new Set(cur);
        for (const con of constraints) {
          let sat = con.knownFiveAdj;
          if (!sat) {
            for (const fd of con.fdSet) if (p.has(fd)) { sat = true; break; }
          }
          if (con.has5N === true && !sat) return;
          if (con.has5N === false && sat) return;
        }
        valid.push(p);
        return;
      }
      for (let i = start; i < N; i++) {
        if (N - i < K - cur.length) break;
        cur.push(unknownIdx[i]);
        rec(i + 1);
        cur.pop();
      }
    }
    rec(0);
    return valid;
  }

  // ============ Value distribution ============
  //
  // For a face-down cell, returns {1: p, 2: p, 3: p, 4: p, 5: p, K: p}.
  //
  // P(5) = cell.p5 from the CSP enumerator (must call runDeductions first).
  // For non-5 values, conditional on cell != 5 the distribution is uniform over the
  // multiset of remaining hidden non-5 cards:
  //
  //   P(cell = v | cell != 5) = remaining_count[v] / total_remaining_non_5
  //   P(cell = v)             = P(cell = v | cell != 5) × (1 - P(cell = 5))
  //
  // For revealed/captured cells the distribution is a delta on cell.value.

  function cellValueDistribution(state, cellIdx) {
    const cell = state.board[cellIdx];
    const dist = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 'K': 0};

    if (cell.state !== 'unknown') {
      if (cell.value !== null && dist.hasOwnProperty(cell.value)) {
        dist[cell.value] = 1;
      }
      return dist;
    }

    const p5 = cell.p5 == null ? 0 : cell.p5;
    dist[5] = p5;
    if (p5 >= 1) return dist;

    let totalNon5 = 0;
    const remCounts = {};
    for (const v of [1, 2, 3, 4, 'K']) {
      const totalv = state.cardCounts[v] || 0;
      const visible = state.board.filter(c => c.value === v && c.state !== 'unknown').length;
      const rem = Math.max(0, totalv - visible);
      remCounts[v] = rem;
      totalNon5 += rem;
    }

    if (totalNon5 > 0) {
      const non5Mass = 1 - p5;
      for (const v of [1, 2, 3, 4, 'K']) {
        dist[v] = remCounts[v] / totalNon5 * non5Mass;
      }
    }

    return dist;
  }

  // ============ Action application ============
  //
  //   applyFlip(state, idx, value, has5N, trapTriggered)  — for face-down cells
  //   applyCapture(state, idx, trapTriggered)             — for face-up cells
  //
  // trapTriggered is USER-REPORTED — the player sees on screen whether their 5 was
  // captured by a hidden adjacent 5. Trap fires whenever the comparison would have
  // been a 5-vs-{1,2,3,4} WIN. On trap: 0 points, 5 consumed, cell stays revealed,
  // one hidden 5 removed.

  function resolveCardVsCell(state, cell, trapTriggered) {
    const ac = state.hand[state.activeIdx];
    const out = canBeat(ac.value, cell.value);

    if (out === 'win' && ac.value === 5 && trapTriggered) {
      cell.trappedAdj = true;
      state.trappedFives = (state.trappedFives || 0) + 1;
      ac.used = true;
      advanceActive(state);
      if (state.hand.every(c => c.used)) {
        state.gameOver = true;
        if (!state.endReason) state.endReason = 'hand_exhausted';
      }
      const bonusRows = checkRowBonus(state);
      return { outcome: '5-trap', trap: true, bonusRows };
    }

    if (out === 'win-king') {
      state.score += 100;
      cell.state = 'captured';
      ac.used = true;
      state.gameOver = true;
      state.endReason = 'king_capture';
      const bonusRows = checkRowBonus(state);
      return { outcome: 'win-king', trap: false, bonusRows };
    }

    if (out === 'win') {
      state.score += pointsFor(cell.value);
      cell.state = 'captured';
    } else if (out === 'tie') {
      state.score += pointsFor(cell.value);
      cell.state = 'captured';
      ac.used = true;
      advanceActive(state);
    } else {
      if (cell.state === 'unknown') cell.state = 'revealed';
      ac.used = true;
      advanceActive(state);
    }

    if (state.hand.every(c => c.used)) {
      state.gameOver = true;
      if (!state.endReason) state.endReason = 'hand_exhausted';
    }
    const bonusRows = checkRowBonus(state);
    return { outcome: out, trap: false, bonusRows };
  }

  function applyFlip(state, idx, value, has5N, trapTriggered) {
    const cell = state.board[idx];
    if (cell.state !== 'unknown') throw new Error(`Cell ${idxToLabel(idx, state.W)} is not face-down`);
    cell.value = value;
    cell.state = 'revealed';
    cell.has5N = has5N;
    return resolveCardVsCell(state, cell, trapTriggered === true);
  }

  function applyCapture(state, idx, trapTriggered) {
    const cell = state.board[idx];
    if (cell.state !== 'revealed') throw new Error(`Cell ${idxToLabel(idx, state.W)} is not face-up`);
    return resolveCardVsCell(state, cell, trapTriggered === true);
  }

  function checkRowBonus(state) {
    const bonus = [];
    for (let r = 0; r < state.H; r++) {
      if (state.awardedRows.has(r)) continue;
      let allKnown = true;
      for (let c = 0; c < state.W; c++) {
        if (state.board[r * state.W + c].state === 'unknown') { allKnown = false; break; }
      }
      if (allKnown) {
        state.awardedRows.add(r);
        state.score += 10;
        bonus.push(r);
      }
    }
    return bonus;
  }

  function advanceActive(state) {
    for (let i = 0; i < state.hand.length; i++) {
      if (!state.hand[i].used) { state.activeIdx = i; return; }
    }
    state.activeIdx = -1;
  }

  // ============ Test helpers ============

  function makeRng(seed) {
    let s = seed >>> 0;
    return function() {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function generateRandomGroundTruth(W, H, cardCounts, rng) {
    rng = rng || Math.random;
    const total = W * H;
    const cards = [];
    for (const v of Object.keys(cardCounts)) {
      const value = v === 'K' ? 'K' : parseInt(v);
      const count = cardCounts[v] || 0;
      for (let i = 0; i < count; i++) cards.push(value);
    }
    if (cards.length !== total) {
      throw new Error(`Card counts sum to ${cards.length}, expected ${total}`);
    }
    for (let i = cards.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    return cards;
  }

  function computeHas5N(groundTruth, idx, W, H) {
    return getNeighbors(idx, W, H).some(n => groundTruth[n] === 5);
  }

  // ============ Exports ============

  const exports = {
    VERSION,
    getNeighbors,
    canBeat,
    pointsFor,
    idxToLabel,
    createCell,
    createState,
    unknownCountOfValue,
    runDeductions,
    enumerateValidPlacements,
    cellValueDistribution,
    applyFlip,
    applyCapture,
    checkRowBonus,
    advanceActive,
    makeRng,
    generateRandomGroundTruth,
    computeHas5N,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exports;
  } else {
    globalScope.KraliYakalaEngine = exports;
  }

})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
