/**
 * ataxx-game.js — a simple Ataxx game for the browser.
 *
 * Usage:
 *   <div class="ataxx-game">Sorry, enable JavaScript</div>
 *   <script src="ataxx-game.js"></script>
 *
 * Any existing content of a .ataxx-game element — such as a fallback
 * message for when JavaScript is disabled — is removed when the game
 * loads, and the game is placed there instead.
 *
 * Every .ataxx-game element becomes an independent game. The human plays
 * white (top-right and bottom-left corners) and moves first; the computer
 * plays black (top-left and bottom-right corners) with an alpha–beta
 * search: depth 4, captures tried first, evaluated by stone count plus
 * growth potential. Replace chooseMove() or evaluate() to make the
 * computer play differently.
 *
 * The human moves in two clicks: first click one of the white pieces to
 * select it (its destinations get highlighted), then click a destination.
 * Clicking another piece switches the selection; clicking the selected
 * piece again or an unhighlighted square cancels it.
 *
 * Pieces are persistent DOM elements (kept across renders), so CSS
 * animations can play on the same element: a stone placed on an empty
 * square pops in, and a converted stone crossfades to the other colour —
 * gradients cannot be transitioned, so the crossfade animates the opacity
 * of an overlay holding the old colour.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Game rules (pure logic, no DOM)
   * ------------------------------------------------------------------ */

  const SIZE = 7, N = SIZE * SIZE;
  const EMPTY = 0, WHITE = 1, BLACK = 2;

  const opp = p => (p === WHITE ? BLACK : WHITE);

  // Chebyshev-distance-1 offsets: normal moves.
  const SINGLE_OFFSETS = [
    [-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1],
  ];
  // Chebyshev-distance-2 offsets: jump moves.
  const DOUBLE_OFFSETS = [
    [-2,-2],[-2,-1],[-2,0],[-2,1],[-2,2],
    [-1,-2],           [-1,2],
    [ 0,-2],           [ 0,2],
    [ 1,-2],           [ 1,2],
    [ 2,-2],[ 2,-1],[ 2,0],[ 2,1],[ 2,2],
  ];

  function idx(x, y) { return y * SIZE + x; }

  function newBoard() {
    const stones = new Array(N).fill(EMPTY);
    stones[idx(0, 0)] = BLACK;  // top-left
    stones[idx(6, 6)] = BLACK;  // bottom-right
    stones[idx(6, 0)] = WHITE;  // top-right
    stones[idx(0, 6)] = WHITE;  // bottom-left
    return { stones, turn: WHITE }; // white (the human) moves first
  }

  // Squares of a given type in the 8-neighbourhood of sq.
  function adjacent(sq, type, stones) {
    const x = sq % SIZE, y = (sq / SIZE) | 0;
    const out = [];
    for (const [dx, dy] of SINGLE_OFFSETS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= SIZE || ny < 0 || ny >= SIZE) continue;
      if (stones[idx(nx, ny)] === type) out.push(idx(nx, ny));
    }
    return out;
  }

  // Empty squares at Chebyshev distance exactly 2 from sq.
  function jumpsFrom(sq, stones) {
    const x = sq % SIZE, y = (sq / SIZE) | 0;
    const out = [];
    for (const [dx, dy] of DOUBLE_OFFSETS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= SIZE || ny < 0 || ny >= SIZE) continue;
      if (stones[idx(nx, ny)] === EMPTY) out.push(idx(nx, ny));
    }
    return out;
  }

  // All moves of a single stone of the side to move: normal moves to
  // adjacent empty squares, jumps to empty squares at distance two.
  // (This per-piece view is what the two-click UI highlights.)
  function movesFrom(board, from) {
    if (board.stones[from] !== board.turn) return [];
    return adjacent(from, EMPTY, board.stones)
      .concat(jumpsFrom(from, board.stones))
      .map(to => ({ from, to }));
  }

  // All moves for the side to move, one entry per destination square:
  // a normal move (from one representative adjacent stone), or every
  // jump to the square when only jumps can reach it. This deduplicated
  // list is what the computer player (and any search) should use.
  function legalMoves(board) {
    const side = board.turn, stones = board.stones;
    const moves = [];
    for (let to = 0; to < N; to++) {
      if (stones[to] !== EMPTY) continue;
      const normals = adjacent(to, side, stones);
      if (normals.length > 0) {
        moves.push({ from: normals[0], to });
      } else {
        const x = to % SIZE, y = (to / SIZE) | 0;
        for (const [dx, dy] of DOUBLE_OFFSETS) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || nx >= SIZE || ny < 0 || ny >= SIZE) continue;
          const from = idx(nx, ny);
          if (stones[from] === side) moves.push({ from, to });
        }
      }
    }
    return moves;
  }

  // Does `side` have a legal move? This is a hot path (makeMove and
  // result() call it for every search node), so it only tests for
  // existence instead of building the full move list, and stops at the
  // first hit. A normal move needs a stone next to an empty square; if
  // the board has none of those, a jump (distance two) may still remain.
  // (Scanning stones, not empty squares, finds a move almost instantly on
  // a sparse board.)
  function hasMoves(board, side) {
    const stones = board.stones;
    for (let i = 0; i < N; i++)
      if (stones[i] === side && adjacent(i, EMPTY, stones).length > 0) return true;
    for (let i = 0; i < N; i++)
      if (stones[i] === side && jumpsFrom(i, stones).length > 0) return true;
    return false;
  }

  // Apply a move (mutates board). The move type follows from the distance
  // between source and destination: one square (normal move) leaves the
  // source stone in place, two squares (jump) removes it. The turn passes
  // to the opponent, or stays with the mover if the opponent has no legal
  // moves.
  function makeMove(board, move) {
    const side = board.turn, stones = board.stones;
    const dist = Math.max(
      Math.abs((move.from % SIZE) - (move.to % SIZE)),
      Math.abs(((move.from / SIZE) | 0) - ((move.to / SIZE) | 0)));
    if (dist === 2) stones[move.from] = EMPTY; // jump: remove source
    stones[move.to] = side;                    // normal: source stays
    for (const sq of adjacent(move.to, opp(side), stones)) stones[sq] = side;
    board.turn = hasMoves(board, opp(side)) ? opp(side) : side;
  }

  function count(board, side) {
    let c = 0;
    for (const s of board.stones) if (s === side) c++;
    return c;
  }

  // null while the game is ongoing, otherwise { winner }.
  // The game ends when the board is full (or no moves exist at all) or
  // when one side has no pieces left.
  function result(board) {
    const w = count(board, WHITE), b = count(board, BLACK);
    if (w === 0 || b === 0) return { winner: w > b ? WHITE : BLACK };
    const full = board.stones.every(s => s !== EMPTY);
    if (!full && (hasMoves(board, WHITE) || hasMoves(board, BLACK))) return null;
    return { winner: w > b ? WHITE : b > w ? BLACK : null };
  }

  /* ------------------------------------------------------------------ *
   * Computer player: minimax with alpha–beta pruning.
   *
   * The search always scores from the perspective of the side that
   * started it (board.turn at the root), maximising on that side's
   * turns and minimising on the opponent's; because the perspective
   * follows the side and not the ply, passes (the turn staying with the
   * mover) need no special case. Terminal positions are scored 1000×
   * higher so a game that is actually decided always beats a
   * good-looking heuristic.
   *
   * The depth is even, so the search ends after the opponent's reply
   * and never assumes the computer gets the last capture. Moves are
   * tried captures-first, which prunes the rest of the list hardest.
   *
   * Tune with DEPTH; make evaluate() richer to play smarter.
   * ------------------------------------------------------------------ */

  const DEPTH = 4;

  function cloneBoard(board) {
    return { stones: board.stones.slice(), turn: board.turn };
  }

  // Empty squares in the 8-neighbourhood of sq (a count, no allocation).
  function emptyNeighbours(sq, stones) {
    const x = sq % SIZE, y = (sq / SIZE) | 0;
    let n = 0;
    for (const [dx, dy] of SINGLE_OFFSETS) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < SIZE && ny >= 0 && ny < SIZE && stones[idx(nx, ny)] === EMPTY) n++;
    }
    return n;
  }

  // Material dominates: a stone difference is worth more than growth
  // potential (your stones' empty neighbours minus the opponent's),
  // which breaks the tie between equal-count positions. Stones near the
  // edge have less potential, so edges come out slightly preferred.
  function evaluate(board, side) {
    const stones = board.stones;
    let material = 0, potential = 0;
    for (let i = 0; i < N; i++) {
      const s = stones[i];
      if (s === EMPTY) continue;
      const sign = s === side ? 1 : -1;
      material += sign;
      potential += sign * emptyNeighbours(i, stones);
    }
    return 4 * material + potential;
  }

  function search(board, depth, alpha, beta, side) {
    if (result(board) !== null) return 1000 * evaluate(board, side);
    if (depth === 0) return evaluate(board, side);
    const moves = orderedMoves(board);
    if (moves.length === 0) return 1000 * evaluate(board, side); // unreachable, but safe
    const maximizing = board.turn === side;
    let best = maximizing ? -Infinity : Infinity;
    for (const m of moves) {
      const nb = cloneBoard(board);
      makeMove(nb, m);
      const score = search(nb, depth - 1, alpha, beta, side);
      if (maximizing) {
        if (score > best) best = score;
        if (best > alpha) alpha = best;
      } else {
        if (score < best) best = score;
        if (best < beta) beta = best;
      }
      if (alpha >= beta) break; // prune
    }
    return best;
  }

  // Moves ordered captures-first: the most forcing move is tried first,
  // which makes alpha–beta prune the rest hardest. The same order helps
  // both kinds of node: at a minimizing node the mover's big captures
  // are exactly the worst lines for the side being scored.
  function orderedMoves(board) {
    const foe = opp(board.turn);
    return legalMoves(board)
      .map(m => ({ m, cap: adjacent(m.to, foe, board.stones).length }))
      .sort((a, b) => b.cap - a.cap)
      .map(x => x.m);
  }

  // The best move for the side to move (random pick among truly tied
  // moves, so equal replies are not played identically every time).
  //
  // Alpha–beta only returns exact values inside the window: a move
  // searched with alpha equal to the best score so far can return an
  // upper bound that happens to equal that score, making a worse move
  // look like a tie. Scores are integers, so instead the moves are
  // searched with the window (bestScore - 1, ∞): every score of
  // bestScore or higher comes back exact, and lower scores are excluded.
  // The first move gets a full window, since -Infinity - 1 is still
  // -Infinity.
  function chooseMove(board, depth = DEPTH) {
    const side = board.turn;
    let bestMoves = [];
    let bestScore = -Infinity;
    for (const m of orderedMoves(board)) {
      const nb = cloneBoard(board);
      makeMove(nb, m);
      const score = search(nb, depth - 1, bestScore - 1, Infinity, side);
      if (score > bestScore) { bestScore = score; bestMoves = [m]; }
      else if (score === bestScore) bestMoves.push(m);
    }
    return bestMoves[Math.floor(Math.random() * bestMoves.length)];
  }

  /* ------------------------------------------------------------------ *
   * Browser UI
   * ------------------------------------------------------------------ */

  const STYLE = `
.ataxx-game{display:inline-block;text-align:center;font-family:system-ui,-apple-system,sans-serif;color:#333;padding:12px;background:#f6f4f0;border-radius:10px;box-shadow:0 2px 8px rgba(0,0,0,.15);margin:8px;vertical-align:top}
.ataxx-board{display:grid;grid-template-columns:repeat(7,44px);grid-template-rows:repeat(7,44px);gap:3px;background:#4a4a4a;padding:6px;border-radius:8px;justify-content:center;margin:0 auto}
.ataxx-cell{position:relative;background:#d9d4c5;border-radius:4px}
.ataxx-piece{position:absolute;inset:7%;border-radius:50%;animation:ataxx-appear .25s ease-out}
.ataxx-piece::before{content:'';position:absolute;inset:0;border-radius:50%;opacity:0}
/* Gradients cannot be transitioned, so a colour change is crossfaded with
an overlay (the ::before) that holds the other colour's gradient: the JS
adds ataxx-convert when a piece changes colour, and the overlay — which
matches the old colour — animates away. The overlay keeps its gradient
while the piece's own gradient switches underneath it, so the piece looks
like the old colour at the start of the animation and like the new colour
at the end. The two keyframe names (one per target colour) are distinct so
that a later conversion, which flips the colour class, re-triggers the
animation even though the ataxx-convert class stays. */
.ataxx-piece.ataxx-black{background:radial-gradient(circle at 35% 30%,#77736a 0%,#34322d 40%,#121110 100%);box-shadow:0 2px 3px rgba(0,0,0,.35),inset 0 1px 2px rgba(217,212,197,.45),inset 0 -3px 5px rgba(0,0,0,.45)}
.ataxx-piece.ataxx-white{background:radial-gradient(circle at 35% 30%,#fff 0%,#f3f1ea 45%,#d6d2c4 100%);box-shadow:0 2px 3px rgba(0,0,0,.3),inset 0 0 0 1px #b9b4a4,inset 0 -3px 5px rgba(0,0,0,.1)}
.ataxx-piece.ataxx-black::before{background:radial-gradient(circle at 35% 30%,#fff 0%,#f3f1ea 45%,#d6d2c4 100%)}
.ataxx-piece.ataxx-white::before{background:radial-gradient(circle at 35% 30%,#77736a 0%,#34322d 40%,#121110 100%)}
.ataxx-piece.ataxx-black.ataxx-convert::before{animation:ataxx-to-black .45s ease}
.ataxx-piece.ataxx-white.ataxx-convert::before{animation:ataxx-to-white .45s ease}
@keyframes ataxx-appear{from{transform:scale(0)}}
@keyframes ataxx-to-black{from{opacity:1}}
@keyframes ataxx-to-white{from{opacity:1}}
.ataxx-hint::after{content:'';position:absolute;left:50%;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:rgba(0,0,0,.25)}
.ataxx-cell.ataxx-legal{cursor:pointer}
.ataxx-cell.ataxx-legal:hover{background:#c9c2ab}
.ataxx-cell.ataxx-selected .ataxx-piece{box-shadow:0 0 0 3px #3f8ae0,0 2px 4px rgba(0,0,0,.35)}
.ataxx-status{margin:8px 0 4px;font-size:14px;min-height:18px}
.ataxx-score{font-size:13px;color:#666;margin-bottom:8px}
.ataxx-new-game{font-size:13px;padding:4px 14px;border:1px solid #bbb;border-radius:6px;background:#fff;cursor:pointer}
.ataxx-new-game:hover{background:#eee}`;

  let styleInjected = false;
  function injectStyle() {
    if (styleInjected || !document.head) return;
    const tag = document.createElement('style');
    tag.textContent = STYLE;
    document.head.appendChild(tag);
    styleInjected = true;
  }

  function createGame(el) {
    // Replace any existing content (e.g. a fallback message for when
    // JavaScript is disabled) with the game.
    el.textContent = '';
    const cells = [];
    const boardEl = document.createElement('div');
    boardEl.className = 'ataxx-board';
    for (let i = 0; i < N; i++) {
      const cell = document.createElement('div');
      cell.className = 'ataxx-cell';
      cell.addEventListener('click', () => onCellClick(i));
      boardEl.appendChild(cell);
      cells.push(cell);
    }
    const statusEl = document.createElement('div');
    statusEl.className = 'ataxx-status';
    const scoreEl = document.createElement('div');
    scoreEl.className = 'ataxx-score';
    const button = document.createElement('button');
    button.className = 'ataxx-new-game';
    button.textContent = 'New game';
    button.addEventListener('click', () => startGame());
    el.appendChild(boardEl);
    el.appendChild(statusEl);
    el.appendChild(scoreEl);
    el.appendChild(button);

    let board = null;
    let busy = false;  // true while the computer is "thinking"
    let selected = null; // square of the selected own piece, or null
    let pendingFrom = null; // computer piece about to move; highlighted first
    let gameSeq = 0; // bumped on restart so pending move timers can abort
    const pieces = new Array(N).fill(null); // the persistent piece element
    // per square (null when empty), kept across renders so that CSS
    // animations can play on the same element when a stone is placed or
    // converted.

    function render() {
      const interactive = !busy && board.turn === WHITE && !result(board);
      // Destinations of the selected piece, shown as hint dots.
      const targets = (interactive && selected !== null)
        ? new Set(movesFrom(board, selected).map(m => m.to))
        : new Set();
      for (let i = 0; i < N; i++) {
        const s = board.stones[i];
        let cls = 'ataxx-cell';
        if (interactive) {
          if (s === WHITE)
            cls += ' ataxx-legal' + (i === selected ? ' ataxx-selected' : '');
          else if (s === EMPTY && targets.has(i))
            cls += ' ataxx-hint ataxx-legal';
        } else if (i === pendingFrom) {
          // The computer piece about to move, highlighted just before the
          // move is played so the user can follow it.
          cls += ' ataxx-selected';
        }
        cells[i].className = cls;
        const color = s === WHITE ? 'ataxx-white' : 'ataxx-black';
        const piece = pieces[i];
        if (s === EMPTY) {
          if (piece) { piece.remove(); pieces[i] = null; }
        } else if (!piece) {
          // New stone on this square: a fresh element, which pops in.
          const p = document.createElement('div');
          p.className = 'ataxx-piece ' + color;
          cells[i].appendChild(p);
          pieces[i] = p;
        } else if (!piece.classList.contains(color)) {
          // Converted: same element, new colour. The ataxx-convert class
          // crossfades the old colour out; it stays, and re-triggering the
          // animation on a later conversion follows from the colour class
          // flipping (the animation name does too).
          piece.className = 'ataxx-piece ' + color + ' ataxx-convert';
        }
      }
      scoreEl.textContent = 'You (white) ' + count(board, WHITE)
        + ' — Computer (black) ' + count(board, BLACK);
    }

    // A move takes two clicks: first select one of your pieces, then
    // click one of its highlighted destinations.
    function onCellClick(i) {
      if (busy || board.turn !== WHITE || result(board)) return;
      if (board.stones[i] === WHITE) {
        // Select a piece, or click the selected piece again to deselect.
        selected = (selected === i) ? null : i;
        render();
        return;
      }
      if (board.stones[i] !== EMPTY || selected === null) return;
      if (!movesFrom(board, selected).some(m => m.to === i)) {
        selected = null; // invalid destination: cancel the selection
        render();
        return;
      }
      const from = selected;
      selected = null;
      busy = true;
      makeMove(board, { from, to: i });
      if (board.turn === WHITE) statusEl.textContent = 'Computer has no moves — it passes.';
      render();
      syncTurn();
    }

    function computerMove() {
      const seq = gameSeq; // abort these timers if the game is restarted
      busy = true;
      statusEl.textContent = 'Computer is thinking…';
      setTimeout(() => {
        if (seq !== gameSeq) return;
        const mover = board.turn;
        const move = chooseMove(board);
        // Highlight the piece that is going to move, then play it.
        pendingFrom = move.from;
        render();
        setTimeout(() => {
          if (seq !== gameSeq) return;
          pendingFrom = null;
          makeMove(board, move);
          render();
          if (board.turn === mover) statusEl.textContent = 'You have no moves — you pass.';
          syncTurn();
        }, 500);
      }, 500);
    }

    // Drive the game: end it, let the computer move (possibly several
    // times in a row after passes), or hand over to the human.
    function syncTurn() {
      const r = result(board);
      if (r) {
        busy = false;
        render();
        statusEl.textContent = r.winner === WHITE ? 'You win! 🎉'
          : r.winner === BLACK ? 'The computer wins.'
          : 'Draw.';
        return;
      }
      if (board.turn === BLACK) computerMove();
      else {
        busy = false;
        if (statusEl.textContent === 'Computer is thinking…')
          statusEl.textContent = 'Your turn';
        render();
      }
    }

    function startGame() {
      board = newBoard();
      busy = false;
      selected = null;
      pendingFrom = null;
      gameSeq++; // abort any pending computer-move timers
      statusEl.textContent = 'Your turn';
      render();
      syncTurn();
    }

    injectStyle();
    startGame();

    return {
      // Access to the game state, handy for testing / a smarter AI.
      get board() { return board; },
      restart: startGame,
    };
  }

  /* ------------------------------------------------------------------ */

  const Ataxx = { SIZE, N, EMPTY, WHITE, BLACK, DEPTH, newBoard, legalMoves, movesFrom, hasMoves, makeMove, count, result, evaluate, search, chooseMove, createGame };

  if (typeof window !== 'undefined') {
    window.Ataxx = Ataxx;
    function init() {
      document.querySelectorAll('.ataxx-game').forEach(el => createGame(el));
    }
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', init);
    else init();
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = Ataxx; // for node tests
})();
