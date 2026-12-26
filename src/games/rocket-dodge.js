/**
 * Rocket Dodge — thrust-and-drift space slalom for 2–4 pilots.
 *
 * Each pilot owns a lane strip. Steer up/down through glowing asteroid gates
 * and hold THRUST to burn fuel for speed. Passing a gate cleanly refuels +8;
 * clipping the rock edge costs 14 fuel and kills your speed. First pilot
 * through the final gate banks +3, the next pilot through gets +1. Three
 * races, with sudden-death tiebreak races (up to five) while the lead is tied.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
  rand,
  fitArcadeCanvas,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  createJoystickDeck,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const TRACK = Object.freeze({ left: 56, top: 96, right: 904, bottom: 552 });
const TRACK_LEN = 3000;
const GATE_COUNT = 9;
const BASE_RACES = 3;
const MAX_RACES = 5;
const RACE_TIMEOUT = 34;
const COAST_SPEED = 250;
const THRUST_SPEED = 570;
const FUEL_MAX = 100;
const THRUST_BURN = 11;
const GATE_REFUEL = 8;
const GATE_PENALTY = 14;
const ROCKET_R = 13;
const AWARDS = [3, 1, 0, 0];

const AI_STRATEGY = Object.freeze({
  easy: { steerSpeed: 2.1, noise: 0.26, thrustMin: 34, speedScale: 0.86, react: 0.34 },
  medium: { steerSpeed: 3.1, noise: 0.12, thrustMin: 26, speedScale: 0.95, react: 0.2 },
  hard: { steerSpeed: 4.2, noise: 0.04, thrustMin: 18, speedScale: 1.0, react: 0.1 },
});

export class RocketDodgeGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.race = 1;
    this.pilots = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 0;
    this._raceTimer = 0;
    this._finishOrder = [];
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._pillRace = null;
    this._pillStatus = null;
    this._reducedMotion = false;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game rocket-dodge-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">THRUST &amp; DRIFT · GATE SLALOM</span>
            <p class="arcade-subtitle">Thread the asteroid gates, manage your fuel and burn thrust on the straights. First to the final gate takes the race.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="race">Race 1/${BASE_RACES}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="status">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Rocket Dodge. Steer your rocket through glowing gates and hold thrust to accelerate."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad to steer up/down and hold <b>THRUST</b> to accelerate.
          <strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U · P4 numpad.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRace = this.container.querySelector('[data-pill="race"]');
    this._pillStatus = this.container.querySelector('[data-pill="status"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0, thrustHeld: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'THRUST',
      onVector: (playerId, x, y) => {
        const control = this._controls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
      },
      onAction: (playerId) => {
        const control = this._controls.get(playerId);
        if (control) control.thrustHeld = true;
      },
      onActionRelease: (playerId) => {
        const control = this._controls.get(playerId);
        if (control) control.thrustHeld = false;
      },
    });

    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._keys.clear());
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());
  }

  onStart() {
    this._phase = 'playing';
    this._framePending = true;
    this._lastTs = 0;
    this._pumpFrame();
    this._beginRace(1);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) control.thrustHeld = false;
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
    this.pilots = [];
    this.particles = [];
    this._finishOrder = [];
    this._controls.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRace = null;
    this._pillStatus = null;
  }

  // ── RACE SETUP ────────────────────────────────────────────────────────────

  _laneLayout() {
    const count = this.players.length;
    const gap = 8;
    const total = TRACK.bottom - TRACK.top;
    const laneH = (total - gap * (count - 1)) / count;
    return { count, gap, laneH };
  }

  _gateList() {
    const gates = [];
    for (let i = 0; i < GATE_COUNT; i += 1) {
      const at = ((i + 1) / GATE_COUNT) * TRACK_LEN;
      gates.push({
        index: i,
        dist: at,
        final: i === GATE_COUNT - 1,
        gaps: [],
        passed: [],
      });
    }
    return gates;
  }

  _beginRace(raceNumber) {
    this.race = raceNumber;
    this._state = 'countdown';
    this._stateTimer = 1.5;
    this._raceTimer = RACE_TIMEOUT;
    this._finishOrder = [];
    this.particles = [];
    this._keys.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.thrustHeld = false;
    }

    const { laneH } = this._laneLayout();
    const gates = this._gateList();
    for (const gate of gates) {
      gate.gaps = this.players.map(() => rand(-laneH * 0.26, laneH * 0.26));
      gate.passed = this.players.map(() => false);
    }

    this.pilots = this.players.map((player, index) => {
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      return {
        id: player.id,
        playerId: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        index,
        laneOffset: 0,
        offset: 0,
        dist: 0,
        speed: COAST_SPEED,
        fuel: FUEL_MAX,
        thrusting: false,
        stumble: 0,
        finishTime: 0,
        finished: false,
        gateIndex: 0,
        aiReact: 0,
        aiNoise: 0,
        trail: [],
      };
    });
    this._gates = gates;
    if (this._pillRace) this._pillRace.textContent = `Race ${raceNumber}/${MAX_RACES}`;
    if (this._pillStatus) this._pillStatus.textContent = 'Grid locked';
  }

  // ── FRAME PUMP ────────────────────────────────────────────────────────────

  _pumpFrame() {
    if (this._ended) return;
    this.requestGameFrame((ts) => {
      this._framePending = false;
      if (this._ended) return;
      const now = typeof ts === 'number' ? ts : performance.now();
      const dt = this._lastTs ? Math.min(0.05, (now - this._lastTs) / 1000) : 0.016;
      this._lastTs = now;
      if (this.lifecycle === 'playing') this._step(dt);
      this._render();
      if (!this._ended && (this.lifecycle === 'playing' || this.lifecycle === 'paused')) {
        this._framePending = true;
        this._pumpFrame();
      }
    });
  }

  _step(dt) {
    if (this._phase !== 'playing') return;
    stepParticles(this.particles, dt, 2.2);
    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'racing';
        if (this._pillStatus) this._pillStatus.textContent = 'Burn!';
      }
      return;
    }
    if (this._state === 'raceOver') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) this._afterRace();
      return;
    }
    if (this._state !== 'racing') return;

    this._raceTimer -= dt;
    const { laneH } = this._laneLayout();
    const maxOffset = Math.max(8, laneH / 2 - ROCKET_R - 5);

    for (const pilot of this.pilots) {
      if (pilot.finished) {
        pilot.dist = Math.min(TRACK_LEN + 80, pilot.dist + pilot.speed * 0.35 * dt);
        continue;
      }

      let steer = 0;
      let wantThrust = false;
      if (pilot.isAI) {
        const nextGate = this._gates[pilot.gateIndex];
        const target = nextGate ? nextGate.gaps[pilot.index] : 0;
        pilot.aiReact -= dt;
        if (pilot.aiReact <= 0) {
          pilot.aiReact = pilot.strategy.react;
          pilot.aiNoise = rand(-1, 1) * pilot.strategy.noise * 32;
        }
        const targetWithNoise = clampNumber(target + pilot.aiNoise, -maxOffset, maxOffset);
        steer = clampNumber((targetWithNoise - pilot.offset) * 0.22, -1, 1);
        const fuelOk = pilot.fuel > pilot.strategy.thrustMin || (nextGate && nextGate.final && pilot.fuel > 6);
        wantThrust = fuelOk && pilot.stumble <= 0 && Math.abs(target - pilot.offset) < maxOffset * 0.86;
      } else {
        const control = this._controls.get(pilot.id);
        const layout = KEY_LAYOUTS[pilot.index] || KEY_LAYOUTS[0];
        const keys = readKeyVector(this._keys, layout);
        const touchY = control ? control.y : 0;
        steer = clampNumber(Math.abs(keys.y) > 0.05 ? keys.y : touchY, -1, 1);
        const keyThrust = layout.action.some((code) => this._keys.has(code));
        wantThrust = Boolean(control?.thrustHeld) || keyThrust;
      }

      // Stumble recovery
      if (pilot.stumble > 0) {
        pilot.stumble = Math.max(0, pilot.stumble - dt);
        wantThrust = false;
      }

      const steerRate = pilot.isAI ? pilot.strategy.steerSpeed : 3.3;
      pilot.offset = clampNumber(pilot.offset + steer * maxOffset * steerRate * dt, -maxOffset, maxOffset);

      const canThrust = wantThrust && pilot.fuel > 0;
      pilot.thrusting = canThrust;
      const speedScale = pilot.isAI ? pilot.strategy.speedScale : 1;
      const targetSpeed = canThrust ? THRUST_SPEED * speedScale : COAST_SPEED * (pilot.isAI ? pilot.strategy.speedScale : 1);
      pilot.speed = damp(pilot.speed, targetSpeed, canThrust ? 2.8 : 1.9, dt);

      if (canThrust) {
        pilot.fuel = Math.max(0, pilot.fuel - THRUST_BURN * dt);
        if (!this._reducedMotion && Math.random() < dt * 26) {
          const screen = this._screenPos(pilot);
          this.particles.push({
            x: screen.x - 12,
            y: screen.y + rand(-2, 2),
            vx: -rand(40, 100),
            vy: rand(-18, 18),
            life: 0.26,
            maxLife: 0.26,
            size: rand(2, 4.2),
            color: pilot.fuel < 24 ? '#ff6b6b' : '#ffd23f',
            gravity: 0,
          });
        }
      }

      pilot.dist += pilot.speed * dt;
      pilot.laneOffset = pilot.offset;

      // Gate crossings
      const gate = this._gates[pilot.gateIndex];
      if (gate && pilot.dist >= gate.dist) {
        const gapCenter = gate.gaps[pilot.index];
        const gapHalf = Math.min(laneH * 0.3, 34);
        const clean = Math.abs(pilot.offset - gapCenter) <= gapHalf;
        gate.passed[pilot.index] = true;
        if (clean) {
          pilot.fuel = Math.min(FUEL_MAX, pilot.fuel + GATE_REFUEL);
          spawnBurst(this.particles, this._screenPos(pilot).x + 16, this._screenPos(pilot).y, '#35e3c3', 8, {
            speed: 120,
            life: 0.35,
            size: 3,
          });
        } else {
          pilot.fuel = Math.max(0, pilot.fuel - GATE_PENALTY);
          pilot.speed = COAST_SPEED * 0.55;
          pilot.stumble = 0.45;
          spawnBurst(this.particles, this._screenPos(pilot).x + 10, this._screenPos(pilot).y, '#ff6b6b', 12, {
            speed: 175,
            life: 0.45,
            size: 3.6,
          });
        }
        pilot.gateIndex += 1;
        if (gate.final) {
          pilot.finished = true;
          pilot.finishTime = this._raceTimer;
          this._finishOrder.push(pilot.id);
          spawnBurst(this.particles, W - 90, this._screenPos(pilot).y, pilot.color, 22, {
            speed: 240,
            life: 0.65,
            size: 4.2,
          });
          if (this._pillStatus) this._pillStatus.textContent = `${pilot.name} crossed!`;
        }
      }
    }

    // Everyone finished or clock expired?
    const allDone = this.pilots.every((p) => p.finished);
    if (allDone || this._raceTimer <= 0) {
      this._endRace();
    }
  }

  _endRace() {
    if (this._state !== 'racing') return;
    this._state = 'raceOver';
    this._stateTimer = 2.0;

    // Rank: finishers in order, then remaining pilots by distance.
    const remaining = this.pilots
      .filter((p) => !this._finishOrder.includes(p.id))
      .sort((a, b) => b.dist - a.dist);
    this._finishOrder.push(...remaining.map((p) => p.id));

    this._finishOrder.forEach((id, place) => {
      const award = AWARDS[place] || 0;
      if (award <= 0) return;
      const pilot = this.pilots.find((p) => p.id === id);
      const next = (this.scores.get(id) || 0) + award;
      this.scores.set(id, next);
      this.emitScoreUpdate(id, next);
      if (pilot) {
        spawnBurst(this.particles, W / 2, 300, pilot.color, 14 + place * 4, { speed: 200, life: 0.7, size: 4 });
      }
    });
    if (this._pillStatus) this._pillStatus.textContent = 'Race over';
  }

  _afterRace() {
    if (this._ended) return;
    const tied = this._isTied();
    const mustContinue = this.race < BASE_RACES || (tied && this.race < MAX_RACES);
    if (mustContinue) {
      this._beginRace(this.race + 1);
    } else {
      this._finishMatch();
    }
  }

  _isTied() {
    const values = this.players.map((p) => this.scores.get(p.id) || 0);
    const top = Math.max(...values);
    return values.filter((value) => value === top).length > 1;
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._state = 'over';
    const winnerIds = this.players
      .filter((p) => (this.scores.get(p.id) || 0) === Math.max(...this.players.map((q) => this.scores.get(q.id) || 0)))
      .map((p) => p.id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const topScore = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const summary = winnerIds.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} share the podium at ${topScore} pts.`
      : `${winners[0]?.name || 'Pilot'} piloted through every gate for ${topScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.race,
      summary,
      meta: { races: this.race, scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _screenPos(pilot) {
    const { laneH, gap } = this._laneLayout();
    const laneCenter = TRACK.top + pilot.index * (laneH + gap) + laneH / 2;
    const frac = clampNumber(pilot.dist / TRACK_LEN, 0, 1);
    return {
      x: TRACK.left + 44 + frac * (TRACK.right - TRACK.left - 110),
      y: laneCenter + pilot.offset,
    };
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Space backdrop
    ctx.fillStyle = '#070617';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(155, 140, 255, 0.16)';
    for (let i = 0; i < 46; i += 1) {
      const x = (i * 211.3) % W;
      const y = (i * 97.7) % H;
      ctx.fillRect(x, y, 1.5 + (i % 2), 1.5 + (i % 2));
    }

    const { laneH, gap } = this._laneLayout();
    const laneX = TRACK.left;
    const laneW = TRACK.right - TRACK.left;
    const finishX = TRACK.left + 44 + (TRACK.right - TRACK.left - 110);

    // Lane strips
    for (let i = 0; i < this.players.length; i += 1) {
      const y = TRACK.top + i * (laneH + gap);
      const pilot = this.pilots[i];
      const tint = pilot?.color || '#35e3c3';
      ctx.fillStyle = i % 2 === 0 ? 'rgba(26, 23, 62, 0.92)' : 'rgba(19, 17, 48, 0.92)';
      ctx.fillRect(laneX, y, laneW, laneH);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 2;
      ctx.strokeRect(laneX, y, laneW, laneH);
      ctx.fillStyle = tint;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(laneX, y, 5, laneH);
      ctx.globalAlpha = 1;
    }

    // Gates per lane
    for (const gate of this._gates) {
      const frac = gate.dist / TRACK_LEN;
      const gx = TRACK.left + 44 + frac * (TRACK.right - TRACK.left - 110);
      for (let i = 0; i < this.players.length; i += 1) {
        const y = TRACK.top + i * (laneH + gap);
        const center = y + laneH / 2 + gate.gaps[i];
        const half = Math.min(laneH * 0.3, 34);
        const passed = gate.passed[i];
        const color = gate.final ? '#ffd23f' : passed ? '#35e3c3' : '#b388ff';
        ctx.globalAlpha = passed ? 0.35 : 0.95;
        ctx.fillStyle = color;
        ctx.fillRect(gx - 3, y + 4, 6, center - half - (y + 4));
        ctx.fillRect(gx - 3, center + half, 6, y + laneH - 4 - (center + half));
        ctx.globalAlpha = 1;
        if (gate.final) {
          ctx.fillStyle = 'rgba(255, 210, 63, 0.16)';
          ctx.fillRect(gx - 14, y + 2, 28, laneH - 4);
        }
      }
    }

    // Checkered finish stripe
    for (let i = 0; i < 20; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? '#fff9ee' : '#231b42';
      ctx.fillRect(finishX - 5, TRACK.top + i * ((TRACK.bottom - TRACK.top) / 20), 10, (TRACK.bottom - TRACK.top) / 20);
    }

    // Pilots
    for (const pilot of this.pilots) {
      const pos = this._screenPos(pilot);
      const color = pilot.color || '#ffd23f';
      if (!this._reducedMotion && pilot.thrusting) {
        const flame = 14 + Math.random() * 12;
        ctx.fillStyle = pilot.fuel < 24 ? '#ff6b6b' : '#ffd23f';
        ctx.beginPath();
        ctx.moveTo(pos.x - 11, pos.y - 6);
        ctx.lineTo(pos.x - 11 - flame, pos.y);
        ctx.lineTo(pos.x - 11, pos.y + 6);
        ctx.closePath();
        ctx.fill();
      }
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.fillStyle = pilot.finished ? '#6f6791' : color;
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(-11, -10);
      ctx.lineTo(-5, 0);
      ctx.lineTo(-11, 10);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Fuel bar above the rocket
      const fuelRatio = clampNumber(pilot.fuel / FUEL_MAX, 0, 1);
      ctx.fillStyle = 'rgba(9, 7, 19, 0.82)';
      ctx.fillRect(pos.x - 24, pos.y - 24, 48, 6);
      ctx.fillStyle = fuelRatio < 0.25 ? '#ff6b6b' : fuelRatio < 0.55 ? '#ffd23f' : '#35e3c3';
      ctx.fillRect(pos.x - 23, pos.y - 23, 46 * fuelRatio, 4);

      drawOutlinedText(ctx, pilot.name.slice(0, 8), pos.x, pos.y + 22, {
        size: 10,
        fill: '#fff9ee',
        stroke: '#090713',
        lineWidth: 3,
      });
    }

    drawParticles(ctx, this.particles);

    // HUD bar
    drawOutlinedText(ctx, `RACE ${Math.min(this.race, MAX_RACES)} / ${BASE_RACES}`, 18, 28, {
      size: 20,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `Clock ${Math.max(0, this._raceTimer).toFixed(1)}s`, W - 18, 28, {
      size: 18,
      fill: '#fff9ee',
      align: 'right',
    });
    const scoreText = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreText, W / 2, 66, { size: 16, fill: '#d6cdea', lineWidth: 4 });

    // Overlays
    const cx = W / 2;
    const cy = H / 2;
    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(7, 6, 23, 0.5)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `RACE ${this.race}`, cx, cy - 26, { size: 42, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), cx, cy + 34, { size: 60, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Steer through the lit gate gaps · hold THRUST', cx, cy + 92, { size: 18, fill: '#d6cdea' });
    } else if (this._state === 'raceOver') {
      ctx.fillStyle = 'rgba(7, 6, 23, 0.62)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'RACE OVER', cx, 208, { size: 42, fill: '#ffd23f' });
      this._finishOrder.slice(0, 4).forEach((id, place) => {
        const pilot = this.pilots.find((p) => p.id === id);
        if (!pilot) return;
        const award = AWARDS[place] || 0;
        drawOutlinedText(
          ctx,
          `${place + 1}. ${pilot.name}${award > 0 ? `  +${award}` : ''}`,
          cx,
          272 + place * 40,
          { size: 22, fill: pilot.color || '#fff9ee' },
        );
      });
    } else if (this._state === 'over') {
      ctx.fillStyle = 'rgba(7, 6, 23, 0.62)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'SLALOM COMPLETE', cx, cy - 20, { size: 40, fill: '#ffd23f' });
      drawOutlinedText(ctx, 'Counting the podium…', cx, cy + 30, { size: 20, fill: '#fff9ee' });
    }
  }
}
