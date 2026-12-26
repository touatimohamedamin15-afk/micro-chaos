/**
 * Frog Hop — hop across drifting logs and lily pads, snap up insects, and
 * reach the far bank before the shrinking timer runs out.
 * Each player takes one 12-second turn per round; highest score after three
 * rounds wins (sudden-death tiebreak rounds if needed).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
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
const NEAR_BANK_Y = 468;
const FAR_BANK_Y = 126;
const HOP_RANGE = 185;
const HOP_TIME = 0.22;
const TURN_TIME = 12;
const LIVES = 3;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const BANK_BONUS = 20;

const ROWS = [
  { y: 178, kind: 'pads' },
  { y: 244, kind: 'logs', dir: 1, speed: 74 },
  { y: 310, kind: 'pads' },
  { y: 376, kind: 'logs', dir: -1, speed: 86 },
  { y: 432, kind: 'logs', dir: 1, speed: 60 },
];

const AI_STRATEGY = Object.freeze({
  easy: { think: 0.85, noise: 110, range: 0.8 },
  medium: { think: 0.6, noise: 55, range: 0.9 },
  hard: { think: 0.42, noise: 14, range: 1 },
});

export class FrogHopGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._pads = [];
    this._logs = [];
    this._insects = [];
    this._particles = [];
    this._frog = null;
    this._timeLeft = TURN_TIME;
    this._lives = LIVES;
    this._turnResolved = true;
    this._ended = false;
    this._support = null;
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game frog-hop-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">RIVER CROSSING - HOP, DON'T SPLASH</span>
            <p class="arcade-subtitle">Hop onto lily pads and drift with logs. Lure insects for bonus points and reach the far bank for +20.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Frog Hop. Tap a spot to hop there across the river."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap where you want to hop. <strong>Keyboard:</strong> arrow keys / WASD hop one step in that direction.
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
      this._hopToward(point.x, point.y);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      const player = this.activePlayer;
      if (!player || player.isAI || this.lifecycle !== 'playing') return;
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      let dx = 0;
      let dy = 0;
      if (layout.left.includes(event.code)) dx = -1;
      else if (layout.right.includes(event.code)) dx = 1;
      else if (layout.up.includes(event.code)) dy = -1;
      else if (layout.down.includes(event.code)) dy = 1;
      if (dx || dy) {
        event.preventDefault();
        this._hopToward(this._frog.x + dx * 110, this._frog.y + dy * 70);
      }
    });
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
    this._pads = [];
    this._logs = [];
    this._insects = [];
    this._particles = [];
    this._frog = null;
    this._canvas = null;
    this._ctx = null;
  }

  _buildRiver() {
    this._pads = [];
    this._logs = [];
    for (const row of ROWS) {
      if (row.kind === 'pads') {
        for (let x = 130; x < W; x += 205) {
          this._pads.push({ x: x + rand(-24, 24), y: row.y, r: 46, wobble: rand(0, TAU) });
        }
      } else {
        for (let i = 0; i < 3; i += 1) {
          const w = rand(128, 170);
          this._logs.push({
            x: (i * (W / 3)) + rand(0, 130),
            y: row.y + rand(-6, 6),
            w,
            h: 42,
            dir: row.dir,
            speed: row.speed * rand(0.85, 1.15),
          });
        }
      }
    }
    this._spawnInsects();
  }

  _spawnInsects() {
    this._insects = [];
    const spots = [...this._pads.map((p) => ({ kind: 'pad', ref: p })), ...this._logs.map((l) => ({ kind: 'log', ref: l }))];
    const shuffled = spots.sort(() => Math.random() - 0.5);
    for (let i = 0; i < Math.min(6, shuffled.length); i += 1) {
      const spot = shuffled[i];
      this._insects.push({
        kind: spot.kind,
        ref: spot.ref,
        offsetX: spot.kind === 'log' ? rand(-spot.ref.w * 0.28, spot.ref.w * 0.28) : rand(-18, 18),
        value: [5, 10, 15][i % 3],
        bob: rand(0, TAU),
      });
    }
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._buildRiver();
    this._timeLeft = TURN_TIME;
    this._lives = LIVES;
    this._turnResolved = false;
    this._support = null;
    this._flash = 0;
    this._frog = {
      x: W / 2,
      y: NEAR_BANK_Y + 34,
      fromX: W / 2,
      fromY: NEAR_BANK_Y + 34,
      toX: W / 2,
      toY: NEAR_BANK_Y + 34,
      t: 1,
      hopping: false,
      facing: -Math.PI / 2,
      playerId: player.id,
      color: player.color || '#35e3c3',
      isAI: player.isAI,
      difficulty: player.difficulty || this.difficulty || 'easy',
    };
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _scheduleAi(player) {
    if (this._turnResolved || this._ended) return;
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this.setGameTimeout(() => {
      if (this._ended || this.turnResolvedCheck(player)) return;
      this._aiHop(player, strategy);
    }, strategy.think * 1000);
  }

  turnResolvedCheck(player) {
    return this._turnResolved || this.lifecycle !== 'playing' || this.activePlayer?.id !== player.id || !this._frog;
  }

  _aiHop(player, strategy) {
    const frog = this._frog;
    if (!frog) return;
    if (frog.hopping) {
      this._scheduleAi(player);
      return;
    }
    const candidates = [];
    if (frog.y - FAR_BANK_Y < HOP_RANGE * 0.95) {
      candidates.push({ x: clampNumber(frog.x + rand(-60, 60), 80, W - 80), y: FAR_BANK_Y - 24, value: 100 });
    }
    for (const pad of this._pads) {
      const d = Math.hypot(pad.x - frog.x, pad.y - frog.y);
      if (d <= HOP_RANGE * strategy.range && d > 30) {
        candidates.push({ x: pad.x, y: pad.y, value: (frog.y - pad.y) * 0.9 + rand(-strategy.noise, strategy.noise) });
      }
    }
    for (const log of this._logs) {
      const lx = log.x + log.dir * log.speed * HOP_TIME;
      const d = Math.hypot(lx - frog.x, log.y - frog.y);
      if (d <= HOP_RANGE * strategy.range && d > 30) {
        candidates.push({ x: lx, y: log.y, value: (frog.y - log.y) * 0.9 + rand(-strategy.noise, strategy.noise) });
      }
    }
    // Prefer hops that grab an insect.
    for (const insect of this._insects) {
      const ix = this._insectX(insect);
      const iy = insect.ref.y;
      const d = Math.hypot(ix - frog.x, iy - frog.y);
      if (d <= HOP_RANGE * strategy.range && d > 20) {
        candidates.push({ x: ix, y: iy, value: insect.value * 4 + (frog.y - iy) * 0.5 + rand(-strategy.noise, strategy.noise) });
      }
    }
    if (!candidates.length) {
      // No forward option — nudge to a safe-looking spot sideways.
      this._scheduleAi(player);
      return;
    }
    candidates.sort((a, b) => b.value - a.value);
    const target = candidates[0];
    this._hopToward(target.x, target.y);
  }

  _insectX(insect) {
    return insect.kind === 'log' ? insect.ref.x + insect.offsetX : insect.ref.x + insect.offsetX;
  }

  _hopToward(tx, ty) {
    const frog = this._frog;
    if (!frog || frog.hopping || this._turnResolved || this._ended) return;
    let dx = tx - frog.x;
    let dy = ty - frog.y;
    let len = Math.hypot(dx, dy);
    if (len < 18) return;
    if (len > HOP_RANGE) {
      dx = (dx / len) * HOP_RANGE;
      dy = (dy / len) * HOP_RANGE;
      len = HOP_RANGE;
    }
    const targetX = clampNumber(frog.x + dx, 34, W - 34);
    const targetY = clampNumber(frog.y + dy, FAR_BANK_Y - 40, NEAR_BANK_Y + 46);
    frog.fromX = frog.x;
    frog.fromY = frog.y;
    frog.toX = targetX;
    frog.toY = targetY;
    frog.t = 0;
    frog.hopping = true;
    frog.facing = Math.atan2(dy, dx);
    this._support = null;
  }

  _findSupport(x, y) {
    if (y <= FAR_BANK_Y || y >= NEAR_BANK_Y) return { bank: true };
    for (const pad of this._pads) {
      const dx = (x - pad.x) / (pad.r * 0.88);
      const dy = (y - pad.y) / 34;
      if (dx * dx + dy * dy <= 1) return { pad };
    }
    for (const log of this._logs) {
      if (Math.abs(y - log.y) <= log.h * 0.62 && Math.abs(x - log.x) <= log.w * 0.5) return { log };
    }
    return null;
  }

  _land() {
    const frog = this._frog;
    if (!frog || this._turnResolved) return;

    if (frog.y <= FAR_BANK_Y + 2) {
      frog.y = FAR_BANK_Y - 22;
      this._flash = 0.9;
      this._flashText = `ROOST! +${BANK_BONUS}`;
      this._flashColor = '#ffd23f';
      const next = (this.scores.get(frog.playerId) || 0) + BANK_BONUS;
      this.scores.set(frog.playerId, next);
      this.emitScoreUpdate(frog.playerId, next);
      spawnBurst(this._particles, frog.x, frog.y, '#ffd23f', 26, { speed: 230, life: 0.65, size: 5 });
      this._endTurn(frog.playerId, 620);
      return;
    }

    const support = this._findSupport(frog.x, frog.y);
    if (!support) {
      // Splash!
      this._lives -= 1;
      this._flash = 0.7;
      this._flashText = this._lives > 0 ? `SPLASH! ${this._lives} lives left` : 'SPLASH! Out of lives';
      this._flashColor = '#59d8ff';
      spawnBurst(this._particles, frog.x, frog.y, '#59d8ff', 18, { speed: 190, life: 0.5, size: 4 });
      frog.x = W / 2;
      frog.y = NEAR_BANK_Y + 34;
      frog.fromX = frog.x;
      frog.fromY = frog.y;
      frog.toX = frog.x;
      frog.toY = frog.y;
      frog.t = 1;
      this._support = null;
      this._updatePills(this.activePlayer);
      if (this._lives <= 0) {
        this._endTurn(frog.playerId, 480);
      } else if (frog.isAI) {
        this._scheduleAi(this.getPlayer(frog.playerId));
      }
      return;
    }

    this._support = support.bank ? null : support;
    if (support.bank) this._support = { bank: true };

    // Collect insects within reach.
    for (let i = this._insects.length - 1; i >= 0; i -= 1) {
      const insect = this._insects[i];
      const ix = this._insectX(insect);
      const iy = insect.ref.y;
      if (Math.hypot(ix - frog.x, iy - frog.y) <= 48) {
        const next = (this.scores.get(frog.playerId) || 0) + insect.value;
        this.scores.set(frog.playerId, next);
        this.emitScoreUpdate(frog.playerId, next);
        this._flash = 0.45;
        this._flashText = `+${insect.value} BUG`;
        this._flashColor = '#fff9ee';
        spawnBurst(this._particles, ix, iy, '#ffd23f', 10, { speed: 130, life: 0.4, size: 3 });
        this._insects.splice(i, 1);
      }
    }
    this._updatePills(this.activePlayer);

    if (frog.isAI) this._scheduleAi(this.getPlayer(frog.playerId));
  }

  _endTurn(playerId, delay = 0) {
    if (this._turnResolved) return;
    this._turnResolved = true;
    const player = this.getPlayer(playerId);
    if (!player) return;
    const finish = () => {
      if (this._ended || this.lifecycle !== 'playing') return;
      const index = this.players.findIndex((p) => p.id === playerId);
      const nextIndex = (index + 1) % this.players.length;
      if (nextIndex === 0) {
        this.round += 1;
        const values = this.players.map((p) => this.scores.get(p.id) || 0);
        const top = Math.max(...values);
        const tied = values.filter((v) => v === top).length > 1;
        if (this.round > BASE_ROUNDS && (!tied || this.round > MAX_ROUNDS)) {
          this._finishMatch();
          return;
        }
      }
      const next = this.players[nextIndex];
      if (next) this.emitTurnEnd(next);
    };
    if (delay > 0) this.setGameTimeout(finish, delay);
    else finish();
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} hopped home with ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round - 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, MAX_ROUNDS)}/${BASE_ROUNDS}`;
    if (this._pillTurn && player) {
      this._pillTurn.textContent = `${player.name} - ${Math.ceil(this._timeLeft)}s - ${Math.max(0, this._lives)} lives`;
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

  _step(dt) {
    if (this._phase !== 'playing' || this.lifecycle !== 'playing') return;
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);

    // Logs drift
    for (const log of this._logs) {
      log.x += log.dir * log.speed * dt;
      if (log.dir > 0 && log.x - log.w / 2 > W + 30) log.x = -log.w / 2 - 30;
      if (log.dir < 0 && log.x + log.w / 2 < -30) log.x = W + log.w / 2 + 30;
    }

    const frog = this._frog;
    if (frog) {
      if (frog.hopping) {
        frog.t += dt / HOP_TIME;
        if (frog.t >= 1) {
          frog.t = 1;
          frog.x = frog.toX;
          frog.y = frog.toY;
          frog.hopping = false;
          this._land();
        } else {
          frog.x = frog.fromX + (frog.toX - frog.fromX) * frog.t;
          frog.y = frog.fromY + (frog.toY - frog.fromY) * frog.t - Math.sin(frog.t * Math.PI) * 26;
        }
      } else if (this._support?.log) {
        frog.x += this._support.log.dir * this._support.log.speed * dt;
        frog.x = clampNumber(frog.x, 30, W - 30);
      }

      if (!this._turnResolved && this.lifecycle === 'playing') {
        this._timeLeft = Math.max(0, this._timeLeft - dt);
        this._updatePills(this.activePlayer);
        if (this._timeLeft <= 0) {
          this._flash = 0.6;
          this._flashText = "TIME'S UP";
          this._flashColor = '#ff9f43';
          this._endTurn(frog.playerId, 300);
        }
      }
    }

    stepParticles(this._particles, dt, 2.2);
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Banks
    ctx.fillStyle = '#123326';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1f5a3c';
    ctx.fillRect(0, 0, W, FAR_BANK_Y);
    ctx.fillRect(0, NEAR_BANK_Y, W, H - NEAR_BANK_Y);
    drawOutlinedText(ctx, 'FAR BANK  +20', W / 2, FAR_BANK_Y / 2, { size: 22, fill: '#ffd23f' });

    // River
    const river = ctx.createLinearGradient(0, FAR_BANK_Y, 0, NEAR_BANK_Y);
    river.addColorStop(0, '#134b78');
    river.addColorStop(1, '#0c2f50');
    ctx.fillStyle = river;
    ctx.fillRect(0, FAR_BANK_Y, W, NEAR_BANK_Y - FAR_BANK_Y);
    ctx.strokeStyle = '#59d8ff';
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i += 1) {
      const y = FAR_BANK_Y + 28 + i * 66;
      ctx.beginPath();
      for (let x = 0; x <= W; x += 32) {
        const yy = y + Math.sin((x + performance.now() / 26) / 46 + i) * 4;
        if (x === 0) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }

    // Lily pads
    for (const pad of this._pads) {
      const pulse = 1 + Math.sin(performance.now() / 420 + pad.wobble) * 0.03;
      ctx.save();
      ctx.translate(pad.x, pad.y);
      ctx.scale(pulse, pulse * 0.76);
      ctx.fillStyle = '#2fa66e';
      ctx.beginPath();
      ctx.arc(0, 0, pad.r, 0.24, TAU - 0.24);
      ctx.lineTo(0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0e5c3c';
      ctx.stroke();
      ctx.restore();
    }

    // Logs
    for (const log of this._logs) {
      ctx.fillStyle = '#8a5a2b';
      ctx.beginPath();
      ctx.roundRect(log.x - log.w / 2, log.y - log.h / 2, log.w, log.h, 16);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#3d2410';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(61,36,16,0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(log.x - log.w / 2 + 16, log.y);
      ctx.lineTo(log.x + log.w / 2 - 16, log.y);
      ctx.stroke();
    }

    // Insects
    for (const insect of this._insects) {
      const ix = this._insectX(insect);
      const iy = insect.ref.y + Math.sin(performance.now() / 240 + insect.bob) * 5;
      ctx.fillStyle = insect.value >= 15 ? '#ffd23f' : insect.value >= 10 ? '#ff9f43' : '#ff6b6b';
      ctx.beginPath();
      ctx.arc(ix, iy, 10, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.fillStyle = '#090713';
      ctx.font = '700 10px "Arial Black", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(insect.value), ix, iy + 1);
    }

    // Frog
    const frog = this._frog;
    if (frog) {
      const squash = frog.hopping ? 1 + Math.sin(frog.t * Math.PI) * 0.18 : 1;
      ctx.save();
      ctx.translate(frog.x, frog.y);
      ctx.scale(1 + (squash - 1) * 0.5, 1 - (squash - 1) * 0.5);
      ctx.fillStyle = frog.color;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // eyes
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(-9, -14, 8, 0, TAU);
      ctx.arc(9, -14, 8, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(-9, -15, 3.4, 0, TAU);
      ctx.arc(9, -15, 3.4, 0, TAU);
      ctx.fill();
      // smile
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 2, 10, 0.15, Math.PI - 0.15);
      ctx.stroke();
      ctx.restore();
    }

    // Human hop preview indicator
    const player = this.activePlayer;
    if (player && !player.isAI && frog && !this._turnResolved && this.lifecycle === 'playing') {
      ctx.strokeStyle = 'rgba(255,249,238,0.4)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 8]);
      ctx.beginPath();
      ctx.arc(frog.x, frog.y, HOP_RANGE, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    drawParticles(ctx, this._particles);

    if (this._flash > 0 && this._flashText) {
      drawOutlinedText(ctx, this._flashText, W / 2, 72, { size: 32, fill: this._flashColor, stroke: '#090713' });
    }

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 20, 30, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      const hint = player.isAI ? `${player.name} is hopping...` : `${player.name}: tap to hop`;
      drawOutlinedText(ctx, `${hint}  ${Math.ceil(this._timeLeft)}s  ${Math.max(0, this._lives)}x`, 20, 62, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 22, { size: 19, fill: '#ffd23f' });
  }
}
