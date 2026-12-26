/**
 * Emoji Tap — lightning-fast matching frenzy. Each turn a prompt shows the
 * target emoji; tap every matching tile in the 4×4 grid. Correct taps score
 * +2 and add time, wrong taps cost 1. Hit all targets for a +3 bonus.
 * Three rounds with shrinking clocks (9s → 8s → 7s); highest total wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  randInt,
  pickRandom,
  fitArcadeCanvas,
  stagePoint,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const COLS = 4;
const ROWS = 4;
const TILE_W = 152;
const TILE_H = 86;
const GAP = 10;
const BOARD_X = (W - (COLS * TILE_W + (COLS - 1) * GAP)) / 2;
const BOARD_Y = 132;
const BASE_ROUNDS = 3;
const ROUND_TIMES = [9, 8, 7];

const EMOJI_POOL = Object.freeze([
  '🍎', '🍌', '🍇', '🍉', '🍓', '🍒', '🍍', '🥝', '🍑', '🥥',
  '🌽', '🥕', '⚽', '🎲', '⭐', '🔥', '💎', '🎈', '🍕', '🍩',
]);

const AI_STRATEGY = Object.freeze({
  easy: { delay: [880, 1250], mistake: 0.24 },
  medium: { delay: [620, 880], mistake: 0.13 },
  hard: { delay: [400, 600], mistake: 0.04 },
});

export class EmojiTapGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._tiles = [];
    this._target = '';
    this._found = 0;
    this._matchCount = 0;
    this._timeLeft = ROUND_TIMES[0];
    this._roundTime = ROUND_TIMES[0];
    this._resolved = true;
    this._particles = [];
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._shake = 0;
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._keyHeld = false;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game emoji-tap-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">MATCH FRENZY · SHRINKING CLOCK</span>
            <p class="arcade-subtitle">Read the prompt and tap every matching emoji. Correct taps add time; wrong taps cost a point.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Emoji Tap. Tap every tile matching the target emoji."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap matching tiles. <strong>Keyboard:</strong> arrows move the selector, Space / Enter taps.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      const col = Math.floor((point.x - BOARD_X) / (TILE_W + GAP));
      const row = Math.floor((point.y - BOARD_Y) / (TILE_H + GAP));
      if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
      const localX = point.x - BOARD_X - col * (TILE_W + GAP);
      const localY = point.y - BOARD_Y - row * (TILE_H + GAP);
      if (localX > TILE_W || localY > TILE_H) return;
      this._tapTile(player, row * COLS + col);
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
    this.beginTurn(this.players[0]);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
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
    this._tiles = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._roundTime = ROUND_TIMES[Math.min(this.round - 1, ROUND_TIMES.length - 1)];
    this._timeLeft = this._roundTime;
    this._found = 0;
    this._resolved = false;
    this._flash = 0;
    this._shake = 0;
    this._particles = [];
    this._keys.clear();
    this._keyHeld = false;
    this._cursor = 0;
    this._buildBoard();
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _buildBoard() {
    const pool = [...EMOJI_POOL];
    this._target = pickRandom(pool);
    const matchCount = randInt(4, 6);
    this._matchCount = matchCount;
    const tiles = [];
    for (let i = 0; i < matchCount; i += 1) {
      tiles.push({ emoji: this._target, found: false });
    }
    const others = pool.filter((e) => e !== this._target);
    while (tiles.length < COLS * ROWS) {
      tiles.push({ emoji: pickRandom(others), found: false });
    }
    for (let i = tiles.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
    }
    this._tiles = tiles;
  }

  _tapTile(player, index) {
    if (this._ended || this.lifecycle !== 'playing' || this._resolved) return;
    if (this.activePlayer?.id !== player.id) return;
    const tile = this._tiles[index];
    if (!tile || tile.found) return;
    const score = this.scores.get(player.id) || 0;
    if (tile.emoji === this._target) {
      tile.found = true;
      this._found += 1;
      const next = score + 2;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      if (!player.isAI) {
        this._timeLeft = Math.min(this._roundTime + 4, this._timeLeft + 0.7);
      }
      this._flash = 0.32;
      this._flashText = '+2';
      this._flashColor = '#35e3c3';
      const cx = BOARD_X + (index % COLS) * (TILE_W + GAP) + TILE_W / 2;
      const cy = BOARD_Y + Math.floor(index / COLS) * (TILE_H + GAP) + TILE_H / 2;
      spawnBurst(this._particles, cx, cy, '#35e3c3', 10, { speed: 170, life: 0.38, size: 3.5 });
      if (this._found >= this._matchCount) {
        this._resolved = true;
        const bonusNext = (this.scores.get(player.id) || 0) + 3;
        this.scores.set(player.id, bonusNext);
        this.emitScoreUpdate(player.id, bonusNext);
        this._flash = 0.6;
        this._flashText = 'CLEARED! +3 BONUS';
        this._flashColor = '#ffd23f';
        spawnBurst(this._particles, W / 2, BOARD_Y + 180, '#ffd23f', 26, { speed: 260, life: 0.6, size: 4.5 });
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing') return;
          this._finishTurn(player);
        }, 480);
      }
      this._updatePills(player);
      return;
    }
    // Wrong tap
    const next = Math.max(0, score - 1);
    this.scores.set(player.id, next);
    this.emitScoreUpdate(player.id, next);
    this._shake = 0.28;
    this._flash = 0.3;
    this._flashText = 'WRONG -1';
    this._flashColor = '#ff4d6d';
    const cx = BOARD_X + (index % COLS) * (TILE_W + GAP) + TILE_W / 2;
    const cy = BOARD_Y + Math.floor(index / COLS) * (TILE_H + GAP) + TILE_H / 2;
    spawnBurst(this._particles, cx, cy, '#ff4d6d', 6, { speed: 110, life: 0.3, size: 3 });
    this._updatePills(player);
  }

  _scheduleAi(player) {
    if (this._ended || this._resolved) return;
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._resolved) return;
      if (this.activePlayer?.id !== player.id) return;
      if (this._timeLeft <= 0.08) return;
      const remaining = [];
      for (let i = 0; i < this._tiles.length; i += 1) {
        if (this._tiles[i].emoji === this._target && !this._tiles[i].found) remaining.push(i);
      }
      if (!remaining.length) return;
      let choice;
      if (Math.random() < strategy.mistake) {
        const wrong = [];
        for (let i = 0; i < this._tiles.length; i += 1) {
          if (!this._tiles[i].found && this._tiles[i].emoji !== this._target) wrong.push(i);
        }
        choice = wrong.length ? pickRandom(wrong) : pickRandom(remaining);
      } else {
        choice = pickRandom(remaining);
      }
      this._tapTile(player, choice);
      if (!this._resolved && !this._ended) this._scheduleAi(player);
    }, rand(strategy.delay[0], strategy.delay[1]) / 1000);
  }

  _handleKeys(dt, player) {
    if (player.isAI) return;
    const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
    const has = (codes) => codes.some((code) => this._keys.has(code));
    const col = this._cursor % COLS;
    const row = Math.floor(this._cursor / COLS);
    const cooldown = dt; // handled through single press edge below
    if (this._keyEdge === undefined) this._keyEdge = false;
    const anyDir = has(layout.left) || has(layout.right) || has(layout.up) || has(layout.down);
    if (anyDir && !this._keyEdge) {
      this._keyEdge = true;
      if (has(layout.left) && col > 0) this._cursor -= 1;
      else if (has(layout.right) && col < COLS - 1) this._cursor += 1;
      else if (has(layout.up) && row > 0) this._cursor -= COLS;
      else if (has(layout.down) && row < ROWS - 1) this._cursor += COLS;
    } else if (!anyDir) {
      this._keyEdge = false;
    }
    const actionDown = has(layout.action);
    if (actionDown && !this._keyHeld) {
      this._keyHeld = true;
      this._tapTile(player, this._cursor);
    } else if (!actionDown) {
      this._keyHeld = false;
    }
    void cooldown;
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

  _step(dt) {
    if (this._phase !== 'playing' || this.lifecycle !== 'playing') return;
    const player = this.activePlayer;
    if (!player) return;
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);
    if (this._shake > 0) this._shake = Math.max(0, this._shake - dt);
    stepParticles(this._particles, dt, 2.2);

    if (this._resolved) return;

    this._timeLeft = Math.max(0, this._timeLeft - dt);
    if (this._pillTurn) this._pillTurn.textContent = `${player.name} · ${Math.ceil(this._timeLeft)}s`;
    if (!player.isAI) this._handleKeys(dt, player);

    if (this._timeLeft <= 0) {
      this._resolved = true;
      this._flash = 0.5;
      this._flashText = "TIME'S UP";
      this._flashColor = '#ff9f43';
      this._finishTurn(player);
    }
  }

  _finishTurn(player) {
    if (this._ended || !player) return;
    const index = this.players.findIndex((p) => p.id === player.id);
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      if (this.round >= BASE_ROUNDS) {
        this._finishMatch();
        return;
      }
      this.round += 1;
      if (this._pillRound) this._pillRound.textContent = `Round ${this.round}/${BASE_ROUNDS}`;
    }
    const next = this.players[nextIndex];
    if (next) this.emitTurnEnd(next);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} tapped out ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: BASE_ROUNDS,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, BASE_ROUNDS)}/${BASE_ROUNDS}`;
    if (this._pillTurn && player) this._pillTurn.textContent = `${player.name} · ${Math.ceil(this._timeLeft)}s`;
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#1d1440');
    bg.addColorStop(1, '#0c081c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Decorative glow
    const glow = ctx.createRadialGradient(W / 2, 80, 10, W / 2, 80, 320);
    glow.addColorStop(0, 'rgba(155,140,255,0.28)');
    glow.addColorStop(1, 'rgba(155,140,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, 300);

    // Time bar
    const ratio = clampNumber(this._timeLeft / Math.max(1, this._roundTime + 4), 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.beginPath();
    ctx.roundRect(28, 110, W - 56, 12, 6);
    ctx.fill();
    ctx.fillStyle = this._timeLeft < 3 ? '#ff4d6d' : '#35e3c3';
    ctx.beginPath();
    ctx.roundRect(28, 110, Math.max(8, (W - 56) * ratio), 12, 6);
    ctx.fill();

    // Prompt
    drawOutlinedText(ctx, 'TAP EVERY', 40, 40, { size: 20, fill: '#b8afd4', align: 'left', stroke: '#090713', lineWidth: 4 });
    ctx.font = '46px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff9ee';
    ctx.fillText(this._target, 172, 42);
    drawOutlinedText(ctx, `${this._found}/${this._matchCount} FOUND`, W - 36, 40, {
      size: 22,
      fill: '#ffd23f',
      align: 'right',
    });
    drawOutlinedText(ctx, `${Math.ceil(this._timeLeft)}s`, W - 36, 76, {
      size: 22,
      fill: this._timeLeft < 3 ? '#ff4d6d' : '#35e3c3',
      align: 'right',
    });

    // Board tiles
    const player = this.activePlayer;
    const shakeX = this._shake > 0 ? Math.sin(this._shake * 90) * 6 : 0;
    ctx.save();
    ctx.translate(shakeX, 0);
    for (let i = 0; i < this._tiles.length; i += 1) {
      const tile = this._tiles[i];
      const col = i % COLS;
      const row = Math.floor(i / COLS);
      const x = BOARD_X + col * (TILE_W + GAP);
      const y = BOARD_Y + row * (TILE_H + GAP);
      const isTarget = tile.emoji === this._target;
      ctx.save();
      if (tile.found) {
        ctx.globalAlpha = 0.4;
      }
      ctx.fillStyle = tile.found ? '#35e3c3' : '#251c4c';
      ctx.beginPath();
      ctx.roundRect(x, y, TILE_W, TILE_H, 16);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = tile.found ? '#35e3c3' : (isTarget && player && !player.isAI && this.lifecycle === 'playing' ? 'rgba(255,210,63,0.4)' : '#41356f');
      ctx.stroke();
      if (!tile.found) {
        ctx.font = '44px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fff9ee';
        ctx.fillText(tile.emoji, x + TILE_W / 2, y + TILE_H / 2 + 2);
      } else {
        drawOutlinedText(ctx, '✓', x + TILE_W / 2, y + TILE_H / 2, { size: 36, fill: '#090713', lineWidth: 0 });
      }
      ctx.restore();
    }
    // Keyboard selector
    if (player && !player.isAI && this.lifecycle === 'playing' && !this._resolved) {
      const col = this._cursor % COLS;
      const row = Math.floor(this._cursor / COLS);
      const x = BOARD_X + col * (TILE_W + GAP);
      const y = BOARD_Y + row * (TILE_H + GAP);
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(x - 4, y - 4, TILE_W + 8, TILE_H + 8, 18);
      ctx.stroke();
    }
    ctx.restore();

    drawParticles(ctx, this._particles);

    if (this._flash > 0 && this._flashText) {
      drawOutlinedText(ctx, this._flashText, W / 2, 86, {
        size: 30,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    // Footer scoreboard
    ctx.fillStyle = 'rgba(9,7,19,0.55)';
    ctx.beginPath();
    ctx.roundRect(20, H - 64, W - 40, 46, 14);
    ctx.fill();
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 41, { size: 20, fill: '#ffd23f' });
  }
}
