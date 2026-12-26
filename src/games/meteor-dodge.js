/**
 * Meteor Dodge — falling-debris survival arena for 2–4 players.
 *
 * Slip between accelerating meteor tiers. Each pilot carries three hearts;
 * every hit costs one and grants a brief shield. Last pilot standing banks
 * +3 (with 3–4 players the runner-up eliminated last adds +1). Three rounds,
 * then sudden-death tiebreak rounds while the lead is tied (max five).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
  rand,
  distance,
  normalize,
  fitArcadeCanvas,
  stagePoint,
  drawOutlinedText,
  drawHeart,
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
const ARENA = Object.freeze({ left: 26, top: 96, right: W - 26, bottom: H - 34 });
const PILOT_R = 14;
const PILOT_SPEED = 345;
const START_HEARTS = 3;
const DASH_TIME = 0.3;
const DASH_COOLDOWN = 2.2;
const ROUND_TIME = 28;
const COUNTDOWN = 1.5;
const ROUND_OVER_DELAY = 2.1;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const AWARDS = [3, 1, 0, 0];
const METEOR_COLORS = ['#ff9f43', '#ff6b6b', '#ffd23f', '#b388ff', '#35e3c3'];

const SPAWN_POS = Object.freeze({
  2: [{ x: 350, y: 500 }, { x: 610, y: 500 }],
  3: [{ x: 270, y: 500 }, { x: 480, y: 500 }, { x: 690, y: 500 }],
  4: [{ x: 230, y: 500 }, { x: 400, y: 500 }, { x: 560, y: 500 }, { x: 730, y: 500 }],
});

const AI_STRATEGY = Object.freeze({
  easy: { speedScale: 0.78, lookahead: 0.52, avoidPad: 8, noise: 0.32, dashChance: 0.12 },
  medium: { speedScale: 0.9, lookahead: 0.72, avoidPad: 20, noise: 0.14, dashChance: 0.42 },
  hard: { speedScale: 1.0, lookahead: 0.94, avoidPad: 32, noise: 0.04, dashChance: 0.85 },
});

export class MeteorDodgeGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this.pilots = [];
    this.meteors = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 0;
    this._roundTimer = ROUND_TIME;
    this._elapsed = 0;
    this._spawnTimer = 0;
    this._outOrder = [];
    this._lastRanking = [];
    this._shake = 0;
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._drags = new Map();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
    this._pillTier = null;
    this._pillAlive = null;
    this._framePending = false;
    this._lastTs = 0;
    this._reducedMotion = false;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game meteor-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">METEOR SHOWER · LAST PILOT FLYING</span>
            <p class="arcade-subtitle">Weave through escalating meteor tiers. Three hearts each — last pilot standing takes the round, runner-up adds a bonus point.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="alive">0 flying</b></span>
            <span class="arcade-pill"><b data-pill="tier">Tier 1</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Meteor Dodge arena. Drag your pad or the arena, or use keys, to dodge falling meteors."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad (or drag on the arena) to fly, tap <b>DASH</b> for a burst.
          <strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U · P4 numpad + 0.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillAlive = this.container.querySelector('[data-pill="alive"]');
    this._pillTier = this.container.querySelector('[data-pill="tier"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0, dashLatch: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'DASH',
      onVector: (playerId, x, y) => {
        const control = this._controls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
      },
      onAction: (playerId) => {
        this._triggerHumanDash(playerId);
      },
    });

    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._keys.clear());

    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || this._phase !== 'playing' || this._state !== 'running') return;
      const point = stagePoint(event, this._canvas, W, H);
      let nearest = null;
      let best = Infinity;
      for (const pilot of this.pilots) {
        if (pilot.isAI || !pilot.alive) continue;
        const d = distance(point.x, point.y, pilot.x, pilot.y);
        if (d < best) {
          best = d;
          nearest = pilot;
        }
      }
      if (!nearest) return;
      event.preventDefault();
      try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
      this._drags.set(event.pointerId, { playerId: nearest.id, x: point.x, y: point.y });
    });
    this.listen(this._canvas, 'pointermove', (event) => {
      const drag = this._drags.get(event.pointerId);
      if (!drag) return;
      const point = stagePoint(event, this._canvas, W, H);
      drag.x = point.x;
      drag.y = point.y;
    });
    const endDrag = (event) => this._drags.delete(event.pointerId);
    this.listen(this._canvas, 'pointerup', endDrag);
    this.listen(this._canvas, 'pointercancel', endDrag);
    this.listen(this._canvas, 'lostpointercapture', endDrag);
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());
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
    this._drags.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.dashLatch = false;
    }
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
    this.meteors = [];
    this.particles = [];
    this._outOrder = [];
    this._lastRanking = [];
    this._controls.clear();
    this._drags.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
    this._pillTier = null;
    this._pillAlive = null;
  }

  // ── ROUND SETUP ───────────────────────────────────────────────────────────

  _tier() {
    return this._elapsed < 9 ? 1 : this._elapsed < 18 ? 2 : 3;
  }

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this._state = 'countdown';
    this._stateTimer = COUNTDOWN;
    this._roundTimer = ROUND_TIME;
    this._elapsed = 0;
    this._spawnTimer = 0.55;
    this._outOrder = [];
    this._lastRanking = [];
    this._shake = 0;
    this.particles = [];
    this.meteors = [];
    this._keys.clear();
    this._drags.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.dashLatch = false;
    }

    const spawns = SPAWN_POS[this.players.length] || SPAWN_POS[4];
    this.pilots = this.players.map((player, index) => {
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      const spawn = spawns[index] || { x: W / 2, y: 500 };
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        hearts: START_HEARTS,
        alive: true,
        invuln: 0,
        dashTimer: 0,
        dashCooldown: 0,
        homeX: spawn.x,
        wobble: rand(0, TAU),
      };
    });
    if (this._pillRound) this._pillRound.textContent = `Round ${roundNumber}/${MAX_ROUNDS}`;
    if (this._pillTier) this._pillTier.textContent = 'Tier 1';
    this._updateAlivePill();
    for (const pilot of this.pilots) {
      if (!pilot.isAI) this._deck?.setCooldown(pilot.id, false);
    }
  }

  _updateAlivePill() {
    if (!this._pillAlive) return;
    const alive = this.pilots.filter((p) => p.alive).length;
    this._pillAlive.textContent = `${alive} flying`;
  }

  // ── FRAME LOOP ────────────────────────────────────────────────────────────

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
    this._shake = Math.max(0, this._shake - dt);

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) this._state = 'running';
      return;
    }
    if (this._state === 'roundOver') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) this._afterRound();
      return;
    }
    if (this._state !== 'running') return;

    this._roundTimer -= dt;
    this._elapsed += dt;
    const tier = this._tier();
    if (this._pillTier) this._pillTier.textContent = `Tier ${tier}`;
    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0) {
      const count = tier === 1 ? 1 : tier === 2 ? (Math.random() < 0.6 ? 2 : 1) : (Math.random() < 0.55 ? 3 : 2);
      const interval = tier === 1 ? 0.62 : tier === 2 ? 0.47 : 0.35;
      this._spawnTimer = interval * rand(0.82, 1.2);
      for (let i = 0; i < count; i += 1) this._spawnMeteor(tier);
    }

    // Pilots
    for (const pilot of this.pilots) {
      if (!pilot.alive) continue;
      pilot.invuln = Math.max(0, pilot.invuln - dt);
      pilot.dashCooldown = Math.max(0, pilot.dashCooldown - dt);
      pilot.dashTimer = Math.max(0, pilot.dashTimer - dt);

      let ix = 0;
      let iy = 0;
      if (pilot.isAI) {
        const vec = this._aiVector(pilot);
        ix = vec.x;
        iy = vec.y;
      } else {
        const control = this._controls.get(pilot.id);
        const seat = this.players.findIndex((p) => p.id === pilot.id);
        const layout = KEY_LAYOUTS[seat] || KEY_LAYOUTS[0];
        const keys = readKeyVector(this._keys, layout);
        const actionDown = layout.action.some((code) => this._keys.has(code));
        if (actionDown && control && !control.dashLatch) {
          control.dashLatch = true;
          this._triggerHumanDash(pilot.id);
        } else if (!actionDown && control) {
          control.dashLatch = false;
        }

        // Arena drag has priority, then keyboard, then joystick pad.
        let dragTarget = null;
        for (const drag of this._drags.values()) {
          if (drag.playerId === pilot.id) dragTarget = drag;
        }
        if (dragTarget) {
          const dx = dragTarget.x - pilot.x;
          const dy = dragTarget.y - pilot.y;
          if (Math.hypot(dx, dy) > 6) {
            const dir = normalize(dx, dy);
            ix = dir.x;
            iy = dir.y;
          }
        } else if (Math.abs(keys.x) > 0.05 || Math.abs(keys.y) > 0.05) {
          ix = keys.x;
          iy = keys.y;
        } else if (control) {
          ix = control.x;
          iy = control.y;
        }
      }

      const speed = PILOT_SPEED * (pilot.isAI ? pilot.strategy.speedScale : 1) * (pilot.dashTimer > 0 ? 1.85 : 1);
      pilot.vx = damp(pilot.vx, ix * speed, 14, dt);
      pilot.vy = damp(pilot.vy, iy * speed, 14, dt);
      pilot.x += pilot.vx * dt;
      pilot.y += pilot.vy * dt;
      if (pilot.x < ARENA.left + PILOT_R) {
        pilot.x = ARENA.left + PILOT_R;
        pilot.vx = 0;
      } else if (pilot.x > ARENA.right - PILOT_R) {
        pilot.x = ARENA.right - PILOT_R;
        pilot.vx = 0;
      }
      if (pilot.y < ARENA.top + PILOT_R) {
        pilot.y = ARENA.top + PILOT_R;
        pilot.vy = 0;
      } else if (pilot.y > ARENA.bottom - PILOT_R) {
        pilot.y = ARENA.bottom - PILOT_R;
        pilot.vy = 0;
      }

      if (pilot.dashTimer > 0 && Math.random() < dt * 40) {
        this.particles.push({
          x: pilot.x + rand(-5, 5),
          y: pilot.y + rand(-5, 5),
          vx: rand(-25, 25),
          vy: rand(-25, 25),
          life: 0.24,
          maxLife: 0.24,
          size: rand(2, 4),
          color: pilot.color,
          gravity: 0,
        });
      }

      if (!pilot.isAI) this._deck?.setCooldown(pilot.id, pilot.dashCooldown > 0 || !pilot.alive);
    }

    // Meteors
    for (let i = this.meteors.length - 1; i >= 0; i -= 1) {
      const m = this.meteors[i];
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.rotation += m.spin * dt;
      if (!this._reducedMotion && Math.random() < dt * 12) {
        this.particles.push({
          x: m.x + rand(-m.r * 0.4, m.r * 0.4),
          y: m.y - m.r * 0.3,
          vx: rand(-18, 18),
          vy: rand(-60, -20),
          life: 0.32,
          maxLife: 0.32,
          size: rand(2.5, 4.5),
          color: m.color,
          gravity: 0,
        });
      }
      if (m.y > ARENA.bottom + m.r + 16) {
        this.meteors.splice(i, 1);
        continue;
      }
      let hit = false;
      for (const pilot of this.pilots) {
        if (!pilot.alive || pilot.invuln > 0) continue;
        if (distance(pilot.x, pilot.y, m.x, m.y) < PILOT_R + m.r * 0.72) {
          hit = true;
          pilot.hearts -= 1;
          pilot.invuln = 1.15;
          this._shake = Math.max(this._shake, 0.24);
          spawnBurst(this.particles, m.x, m.y, m.color, 14, { speed: 210, life: 0.48, size: 3.8 });
          spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 12, { speed: 230, life: 0.5, size: 4 });
          if (pilot.hearts <= 0) {
            pilot.hearts = 0;
            pilot.alive = false;
            pilot.vx = 0;
            pilot.vy = 0;
            this._outOrder.push(pilot.id);
            spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 24, { speed: 280, life: 0.65, size: 4.2 });
            this._updateAlivePill();
            if (!pilot.isAI) this._deck?.setCooldown(pilot.id, true);
          }
          break;
        }
      }
      if (hit) this.meteors.splice(i, 1);
    }

    const alive = this.pilots.filter((pilot) => pilot.alive);
    if (alive.length <= 1) {
      this._endRound(false);
    } else if (this._roundTimer <= 0) {
      this._roundTimer = 0;
      this._endRound(true);
    }
  }

  _spawnMeteor(tier) {
    const r = rand(12, 21) + (tier - 1) * 1.5;
    this.meteors.push({
      x: rand(ARENA.left + 18, ARENA.right - 18),
      y: ARENA.top - r - 8,
      vx: rand(-42, 42) + (tier - 1) * rand(-10, 10),
      vy: rand(150, 215) * (1 + (tier - 1) * 0.19) + this._elapsed * 2.6,
      r,
      rotation: rand(0, TAU),
      spin: rand(-3.2, 3.2),
      color: METEOR_COLORS[Math.floor(Math.random() * METEOR_COLORS.length)],
      sides: 6 + Math.floor(Math.random() * 3),
      verts: Array.from({ length: 8 }, () => rand(0.78, 1.12)),
    });
  }

  _aiVector(pilot) {
    const s = pilot.strategy;
    let vx = 0;
    let vy = 0;
    let danger = false;
    pilot.wobble += 0.016;

    for (const m of this.meteors) {
      const t = (pilot.y - m.y) / m.vy;
      if (t <= 0 || t > s.lookahead) continue;
      const predX = m.x + m.vx * t;
      const reach = m.r + 30 + s.avoidPad;
      const gap = predX - pilot.x;
      if (Math.abs(gap) < reach) {
        danger = true;
        const dir = gap >= 0 ? -1 : 1;
        const strength = (1 - Math.abs(gap) / reach) * (1.3 - t / s.lookahead * 0.5) * 2.8;
        vx += dir * strength;
        if (Math.abs(gap) < 22 && pilot.dashCooldown <= 0 && Math.random() < s.dashChance) {
          this._applyDash(pilot);
        }
      }
    }

    if (!danger) {
      vx += (pilot.homeX - pilot.x) * 0.0022;
      vy += (ARENA.bottom - 70 - pilot.y) * 0.0022;
    }

    // Wall avoidance
    if (pilot.x - ARENA.left < 54) vx += 1.2;
    if (ARENA.right - pilot.x < 54) vx -= 1.2;
    if (pilot.y - ARENA.top < 46) vy += 1.1;
    if (ARENA.bottom - pilot.y < 40) vy -= 1.1;

    vx += Math.sin(pilot.wobble * 2.1 + pilot.homeX) * s.noise;
    vy += Math.cos(pilot.wobble * 1.7 + pilot.homeX) * s.noise;

    const len = Math.hypot(vx, vy);
    if (len > 1) {
      vx /= len;
      vy /= len;
    }
    return { x: vx, y: vy };
  }

  _triggerHumanDash(playerId) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'running') return;
    const pilot = this.pilots.find((p) => p.id === playerId);
    if (!pilot || pilot.isAI || !pilot.alive) return;
    this._applyDash(pilot);
  }

  _applyDash(pilot) {
    if (pilot.dashCooldown > 0 || pilot.dashTimer > 0 || !pilot.alive) return;
    pilot.dashTimer = DASH_TIME;
    pilot.dashCooldown = DASH_COOLDOWN;
    spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 7, { speed: 130, life: 0.32, size: 3 });
  }

  _endRound(timedOut) {
    if (this._state !== 'running') return;
    this._state = 'roundOver';
    this._stateTimer = ROUND_OVER_DELAY;
    const alive = this.pilots.filter((pilot) => pilot.alive);
    let ranking;
    if (timedOut) {
      const sortedAlive = [...alive].sort((a, b) => b.hearts - a.hearts || a.id.localeCompare(b.id));
      ranking = [
        ...sortedAlive.map((p) => p.id),
        ...[...this._outOrder].reverse(),
      ];
    } else if (alive.length === 1) {
      ranking = [alive[0].id, ...[...this._outOrder].reverse()];
    } else {
      ranking = [...this._outOrder].reverse();
    }
    this._lastRanking = ranking;
    ranking.forEach((id, place) => {
      let award = AWARDS[place] || 0;
      if (place === 1 && this.players.length < 3) award = 0;
      if (award <= 0) return;
      const pilot = this.pilots.find((p) => p.id === id);
      const next = (this.scores.get(id) || 0) + award;
      this.scores.set(id, next);
      this.emitScoreUpdate(id, next);
      if (pilot) spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 16 + place * 4, { speed: 210, life: 0.7, size: 4 });
    });
  }

  _afterRound() {
    if (this._ended) return;
    const tied = this._isTied();
    const mustContinue = this.round < BASE_ROUNDS || (tied && this.round < MAX_ROUNDS);
    if (mustContinue) this._beginRound(this.round + 1);
    else this._finishMatch();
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
    this._state = 'over';
    const top = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const winnerIds = this.players.filter((p) => (this.scores.get(p.id) || 0) === top).map((p) => p.id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = winnerIds.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} rode out the shower level at ${top} pts!`
      : `${winners[0]?.name || 'Pilot'} outlasted every meteor for ${top} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round,
      summary,
      meta: { scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _drawMeteor(ctx, m) {
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(m.rotation);
    ctx.beginPath();
    for (let i = 0; i < m.sides; i += 1) {
      const angle = (i / m.sides) * TAU;
      const radius = m.r * m.verts[i % m.verts.length];
      const px = Math.cos(angle) * radius;
      const py = Math.sin(angle) * radius;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = m.color;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#fff9ee';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-m.r * 0.3, -m.r * 0.3, m.r * 0.24, 0, TAU);
    ctx.fillStyle = 'rgba(9, 7, 19, 0.35)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(m.r * 0.26, m.r * 0.18, m.r * 0.18, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const time = performance.now() / 1000;

    ctx.save();
    if (this._shake > 0 && !this._reducedMotion) {
      ctx.translate(rand(-1, 1) * this._shake * 16, rand(-1, 1) * this._shake * 16);
    }

    // Deep-space backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#080718');
    bg.addColorStop(1, '#130a26');
    ctx.fillStyle = bg;
    ctx.fillRect(-20, -20, W + 40, H + 40);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
    for (let i = 0; i < 70; i += 1) {
      const x = (i * 173.3) % W;
      const y = 82 + ((i * 91.7) % (H - 92));
      const s = 1 + (i % 3) * 0.6;
      ctx.fillRect(x, y, s, s);
    }

    // Arena
    ctx.fillStyle = 'rgba(28, 20, 64, 0.75)';
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);
    const tier = this._tier();
    ctx.lineWidth = 4;
    ctx.strokeStyle = tier === 1 ? '#35e3c3' : tier === 2 ? '#ffd23f' : '#ff6b6b';
    ctx.strokeRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);

    // Meteor shadows/warnings at top
    for (const m of this.meteors) {
      if (m.y < ARENA.top + 8) {
        ctx.fillStyle = 'rgba(255, 107, 107, 0.22)';
        ctx.beginPath();
        ctx.ellipse(m.x, ARENA.top + 3, m.r * 1.2, 4, 0, 0, TAU);
        ctx.fill();
      }
      this._drawMeteor(ctx, m);
    }

    // Pilots
    for (const pilot of this.pilots) {
      if (!pilot.alive) continue;
      const blinking = pilot.invuln > 0 && Math.floor(pilot.invuln * 14) % 2 === 0;
      const color = pilot.color || '#ffd23f';
      ctx.save();
      ctx.translate(pilot.x, pilot.y);
      ctx.globalAlpha = blinking ? 0.45 : 1;
      if (pilot.dashTimer > 0) {
        ctx.beginPath();
        ctx.arc(0, 0, PILOT_R + 8, 0, TAU);
        ctx.strokeStyle = 'rgba(255, 210, 63, 0.8)';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, PILOT_R, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Visor
      ctx.beginPath();
      ctx.arc(3, -3, 6.5, -0.4, 1.6);
      ctx.fillStyle = '#0f2a3a';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(5.5, -4, 2, 0, TAU);
      ctx.fillStyle = '#c8f7ff';
      ctx.fill();
      ctx.restore();

      // Hearts row
      for (let i = 0; i < START_HEARTS; i += 1) {
        drawHeart(ctx, pilot.x - 12 + i * 11, pilot.y - PILOT_R - 12, 9, '#ff6b6b', i >= pilot.hearts);
      }
      drawOutlinedText(ctx, pilot.name.slice(0, 8), pilot.x, pilot.y + PILOT_R + 11, {
        size: 10,
        fill: color,
        stroke: '#090713',
        lineWidth: 3,
      });
    }

    drawParticles(ctx, this.particles);
    ctx.restore();

    // HUD
    drawOutlinedText(ctx, `ROUND ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 20, 28, {
      size: 21,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `Tier ${tier}  ·  Clock ${Math.max(0, this._roundTimer).toFixed(1)}s`, W - 20, 28, {
      size: 18,
      fill: '#fff9ee',
      align: 'right',
    });
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreLine, W / 2, 62, { size: 17, fill: '#d6cdea', lineWidth: 4 });

    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(6, 5, 18, 0.5)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `ROUND ${this.round}`, W / 2, H / 2 - 32, { size: 42, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, H / 2 + 34, { size: 64, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Dodge the meteors · 3 hearts each · last pilot flying wins', W / 2, H / 2 + 98, { size: 18, fill: '#d6cdea' });
    } else if (this._state === 'roundOver') {
      ctx.fillStyle = 'rgba(6, 5, 18, 0.66)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'ROUND OVER', W / 2, 204, { size: 42, fill: '#ffd23f' });
      this._lastRanking.slice(0, 4).forEach((id, place) => {
        const pilot = this.pilots.find((p) => p.id === id);
        if (!pilot) return;
        let award = AWARDS[place] || 0;
        if (place === 1 && this.players.length < 3) award = 0;
        drawOutlinedText(
          ctx,
          `${place + 1}. ${pilot.name}${award > 0 ? `   +${award}` : ''}`,
          W / 2,
          270 + place * 44,
          { size: 24, fill: pilot.color || '#fff9ee' },
        );
      });
    }
  }
}
