/**
 * Darts — 3-dart throw per player. Aim with the reticle and tap to throw.
 * Highest total after three rounds wins; ties go to sudden-death rounds.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  distance,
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
const CX = W / 2;
const CY = H / 2 + 8;
const BOARD_R = 232;
const DARTS_PER_TURN = 3;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 6;
const DART_FLIGHT = 0.22;

const SEGMENTS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const SEGMENT_COLORS = ['#151029', '#efe7d8'];

const AI_STRATEGY = Object.freeze({
  easy: { aimJitter: 150, preferHigh: 0, throwDelay: 620 },
  medium: { aimJitter: 82, preferHigh: 0.5, throwDelay: 520 },
  hard: { aimJitter: 34, preferHigh: 0.9, throwDelay: 430 },
});

export class DartsGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._turnDarts = 0;
    this._turnIndex = 0;
    this._darts = [];
    this._particles = [];
    this._reticle = { x: CX + 90, y: CY - 120 };
    this._activeDart = null;
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._keys = new Set();
    this._lastThrowAt = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game darts-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">BULLSEYE DUEL - AIM, THROW, SCORE</span>
            <p class="arcade-subtitle">Aim the reticle and launch three darts per turn. Trebles and the bull are where the big points hide.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Dartboard. Move the reticle and tap to throw a dart."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> move finger to aim, tap the board to throw.
          <strong>Keyboard:</strong> P1 arrows + Space, P2 WASD + F, P3 IJKL + U.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointermove', (event) => {
      if (this.lifecycle !== 'playing' || this._phase !== 'playing') return;
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._setReticle(point.x, point.y);
    });
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || this._phase !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._setReticle(point.x, point.y);
      this._humanThrow(player, point.x, point.y);
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._keys.clear());
  }

  onStart() {
    this._framePending = true;
    this._phase = 'playing';
    this._pumpFrame();
    this.beginTurn(this.players[0]);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
  }

  onResume() {
    if (!this._framePending) {
      this._framePending = true;
      this._pumpFrame();
    }
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._darts = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._turnDarts = 0;
    this._activeDart = null;
    this._keys.clear();
    this._reticle = { x: CX + 70, y: CY - 110 };
    this._updatePills(player);
    if (player.isAI) {
      this._scheduleAiThrow(player);
    }
  }

  _setReticle(x, y) {
    const dx = x - CX;
    const dy = y - CY;
    const len = Math.hypot(dx, dy);
    const maxDist = BOARD_R * 1.12;
    if (len > maxDist) {
      this._reticle.x = CX + (dx / len) * maxDist;
      this._reticle.y = CY + (dy / len) * maxDist;
    } else {
      this._reticle.x = x;
      this._reticle.y = y;
    }
  }

  _humanThrow(player, x, y) {
    if (this._ended || this.lifecycle !== 'playing' || this._turnDarts >= DARTS_PER_TURN) return;
    if (this._activeDart) return;
    this._launchDart(player, x, y);
  }

  _scheduleAiThrow(player) {
    if (this._ended) return;
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (this.activePlayer?.id !== player.id) return;
      if (this._turnDarts >= DARTS_PER_TURN) return;

      const prefer = Math.random() < strategy.preferHigh;
      let targetX;
      let targetY;
      if (prefer) {
        // Aim near the treble-20 wedge (top of board, slightly right).
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 0.5;
        const radius = BOARD_R * rand(0.5, 0.66);
        targetX = CX + Math.cos(angle) * radius;
        targetY = CY + Math.sin(angle) * radius;
      } else {
        const angle = rand(0, TAU);
        const radius = BOARD_R * Math.sqrt(Math.random()) * 0.95;
        targetX = CX + Math.cos(angle) * radius;
        targetY = CY + Math.sin(angle) * radius;
      }
      const finalX = targetX + rand(-strategy.aimJitter, strategy.aimJitter);
      const finalY = targetY + rand(-strategy.aimJitter, strategy.aimJitter);
      this._launchDart(player, finalX, finalY);
    }, strategy.throwDelay);
  }

  _launchDart(player, x, y) {
    this._turnDarts += 1;
    this._activeDart = {
      playerId: player.id,
      color: player.color || '#ffd23f',
      fromX: this._reticle.x,
      fromY: H + 40,
      toX: x,
      toY: y,
      t: 0,
      duration: DART_FLIGHT,
    };
  }

  _resolveDart(dart) {
    const dx = dart.toX - CX;
    const dy = dart.toY - CY;
    const dist = Math.hypot(dx, dy);
    let points = 0;
    if (dist <= 13) points = 50;
    else if (dist <= 27) points = 25;
    else if (dist <= BOARD_R) {
      let angle = Math.atan2(dy, dx) + Math.PI / 2;
      if (angle < 0) angle += TAU;
      const segmentIndex = Math.floor(angle / (TAU / 20)) % 20;
      const base = SEGMENTS[segmentIndex] || 0;
      const rel = dist / BOARD_R;
      if (rel >= 0.9) points = base * 2;
      else if (rel >= 0.57 && rel <= 0.66) points = base * 3;
      else points = base;
    }
    const player = this.getPlayer(dart.playerId);
    this._darts.push({
      x: dart.toX,
      y: dart.toY,
      playerId: dart.playerId,
      color: dart.color,
      score: points,
    });
    if (this._darts.length > 18) this._darts.shift();
    if (points > 0) {
      const next = (this.scores.get(dart.playerId) || 0) + points;
      this.scores.set(dart.playerId, next);
      this.emitScoreUpdate(dart.playerId, next);
      spawnBurst(this._particles, dart.toX, dart.toY, dart.color, points >= 40 ? 18 : 9, {
        speed: 170,
        life: 0.5,
        size: 3.5,
      });
    }
    if (player) this._updatePills(player);

    if (this._turnDarts >= DARTS_PER_TURN) {
      this._finishTurn(dart.playerId);
    } else {
      const active = this.getPlayer(dart.playerId);
      if (active?.isAI) this._scheduleAiThrow(active);
    }
  }

  _finishTurn(playerId) {
    if (this._ended) return;
    const currentIndex = this.players.findIndex((p) => p.id === playerId);
    const nextIndex = (currentIndex + 1) % this.players.length;
    if (nextIndex === 0) {
      this.round += 1;
      const tied = this._isTied();
      if (this.round > BASE_ROUNDS && (!tied || this.round > MAX_ROUNDS)) {
        this._finishMatch();
        return;
      }
    }
    const nextPlayer = this.players[nextIndex];
    if (!nextPlayer) return;
    this.emitTurnEnd(nextPlayer);
  }

  _isTied() {
    const values = this.players.map((p) => this.scores.get(p.id) || 0);
    const top = Math.max(...values);
    return values.filter((v) => v === top).length > 1;
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} hit the bullseye with ${maxScore}!`;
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
      const left = Math.max(0, DARTS_PER_TURN - this._turnDarts);
      this._pillTurn.textContent = `${player.name} - ${left} dart${left === 1 ? '' : 's'}`;
    }
  }

  _pumpFrame() {
    if (this._ended) return;
    this.requestGameFrame(() => {
      if (this.lifecycle !== 'playing' && this.lifecycle !== 'paused') return;
      this._framePending = false;
      this._step(1 / 60);
      this._render();
      if (this.lifecycle === 'playing' && !this._ended) {
        this._framePending = true;
        this._pumpFrame();
      }
    });
  }

  _step(dt) {
    const player = this.activePlayer;
    if (player && !player.isAI && this.lifecycle === 'playing') {
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      const keys = readKeyVector(this._keys, layout);
      const speed = 300 * dt;
      if (keys.x || keys.y) this._setReticle(this._reticle.x + keys.x * speed, this._reticle.y + keys.y * speed);
      const actionDown = layout.action.some((code) => this._keys.has(code));
      if (actionDown && performance.now() - this._lastThrowAt > 260) {
        this._lastThrowAt = performance.now();
        this._humanThrow(player, this._reticle.x, this._reticle.y);
      }
    }

    if (this._activeDart) {
      const dart = this._activeDart;
      dart.t += dt;
      if (dart.t >= dart.duration) {
        this._activeDart = null;
        this._resolveDart(dart);
      }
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

    // Backboard
    ctx.fillStyle = '#161033';
    ctx.beginPath();
    ctx.arc(CX, CY, BOARD_R + 26, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#ffd23f';
    ctx.stroke();

    // Wedges
    for (let i = 0; i < 20; i += 1) {
      const start = (i * TAU) / 20 - Math.PI / 2 - TAU / 40;
      const end = start + TAU / 20;
      ctx.beginPath();
      ctx.moveTo(CX, CY);
      ctx.arc(CX, CY, BOARD_R, start, end);
      ctx.closePath();
      ctx.fillStyle = SEGMENT_COLORS[i % 2];
      ctx.fill();
    }

    // Double + triple rings
    ctx.lineWidth = 18;
    ctx.strokeStyle = '#2e8b57';
    ctx.beginPath();
    ctx.arc(CX, CY, BOARD_R * 0.94, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = '#c82020';
    ctx.beginPath();
    ctx.arc(CX, CY, BOARD_R * 0.615, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = '#151029';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(CX, CY, BOARD_R * 0.46, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = '#2e8b57';
    ctx.beginPath();
    ctx.arc(CX, CY, 27, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#c82020';
    ctx.beginPath();
    ctx.arc(CX, CY, 13, 0, TAU);
    ctx.fill();

    // Numbers
    ctx.fillStyle = '#fff9ee';
    ctx.font = '700 16px "Arial Black", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 20; i += 1) {
      const angle = (i * TAU) / 20 - Math.PI / 2;
      ctx.fillText(String(SEGMENTS[i]), CX + Math.cos(angle) * (BOARD_R + 12), CY + Math.sin(angle) * (BOARD_R + 12));
    }

    // Stuck darts
    for (const dart of this._darts) {
      ctx.fillStyle = dart.color;
      ctx.beginPath();
      ctx.arc(dart.x, dart.y, 5, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Flying dart
    if (this._activeDart) {
      const d = this._activeDart;
      const t = clampNumber(d.t / d.duration, 0, 1);
      const x = d.fromX + (d.toX - d.fromX) * t;
      const y = d.fromY + (d.toY - d.fromY) * t;
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, TAU);
      ctx.fill();
    }

    // Reticle for human turn
    const player = this.activePlayer;
    if (player && !player.isAI && this.lifecycle === 'playing') {
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(this._reticle.x, this._reticle.y, 16, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(this._reticle.x - 26, this._reticle.y);
      ctx.lineTo(this._reticle.x - 12, this._reticle.y);
      ctx.moveTo(this._reticle.x + 12, this._reticle.y);
      ctx.lineTo(this._reticle.x + 26, this._reticle.y);
      ctx.moveTo(this._reticle.x, this._reticle.y - 26);
      ctx.lineTo(this._reticle.x, this._reticle.y - 12);
      ctx.moveTo(this._reticle.x, this._reticle.y + 12);
      ctx.lineTo(this._reticle.x, this._reticle.y + 26);
      ctx.stroke();
    }

    drawParticles(ctx, this._particles);

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 18, 30, { size: 22, fill: '#ffd23f', align: 'left' });
    if (player) {
      drawOutlinedText(ctx, `${player.name} - darts ${DARTS_PER_TURN - this._turnDarts}/${DARTS_PER_TURN}`, 18, 62, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const values = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, values, W / 2, H - 22, { size: 18, fill: '#fff9ee' });
  }
}
