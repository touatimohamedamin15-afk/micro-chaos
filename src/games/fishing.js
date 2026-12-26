/**
 * Fishing — time the reel bar and land fish of varying value.
 * 5 casts per player; highest total points wins.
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
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const CASTS_PER_PLAYER = 5;

// Better fish sit near the middle of the meter.
const CATCH_ZONES = [
  { min: 0.0, max: 0.14, key: 'bomb', value: -20, color: '#ff4d6d', label: 'BOMB' },
  { min: 0.14, max: 0.32, key: 'boot', value: -10, color: '#8d7aa8', label: 'BOOT' },
  { min: 0.32, max: 0.44, key: 'small', value: 5, color: '#59d8ff', label: 'SMALL FISH +5' },
  { min: 0.44, max: 0.56, key: 'large', value: 30, color: '#ffd23f', label: 'GOLDEN FISH +30' },
  { min: 0.56, max: 0.68, key: 'medium', value: 15, color: '#35e3c3', label: 'MEDIUM FISH +15' },
  { min: 0.68, max: 0.86, key: 'small', value: 5, color: '#59d8ff', label: 'SMALL FISH +5' },
  { min: 0.86, max: 1.0, key: 'bomb', value: -20, color: '#ff4d6d', label: 'BOMB' },
];

const AI_STRATEGY = Object.freeze({
  easy: { spread: 0.42, delay: 900 },
  medium: { spread: 0.2, delay: 780 },
  hard: { spread: 0.06, delay: 620 },
});

export class FishingGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this._phase = 'idle';
    this._meter = 0.5;
    this._meterDir = 1;
    this._meterSpeed = 0.9;
    this._castsLeft = CASTS_PER_PLAYER;
    this._castIndex = 0;
    this._turnIndex = 0;
    this._ended = false;
    this._locked = false;
    this._particles = [];
    this._floatText = '';
    this._floatColor = '#fff9ee';
    this._floatTimer = 0;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._acc = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game fishing-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">DEEP SEA REEL - TIME THE STRIKE</span>
            <p class="arcade-subtitle">Stop the reel inside the golden band for a big catch. Bombs and old boots sink your score.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="casts">5 casts left</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Fishing game. Tap when the bobber lines up with the golden fish."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap the water to reel. <strong>Keyboard:</strong> Space / Enter to reel, arrow keys move the bobber when aiming.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillCasts = this.container.querySelector('[data-pill="casts"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const point = stagePoint(event, this._canvas, W, H);
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      // Clicking a spot on the meter rail nudges the bobber there before reeling.
      if (point.x > 120 && point.x < 200 && point.y > 120 && point.y < 520) {
        const rel = clampNumber((point.y - 140) / 360, 0, 1);
        this._meter = rel;
      }
      this._reel(player);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
      const player = this.activePlayer;
      if (!player || player.isAI || this.lifecycle !== 'playing') return;
      if (event.code === 'Space' || event.code === 'Enter') {
        event.preventDefault();
        this._reel(player);
      }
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
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._castsLeft = CASTS_PER_PLAYER;
    this._castIndex = 0;
    this._locked = false;
    this._meter = rand(0.1, 0.4);
    this._meterDir = Math.random() < 0.5 ? 1 : -1;
    this._meterSpeed = 0.85 + Math.random() * 0.35;
    this._floatTimer = 0;
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _scheduleAi(player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._locked) return;
      if (this.activePlayer?.id !== player.id) return;
      // Don't pre-lock here: _reel() takes the lock itself, and its guard
      // rejects casts while _locked is set.
      // AI tries to line the meter up near the golden zone, with tiered error.
      const target = clampNumber(0.5 + rand(-strategy.spread, strategy.spread), 0, 1);
      const animate = () => {
        if (this._ended || this.lifecycle !== 'playing' || this._locked) return;
        if (this.activePlayer?.id !== player.id) return;
        const diff = target - this._meter;
        // The live meter keeps bouncing between 40ms steps, so "close enough"
        // must be wider than one frame of drift or this loop can chase the
        // target forever without ever landing.
        if (Math.abs(diff) <= 0.07) {
          this._reel(player);
          return;
        }
        this._meter = clampNumber(this._meter + Math.sign(diff) * Math.min(Math.abs(diff), 0.09), 0, 1);
        this.setGameTimeout(animate, 40);
      };
      animate();
    }, strategy.delay);
  }

  _reel(player) {
    if (this._ended || this._locked || this.lifecycle !== 'playing') return;
    if (player.isAI && this.activePlayer?.id !== player.id) return;
    if (!player.isAI && (this.activePlayer?.id !== player.id || this.lifecycle !== 'playing')) return;
    this._locked = true;
    const zone = CATCH_ZONES.find((z) => this._meter >= z.min && this._meter < z.max) || CATCH_ZONES[0];
    const next = (this.scores.get(player.id) || 0) + zone.value;
    this.scores.set(player.id, next);
    this.emitScoreUpdate(player.id, next);

    this._floatText = `${zone.label}`;
    this._floatColor = zone.color;
    this._floatTimer = 1.0;
    if (zone.value > 0) {
      spawnBurst(this._particles, W / 2 + 60, 320, zone.color, 14, { speed: 150, life: 0.6, size: 4 });
    } else {
      spawnBurst(this._particles, W / 2 + 60, 320, '#ff4d6d', 12, { speed: 130, life: 0.5, size: 4 });
    }

    this._castIndex += 1;
    this._castsLeft -= 1;
    this._updatePills(player);

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (this._castsLeft <= 0) {
        this._advanceTurn(player);
      } else {
        this._locked = false;
        this._floatTimer = 0;
        this._meter = rand(0.08, 0.35);
        this._meterDir = 1;
        if (player.isAI) this._scheduleAi(player);
      }
    }, 620);
  }

  _advanceTurn(player) {
    const index = this.players.findIndex((p) => p.id === player.id);
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      // Everyone has cast. Finish the match.
      this._finishMatch();
      return;
    }
    const next = this.players[nextIndex];
    this.emitTurnEnd(next);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = maxScore <= 0
      ? 'Not a single keeper - the pond wins this one.'
      : `${winners.map((w) => w.name).join(' & ')} landed the biggest haul (${maxScore} pts)!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillCasts) this._pillCasts.textContent = `${this._castsLeft} cast${this._castsLeft === 1 ? '' : 's'} left`;
    if (this._pillTurn && player) this._pillTurn.textContent = player.name;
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
    if (this._phase === 'playing' && !this._locked && this.lifecycle === 'playing') {
      this._meter += this._meterDir * this._meterSpeed * dt;
      if (this._meter >= 1) {
        this._meter = 1;
        this._meterDir = -1;
      } else if (this._meter <= 0) {
        this._meter = 0;
        this._meterDir = 1;
      }
    }
    if (this._floatTimer > 0) this._floatTimer = Math.max(0, this._floatTimer - dt);
    stepParticles(this._particles, dt, 2.2);
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Sky + water backdrop
    const sky = ctx.createLinearGradient(0, 0, 0, 140);
    sky.addColorStop(0, '#2b1b57');
    sky.addColorStop(1, '#3b2a72');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, 140);
    const water = ctx.createLinearGradient(0, 140, 0, H);
    water.addColorStop(0, '#0e4a6e');
    water.addColorStop(1, '#061f33');
    ctx.fillStyle = water;
    ctx.fillRect(0, 140, W, H - 140);

    // Wavy surface line
    ctx.strokeStyle = '#59d8ff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 24) {
      const y = 140 + Math.sin((x + performance.now() / 30) / 40) * 6;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Meter rail on the left
    const railX = 150;
    const railTop = 140;
    const railH = 360;
    ctx.fillStyle = '#0b0820';
    ctx.fillRect(railX - 22, railTop, 44, railH);
    for (const zone of CATCH_ZONES) {
      ctx.fillStyle = zone.color;
      ctx.globalAlpha = zone.value > 0 ? 0.85 : 0.45;
      ctx.fillRect(railX - 18, railTop + zone.min * railH + 1, 36, (zone.max - zone.min) * railH - 2);
      ctx.globalAlpha = 1;
    }
    // Highlight the golden zone
    ctx.strokeStyle = '#fff9ee';
    ctx.lineWidth = 2;
    const gold = CATCH_ZONES[3];
    ctx.strokeRect(railX - 20, railTop + gold.min * railH, 40, (gold.max - gold.min) * railH);

    // Bobber marker
    const bobY = railTop + this._meter * railH;
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(railX, bobY, 13, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Casting line + bobber in the water
    const waterBobX = W / 2 + 60;
    const waterBobY = 250 + Math.sin(performance.now() / 260) * 10;
    ctx.strokeStyle = '#d8d2c4';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W - 90, 60);
    ctx.quadraticCurveTo(W / 2 + 120, 90, waterBobX, waterBobY);
    ctx.stroke();
    ctx.fillStyle = '#ff4d6d';
    ctx.beginPath();
    ctx.arc(waterBobX, waterBobY, 11, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#fff9ee';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Fish silhouettes swimming in the background
    const t = performance.now() / 1000;
    for (let i = 0; i < 5; i += 1) {
      const fx = ((t * (24 + i * 9) + i * 210) % (W + 160)) - 80;
      const fy = 230 + i * 68 + Math.sin(t + i) * 12;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(53,227,195,0.28)' : 'rgba(89,216,255,0.22)';
      ctx.beginPath();
      ctx.ellipse(fx, fy, 26, 12, 0, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(fx - 22, fy);
      ctx.lineTo(fx - 40, fy - 12);
      ctx.lineTo(fx - 40, fy + 12);
      ctx.closePath();
      ctx.fill();
    }

    // Catch float text
    if (this._floatTimer > 0) {
      drawOutlinedText(ctx, this._floatText, waterBobX, waterBobY - 44, {
        size: 26,
        fill: this._floatColor,
        stroke: '#090713',
      });
    }

    drawParticles(ctx, this._particles);

    // HUD
    const player = this.activePlayer;
    drawOutlinedText(ctx, `Casts left: ${this._castsLeft}`, 24, 34, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      const yourTurn = player.isAI ? `${player.name} is casting...` : `${player.name}: tap to reel!`;
      drawOutlinedText(ctx, yourTurn, 24, 66, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 24, { size: 19, fill: '#ffd23f' });
  }
}
