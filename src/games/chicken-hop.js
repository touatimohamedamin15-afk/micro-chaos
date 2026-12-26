/**
 * Chicken Hop — frantic lane-hopper. Guide your chicken across five lanes of
 * traffic to the far roost. First over scores +3; with 3–4 players the second
 * finisher adds +1. Three runs; most points wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  randInt,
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
const ROAD = Object.freeze({ left: 120, top: 92, right: 840, bottom: 508 });
const LANES = 5;
const LANE_H = (ROAD.bottom - ROAD.top) / LANES;
const CHICKEN_R = 19;
const RUN_TIME = 22;
const NUM_RUNS = 3;
const CAR_COLORS = ['#ff6b6b', '#35e3c3', '#ffd23f', '#b388ff', '#ff9f43'];
const LANE_SPEEDS = [150, 195, 135, 215, 170];

// Each tier plans a route across the traffic; easy settles for any of the
// top three lanes and commits late, hard reads the full crossing window.
const AI_STRATEGY = Object.freeze({
  easy: { speed: 122, think: 0.42, look: 1.0, sample: 3, commit: 0.25 },
  medium: { speed: 150, think: 0.28, look: 1.6, sample: 2, commit: 0.45 },
  hard: { speed: 178, think: 0.16, look: 2.6, sample: 1, commit: 0.7 },
});

export class ChickenHopGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.run = 1;
    this.chickens = [];
    this.cars = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 1.2;
    this._runTimer = RUN_TIME;
    this._finishOrder = [];
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._placements = [];
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game chicken-hop-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">FROGGER-STYLE DASH - THREE RUNS</span>
            <p class="arcade-subtitle">Sprint across five lanes of traffic to the far roost. First over bags +3, second +1 (3-4 players).</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="run">Run 1/${NUM_RUNS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="status">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Chicken Hop. Steer your chicken across traffic to the roost."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your control pad to steer. <strong>Keyboard:</strong> P1 arrows, P2 WASD, P3 IJKL, P4 numpad.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRun = this.container.querySelector('[data-pill="run"]');
    this._pillStatus = this.container.querySelector('[data-pill="status"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0 }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'DASH',
      onVector: (playerId, x, y) => {
        const c = this._controls.get(playerId);
        if (c) {
          c.x = x;
          c.y = y;
        }
      },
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
    this._beginRun(1);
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
    this.chickens = [];
    this.cars = [];
    this.particles = [];
    this._controls.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
  }

  _beginRun(runNumber) {
    this.run = runNumber;
    this._state = 'countdown';
    this._stateTimer = 1.2;
    this._runTimer = RUN_TIME;
    this._finishOrder = [];
    this._placements = [];
    this.particles = [];
    this._keys.clear();
    this._deck?.reset();
    for (const c of this._controls.values()) {
      c.x = 0;
      c.y = 0;
    }

    const laneY = (i) => ROAD.top + LANE_H * (i + 0.5);
    this.chickens = this.players.map((player, index) => {
      const spread = (index - (this.players.length - 1) / 2) * 120;
      return {
        playerId: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        x: W / 2 + spread,
        y: ROAD.bottom + 22,
        vx: 0,
        vy: 0,
        stun: 0,
        finished: false,
        targetX: W / 2 + spread,
        aiClock: index * 0.07,
      };
    });

    this.cars = [];
    for (let lane = 0; lane < LANES; lane += 1) {
      const dir = lane % 2 === 0 ? 1 : -1;
      const count = 3;
      for (let k = 0; k < count; k += 1) {
        this.cars.push({
          lane,
          y: laneY(lane),
          x: ROAD.left + ((k * (ROAD.right - ROAD.left)) / count) + rand(0, 90),
          dir,
          speed: LANE_SPEEDS[lane] * rand(0.9, 1.15),
          w: 74,
          h: LANE_H * 0.52,
          color: CAR_COLORS[(lane + k) % CAR_COLORS.length],
        });
      }
    }
    if (this._pillRun) this._pillRun.textContent = `Run ${runNumber}/${NUM_RUNS}`;
    if (this._pillStatus) this._pillStatus.textContent = 'Ready...';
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

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'running';
        if (this._pillStatus) this._pillStatus.textContent = 'GO!';
      }
      this._stepParticles(dt);
      return;
    }

    if (this._state === 'runOver') {
      this._stateTimer -= dt;
      this._stepParticles(dt);
      if (this._stateTimer <= 0) {
        if (this.run >= NUM_RUNS) this._finishMatch();
        else this._beginRun(this.run + 1);
      }
      return;
    }

    // running
    this._runTimer -= dt;
    this._stepParticles(dt);

    // Move traffic
    const span = ROAD.right - ROAD.left + 160;
    for (const car of this.cars) {
      car.x += car.dir * car.speed * dt;
      if (car.dir > 0 && car.x > ROAD.right + 90) car.x -= span;
      if (car.dir < 0 && car.x < ROAD.left - 90) car.x += span;
    }

    // Players
    for (const chicken of this.chickens) {
      if (chicken.finished) continue;
      if (chicken.stun > 0) {
        chicken.stun = Math.max(0, chicken.stun - dt);
        chicken.vx *= Math.exp(-6 * dt);
        chicken.vy *= Math.exp(-6 * dt);
        chicken.x = clampNumber(chicken.x + chicken.vx * dt, ROAD.left - 30, ROAD.right + 30);
        continue;
      }

      let ix = 0;
      let iy = 0;
      if (chicken.isAI) {
        const strategy = AI_STRATEGY[chicken.difficulty] || AI_STRATEGY.easy;
        chicken.aiClock -= dt;
        if (chicken.aiClock <= 0) {
          chicken.aiClock = strategy.think;
          chicken.targetX = this._pickAiTarget(chicken, strategy);
        }
        const dx = chicken.targetX - chicken.x;
        if (chicken.y >= ROAD.bottom + 18) {
          // Line up on the verge first, then sprint straight up the gap.
          if (Math.abs(dx) > 8) ix = clampNumber(dx / 24, -1, 1);
          else iy = -1;
        } else {
          ix = clampNumber(dx / 24, -1, 1) * 0.35;
          iy = -1;
        }
        const len = Math.hypot(ix, iy);
        if (len > 1) {
          ix /= len;
          iy /= len;
        }
        const speed = strategy.speed;
        chicken.x += ix * speed * dt;
        chicken.y += iy * speed * dt;
      } else {
        const layout = KEY_LAYOUTS[this.players.findIndex((p) => p.id === chicken.playerId) % KEY_LAYOUTS.length];
        const keyVec = readKeyVector(this._keys, layout);
        const joy = this._controls.get(chicken.playerId) || { x: 0, y: 0 };
        ix = keyVec.x || joy.x || 0;
        iy = keyVec.y || joy.y || 0;
        const len = Math.hypot(ix, iy);
        if (len > 1) {
          ix /= len;
          iy /= len;
        }
        const speed = 268;
        chicken.x += ix * speed * dt;
        chicken.y += iy * speed * dt;
      }

      chicken.x = clampNumber(chicken.x, ROAD.left - 30, ROAD.right + 30);
      chicken.y = clampNumber(chicken.y, ROAD.top - 40, ROAD.bottom + 46);

      // Car collisions
      if (chicken.y > ROAD.top && chicken.y < ROAD.bottom) {
        for (const car of this.cars) {
          if (Math.abs(chicken.y - car.y) < car.h / 2 + CHICKEN_R * 0.7 &&
              Math.abs(chicken.x - car.x) < car.w / 2 + CHICKEN_R * 0.7) {
            chicken.stun = 0.85;
            chicken.y = ROAD.bottom + 24;
            chicken.x = clampNumber(chicken.x, ROAD.left + 40, ROAD.right - 40);
            chicken.vx = 0;
            chicken.vy = 0;
            spawnBurst(this.particles, chicken.x, chicken.y - 20, '#ff4d6d', 14, { speed: 170, life: 0.45, size: 3.5 });
            break;
          }
        }
      }

      if (chicken.y <= ROAD.top + 6) {
        chicken.finished = true;
        chicken.y = ROAD.top - 18;
        this._registerFinish(chicken);
      }
    }

    if (this._state === 'running' && (this._runTimer <= 0 || this.chickens.every((c) => c.finished))) {
      this._state = 'runOver';
      this._stateTimer = 1.5;
      this._applyRunScores();
      if (this._pillStatus) this._pillStatus.textContent = this.run >= NUM_RUNS ? 'Final run done!' : 'Run over';
    }
  }

  // How far up the road a straight dash from (cx, startY) gets before a car
  // would clip the chicken. Finishing returns a large time-weighted bonus.
  _aiProgressAt(cx, startY, maxT, speed) {
    const step = 1 / 60;
    const span = ROAD.right - ROAD.left + 160;
    const hitW = 37 + CHICKEN_R * 0.7 + 2;
    const hitH = 21.6 + CHICKEN_R * 0.7 + 2;
    let y = startY;
    for (let tt = 0; tt < maxT; tt += step) {
      y -= speed * step;
      if (y <= ROAD.top + 6) return 1000 + (10 - tt) * 10;
      if (y < ROAD.bottom) {
        for (const car of this.cars) {
          let x = car.x + car.dir * car.speed * tt;
          if (car.dir > 0 && x > ROAD.right + 90) x -= span;
          else if (car.dir < 0 && x < ROAD.left - 90) x += span;
          if (Math.abs(y - car.y) < hitH && Math.abs(x - cx) < hitW) {
            return (ROAD.bottom + 22) - y;
          }
        }
      }
    }
    return (ROAD.bottom + 22) - y;
  }

  _pickAiTarget(chicken, strategy) {
    const candidates = [];
    for (let x = ROAD.left + 26; x <= ROAD.right - 26; x += 26) {
      const progress = this._aiProgressAt(x, chicken.y, strategy.look, strategy.speed);
      candidates.push({ x, score: progress - Math.abs(x - chicken.x) * 0.02 });
    }
    candidates.sort((a, b) => b.score - a.score);
    const pool = candidates.slice(0, Math.max(1, strategy.sample));
    if (Math.random() < strategy.commit && pool.some((c) => Math.abs(c.x - chicken.targetX) < 1)) {
      return chicken.targetX;
    }
    return pool[Math.floor(Math.random() * pool.length)].x;
  }

  _stepParticles(dt) {
    stepParticles(this.particles, dt, 2.2);
  }

  _registerFinish(chicken) {
    if (this._finishOrder.includes(chicken.playerId)) return;
    this._finishOrder.push(chicken.playerId);
    spawnBurst(this.particles, chicken.x, chicken.y, '#ffd23f', 22, { speed: 210, life: 0.6, size: 4.5 });
  }

  _applyRunScores() {
    const bonuses = this.players.length >= 3 ? [3, 1] : [3, 0];
    this._finishOrder.forEach((playerId, index) => {
      const bonus = bonuses[index] || 0;
      if (bonus <= 0) return;
      const next = (this.scores.get(playerId) || 0) + bonus;
      this.scores.set(playerId, next);
      this.emitScoreUpdate(playerId, next);
    });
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
      ? 'Every chicken got flattened. Nobody makes it to the roost!'
      : `${winners.map((w) => w.name).join(' & ')} ruled the roost with ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: NUM_RUNS,
      summary,
    });
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Grass
    ctx.fillStyle = '#123326';
    ctx.fillRect(0, 0, W, H);
    // Roost strip at the top
    ctx.fillStyle = '#1f5a3c';
    ctx.fillRect(0, 0, W, ROAD.top);
    ctx.fillStyle = '#ffd23f';
    ctx.font = '700 16px "Arial Black", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★ ROOST ★', W / 2, ROAD.top / 2);

    // Road
    ctx.fillStyle = '#23203a';
    ctx.fillRect(ROAD.left, ROAD.top, ROAD.right - ROAD.left, ROAD.bottom - ROAD.top);
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 2;
    ctx.setLineDash([16, 14]);
    for (let i = 1; i < LANES; i += 1) {
      const y = ROAD.top + i * LANE_H;
      ctx.beginPath();
      ctx.moveTo(ROAD.left, y);
      ctx.lineTo(ROAD.right, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 4;
    ctx.strokeRect(ROAD.left, ROAD.top, ROAD.right - ROAD.left, ROAD.bottom - ROAD.top);

    // Cars
    for (const car of this.cars) {
      const x = car.x - car.w / 2;
      const y = car.y - car.h / 2;
      ctx.fillStyle = car.color;
      ctx.beginPath();
      ctx.roundRect(x, y, car.w, car.h, 9);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // windshield
      ctx.fillStyle = 'rgba(9,7,19,0.55)';
      ctx.beginPath();
      ctx.roundRect(x + (car.dir > 0 ? car.w * 0.55 : car.w * 0.14), y + car.h * 0.18, car.w * 0.3, car.h * 0.64, 5);
      ctx.fill();
      // headlight
      ctx.fillStyle = '#fff6c9';
      ctx.beginPath();
      ctx.arc(car.dir > 0 ? x + car.w - 6 : x + 6, car.y, 4, 0, TAU);
      ctx.fill();
    }

    // Start line
    ctx.fillStyle = 'rgba(255,210,63,0.7)';
    ctx.fillRect(ROAD.left, ROAD.bottom + 4, ROAD.right - ROAD.left, 5);

    // Chickens
    for (const c of this.chickens) {
      ctx.save();
      ctx.translate(c.x, c.y);
      if (c.stun > 0) ctx.globalAlpha = 0.55;
      // body
      ctx.fillStyle = c.color;
      ctx.beginPath();
      ctx.arc(0, 0, CHICKEN_R, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // comb
      ctx.fillStyle = '#ff4d6d';
      ctx.beginPath();
      ctx.arc(0, -CHICKEN_R - 3, 6, 0, TAU);
      ctx.fill();
      // beak
      ctx.fillStyle = '#ff9f43';
      ctx.beginPath();
      ctx.moveTo(0, -4);
      ctx.lineTo(9, -1);
      ctx.lineTo(0, 3);
      ctx.closePath();
      ctx.fill();
      // eyes
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(-6, -6, 2.4, 0, TAU);
      ctx.arc(6, -6, 2.4, 0, TAU);
      ctx.fill();
      ctx.restore();
      if (!c.finished && this._state !== 'runOver') {
        drawOutlinedText(ctx, c.name.split(' ')[0], c.x, c.y - CHICKEN_R - 18, { size: 13, fill: c.color, stroke: '#090713', lineWidth: 3 });
      }
      if (c.finished) {
        drawOutlinedText(ctx, '★', c.x, c.y + CHICKEN_R + 14, { size: 18, fill: '#ffd23f' });
      }
    }

    drawParticles(ctx, this.particles);

    // HUD
    drawOutlinedText(ctx, `Run ${this.run}/${NUM_RUNS}`, 20, 30, { size: 22, fill: '#ffd23f', align: 'left' });
    const timeText = this._state === 'running' ? `${Math.max(0, Math.ceil(this._runTimer))}s` : this._state === 'countdown' ? 'READY' : 'RUN OVER';
    drawOutlinedText(ctx, timeText, W - 20, 30, { size: 20, fill: '#35e3c3', align: 'right' });
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 22, { size: 19, fill: '#fff9ee' });
  }
}
