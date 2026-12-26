/**
 * Air Hockey — neon 1v1 table duel for two players.
 *
 * Drag on your half of the table (or use your pad / keyboard) to swing your
 * mallet. Flick through the puck to fire it at the rival goal; walls and posts
 * keep rallies alive. First player to seven goals takes the table.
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
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const TABLE = Object.freeze({ left: 54, top: 86, right: W - 54, bottom: H - 30 });
const CY = (TABLE.top + TABLE.bottom) / 2;
const MALLET_R = 40;
const PUCK_R = 18;
const GOAL_H = 190;
const TARGET_SCORE = 7;
const MAX_PUCK_SPEED = 1320;
const PUCK_DRAG = 0.16;
const WALL_BOUNCE = 0.88;
const COUNTDOWN = 1.7;
const GOAL_PAUSE = 1.05;

const AI_STRATEGY = Object.freeze({
  easy: { speed: 470, reaction: 0.34, error: 74, attack: 0.5, kick: 0.78 },
  medium: { speed: 590, reaction: 0.17, error: 32, attack: 0.76, kick: 0.9 },
  hard: { speed: 700, reaction: 0.06, error: 10, attack: 0.94, kick: 1 },
});

export class AirHockeyGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.mallets = [];
    this.puck = { x: W / 2, y: CY, vx: 0, vy: 0 };
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = COUNTDOWN;
    this._lastScorer = null;
    this._message = '';
    this._ended = false;
    this._keys = new Set();
    this._drags = new Map();
    this._controls = new Map();
    this._aiClock = new Map();
    this._aiEdgeLatch = new Map();
    this._aiTarget = null;
    this._canvas = null;
    this._ctx = null;
    this._pillScore = null;
    this._pillState = null;
    this._framePending = false;
    this._lastTs = 0;
    this._reducedMotion = false;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game air-hockey-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">NEON TABLE DUEL · FIRST TO 7</span>
            <p class="arcade-subtitle">Swing your mallet, flick through the puck and fire it past your rival. Walls and posts keep the rally alive.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill arcade-pill--live"><b data-pill="score">0 — 0</b></span>
            <span class="arcade-pill"><b data-pill="state">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Air Hockey table. Drag on your half to move your mallet and strike the puck."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag anywhere on <b>your half</b> of the table to glide your mallet (slide through the puck to shoot).
          <strong>Keyboard:</strong> P1 arrows · P2 WASD. Slide through the puck to strike it (no button needed).
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillScore = this.container.querySelector('[data-pill="score"]');
    this._pillState = this.container.querySelector('[data-pill="state"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { tx: 0, ty: 0, active: false }]));

    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._clearHeldInput());

    const sideForPoint = (x) => (x < W / 2 ? 'left' : 'right');
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || this._phase !== 'playing' || this._state !== 'playing') return;
      const point = stagePoint(event, this._canvas, W, H);
      const side = sideForPoint(point.x);
      const mallet = this.mallets.find((m) => m.side === side && !m.isAI);
      if (!mallet) return;
      event.preventDefault();
      try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
      this._drags.set(event.pointerId, {
        playerId: mallet.id,
        x: clampNumber(point.x, TABLE.left + MALLET_R, TABLE.right - MALLET_R),
        y: clampNumber(point.y, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R),
      });
    });
    this.listen(this._canvas, 'pointermove', (event) => {
      const drag = this._drags.get(event.pointerId);
      if (!drag) return;
      const point = stagePoint(event, this._canvas, W, H);
      drag.x = clampNumber(point.x, TABLE.left + MALLET_R, TABLE.right - MALLET_R);
      drag.y = clampNumber(point.y, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
    });
    const endDrag = (event) => this._drags.delete(event.pointerId);
    this.listen(this._canvas, 'pointerup', endDrag);
    this.listen(this._canvas, 'pointercancel', endDrag);
    this.listen(this._canvas, 'lostpointercapture', endDrag);
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());
  }

  onStart() {
    this._phase = 'playing';
    this._buildMallets();
    this._resetPuck();
    this._state = 'countdown';
    this._stateTimer = COUNTDOWN;
    this._message = 'Get ready…';
    this._framePending = true;
    this._lastTs = 0;
    this._pumpFrame();
  }

  onPause() {
    this._framePending = false;
    this._clearHeldInput();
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
    this.mallets = [];
    this.particles = [];
    this._keys.clear();
    this._drags.clear();
    this._controls.clear();
    this._aiClock.clear();
    this._aiEdgeLatch.clear();
    this._canvas = null;
    this._ctx = null;
    this._pillScore = null;
    this._pillState = null;
  }

  _clearHeldInput() {
    this._keys.clear();
    this._drags.clear();
    for (const control of this._controls.values()) {
      control.tx = 0;
      control.ty = 0;
      control.active = false;
    }
  }

  // ── SETUP ────────────────────────────────────────────────────────────────

  _buildMallets() {
    this.mallets = this.players.slice(0, 2).map((player, index) => {
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      return {
        id: player.id,
        name: player.name,
        color: player.color || (index === 0 ? '#ff6b6b' : '#35e3c3'),
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        side: index === 0 ? 'left' : 'right',
        seatIndex: index,
        x: index === 0 ? TABLE.left + 150 : TABLE.right - 150,
        y: CY,
        vx: 0,
        vy: 0,
        px: 0,
        py: 0,
      };
    });
    this._aiClock = new Map();
    this._aiEdgeLatch = new Map();
    this._aiTarget = null;
    for (const mallet of this.mallets) {
      if (mallet.isAI) {
        this._aiClock.set(mallet.id, 0);
        this._aiEdgeLatch.set(mallet.id, false);
      }
    }
    for (const mallet of this.mallets) {
      mallet.px = mallet.x;
      mallet.py = mallet.y;
      const control = this._controls.get(mallet.id);
      if (control) {
        control.tx = mallet.x;
        control.ty = mallet.y;
        control.active = false;
      }
    }
  }

  _resetPuck() {
    this.puck = { x: W / 2, y: CY, vx: 0, vy: 0 };
    this.mallets.forEach((mallet) => {
      mallet.x = mallet.side === 'left' ? TABLE.left + 150 : TABLE.right - 150;
      mallet.y = CY;
      mallet.vx = 0;
      mallet.vy = 0;
      mallet.px = mallet.x;
      mallet.py = mallet.y;
      const control = this._controls.get(mallet.id);
      if (control) {
        control.tx = mallet.x;
        control.ty = mallet.y;
      }
    });
    this._drags.clear();
    this._aiTarget = null;
    for (const mallet of this.mallets) {
      if (mallet.isAI) this._aiClock.set(mallet.id, 0);
    }
  }

  _sideBounds(side) {
    return side === 'left'
      ? { minX: TABLE.left + MALLET_R, maxX: W / 2 - MALLET_R - 4 }
      : { minX: W / 2 + MALLET_R + 4, maxX: TABLE.right - MALLET_R };
  }

  // ── FRAME LOOP ───────────────────────────────────────────────────────────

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
    stepParticles(this.particles, dt, 2.4);

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'playing';
        this._message = 'GO!';
        if (this._pillState) this._pillState.textContent = 'GO!';
      }
      return;
    }

    if (this._state === 'goal') {
      this._stateTimer -= dt;
      // Mallets still glide a little while celebrating.
      for (const mallet of this.mallets) {
        mallet.x = clampNumber(mallet.x + mallet.vx * dt, this._sideBounds(mallet.side).minX, this._sideBounds(mallet.side).maxX);
        mallet.y = clampNumber(mallet.y + mallet.vy * dt, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
        mallet.vx = damp(mallet.vx, 0, 8, dt);
        mallet.vy = damp(mallet.vy, 0, 8, dt);
      }
      if (this._stateTimer <= 0) {
        this._resetPuck();
        this._state = 'playing';
        this._stateTimer = 0;
        this._message = 'Face-off!';
        if (this._pillState) this._pillState.textContent = 'Live';
        for (const control of this._controls.values()) {
          const mallet = this.mallets.find((m) => m.id === control.playerId);
          if (mallet) {
            control.tx = mallet.x;
            control.ty = mallet.y;
          }
        }
      }
      return;
    }

    if (this._state !== 'playing') return;

    // Mallets
    for (const mallet of this.mallets) {
      mallet.px = mallet.x;
      mallet.py = mallet.y;
      if (mallet.isAI) {
        this._moveAi(mallet, dt);
      } else {
        this._moveHuman(mallet, dt);
      }
      const bounds = this._sideBounds(mallet.side);
      mallet.x = clampNumber(mallet.x, bounds.minX, bounds.maxX);
      mallet.y = clampNumber(mallet.y, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
    }

    // Puck
    const puck = this.puck;
    const dragFactor = Math.exp(-PUCK_DRAG * dt);
    puck.vx *= dragFactor;
    puck.vy *= dragFactor;
    puck.x += puck.vx * dt;
    puck.y += puck.vy * dt;

    // Top / bottom cushions
    if (puck.y < TABLE.top + PUCK_R) {
      puck.y = TABLE.top + PUCK_R;
      if (puck.vy < 0) puck.vy = -puck.vy * WALL_BOUNCE;
    } else if (puck.y > TABLE.bottom - PUCK_R) {
      puck.y = TABLE.bottom - PUCK_R;
      if (puck.vy > 0) puck.vy = -puck.vy * WALL_BOUNCE;
    }

    // Left / right end boards + goals
    if (puck.x < TABLE.left + PUCK_R) {
      if (Math.abs(puck.y - CY) < GOAL_H / 2 - PUCK_R * 0.2) {
        this._scoreGoal('right');
        return;
      }
      puck.x = TABLE.left + PUCK_R;
      if (puck.vx < 0) puck.vx = -puck.vx * WALL_BOUNCE;
      puck.vy *= 0.97;
    } else if (puck.x > TABLE.right - PUCK_R) {
      if (Math.abs(puck.y - CY) < GOAL_H / 2 - PUCK_R * 0.2) {
        this._scoreGoal('left');
        return;
      }
      puck.x = TABLE.right - PUCK_R;
      if (puck.vx > 0) puck.vx = -puck.vx * WALL_BOUNCE;
      puck.vy *= 0.97;
    }

    // Mallet collisions
    for (const mallet of this.mallets) {
      const mSpeed = Math.hypot(mallet.vx, mallet.vy);
      const deltaX = puck.x - mallet.x;
      const deltaY = puck.y - mallet.y;
      const dist = Math.hypot(deltaX, deltaY);
      const minDist = MALLET_R + PUCK_R;
      if (dist >= minDist || dist < 0.0001) continue;
      const normal = normalize(deltaX, deltaY);
      if (normal.length === 0) continue;
      puck.x = mallet.x + normal.x * (minDist + 1);
      puck.y = mallet.y + normal.y * (minDist + 1);
      const along = Math.max(0, mallet.vx * normal.x + mallet.vy * normal.y);
      const incoming = Math.max(0, -(puck.vx * normal.x + puck.vy * normal.y));
      const power = Math.min(MAX_PUCK_SPEED, 430 + along * 1.45 + incoming * 0.35 + mSpeed * 0.15);
      puck.vx = normal.x * power;
      puck.vy = normal.y * power;
      spawnBurst(this.particles, puck.x - normal.x * PUCK_R, puck.y - normal.y * PUCK_R, mallet.color, 6, {
        speed: 130,
        life: 0.3,
        size: 3,
        angle: Math.atan2(-normal.y, -normal.x),
        spread: 1.8,
      });
    }

    // Death-spiral guard so the puck can never stall on a wall forever
    if (Math.hypot(puck.vx, puck.vy) < 6 && Math.abs(puck.x - W / 2) > 20) {
      puck.vx += (W / 2 - puck.x) * 0.25 * dt;
    }
  }

  _moveHuman(mallet, dt) {
    const control = this._controls.get(mallet.id);
    if (!control) return;
    const bounds = this._sideBounds(mallet.side);
    let drag = null;
    for (const entry of this._drags.values()) {
      if (entry.playerId === mallet.id) drag = entry;
    }

    if (drag) {
      control.active = true;
      control.tx = drag.x;
      control.ty = drag.y;
      const desiredVx = clampNumber((control.tx - mallet.x) * 19, -860, 860);
      const desiredVy = clampNumber((control.ty - mallet.y) * 19, -860, 860);
      mallet.vx = damp(mallet.vx, desiredVx, 30, dt);
      mallet.vy = damp(mallet.vy, desiredVy, 30, dt);
    } else {
      const layout = KEY_LAYOUTS[mallet.seatIndex % KEY_LAYOUTS.length] || KEY_LAYOUTS[0];
      const keys = readKeyVector(this._keys, layout);
      if (Math.abs(keys.x) > 0.01 || Math.abs(keys.y) > 0.01) {
        control.active = true;
        const speed = 560;
        mallet.vx = damp(mallet.vx, keys.x * speed, 22, dt);
        mallet.vy = damp(mallet.vy, keys.y * speed, 22, dt);
        control.tx = clampNumber(mallet.x + mallet.vx * 0.12, bounds.minX, bounds.maxX);
        control.ty = clampNumber(mallet.y + mallet.vy * 0.12, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
      } else {
        control.active = false;
        mallet.vx = damp(mallet.vx, 0, 14, dt);
        mallet.vy = damp(mallet.vy, 0, 14, dt);
      }
    }

    mallet.x += mallet.vx * dt;
    mallet.y += mallet.vy * dt;
    if (mallet.x < bounds.minX || mallet.x > bounds.maxX) mallet.vx *= -0.2;
    if (mallet.y < TABLE.top + MALLET_R || mallet.y > TABLE.bottom - MALLET_R) mallet.vy *= -0.2;
  }

  _moveAi(mallet, dt) {
    const s = mallet.strategy;
    const bounds = this._sideBounds(mallet.side);
    const puck = this.puck;
    const isRight = mallet.side === 'right';
    const towardRival = isRight ? -1 : 1; // +1 aims to the right, -1 aims to the left
    const rivalGoalX = isRight ? TABLE.left - 10 : TABLE.right + 10;
    const homeX = isRight ? TABLE.right - 136 : TABLE.left + 136;

    const clock = (this._aiClock.get(mallet.id) || 0) - dt;
    this._aiClock.set(mallet.id, clock);

    const onOwnSide = isRight ? puck.x >= W / 2 - 12 : puck.x <= W / 2 + 12;
    const incoming = isRight ? puck.vx > 110 : puck.vx < -110;
    const attack = onOwnSide || incoming;

    if (clock <= 0) {
      if (attack) {
        // Line the shot up on the far side of the puck from the rival goal.
        const aimSpread = clampNumber((CY - puck.y) * 0.3, -GOAL_H * 0.3, GOAL_H * 0.3);
        const aimY = CY + aimSpread + rand(-1, 1) * s.error * 0.5;
        const toGoal = normalize(rivalGoalX - puck.x, aimY - puck.y);
        const dirX = toGoal.x || towardRival;
        const dirY = toGoal.y || 0;
        const standOff = MALLET_R + PUCK_R - 8;
        let tx = puck.x - dirX * standOff;
        let ty = puck.y - dirY * standOff;

        // Puck pinned near our own back board: approach from the goal side and
        // sweep it off the wall so the rally never stalls.
        if (isRight ? tx > TABLE.right - MALLET_R - 8 : tx < TABLE.left + MALLET_R + 8) {
          tx = puck.x - towardRival * 54;
          ty = puck.y + (puck.y > CY ? -1 : 1) * 34;
        }
        const jitter = 1.2 - s.attack * 0.55;
        tx += rand(-1, 1) * s.error * jitter;
        ty += rand(-1, 1) * s.error * jitter;
        this._aiTarget = {
          x: clampNumber(tx, bounds.minX + 2, bounds.maxX - 2),
          y: clampNumber(ty, TABLE.top + MALLET_R + 2, TABLE.bottom - MALLET_R - 2),
        };
        this._aiClock.set(mallet.id, Math.max(0.045, s.reaction * (1.25 - s.attack * 0.4)));
      } else {
        // Puck is on the rival side: hold the shooting lane and track its y.
        const predictedY = clampNumber(puck.y + puck.vy * 0.12, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
        const track = Math.abs(puck.x - W / 2) < 170 ? 0.72 : 0.42;
        const ty = CY + (predictedY - CY) * track + rand(-1, 1) * s.error * 0.45;
        this._aiTarget = {
          x: clampNumber(homeX, bounds.minX + 2, bounds.maxX - 2),
          y: clampNumber(ty, TABLE.top + MALLET_R + 2, TABLE.bottom - MALLET_R - 2),
        };
        this._aiClock.set(mallet.id, Math.max(0.05, s.reaction * 1.45));
      }
    }

    const target = this._aiTarget || { x: homeX, y: CY };
    const dx = target.x - mallet.x;
    const dy = target.y - mallet.y;
    const dist = Math.hypot(dx, dy);
    const maxSpeed = s.speed * (attack ? 1 : 0.84);
    const ease = Math.min(maxSpeed, dist * 15);
    const desiredVx = dist > 2 ? (dx / dist) * ease : 0;
    const desiredVy = dist > 2 ? (dy / dist) * ease : 0;
    const response = 13 + s.attack * 8;
    mallet.vx = damp(mallet.vx, desiredVx, response, dt);
    mallet.vy = damp(mallet.vy, desiredVy, response, dt);
    mallet.x += mallet.vx * dt;
    mallet.y += mallet.vy * dt;

    // Emergency interception: a fast puck heading toward our goal mouth.
    const threat = isRight
      ? puck.x > W / 2 - 40 && puck.vx > 150 && puck.x < TABLE.right
      : puck.x < W / 2 + 40 && puck.vx < -150 && puck.x > TABLE.left;
    if (threat && Math.abs(puck.y - CY) < GOAL_H * 0.95) {
      const interceptY = clampNumber(puck.y + puck.vy * 0.07, TABLE.top + MALLET_R, TABLE.bottom - MALLET_R);
      const gapY = interceptY - mallet.y;
      if (Math.abs(gapY) > 8) {
        const lunge = clampNumber(gapY * 16, -s.speed * 1.1, s.speed * 1.1);
        mallet.vy = damp(mallet.vy, lunge, 26, dt);
      }
    }
  }

  _scoreGoal(side) {
    if (this._ended || this._phase !== 'playing' || this._state !== 'playing') return;
    const scorer = this.mallets.find((m) => m.side === side);
    if (!scorer) return;
    const next = (this.scores.get(scorer.id) || 0) + 1;
    this.scores.set(scorer.id, next);
    this.emitScoreUpdate(scorer.id, next);
    this._lastScorer = scorer;
    this._message = `GOAL! ${scorer.name} scores — ${this._scoreLine()}`;
    spawnBurst(this.particles, this.puck.x, this.puck.y, scorer.color, 26, { speed: 260, life: 0.7, size: 4.5 });
    spawnBurst(this.particles, this.puck.x, this.puck.y, '#ffd23f', 14, { speed: 180, life: 0.55, size: 3.5 });
    this.puck.vx = 0;
    this.puck.vy = 0;

    if (next >= TARGET_SCORE) {
      this._state = 'over';
      this._stateTimer = 0;
      this._finishMatch(scorer);
      return;
    }
    this._state = 'goal';
    this._stateTimer = GOAL_PAUSE;
    if (this._pillState) this._pillState.textContent = 'Goal!';
  }

  _scoreLine() {
    const left = this.mallets.find((m) => m.side === 'left');
    const right = this.mallets.find((m) => m.side === 'right');
    return `${this.scores.get(left?.id) || 0}–${this.scores.get(right?.id) || 0}`;
  }

  _finishMatch(winner) {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const winnerId = winner?.id;
    const winnerIds = winnerId ? [winnerId] : [];
    const top = this.scores.get(winnerId) || 0;
    const rival = this.mallets.find((m) => m.id !== winnerId);
    const summary = rival
      ? `${winner.name} banks the puck at ${top} goals, holding ${rival.name} to ${this.scores.get(rival.id) || 0}.`
      : `${winner?.name || 'Winner'} takes the table with ${top} goals!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: 1,
      summary,
      meta: { target: TARGET_SCORE, scoreLine: this._scoreLine() },
    });
  }

  // ── RENDER ───────────────────────────────────────────────────────────────

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const time = performance.now() / 1000;

    if (this._pillScore) this._pillScore.textContent = this._scoreLine();

    // Frosted arena backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#110d2a');
    bg.addColorStop(1, '#070614');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Table surface
    const tableW = TABLE.right - TABLE.left;
    const tableH = TABLE.bottom - TABLE.top;
    const felt = ctx.createLinearGradient(0, TABLE.top, 0, TABLE.bottom);
    felt.addColorStop(0, '#1b3157');
    felt.addColorStop(0.5, '#142347');
    felt.addColorStop(1, '#0f1a38');
    ctx.fillStyle = '#2a2360';
    ctx.beginPath();
    ctx.roundRect(TABLE.left - 12, TABLE.top - 12, tableW + 24, tableH + 24, 26);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#3b327a';
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(TABLE.left, TABLE.top, tableW, tableH, 14);
    ctx.clip();
    ctx.fillStyle = felt;
    ctx.fillRect(TABLE.left, TABLE.top, tableW, tableH);

    // Glow spots on the rink
    const glow1 = ctx.createRadialGradient(W / 2, CY, 10, W / 2, CY, 260);
    glow1.addColorStop(0, 'rgba(53, 227, 195, 0.16)');
    glow1.addColorStop(1, 'rgba(53, 227, 195, 0)');
    ctx.fillStyle = glow1;
    ctx.fillRect(TABLE.left, TABLE.top, tableW, tableH);

    // Ice markings
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W / 2, TABLE.top);
    ctx.lineTo(W / 2, TABLE.bottom);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(W / 2, CY, 84, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, CY, 12, 0, TAU);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.fill();

    for (const side of ['left', 'right']) {
      const goalLineX = side === 'left' ? TABLE.left + 128 : TABLE.right - 128;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(goalLineX, CY - 108);
      ctx.lineTo(goalLineX, CY + 108);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(goalLineX, CY, 62, 0, TAU);
      ctx.stroke();
      // Goal crease
      ctx.beginPath();
      ctx.arc(side === 'left' ? TABLE.left : TABLE.right, CY, 104, 0, TAU);
      ctx.fillStyle = side === 'left' ? 'rgba(255, 107, 107, 0.10)' : 'rgba(53, 227, 195, 0.10)';
      ctx.fill();
    }

    // Goal mouths
    const mouthX = side => (side === 'left' ? TABLE.left - 4 : TABLE.right - 12);
    for (const side of ['left', 'right']) {
      const color = side === 'left' ? '#ff6b6b' : '#35e3c3';
      const gx = mouthX(side);
      ctx.fillStyle = '#070614';
      ctx.fillRect(gx, CY - GOAL_H / 2, 16, GOAL_H);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.strokeRect(gx, CY - GOAL_H / 2, 16, GOAL_H);
      // Net lines
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.5;
      for (let y = CY - GOAL_H / 2 + 14; y < CY + GOAL_H / 2; y += 14) {
        ctx.beginPath();
        ctx.moveTo(gx + 2, y);
        ctx.lineTo(gx + 14, y);
        ctx.stroke();
      }
      // Posts
      ctx.beginPath();
      ctx.arc(side === 'left' ? TABLE.left : TABLE.right, CY - GOAL_H / 2, 7, 0, TAU);
      ctx.arc(side === 'left' ? TABLE.left : TABLE.right, CY + GOAL_H / 2, 7, 0, TAU);
      ctx.fillStyle = '#fff9ee';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
    }
    ctx.restore();

    // Table border line
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.beginPath();
    ctx.roundRect(TABLE.left, TABLE.top, tableW, tableH, 14);
    ctx.stroke();

    // Puck trail
    const puck = this.puck;
    if (this._state === 'playing' || this._state === 'goal') {
      ctx.globalAlpha = 0.3;
      ctx.fillStyle = '#35e3c3';
      ctx.beginPath();
      ctx.arc(puck.x - puck.vx * 0.018, puck.y - puck.vy * 0.018, PUCK_R * 0.85, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Mallets + puck
    for (const mallet of this.mallets) {
      const isLeft = mallet.side === 'left';
      // Under-glow
      ctx.beginPath();
      ctx.arc(mallet.x, mallet.y + 5, MALLET_R + 6, 0, TAU);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
      ctx.fill();
      // Outer ring
      ctx.beginPath();
      ctx.arc(mallet.x, mallet.y, MALLET_R, 0, TAU);
      ctx.fillStyle = isLeft ? '#ff6b6b' : '#35e3c3';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Inner target
      ctx.beginPath();
      ctx.arc(mallet.x, mallet.y, MALLET_R * 0.56, 0, TAU);
      ctx.fillStyle = 'rgba(9, 7, 19, 0.3)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(mallet.x, mallet.y, MALLET_R * 0.3, 0, TAU);
      ctx.strokeStyle = 'rgba(255, 249, 238, 0.9)';
      ctx.lineWidth = 3;
      ctx.stroke();
      // Grip highlight / player accent
      ctx.beginPath();
      ctx.arc(mallet.x, mallet.y, MALLET_R + 7, 0, TAU);
      ctx.strokeStyle = mallet.color;
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.75;
      ctx.stroke();
      ctx.globalAlpha = 1;
      drawOutlinedText(ctx, mallet.name.split(' ')[0].slice(0, 8), mallet.x, mallet.y + MALLET_R + 19, {
        size: 13,
        fill: '#fff9ee',
        lineWidth: 4,
      });
    }

    // Puck
    if (this._state !== 'goal') {
      ctx.beginPath();
      ctx.arc(puck.x, puck.y + 4, PUCK_R + 2, 0, TAU);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(puck.x, puck.y, PUCK_R, 0, TAU);
      ctx.fillStyle = '#fff9ee';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(puck.x, puck.y, PUCK_R * 0.5, 0, TAU);
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 3;
      ctx.stroke();
      if (Math.hypot(puck.vx, puck.vy) > 760) {
        ctx.beginPath();
        ctx.arc(puck.x, puck.y, PUCK_R + 5 + Math.sin(time * 24) * 2, 0, TAU);
        ctx.strokeStyle = 'rgba(255, 210, 63, 0.7)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }

    drawParticles(ctx, this.particles);

    // Scoreboard band
    const leftMallet = this.mallets.find((m) => m.side === 'left');
    const rightMallet = this.mallets.find((m) => m.side === 'right');
    const leftScore = this.scores.get(leftMallet?.id) || 0;
    const rightScore = this.scores.get(rightMallet?.id) || 0;
    const band = ctx.createLinearGradient(0, 0, 0, 74);
    band.addColorStop(0, 'rgba(7, 6, 20, 0.92)');
    band.addColorStop(1, 'rgba(7, 6, 20, 0.4)');
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, W, 74);

    drawOutlinedText(ctx, leftMallet?.name.slice(0, 10) || 'LEFT', 26, 24, {
      size: 17,
      fill: '#ff6b6b',
      align: 'left',
      lineWidth: 4,
    });
    drawOutlinedText(ctx, rightMallet?.name.slice(0, 10) || 'RIGHT', W - 26, 24, {
      size: 17,
      fill: '#35e3c3',
      align: 'right',
      lineWidth: 4,
    });
    // Center scoreboard
    ctx.beginPath();
    ctx.roundRect(W / 2 - 78, 9, 156, 48, 16);
    ctx.fillStyle = '#0c0920';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3b327a';
    ctx.stroke();
    drawOutlinedText(ctx, `${leftScore}  —  ${rightScore}`, W / 2, 34, {
      size: 27,
      fill: '#ffd23f',
      lineWidth: 5,
    });
    drawOutlinedText(ctx, `FIRST TO ${TARGET_SCORE}`, W / 2, 68, {
      size: 11,
      fill: '#b8afd4',
      lineWidth: 3,
    });

    // Status message under the scoreboard
    if (this._message) {
      drawOutlinedText(ctx, this._message, W / 2, 100, {
        size: 15,
        fill: '#fff9ee',
        lineWidth: 4,
      });
    }

    // Overlays
    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(7, 6, 20, 0.42)';
      ctx.fillRect(0, 74, W, H - 74);
      drawOutlinedText(ctx, 'FACE-OFF', W / 2, CY - 64, { size: 38, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, CY + 6, { size: 82, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Drag on your half of the table to swing your mallet', W / 2, CY + 88, { size: 19, fill: '#d6cdea' });
    } else if (this._state === 'goal') {
      const scorerColor = this._lastScorer?.color || '#ffd23f';
      ctx.fillStyle = 'rgba(7, 6, 20, 0.56)';
      ctx.fillRect(0, 74, W, H - 74);
      const pop = 1 + Math.sin(Math.min(1, (GOAL_PAUSE - this._stateTimer) * 7) * Math.PI) * 0.08;
      ctx.save();
      ctx.translate(W / 2, CY - 6);
      ctx.scale(pop, pop);
      drawOutlinedText(ctx, 'GOAL!', 0, 0, { size: 82, fill: scorerColor, lineWidth: 9 });
      ctx.restore();
      drawOutlinedText(ctx, `${this._lastScorer?.name || 'Scorer'} scores!`, W / 2, CY + 74, { size: 26, fill: '#fff9ee' });
    }
  }
}
