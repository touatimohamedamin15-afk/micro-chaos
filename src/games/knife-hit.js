/**
 * Knife Hit — fling knives at a spinning log without striking the ones
 * already buried in it. Six throws per turn; a collision ends the turn.
 * Each knife that sticks is worth +1. Three rounds, tiebreak rounds if needed.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  angleDelta,
  rand,
  fitArcadeCanvas,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const CX = W / 2;
const CY = H / 2 - 16;
const WHEEL_R = 175;
const KNIFE_LEN = 62;
const THROWS_PER_TURN = 6;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const BASE_SPIN = 1.15;
const KNIFE_FLIGHT = 0.12;
const COLLISION_ARC = 0.34;
const LAND_RADIUS = WHEEL_R - 26;
const LAND_ANGLE = Math.PI / 2; // knives land at the bottom of the wheel

const AI_STRATEGY = Object.freeze({
  easy: { delay: [520, 1300], smart: 0.15, clearance: 0.4 },
  medium: { delay: [420, 1000], smart: 0.6, clearance: 0.48 },
  hard: { delay: [320, 760], smart: 0.95, clearance: 0.55 },
});

export class KnifeHitGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._wheelAngle = 0;
    this._spin = BASE_SPIN;
    this._knives = [];
    this._flying = [];
    this._throwsLeft = THROWS_PER_TURN;
    this._ended = false;
    this._cooldown = 0;
    this._turnIndex = 0;
    this._particles = [];
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game knife-hit-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">SPINNING LOG - STICK SIX KNIVES</span>
            <p class="arcade-subtitle">One tap throws a knife straight up. Never hit a blade already in the wheel - it ends your turn.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Knife Hit. Tap to throw a knife at the spinning wheel."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap anywhere to throw. <strong>Keyboard:</strong> Space / Enter throws for the active player.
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
      this._throwKnife(player);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
      if (event.code === 'Space' || event.code === 'Enter') {
        const player = this.activePlayer;
        if (player && !player.isAI && this.lifecycle === 'playing') {
          event.preventDefault();
          this._throwKnife(player);
        }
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
    this._knives = [];
    this._flying = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._knives = [];
    this._flying = [];
    this._throwsLeft = THROWS_PER_TURN;
    this._spin = BASE_SPIN;
    this._cooldown = 0;
    this._flash = 0;
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _localAngleOfLanding(worldAngle) {
    let local = (LAND_ANGLE - worldAngle) % TAU;
    if (local < 0) local += TAU;
    return local;
  }

  _minClearance(localAngle) {
    let min = Math.PI;
    for (const knife of this._knives) {
      const d = Math.abs(angleDelta(knife.local, localAngle));
      if (d < min) min = d;
    }
    return min;
  }

  _scheduleAi(player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    const [minD, maxD] = strategy.delay;
    let delay = rand(minD, maxD);
    if (Math.random() < strategy.smart) {
      // Scan upcoming moments for the widest gap.
      let bestT = 0.3;
      let bestClear = -1;
      for (let t = 0.25; t <= maxD / 1000 + 2.4; t += 0.05) {
        const worldAtLanding = this._wheelAngle + this._spin * (t + KNIFE_FLIGHT);
        const local = this._localAngleOfLanding(worldAtLanding);
        const clear = this._minClearance(local);
        if (clear > bestClear) {
          bestClear = clear;
          bestT = t;
        }
      }
      if (bestClear >= strategy.clearance) delay = bestT * 1000;
    }
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (this.activePlayer?.id !== player.id) return;
      this._throwKnife(player);
    }, delay);
  }

  _throwKnife(player) {
    if (this._ended || this.lifecycle !== 'playing') return;
    if (this._cooldown > 0 || this._throwsLeft <= 0) return;
    if (this.activePlayer?.id !== player.id) return;
    if (this._flying.length > 0) return;
    this._cooldown = 0.22;
    this._flying.push({
      playerId: player.id,
      color: player.color || '#ffd23f',
      t: 0,
      duration: KNIFE_FLIGHT,
      startY: H - 18,
      endY: CY + LAND_RADIUS,
    });
  }

  _resolveLanding(flight) {
    const player = this.getPlayer(flight.playerId);
    const local = this._localAngleOfLanding(this._wheelAngle);
    const clearance = this._minClearance(local);
    if (clearance < COLLISION_ARC) {
      // Clash!
      this._flash = 0.5;
      this._flashText = 'CLASH! TURN OVER';
      this._flashColor = '#ff4d6d';
      spawnBurst(this._particles, CX, CY + LAND_RADIUS, '#ff4d6d', 16, { speed: 220, life: 0.5, size: 4 });
      this._throwsLeft = 0;
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing') return;
        this._finishTurn(player);
      }, 520);
      return;
    }

    this._knives.push({ local, ownerId: flight.playerId, color: flight.color });
    this._spin = Math.min(3.0, this._spin + 0.11);
    this._throwsLeft -= 1;
    if (player) {
      const next = (this.scores.get(player.id) || 0) + 1;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._flash = 0.25;
      this._flashText = player.isAI ? `${player.name} +1` : '+1';
      this._flashColor = flight.color;
      spawnBurst(this._particles, CX, CY + LAND_RADIUS, flight.color, 8, { speed: 130, life: 0.35, size: 3 });
    }
    this._updatePills(player);

    if (this._throwsLeft <= 0) {
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing') return;
        this._finishTurn(player);
      }, 480);
    } else if (player?.isAI) {
      this._scheduleAi(player);
    }
  }

  _finishTurn(player) {
    if (this._ended || !player) return;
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
    const summary = `${winners.map((w) => w.name).join(' & ')} landed ${maxScore} clean hits!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round - 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, MAX_ROUNDS)}/${BASE_ROUNDS}`;
    if (this._pillTurn && player) this._pillTurn.textContent = `${player.name} - ${this._throwsLeft} knives`;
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
    this._wheelAngle = (this._wheelAngle + this._spin * dt) % TAU;
    if (this._cooldown > 0) this._cooldown = Math.max(0, this._cooldown - dt);
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);

    for (const flight of this._flying) {
      flight.t += dt;
      if (flight.t >= flight.duration) {
        flight.done = true;
        this._resolveLanding(flight);
      }
    }
    this._flying = this._flying.filter((f) => !f.done);

    // Keyboard action fallback (holding space triggers a single throw via cooldown)
    const player = this.activePlayer;
    if (player && !player.isAI && this._throwsLeft > 0) {
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      if (layout.action.some((code) => this._keys.has(code))) this._throwKnife(player);
    }
    stepParticles(this._particles, dt, 2.2);
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    ctx.fillStyle = '#0b0820';
    ctx.fillRect(0, 0, W, H);

    // Subtle backdrop rings
    ctx.strokeStyle = 'rgba(255,210,63,0.08)';
    ctx.lineWidth = 2;
    for (let r = 100; r <= 300; r += 60) {
      ctx.beginPath();
      ctx.arc(CX, CY, r, 0, TAU);
      ctx.stroke();
    }

    // Wheel
    ctx.save();
    ctx.translate(CX, CY);
    ctx.rotate(this._wheelAngle);
    ctx.fillStyle = '#3b2a5c';
    ctx.beginPath();
    ctx.arc(0, 0, WHEEL_R, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 8;
    ctx.stroke();
    // Wood wedges
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU;
      ctx.strokeStyle = 'rgba(255,210,63,0.28)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 28, Math.sin(a) * 28);
      ctx.lineTo(Math.cos(a) * (WHEEL_R - 10), Math.sin(a) * (WHEEL_R - 10));
      ctx.stroke();
    }
    ctx.fillStyle = '#241a40';
    ctx.beginPath();
    ctx.arc(0, 0, 44, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Knives stuck in wheel (radial ticks with colored handle)
    for (const knife of this._knives) {
      const world = knife.local + this._wheelAngle;
      const px = CX + Math.cos(world) * LAND_RADIUS;
      const py = CY + Math.sin(world) * LAND_RADIUS;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(world);
      // blade pointing inward
      ctx.strokeStyle = '#e8e4f5';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(-10, 0);
      ctx.lineTo(-46, 0);
      ctx.stroke();
      // handle outside
      ctx.strokeStyle = knife.color;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(2, 0);
      ctx.lineTo(28, 0);
      ctx.stroke();
      ctx.restore();
    }

    // Flying knife
    for (const flight of this._flying) {
      const t = clampNumber(flight.t / flight.duration, 0, 1);
      const y = flight.startY + (flight.endY - flight.startY) * t;
      ctx.strokeStyle = '#e8e4f5';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(CX, y - 20);
      ctx.lineTo(CX, y);
      ctx.stroke();
      ctx.strokeStyle = flight.color;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(CX, y);
      ctx.lineTo(CX, y + 26);
      ctx.stroke();
    }

    // Launcher at the bottom
    ctx.fillStyle = '#241a40';
    ctx.beginPath();
    ctx.arc(CX, H - 10, 34, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 4;
    ctx.stroke();

    drawParticles(ctx, this._particles);

    if (this._flash > 0) {
      drawOutlinedText(ctx, this._flashText, CX, CY - WHEEL_R - 34, {
        size: 30,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    // HUD
    const player = this.activePlayer;
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 22, 32, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      const hint = player.isAI
        ? `${player.name} is lining up a throw...`
        : `${player.name} - ${this._throwsLeft} knives left (tap to throw)`;
      drawOutlinedText(ctx, hint, 22, 64, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 24, { size: 19, fill: '#ffd23f' });
  }
}
