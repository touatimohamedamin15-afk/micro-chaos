/**
 * Tank Battle — top-down ricochet arena for 2–4 players.
 *
 * Drag to roll and aim; hold FIRE to launch shells that bank twice off the
 * steel walls and centre blocks. Every wreck banks +1 point, the last tank
 * rolling takes the round (+3, with +1 to the final tank scrapped when three
 * or four are playing). Three rounds, then sudden-death tiebreaks on a tied
 * lead.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
  dampAngle,
  angleDelta,
  rand,
  distance,
  normalize,
  fitArcadeCanvas,
  drawOutlinedText,
  drawHeart,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  isAnyKeyDown,
  createJoystickDeck,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const LEFT = 28;
const TOP = 28;
const RIGHT = W - 28;
const BOTTOM = H - 28;
const TANK_R = 24;
const SHELL_R = 5;
const SHELL_SPEED = 470;
const MAX_BOUNCES = 2;
const FIRE_COOLDOWN = 0.8;
const MAX_SHELLS_PER_TANK = 2;
const START_HEARTS = 3;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 8;
const COUNTDOWN = 2.1;
const ROUND_OVER_DELAY = 1.9;
const KILL_POINTS = 1;
const ROUND_WIN_POINTS = 3;
const RUNNER_UP_POINTS = 1;

const BLOCKS = Object.freeze([
  Object.freeze({ x: 432, y: 92, w: 96, h: 146 }),
  Object.freeze({ x: 432, y: 362, w: 96, h: 146 }),
  Object.freeze({ x: 168, y: 270, w: 142, h: 60 }),
  Object.freeze({ x: 650, y: 270, w: 142, h: 60 }),
]);

const SPAWN_SETS = Object.freeze({
  2: Object.freeze([
    Object.freeze({ x: 138, y: 128 }),
    Object.freeze({ x: 822, y: 472 }),
  ]),
  3: Object.freeze([
    Object.freeze({ x: 138, y: 128 }),
    Object.freeze({ x: 822, y: 128 }),
    Object.freeze({ x: 480, y: 548 }),
  ]),
  4: Object.freeze([
    Object.freeze({ x: 128, y: 118 }),
    Object.freeze({ x: 832, y: 118 }),
    Object.freeze({ x: 832, y: 482 }),
    Object.freeze({ x: 128, y: 482 }),
  ]),
});

/** Explicit three-tier bot brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    thinkEvery: 0.52,
    aimError: 0.44,
    turnRate: 3.4,
    fireChance: 0.52,
    turnTolerance: 0.3,
    lead: 0,
    orbitBias: 0.12,
    orbitRange: 150,
    retreatRange: 90,
    dodgePower: 0.18,
    dodgeRadius: 72,
    bankChance: 0,
    navProbe: 64,
  },
  medium: {
    thinkEvery: 0.24,
    aimError: 0.16,
    turnRate: 5.4,
    fireChance: 0.86,
    turnTolerance: 0.17,
    lead: 0.5,
    orbitBias: 0.5,
    orbitRange: 185,
    retreatRange: 118,
    dodgePower: 0.68,
    dodgeRadius: 128,
    bankChance: 0.24,
    navProbe: 74,
  },
  hard: {
    thinkEvery: 0.1,
    aimError: 0.035,
    turnRate: 9.2,
    fireChance: 1,
    turnTolerance: 0.075,
    lead: 0.98,
    orbitBias: 0.82,
    orbitRange: 205,
    retreatRange: 140,
    dodgePower: 1,
    dodgeRadius: 182,
    bankChance: 0.8,
    navProbe: 84,
  },
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function pointBlocked(x, y, radius, includeBounds = true) {
  if (includeBounds) {
    if (x - radius < LEFT || x + radius > RIGHT || y - radius < TOP || y + radius > BOTTOM) return true;
  }
  for (const rect of BLOCKS) {
    const cx = clamp(x, rect.x, rect.x + rect.w);
    const cy = clamp(y, rect.y, rect.y + rect.h);
    if (Math.hypot(x - cx, y - cy) < radius) return true;
  }
  return false;
}

/** Sample a segment against arena blocks. Good enough for bot sight lines. */
function segmentClear(x1, y1, x2, y2, pad = 6) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(length / 10));
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    if (x < LEFT - 1 || x > RIGHT + 1 || y < TOP - 1 || y > BOTTOM + 1) return false;
    for (const rect of BLOCKS) {
      if (x > rect.x - pad && x < rect.x + rect.w + pad && y > rect.y - pad && y < rect.y + rect.h + pad) {
        // Allow the start point to graze an obstacle the tank is leaning on.
        if (i === 0) continue;
        return false;
      }
    }
  }
  return true;
}

function resolveCircleRect(entity, rect) {
  const r = entity.r;
  const inside = entity.x > rect.x && entity.x < rect.x + rect.w
    && entity.y > rect.y && entity.y < rect.y + rect.h;
  let nx = 0;
  let ny = 0;
  let push = 0;
  if (inside) {
    const toLeft = entity.x - rect.x;
    const toRight = rect.x + rect.w - entity.x;
    const toTop = entity.y - rect.y;
    const toBottom = rect.y + rect.h - entity.y;
    const min = Math.min(toLeft, toRight, toTop, toBottom);
    if (min === toLeft) { nx = -1; ny = 0; push = toLeft + r; }
    else if (min === toRight) { nx = 1; ny = 0; push = toRight + r; }
    else if (min === toTop) { nx = 0; ny = -1; push = toTop + r; }
    else { nx = 0; ny = 1; push = toBottom + r; }
  } else {
    const cx = clamp(entity.x, rect.x, rect.x + rect.w);
    const cy = clamp(entity.y, rect.y, rect.y + rect.h);
    let dx = entity.x - cx;
    let dy = entity.y - cy;
    const d = Math.hypot(dx, dy);
    if (d >= r) return;
    if (d < 0.0001) {
      nx = 0;
      ny = -1;
      push = r;
    } else {
      nx = dx / d;
      ny = dy / d;
      push = r - d;
    }
  }
  entity.x += nx * push;
  entity.y += ny * push;
  const vn = entity.vx * nx + entity.vy * ny;
  if (vn < 0) {
    entity.vx -= vn * nx;
    entity.vy -= vn * ny;
  }
}

function rotateVector(x, y, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export class TankBattleGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.kills = new Map();
    this.tanks = [];
    this.bullets = [];
    this.particles = [];
    this.round = 1;
    this.roundsPlayed = 0;
    this.roundHistory = [];
    this.roundOutOrder = [];
    this.roundWinners = [];
    this.state = 'idle';
    this.roundTimer = 0;
    this.gameTime = 0;
    this.shake = 0;
    this._ended = false;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._deckControls = new Map();
    this._humanFireTaps = new Set();
    this._deck = null;
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._banner = null;
    this._bannerHideAt = 0;
    this._hudRound = null;
    this._hudAlive = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this.kills = new Map(this.players.map((player) => [player.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game tank-game" data-tank-root>
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">STEEL ARENA · BANK SHOTS &amp; BULLETS</span>
            <p class="arcade-subtitle">Steer and aim with one pad. Shells bank twice — corners are never safe.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-hud-round>Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-hud-alive>0 rolling</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap">
          <canvas class="arcade-canvas" width="${W}" height="${H}" data-canvas
            aria-label="Top-down tank arena with steel blocks. Drag your pad to steer and aim, hold FIRE to shoot ricocheting shells."></canvas>
          <div class="arcade-banner" data-banner aria-live="polite"></div>
          <span class="arcade-corner-tag">BANK ×${MAX_BOUNCES}</span>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad to roll and aim, hold <b>FIRE</b> for a shell.
          <span class="arcade-legend-keys"><strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U.</span>
        </p>
      </section>
    `;

    this._root = this.container.querySelector('[data-tank-root]');
    this._canvas = this.container.querySelector('[data-canvas]');
    this._ctx = this._canvas.getContext('2d');
    this._banner = this.container.querySelector('[data-banner]');
    this._hudRound = this.container.querySelector('[data-hud-round]');
    this._hudAlive = this.container.querySelector('[data-hud-alive]');

    const humans = this.players.filter((player) => !player.isAI);
    this._deckControls = new Map(humans.map((player) => [player.id, { x: 0, y: 0, fireHeld: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'FIRE',
      onVector: (playerId, x, y) => {
        const control = this._deckControls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
      },
      onAction: (playerId) => {
        const control = this._deckControls.get(playerId);
        if (control) control.fireHeld = true;
        this._humanFireTaps.add(playerId);
        if (this.state === 'playing') this._attemptHumanFire(playerId);
      },
      onActionRelease: (playerId) => {
        const control = this._deckControls.get(playerId);
        if (control) control.fireHeld = false;
      },
    });

    this.listen(window, 'keydown', (event) => this._onKeyDown(event));
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._clearKeyboard());
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());
  }

  onStart() {
    this._beginRound(1);
    this._scheduleFrame();
  }

  onPause() {
    this._root?.classList.add('is-paused');
    this._clearKeyboard();
    this._humanFireTaps.clear();
    this._deck?.reset();
    for (const control of this._deckControls.values()) control.fireHeld = false;
    this._framePending = false;
  }

  onResume() {
    this._root?.classList.remove('is-paused');
    this._lastTs = 0;
    this._scheduleFrame();
  }

  onDestroy() {
    this._ended = true;
    this._framePending = false;
    this._clearKeyboard();
    this._deck = null;
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._banner = null;
    this._hudRound = null;
    this._hudAlive = null;
    this._deckControls.clear();
    this.tanks = [];
    this.bullets = [];
    this.particles = [];
  }

  // ── ROUND FLOW ────────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this.state = 'countdown';
    this.roundTimer = COUNTDOWN;
    this.roundOutOrder = [];
    this.bullets = [];
    this.particles = [];
    this.shake = 0;
    this._hideBanner();
    this._clearKeyboard();
    this._humanFireTaps.clear();
    this._deck?.reset();
    for (const control of this._deckControls.values()) {
      control.x = 0;
      control.y = 0;
      control.fireHeld = false;
    }

    const spawns = SPAWN_SETS[this.players.length] || SPAWN_SETS[4];
    this.tanks = this.players.map((player, index) => {
      const spawn = spawns[index];
      const towardCenter = Math.atan2(H / 2 - spawn.y, W / 2 - spawn.x);
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        r: TANK_R,
        angle: towardCenter,
        aimAngle: towardCenter,
        hearts: START_HEARTS,
        alive: true,
        invuln: 0.7,
        fireCooldown: 0.25,
        inputX: 0,
        inputY: 0,
        fireHeld: false,
        ai: {
          timer: rand(0.05, 0.35),
          moveX: 0,
          moveY: 0,
          aimAngle: towardCenter,
          fireWindow: false,
          mode: 'scan',
          dodgeTimer: 0,
        },
      };
    });
    this._updateHud();
  }

  _endRound() {
    if (this.state !== 'playing') return;
    this.state = 'roundOver';
    this.roundTimer = ROUND_OVER_DELAY;
    this.bullets = [];
    this.roundsPlayed += 1;

    const survivor = this.tanks.find((tank) => tank.alive) || null;
    const runnerUpId = this.players.length >= 3 && this.roundOutOrder.length > 0
      ? this.roundOutOrder[this.roundOutOrder.length - 1]
      : null;
    const awards = [];
    if (survivor) {
      this._addScore(survivor.id, ROUND_WIN_POINTS);
      awards.push({ id: survivor.id, points: ROUND_WIN_POINTS, reason: 'roundWinner' });
    }
    if (runnerUpId && runnerUpId !== survivor?.id) {
      this._addScore(runnerUpId, RUNNER_UP_POINTS);
      awards.push({ id: runnerUpId, points: RUNNER_UP_POINTS, reason: 'runnerUp' });
    }
    this.roundWinners.push(survivor?.id || null);
    this.roundHistory.push({
      round: this.round,
      winnerId: survivor?.id || null,
      knockoutOrder: [...this.roundOutOrder],
      awards,
    });

    if (survivor) {
      const runnerUp = runnerUpId ? this.getPlayer(runnerUpId) : null;
      this._setBanner(
        `${survivor.name} holds the arena! +${ROUND_WIN_POINTS}${runnerUp ? ` · ${runnerUp.name} +${RUNNER_UP_POINTS}` : ''}`,
        'win',
        ROUND_OVER_DELAY - 0.2,
      );
    } else {
      this._setBanner('Mutual destruction — no survivor!', 'danger', ROUND_OVER_DELAY - 0.2);
    }
    for (const tank of this.tanks) {
      tank.inputX = 0;
      tank.inputY = 0;
      tank.fireHeld = false;
    }
    this._deck?.reset();
    this._updateHud();
  }

  _advanceAfterRound() {
    const topScore = this._topScore();
    const tied = this._topPlayerIds(topScore).length > 1;
    const needsMore = this.roundsPlayed < BASE_ROUNDS || (tied && this.roundsPlayed < MAX_ROUNDS);
    if (needsMore) {
      this._beginRound(this.round + 1);
      return;
    }
    this._finishGame();
  }

  _addScore(playerId, points) {
    const next = (this.scores.get(playerId) || 0) + points;
    this.scores.set(playerId, next);
    this.emitScoreUpdate(playerId, next);
  }

  _topScore() {
    return Math.max(0, ...this.players.map((player) => this.scores.get(player.id) || 0));
  }

  _topPlayerIds(score) {
    return this.players
      .filter((player) => (this.scores.get(player.id) || 0) === score)
      .map((player) => player.id);
  }

  _finishGame() {
    if (this._ended) return;
    this.state = 'finished';
    this._ended = true;
    this._hideBanner();
    const topScore = this._topScore();
    const totals = this.players.map((player) => ({
      ...player,
      score: this.scores.get(player.id) || 0,
    }));
    const winnerIds = topScore > 0 ? this._topPlayerIds(topScore) : [];
    const winners = totals.filter((player) => winnerIds.includes(player.id));
    const names = winners.map((player) => player.name).join(' & ');
    const tiebreakUsed = this.roundsPlayed > BASE_ROUNDS;
    this.emitGameOver({
      gameId: this.config?.gameId,
      players: totals,
      winnerIds,
      rounds: this.roundsPlayed,
      summary: winners.length
        ? `${names} own the steel arena${tiebreakUsed ? ' after a sudden-death round' : ''}. Wrecks bank +${KILL_POINTS}, survival banks +${ROUND_WIN_POINTS}.`
        : 'The arena chewed everyone up.',
      meta: {
        roundHistory: this.roundHistory,
        roundWinners: [...this.roundWinners],
        kills: Object.fromEntries(this.kills),
        tiebreakUsed,
      },
    });
  }

  // ── FRAME LOOP ────────────────────────────────────────────────────────────

  _scheduleFrame() {
    if (this._framePending || this._ended || this.isDestroyed || this.isPaused) return;
    this._framePending = true;
    this.requestGameFrame((timestamp) => {
      this._framePending = false;
      if (this._ended || this.isDestroyed || this.isPaused) return;
      const dt = this._lastTs ? clampNumber((timestamp - this._lastTs) / 1000, 0, 0.05) : 0;
      this._lastTs = timestamp;
      this._update(dt);
      this._render();
      this._scheduleFrame();
    });
  }

  _update(dt) {
    this.gameTime += dt;
    this.shake = Math.max(0, this.shake - dt);
    if (this._bannerHideAt && this.gameTime >= this._bannerHideAt) this._hideBanner();

    if (this.state === 'countdown') {
      this.roundTimer -= dt;
      if (this.roundTimer <= 0) {
        this.state = 'playing';
        this.roundTimer = 0;
        for (const tank of this.tanks) {
          tank.invuln = Math.max(tank.invuln, 0.7);
          tank.fireCooldown = Math.max(tank.fireCooldown, 0.2);
        }
        this._setBanner('ROLL OUT!', 'go', 0.85);
      }
    } else if (this.state === 'playing') {
      this._pollHumans();
      this._updateTanks(dt);
      this._updateBullets(dt);
      this._updateDeckCooldowns();
    } else if (this.state === 'roundOver') {
      this.roundTimer -= dt;
      this._coastTanks(dt);
      if (this.roundTimer <= 0) this._advanceAfterRound();
    }

    stepParticles(this.particles, dt, 2.1);
  }

  _coastTanks(dt) {
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      tank.vx *= Math.exp(-4.5 * dt);
      tank.vy *= Math.exp(-4.5 * dt);
      tank.x += tank.vx * dt;
      tank.y += tank.vy * dt;
      this._resolveTankWalls(tank);
    }
  }

  // ── INPUT ────────────────────────────────────────────────────────────────

  _onKeyDown(event) {
    if (isEditableTarget(event.target)) return;
    const humans = this.players.filter((player) => !player.isAI);
    let handled = false;
    humans.forEach((player, index) => {
      const layout = KEY_LAYOUTS[index];
      if (!layout) return;
      const codes = [...layout.up, ...layout.down, ...layout.left, ...layout.right];
      const actionCodes = layout.action || [];
      if (codes.includes(event.code)) {
        handled = true;
        this._keys.add(event.code);
      }
      if (actionCodes.includes(event.code)) {
        handled = true;
        this._keys.add(event.code);
        if (!event.repeat) this._humanFireTaps.add(player.id);
      }
    });
    if (handled) event.preventDefault();
  }

  _pollHumans() {
    const humans = this.players.filter((player) => !player.isAI);
    humans.forEach((player, index) => {
      const tank = this.tanks.find((entry) => entry.id === player.id);
      if (!tank || !tank.alive) return;
      const deck = this._deckControls.get(player.id) || { x: 0, y: 0, fireHeld: false };
      const layout = KEY_LAYOUTS[index];
      const keyVector = readKeyVector(this._keys, layout);
      let x = deck.x;
      let y = deck.y;
      if (Math.hypot(keyVector.x, keyVector.y) > 0.05) {
        x = keyVector.x;
        y = keyVector.y;
      }
      tank.inputX = x;
      tank.inputY = y;
      if (Math.hypot(x, y) > 0.14) {
        tank.aimAngle = Math.atan2(y, x);
      }
      tank.fireHeld = Boolean(deck.fireHeld || isAnyKeyDown(this._keys, layout.action));
      if (this._humanFireTaps.has(player.id)) {
        this._humanFireTaps.delete(player.id);
        if (this.state === 'playing') this._fireTank(tank);
      }
    });
    this._humanFireTaps.clear();
  }

  _attemptHumanFire(playerId) {
    if (this.state !== 'playing') return;
    const tank = this.tanks.find((entry) => entry.id === playerId);
    if (tank && tank.alive && !tank.isAI) this._fireTank(tank);
  }

  // ── TANK SIMULATION ───────────────────────────────────────────────────────

  _updateTanks(dt) {
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      tank.invuln = Math.max(0, tank.invuln - dt);
      tank.fireCooldown = Math.max(0, tank.fireCooldown - dt);

      let inputX = tank.inputX;
      let inputY = tank.inputY;
        if (tank.isAI) {
        this._thinkAI(tank, dt);
        inputX = tank.ai.moveX;
        inputY = tank.ai.moveY;
        const turnRate = (AI_STRATEGY[tank.difficulty] || AI_STRATEGY.easy).turnRate;
        tank.angle = dampAngle(tank.angle, tank.ai.aimAngle, turnRate, dt);
        this._tryAIFire(tank);
      } else {
        if (Math.hypot(inputX, inputY) > 0.12) {
          tank.angle = dampAngle(tank.angle, Math.atan2(inputY, inputX), 13, dt);
        }
        if (tank.fireHeld) this._fireTank(tank);
      }

      const inputLength = Math.hypot(inputX, inputY);
      if (inputLength > 0.08) {
        const scale = Math.min(1, inputLength);
        tank.vx += (inputX / inputLength) * 920 * scale * dt;
        tank.vy += (inputY / inputLength) * 920 * scale * dt;
      }
      const friction = Math.exp(-4.1 * dt);
      tank.vx *= friction;
      tank.vy *= friction;
      const speed = Math.hypot(tank.vx, tank.vy);
      if (speed > 190) {
        tank.vx = (tank.vx / speed) * 190;
        tank.vy = (tank.vy / speed) * 190;
      }
      tank.x += tank.vx * dt;
      tank.y += tank.vy * dt;
      this._resolveTankWalls(tank);
    }

    // Tank-vs-tank bumper physics.
    for (let i = 0; i < this.tanks.length; i += 1) {
      const a = this.tanks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.tanks.length; j += 1) {
        const b = this.tanks[j];
        if (!b.alive) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const min = a.r + b.r;
        if (d >= min) continue;
        if (d < 0.001) { dx = 1; dy = 0; d = 1; }
        const nx = dx / d;
        const ny = dy / d;
        const overlap = (min - d) / 2;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (relative < 0) {
          const impulse = -(1.35 * relative) / 2;
          a.vx -= nx * impulse;
          a.vy -= ny * impulse;
          b.vx += nx * impulse;
          b.vy += ny * impulse;
        }
      }
    }
    for (const tank of this.tanks) {
      if (tank.alive) this._resolveTankWalls(tank);
    }
  }

  _resolveTankWalls(tank) {
    if (tank.x - tank.r < LEFT) {
      tank.x = LEFT + tank.r;
      if (tank.vx < 0) tank.vx *= -0.25;
    }
    if (tank.x + tank.r > RIGHT) {
      tank.x = RIGHT - tank.r;
      if (tank.vx > 0) tank.vx *= -0.25;
    }
    if (tank.y - tank.r < TOP) {
      tank.y = TOP + tank.r;
      if (tank.vy < 0) tank.vy *= -0.25;
    }
    if (tank.y + tank.r > BOTTOM) {
      tank.y = BOTTOM - tank.r;
      if (tank.vy > 0) tank.vy *= -0.25;
    }
    for (const rect of BLOCKS) resolveCircleRect(tank, rect);
  }

  _fireTank(tank) {
    if (!tank.alive || tank.fireCooldown > 0 || this.state !== 'playing') return false;
    const activeShells = this.bullets.filter((bullet) => bullet.alive && bullet.ownerId === tank.id).length;
    if (activeShells >= MAX_SHELLS_PER_TANK) return false;

    const cos = Math.cos(tank.angle);
    const sin = Math.sin(tank.angle);
    let muzzleX = tank.x + cos * (TANK_R + 16);
    let muzzleY = tank.y + sin * (TANK_R + 16);
    if (pointBlocked(muzzleX, muzzleY, SHELL_R + 2)) {
      muzzleX = tank.x + cos * 8;
      muzzleY = tank.y + sin * 8;
    }
    this.bullets.push({
      x: muzzleX,
      y: muzzleY,
      vx: cos * SHELL_SPEED + tank.vx * 0.15,
      vy: sin * SHELL_SPEED + tank.vy * 0.15,
      r: SHELL_R,
      ownerId: tank.id,
      color: tank.color,
      age: 0,
      bounces: 0,
      alive: true,
    });
    tank.fireCooldown = FIRE_COOLDOWN;
    tank.vx -= cos * 26;
    tank.vy -= sin * 26;
    spawnBurst(this.particles, muzzleX, muzzleY, tank.color, 7, {
      speed: 150,
      life: 0.25,
      size: 3.2,
      angle: tank.angle,
      spread: 0.8,
    });
    if (tank.isAI && tank.difficulty !== 'hard' && tank.ai) tank.ai.fireWindow = false;
    return true;
  }

  _updateBullets(dt) {
    if (this.state !== 'playing') return;

    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      bullet.age += dt;
      const speed = Math.hypot(bullet.vx, bullet.vy);
      const steps = Math.max(1, Math.ceil((speed * dt) / 7));
      const subDt = dt / steps;
      for (let step = 0; step < steps && bullet.alive; step += 1) {
        // X axis
        const nextX = bullet.x + bullet.vx * subDt;
        if (this._shellBlocked(nextX, bullet.y, bullet.r)) {
          bullet.vx = -bullet.vx;
          bullet.bounces += 1;
          spawnBurst(this.particles, bullet.x, bullet.y, bullet.color, 3, {
            speed: 85,
            life: 0.2,
            size: 2.6,
          });
        } else {
          bullet.x = nextX;
        }
        // Y axis
        const nextY = bullet.y + bullet.vy * subDt;
        if (this._shellBlocked(bullet.x, nextY, bullet.r)) {
          bullet.vy = -bullet.vy;
          bullet.bounces += 1;
          spawnBurst(this.particles, bullet.x, bullet.y, bullet.color, 3, {
            speed: 85,
            life: 0.2,
            size: 2.6,
          });
        } else {
          bullet.y = nextY;
        }
        if (bullet.bounces > MAX_BOUNCES) {
          bullet.alive = false;
          spawnBurst(this.particles, bullet.x, bullet.y, '#fff9ee', 4, { speed: 55, life: 0.24, size: 2.6 });
          break;
        }
        this._checkShellTankHit(bullet);
        if (this.state !== 'playing') return;
      }
    }
    this.bullets = this.bullets.filter((bullet) => bullet.alive);
  }

  _shellBlocked(x, y, radius) {
    if (x - radius <= LEFT || x + radius >= RIGHT || y - radius <= TOP || y + radius >= BOTTOM) return true;
    for (const rect of BLOCKS) {
      const cx = clamp(x, rect.x, rect.x + rect.w);
      const cy = clamp(y, rect.y, rect.y + rect.h);
      if (Math.hypot(x - cx, y - cy) < radius) return true;
    }
    return false;
  }

  _checkShellTankHit(bullet) {
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      if (tank.id === bullet.ownerId && bullet.age < 0.24) continue;
      if (distance(bullet.x, bullet.y, tank.x, tank.y) > bullet.r + tank.r) continue;

      bullet.alive = false;
      if (tank.invuln > 0) {
        spawnBurst(this.particles, bullet.x, bullet.y, '#c8f7ff', 7, { speed: 150, life: 0.3, size: 3 });
        return;
      }

      const dirX = bullet.vx;
      const dirY = bullet.vy;
      const dirLength = Math.hypot(dirX, dirY) || 1;
      tank.hearts -= 1;
      tank.invuln = 1.15;
      tank.vx += (dirX / dirLength) * 190;
      tank.vy += (dirY / dirLength) * 190;
      this.shake = Math.max(this.shake, 0.26);
      spawnBurst(this.particles, tank.x, tank.y, tank.color, 15, {
        speed: 230,
        life: 0.48,
        size: 4.2,
        angle: Math.atan2(-dirY, -dirX),
        spread: 1.8,
      });
      spawnBurst(this.particles, tank.x, tank.y, '#fff9ee', 8, { speed: 170, life: 0.32, size: 3.2 });

      const shooter = tank.id === bullet.ownerId ? null : this.tanks.find((entry) => entry.id === bullet.ownerId) || null;
      if (tank.hearts <= 0) {
        this._destroyTank(tank, shooter, bullet.ownerId === tank.id);
        return;
      }
      // Non-lethal hit feedback
      const remaining = tank.hearts;
      this._setBanner(`${tank.name} hit — ${remaining} ${remaining === 1 ? 'heart' : 'hearts'} left!`, 'info', 0.7);
      return;
    }
  }

  _destroyTank(tank, shooter, selfHit) {
    tank.alive = false;
    tank.hearts = 0;
    tank.vx = 0;
    tank.vy = 0;
    this.roundOutOrder.push(tank.id);
    this.shake = Math.max(this.shake, 0.38);
    spawnBurst(this.particles, tank.x, tank.y, tank.color, 30, {
      speed: 310,
      life: 0.7,
      size: 5.2,
    });
    spawnBurst(this.particles, tank.x, tank.y, '#ff9f43', 18, { speed: 200, life: 0.52, size: 4.4 });
    spawnBurst(this.particles, tank.x, tank.y, '#2b2440', 14, { speed: 110, life: 0.8, size: 6.2 });

    if (shooter && shooter.id !== tank.id) {
      const nextKills = (this.kills.get(shooter.id) || 0) + 1;
      this.kills.set(shooter.id, nextKills);
      this._addScore(shooter.id, KILL_POINTS);
      this._setBanner(`${shooter.name} wrecked ${tank.name}! +${KILL_POINTS}`, 'danger', 1.05);
    } else if (selfHit) {
      this._setBanner(`${tank.name} caught their own ricochet!`, 'danger', 1.05);
    } else {
      this._setBanner(`${tank.name} is scrap metal!`, 'danger', 1.05);
    }
    this._updateHud();

    if (this.tanks.filter((entry) => entry.alive).length <= 1) {
      this._endRound();
    }
  }

  _updateDeckCooldowns() {
    if (!this._deck) return;
    for (const tank of this.tanks) {
      if (tank.isAI) continue;
      const shells = this.bullets.filter((bullet) => bullet.alive && bullet.ownerId === tank.id).length;
      this._deck.setCooldown(tank.id, !tank.alive || tank.fireCooldown > 0.1 || shells >= MAX_SHELLS_PER_TANK);
    }
  }

  // ── AI ────────────────────────────────────────────────────────────────────

  _thinkAI(tank, dt) {
    const ai = tank.ai;
    ai.timer -= dt;
    if (ai.timer > 0) {
      // Hard bots re-check dodging every frame between full thinks.
      if (tank.difficulty === 'hard') {
        const dodge = this._computeDodge(tank, AI_STRATEGY.hard);
        if (dodge) {
          ai.moveX = dodge.x;
          ai.moveY = dodge.y;
        }
      }
      return;
    }
    const strategy = AI_STRATEGY[tank.difficulty] || AI_STRATEGY.easy;
    ai.timer = strategy.thinkEvery * rand(0.85, 1.15);

    const rivals = this.tanks.filter((entry) => entry.alive && entry.id !== tank.id);
    if (rivals.length === 0) {
      ai.moveX = 0;
      ai.moveY = 0;
      ai.fireWindow = false;
      return;
    }

    const target = this._pickTarget(tank, rivals);
    const rawDist = distance(tank.x, tank.y, target.x, target.y);
    const leadTime = (rawDist / SHELL_SPEED) * strategy.lead;
    const predX = clamp(target.x + target.vx * leadTime, LEFT + target.r, RIGHT - target.r);
    const predY = clamp(target.y + target.vy * leadTime, TOP + target.r, BOTTOM - target.r);
    const directClear = segmentClear(tank.x, tank.y, predX, predY, SHELL_R + 4);

    let aimAngle;
    let mode = 'direct';
    let losTargetX = predX;
    let losTargetY = predY;
    let canShoot = true;

    if (directClear) {
      aimAngle = Math.atan2(predY - tank.y, predX - tank.x);
    } else {
      mode = 'navigate';
      let bank = null;
      if (strategy.bankChance > 0 && Math.random() <= strategy.bankChance) {
        bank = this._findBankShot(tank, predX, predY);
      }
      if (bank) {
        aimAngle = bank.angle;
        mode = 'bank';
        losTargetX = bank.crossX;
        losTargetY = bank.crossY;
      } else {
        aimAngle = Math.atan2(predY - tank.y, predX - tank.x);
        canShoot = false;
      }
    }

    if (strategy.aimError > 0) {
      const noisy = rotateVector(Math.cos(aimAngle), Math.sin(aimAngle), rand(-strategy.aimError, strategy.aimError));
      aimAngle = Math.atan2(noisy.y, noisy.x);
    }
    ai.aimAngle = aimAngle;
    ai.mode = mode;
    ai.fireWindow = canShoot && Math.random() <= strategy.fireChance;

    // Movement: dodge first, otherwise keep a lively firing distance and orbit.
    const dodge = this._computeDodge(tank, strategy);
    if (dodge) {
      ai.moveX = dodge.x;
      ai.moveY = dodge.y;
      return;
    }

    const toTarget = normalize(target.x - tank.x, target.y - tank.y);
    let moveX = 0;
    let moveY = 0;
    if (mode === 'direct') {
      if (rawDist > strategy.orbitRange) {
        moveX = toTarget.x;
        moveY = toTarget.y;
      } else if (rawDist < strategy.retreatRange) {
        moveX = -toTarget.x;
        moveY = -toTarget.y;
      } else {
        let sideX = -toTarget.y;
        let sideY = toTarget.x;
        // Pick the orbit direction that leaves more room before the walls.
        const probeA = tank.x + sideX * 90;
        const probeB = tank.y + sideY * 90;
        const testA = tank.x - sideX * 90;
        const testB = tank.y - sideY * 90;
        const roomA = this._roomScore(probeA, probeB);
        const roomB = this._roomScore(testA, testB);
        if (roomB > roomA) { sideX = -sideX; sideY = -sideY; }
        moveX = sideX * (0.45 + strategy.orbitBias) + toTarget.x * (1 - strategy.orbitBias) * 0.35;
        moveY = sideY * (0.45 + strategy.orbitBias) + toTarget.y * (1 - strategy.orbitBias) * 0.35;
      }
    } else {
      // Navigate around steel: steer toward target but orbit-block when close.
      if (mode === 'bank') {
        moveX = -toTarget.y * strategy.orbitBias;
        moveY = toTarget.x * strategy.orbitBias;
        if (roomScoreAt(tank.x, tank.y, moveX, moveY) < 0.2) {
          moveX = -moveX;
          moveY = -moveY;
        }
      } else {
        const nav = this._steerAround(tank, target.x, target.y, strategy.navProbe);
        moveX = nav.x;
        moveY = nav.y;
      }
    }

    // Hard bots jitter less but keep momentum moving; easy bots drift lazily.
    const move = normalize(moveX, moveY);
    if (!Number.isFinite(move.x) || (move.x === 0 && move.y === 0)) {
      const fallback = this._steerAround(tank, W / 2, H / 2, strategy.navProbe);
      ai.moveX = fallback.x;
      ai.moveY = fallback.y;
    } else {
      ai.moveX = move.x;
      ai.moveY = move.y;
    }
  }

  _roomScore(px, py) {
    const marginX = Math.min(px - LEFT, RIGHT - px);
    const marginY = Math.min(py - TOP, BOTTOM - py);
    let score = Math.min(marginX, marginY) / 200;
    if (pointBlocked(px, py, TANK_R + 6, false)) score -= 1.5;
    return score;
  }

  _pickTarget(tank, rivals) {
    if (tank.difficulty === 'easy') {
      return rivals[Math.floor(Math.random() * rivals.length)];
    }
    if (tank.difficulty === 'medium') {
      return rivals.reduce((best, rival) => (
        !best || distance(tank.x, tank.y, rival.x, rival.y) < distance(tank.x, tank.y, best.x, best.y)
          ? rival
          : best
      ), null);
    }
    let best = null;
    let bestCost = Infinity;
    for (const rival of rivals) {
      const d = distance(tank.x, tank.y, rival.x, rival.y);
      const lowHealth = (START_HEARTS - rival.hearts) * 62;
      const exposed = rival.invuln > 0 ? 55 : 0;
      const cost = d + lowHealth + exposed;
      if (cost < bestCost) {
        bestCost = cost;
        best = rival;
      }
    }
    return best || rivals[0];
  }

  _computeDodge(tank, strategy) {
    if (strategy.dodgePower <= 0) return null;
    let mostDanger = 0;
    let threat = null;
    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      if (bullet.ownerId === tank.id && bullet.age < 0.24) continue;
      const relX = tank.x - bullet.x;
      const relY = tank.y - bullet.y;
      const bSpeedSq = bullet.vx * bullet.vx + bullet.vy * bullet.vy;
      if (bSpeedSq < 1) continue;
      const t = clamp((relX * bullet.vx + relY * bullet.vy) / bSpeedSq, 0, 0.62);
      const futureX = bullet.x + bullet.vx * t;
      const futureY = bullet.y + bullet.vy * t;
      const closest = distance(tank.x, tank.y, futureX, futureY);
      const trigger = strategy.dodgeRadius * (bullet.ownerId === tank.id ? 0.72 : 1);
      if (closest > trigger) continue;
      // Only dodge if the shell is actually approaching our neighbourhood.
      const approach = relX * bullet.vx + relY * bullet.vy;
      if (approach > 0 && t <= 0.01) continue;
      const danger = (1 - closest / trigger) * (t < 0.55 ? 1 : 0.6);
      if (danger > mostDanger) {
        mostDanger = danger;
        threat = { bullet, closest, t, futureX, futureY };
      }
    }
    if (!threat || Math.random() > Math.max(0.35, strategy.dodgePower)) return null;
    const { bullet, futureX, futureY } = threat;
    const bSpeed = Math.hypot(bullet.vx, bullet.vy) || 1;
    const ux = bullet.vx / bSpeed;
    const uy = bullet.vy / bSpeed;
    // Perpendicular sidestep, plus a little push away from the predicted impact.
    let sideX = -uy;
    let sideY = ux;
    const awayX = tank.x - futureX;
    const awayY = tank.y - futureY;
    if (sideX * awayX + sideY * awayY < 0) { sideX = -sideX; sideY = -sideY; }
    // Avoid dodging straight into a wall or block.
    const probeA = { x: tank.x + sideX * 70, y: tank.y + sideY * 70 };
    const probeB = { x: tank.x - sideX * 70, y: tank.y - sideY * 70 };
    const scoreA = this._roomScore(probeA.x, probeA.y);
    const scoreB = this._roomScore(probeB.x, probeB.y);
    if (scoreB > scoreA) { sideX = -sideX; sideY = -sideY; }
    const awayLength = Math.hypot(awayX, awayY) || 1;
    const mix = normalize(sideX + (awayX / awayLength) * 0.55, sideY + (awayY / awayLength) * 0.55);
    return mix.length > 0 ? { x: mix.x, y: mix.y } : null;
  }

  _findBankShot(tank, targetX, targetY) {
    const candidates = [];
    // Left wall
    this._tryBankCandidate(tank, 2 * LEFT - targetX, targetY, LEFT, null, targetX, targetY, candidates);
    // Right wall
    this._tryBankCandidate(tank, 2 * RIGHT - targetX, targetY, RIGHT, null, targetX, targetY, candidates);
    // Top wall
    this._tryBankCandidate(tank, targetX, 2 * TOP - targetY, null, TOP, targetX, targetY, candidates);
    // Bottom wall
    this._tryBankCandidate(tank, targetX, 2 * BOTTOM - targetY, null, BOTTOM, targetX, targetY, candidates);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => Math.abs(angleDelta(tank.angle, a.angle)) - Math.abs(angleDelta(tank.angle, b.angle)));
    return candidates[0];
  }

  _tryBankCandidate(tank, mirrorX, mirrorY, wallX, wallY, targetX, targetY, out) {
    const dx = mirrorX - tank.x;
    const dy = mirrorY - tank.y;
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    let t;
    if (wallX !== null) {
      if (Math.abs(dx) < 0.001) return;
      t = (wallX - tank.x) / dx;
    } else {
      if (Math.abs(dy) < 0.001) return;
      t = (wallY - tank.y) / dy;
    }
    if (t <= 0 || t >= 1) return;
    const crossX = wallX !== null ? wallX : tank.x + dx * t;
    const crossY = wallY !== null ? wallY : tank.y + dy * t;
    if (crossX < LEFT + 4 || crossX > RIGHT - 4 || crossY < TOP + 4 || crossY > BOTTOM - 4) return;
    if (distance(tank.x, tank.y, crossX, crossY) < TANK_R + 14) return;
    if (!segmentClear(tank.x, tank.y, crossX, crossY, SHELL_R + 3)) return;
    if (!segmentClear(crossX, crossY, targetX, targetY, SHELL_R + 3)) return;
    out.push({
      angle: Math.atan2(dy, dx),
      crossX,
      crossY,
      length: distance(tank.x, tank.y, targetX, targetY),
    });
  }

  _steerAround(tank, targetX, targetY, probeDistance) {
    const base = Math.atan2(targetY - tank.y, targetX - tank.x);
    let best = null;
    let bestScore = Infinity;
    const offsets = [0, 0.38, -0.38, 0.76, -0.76, 1.15, -1.15, 1.55, -1.55, 2.0, -2.0, 2.6, -2.6, Math.PI];
    for (const offset of offsets) {
      const angle = base + offset;
      const dirX = Math.cos(angle);
      const dirY = Math.sin(angle);
      const probeX = clamp(tank.x + dirX * probeDistance, LEFT + TANK_R + 4, RIGHT - TANK_R - 4);
      const probeY = clamp(tank.y + dirY * probeDistance, TOP + TANK_R + 4, BOTTOM - TANK_R - 4);
      if (distance(probeX, probeY, tank.x + dirX * probeDistance, tank.y + dirY * probeDistance) > 4) continue;
      const blocked = pointBlocked(probeX, probeY, TANK_R + 3, false);
      if (blocked) continue;
      const clear = segmentClear(tank.x, tank.y, probeX, probeY, 7);
      const remaining = distance(probeX, probeY, targetX, targetY);
      const score = remaining + Math.abs(offset) * 20 + (clear ? 0 : 180);
      if (score < bestScore) {
        bestScore = score;
        best = { x: dirX, y: dirY };
      }
    }
    return best || { x: 0, y: 0 };
  }

  _tryAIFire(tank) {
    const strategy = AI_STRATEGY[tank.difficulty] || AI_STRATEGY.easy;
    const ai = tank.ai;
    if (!ai.fireWindow || tank.fireCooldown > 0) return;
    if (Math.abs(angleDelta(tank.angle, ai.aimAngle)) > strategy.turnTolerance) return;
    this._fireTank(tank);
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _render() {
    if (!this._ctx || !this._canvas) return;
    const ctx = this._ctx;
    fitArcadeCanvas(this._canvas, ctx, W, H);
    const time = this.gameTime;

    ctx.fillStyle = '#090713';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    if (this.shake > 0 && !this._reducedMotion) {
      const strength = this.shake * 16;
      ctx.translate(rand(-strength, strength), rand(-strength, strength));
    }

    // ── Border frame with hazard chevrons
    ctx.fillStyle = '#1a1433';
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.fillStyle = '#ffd23f';
    for (let x = 8; x < W - 28; x += 44) {
      ctx.fillRect(x, 7, 22, 11);
      ctx.fillStyle = '#090713';
      ctx.fillRect(x + 18, 7, 6, 11);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(x, H - 18, 22, 11);
      ctx.fillStyle = '#090713';
      ctx.fillRect(x + 18, H - 18, 6, 11);
      ctx.fillStyle = '#ffd23f';
    }
    ctx.fillStyle = '#ff6b6b';
    for (let y = TOP + 12; y < BOTTOM - 14; y += 44) {
      ctx.fillRect(9, y, 11, 22);
      ctx.fillRect(W - 20, y, 11, 22);
    }
    ctx.restore();

    // ── Arena floor
    const floor = ctx.createLinearGradient(0, 0, W, H);
    floor.addColorStop(0, '#1b1538');
    floor.addColorStop(0.55, '#12102a');
    floor.addColorStop(1, '#0c091c');
    ctx.fillStyle = floor;
    ctx.fillRect(LEFT, TOP, RIGHT - LEFT, BOTTOM - TOP);

    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, TOP, RIGHT - LEFT, BOTTOM - TOP);
    ctx.clip();
    ctx.strokeStyle = 'rgba(155, 140, 255, 0.085)';
    ctx.lineWidth = 1.5;
    for (let x = LEFT; x <= RIGHT; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, TOP);
      ctx.lineTo(x, BOTTOM);
      ctx.stroke();
    }
    for (let y = TOP; y <= BOTTOM; y += 48) {
      ctx.beginPath();
      ctx.moveTo(LEFT, y);
      ctx.lineTo(RIGHT, y);
      ctx.stroke();
    }
    // Faint centre ring under the battlefield
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.1)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 118, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 126, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Dark frame around the arena floor + crisp inner highlight.
    ctx.save();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 12;
    ctx.strokeRect(LEFT, TOP, RIGHT - LEFT, BOTTOM - TOP);
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(LEFT + 2.5, TOP + 2.5, RIGHT - LEFT - 5, BOTTOM - TOP - 5);
    ctx.restore();

    // ── Steel blocks
    for (const rect of BLOCKS) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 6;
      const steel = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
      steel.addColorStop(0, '#5a5678');
      steel.addColorStop(0.25, '#3f3b5c');
      steel.addColorStop(1, '#242039');
      ctx.fillStyle = steel;
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
      ctx.clip();
      // Hazard stripe band
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(rect.x, rect.y + rect.h / 2 - 8, rect.w, 16);
      ctx.fillStyle = '#15112a';
      for (let x = rect.x - 20; x < rect.x + rect.w + 20; x += 26) {
        ctx.beginPath();
        ctx.moveTo(x, rect.y + rect.h / 2 - 8);
        ctx.lineTo(x + 12, rect.y + rect.h / 2 - 8);
        ctx.lineTo(x + 2, rect.y + rect.h / 2 + 8);
        ctx.lineTo(x - 10, rect.y + rect.h / 2 + 8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.fillRect(rect.x, rect.y, rect.w, 5);
      ctx.restore();

      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#090713';
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
      ctx.stroke();

      // Rivets
      ctx.fillStyle = '#c9c4e6';
      for (const [rx, ry] of [
        [rect.x + 12, rect.y + 12],
        [rect.x + rect.w - 12, rect.y + 12],
        [rect.x + 12, rect.y + rect.h - 12],
        [rect.x + rect.w - 12, rect.y + rect.h - 12],
      ]) {
        ctx.beginPath();
        ctx.arc(rx, ry, 3, 0, TAU);
        ctx.fill();
      }
    }

    // ── Spawn marks
    for (const tank of this.tanks) {
      ctx.save();
      ctx.globalAlpha = 0.25;
      ctx.strokeStyle = tank.color;
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 7]);
      ctx.beginPath();
      ctx.arc(tank.x, tank.y, TANK_R + 14, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // ── Tanks
    for (const tank of this.tanks) {
      if (tank.alive) this._drawTank(ctx, tank, time);
      else this._drawWreck(ctx, tank);
    }

    // ── Shells
    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      const speed = Math.hypot(bullet.vx, bullet.vy) || 1;
      const trailX = bullet.x - (bullet.vx / speed) * 26;
      const trailY = bullet.y - (bullet.vy / speed) * 26;
      const trail = ctx.createLinearGradient(trailX, trailY, bullet.x, bullet.y);
      trail.addColorStop(0, 'rgba(255, 210, 63, 0)');
      trail.addColorStop(1, bullet.color);
      ctx.strokeStyle = trail;
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(trailX, trailY);
      ctx.lineTo(bullet.x, bullet.y);
      ctx.stroke();

      ctx.save();
      ctx.shadowColor = bullet.color;
      ctx.shadowBlur = 16;
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, bullet.r + 1, 0, TAU);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, bullet.r + 1, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = bullet.color;
      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, 2.4, 0, TAU);
      ctx.fill();
    }

    drawParticles(ctx, this.particles);

    // ── Countdown / round overlays
    if (this.state === 'countdown') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.46)';
      ctx.fillRect(0, 0, W, H);
      const count = Math.max(1, Math.ceil(this.roundTimer));
      const pulse = 1 + (1 - (this.roundTimer % 1)) * 0.12;
      ctx.save();
      ctx.translate(W / 2, H / 2 - 16);
      ctx.scale(pulse, pulse);
      drawOutlinedText(ctx, String(count), 0, 0, {
        size: 150,
        fill: '#ffd23f',
        stroke: '#090713',
        lineWidth: 18,
      });
      ctx.restore();
      drawOutlinedText(
        ctx,
        this.round > BASE_ROUNDS ? 'SUDDEN-DEATH ROUND · TREADS READY' : `ROUND ${this.round} · TREADS READY`,
        W / 2,
        H / 2 + 98,
        { size: 22, fill: '#fff9ee', lineWidth: 7 },
      );
    }

    if (this.state === 'roundOver') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.24)';
      ctx.fillRect(0, 0, W, H);
    }

    ctx.restore();
  }

  _drawWreck(ctx, tank) {
    ctx.save();
    ctx.translate(tank.x, tank.y);
    ctx.rotate(tank.angle + 0.35);
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#191428';
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-20, -15, 40, 30, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#322a48';
    ctx.fillRect(-4, -34, 8, 20);
    ctx.strokeRect(-4, -34, 8, 20);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.32;
    drawOutlinedText(ctx, tank.name, tank.x, tank.y + TANK_R + 26, {
      size: 13,
      fill: '#b8afd4',
      lineWidth: 4,
    });
    ctx.restore();
  }

  _drawTank(ctx, tank, time) {
    const x = tank.x;
    const y = tank.y;
    const rushing = Math.hypot(tank.vx, tank.vy) > 30;

    // Shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.beginPath();
    ctx.ellipse(x + 3, y + 8, TANK_R + 8, TANK_R * 0.78, 0, 0, TAU);
    ctx.fill();

    // Spawn / hit shield
    if (tank.invuln > 0) {
      const alpha = 0.35 + Math.sin(time * 18 + x) * 0.18;
      ctx.save();
      ctx.strokeStyle = `rgba(200, 247, 255, ${clampNumber(alpha, 0.1, 0.9)})`;
      ctx.lineWidth = 3.5;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(x, y, TANK_R + 13, time * 2.2, time * 2.2 + TAU);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tank.angle);

    // Tracks
    ctx.fillStyle = '#0d0a19';
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.roundRect(-22, side * 21 - 7, 44, 14, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      for (let t = -16; t <= 16; t += 8) ctx.fillRect(t, side * 21 - 4, 4, 8);
      ctx.fillStyle = '#0d0a19';
    }

    // Hull
    const hull = ctx.createLinearGradient(-22, -16, 22, 16);
    hull.addColorStop(0, tank.color);
    hull.addColorStop(0.55, tank.color);
    hull.addColorStop(1, '#1b1632');
    ctx.fillStyle = hull;
    ctx.beginPath();
    ctx.roundRect(-21, -16, 42, 32, 9);
    ctx.fill();
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#090713';
    ctx.stroke();

    // Armour plate + glowing vent
    ctx.fillStyle = 'rgba(9, 7, 19, 0.24)';
    ctx.beginPath();
    ctx.roundRect(-13, -10, 15, 20, 5);
    ctx.fill();
    ctx.fillStyle = rushing ? '#fff9ee' : 'rgba(255, 249, 238, 0.45)';
    ctx.fillRect(-18, -6, 4, 12);

    // Barrel
    ctx.fillStyle = '#211b38';
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(10, -5, 30, 10, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = tank.color;
    ctx.fillRect(30, -3.5, 8, 7);

    // Turret
    ctx.fillStyle = '#2d2648';
    ctx.beginPath();
    ctx.arc(0, 0, 12.5, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#090713';
    ctx.stroke();
    ctx.fillStyle = tank.color;
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();

    // Hearts above the tank
    const heartsY = y - TANK_R - 22;
    const total = START_HEARTS;
    const spacing = 17;
    const startX = x - ((total - 1) * spacing) / 2;
    for (let i = 0; i < total; i += 1) {
      drawHeart(ctx, startX + i * spacing, heartsY, 16, tank.hearts > i ? tank.color : '#403858', tank.hearts <= i);
    }

    // Name plate
    const nameY = y + TANK_R + 28;
    ctx.save();
    ctx.font = '900 14px "Arial Black", "Segoe UI", system-ui, sans-serif';
    const textWidth = ctx.measureText(tank.name).width;
    ctx.fillStyle = tank.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(x - textWidth / 2 - 9, nameY - 12, textWidth + 18, 23, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#090713';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tank.name, x, nameY);
    ctx.restore();
  }

  // ── HUD & HELPERS ────────────────────────────────────────────────────────

  _updateHud() {
    if (this._hudRound) {
      this._hudRound.textContent = this.round <= BASE_ROUNDS
        ? `Round ${this.round}/${BASE_ROUNDS}`
        : `Tiebreak ${this.round - BASE_ROUNDS}`;
    }
    if (this._hudAlive) {
      const alive = this.tanks.filter((tank) => tank.alive).length;
      this._hudAlive.textContent = this.state === 'roundOver' ? `${alive} left · arena locked` : `${alive} rolling`;
    }
  }

  _setBanner(text, tone = 'info', duration = 1.3) {
    if (!this._banner) return;
    this._banner.textContent = text;
    this._banner.dataset.tone = tone;
    this._banner.classList.add('is-visible');
    this._bannerHideAt = this.gameTime + Math.max(0.15, duration);
  }

  _hideBanner() {
    this._banner?.classList.remove('is-visible');
    this._bannerHideAt = 0;
  }

  _clearKeyboard() {
    this._keys.clear();
  }
}

function roomScoreAt(x, y, moveX, moveY) {
  const length = Math.hypot(moveX, moveY) || 1;
  const px = x + (moveX / length) * 90;
  const py = y + (moveY / length) * 90;
  const margin = Math.min(px - LEFT, RIGHT - px, py - TOP, BOTTOM - py);
  return margin / 200;
}
