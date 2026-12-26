/**
 * Top-Down Racing — pocket oval circuit sprint for 2–4 players.
 *
 * Auto-throttle carries your car around a neon three-lap oval. Steer with
 * your pad, ease off (push down) to tighten hairpins, and tap BOOST down the
 * straights. Crossing the line first banks +3 and the runner-up adds +1.
 * Three races decide the champion; tied leads go to sudden-death races
 * (up to five).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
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
const CX = W / 2;
const CY = 344;
const RX = 314;
const RY = 188;
const INNER_RHO = 0.7;
const OUTER_RHO = 1.3;
const CAR_R = 15;
const LAPS = 3;
const BASE_RACES = 3;
const MAX_RACES = 5;
const RACE_TIME = 60;
const BASE_MAX_SPEED = 320;
const BOOST_ADD = 165;
const BOOST_TIME = 1.05;
const BOOST_COOLDOWN = 2.6;
const ACCEL = 270;
const BRAKE_DECEL = 420;
const TURN_RATE = 2.45;
const AWARDS = [3, 1, 0, 0];

const AI_STRATEGY = Object.freeze({
  easy: { speedScale: 0.86, steerSkill: 0.58, noise: 0.22, boostRate: 0.18, lookahead: 0.36, brakeAt: 0.85 },
  medium: { speedScale: 0.94, steerSkill: 0.78, noise: 0.1, boostRate: 0.45, lookahead: 0.31, brakeAt: 0.7 },
  hard: { speedScale: 1.0, steerSkill: 0.94, noise: 0.035, boostRate: 0.85, lookahead: 0.27, brakeAt: 0.58 },
});

export class TopDownRacingGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.race = 1;
    this.cars = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 0;
    this._raceTimer = RACE_TIME;
    this._finishOrder = [];
    this._lastStandings = [];
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRace = null;
    this._pillStatus = null;
    this._framePending = false;
    this._lastTs = 0;
    this._reducedMotion = false;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game racing-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">NEON OVAL · THREE-LAP SPRINT</span>
            <p class="arcade-subtitle">Carry speed around the oval, ease off for the corners and hit BOOST on the straights. First across the line takes +3; runner-up +1.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="race">Race 1/${BASE_RACES}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="status">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Top-Down Racing oval circuit. Steer with your pad, ease off down to brake, and boost on the straights."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag pad left/right to steer, pull down to ease off, tap <b>BOOST</b>.
          <strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U · P4 numpad + 0.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRace = this.container.querySelector('[data-pill="race"]');
    this._pillStatus = this.container.querySelector('[data-pill="status"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0, latch: false, prevDown: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'BOOST',
      onVector: (playerId, x, y) => {
        const control = this._controls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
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
    this._beginRace(1);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.latch = false;
      control.prevDown = false;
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
    this.cars = [];
    this.particles = [];
    this._finishOrder = [];
    this._lastStandings = [];
    this._controls.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillRace = null;
    this._pillStatus = null;
  }

  // ── GEOMETRY HELPERS ──────────────────────────────────────────────────────

  _ellipsePoint(theta, rho = 1) {
    return {
      x: CX + Math.cos(theta) * RX * rho,
      y: CY + Math.sin(theta) * RY * rho,
    };
  }

  _tangentAngle(theta) {
    return Math.atan2(RY * Math.cos(theta), -RX * Math.sin(theta));
  }

  _rhoAt(x, y) {
    return Math.hypot((x - CX) / RX, (y - CY) / RY);
  }

  _thetaAt(x, y) {
    return Math.atan2((y - CY) / RY, (x - CX) / RX);
  }

  _wrapAngle(angle) {
    let value = angle;
    while (value > Math.PI) value -= TAU;
    while (value <= -Math.PI) value += TAU;
    return value;
  }

  // ── RACE SETUP ────────────────────────────────────────────────────────────

  _beginRace(raceNumber) {
    this.race = raceNumber;
    this._state = 'countdown';
    this._stateTimer = 1.7;
    this._raceTimer = RACE_TIME;
    this._finishOrder = [];
    this._lastStandings = [];
    this.particles = [];
    this._keys.clear();
    this._deck?.reset();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.latch = false;
      control.prevDown = false;
    }

    const count = this.players.length;
    this.cars = this.players.map((player, index) => {
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      const startTheta = -0.14 - index * (count > 3 ? 0.11 : 0.14);
      const lane = ((index % 2) - 0.5) * 0.2;
      const point = this._ellipsePoint(startTheta, 1 + lane);
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        x: point.x,
        y: point.y,
        angle: this._tangentAngle(startTheta),
        speed: 0,
        theta: startTheta,
        raceDist: startTheta,
        lap: 1,
        finished: false,
        finishPlace: 0,
        finishTime: 0,
        boostTimer: 0,
        boostCooldown: 0,
        braking: false,
        offTrack: false,
        wobble: rand(0, TAU),
        trailClock: 0,
      };
    });
    if (this._pillRace) this._pillRace.textContent = `Race ${raceNumber}/${MAX_RACES}`;
    if (this._pillStatus) this._pillStatus.textContent = 'Grid forming';
  }

  _triggerBoost(playerId) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'racing') return;
    const car = this.cars.find((c) => c.id === playerId);
    if (!car || car.isAI || car.finished) return;
    this._applyBoost(car);
  }

  _applyBoost(car) {
    if (car.boostCooldown > 0 || car.boostTimer > 0) return;
    car.boostTimer = BOOST_TIME;
    car.boostCooldown = BOOST_COOLDOWN;
    const backX = car.x - Math.cos(car.angle) * CAR_R;
    const backY = car.y - Math.sin(car.angle) * CAR_R;
    spawnBurst(this.particles, backX, backY, car.color, 10, {
      speed: 150,
      life: 0.35,
      size: 3.2,
      angle: car.angle + Math.PI,
      spread: 1.1,
    });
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
      if (this._stateTimer <= 0) {
        this._state = 'racing';
        if (this._pillStatus) this._pillStatus.textContent = 'Green flag!';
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
    const drag = Math.exp(-2.4 * dt);

    for (const car of this.cars) {
      const isAuto = car.finished;
      let steer = 0;
      let braking = false;
      let wantBoost = false;
      car.boostCooldown = Math.max(0, car.boostCooldown - dt);
      car.boostTimer = Math.max(0, car.boostTimer - dt);

      if (isAuto) {
        // Finished cars cool down along the centerline.
        const theta = this._thetaAt(car.x, car.y);
        const targetTheta = theta + 0.28;
        const target = this._ellipsePoint(clampNumber(targetTheta, -Math.PI, Math.PI), 1);
        const desired = Math.atan2(target.y - car.y, target.x - car.x);
        steer = clampNumber(this._wrapAngle(desired - car.angle) * 2.4, -1, 1);
        braking = true;
      } else if (car.isAI) {
        const s = car.strategy;
        const theta = this._thetaAt(car.x, car.y);
        const target = this._ellipsePoint(clampNumber(theta + s.lookahead, -Math.PI, Math.PI), 1);
        const desired = Math.atan2(target.y - car.y, target.x - car.x);
        const diff = this._wrapAngle(desired - car.angle);
        car.wobble += dt;
        steer = clampNumber(diff * 2.6 * s.steerSkill + Math.sin(car.wobble * 3.7 + car.wobble) * s.noise, -1, 1);
        braking = Math.abs(diff) > s.brakeAt;
        const straightish = Math.abs(Math.sin(theta)) < 0.62;
        if (straightish && car.boostCooldown <= 0 && Math.random() < s.boostRate * dt) wantBoost = true;
      } else {
        const control = this._controls.get(car.id);
        const seat = this.players.findIndex((p) => p.id === car.id);
        const layout = KEY_LAYOUTS[seat] || KEY_LAYOUTS[0];
        const keys = readKeyVector(this._keys, layout);
        const joyX = control ? control.x : 0;
        const joyY = control ? control.y : 0;
        steer = Math.abs(keys.x) > 0.08 ? keys.x : joyX;
        braking = joyY > 0.42 || keys.y > 0.42;
        const actionDown = layout.action.some((code) => this._keys.has(code));
        if (actionDown && control && !control.latch) {
          control.latch = true;
          this._applyBoost(car);
        } else if (!actionDown && control) {
          control.latch = false;
        }
      }
      if (wantBoost) this._applyBoost(car);

      const rho = this._rhoAt(car.x, car.y);
      car.offTrack = rho < INNER_RHO - 0.03 || rho > OUTER_RHO + 0.03;

      const speedScale = car.isAI ? car.strategy.speedScale : 1;
      let maxSpeed = BASE_MAX_SPEED * speedScale;
      if (car.boostTimer > 0) maxSpeed += BOOST_ADD * speedScale;
      if (car.offTrack) maxSpeed = Math.min(maxSpeed, 150);
      if (isAuto) maxSpeed = 130;
      let targetSpeed = maxSpeed;
      if (braking) targetSpeed = isAuto ? 110 : 135;

      car.braking = braking;
      if (car.speed < targetSpeed) {
        car.speed = Math.min(targetSpeed, car.speed + ACCEL * (car.boostTimer > 0 ? 1.7 : 1) * dt);
      } else {
        const decel = braking || car.offTrack ? BRAKE_DECEL : 220;
        car.speed = Math.max(targetSpeed, car.speed - decel * dt);
      }
      if (car.offTrack) car.speed *= drag;

      // Steering — responsive but speed-scaled
      const grip = clampNumber(car.speed / 170, 0.28, 1.25) * (car.offTrack ? 0.8 : 1);
      car.angle += steer * TURN_RATE * grip * dt;

      // Slight natural alignment for bots so they don't spin on the spot
      car.x += Math.cos(car.angle) * car.speed * dt;
      car.y += Math.sin(car.angle) * car.speed * dt;

      // Soft bounds inside canvas
      if (car.x < 26 || car.x > W - 26) {
        car.x = clampNumber(car.x, 26, W - 26);
        car.speed *= 0.86;
      }
      if (car.y < 88 || car.y > H - 20) {
        car.y = clampNumber(car.y, 88, H - 20);
        car.speed *= 0.86;
      }

      // Progress along the oval
      const thetaNow = this._thetaAt(car.x, car.y);
      const delta = this._wrapAngle(thetaNow - car.theta);
      car.theta = thetaNow;
      if (!car.finished) car.raceDist += delta;
      car.lap = clampNumber(Math.floor(Math.max(0, car.raceDist) / TAU) + 1, 1, LAPS);
      if (!car.finished && car.raceDist >= LAPS * TAU) {
        car.finished = true;
        car.finishPlace = this._finishOrder.length + 1;
        car.finishTime = this._raceTimer;
        this._finishOrder.push(car.id);
        spawnBurst(this.particles, car.x, car.y, car.color, 22, { speed: 230, life: 0.65, size: 4 });
        if (this._pillStatus) this._pillStatus.textContent = `${car.name} takes P${car.finishPlace}!`;
      }

      // Boost exhaust trail
      if (!this._reducedMotion && (car.boostTimer > 0 || car.speed > 260)) {
        car.trailClock += dt;
        if (car.trailClock > 0.045) {
          car.trailClock = 0;
          const back = CAR_R * 0.9;
          this.particles.push({
            x: car.x - Math.cos(car.angle) * back + rand(-2, 2),
            y: car.y - Math.sin(car.angle) * back + rand(-2, 2),
            vx: -Math.cos(car.angle) * rand(20, 60),
            vy: -Math.sin(car.angle) * rand(20, 60),
            life: 0.26,
            maxLife: 0.26,
            size: rand(2, 3.6),
            color: car.boostTimer > 0 ? '#ffd23f' : car.color,
            gravity: 0,
          });
        }
      }
    }

    this._resolveCarCollisions();

    if ((this._finishOrder.length >= this.cars.length || this._raceTimer <= 0) && this._state === 'racing') {
      this._endRace();
    }
  }

  _resolveCarCollisions() {
    for (let i = 0; i < this.cars.length; i += 1) {
      for (let j = i + 1; j < this.cars.length; j += 1) {
        const a = this.cars[i];
        const b = this.cars[j];
        const dist = distance(a.x, a.y, b.x, b.y);
        const minDist = CAR_R * 2;
        if (dist >= minDist || dist < 0.001) continue;
        const nx = (b.x - a.x) / dist;
        const ny = (b.y - a.y) / dist;
        const overlap = (minDist - dist) / 2;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        // A light nudge: the faster car transfers a little momentum.
        const avgSpeed = (a.speed + b.speed) / 2;
        a.speed = damp(a.speed, avgSpeed * 0.9, 6, 1 / 30);
        b.speed = damp(b.speed, avgSpeed * 0.9, 6, 1 / 30);
        if (!this._reducedMotion && dist < minDist - 2) {
          spawnBurst(this.particles, (a.x + b.x) / 2, (a.y + b.y) / 2, '#fff9ee', 3, { speed: 70, life: 0.22, size: 2.4 });
        }
      }
    }
  }

  _endRace() {
    if (this._state !== 'racing') return;
    this._state = 'raceOver';
    this._stateTimer = 2.3;

    const remaining = this.cars
      .filter((car) => !this._finishOrder.includes(car.id))
      .sort((a, b) => b.raceDist - a.raceDist);
    this._lastStandings = [...this._finishOrder, ...remaining.map((car) => car.id)];

    this._lastStandings.forEach((id, place) => {
      const award = AWARDS[place] || 0;
      if (award <= 0) return;
      const car = this.cars.find((c) => c.id === id);
      const next = (this.scores.get(id) || 0) + award;
      this.scores.set(id, next);
      this.emitScoreUpdate(id, next);
      if (car) spawnBurst(this.particles, car.x, car.y, car.color, 14 + place * 4, { speed: 200, life: 0.7, size: 4 });
    });
    if (this._pillStatus) this._pillStatus.textContent = 'Chequered flag';
  }

  _afterRace() {
    if (this._ended) return;
    const tied = this._isTied();
    const mustContinue = this.race < BASE_RACES || (tied && this.race < MAX_RACES);
    if (mustContinue) this._beginRace(this.race + 1);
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
      ? `${winners.map((w) => w.name).join(' & ')} cross the line level at ${top} pts!`
      : `${winners[0]?.name || 'Driver'} owns the oval with ${top} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.race,
      summary,
      meta: { races: this.race, scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const time = performance.now() / 1000;

    // Night turf
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a201b');
    bg.addColorStop(1, '#06130f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.lineWidth = 2;
    for (let x = 0; x < W; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 78);
      ctx.lineTo(x, H);
      ctx.stroke();
    }

    // Outer glow ring
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(CX, CY, RX * (OUTER_RHO + 0.07), RY * (OUTER_RHO + 0.07), 0, 0, TAU);
    ctx.fillStyle = 'rgba(53, 227, 195, 0.14)';
    ctx.fill();
    ctx.restore();

    // Asphalt band (outer fill then inner cutout)
    ctx.beginPath();
    ctx.ellipse(CX, CY, RX * OUTER_RHO, RY * OUTER_RHO, 0, 0, TAU);
    ctx.fillStyle = '#24213c';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#35e3c3';
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(CX, CY, RX * INNER_RHO, RY * INNER_RHO, 0, 0, TAU);
    ctx.fillStyle = '#0f2a23';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffd23f';
    ctx.stroke();

    // Infield emblem
    drawOutlinedText(ctx, 'MICRO CHAOS GP', CX, CY - 14, { size: 28, fill: 'rgba(255, 210, 63, 0.5)', stroke: 'rgba(9,7,19,0.4)', lineWidth: 4 });
    drawOutlinedText(ctx, `${LAPS} LAPS · OVAL SPRINT`, CX, CY + 22, { size: 15, fill: 'rgba(214, 205, 234, 0.55)', stroke: 'rgba(9,7,19,0.4)', lineWidth: 3 });

    // Racing line
    ctx.save();
    ctx.setLineDash([14, 16]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.beginPath();
    ctx.ellipse(CX, CY, RX, RY, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Start/finish checkers at theta = 0 (right side of the oval)
    const square = 9;
    for (let row = 0; row < 2; row += 1) {
      for (let col = 0; col < 10; col += 1) {
        const rho = INNER_RHO + ((OUTER_RHO - INNER_RHO) * (col + 0.5)) / 10;
        const x = CX + RX * rho;
        const y = CY - square + row * square;
        ctx.fillStyle = (row + col) % 2 === 0 ? '#fff9ee' : '#090713';
        ctx.fillRect(x - square / 2, y, square, square);
      }
    }
    drawOutlinedText(ctx, 'START', CX + RX * 1.34, CY - 30, { size: 14, fill: '#ffd23f' });

    // Boost chevrons on straights
    for (const theta of [0.28, Math.PI - 0.28, Math.PI + 0.28, TAU - 0.28]) {
      const p = this._ellipsePoint(theta, 1);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(this._tangentAngle(theta));
      ctx.strokeStyle = 'rgba(255, 210, 63, 0.5)';
      ctx.lineWidth = 3;
      for (let k = -1; k <= 1; k += 1) {
        ctx.beginPath();
        ctx.moveTo(k * 12 - 5, -9);
        ctx.lineTo(k * 12 + 4, 0);
        ctx.lineTo(k * 12 - 5, 9);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Cars
    for (const car of this.cars) {
      const color = car.color || '#ffd23f';
      ctx.save();
      ctx.translate(car.x, car.y);
      if (car.boostTimer > 0) {
        ctx.shadowColor = '#ffd23f';
        ctx.shadowBlur = 18;
      }
      // Motion shadow
      ctx.rotate(car.angle);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.beginPath();
      ctx.ellipse(0, 4, 20, 14, 0, 0, TAU);
      ctx.fill();
      // Wheels
      ctx.fillStyle = '#0a0816';
      ctx.fillRect(-11, -14, 8, 5);
      ctx.fillRect(7, -14, 8, 5);
      ctx.fillRect(-11, 9, 8, 5);
      ctx.fillRect(7, 9, 8, 5);
      // Body
      ctx.beginPath();
      ctx.moveTo(21, 0);
      ctx.quadraticCurveTo(13, -12, -10, -11);
      ctx.quadraticCurveTo(-19, -9, -19, 0);
      ctx.quadraticCurveTo(-19, 9, -10, 11);
      ctx.quadraticCurveTo(13, 12, 21, 0);
      ctx.closePath();
      ctx.fillStyle = car.finished ? '#6f6791' : color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Cockpit
      ctx.beginPath();
      ctx.ellipse(1, 0, 7, 5, 0, 0, TAU);
      ctx.fillStyle = '#0f2a3a';
      ctx.fill();
      // Racing stripe
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fillRect(-16, -2, 10, 4);
      ctx.restore();

      // Boost flame
      if (car.boostTimer > 0 && !this._reducedMotion) {
        const fx = car.x - Math.cos(car.angle) * (CAR_R + 4);
        const fy = car.y - Math.sin(car.angle) * (CAR_R + 4);
        ctx.beginPath();
        ctx.arc(fx, fy, 6 + Math.random() * 4, 0, TAU);
        ctx.fillStyle = 'rgba(255, 210, 63, 0.75)';
        ctx.fill();
      }

      drawOutlinedText(ctx, car.name.slice(0, 8), car.x, car.y - 26, {
        size: 11,
        fill: color,
        lineWidth: 3.5,
      });
    }

    drawParticles(ctx, this.particles);

    // Top HUD band
    ctx.fillStyle = 'rgba(7, 6, 22, 0.78)';
    ctx.fillRect(0, 0, W, 76);
    drawOutlinedText(ctx, `RACE ${Math.min(this.race, MAX_RACES)} / ${BASE_RACES}  ·  LAP ${LAPS}`, 18, 26, {
      size: 20,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `Clock ${Math.max(0, this._raceTimer).toFixed(1)}s`, W - 18, 26, {
      size: 18,
      fill: '#fff9ee',
      align: 'right',
    });
    const chipText = this.players
      .map((p) => {
        const car = this.cars.find((c) => c.id === p.id);
        const lap = car?.finished ? '🏁' : `L${car?.lap ?? 1}`;
        return `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0} ${lap}`;
      })
      .join('   ·   ');
    drawOutlinedText(ctx, chipText, W / 2, 56, { size: 16, fill: '#d6cdea', lineWidth: 4 });

    // Overlays
    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(7, 6, 22, 0.46)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `RACE ${this.race}`, W / 2, H / 2 - 34, { size: 44, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, H / 2 + 34, { size: 64, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Auto-throttle · steer the oval · BOOST the straights', W / 2, H / 2 + 100, { size: 19, fill: '#d6cdea' });
    } else if (this._state === 'raceOver') {
      ctx.fillStyle = 'rgba(7, 6, 22, 0.68)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'CHEQUERED FLAG', W / 2, 198, { size: 42, fill: '#ffd23f' });
      this._lastStandings.slice(0, 4).forEach((id, place) => {
        const car = this.cars.find((c) => c.id === id);
        if (!car) return;
        const award = AWARDS[place] || 0;
        drawOutlinedText(
          ctx,
          `P${place + 1}  ${car.name}${award > 0 ? `   +${award}` : ''}`,
          W / 2,
          264 + place * 44,
          { size: 24, fill: car.color || '#fff9ee' },
        );
      });
    } else if (this._state === 'over') {
      ctx.fillStyle = 'rgba(7, 6, 22, 0.68)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'SEASON COMPLETE', W / 2, H / 2 - 18, { size: 42, fill: '#ffd23f' });
      drawOutlinedText(ctx, 'Counting the podium…', W / 2, H / 2 + 34, { size: 20, fill: '#fff9ee' });
    }
  }
}
