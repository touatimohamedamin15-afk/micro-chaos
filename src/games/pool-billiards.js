/**
 * Pool Billiards — top-down cue-and-pocket scoring for 2–4 players.
 * A ten-ball rack: aim with the pointer (or arrow keys), hold to charge and
 * release to strike. Every potted ball banks its face value and keeps the
 * table. A scratch costs 2 and hands +1 to every rival. Most points when
 * the rack is cleared wins.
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
const TLEFT = 92;
const TRIGHT = 868;
const TTOP = 86;
const TBOTTOM = 520;
const BALL_R = 14;
const POCKET_R = 25;
const FRICTION = 1.05;
const RESTITUTION = 0.9;
const WALL_BOUNCE = 0.86;
const CHARGE_TIME = 0.95;
const MIN_SPEED = 360;
const MAX_SPEED = 1080;
const STOP_SPEED = 7;
const AI_THINK = Object.freeze({ easy: 1.1, medium: 0.85, hard: 0.6 });

const POCKETS = Object.freeze([
  { x: TLEFT + 6, y: TTOP + 6 },
  { x: W / 2, y: TTOP + 2 },
  { x: TRIGHT - 6, y: TTOP + 6 },
  { x: TLEFT + 6, y: TBOTTOM - 6 },
  { x: W / 2, y: TBOTTOM - 2 },
  { x: TRIGHT - 6, y: TBOTTOM - 6 },
]);

const BALL_COLORS = Object.freeze({
  1: '#ffd23f',
  2: '#3f74ff',
  3: '#ff4d4d',
  4: '#9b59ff',
  5: '#ff9f43',
  6: '#2ecc71',
  7: '#c2417a',
  8: '#23233a',
  9: '#ffe97a',
  10: '#7aa2ff',
});

const AI_STRATEGY = Object.freeze({
  easy: { noise: 0.11, powerNoise: 0.26, blunder: 0.3 },
  medium: { noise: 0.045, powerNoise: 0.12, blunder: 0.1 },
  hard: { noise: 0.014, powerNoise: 0.04, blunder: 0.02 },
});

export class PoolBilliardsGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this._phase = 'idle';
    this._balls = [];
    this._aim = Math.PI / 2;
    this._charging = false;
    this._chargeT = 0;
    this._keyCharging = false;
    this._moving = false;
    this._shotPotted = [];
    this._shotScratch = false;
    this._shotPlayerId = null;
    this._particles = [];
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._preparing = false;
    this._aiPower = 0;
    this._ptrCharging = false;
    this._pointerId = null;
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._turnSerial = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game pool-billiards-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">CUE &amp; POCKET · TEN-BALL RACK</span>
            <p class="arcade-subtitle">Aim at the cue ball line, hold to charge power and release to shoot. Pot a ball to bank its number and shoot again — scratch costs 2 and pays every rival +1.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="rack">10 balls left</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Pool Billiards. Aim, charge and release to pot balls."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> point where to aim, hold to charge, release to shoot. <strong>Keyboard:</strong> Left / Right aims, hold Space to charge and release.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRack = this.container.querySelector('[data-pill="rack"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointermove', (event) => {
      if (this.lifecycle !== 'playing' || !this._canHumanAim()) return;
      if (this._ptrCharging) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._aimAtPoint(point.x, point.y, true);
    });
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || !this._canHumanAim()) return;
      event.preventDefault();
      const point = stagePoint(event, this._canvas, W, H);
      this._aimAtPoint(point.x, point.y, true);
      this._ptrCharging = true;
      this._pointerId = event.pointerId;
      this._charging = true;
      this._chargeT = 0;
      try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
    });
    const release = (event) => {
      if (!this._ptrCharging) return;
      if (event && this._pointerId !== null && event.pointerId !== undefined && event.pointerId !== this._pointerId) return;
      this._ptrCharging = false;
      this._pointerId = null;
      if (this._charging && this._canHumanAim()) {
        const power = this._currentPower();
        this._charging = false;
        this._fire(this.activePlayer, this._aim, power);
      }
    };
    this.listen(this._canvas, 'pointerup', release);
    this.listen(this._canvas, 'pointercancel', release);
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
    this._charging = false;
    this._ptrCharging = false;
    this._keyCharging = false;
    this._pointerId = null;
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
    this._balls = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._phase = 'playing';
    this._moving = false;
    this._charging = false;
    this._ptrCharging = false;
    this._keyCharging = false;
    this._chargeT = 0;
    this._shotPotted = [];
    this._shotScratch = false;
    this._flash = 0;
    this._keys.clear();
    this._turnSerial += 1;
    if (!this._balls.length) this._rackBalls();
    if (this._balls.some((b) => b.num === 0 && b.potted)) this._respotCue();
    this._armPlayer(player);
  }

  _rackBalls() {
    const balls = [];
    balls.push({
      num: 0,
      value: 0,
      color: '#fff9ee',
      x: W / 2,
      y: TBOTTOM - 126,
      vx: 0,
      vy: 0,
      potted: false,
    });
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    // Shuffle the middle of the rack, keep 1 at the apex and 10 in the middle-back.
    const middle = [2, 3, 4, 5, 6, 7, 8, 9];
    for (let i = middle.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [middle[i], middle[j]] = [middle[j], middle[i]];
    }
    numbers[0] = 1;
    numbers.splice(1, 8, ...middle);
    numbers[9] = 10;
    // Arrange triangle rows: 1, 2, 3, 4 balls with apex toward the cue ball side (downwards).
    const spacingX = BALL_R * 2 + 0.8;
    const spacingY = BALL_R * 1.76;
    const apexY = TTOP + 118;
    let index = 0;
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col <= row; col += 1) {
        const num = numbers[index];
        index += 1;
        const x = W / 2 - (row * spacingX) / 2 + col * spacingX;
        const y = apexY + row * spacingY;
        balls.push({
          num,
          value: num,
          color: BALL_COLORS[num] || '#ffd23f',
          x,
          y,
          vx: 0,
          vy: 0,
          potted: false,
        });
      }
    }
    this._balls = balls;
    this._moving = false;
  }

  _cueBall() {
    return this._balls.find((b) => b.num === 0);
  }

  _activeObjectBalls() {
    return this._balls.filter((b) => b.num !== 0 && !b.potted);
  }

  _armPlayer(player) {
    this._preparing = true;
    this._aim = -Math.PI / 2;
    const cue = this._cueBall();
    if (player.isAI) {
      if (cue) this._aim = Math.atan2(TTOP + 118 - cue.y, W / 2 - cue.x);
      const delay = AI_THINK[player.difficulty || this.difficulty] || AI_THINK.easy;
      const serial = this._turnSerial;
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._moving || this._turnSerial !== serial) return;
        if (this.activePlayer?.id !== player.id) return;
        const plan = this._planAiShot(player);
        if (!plan) return;
        this._aim = plan.angle;
        this._charging = true;
        this._chargeT = 0;
        this._aiPower = plan.power;
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing' || this._turnSerial !== serial) return;
          if (this._moving || this.activePlayer?.id !== player.id) return;
          this._charging = false;
          this._fire(player, plan.angle, plan.power);
        }, 320);
      }, delay * 1000);
    }
  }

  _canHumanAim() {
    const player = this.activePlayer;
    return Boolean(
      this._phase === 'playing'
      && !this._ended
      && !this._moving
      && this._preparing
      && player
      && !player.isAI,
    );
  }

  _aimAtPoint(x, y, allowClose = false) {
    const cue = this._cueBall();
    if (!cue || cue.potted) return;
    const dx = x - cue.x;
    const dy = y - cue.y;
    const len = Math.hypot(dx, dy);
    if (len < (allowClose ? 18 : 6)) return;
    this._aim = Math.atan2(dy, dx);
  }

  _currentPower() {
    const player = this.activePlayer;
    if (player?.isAI) return clampNumber(this._aiPower || 0.6, 0.2, 1);
    return clampNumber(0.18 + 0.82 * clampNumber(this._chargeT / CHARGE_TIME, 0, 1), 0.18, 1);
  }

  _fire(player, angle, power) {
    if (this._ended || this._phase !== 'playing' || this._moving) return;
    if (this.activePlayer?.id !== player?.id) return;
    const cue = this._cueBall();
    if (!cue || cue.potted) return;
    this._preparing = false;
    this._charging = false;
    this._keyCharging = false;
    this._ptrCharging = false;
    this._chargeT = 0;
    const speed = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * clampNumber(power, 0, 1);
    cue.vx = Math.cos(angle) * speed;
    cue.vy = Math.sin(angle) * speed;
    this._moving = true;
    this._shotPotted = [];
    this._shotScratch = false;
    this._shotPlayerId = player.id;
    this._flash = 0.2;
    this._flashText = player.isAI ? `${player.name} shoots` : 'SHOT!';
    this._flashColor = player.color || '#ffd23f';
    spawnBurst(this._particles, cue.x, cue.y, '#fff9ee', 5, { speed: 80, life: 0.25, size: 2.5 });
  }

  _planAiShot(player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    const cue = this._cueBall();
    if (!cue || cue.potted) return null;
    const objects = this._activeObjectBalls();
    if (!objects.length) return null;
    const candidates = [];
    for (const ball of objects) {
      for (const pocket of POCKETS) {
        const bx = pocket.x - ball.x;
        const by = pocket.y - ball.y;
        const dBP = Math.hypot(bx, by) || 1;
        const ux = bx / dBP;
        const uy = by / dBP;
        const ghostX = ball.x - ux * BALL_R * 2;
        const ghostY = ball.y - uy * BALL_R * 2;
        const cx = ghostX - cue.x;
        const cy = ghostY - cue.y;
        const dCG = Math.hypot(cx, cy) || 1;
        const vx = cx / dCG;
        const vy = cy / dCG;
        const cos = vx * ux + vy * uy;
        if (cos < 0.22) continue;
        // Check the ghost path is roughly inside the table.
        if (ghostX < TLEFT + BALL_R || ghostX > TRIGHT - BALL_R || ghostY < TTOP + BALL_R || ghostY > TBOTTOM - BALL_R) continue;
        const quality = cos * 2.2 - dBP / 520 - dCG / 700 + ball.value * 0.015 + rand(-strategy.noise, strategy.noise);
        candidates.push({
          angle: Math.atan2(cy, cx) + rand(-strategy.noise, strategy.noise),
          power: clampNumber(0.42 + dCG / 1300 + dBP / 1500 + rand(-strategy.powerNoise, strategy.powerNoise), 0.32, 0.96),
          quality,
        });
      }
    }
    if (!candidates.length || Math.random() < strategy.blunder) {
      const ball = objects[Math.floor(Math.random() * objects.length)];
      return {
        angle: Math.atan2(ball.y - cue.y, ball.x - cue.x) + rand(-strategy.noise * 2, strategy.noise * 2),
        power: rand(0.45, 0.8),
      };
    }
    candidates.sort((a, b) => b.quality - a.quality);
    const pickPool = Math.min(candidates.length, player.difficulty === 'easy' ? 4 : 1);
    return candidates[Math.floor(Math.random() * pickPool)];
  }

  _stepPhysics(dt) {
    const substeps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / substeps;
    let anyMoved = false;
    for (let s = 0; s < substeps; s += 1) {
      for (const ball of this._balls) {
        if (ball.potted) continue;
        // Friction
        const factor = Math.exp(-FRICTION * h);
        ball.vx *= factor;
        ball.vy *= factor;
        if (Math.hypot(ball.vx, ball.vy) < STOP_SPEED) {
          ball.vx = 0;
          ball.vy = 0;
          continue;
        }
        anyMoved = true;
        ball.x += ball.vx * h;
        ball.y += ball.vy * h;

        // Pockets
        let potted = false;
        for (const pocket of POCKETS) {
          if (Math.hypot(ball.x - pocket.x, ball.y - pocket.y) < POCKET_R * 0.82) {
            ball.potted = true;
            ball.vx = 0;
            ball.vy = 0;
            if (ball.num === 0) this._shotScratch = true;
            else this._shotPotted.push(ball.num);
            spawnBurst(this._particles, pocket.x, pocket.y, ball.color, 12, { speed: 170, life: 0.45, size: 3.5 });
            potted = true;
            break;
          }
        }
        if (potted) continue;

        // Cushions
        if (ball.x < TLEFT + BALL_R) {
          ball.x = TLEFT + BALL_R;
          ball.vx = Math.abs(ball.vx) * WALL_BOUNCE;
        } else if (ball.x > TRIGHT - BALL_R) {
          ball.x = TRIGHT - BALL_R;
          ball.vx = -Math.abs(ball.vx) * WALL_BOUNCE;
        }
        if (ball.y < TTOP + BALL_R) {
          ball.y = TTOP + BALL_R;
          ball.vy = Math.abs(ball.vy) * WALL_BOUNCE;
        } else if (ball.y > TBOTTOM - BALL_R) {
          ball.y = TBOTTOM - BALL_R;
          ball.vy = -Math.abs(ball.vy) * WALL_BOUNCE;
        }
      }

      // Ball-ball collisions
      for (let i = 0; i < this._balls.length; i += 1) {
        const a = this._balls[i];
        if (a.potted) continue;
        for (let j = i + 1; j < this._balls.length; j += 1) {
          const b = this._balls[j];
          if (b.potted) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.hypot(dx, dy);
          const minDist = BALL_R * 2;
          if (dist >= minDist || dist < 0.0001) continue;
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = (minDist - dist) / 2;
          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const rel = rvx * nx + rvy * ny;
          if (rel < 0) {
            const impulse = (-(1 + RESTITUTION) * rel) / 2;
            a.vx -= impulse * nx;
            a.vy -= impulse * ny;
            b.vx += impulse * nx;
            b.vy += impulse * ny;
            if (Math.abs(rel) > 40) {
              spawnBurst(this._particles, (a.x + b.x) / 2, (a.y + b.y) / 2, '#fff9ee', 3, { speed: 70, life: 0.2, size: 2 });
            }
          }
          void dx; void dy;
        }
      }
    }
    if (anyMoved) {
      const stillMoving = this._balls.some((ball) => !ball.potted && Math.hypot(ball.vx, ball.vy) >= STOP_SPEED);
      if (!stillMoving) {
        for (const ball of this._balls) {
          ball.vx = 0;
          ball.vy = 0;
        }
        this._moving = false;
        this._resolveShot();
      }
    } else {
      this._moving = false;
      this._resolveShot();
    }
  }

  _respotCue() {
    const cue = this._cueBall();
    if (!cue) return;
    cue.potted = false;
    cue.vx = 0;
    cue.vy = 0;
    const spots = [
      { x: W / 2, y: TBOTTOM - 126 },
      { x: W / 2 - 70, y: TBOTTOM - 100 },
      { x: W / 2 + 70, y: TBOTTOM - 100 },
      { x: W / 2, y: H / 2 + 40 },
    ];
    for (const spot of spots) {
      const blocked = this._balls.some((b) => b !== cue && !b.potted && Math.hypot(b.x - spot.x, b.y - spot.y) < BALL_R * 2.3);
      if (!blocked) {
        cue.x = spot.x;
        cue.y = spot.y;
        return;
      }
    }
    cue.x = W / 2;
    cue.y = TBOTTOM - 70;
  }

  _resolveShot() {
    if (this._ended || this._phase !== 'playing') return;
    const player = this.players.find((p) => p.id === this._shotPlayerId) || this.activePlayer;
    if (!player) return;
    const potted = this._shotPotted.slice();
    const scratch = this._shotScratch;
    this._shotPotted = [];
    this._shotScratch = false;

    if (scratch) {
      const cur = this.scores.get(player.id) || 0;
      const next = Math.max(0, cur - 2);
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      for (const rival of this.players) {
        if (rival.id === player.id) continue;
        const rNext = (this.scores.get(rival.id) || 0) + 1;
        this.scores.set(rival.id, rNext);
        this.emitScoreUpdate(rival.id, rNext);
      }
      this._flash = 0.8;
      this._flashText = 'SCRATCH! -2 · RIVALS +1';
      this._flashColor = '#ff4d6d';
      this._respotCue();
      spawnBurst(this._particles, W / 2, TBOTTOM - 126, '#ff4d6d', 16, { speed: 180, life: 0.5, size: 4 });
    } else if (potted.length) {
      const total = potted.reduce((sum, num) => sum + num, 0);
      const next = (this.scores.get(player.id) || 0) + total;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._flash = 0.75;
      this._flashText = `POTTED ${potted.join(' + ')} = +${total}`;
      this._flashColor = player.color || '#ffd23f';
    } else {
      this._flash = 0.5;
      this._flashText = 'NO POT';
      this._flashColor = '#b8afd4';
    }

    // Rack cleared?
    if (this._activeObjectBalls().length === 0) {
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing') return;
        this._finishMatch();
      }, 700);
      return;
    }

    const keepTurn = !scratch && potted.length > 0;
    if (keepTurn) {
      this._armPlayer(player);
      return;
    }
    const index = this.players.findIndex((p) => p.id === player.id);
    const next = this.players[(index + 1) % this.players.length];
    this._preparing = false;
    if (next) this.emitTurnEnd(next);
  }

  _handleKeys(dt, player) {
    if (player.isAI) return;
    const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
    const has = (codes) => codes.some((code) => this._keys.has(code));
    if (has(layout.left)) this._aim -= 1.7 * dt;
    if (has(layout.right)) this._aim += 1.7 * dt;
    const actionDown = has(layout.action);
    if (actionDown && !this._ptrCharging) {
      if (!this._keyCharging) {
        this._keyCharging = true;
        this._charging = true;
        this._chargeT = 0;
      }
    } else if (!actionDown && this._keyCharging) {
      this._keyCharging = false;
      if (this._charging) {
        const power = this._currentPower();
        this._charging = false;
        this._fire(player, this._aim, power);
      }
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
    if (this._phase !== 'playing' || this.lifecycle !== 'playing') return;

    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);
    stepParticles(this._particles, dt, 2.2);

    const player = this.activePlayer;
    if (this._charging && this._preparing) {
      if (player?.isAI) this._chargeT = clampNumber(this._aiPower / 0.82, 0, 1);
      else this._chargeT += dt;
    }

    if (this._moving) {
      this._stepPhysics(dt);
    } else if (this._preparing && player && !player.isAI) {
      this._handleKeys(dt, player);
    }

    const spread = this.players.map((p) => (p.color ? 1 : 0));
    void spread;
    this._renderHudOnly();
  }

  _updatePills() {
    const left = this._activeObjectBalls().length;
    if (this._pillRack) this._pillRack.textContent = `${left} ball${left === 1 ? '' : 's'} left`;
    const player = this.activePlayer;
    if (this._pillTurn) {
      this._pillTurn.textContent = player
        ? `${player.name} · ${this.scores.get(player.id) || 0} pts`
        : 'Turn';
    }
  }

  _renderHudOnly() {
    this._updatePills();
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} cleared the rack with ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: 1,
      summary,
    });
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Room backdrop
    ctx.fillStyle = '#140f2a';
    ctx.fillRect(0, 0, W, H);

    // Wooden rail
    const railPad = 22;
    ctx.fillStyle = '#5b3a23';
    ctx.beginPath();
    ctx.roundRect(TLEFT - railPad, TTOP - railPad, TRIGHT - TLEFT + railPad * 2, TBOTTOM - TTOP + railPad * 2, 30);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#2a180d';
    ctx.stroke();

    // Rail diamonds
    ctx.fillStyle = '#fff0bd';
    for (let i = 1; i <= 5; i += 1) {
      const x = TLEFT + ((TRIGHT - TLEFT) / 6) * i;
      if (Math.abs(x - W / 2) < 20) continue;
      for (const y of [TTOP - railPad / 2, TBOTTOM + railPad / 2]) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-4, -4, 8, 8);
        ctx.restore();
      }
    }
    for (let i = 1; i <= 3; i += 1) {
      const y = TTOP + ((TBOTTOM - TTOP) / 4) * i;
      for (const x of [TLEFT - railPad / 2, TRIGHT + railPad / 2]) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-4, -4, 8, 8);
        ctx.restore();
      }
    }

    // Felt
    const felt = ctx.createLinearGradient(0, TTOP, 0, TBOTTOM);
    felt.addColorStop(0, '#0f6b4a');
    felt.addColorStop(1, '#0a4935');
    ctx.fillStyle = felt;
    ctx.fillRect(TLEFT, TTOP, TRIGHT - TLEFT, TBOTTOM - TTOP);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 6;
    ctx.strokeRect(TLEFT, TTOP, TRIGHT - TLEFT, TBOTTOM - TTOP);

    // Felt decoration
    drawOutlinedText(ctx, 'MICRO CHAOS POOL', W / 2, (TTOP + TBOTTOM) / 2 + 60, {
      size: 26,
      fill: 'rgba(255,249,238,0.08)',
      stroke: 'rgba(0,0,0,0)',
      lineWidth: 0,
    });

    // Pockets
    for (const pocket of POCKETS) {
      ctx.fillStyle = '#06040d';
      ctx.beginPath();
      ctx.arc(pocket.x, pocket.y, POCKET_R, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#c9a25b';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Aim guide
    const player = this.activePlayer;
    const cue = this._cueBall();
    if (cue && !cue.potted && this._preparing && !this._moving && player) {
      const dirX = Math.cos(this._aim);
      const dirY = Math.sin(this._aim);
      let rayLen = 360;
      // Trim the guide at the first object ball hit.
      for (const ball of this._balls) {
        if (ball === cue || ball.potted) continue;
        const ox = ball.x - cue.x;
        const oy = ball.y - cue.y;
        const proj = ox * dirX + oy * dirY;
        if (proj <= 0) continue;
        const perp = Math.abs(ox * dirY - oy * dirX);
        if (perp < BALL_R * 2) {
          const hitDist = proj - Math.sqrt(Math.max(0, (BALL_R * 2) ** 2 - perp * perp));
          if (hitDist > 0 && hitDist < rayLen) rayLen = hitDist;
        }
      }
      // Trim against cushions roughly.
      if (dirX > 0.0001) rayLen = Math.min(rayLen, (TRIGHT - BALL_R - cue.x) / dirX);
      if (dirX < -0.0001) rayLen = Math.min(rayLen, (TLEFT + BALL_R - cue.x) / dirX);
      if (dirY > 0.0001) rayLen = Math.min(rayLen, (TBOTTOM - BALL_R - cue.y) / dirY);
      if (dirY < -0.0001) rayLen = Math.min(rayLen, (TTOP + BALL_R - cue.y) / dirY);
      rayLen = Math.max(30, rayLen);
      ctx.strokeStyle = player.color || '#ffd23f';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 9]);
      ctx.beginPath();
      ctx.moveTo(cue.x + dirX * (BALL_R + 4), cue.y + dirY * (BALL_R + 4));
      ctx.lineTo(cue.x + dirX * rayLen, cue.y + dirY * rayLen);
      ctx.stroke();
      ctx.setLineDash([]);
      // Ghost landing circle
      ctx.strokeStyle = 'rgba(255,249,238,0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cue.x + dirX * rayLen, cue.y + dirY * rayLen, BALL_R, 0, TAU);
      ctx.stroke();
    }

    // Balls (draw shadows then balls)
    for (const ball of this._balls) {
      if (ball.potted) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(ball.x + 3, ball.y + 5, BALL_R, BALL_R * 0.85, 0, 0, TAU);
      ctx.fill();
    }
    for (const ball of this._balls) {
      if (ball.potted) continue;
      const grad = ctx.createRadialGradient(
        ball.x - BALL_R * 0.35,
        ball.y - BALL_R * 0.4,
        BALL_R * 0.15,
        ball.x,
        ball.y,
        BALL_R,
      );
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.28, ball.color);
      grad.addColorStop(1, ball.num === 0 ? '#b9b2d6' : '#101020');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, BALL_R, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      if (ball.num !== 0) {
        ctx.fillStyle = '#fff9ee';
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, BALL_R * 0.56, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#090713';
        ctx.font = '900 13px "Arial Black", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(ball.num), ball.x, ball.y + 1);
      }
    }

    drawParticles(ctx, this._particles);

    // Flash text
    if (this._flash > 0 && this._flashText) {
      drawOutlinedText(ctx, this._flashText, W / 2, 46, {
        size: 30,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    // HUD row (top)
    ctx.fillStyle = 'rgba(9,7,19,0.78)';
    ctx.beginPath();
    ctx.roundRect(18, 8, W - 36, 36, 12);
    ctx.fill();
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreLine, W / 2, 27, { size: 18, fill: '#ffd23f' });
    if (player) {
      drawOutlinedText(ctx, player.isAI ? `${player.name} lining up…` : `${player.name}`, 24, H - 44, {
        size: 20,
        fill: player.color || '#fff9ee',
        align: 'left',
      });
    }

    // Power meter
    const meterX = W - 232;
    const meterY = H - 58;
    const charging = this._charging;
    const power = charging ? this._currentPower() : 0;
    ctx.fillStyle = 'rgba(9,7,19,0.8)';
    ctx.beginPath();
    ctx.roundRect(meterX - 10, meterY - 12, 222, 36, 12);
    ctx.fill();
    drawOutlinedText(ctx, 'POWER', meterX, meterY + 6, { size: 13, fill: '#b8afd4', align: 'left', lineWidth: 3 });
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(meterX + 58, meterY, 144, 12);
    if (power > 0) {
      ctx.fillStyle = power > 0.8 ? '#ff4d6d' : power > 0.5 ? '#ffd23f' : '#35e3c3';
      ctx.fillRect(meterX + 58, meterY, 144 * clampNumber(power, 0, 1), 12);
    }
  }
}
