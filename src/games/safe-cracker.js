/**
 * Safe Cracker — lock the spinning dial inside the glowing notch.
 * Each turn gives a player three spins to line up two rings; every spin
 * awards +1 ring and a cracked safe banks +2. Most points after three
 * rounds wins.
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
const X = W / 2;
const Y = H / 2 + 6;
const DIAL_R = 175;
const TARGET_ARC = 0.3; // radians wide (~17 degrees)
const SPINS_PER_TURN = 3;
const RINGS_TO_CRACK = 2;
const MAX_ROUNDS = 3;
const DIAL_SPEED = 1.9; // radians per second

const AI_STRATEGY = Object.freeze({
  easy: { lockChance: 0.34, delay: 900 },
  medium: { lockChance: 0.62, delay: 780 },
  hard: { lockChance: 0.9, delay: 640 },
});

export class SafeCrackerGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._dialAngle = 0;
    this._targetAngle = 0;
    this._spinsLeft = SPINS_PER_TURN;
    this._rings = 0;
    this._turnIndex = 0;
    this._locked = false;
    this._ended = false;
    this._particles = [];
    this._flash = 0;
    this._flashColor = '#35e3c3';
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game safe-cracker-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">VAULT BREAKER - LOCK THE DIAL</span>
            <p class="arcade-subtitle">Tap when the golden hand sweeps into the glowing notch. Two clean locks crack the safe.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${MAX_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Safe dial. Tap to lock the dial inside the golden notch."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap the dial to lock it. <strong>Keyboard:</strong> Space / Enter locks the dial for the active player.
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
      this._lockDial(player);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
      if (event.code === 'Space' || event.code === 'Enter') {
        const player = this.activePlayer;
        if (player && !player.isAI && this.lifecycle === 'playing') {
          event.preventDefault();
          this._lockDial(player);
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
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._spinsLeft = SPINS_PER_TURN;
    this._rings = 0;
    this._locked = false;
    this._targetAngle = rand(0, TAU);
    this._dialAngle = (this._targetAngle + Math.PI) % TAU;
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _scheduleAi(player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    const wantsHit = Math.random() <= strategy.lockChance;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (this.activePlayer?.id !== player.id || this._locked) return;
      if (wantsHit) {
        // Watch until the dial sweeps near the target, then lock.
        const check = () => {
          if (this._ended || this.lifecycle !== 'playing' || this._locked) return;
          if (this.activePlayer?.id !== player.id) return;
          if (Math.abs(angleDelta(this._dialAngle, this._targetAngle)) < TARGET_ARC * 0.45) {
            this._lockDial(player);
          } else {
            this.setGameTimeout(check, 45);
          }
        };
        check();
      } else {
        this._lockDial(player);
      }
    }, strategy.delay);
  }

  _lockDial(player) {
    if (this._ended || this._locked || this.lifecycle !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    this._locked = true;

    const delta = Math.abs(angleDelta(this._dialAngle, this._targetAngle));
    const hit = delta <= TARGET_ARC / 2;
    if (hit) {
      this._rings += 1;
      this._flash = 0.35;
      this._flashColor = '#ffd23f';
      spawnBurst(this._particles, X, Y, '#ffd23f', 16, { speed: 190, life: 0.5, size: 4 });
    } else {
      this._rings = 0;
      this._flash = 0.35;
      this._flashColor = '#ff4d6d';
      spawnBurst(this._particles, X, Y, '#ff4d6d', 10, { speed: 150, life: 0.4, size: 3.5 });
    }

    if (this._rings >= RINGS_TO_CRACK) {
      const next = (this.scores.get(player.id) || 0) + 2;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._flashColor = '#35e3c3';
      spawnBurst(this._particles, X, Y, '#35e3c3', 26, { speed: 240, life: 0.65, size: 5 });
      this.setGameTimeout(() => this._finishTurn(player, true), 500);
      return;
    }

    this._spinsLeft -= 1;
    this._updatePills(player);
    if (this._spinsLeft <= 0) {
      this.setGameTimeout(() => this._finishTurn(player, false), 420);
      return;
    }
    this._targetAngle = rand(0, TAU);
    this._dialAngle = (this._targetAngle + Math.PI) % TAU;
    this.setGameTimeout(() => {
      this._locked = false;
      if (player.isAI) this._scheduleAi(player);
    }, 320);
  }

  _finishTurn(player, cracked) {
    if (this._ended || this.lifecycle !== 'playing') return;
    const index = this.players.findIndex((p) => p.id === player.id);
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      this.round += 1;
      if (this.round > MAX_ROUNDS) {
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
    const summary = maxScore <= 0
      ? 'Nobody cracked a single safe. The vault holds!'
      : `${winners.map((w) => w.name).join(' & ')} cracked the vault for ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round - 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, MAX_ROUNDS)}/${MAX_ROUNDS}`;
    if (this._pillTurn && player) {
      this._pillTurn.textContent = `${player.name} - ${this._spinsLeft} spin${this._spinsLeft === 1 ? '' : 's'} left`;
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
    if (this._phase === 'playing' && this.lifecycle === 'playing' && !this._locked) {
      this._dialAngle = (this._dialAngle + DIAL_SPEED * dt) % TAU;
    }
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);
    stepParticles(this._particles, dt, 2.2);

    const player = this.activePlayer;
    if (player && !player.isAI && this.lifecycle === 'playing') {
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      const actionDown = layout.action.some((code) => this._keys.has(code));
      if (actionDown && !this._locked) this._lockDial(player);
    }
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    ctx.fillStyle = '#0d1622';
    ctx.fillRect(0, 0, W, H);

    // Vault door
    ctx.fillStyle = '#1a2436';
    ctx.beginPath();
    ctx.arc(X, Y, DIAL_R + 42, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#40506e';
    ctx.stroke();

    // Bolt studs around the rim
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * TAU;
      ctx.fillStyle = '#96a6c4';
      ctx.beginPath();
      ctx.arc(X + Math.cos(a) * (DIAL_R + 26), Y + Math.sin(a) * (DIAL_R + 26), 6, 0, TAU);
      ctx.fill();
    }

    // Dial face
    ctx.fillStyle = '#0b0820';
    ctx.beginPath();
    ctx.arc(X, Y, DIAL_R, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#ffd23f';
    ctx.stroke();

    // Tick marks
    for (let i = 0; i < 24; i += 1) {
      const a = (i / 24) * TAU;
      ctx.strokeStyle = i % 6 === 0 ? '#fff9ee' : '#5f568a';
      ctx.lineWidth = i % 6 === 0 ? 4 : 2;
      ctx.beginPath();
      ctx.moveTo(X + Math.cos(a) * (DIAL_R - 12), Y + Math.sin(a) * (DIAL_R - 12));
      ctx.lineTo(X + Math.cos(a) * (DIAL_R - 30), Y + Math.sin(a) * (DIAL_R - 30));
      ctx.stroke();
    }

    // Target notch (glowing arc)
    ctx.lineWidth = 26;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#35e3c3';
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(X, Y, DIAL_R - 22, this._targetAngle - TARGET_ARC / 2, this._targetAngle + TARGET_ARC / 2);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Rotating dial hand
    const handInner = 34;
    const handOuter = DIAL_R - 44;
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(X + Math.cos(this._dialAngle) * handInner, Y + Math.sin(this._dialAngle) * handInner);
    ctx.lineTo(X + Math.cos(this._dialAngle) * handOuter, Y + Math.sin(this._dialAngle) * handOuter);
    ctx.stroke();
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(X + Math.cos(this._dialAngle) * handOuter, Y + Math.sin(this._dialAngle) * handOuter, 12, 0, TAU);
    ctx.fill();

    // Hub
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(X, Y, 26, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Ring progress lights
    for (let i = 0; i < RINGS_TO_CRACK; i += 1) {
      const lx = X - 34 + i * 68;
      const ly = Y + DIAL_R + 86;
      ctx.fillStyle = i < this._rings ? '#35e3c3' : '#243049';
      ctx.beginPath();
      ctx.arc(lx, ly, 15, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Flash overlay
    if (this._flash > 0) {
      ctx.fillStyle = this._flashColor;
      ctx.globalAlpha = this._flash * 1.4;
      ctx.beginPath();
      ctx.arc(X, Y, DIAL_R + 30, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    drawParticles(ctx, this._particles);

    // HUD
    const player = this.activePlayer;
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)}/${MAX_ROUNDS}`, 22, 32, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      const hint = player.isAI ? `${player.name} is feeling the tumblers...` : `${player.name}: tap to lock (${this._spinsLeft} spins)`;
      drawOutlinedText(ctx, hint, 22, 64, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 22, { size: 19, fill: '#ffd23f' });
  }
}
