/**
 * Ice Break Maze — slippery slide-and-shatter duel for 2–4 players.
 * On your turn pick a direction: your penguin slides until a wall, cracked
 * tile or rival stops it — and every ice tile it leaves cracks forever.
 * Reach the glowing exit for +3; a penguin with no legal slide is knocked out.
 * Three rounds (sudden-death tiebreak rounds while tied, up to five).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  fitArcadeCanvas,
  stagePoint,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const COLS = 9;
const ROWS = 6;
const CELL = 78;
const GRID_X = (W - COLS * CELL) / 2;
const GRID_Y = 96;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const WIN_POINTS = 3;

// '#' = frozen wall, '.' = ice, 'E' = exit
const LAYOUT = Object.freeze([
  '...#.....',
  '.#...#.#.',
  '........E',
  '.#...#.#.',
  '...#.....',
  '.........',
]);

const STARTS = Object.freeze([
  { c: 0, r: 1 },
  { c: 0, r: 4 },
  { c: 0, r: 0 },
  { c: 0, r: 5 },
]);

const DIRS = Object.freeze([
  { dx: 0, dy: -1, name: 'up' },
  { dx: 1, dy: 0, name: 'right' },
  { dx: 0, dy: 1, name: 'down' },
  { dx: -1, dy: 0, name: 'left' },
]);

const AI_STRATEGY = Object.freeze({
  easy: { think: 0.85, random: 0.4, avoidStuck: 0.45 },
  medium: { think: 0.65, random: 0.15, avoidStuck: 0.8 },
  hard: { think: 0.45, random: 0, avoidStuck: 1 },
});

export class IceBreakMazeGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 1.2;
    this._penguins = [];
    this._cracked = new Set();
    this._exit = { c: 8, r: 2 };
    this._particles = [];
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._ended = false;
    this._turnToken = 0;
    this._keys = new Set();
    this._keyEdge = false;
    this._pointerDown = null;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game ice-break-maze-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">SLIDE · CRACK · ESCAPE</span>
            <p class="arcade-subtitle">Pick a direction and slide until something stops you. Every tile you leave cracks behind — reach the glowing exit for +3 or get trapped with no route.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Ice Break Maze. Swipe or tap a direction to slide your penguin to the exit."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> swipe or tap beside your penguin to slide. <strong>Keyboard:</strong> P1 arrows / WASD depend on your seat.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || this._state !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._pointerDown = { x: point.x, y: point.y };
    });
    this.listen(this._canvas, 'pointerup', (event) => {
      if (this.lifecycle !== 'playing' || this._state !== 'playing' || !this._pointerDown) return;
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      const dx = point.x - this._pointerDown.x;
      const dy = point.y - this._pointerDown.y;
      this._pointerDown = null;
      let dir = null;
      if (Math.hypot(dx, dy) > 24) {
        dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0);
      } else {
        const penguin = this._penguinFor(player.id);
        if (penguin) {
          const center = this._cellCenter(penguin.c, penguin.r);
          const rx = point.x - center.x;
          const ry = point.y - center.y;
          if (Math.hypot(rx, ry) > 12) {
            dir = Math.abs(rx) > Math.abs(ry) ? (rx > 0 ? 1 : 3) : (ry > 0 ? 2 : 0);
          }
        }
      }
      if (dir !== null) this._slide(player, dir);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._keys.clear());
  }

  onStart() {
    this._phase = 'playing';
    this._framePending = true;
    this._lastTs = 0;
    this._pumpFrame();
    this._beginRound(1);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
    this._pointerDown = null;
  }

  onResume() {
    this._lastTs = 0;
    if (!this._framePending) {
      this._framePending = true;
      this._pumpFrame();
    }
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._penguins = [];
    this._cracked.clear();
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  _beginRound(number) {
    this.round = number;
    this._state = 'countdown';
    this._stateTimer = 1.15;
    this._turnToken += 1;
    this._cracked = new Set();
    this._particles = [];
    this._flash = 0;
    this._penguins = this.players.map((player, index) => {
      const start = STARTS[index % STARTS.length];
      return {
        playerId: player.id,
        name: player.name,
        color: player.color || '#35e3c3',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        seatIndex: index,
        c: start.c,
        r: start.r,
        alive: true,
      };
    });
    if (this._pillRound) this._pillRound.textContent = `Round ${number}/${BASE_ROUNDS}`;
    if (this._pillTurn) this._pillTurn.textContent = 'Get ready…';
  }

  _cellCenter(c, r) {
    return {
      x: GRID_X + c * CELL + CELL / 2,
      y: GRID_Y + r * CELL + CELL / 2,
    };
  }

  _cellKey(c, r) {
    return `${c},${r}`;
  }

  _cellType(c, r) {
    if (c === this._exit.c && r === this._exit.r) return 'exit';
    if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return 'out';
    if (LAYOUT[r][c] === '#') return 'wall';
    if (this._cracked.has(this._cellKey(c, r))) return 'cracked';
    return 'ice';
  }

  _occupiedBy(c, r, exceptId = null) {
    return this._penguins.some((p) => p.alive && p.playerId !== exceptId && p.c === c && p.r === r);
  }

  _penguinFor(playerId) {
    return this._penguins.find((p) => p.playerId === playerId) || null;
  }

  /** Simulate sliding from (c,r) in dir; returns null if blocked immediately. */
  _simulate(c, r, dir, playerId) {
    const { dx, dy } = DIRS[dir];
    let curC = c;
    let curR = r;
    const trail = [];
    let guard = 0;
    while (guard < COLS * ROWS + 2) {
      guard += 1;
      const nc = curC + dx;
      const nr = curR + dy;
      const type = this._cellType(nc, nr);
      if (type === 'out' || type === 'wall' || type === 'cracked') break;
      if (this._occupiedBy(nc, nr, playerId)) break;
      if (type === 'exit') {
        trail.push({ c: curC, r: curR });
        return { destC: nc, destR: nr, trail, win: true };
      }
      trail.push({ c: curC, r: curR });
      curC = nc;
      curR = nr;
    }
    if (curC === c && curR === r) return null;
    return { destC: curC, destR: curR, trail, win: false };
  }

  _legalMoves(penguin) {
    const moves = [];
    for (let dir = 0; dir < 4; dir += 1) {
      const sim = this._simulate(penguin.c, penguin.r, dir, penguin.playerId);
      if (sim) moves.push({ dir, ...sim });
    }
    return moves;
  }

  _bfsDistance(c, r, playerId) {
    const start = this._cellKey(c, r);
    const queue = [{ c, r, dist: 0 }];
    const seen = new Set([start]);
    while (queue.length) {
      const cur = queue.shift();
      if (cur.c === this._exit.c && cur.r === this._exit.r) return cur.dist;
      // A slide is a single move: from this stop cell, try all legal slides.
      const simFromHere = (dir) => {
        const { dx, dy } = DIRS[dir];
        let cc = cur.c;
        let rr = cur.r;
        let guard = 0;
        while (guard < COLS * ROWS) {
          guard += 1;
          const nc = cc + dx;
          const nr = rr + dy;
          const type = this._cellType(nc, nr);
          if (type === 'out' || type === 'wall' || type === 'cracked') return null;
          if (this._occupiedBy(nc, nr, playerId)) return null;
          if (type === 'exit') return { c: nc, r: nr };
          cc = nc;
          rr = nr;
        }
        if (cc === cur.c && rr === cur.r) return null;
        return { c: cc, r: rr };
      };
      for (let dir = 0; dir < 4; dir += 1) {
        const dest = simFromHere(dir);
        if (!dest) continue;
        const key = this._cellKey(dest.c, dest.r);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ c: dest.c, r: dest.r, dist: cur.dist + 1 });
      }
    }
    return Infinity;
  }

  _chooseAiMove(penguin, strategy) {
    const moves = this._legalMoves(penguin);
    if (!moves.length) return null;
    const scored = moves.map((move) => {
      let score = 0;
      if (move.win) {
        score = 1000;
      } else {
        // Temporarily mark cracked trail and check whether we would be stuck.
        const added = [];
        for (const cell of move.trail) {
          const key = this._cellKey(cell.c, cell.r);
          if (this._cellType(cell.c, cell.r) === 'ice') {
            this._cracked.add(key);
            added.push(key);
          }
        }
        const dist = this._bfsDistance(move.destC, move.destR, penguin.playerId);
        const pseudo = { ...penguin, c: move.destC, r: move.destR };
        const followUps = this._legalMoves(pseudo).length;
        for (const key of added) this._cracked.delete(key);
        score = dist === Infinity ? -500 : 100 - dist * 6 + followUps * 3;
        if (followUps === 0) score -= 420;
        score += rand(-30, 30) * (1 - strategy.avoidStuck * 0.8);
      }
      return { ...move, score };
    });
    if (Math.random() < strategy.random) {
      return moves[Math.floor(Math.random() * moves.length)];
    }
    scored.sort((a, b) => b.score - a.score);
    if (player_isEasy(penguin) && scored.length > 1 && Math.random() < 0.3) {
      return scored[Math.min(scored.length - 1, 1 + Math.floor(Math.random() * 2))];
    }
    return scored[0];
  }

  onTurnStart(player) {
    if (this._ended) return;
    const penguin = this._penguinFor(player.id);
    if (!penguin || !penguin.alive) return;
    if (this._state !== 'playing') return;
    this._turnToken += 1;
    const token = this._turnToken;
    if (this._pillTurn) this._pillTurn.textContent = `${player.name}'s slide`;

    if (player.isAI) {
      const strategy = AI_STRATEGY[penguin.difficulty] || AI_STRATEGY.easy;
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing' || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id) return;
        const move = this._chooseAiMove(penguin, strategy);
        if (!move) {
          this._knockOut(penguin);
          this._afterTurn(player);
          return;
        }
        this._slide(player, move.dir);
      }, strategy.think * 1000);
    }
  }

  _slide(player, dir) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    const penguin = this._penguinFor(player.id);
    if (!penguin || !penguin.alive) return;
    const sim = this._simulate(penguin.c, penguin.r, dir, penguin.playerId);
    if (!sim) {
      this._flash = 0.35;
      this._flashText = 'BLOCKED';
      this._flashColor = '#b8afd4';
      return;
    }
    // Crack every ice tile left behind.
    const from = { c: penguin.c, r: penguin.r };
    for (const cell of sim.trail) {
      if (this._cellType(cell.c, cell.r) === 'ice') this._cracked.add(this._cellKey(cell.c, cell.r));
    }
    if (!sim.win && this._cellType(from.c, from.r) === 'ice' && !(sim.destC === from.c && sim.destR === from.r)) {
      this._cracked.add(this._cellKey(from.c, from.r));
    }
    const startCenter = this._cellCenter(penguin.c, penguin.r);
    penguin.c = sim.destC;
    penguin.r = sim.destR;
    const endCenter = this._cellCenter(penguin.c, penguin.r);
    spawnBurst(this._particles, (startCenter.x + endCenter.x) / 2, (startCenter.y + endCenter.y) / 2, '#9fe8ff', 8, {
      speed: 140,
      life: 0.35,
      size: 3,
    });

    if (sim.win) {
      const next = (this.scores.get(player.id) || 0) + WIN_POINTS;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._flash = 0.9;
      this._flashText = `${player.name} ESCAPED! +${WIN_POINTS}`;
      this._flashColor = '#35e3c3';
      spawnBurst(this._particles, endCenter.x, endCenter.y, '#35e3c3', 26, { speed: 240, life: 0.65, size: 4.5 });
      this._endRound();
      return;
    }

    this._afterTurn(player, true);
  }

  _knockOut(penguin) {
    if (!penguin.alive) return;
    penguin.alive = false;
    const center = this._cellCenter(penguin.c, penguin.r);
    spawnBurst(this._particles, center.x, center.y, '#ff4d6d', 18, { speed: 190, life: 0.5, size: 4 });
    this._flash = 0.7;
    this._flashText = `${penguin.name} is trapped!`;
    this._flashColor = '#ff4d6d';
  }

  _afterTurn(player, moved = false) {
    if (this._ended || this._state !== 'playing') return;
    const current = this._penguinFor(player.id);
    const alive = this._penguins.filter((p) => p.alive);
    if (alive.length <= 1) {
      if (alive.length === 1) this._awardSoleSurvivor(alive[0]);
      return;
    }
    // Find next alive player in seat order.
    let index = this._penguins.findIndex((p) => p.playerId === player.id);
    for (let step = 0; step < this._penguins.length; step += 1) {
      index = (index + 1) % this._penguins.length;
      const candidate = this._penguins[index];
      if (!candidate.alive) continue;
      // If the current penguin somehow got trapped by its own move, knock it out first.
      if (moved && current && current.alive && this._legalMoves(current).length === 0) {
        this._knockOut(current);
        const stillAlive = this._penguins.filter((p) => p.alive);
        if (stillAlive.length <= 1) {
          if (stillAlive.length === 1) this._awardSoleSurvivor(stillAlive[0]);
          return;
        }
        // Restart scanning after removing current.
        index = this._penguins.findIndex((p) => p.playerId === player.id);
        moved = false;
        step = -1;
        continue;
      }
      if (this._legalMoves(candidate).length === 0) {
        this._knockOut(candidate);
        const stillAlive = this._penguins.filter((p) => p.alive);
        if (stillAlive.length <= 1) {
          if (stillAlive.length === 1) this._awardSoleSurvivor(stillAlive[0]);
          return;
        }
        continue;
      }
      const nextPlayer = this.players.find((p) => p.id === candidate.playerId);
      if (nextPlayer) this.emitTurnEnd(nextPlayer);
      return;
    }
    const survivors = this._penguins.filter((p) => p.alive);
    if (survivors.length === 1) this._awardSoleSurvivor(survivors[0]);
  }

  _awardSoleSurvivor(penguin) {
    if (this._state !== 'playing') return;
    const next = (this.scores.get(penguin.playerId) || 0) + WIN_POINTS;
    this.scores.set(penguin.playerId, next);
    this.emitScoreUpdate(penguin.playerId, next);
    this._flash = 0.9;
    this._flashText = `${penguin.name} is the last penguin sliding! +${WIN_POINTS}`;
    this._flashColor = '#ffd23f';
    const center = this._cellCenter(penguin.c, penguin.r);
    spawnBurst(this._particles, center.x, center.y, penguin.color, 24, { speed: 230, life: 0.6, size: 4.5 });
    this._endRound();
  }

  _endRound() {
    if (this._state !== 'playing') return;
    this._state = 'roundOver';
    this._stateTimer = 1.5;
    const token = this._turnToken + 1;
    this._turnToken = token;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
      const values = this.players.map((p) => this.scores.get(p.id) || 0);
      const top = Math.max(...values);
      const tied = values.filter((v) => v === top).length > 1;
      if (this.round >= BASE_ROUNDS && (!tied || this.round >= MAX_ROUNDS)) {
        this._finishMatch();
        return;
      }
      this._beginRound(this.round + 1);
    }, 1500);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} slid to freedom with ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round,
      summary,
    });
  }

  _step(dt) {
    if (this._phase !== 'playing' || this.lifecycle !== 'playing') return;
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);
    stepParticles(this._particles, dt, 2.2);

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'playing';
        const first = this.players[0];
        if (first) this.beginTurn(first);
      }
      return;
    }
    if (this._state !== 'playing') return;

    const player = this.activePlayer;
    if (!player || player.isAI) return;
    const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
    const has = (codes) => codes.some((code) => this._keys.has(code));
    let dir = null;
    if (has(layout.up)) dir = 0;
    else if (has(layout.right)) dir = 1;
    else if (has(layout.down)) dir = 2;
    else if (has(layout.left)) dir = 3;
    if (dir !== null && !this._keyEdge) {
      this._keyEdge = true;
      this._slide(player, dir);
    } else if (dir === null) {
      this._keyEdge = false;
    }
  }

  _pumpFrame() {
    if (this._ended) return;
    this.requestGameFrame((ts) => {
      this._framePending = false;
      const now = typeof ts === 'number' ? ts : performance.now();
      const dt = this._lastTs ? Math.min(0.05, (now - this._lastTs) / 1000) : 0.016;
      this._lastTs = now;
      this._step(dt);
      this._render();
      if (!this._ended && (this.lifecycle === 'playing' || this.lifecycle === 'paused')) {
        this._framePending = true;
        this._pumpFrame();
      }
    });
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    ctx.fillStyle = '#0c1a2e';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W / 2, 300, 80, W / 2, 300, 560);
    glow.addColorStop(0, 'rgba(89,216,255,0.16)');
    glow.addColorStop(1, 'rgba(89,216,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Grid cells
    const activePlayer = this.activePlayer;
    const activePenguin = activePlayer ? this._penguinFor(activePlayer.id) : null;
    const hints = new Set();
    if (this._state === 'playing' && activePenguin && activePlayer && !activePlayer.isAI) {
      for (const move of this._legalMoves(activePenguin)) hints.add(move.dir);
    }
    for (let r = 0; r < ROWS; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        const type = this._cellType(c, r);
        const x = GRID_X + c * CELL;
        const y = GRID_Y + r * CELL;
        const pad = 3;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x + pad, y + pad, CELL - pad * 2, CELL - pad * 2, 11);
        if (type === 'wall') {
          ctx.fillStyle = '#2a3354';
          ctx.fill();
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#0a1020';
          ctx.stroke();
          // Snow cap
          ctx.fillStyle = '#dce9ff';
          ctx.beginPath();
          ctx.roundRect(x + 16, y + 14, CELL - 32, 16, 8);
          ctx.fill();
        } else if (type === 'cracked') {
          ctx.fillStyle = '#081426';
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = 'rgba(89,216,255,0.35)';
          ctx.setLineDash([6, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
          // Crack marks
          ctx.strokeStyle = 'rgba(89,216,255,0.45)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x + 20, y + 48);
          ctx.lineTo(x + 38, y + 28);
          ctx.lineTo(x + 46, y + 42);
          ctx.lineTo(x + 60, y + 22);
          ctx.stroke();
        } else if (type === 'exit') {
          const pulse = 0.6 + Math.sin(performance.now() / 220) * 0.25;
          ctx.fillStyle = '#124a3c';
          ctx.fill();
          ctx.lineWidth = 4;
          ctx.strokeStyle = `rgba(53,227,195,${pulse})`;
          ctx.stroke();
          ctx.font = '40px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#35e3c3';
          ctx.fillText('🏁', x + CELL / 2, y + CELL / 2 + 2);
        } else {
          ctx.fillStyle = '#1b4468';
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = 'rgba(159,232,255,0.55)';
          ctx.stroke();
          // Ice sheen
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.beginPath();
          ctx.roundRect(x + 12, y + 11, CELL - 24, 14, 7);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // Slide hints around active human penguin
    if (activePenguin && hints.size && this._state === 'playing') {
      const center = this._cellCenter(activePenguin.c, activePenguin.r);
      for (const dir of hints) {
        const { dx, dy } = DIRS[dir];
        const hx = center.x + dx * CELL * 0.95;
        const hy = center.y + dy * CELL * 0.95;
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = 'rgba(255,210,63,0.9)';
        ctx.beginPath();
        if (dir === 0) {
          ctx.moveTo(hx, hy - 12);
          ctx.lineTo(hx - 11, hy + 6);
          ctx.lineTo(hx + 11, hy + 6);
        } else if (dir === 1) {
          ctx.moveTo(hx + 12, hy);
          ctx.lineTo(hx - 6, hy - 11);
          ctx.lineTo(hx - 6, hy + 11);
        } else if (dir === 2) {
          ctx.moveTo(hx, hy + 12);
          ctx.lineTo(hx - 11, hy - 6);
          ctx.lineTo(hx + 11, hy - 6);
        } else {
          ctx.moveTo(hx - 12, hy);
          ctx.lineTo(hx + 6, hy - 11);
          ctx.lineTo(hx + 6, hy + 11);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // Penguins
    for (const penguin of this._penguins) {
      const center = this._cellCenter(penguin.c, penguin.r);
      const isActive = activePlayer?.id === penguin.playerId && this._state === 'playing';
      ctx.save();
      ctx.translate(center.x, center.y);
      if (!penguin.alive) ctx.globalAlpha = 0.4;
      // player ring
      ctx.beginPath();
      ctx.arc(0, 0, 29, 0, TAU);
      ctx.fillStyle = 'rgba(9,7,19,0.45)';
      ctx.fill();
      if (isActive) {
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#ffd23f';
        ctx.setLineDash([8, 6]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // body
      ctx.fillStyle = '#141a2c';
      ctx.beginPath();
      ctx.ellipse(0, 2, 18, 22, 0, 0, TAU);
      ctx.fill();
      // belly
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.ellipse(0, 7, 11, 14, 0, 0, TAU);
      ctx.fill();
      // belly patch in player color
      ctx.fillStyle = penguin.color;
      ctx.beginPath();
      ctx.ellipse(0, 9, 7, 8, 0, 0, TAU);
      ctx.fill();
      // head
      ctx.fillStyle = '#141a2c';
      ctx.beginPath();
      ctx.arc(0, -14, 13, 0, TAU);
      ctx.fill();
      // eyes
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(-5, -16, 4, 0, TAU);
      ctx.arc(5, -16, 4, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(-5, -16, 1.8, 0, TAU);
      ctx.arc(5, -16, 1.8, 0, TAU);
      ctx.fill();
      // beak
      ctx.fillStyle = '#ff9f43';
      ctx.beginPath();
      ctx.moveTo(-4, -11);
      ctx.lineTo(4, -11);
      ctx.lineTo(0, -5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      drawOutlinedText(ctx, penguin.name.split(' ')[0], center.x, center.y - 42, {
        size: 13,
        fill: penguin.color,
        lineWidth: 4,
      });
      if (!penguin.alive) {
        drawOutlinedText(ctx, 'OUT', center.x, center.y + 44, { size: 14, fill: '#ff4d6d' });
      }
    }

    drawParticles(ctx, this._particles);

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 24, 32, {
      size: 22,
      fill: '#ffd23f',
      align: 'left',
    });
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreLine, W - 24, 32, { size: 19, fill: '#fff9ee', align: 'right' });
    if (activePlayer && this._state === 'playing') {
      drawOutlinedText(ctx, activePlayer.isAI ? `${activePlayer.name} is plotting a slide…` : `${activePlayer.name}: swipe or tap to slide`, W / 2, 66, {
        size: 18,
        fill: activePlayer.color || '#35e3c3',
      });
    }

    // Flash banner
    if (this._flash > 0 && this._flashText) {
      ctx.fillStyle = 'rgba(9,7,19,0.72)';
      ctx.beginPath();
      ctx.roundRect(W / 2 - 280, GRID_Y + 130, 560, 64, 18);
      ctx.fill();
      drawOutlinedText(ctx, this._flashText, W / 2, GRID_Y + 162, {
        size: 28,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    if (this._state === 'countdown') {
      drawOutlinedText(ctx, 'ROUND ' + this.round, W / 2, H / 2 - 26, { size: 48, fill: '#ffd23f' });
      drawOutlinedText(ctx, 'GET READY…', W / 2, H / 2 + 24, { size: 24, fill: '#fff9ee' });
    } else if (this._state === 'roundOver') {
      ctx.fillStyle = 'rgba(9,7,19,0.6)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `ROUND ${this.round} OVER`, W / 2, H / 2, { size: 46, fill: '#ffd23f' });
    }
  }
}

function player_isEasy(penguin) {
  return penguin && penguin.difficulty === 'easy';
}
