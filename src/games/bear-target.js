/**
 * Bear Target — shooting gallery. Pop the good honey bears (+5), dodge the
 * stinging wasps (-5) and never shoot the bombs (-10).
 * Each player gets one 12-second turn per round, three rounds total.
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
const TURN_TIME = 12;
const TARGET_LIFE = 1.9;
const TARGET_R = 34;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;

const TYPES = Object.freeze({
  good: { emoji: '🐻', value: 5, color: '#ffd23f', weight: 0.6 },
  bad: { emoji: '🐝', value: -5, color: '#ff9f43', weight: 0.28 },
  bomb: { emoji: '💣', value: -10, color: '#ff4d6d', weight: 0.12 },
});

const AI_STRATEGY = Object.freeze({
  easy: { interval: 620, goodBias: 0.45, jitter: 70 },
  medium: { interval: 500, goodBias: 0.8, jitter: 38 },
  hard: { interval: 400, goodBias: 0.97, jitter: 16 },
});

export class BearTargetGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._targets = [];
    this._spawnTimer = 0;
    this._timeLeft = TURN_TIME;
    this._turnIndex = 0;
    this._ended = false;
    this._crosshair = { x: W / 2, y: H / 2 };
    this._particles = [];
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._aiTimer = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game bear-target-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">HONEY GALLERY - POP THE RIGHT TARGETS</span>
            <p class="arcade-subtitle">Shoot honey bears for +5. Wasps cost you 5, bombs cost 10. Each turn is a 12-second spree.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Bear Target shooting gallery. Tap targets to shoot them."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap a target to shoot it. <strong>Keyboard:</strong> move crosshair with arrows/WASD, Space fires.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointermove', (event) => {
      if (this.lifecycle !== 'playing') return;
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._crosshair = { x: point.x, y: point.y };
    });
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._crosshair = { x: point.x, y: point.y };
      this._shoot(player, point.x, point.y);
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
    this._targets = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._targets = [];
    this._spawnTimer = 0.25;
    this._timeLeft = TURN_TIME;
    this._aiTimer = 0.4;
    this._flash = 0;
    this._keyFireHeld = false;
    this._keys.clear();
    this._updatePills(player);
  }

  _spawnTarget() {
    const roll = Math.random();
    let typeKey = 'good';
    if (roll > 0.6 + 0.28) typeKey = 'bomb';
    else if (roll > 0.6) typeKey = 'bad';
    const def = TYPES[typeKey];
    let x;
    let y;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      x = rand(110, W - 110);
      y = rand(110, H - 140);
      if (this._targets.every((t) => Math.hypot(t.x - x, t.y - y) > TARGET_R * 2.6)) break;
    }
    this._targets.push({
      key: typeKey,
      emoji: def.emoji,
      value: def.value,
      color: def.color,
      x,
      y,
      life: TARGET_LIFE,
      age: 0,
      scale: 0,
      phase: rand(0, TAU),
    });
  }

  _shoot(player, x, y) {
    if (this._ended || this.lifecycle !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    // Find the closest target under the shot.
    let hit = null;
    let hitDist = Infinity;
    for (const t of this._targets) {
      if (t.scale < 0.35) continue;
      const d = Math.hypot(t.x - x, t.y - y);
      if (d <= TARGET_R + 10 && d < hitDist) {
        hit = t;
        hitDist = d;
      }
    }
    spawnBurst(this._particles, x, y, hit ? hit.color : '#d8d2c4', 8, { speed: 160, life: 0.3, size: 3 });
    if (!hit) {
      this._flash = 0.22;
      this._flashText = 'MISS';
      this._flashColor = '#d8d2c4';
      return;
    }
    this._targets = this._targets.filter((t) => t !== hit);
    const next = (this.scores.get(player.id) || 0) + hit.value;
    this.scores.set(player.id, next);
    this.emitScoreUpdate(player.id, next);
    this._flash = 0.3;
    this._flashText = `${hit.value > 0 ? '+' : ''}${hit.value} ${hit.key.toUpperCase()}`;
    this._flashColor = hit.color;
    spawnBurst(this._particles, hit.x, hit.y, hit.color, hit.value > 0 ? 18 : 12, { speed: 200, life: 0.5, size: 4 });
    this._updatePills(player);
  }

  _aiThink(dt, player) {
    this._aiTimer -= dt;
    if (this._aiTimer > 0) return;
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this._aiTimer = strategy.interval / 1000 + rand(-0.08, 0.12);

    const ready = this._targets.filter((t) => t.scale > 0.5);
    if (!ready.length) return;
    const good = ready.filter((t) => t.value > 0);
    let choice = null;
    if (good.length && Math.random() < strategy.goodBias) {
      choice = player.difficulty === 'hard'
        ? good.reduce((best, t) => (t.life > best.life ? t : best), good[0])
        : pickRandom(good);
    } else {
      choice = pickRandom(ready);
    }
    if (!choice) return;
    const jitterX = rand(-strategy.jitter, strategy.jitter);
    const jitterY = rand(-strategy.jitter, strategy.jitter);
    this._crosshair = { x: choice.x + jitterX, y: choice.y + jitterY };
    this._shoot(player, choice.x + jitterX, choice.y + jitterY);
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

    this._timeLeft = Math.max(0, this._timeLeft - dt);
    if (this._pillTurn) this._pillTurn.textContent = `${player.name} - ${Math.ceil(this._timeLeft)}s`;
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);

    // Human keyboard crosshair + fire
    if (!player.isAI) {
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      const has = (codes) => codes.some((c) => this._keys.has(c));
      const speed = 520 * dt;
      if (has(layout.left)) this._crosshair.x -= speed;
      if (has(layout.right)) this._crosshair.x += speed;
      if (has(layout.up)) this._crosshair.y -= speed;
      if (has(layout.down)) this._crosshair.y += speed;
      this._crosshair.x = clampNumber(this._crosshair.x, 0, W);
      this._crosshair.y = clampNumber(this._crosshair.y, 0, H);
      if (has(layout.action)) {
        if (!this._keyFireHeld) {
          this._keyFireHeld = true;
          this._shoot(player, this._crosshair.x, this._crosshair.y);
        }
      } else {
        this._keyFireHeld = false;
      }
    } else {
      this._aiThink(dt, player);
    }

    // Spawn new targets
    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0 && this._targets.length < 6) {
      this._spawnTarget();
      this._spawnTimer = rand(0.42, 0.72);
    }

    // Age targets
    for (const t of this._targets) {
      t.age += dt;
      t.life -= dt;
      t.scale = clampNumber(Math.min(t.age * 6, t.life * 5), 0, 1);
    }
    this._targets = this._targets.filter((t) => t.life > 0);

    stepParticles(this._particles, dt, 2.2);

    if (this._timeLeft <= 0) this._finishTurn(player);
  }

  _finishTurn(player) {
    if (this._ended) return;
    const index = this.players.findIndex((p) => p.id === player.id);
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
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} bagged ${maxScore} points in the gallery!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round - 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, MAX_ROUNDS)}/${BASE_ROUNDS}`;
    if (this._pillTurn && player) this._pillTurn.textContent = `${player.name} - ${Math.ceil(this._timeLeft)}s`;
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Gallery wall
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#221543');
    bg.addColorStop(1, '#0c0719');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,210,63,0.12)';
    ctx.lineWidth = 2;
    for (let x = 120; x < W; x += 120) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 100; y < H; y += 100) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Time bar
    ctx.fillStyle = '#2a2150';
    ctx.fillRect(40, H - 34, W - 80, 14);
    ctx.fillStyle = this._timeLeft < 4 ? '#ff4d6d' : '#35e3c3';
    const ratio = clampNumber(this._timeLeft / TURN_TIME, 0, 1);
    ctx.fillRect(40, H - 34, (W - 80) * ratio, 14);

    // Targets
    for (const t of this._targets) {
      const r = TARGET_R * t.scale;
      ctx.save();
      ctx.translate(t.x, t.y);
      const pulsing = 1 + Math.sin(performance.now() / 120 + t.phase) * 0.04;
      ctx.scale(pulsing, pulsing);
      ctx.fillStyle = t.color;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, 0, TAU);
      ctx.fill();
      ctx.font = `${Math.max(10, Math.round(r * 0.9))}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#090713';
      ctx.fillText(t.emoji, 0, 2);
      // Life ring
      ctx.strokeStyle = t.life < 0.6 ? '#ff4d6d' : 'rgba(255,249,238,0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r + 8, -Math.PI / 2, -Math.PI / 2 + TAU * clampNumber(t.life / TARGET_LIFE, 0, 1));
      ctx.stroke();
      ctx.restore();
    }

    // Crosshair
    const player = this.activePlayer;
    if (player && this.lifecycle === 'playing') {
      const { x, y } = this._crosshair;
      ctx.strokeStyle = player.isAI ? 'rgba(255,77,109,0.8)' : '#fff9ee';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 20, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - 32, y);
      ctx.lineTo(x - 10, y);
      ctx.moveTo(x + 10, y);
      ctx.lineTo(x + 32, y);
      ctx.moveTo(x, y - 32);
      ctx.lineTo(x, y - 10);
      ctx.moveTo(x, y + 10);
      ctx.lineTo(x, y + 32);
      ctx.stroke();
      ctx.fillStyle = player.color || '#ffd23f';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, TAU);
      ctx.fill();
    }

    drawParticles(ctx, this._particles);

    if (this._flash > 0 && this._flashText) {
      drawOutlinedText(ctx, this._flashText, W / 2, 120, {
        size: 34,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 20, 32, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      const hint = player.isAI ? `${player.name} is shooting...` : `${player.name}: tap targets!`;
      drawOutlinedText(ctx, `${hint}  ${Math.ceil(this._timeLeft)}s`, 20, 64, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, 32, { size: 19, fill: '#ffd23f' });
  }
}
