/**
 * Worms Slither — neon serpent survival arena for 2–4 players.
 *
 * Your worm never stops moving. Steer around the arena and scoop up glowing
 * orbs to grow longer; rival worms that crash into your tail are cut out.
 * A head-on collision takes both worms down. Last worm slithering banks +3
 * (with 3–4 players, the runner-up cut out last adds +1). Three rounds,
 * then sudden-death rounds while the lead is tied (max five).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
  dampAngle,
  rand,
  distance,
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
const ARENA = Object.freeze({ left: 28, top: 100, right: 932, bottom: 566 });
const CX = (ARENA.left + ARENA.right) / 2;
const CY = (ARENA.top + ARENA.bottom) / 2;
const HEAD_R = 13;
const SEG_SPACING = 6;
const START_SEGMENTS = 16;
const GROW_PER_ORB = 2;
const MAX_SEGMENTS = 72;
const BASE_SPEED = 152;
const BOOST_MULT = 1.65;
const BOOST_TIME = 0.55;
const BOOST_COOLDOWN = 2.4;
const ORB_COUNT = 10;
const ORB_R = 8;
const ROUND_TIME = 32;
const COUNTDOWN = 1.6;
const ROUND_OVER_DELAY = 2.1;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const AWARDS = [3, 1, 0, 0];

const AI_STRATEGY = Object.freeze({
  easy: { turnRate: 2.3, speedScale: 0.88, lookahead: 66, caution: 1.5, orbPull: 0.9, boostRate: 0.3 },
  medium: { turnRate: 3.2, speedScale: 0.95, lookahead: 96, caution: 2.2, orbPull: 1.2, boostRate: 0.7 },
  hard: { turnRate: 4.2, speedScale: 1.0, lookahead: 132, caution: 3.0, orbPull: 1.5, boostRate: 1.3 },
});

export class WormsSlitherGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this.worms = [];
    this.orbs = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 0;
    this._roundTimer = ROUND_TIME;
    this._roundOutOrder = [];
    this._lastRanking = [];
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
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
      <section class="arcade-game worms-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">NEON SERPENTS · LAST WORM SLITHERING</span>
            <p class="arcade-subtitle">Eat orbs to grow, wall off rivals with your tail and avoid head-on crashes. Last worm alive takes the round.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="alive">0 alive</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Worms Slither arena. Steer your worm to eat orbs and cut off rivals."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad to steer, tap <b>BOOST</b> for a burst.
          <strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U · P4 numpad + 0.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillAlive = this.container.querySelector('[data-pill="alive"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0, latch: false, touched: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'BOOST',
      onVector: (playerId, x, y) => {
        const control = this._controls.get(playerId);
        if (!control) return;
        control.x = x;
        control.y = y;
        if (x !== 0 || y !== 0) control.touched = true;
      },
      onAction: (playerId) => {
        this._triggerBoost(playerId);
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
    this._beginRound(1);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
    this._deck?.reset();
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
    this.worms = [];
    this.orbs = [];
    this.particles = [];
    this._roundOutOrder = [];
    this._lastRanking = [];
    this._controls.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
    this._pillAlive = null;
  }

  // ── ROUND SETUP ───────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this._state = 'countdown';
    this._stateTimer = COUNTDOWN;
    this._roundTimer = ROUND_TIME;
    this._roundOutOrder = [];
    this._lastRanking = [];
    this.particles = [];
    this._keys.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.latch = false;
      control.touched = false;
    }

    const count = this.players.length;
    const rx = 250;
    const ry = 140;
    this.worms = this.players.map((player, index) => {
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      const a = -Math.PI / 2 + (index / count) * TAU + TAU / (count * 2);
      const x = clampNumber(CX + Math.cos(a) * rx, ARENA.left + 40, ARENA.right - 40);
      const y = clampNumber(CY + Math.sin(a) * ry, ARENA.top + 40, ARENA.bottom - 40);
      const heading = a + Math.PI / 2 + (index % 2 === 0 ? 0.28 : -0.28);
      const body = [];
      for (let i = 1; i <= START_SEGMENTS; i += 1) {
        body.push({
          x: clampNumber(x - Math.cos(heading) * i * SEG_SPACING, ARENA.left + 6, ARENA.right - 6),
          y: clampNumber(y - Math.sin(heading) * i * SEG_SPACING, ARENA.top + 6, ARENA.bottom - 6),
        });
      }
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        x,
        y,
        heading,
        segments: START_SEGMENTS,
        body,
        distAcc: 0,
        alive: true,
        boostTimer: 0,
        boostCooldown: 0,
        wobble: rand(0, TAU),
      };
    });

    this.orbs = [];
    for (let i = 0; i < ORB_COUNT; i += 1) this.orbs.push(this._makeOrb());
    if (this._pillRound) this._pillRound.textContent = `Round ${roundNumber}/${MAX_ROUNDS}`;
    this._updateAlivePill();
  }

  _makeOrb() {
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const orb = {
        x: rand(ARENA.left + 34, ARENA.right - 34),
        y: rand(ARENA.top + 34, ARENA.bottom - 34),
        r: ORB_R + rand(-1.5, 2),
        pulse: rand(0, TAU),
      };
      let clear = true;
      for (const worm of this.worms) {
        if (!worm.alive) continue;
        if (distance(orb.x, orb.y, worm.x, worm.y) < 68) {
          clear = false;
          break;
        }
      }
      if (clear) return orb;
    }
    return {
      x: rand(ARENA.left + 34, ARENA.right - 34),
      y: rand(ARENA.top + 34, ARENA.bottom - 34),
      r: ORB_R,
      pulse: rand(0, TAU),
    };
  }

  _updateAlivePill() {
    if (!this._pillAlive) return;
    const alive = this.worms.filter((worm) => worm.alive).length;
    this._pillAlive.textContent = `${alive} alive`;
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
    if (this._roundTimer <= 0) {
      this._roundTimer = 0;
      this._endRound(true);
      return;
    }

    for (const worm of this.worms) {
      if (!worm.alive) continue;
      worm.wobble += dt * 6;
      worm.boostCooldown = Math.max(0, worm.boostCooldown - dt);
      worm.boostTimer = Math.max(0, worm.boostTimer - dt);

      let desiredHeading = worm.heading;
      let wantBoost = false;

      if (worm.isAI) {
        const steer = this._aiSteer(worm);
        desiredHeading = steer.heading;
        wantBoost = steer.boost;
      } else {
        const control = this._controls.get(worm.id);
        const layout = KEY_LAYOUTS[this.players.findIndex((p) => p.id === worm.id)] || KEY_LAYOUTS[0];
        const keys = readKeyVector(this._keys, layout);
        let dx = control ? control.x : 0;
        let dy = control ? control.y : 0;
        if (Math.abs(keys.x) > 0.05 || Math.abs(keys.y) > 0.05) {
          dx = keys.x;
          dy = keys.y;
        }
        const len = Math.hypot(dx, dy);
        if (len > 0.25) desiredHeading = Math.atan2(dy, dx);
        const actionDown = layout.action.some((code) => this._keys.has(code));
        if (actionDown && !control.latch) {
          control.latch = true;
          this._triggerBoost(worm.id);
        } else if (!actionDown && control) {
          control.latch = false;
        }
      }

      const turnRate = worm.isAI ? worm.strategy.turnRate : 3.6;
      const angleDelta = Math.atan2(Math.sin(desiredHeading - worm.heading), Math.cos(desiredHeading - worm.heading));
      const stepTurn = clampNumber(angleDelta, -turnRate * dt, turnRate * dt);
      worm.heading += stepTurn;

      if (worm.boostCooldown <= 0 && worm.boostTimer <= 0 && (wantBoost || (worm.isAI && Math.random() < worm.strategy.boostRate * dt))) {
        worm.boostTimer = BOOST_TIME;
        worm.boostCooldown = BOOST_COOLDOWN;
        const sparkX = worm.x - Math.cos(worm.heading) * HEAD_R;
        const sparkY = worm.y - Math.sin(worm.heading) * HEAD_R;
        spawnBurst(this.particles, sparkX, sparkY, worm.color, 6, { speed: 110, life: 0.3, size: 3 });
      }

      const speedScale = worm.isAI ? worm.strategy.speedScale : 1;
      const speed = BASE_SPEED * speedScale * (worm.boostTimer > 0 ? BOOST_MULT : 1);
      worm.x += Math.cos(worm.heading) * speed * dt;
      worm.y += Math.sin(worm.heading) * speed * dt;
      worm.distAcc += speed * dt;

      while (worm.distAcc >= SEG_SPACING) {
        worm.distAcc -= SEG_SPACING;
        worm.body.unshift({ x: worm.x, y: worm.y });
      }
      const maxPoints = Math.max(START_SEGMENTS, Math.round(worm.segments));
      while (worm.body.length > maxPoints) worm.body.pop();

      // Orb munching
      for (let i = this.orbs.length - 1; i >= 0; i -= 1) {
        const orb = this.orbs[i];
        if (distance(worm.x, worm.y, orb.x, orb.y) <= HEAD_R + orb.r + 2) {
          this.orbs.splice(i, 1);
          worm.segments = Math.min(MAX_SEGMENTS, worm.segments + GROW_PER_ORB);
          spawnBurst(this.particles, orb.x, orb.y, worm.color, 12, { speed: 160, life: 0.42, size: 3.4 });
          spawnBurst(this.particles, orb.x, orb.y, '#ffd23f', 6, { speed: 100, life: 0.32, size: 2.8 });
          this.orbs.push(this._makeOrb());
        }
      }
    }

    this._resolveDeaths();

    const alive = this.worms.filter((worm) => worm.alive);
    this._updateAlivePill();
    if (alive.length <= 1) this._endRound(false);
  }

  _triggerBoost(playerId) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'running') return;
    const worm = this.worms.find((w) => w.id === playerId);
    if (!worm || !worm.alive || worm.isAI) return;
    if (worm.boostCooldown > 0 || worm.boostTimer > 0) return;
    worm.boostTimer = BOOST_TIME;
    worm.boostCooldown = BOOST_COOLDOWN;
    spawnBurst(this.particles, worm.x - Math.cos(worm.heading) * HEAD_R, worm.y - Math.sin(worm.heading) * HEAD_R, worm.color, 7, {
      speed: 130,
      life: 0.32,
      size: 3,
    });
  }

  _aiSteer(worm) {
    const s = worm.strategy;
    let ax = 0;
    let ay = 0;
    const cos = Math.cos(worm.heading);
    const sin = Math.sin(worm.heading);

    // Pull toward the closest orb (weighted slightly toward what's ahead).
    let bestOrb = null;
    let bestScore = Infinity;
    for (const orb of this.orbs) {
      const dx = orb.x - worm.x;
      const dy = orb.y - worm.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ahead = (dx * cos + dy * sin) / dist;
      const score = dist * (1.35 - ahead * 0.45);
      if (score < bestScore) {
        bestScore = score;
        bestOrb = orb;
      }
    }
    if (bestOrb) {
      const dx = bestOrb.x - worm.x;
      const dy = bestOrb.y - worm.y;
      const dist = Math.hypot(dx, dy) || 1;
      ax += (dx / dist) * s.orbPull;
      ay += (dy / dist) * s.orbPull;
    }

    // Wall avoidance
    const margin = 84;
    if (worm.x - ARENA.left < margin) ax += ((margin - (worm.x - ARENA.left)) / margin) * 2.8;
    if (ARENA.right - worm.x < margin) ax -= ((margin - (ARENA.right - worm.x)) / margin) * 2.8;
    if (worm.y - ARENA.top < margin) ay += ((margin - (worm.y - ARENA.top)) / margin) * 2.8;
    if (ARENA.bottom - worm.y < margin) ay -= ((margin - (ARENA.bottom - worm.y)) / margin) * 2.8;

    // Obstacle avoidance (other worms' bodies + heads)
    for (const other of this.worms) {
      if (other.id === worm.id || !other.alive) continue;
      const hx = other.x - worm.x;
      const hy = other.y - worm.y;
      const hd = Math.hypot(hx, hy) || 1;
      if (hd < s.lookahead * 1.2) {
        const weight = (1 - hd / (s.lookahead * 1.2)) * s.caution * 2.4;
        ax -= (hx / hd) * weight;
        ay -= (hy / hd) * weight;
      }
      for (let i = 0; i < other.body.length; i += 3) {
        const point = other.body[i];
        const dx = point.x - worm.x;
        const dy = point.y - worm.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < s.lookahead) {
          const ahead = (dx * cos + dy * sin) / dist;
          if (ahead > 0.05) {
            const weight = (1 - dist / s.lookahead) * s.caution * 2.1;
            ax -= (dx / dist) * weight;
            ay -= (dy / dist) * weight;
          }
        }
      }
    }

    const length = Math.hypot(ax, ay);
    const heading = length > 0.04 ? Math.atan2(ay, ax) : worm.heading;
    const boost = worm.boostCooldown <= 0 && bestOrb && distance(worm.x, worm.y, bestOrb.x, bestOrb.y) < 170
      && Math.abs(Math.sin(desiredDiff(heading, worm.heading))) < 0.35;
    return { heading, boost };
  }

  _resolveDeaths() {
    const dead = new Set();
    const alive = this.worms.filter((worm) => worm.alive);

    for (const worm of alive) {
      // Walls
      if (worm.x < ARENA.left + HEAD_R * 0.4 || worm.x > ARENA.right - HEAD_R * 0.4
        || worm.y < ARENA.top + HEAD_R * 0.4 || worm.y > ARENA.bottom - HEAD_R * 0.4) {
        dead.add(worm.id);
        continue;
      }
      // Head-on collisions
      for (const other of alive) {
        if (other.id === worm.id) continue;
        if (distance(worm.x, worm.y, other.x, other.y) < HEAD_R * 1.8) {
          dead.add(worm.id);
          dead.add(other.id);
        }
      }
      if (dead.has(worm.id)) continue;

      // Rival bodies
      for (const other of alive) {
        if (other.id === worm.id) continue;
        for (let i = 2; i < other.body.length; i += 1) {
          const point = other.body[i];
          if (distance(worm.x, worm.y, point.x, point.y) < HEAD_R * 0.82 + 5) {
            dead.add(worm.id);
            break;
          }
        }
        if (dead.has(worm.id)) break;
      }
      if (dead.has(worm.id)) continue;

      // Self collision (only the older tail section)
      const startCheck = Math.max(20, Math.round(worm.segments * 0.35));
      for (let i = startCheck; i < worm.body.length; i += 2) {
        const point = worm.body[i];
        if (distance(worm.x, worm.y, point.x, point.y) < HEAD_R * 0.72 + 4) {
          dead.add(worm.id);
          break;
        }
      }
    }

    for (const worm of alive) {
      if (!dead.has(worm.id)) continue;
      worm.alive = false;
      this._roundOutOrder.push(worm.id);
      spawnBurst(this.particles, worm.x, worm.y, worm.color, 22, { speed: 220, life: 0.62, size: 4 });
      spawnBurst(this.particles, worm.x, worm.y, '#fff9ee', 9, { speed: 150, life: 0.42, size: 3 });
    }
  }

  _endRound(timedOut) {
    if (this._state !== 'running') return;
    this._state = 'roundOver';
    this._stateTimer = ROUND_OVER_DELAY;
    const alive = this.worms.filter((worm) => worm.alive);
    let ranking;
    if (timedOut) {
      const sortedAlive = [...alive].sort((a, b) => b.segments - a.segments || a.id.localeCompare(b.id));
      ranking = [...sortedAlive.map((w) => w.id), ...this._roundOutOrder];
    } else if (alive.length === 1) {
      ranking = [...this._roundOutOrder, alive[0].id];
    } else {
      ranking = [...this._roundOutOrder];
    }
    this._lastRanking = ranking;
    ranking.forEach((id, place) => {
      const award = AWARDS[place] || 0;
      if (award <= 0) return;
      const worm = this.worms.find((w) => w.id === id);
      const next = (this.scores.get(id) || 0) + award;
      this.scores.set(id, next);
      this.emitScoreUpdate(id, next);
      if (worm) spawnBurst(this.particles, worm.x, worm.y, worm.color, 16, { speed: 200, life: 0.7, size: 4 });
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
      ? `${winners.map((w) => w.name).join(' & ')} coil at the top with ${top} pts!`
      : `${winners[0]?.name || 'Winner'} slithered last and takes the crown with ${top} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round,
      summary,
      meta: { scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const t = performance.now() / 1000;

    // Backdrop
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#0d0a24');
    grad.addColorStop(1, '#070614');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Arena field
    ctx.fillStyle = 'rgba(28, 22, 64, 0.72)';
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);
    ctx.strokeStyle = 'rgba(155, 140, 255, 0.12)';
    ctx.lineWidth = 1;
    for (let x = ARENA.left + 40; x < ARENA.right; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, ARENA.top);
      ctx.lineTo(x, ARENA.bottom);
      ctx.stroke();
    }
    for (let y = ARENA.top + 40; y < ARENA.bottom; y += 40) {
      ctx.beginPath();
      ctx.moveTo(ARENA.left, y);
      ctx.lineTo(ARENA.right, y);
      ctx.stroke();
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#35e3c3';
    ctx.strokeRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);

    // Orbs
    for (const orb of this.orbs) {
      const pulse = 1 + Math.sin(t * 5 + orb.pulse) * 0.16;
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r * pulse * 1.9, 0, TAU);
      ctx.fillStyle = 'rgba(255, 210, 63, 0.16)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r * pulse, 0, TAU);
      ctx.fillStyle = '#ffd23f';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff9ee';
      ctx.stroke();
    }

    // Worms
    for (const worm of this.worms) {
      if (!worm.alive) continue;
      const count = worm.body.length;
      for (let i = count - 1; i >= 0; i -= 1) {
        const point = worm.body[i];
        const taper = 1 - clampNumber(i / Math.max(1, count), 0, 1) * 0.45;
        const radius = (HEAD_R - 2.5) * taper;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, TAU);
        ctx.fillStyle = worm.color;
        ctx.globalAlpha = 0.45 + (1 - i / Math.max(1, count)) * 0.4;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (worm.boostTimer > 0) {
        ctx.beginPath();
        ctx.arc(worm.x, worm.y, HEAD_R + 7, 0, TAU);
        ctx.strokeStyle = 'rgba(255, 210, 63, 0.75)';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(worm.x, worm.y, HEAD_R, 0, TAU);
      ctx.fillStyle = worm.color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();

      const eyeOffset = 0.55;
      const eyeDist = HEAD_R * 0.48;
      const cos = Math.cos(worm.heading);
      const sin = Math.sin(worm.heading);
      for (const side of [-1, 1]) {
        const ex = worm.x + cos * eyeDist - sin * eyeDist * eyeOffset * side;
        const ey = worm.y + sin * eyeDist + cos * eyeDist * eyeOffset * side;
        ctx.beginPath();
        ctx.arc(ex, ey, 3.3, 0, TAU);
        ctx.fillStyle = '#fff9ee';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(ex + cos * 1.3, ey + sin * 1.3, 1.7, 0, TAU);
        ctx.fillStyle = '#090713';
        ctx.fill();
      }
    }

    drawParticles(ctx, this.particles);

    // HUD
    drawOutlinedText(ctx, `ROUND ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 22, 30, {
      size: 22,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `Clock ${Math.max(0, this._roundTimer).toFixed(1)}s`, W - 22, 30, {
      size: 19,
      fill: '#fff9ee',
      align: 'right',
    });

    const scoreRow = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreRow, W / 2, 68, { size: 18, fill: '#d6cdea', lineWidth: 4 });

    // Timer bar
    const barW = 260;
    const barX = W / 2 - barW / 2;
    const ratio = clampNumber(this._roundTimer / ROUND_TIME, 0, 1);
    ctx.fillStyle = 'rgba(9, 7, 19, 0.8)';
    ctx.fillRect(barX, 86, barW, 7);
    ctx.fillStyle = ratio < 0.25 ? '#ff6b6b' : '#35e3c3';
    ctx.fillRect(barX, 86, barW * ratio, 7);

    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(7, 6, 20, 0.5)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `ROUND ${this.round}`, W / 2, H / 2 - 34, { size: 42, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, H / 2 + 36, { size: 64, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Eat orbs · grow long · cut off rivals', W / 2, H / 2 + 100, { size: 19, fill: '#d6cdea' });
    } else if (this._state === 'roundOver') {
      ctx.fillStyle = 'rgba(7, 6, 20, 0.68)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'ROUND OVER', W / 2, 196, { size: 40, fill: '#ffd23f' });
      this._lastRanking.slice(0, 4).forEach((id, place) => {
        const worm = this.worms.find((w) => w.id === id);
        if (!worm) return;
        const award = AWARDS[place] || 0;
        drawOutlinedText(
          ctx,
          `${place + 1}. ${worm.name}${award > 0 ? `   +${award}` : ''}`,
          W / 2,
          262 + place * 44,
          { size: 24, fill: worm.color || '#fff9ee' },
        );
      });
    }
  }
}

function desiredDiff(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}
