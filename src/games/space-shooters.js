/**
 * Space Shooters — four-sector star dogfight for 2–4 players.
 *
 * Drag anywhere on the arena to fly your ship; cannons auto-aim and fire at
 * the nearest drone. Clear all drones in a sector to bank +2 for every
 * surviving pilot. Wrecked pilots sit out until the next sector, so dodging
 * red plasma and grabbing power-ups matters as much as raw firepower.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  damp,
  dampAngle,
  rand,
  distance,
  normalize,
  hexToRgba,
  fitArcadeCanvas,
  stagePoint,
  drawOutlinedText,
  drawHeart,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const ARENA = Object.freeze({ left: 22, top: 22, right: W - 22, bottom: H - 22 });
const SECTORS = 4;
const START_HEARTS = 3;
const MAX_SHIELDS = 2;
const SHIP_R = 15;
const SHIP_SPEED = 318;
const PLAYER_BULLET_SPEED = 580;
const ENEMY_BULLET_SPEED = 215;
const BASE_FIRE_INTERVAL = 0.235;
const RAPID_FIRE_INTERVAL = 0.11;
const TRIPLE_TIME = 10;
const RAPID_TIME = 8;
const COUNTDOWN = 2.2;
const SECTOR_OVER_DELAY = 2.15;
const CLEAR_BONUS = 2;

const SHIP_SPAWNS = Object.freeze({
  2: Object.freeze([
    Object.freeze({ x: 340, y: 478 }),
    Object.freeze({ x: 620, y: 478 }),
  ]),
  3: Object.freeze([
    Object.freeze({ x: 300, y: 492 }),
    Object.freeze({ x: 480, y: 505 }),
    Object.freeze({ x: 660, y: 492 }),
  ]),
  4: Object.freeze([
    Object.freeze({ x: 256, y: 474 }),
    Object.freeze({ x: 406, y: 506 }),
    Object.freeze({ x: 554, y: 506 }),
    Object.freeze({ x: 704, y: 474 }),
  ]),
});

const POWERUPS = Object.freeze({
  triple: { label: 'TRI-SHOT', short: '×3', color: '#ffd23f', duration: TRIPLE_TIME },
  rapid: { label: 'RAPID FIRE', short: '»', color: '#35e3c3', duration: RAPID_TIME },
  shield: { label: 'SHIELD', short: '+', color: '#6ee7ff', duration: 0 },
});

/** Explicit three-tier bot brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    thinkEvery: 0.44,
    speedScale: 0.82,
    dodgeChance: 0.32,
    dodgeRadius: 64,
    collectChance: 0.34,
    powerupRange: 300,
    aimError: 0.24,
    lead: 0,
    orbitBias: 0.2,
    enemyAvoid: 0.32,
    wanderChance: 0.36,
  },
  medium: {
    thinkEvery: 0.17,
    speedScale: 0.93,
    dodgeChance: 0.74,
    dodgeRadius: 98,
    collectChance: 0.78,
    powerupRange: 470,
    aimError: 0.1,
    lead: 0.45,
    orbitBias: 0.62,
    enemyAvoid: 0.72,
    wanderChance: 0.05,
  },
  hard: {
    thinkEvery: 0.07,
    speedScale: 1,
    dodgeChance: 0.97,
    dodgeRadius: 138,
    collectChance: 1,
    powerupRange: 640,
    aimError: 0.022,
    lead: 1,
    orbitBias: 0.92,
    enemyAvoid: 1,
    wanderChance: 0,
  },
});

function rotateVector(x, y, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function clampToArena(entity, pad = 0) {
  const minX = ARENA.left + pad;
  const maxX = ARENA.right - pad;
  const minY = ARENA.top + pad;
  const maxY = ARENA.bottom - pad;
  if (entity.x < minX) { entity.x = minX; if (entity.vx < 0) entity.vx = 0; }
  if (entity.x > maxX) { entity.x = maxX; if (entity.vx > 0) entity.vx = 0; }
  if (entity.y < minY) { entity.y = minY; if (entity.vy < 0) entity.vy = 0; }
  if (entity.y > maxY) { entity.y = maxY; if (entity.vy > 0) entity.vy = 0; }
}

function roundedArenaPath(ctx, pad = 0) {
  ctx.beginPath();
  ctx.roundRect(
    ARENA.left + pad,
    ARENA.top + pad,
    ARENA.right - ARENA.left - pad * 2,
    ARENA.bottom - ARENA.top - pad * 2,
    18,
  );
}

function sectorPlan(sector) {
  return {
    total: 7 + sector * 2,
    spawnEvery: Math.max(0.46, 0.94 - sector * 0.075),
    speedScale: 1 + (sector - 1) * 0.07,
    fireEvery: Math.max(0.92, 1.95 - sector * 0.2),
  };
}

export class SpaceShootersGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.kills = new Map();
    this.powerupCounts = new Map();
    this.ships = [];
    this.drones = [];
    this.bullets = [];
    this.hostileShots = [];
    this.powerups = [];
    this.particles = [];
    this.stars = [];
    this.sector = 1;
    this.sectorsPlayed = 0;
    this.sectorHistory = [];
    this.state = 'idle';
    this.roundTimer = 0;
    this.gameTime = 0;
    this.shake = 0;
    this.spawned = 0;
    this.sectorPlan = sectorPlan(1);
    this.spawnTimer = 0;
    this.dropMeter = 0;
    this._ended = false;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._humanIndex = new Map();
    this._pointerOwners = new Map();
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._banner = null;
    this._bannerHideAt = 0;
    this._hudSector = null;
    this._hudHostiles = null;
    this._reducedMotion = false;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this.kills = new Map(this.players.map((player) => [player.id, 0]));
    this.powerupCounts = new Map(this.players.map((player) => [player.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const stars = [];
    for (let i = 0; i < 96; i += 1) {
      stars.push({
        x: rand(ARENA.left, ARENA.right),
        y: rand(ARENA.top, ARENA.bottom),
        depth: rand(0.25, 1),
        size: rand(0.7, 2.2),
        phase: rand(0, TAU),
        tone: Math.random() < 0.25 ? '#9fd8ff' : (Math.random() < 0.5 ? '#fff4d6' : '#cdb8ff'),
      });
    }
    this.stars = stars;

    const humans = this.players.filter((player) => !player.isAI);
    this._humanIndex = new Map(humans.map((player, index) => [player.id, index]));

    this.container.innerHTML = `
      <section class="arcade-game arcade-game--direct space-game" data-space-root>
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">STAR DOGFIGHT · FOUR SECTORS</span>
            <p class="arcade-subtitle">Drag to fly. Your cannons auto-aim at the nearest drone. Clear the sector, grab power-ups, stay alive.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-hud-sector>Sector 1/${SECTORS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-hud-hostiles>Hostiles 0</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" data-canvas
            aria-label="Star dogfight arena. Drag on the canvas to steer your ship; guns fire automatically at the nearest enemy drone."></canvas>
          <div class="arcade-banner" data-banner aria-live="polite"></div>
          <span class="arcade-corner-tag">CLEAR +${CLEAR_BONUS}</span>
        </div>
        <p class="arcade-legend arcade-legend--solo">
          <strong>Touch:</strong> drag anywhere on the arena to fly your ship (one finger per pilot).
          <span class="arcade-legend-keys"><strong>Keyboard:</strong> P1 arrows · P2 WASD · P3 IJKL · P4 numpad.</span>
        </p>
      </section>
    `;

    this._root = this.container.querySelector('[data-space-root]');
    this._canvas = this.container.querySelector('[data-canvas]');
    this._ctx = this._canvas.getContext('2d');
    this._banner = this.container.querySelector('[data-banner]');
    this._hudSector = this.container.querySelector('[data-hud-sector]');
    this._hudHostiles = this.container.querySelector('[data-hud-hostiles]');

    this.listen(window, 'keydown', (event) => this._onKeyDown(event));
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._clearKeyboard());
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());

    this.listen(this._canvas, 'pointerdown', (event) => this._onPointerDown(event));
    this.listen(this._canvas, 'pointermove', (event) => this._onPointerMove(event));
    this.listen(this._canvas, 'pointerup', (event) => this._onPointerEnd(event));
    this.listen(this._canvas, 'pointercancel', (event) => this._onPointerEnd(event));
    this.listen(this._canvas, 'lostpointercapture', (event) => this._onPointerEnd(event));
  }

  onStart() {
    this._beginSector(1);
    this._scheduleFrame();
  }

  onPause() {
    this._root?.classList.add('is-paused');
    this._clearKeyboard();
    this._clearPointers();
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
    this._clearPointers();
    this._root = null;
    this._canvas = null;
    this._ctx = null;
    this._banner = null;
    this._hudSector = null;
    this._hudHostiles = null;
    this._humanIndex.clear();
    this.ships = [];
    this.drones = [];
    this.bullets = [];
    this.hostileShots = [];
    this.powerups = [];
    this.particles = [];
    this.stars = [];
  }

  // ── POINTER + KEYBOARD INPUT ──────────────────────────────────────────────

  _canvasPoint(event) {
    return stagePoint(event, this._canvas, W, H);
  }

  _onPointerDown(event) {
    if (this.state !== 'playing') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const point = this._canvasPoint(event);
    const humanShips = this.ships.filter((ship) => !ship.isAI && ship.alive);
    if (humanShips.length === 0) return;

    let ship = null;
    const free = humanShips.filter((entry) => entry.pointerId === null);
    if (free.length > 0) {
      ship = free.reduce((best, entry) => (
        !best || distance(point.x, point.y, entry.x, entry.y) < distance(point.x, point.y, best.x, best.y)
          ? entry
          : best
      ), null);
    }
    if (!ship) return;

    ship.pointerId = event.pointerId;
    ship.hasTarget = true;
    ship.targetX = clampNumber(point.x, ARENA.left + SHIP_R, ARENA.right - SHIP_R);
    ship.targetY = clampNumber(point.y, ARENA.top + SHIP_R, ARENA.bottom - SHIP_R);
    this._pointerOwners.set(event.pointerId, ship.id);
    try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
  }

  _onPointerMove(event) {
    if (!this._pointerOwners.has(event.pointerId)) return;
    event.preventDefault();
    const ship = this.ships.find((entry) => entry.id === this._pointerOwners.get(event.pointerId));
    if (!ship) return;
    const point = this._canvasPoint(event);
    ship.targetX = clampNumber(point.x, ARENA.left + SHIP_R, ARENA.right - SHIP_R);
    ship.targetY = clampNumber(point.y, ARENA.top + SHIP_R, ARENA.bottom - SHIP_R);
  }

  _onPointerEnd(event) {
    if (!this._pointerOwners.has(event.pointerId)) return;
    const shipId = this._pointerOwners.get(event.pointerId);
    this._pointerOwners.delete(event.pointerId);
    const ship = this.ships.find((entry) => entry.id === shipId);
    if (ship && ship.pointerId === event.pointerId) {
      ship.pointerId = null;
      ship.hasTarget = false;
    }
    try { this._canvas?.releasePointerCapture(event.pointerId); } catch (error) { /* already released */ }
  }

  _clearPointers() {
    for (const ship of this.ships) {
      ship.pointerId = null;
      ship.hasTarget = false;
    }
    for (const pointerId of this._pointerOwners.keys()) {
      try { this._canvas?.releasePointerCapture(pointerId); } catch (error) { /* optional */ }
    }
    this._pointerOwners.clear();
  }

  _onKeyDown(event) {
    if (isEditableTarget(event.target)) return;
    const humans = this.players.filter((player) => !player.isAI);
    const active = new Set();
    humans.forEach((player, index) => {
      const layout = KEY_LAYOUTS[index];
      if (!layout) return;
      for (const code of [...layout.up, ...layout.down, ...layout.left, ...layout.right]) active.add(code);
    });
    if (active.has(event.code)) {
      event.preventDefault();
      this._keys.add(event.code);
    }
  }

  _clearKeyboard() {
    this._keys.clear();
  }

  // ── SECTOR FLOW ───────────────────────────────────────────────────────────

  _beginSector(sectorNumber) {
    this.sector = sectorNumber;
    this.state = 'countdown';
    this.roundTimer = COUNTDOWN;
    this.sectorPlan = sectorPlan(sectorNumber);
    this.spawned = 0;
    this.spawnTimer = 0.55;
    this.dropMeter = 1;
    this.drones = [];
    this.bullets = [];
    this.hostileShots = [];
    this.powerups = [];
    this.particles = [];
    this.shake = 0;
    this._clearKeyboard();
    this._clearPointers();
    this._hideBanner();

    const spawns = SHIP_SPAWNS[this.players.length] || SHIP_SPAWNS[4];
    this.ships = this.players.map((player, index) => {
      const spawn = spawns[index];
      const centerX = (ARENA.left + ARENA.right) / 2;
      const homeX = clampNumber(centerX + (index - (this.players.length - 1) / 2) * 112, ARENA.left + 70, ARENA.right - 70);
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        index,
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        r: SHIP_R,
        facing: -Math.PI / 2,
        aimAngle: -Math.PI / 2,
        hearts: START_HEARTS,
        shield: 0,
        invuln: 2.1,
        alive: true,
        triple: 0,
        rapid: 0,
        fireCooldown: 0.35 + index * 0.04,
        hasTarget: false,
        targetX: spawn.x,
        targetY: spawn.y,
        pointerId: null,
        homeX,
        homeY: 462 + (index % 2) * 28,
        orbitDir: index % 2 === 0 ? 1 : -1,
        wobble: rand(0, TAU),
        ai: {
          timer: rand(0.05, 0.25),
          goalX: homeX,
          goalY: 462,
          powerupRef: null,
          mode: 'patrol',
        },
      };
    });
    this._updateHud();
  }

  _endSector(cleared) {
    if (this.state !== 'playing') return;
    this.state = 'sectorOver';
    this.roundTimer = SECTOR_OVER_DELAY;
    this.sectorsPlayed += 1;
    this.hostileShots = [];
    this._clearPointers();
    this._clearKeyboard();

    const survivors = this.ships.filter((ship) => ship.alive);
    const awards = [];
    if (cleared && survivors.length > 0) {
      for (const ship of survivors) {
        this._addScore(ship.id, CLEAR_BONUS);
        awards.push({ id: ship.id, points: CLEAR_BONUS, reason: 'sectorClear' });
      }
      this._setBanner(
        survivors.length === 1
          ? `${survivors[0].name} clears Sector ${this.sector}! +${CLEAR_BONUS}`
          : `Sector ${this.sector} cleared! Survivors +${CLEAR_BONUS} each`,
        'win',
        SECTOR_OVER_DELAY - 0.25,
      );
    } else {
      this._setBanner(`Squad wiped! Sector ${this.sector} falls silent.`, 'danger', SECTOR_OVER_DELAY - 0.25);
    }

    this.sectorHistory.push({
      sector: this.sector,
      cleared: Boolean(cleared && survivors.length > 0),
      dronesSpawned: this.spawned,
      survivors: survivors.map((ship) => ship.id),
      awards,
    });
    this._updateHud();
  }

  _advanceAfterSector() {
    if (this.sector < SECTORS) {
      this._beginSector(this.sector + 1);
      return;
    }
    this._finishGame();
  }

  _addScore(playerId, points) {
    const next = (this.scores.get(playerId) || 0) + points;
    this.scores.set(playerId, next);
    this.emitScoreUpdate(playerId, next);
  }

  _finishGame() {
    if (this._ended) return;
    this.state = 'finished';
    this._ended = true;
    this._clearPointers();
    this._hideBanner();
    const topScore = Math.max(0, ...this.players.map((player) => this.scores.get(player.id) || 0));
    const totals = this.players.map((player) => ({
      ...player,
      score: this.scores.get(player.id) || 0,
    }));
    const winnerIds = topScore > 0
      ? this.players
        .filter((player) => (this.scores.get(player.id) || 0) === topScore)
        .map((player) => player.id)
      : [];
    const winners = totals.filter((player) => winnerIds.includes(player.id));
    const names = winners.map((player) => player.name).join(' & ');
    this.emitGameOver({
      gameId: this.config?.gameId,
      players: totals,
      winnerIds,
      rounds: this.sectorsPlayed,
      summary: winners.length
        ? `${names} ruled the star lanes across ${SECTORS} sectors.`
        : 'The drone swarm took the whole squadron.',
      meta: {
        sectorHistory: this.sectorHistory,
        kills: Object.fromEntries(this.kills),
        powerups: Object.fromEntries(this.powerupCounts),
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
        for (const ship of this.ships) ship.invuln = Math.max(ship.invuln, 1.1);
        this._setBanner(`SECTOR ${this.sector} — ENGAGE!`, 'go', 0.95);
      }
    } else if (this.state === 'playing') {
      this._stepPlaying(dt);
    } else if (this.state === 'sectorOver') {
      this.roundTimer -= dt;
      for (const drone of this.drones) {
        drone.wobble += dt * 4;
        drone.x += drone.vx * dt * 0.2;
        drone.y += drone.vy * dt * 0.2;
      }
      if (this.roundTimer <= 0) this._advanceAfterSector();
    }

    stepParticles(this.particles, dt, 2.2);
  }

  _stepPlaying(dt) {
    this._updateSpawning(dt);
    this._updateShips(dt);
    if (this.state !== 'playing') return;
    this._updateDrones(dt);
    this._updateBullets(dt);
    if (this.state !== 'playing') return;
    this._updateHostileShots(dt);
    if (this.state !== 'playing') return;
    this._updatePowerups(dt);
    this._resolveRamCollisions();

    if (this.spawned >= this.sectorPlan.total && this.drones.length === 0) {
      this._endSector(true);
    }
  }

  // ── SPAWNING ──────────────────────────────────────────────────────────────

  _updateSpawning(dt) {
    if (this.spawned >= this.sectorPlan.total) return;
    if (this.drones.length >= 9) return;
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    this.spawnTimer = this.sectorPlan.spawnEvery * rand(0.8, 1.2);
    this._spawnDrone();
  }

  _spawnDrone() {
    const plan = this.sectorPlan;
    const roll = Math.random();
    let kind = 'scout';
    if (this.sector === 1) {
      if (this.spawned >= 3 && roll > 0.58) kind = 'fighter';
      if (this.spawned >= 6 && roll > 0.88) kind = 'bomber';
    } else if (this.sector === 2) {
      if (roll > 0.52) kind = 'fighter';
      if (roll > 0.86) kind = 'bomber';
    } else if (this.sector === 3) {
      if (roll > 0.36) kind = 'fighter';
      if (roll > 0.74) kind = 'bomber';
    } else {
      if (roll > 0.28) kind = 'fighter';
      if (roll > 0.66) kind = 'bomber';
    }

    const edgeRoll = Math.random();
    let x;
    let y;
    if (edgeRoll < 0.58 || kind === 'bomber') {
      x = rand(ARENA.left + 54, ARENA.right - 54);
      y = ARENA.top + 42;
    } else if (edgeRoll < 0.79) {
      x = ARENA.left + 42;
      y = rand(ARENA.top + 50, ARENA.top + 280);
    } else {
      x = ARENA.right - 42;
      y = rand(ARENA.top + 50, ARENA.top + 280);
    }

    const specs = {
      scout: { hp: 1, r: 13, color: '#ff9f43', speed: 152, points: 1 },
      fighter: { hp: 2, r: 16, color: '#c084fc', speed: 104, points: 1 },
      bomber: { hp: 3, r: 22, color: '#ff6b6b', speed: 64, points: 1 },
    };
    const spec = specs[kind];
    const driftX = (ARENA.left + ARENA.right) / 2 - x;
    const driftY = 300 - y;
    const norm = Math.hypot(driftX, driftY) || 1;

    this.drones.push({
      id: `d${this.spawned + 1}`,
      kind,
      x,
      y,
      vx: (driftX / norm) * spec.speed * 0.45,
      vy: (driftY / norm) * spec.speed * 0.45,
      r: spec.r,
      hp: spec.hp,
      maxHp: spec.hp,
      color: spec.color,
      speed: spec.speed * plan.speedScale,
      fireCooldown: rand(0.9, 1.9),
      age: 0,
      wobble: rand(0, TAU),
      strafeDir: Math.random() < 0.5 ? -1 : 1,
      alive: true,
    });
    this.spawned += 1;
    this._updateHud();
  }

  // ── SHIPS ─────────────────────────────────────────────────────────────────

  _updateShips(dt) {
    const humans = this.players.filter((player) => !player.isAI);

    for (const ship of this.ships) {
      if (!ship.alive) continue;
      ship.invuln = Math.max(0, ship.invuln - dt);
      ship.triple = Math.max(0, ship.triple - dt);
      ship.rapid = Math.max(0, ship.rapid - dt);
      ship.fireCooldown = Math.max(0, ship.fireCooldown - dt);
      ship.wobble += dt * 5;

      const strategy = ship.isAI
        ? (AI_STRATEGY[ship.difficulty] || AI_STRATEGY.easy)
        : null;
      const maxSpeed = SHIP_SPEED * (strategy ? strategy.speedScale : 1);
      let desiredX = 0;
      let desiredY = 0;

      if (strategy) {
        this._thinkAI(ship, dt, strategy);
        const toGoal = normalize(ship.ai.goalX - ship.x, ship.ai.goalY - ship.y);
        const distToGoal = distance(ship.x, ship.y, ship.ai.goalX, ship.ai.goalY);
        if (distToGoal > 8) {
          const ease = Math.min(1, distToGoal / 46);
          desiredX = toGoal.x * maxSpeed * ease;
          desiredY = toGoal.y * maxSpeed * ease;
        }
      } else {
        const humanIndex = this._humanIndex.get(ship.id) || 0;
        const keyVector = readKeyVector(this._keys, KEY_LAYOUTS[humanIndex]);
        const keyLength = Math.hypot(keyVector.x, keyVector.y);
        if (keyLength > 0.08) {
          desiredX = (keyVector.x / Math.max(1, keyLength)) * maxSpeed;
          desiredY = (keyVector.y / Math.max(1, keyLength)) * maxSpeed;
        } else if (ship.hasTarget) {
          const dx = ship.targetX - ship.x;
          const dy = ship.targetY - ship.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 3) {
            const speed = Math.min(maxSpeed, dist * 7.5);
            desiredX = (dx / dist) * speed;
            desiredY = (dy / dist) * speed;
          }
        }
      }

      const response = ship.isAI ? 9 : 12.5;
      ship.vx = damp(ship.vx, desiredX, response, dt);
      ship.vy = damp(ship.vy, desiredY, response, dt);
      ship.x += ship.vx * dt;
      ship.y += ship.vy * dt;
      clampToArena(ship, ship.r + 5);

      const speed = Math.hypot(ship.vx, ship.vy);
      if (speed > 18) {
        ship.facing = dampAngle(ship.facing, Math.atan2(ship.vy, ship.vx), 12, dt);
      } else {
        ship.facing = dampAngle(ship.facing, ship.aimAngle, 5, dt);
      }

      if (ship.fireCooldown <= 0) this._fireShip(ship, strategy);
    }

    // Keep humans array referenced for parity when there are none (spectator guard).
    void humans;
  }

  _fireShip(ship, strategy = null) {
    let target = null;
    let bestDist = Infinity;
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      const d = distance(ship.x, ship.y, drone.x, drone.y);
      if (d < bestDist) {
        bestDist = d;
        target = drone;
      }
    }
    if (!target) {
      ship.fireCooldown = 0.08;
      return;
    }

    const travel = bestDist / PLAYER_BULLET_SPEED;
    const lead = strategy ? strategy.lead : 0;
    const aimX = target.x + target.vx * travel * lead;
    const aimY = target.y + target.vy * travel * lead;
    let angle = Math.atan2(aimY - ship.y, aimX - ship.x);
    if (strategy && strategy.aimError > 0) {
      const noisy = rotateVector(Math.cos(angle), Math.sin(angle), rand(-strategy.aimError, strategy.aimError));
      angle = Math.atan2(noisy.y, noisy.x);
    }
    ship.aimAngle = angle;
    ship.fireCooldown = ship.rapid > 0 ? RAPID_FIRE_INTERVAL : BASE_FIRE_INTERVAL;

    const offsets = ship.triple > 0 ? [-0.17, 0, 0.17] : [0];
    for (const offset of offsets) {
      const shotAngle = angle + offset;
      const cos = Math.cos(shotAngle);
      const sin = Math.sin(shotAngle);
      this.bullets.push({
        x: ship.x + cos * (SHIP_R + 6),
        y: ship.y + sin * (SHIP_R + 6),
        vx: cos * PLAYER_BULLET_SPEED + ship.vx * 0.22,
        vy: sin * PLAYER_BULLET_SPEED + ship.vy * 0.22,
        r: 4,
        color: ship.color,
        ownerId: ship.id,
        age: 0,
        alive: true,
      });
    }
    if (!this._reducedMotion) {
      spawnBurst(this.particles, ship.x + Math.cos(angle) * 22, ship.y + Math.sin(angle) * 22, ship.color, 2, {
        speed: 70,
        life: 0.2,
        size: 2.6,
        angle,
        spread: 0.7,
      });
    }
  }

  // ── DRONES ────────────────────────────────────────────────────────────────

  _nearestShip(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const ship of this.ships) {
      if (!ship.alive) continue;
      const d = distance(x, y, ship.x, ship.y);
      if (d < bestDist) {
        bestDist = d;
        best = ship;
      }
    }
    return best;
  }

  _updateDrones(dt) {
    const plan = this.sectorPlan;
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      drone.age += dt;
      drone.wobble += dt * 5;
      drone.fireCooldown = Math.max(0, drone.fireCooldown - dt);
      const target = this._nearestShip(drone.x, drone.y);
      if (!target) continue;
      const toTarget = normalize(target.x - drone.x, target.y - drone.y);
      const dist = distance(drone.x, drone.y, target.x, target.y);
      let desiredX = 0;
      let desiredY = 0;

      if (drone.kind === 'scout') {
        const weave = Math.sin(drone.age * 4.2 + drone.wobble) * 42;
        desiredX = toTarget.x * drone.speed - toTarget.y * weave;
        desiredY = toTarget.y * drone.speed + toTarget.x * weave;
      } else if (drone.kind === 'fighter') {
        const orbitRadius = 168;
        const radial = normalize(drone.x - target.x, drone.y - target.y);
        const side = { x: -radial.y * drone.strafeDir, y: radial.x * drone.strafeDir };
        if (dist > orbitRadius + 45) {
          desiredX = toTarget.x * drone.speed + side.x * drone.speed * 0.32;
          desiredY = toTarget.y * drone.speed + side.y * drone.speed * 0.32;
        } else if (dist < orbitRadius - 45) {
          desiredX = -toTarget.x * drone.speed + side.x * drone.speed * 0.55;
          desiredY = -toTarget.y * drone.speed + side.y * drone.speed * 0.55;
        } else {
          desiredX = side.x * drone.speed + toTarget.x * drone.speed * 0.12;
          desiredY = side.y * drone.speed + toTarget.y * drone.speed * 0.12;
        }
        if (drone.fireCooldown <= 0 && dist < 470) {
          this._droneShoot(drone, target, 1, 0.2, plan);
        }
      } else {
        // Bomber: slow advance then hold mid-range and lob spread shots.
        const holdDistance = 225;
        const side = { x: -toTarget.y * drone.strafeDir, y: toTarget.x * drone.strafeDir };
        if (dist > holdDistance + 40) {
          desiredX = toTarget.x * drone.speed;
          desiredY = toTarget.y * drone.speed;
        } else if (dist < holdDistance - 55) {
          desiredX = -toTarget.x * drone.speed * 0.7 + side.x * drone.speed * 0.3;
          desiredY = -toTarget.y * drone.speed * 0.7 + side.y * drone.speed * 0.3;
        } else {
          desiredX = side.x * drone.speed * 0.62;
          desiredY = side.y * drone.speed * 0.62;
        }
        if (drone.fireCooldown <= 0 && dist < 500) {
          this._droneShoot(drone, target, 3, 0.23, plan);
        }
      }

      if (distance(drone.x, drone.y, ARENA.left + 60, ARENA.top + 60) > 0 && drone.x < ARENA.left + 46) {
        desiredX += drone.speed * 0.8;
      }
      if (drone.x > ARENA.right - 46) desiredX -= drone.speed * 0.8;
      if (drone.y < ARENA.top + 46) desiredY += drone.speed * 0.8;
      if (drone.y > ARENA.bottom - 60) desiredY -= drone.speed * 0.8;

      drone.vx = damp(drone.vx, desiredX, 3.4, dt);
      drone.vy = damp(drone.vy, desiredY, 3.4, dt);
      drone.x += drone.vx * dt;
      drone.y += drone.vy * dt;
      clampToArena(drone, drone.r + 2);
    }

    // Mild separation so a pack of drones stays readable.
    for (let i = 0; i < this.drones.length; i += 1) {
      const a = this.drones[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.drones.length; j += 1) {
        const b = this.drones[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        const min = a.r + b.r + 4;
        if (d >= min || d < 0.001) continue;
        const push = (min - d) * 0.5;
        const nx = dx / d;
        const ny = dy / d;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
      }
    }
  }

  _droneShoot(drone, target, count, spread, plan) {
    const travel = distance(drone.x, drone.y, target.x, target.y) / ENEMY_BULLET_SPEED;
    const lead = drone.kind === 'bomber' ? 0.12 : 0.35;
    const aimX = target.x + target.vx * travel * lead;
    const aimY = target.y + target.vy * travel * lead;
    const baseAngle = Math.atan2(aimY - drone.y, aimX - drone.x);
    const offsets = count === 1 ? [0] : [-spread, 0, spread];
    for (const offset of offsets) {
      const angle = baseAngle + offset;
      this.hostileShots.push({
        x: drone.x + Math.cos(angle) * (drone.r + 4),
        y: drone.y + Math.sin(angle) * (drone.r + 4),
        vx: Math.cos(angle) * ENEMY_BULLET_SPEED * (0.9 + this.sector * 0.035),
        vy: Math.sin(angle) * ENEMY_BULLET_SPEED * (0.9 + this.sector * 0.035),
        r: drone.kind === 'bomber' ? 7 : 6,
        color: '#ff5d8f',
        age: 0,
      });
    }
    drone.fireCooldown = plan.fireEvery * (drone.kind === 'bomber' ? 1.28 : 1) * rand(0.86, 1.18);
  }

  // ── PROJECTILES ───────────────────────────────────────────────────────────

  _updateBullets(dt) {
    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      bullet.age += dt;
      bullet.x += bullet.vx * dt;
      bullet.y += bullet.vy * dt;
      if (bullet.age > 1.7
        || bullet.x < ARENA.left - 10 || bullet.x > ARENA.right + 10
        || bullet.y < ARENA.top - 10 || bullet.y > ARENA.bottom + 10) {
        bullet.alive = false;
        continue;
      }
      for (const drone of this.drones) {
        if (!drone.alive) continue;
        if (distance(bullet.x, bullet.y, drone.x, drone.y) > bullet.r + drone.r) continue;
        bullet.alive = false;
        this._damageDrone(drone, 1, bullet.ownerId);
        if (this.state !== 'playing') return;
        break;
      }
    }
    this.bullets = this.bullets.filter((bullet) => bullet.alive);
  }

  _damageDrone(drone, amount, ownerId) {
    if (!drone.alive) return;
    drone.hp -= amount;
    spawnBurst(this.particles, drone.x, drone.y, drone.color, 4, { speed: 115, life: 0.25, size: 2.8 });
    if (drone.hp > 0) return;
    drone.alive = false;
    this.drones = this.drones.filter((entry) => entry !== drone);
    spawnBurst(this.particles, drone.x, drone.y, drone.color, 16, { speed: 230, life: 0.5, size: 4 });
    spawnBurst(this.particles, drone.x, drone.y, '#fff9ee', 7, { speed: 150, life: 0.32, size: 3 });
    this.shake = Math.max(this.shake, 0.18);

    const owner = ownerId ? this.players.find((player) => player.id === ownerId) : null;
    if (owner) {
      this.kills.set(owner.id, (this.kills.get(owner.id) || 0) + 1);
      this._addScore(owner.id, 1);
    }

    this.dropMeter += 1;
    if ((this.dropMeter >= 4 || Math.random() < 0.18) && this.powerups.length < 3) {
      this.dropMeter = 0;
      this._spawnPowerup(drone.x, drone.y);
    }
    this._updateHud();
  }

  _updateHostileShots(dt) {
    for (const shot of this.hostileShots) {
      shot.age += dt;
      shot.x += shot.vx * dt;
      shot.y += shot.vy * dt;
      if (shot.x < ARENA.left - 18 || shot.x > ARENA.right + 18
        || shot.y < ARENA.top - 18 || shot.y > ARENA.bottom + 18) {
        shot.alive = false;
        continue;
      }
      for (const ship of this.ships) {
        if (!ship.alive) continue;
        if (distance(shot.x, shot.y, ship.x, ship.y) > shot.r + ship.r) continue;
        shot.alive = false;
        spawnBurst(this.particles, shot.x, shot.y, '#ffb3c6', 6, { speed: 130, life: 0.26, size: 3 });
        this._hitShip(ship, 'plasma');
        if (this.state !== 'playing') return;
        break;
      }
    }
    this.hostileShots = this.hostileShots.filter((shot) => shot.alive !== false);
  }

  _resolveRamCollisions() {
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      for (const ship of this.ships) {
        if (!ship.alive) continue;
        const dx = ship.x - drone.x;
        const dy = ship.y - drone.y;
        const d = Math.hypot(dx, dy);
        if (d >= drone.r + ship.r - 2) continue;
        const nx = d > 0.001 ? dx / d : 0;
        const ny = d > 0.001 ? dy / d : 1;
        this._hitShip(ship, 'ram');
        if (drone.kind === 'scout') {
          this._destroyDroneNoScore(drone);
          break;
        }
        drone.x -= nx * 26;
        drone.y -= ny * 26;
        drone.vx -= nx * 150;
        drone.vy -= ny * 150;
        if (this.state !== 'playing') return;
      }
    }
  }

  _destroyDroneNoScore(drone) {
    if (!drone.alive) return;
    drone.alive = false;
    this.drones = this.drones.filter((entry) => entry !== drone);
    spawnBurst(this.particles, drone.x, drone.y, drone.color, 14, { speed: 210, life: 0.45, size: 3.8 });
    spawnBurst(this.particles, drone.x, drone.y, '#fff9ee', 6, { speed: 130, life: 0.3, size: 2.8 });
    this._updateHud();
  }

  _hitShip(ship, source) {
    if (!ship.alive || ship.invuln > 0) return;
    if (ship.shield > 0) {
      ship.shield -= 1;
      ship.invuln = 0.85;
      spawnBurst(this.particles, ship.x, ship.y, '#6ee7ff', 14, { speed: 210, life: 0.45, size: 4 });
      this._setBanner(`${ship.name}'s shield absorbed the hit!`, 'info', 0.85);
      return;
    }

    ship.hearts -= 1;
    ship.invuln = 1.55;
    this.shake = Math.max(this.shake, 0.3);
    spawnBurst(this.particles, ship.x, ship.y, ship.color, 12, { speed: 210, life: 0.42, size: 3.8 });
    spawnBurst(this.particles, ship.x, ship.y, '#fff9ee', 6, { speed: 130, life: 0.3, size: 2.8 });

    if (ship.hearts <= 0) {
      ship.alive = false;
      this._clearShipPointer(ship);
      spawnBurst(this.particles, ship.x, ship.y, ship.color, 26, { speed: 300, life: 0.68, size: 4.8 });
      spawnBurst(this.particles, ship.x, ship.y, '#ffb347', 16, { speed: 200, life: 0.5, size: 4 });
      this._setBanner(`${ship.name} is down until next sector!`, 'danger', 1.15);
      if (this.ships.every((entry) => !entry.alive)) this._endSector(false);
      return;
    }
    const remaining = ship.hearts;
    const note = source === 'ram' ? 'rammed' : 'hit';
    this._setBanner(`${ship.name} ${note}! ${remaining} ${remaining === 1 ? 'hull' : 'hulls'} left`, 'danger', 0.85);
  }

  _clearShipPointer(ship) {
    if (ship.pointerId !== null) {
      this._pointerOwners.delete(ship.pointerId);
      ship.pointerId = null;
    }
    ship.hasTarget = false;
  }

  // ── POWER-UPS ─────────────────────────────────────────────────────────────

  _spawnPowerup(x, y) {
    const roll = Math.random();
    const type = roll < 0.36 ? 'triple' : (roll < 0.7 ? 'rapid' : 'shield');
    const spec = POWERUPS[type];
    this.powerups.push({
      type,
      x: clampNumber(x + rand(-24, 24), ARENA.left + 30, ARENA.right - 30),
      y: clampNumber(y + rand(-24, 24), ARENA.top + 30, ARENA.bottom - 30),
      vx: rand(-24, 24),
      vy: rand(-18, 18),
      age: 0,
      life: 9,
      r: 15,
      color: spec.color,
    });
  }

  _updatePowerups(dt) {
    for (const powerup of this.powerups) {
      powerup.age += dt;
      powerup.life -= dt;
      powerup.x += powerup.vx * dt;
      powerup.y += powerup.vy * dt;
      if (powerup.x < ARENA.left + 26 || powerup.x > ARENA.right - 26) powerup.vx *= -1;
      if (powerup.y < ARENA.top + 26 || powerup.y > ARENA.bottom - 26) powerup.vy *= -1;
      powerup.x = clampNumber(powerup.x, ARENA.left + 24, ARENA.right - 24);
      powerup.y = clampNumber(powerup.y, ARENA.top + 24, ARENA.bottom - 24);
      if (powerup.life <= 0) continue;

      for (const ship of this.ships) {
        if (!ship.alive) continue;
        if (distance(powerup.x, powerup.y, ship.x, ship.y) > powerup.r + ship.r + 5) continue;
        this._collectPowerup(ship, powerup);
        break;
      }
    }
    this.powerups = this.powerups.filter((powerup) => powerup.life > 0);
  }

  _collectPowerup(ship, powerup) {
    powerup.life = -1;
    const spec = POWERUPS[powerup.type];
    if (powerup.type === 'triple') ship.triple = Math.max(ship.triple, spec.duration);
    else if (powerup.type === 'rapid') ship.rapid = Math.max(ship.rapid, spec.duration);
    else ship.shield = Math.min(MAX_SHIELDS, ship.shield + 1);
    if (ship.ai) ship.ai.powerupRef = null;
    this.powerupCounts.set(ship.id, (this.powerupCounts.get(ship.id) || 0) + 1);
    spawnBurst(this.particles, powerup.x, powerup.y, spec.color, 16, { speed: 190, life: 0.48, size: 3.8 });
    this._setBanner(`${ship.name} grabbed ${spec.label}!`, 'win', 0.9);
  }

  // ── AI ────────────────────────────────────────────────────────────────────

  _thinkAI(ship, dt, strategy) {
    const ai = ship.ai;
    ai.timer -= dt;
    if (ai.timer > 0) return;
    ai.timer = strategy.thinkEvery * rand(0.86, 1.14);

    const safeX = [ARENA.left + 58, ARENA.right - 58];
    const safeY = [ARENA.top + 76, ARENA.bottom - 62];
    const clampGoal = (gx, gy) => ({
      x: clampNumber(gx, safeX[0], safeX[1]),
      y: clampNumber(gy, safeY[0], safeY[1]),
    });

    // 1) Evade plasma that is on a collision course with our current drift.
    if (Math.random() <= strategy.dodgeChance) {
      let evadeX = 0;
      let evadeY = 0;
      let danger = 0;
      for (const shot of this.hostileShots) {
        const rvx = shot.vx - ship.vx;
        const rvy = shot.vy - ship.vy;
        const speedSq = rvx * rvx + rvy * rvy;
        if (speedSq < 1) continue;
        const rx = shot.x - ship.x;
        const ry = shot.y - ship.y;
        const t = clampNumber(-(rx * rvx + ry * rvy) / speedSq, 0, 0.95);
        if (t < 0.02) continue;
        const futureX = shot.x + rvx * t;
        const futureY = shot.y + rvy * t;
        const closest = Math.hypot(futureX - ship.x, futureY - ship.y);
        if (closest > strategy.dodgeRadius) continue;
        const weight = (1 - closest / strategy.dodgeRadius) * (1 - t * 0.45);
        // Sidestep perpendicular to the relative velocity, toward the open side.
        const ux = rvx / Math.sqrt(speedSq);
        const uy = rvy / Math.sqrt(speedSq);
        let sideX = -uy;
        let sideY = ux;
        const roomA = this._roomAt(ship.x + sideX * 100, ship.y + sideY * 100);
        const roomB = this._roomAt(ship.x - sideX * 100, ship.y - sideY * 100);
        if (roomB > roomA) { sideX = -sideX; sideY = -sideY; }
        evadeX += sideX * weight;
        evadeY += sideY * weight;
        danger += weight;
      }
      if (danger > 0.08) {
        const away = normalize(evadeX, evadeY);
        const goal = clampGoal(ship.x + away.x * 150, ship.y + away.y * 150);
        ai.goalX = goal.x;
        ai.goalY = goal.y;
        ai.mode = 'evade';
        return;
      }
    }

    // 2) Avoid getting body-checked by nearby drones.
    const avoid = normalize(ship.x, ship.y);
    void avoid;
    let nearbyX = 0;
    let nearbyY = 0;
    let nearbyDanger = 0;
    for (const drone of this.drones) {
      const d = distance(ship.x, ship.y, drone.x, drone.y);
      if (d > 128 || d < 0.001) continue;
      const away = normalize(ship.x - drone.x, ship.y - drone.y);
      const weight = (1 - d / 128) * strategy.enemyAvoid;
      nearbyX += away.x * weight;
      nearbyY += away.y * weight;
      nearbyDanger += weight;
    }
    if (nearbyDanger > 0.3) {
      const away = normalize(nearbyX, nearbyY);
      const goal = clampGoal(ship.x + away.x * 140, ship.y + away.y * 140);
      ai.goalX = goal.x;
      ai.goalY = goal.y;
      ai.mode = 'retreat';
      return;
    }

    // 3) Chase a power-up. Hard bots keep their chosen target until it is gone.
    let powerup = ai.powerupRef && this.powerups.includes(ai.powerupRef) && ai.powerupRef.life > 1.1
      ? ai.powerupRef
      : null;
    if (!powerup) {
      ai.powerupRef = null;
      let best = null;
      let bestScore = Infinity;
      for (const candidate of this.powerups) {
        const d = distance(ship.x, ship.y, candidate.x, candidate.y);
        if (d > strategy.powerupRange) continue;
        let value = candidate.type === 'shield' && ship.hearts <= 1 ? 0.55 : 1;
        if (candidate.type === 'triple' && ship.triple > 4) value = 0.5;
        if (candidate.type === 'rapid' && ship.rapid > 4) value = 0.5;
        const score = d * value;
        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best && Math.random() <= strategy.collectChance) {
        powerup = best;
        ai.powerupRef = best;
      }
    }
    if (powerup) {
      ai.goalX = powerup.x;
      ai.goalY = powerup.y;
      ai.mode = 'collect';
      return;
    }

    // 4) Combat patrol around the nearest drone, orbiting to stay evasive.
    const target = this._nearestDrone(ship.x, ship.y);
    let goalX = ship.homeX + Math.cos(this.gameTime * 0.55 + ship.index * 1.9) * 84 * strategy.orbitBias;
    let goalY = ship.homeY + Math.sin(this.gameTime * 0.7 + ship.index * 1.3) * 38 * strategy.orbitBias;

    if (target) {
      const dx = target.x - ship.x;
      const dy = target.y - ship.y;
      const dist = Math.hypot(dx, dy) || 1;
      const orbitRadius = 185;
      const radialX = -dx / dist;
      const radialY = -dy / dist;
      const sideX = -dy / dist;
      const sideY = dx / dist;
      if (dist > orbitRadius + 65) {
        goalX = target.x + radialX * orbitRadius;
        goalY = target.y + radialY * orbitRadius;
      } else if (dist < orbitRadius - 70) {
        goalX = ship.x - dx * 0.9 + sideX * ship.orbitDir * 35;
        goalY = ship.y - dy * 0.9 + sideY * ship.orbitDir * 35;
      } else {
        // Circle at a steady radius using the wedge ahead on the orbit.
        goalX = target.x + (Math.cos(0.72) * -dx - Math.sin(0.72) * -dy) * ship.orbitDir * -1;
        goalY = target.y + (Math.sin(0.72) * -dx + Math.cos(0.72) * -dy) * ship.orbitDir * -1;
      }
      // Drive toward the objective with aggression controlling how committed the bot is.
      goalX = ship.x + (goalX - ship.x) * (0.55 + strategy.orbitBias * 0.45);
      goalY = ship.y + (goalY - ship.y) * (0.55 + strategy.orbitBias * 0.45);
    }

    if (Math.random() < strategy.wanderChance) {
      goalX += rand(-90, 90);
      goalY += rand(-70, 70);
    }
    const goal = clampGoal(goalX, goalY);
    ai.goalX = goal.x;
    ai.goalY = goal.y;
    ai.mode = target ? 'orbit' : 'patrol';
  }

  _roomAt(x, y) {
    const margin = Math.min(x - ARENA.left, ARENA.right - x, y - ARENA.top, ARENA.bottom - y);
    return clampNumber(margin / 120, 0, 1.5);
  }

  _nearestDrone(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      const d = distance(x, y, drone.x, drone.y);
      if (d < bestDist) {
        bestDist = d;
        best = drone;
      }
    }
    return best;
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _render() {
    if (!this._ctx || !this._canvas) return;
    const ctx = this._ctx;
    fitArcadeCanvas(this._canvas, ctx, W, H);
    const time = this.gameTime;

    // Deep-space backdrop.
    const bg = ctx.createRadialGradient(W / 2, H * 0.42, 30, W / 2, H / 2, 640);
    bg.addColorStop(0, '#1c1848');
    bg.addColorStop(0.48, '#0f0c27');
    bg.addColorStop(1, '#060511');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    if (this.shake > 0 && !this._reducedMotion) {
      const strength = this.shake * 14;
      ctx.translate(rand(-strength, strength), rand(-strength, strength));
    }

    // Arena clipping.
    roundedArenaPath(ctx);
    ctx.save();
    ctx.clip();

    const nebulaA = ctx.createRadialGradient(ARENA.left + 190, ARENA.top + 150, 10, ARENA.left + 190, ARENA.top + 150, 260);
    nebulaA.addColorStop(0, 'rgba(155, 140, 255, 0.22)');
    nebulaA.addColorStop(1, 'rgba(155, 140, 255, 0)');
    ctx.fillStyle = nebulaA;
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);
    const nebulaB = ctx.createRadialGradient(ARENA.right - 170, ARENA.bottom - 120, 10, ARENA.right - 170, ARENA.bottom - 120, 250);
    nebulaB.addColorStop(0, 'rgba(53, 227, 195, 0.14)');
    nebulaB.addColorStop(1, 'rgba(53, 227, 195, 0)');
    ctx.fillStyle = nebulaB;
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);

    // Stars.
    for (const star of this.stars) {
      const twinkle = 0.42 + 0.42 * Math.sin(time * (0.6 + star.depth) + star.phase);
      ctx.globalAlpha = twinkle * star.depth;
      ctx.fillStyle = star.tone;
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.size * star.depth, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Faint sector grid.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.lineWidth = 1.5;
    for (let x = ARENA.left + 88; x < ARENA.right; x += 88) {
      ctx.beginPath();
      ctx.moveTo(x, ARENA.top);
      ctx.lineTo(x, ARENA.bottom);
      ctx.stroke();
    }
    for (let y = ARENA.top + 82; y < ARENA.bottom; y += 82) {
      ctx.beginPath();
      ctx.moveTo(ARENA.left, y);
      ctx.lineTo(ARENA.right, y);
      ctx.stroke();
    }

    // Pointer target rings.
    for (const ship of this.ships) {
      if (ship.isAI || !ship.alive || !ship.hasTarget) continue;
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = ship.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(ship.targetX, ship.targetY, 10 + Math.sin(time * 6 + ship.wobble) * 2, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ship.targetX - 15, ship.targetY);
      ctx.lineTo(ship.targetX - 6, ship.targetY);
      ctx.moveTo(ship.targetX + 6, ship.targetY);
      ctx.lineTo(ship.targetX + 15, ship.targetY);
      ctx.moveTo(ship.targetX, ship.targetY - 15);
      ctx.lineTo(ship.targetX, ship.targetY - 6);
      ctx.moveTo(ship.targetX, ship.targetY + 6);
      ctx.lineTo(ship.targetX, ship.targetY + 15);
      ctx.stroke();
      ctx.restore();
    }

    // Power-ups.
    for (const powerup of this.powerups) {
      const spec = POWERUPS[powerup.type];
      const flicker = powerup.life < 2 && Math.floor(time * 12) % 2 === 0 ? 0.35 : 1;
      const bob = Math.sin(time * 5 + powerup.x * 0.04) * 3;
      ctx.save();
      ctx.globalAlpha = flicker;
      ctx.translate(powerup.x, powerup.y + bob);
      ctx.rotate(Math.sin(time * 2 + powerup.y * 0.03) * 0.22);
      ctx.shadowColor = powerup.color;
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#120e28';
      ctx.strokeStyle = powerup.color;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.roundRect(-powerup.r, -powerup.r, powerup.r * 2, powerup.r * 2, 7);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = powerup.color;
      ctx.font = '900 14px "Arial Black", "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.short, 0, 1);
      ctx.restore();
      // Expiry arc
      if (powerup.life < 3) {
        ctx.save();
        ctx.globalAlpha = 0.65;
        ctx.strokeStyle = spec.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(powerup.x, powerup.y + bob, powerup.r + 6, -Math.PI / 2, -Math.PI / 2 + TAU * clampNumber(powerup.life / 3, 0, 1));
        ctx.stroke();
        ctx.restore();
      }
    }

    // Hostile plasma.
    for (const shot of this.hostileShots) {
      const speed = Math.hypot(shot.vx, shot.vy) || 1;
      const tx = shot.x - (shot.vx / speed) * 22;
      const ty = shot.y - (shot.vy / speed) * 22;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 93, 143, 0.38)';
      ctx.lineWidth = shot.r * 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(shot.x, shot.y);
      ctx.stroke();
      ctx.shadowColor = '#ff5d8f';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#ffd4e0';
      ctx.beginPath();
      ctx.arc(shot.x, shot.y, shot.r, 0, TAU);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ff5d8f';
      ctx.beginPath();
      ctx.arc(shot.x, shot.y, shot.r * 0.55, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Drones.
    for (const drone of this.drones) {
      if (drone.alive) this._drawDrone(ctx, drone, time);
    }

    // Player bullets.
    for (const bullet of this.bullets) {
      if (!bullet.alive) continue;
      const speed = Math.hypot(bullet.vx, bullet.vy) || 1;
      const ux = bullet.vx / speed;
      const uy = bullet.vy / speed;
      ctx.save();
      ctx.strokeStyle = hexToRgba(bullet.color, 0.42);
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bullet.x - ux * 20, bullet.y - uy * 20);
      ctx.lineTo(bullet.x, bullet.y);
      ctx.stroke();
      ctx.shadowColor = bullet.color;
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(bullet.x, bullet.y, bullet.r, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Ships.
    for (const ship of this.ships) {
      if (ship.alive) this._drawShip(ctx, ship, time);
    }

    drawParticles(ctx, this.particles);
    ctx.restore(); // clip

    // Arena frame.
    roundedArenaPath(ctx);
    ctx.lineWidth = 7;
    ctx.strokeStyle = '#090713';
    ctx.stroke();
    roundedArenaPath(ctx, 4);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.5)';
    ctx.stroke();

    // Screen-space overlays.
    if (this.state === 'countdown') {
      ctx.fillStyle = 'rgba(6, 5, 17, 0.5)';
      ctx.fillRect(0, 0, W, H);
      const count = Math.max(1, Math.ceil(this.roundTimer));
      const pulse = 1 + (1 - (this.roundTimer % 1)) * 0.12;
      ctx.save();
      ctx.translate(W / 2, H / 2 - 20);
      ctx.scale(pulse, pulse);
      drawOutlinedText(ctx, String(count), 0, 0, {
        size: 148,
        fill: '#ffd23f',
        stroke: '#090713',
        lineWidth: 18,
      });
      ctx.restore();
      drawOutlinedText(ctx, `SECTOR ${this.sector} OF ${SECTORS} · LAUNCH`, W / 2, H / 2 + 92, {
        size: 24,
        fill: '#fff9ee',
        lineWidth: 7,
      });
    }

    if (this.state === 'sectorOver') {
      ctx.fillStyle = 'rgba(6, 5, 17, 0.34)';
      ctx.fillRect(0, 0, W, H);
    }

    ctx.restore();
  }

  _drawShip(ctx, ship, time) {
    const dashing = Math.hypot(ship.vx, ship.vy) > 80;
    const blink = ship.invuln > 0 && Math.floor(time * 16) % 2 === 0;

    ctx.save();
    ctx.globalAlpha = blink ? 0.45 : 1;

    // Engine trail.
    if (dashing) {
      const speed = Math.hypot(ship.vx, ship.vy) || 1;
      const ux = ship.vx / speed;
      const uy = ship.vy / speed;
      const flame = 10 + Math.sin(time * 24 + ship.wobble) * 4;
      ctx.save();
      ctx.strokeStyle = hexToRgba(ship.color, 0.6);
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ship.x - ux * 12, ship.y - uy * 12);
      ctx.lineTo(ship.x - ux * (22 + flame), ship.y - uy * (22 + flame));
      ctx.stroke();
      ctx.restore();
    }

    // Shield bubble.
    if (ship.shield > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(110, 231, 255, 0.8)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = -time * 30;
      ctx.beginPath();
      ctx.arc(ship.x, ship.y, ship.r + 10, 0, TAU);
      ctx.stroke();
      ctx.restore();
      if (ship.shield > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(110, 231, 255, 0.4)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ship.x, ship.y, ship.r + 15, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Aim reticle line.
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = ship.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(ship.x + Math.cos(ship.aimAngle) * 24, ship.y + Math.sin(ship.aimAngle) * 24);
    ctx.lineTo(ship.x + Math.cos(ship.aimAngle) * 52, ship.y + Math.sin(ship.aimAngle) * 52);
    ctx.stroke();
    ctx.restore();

    // Aura.
    ctx.save();
    ctx.shadowColor = ship.color;
    ctx.shadowBlur = 16;
    ctx.globalAlpha = blink ? 0.2 : 0.55;
    ctx.fillStyle = ship.color;
    ctx.beginPath();
    ctx.arc(ship.x, ship.y, ship.r + 5, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.translate(ship.x, ship.y);
    ctx.rotate(ship.facing + Math.PI / 2);

    // Wings.
    ctx.fillStyle = ship.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -23);
    ctx.lineTo(19, 14);
    ctx.lineTo(8, 19);
    ctx.lineTo(0, 12);
    ctx.lineTo(-8, 19);
    ctx.lineTo(-19, 14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Hull highlight.
    ctx.fillStyle = '#fff9ee';
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 9);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(9, 7, 19, 0.6)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Cockpit.
    ctx.fillStyle = '#14102b';
    ctx.beginPath();
    ctx.ellipse(0, -2, 4.2, 6.5, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = ship.color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Hearts + shield pips.
    const heartsY = ship.y - ship.r - 24;
    const heartCount = START_HEARTS;
    const startX = ship.x - ((heartCount - 1) * 15) / 2;
    for (let i = 0; i < heartCount; i += 1) {
      drawHeart(ctx, startX + i * 15, heartsY, 14, ship.color, i >= ship.hearts);
    }
    if (ship.shield > 0) {
      ctx.save();
      ctx.fillStyle = '#6ee7ff';
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2;
      for (let i = 0; i < ship.shield; i += 1) {
        ctx.beginPath();
        ctx.arc(ship.x + (i - (ship.shield - 1) / 2) * 11, heartsY - 15, 4, 0, TAU);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Name plate.
    const nameY = ship.y + ship.r + 27;
    ctx.save();
    ctx.font = '900 14px "Arial Black", "Segoe UI", system-ui, sans-serif';
    const textWidth = ctx.measureText(ship.name).width;
    ctx.fillStyle = ship.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(ship.x - textWidth / 2 - 9, nameY - 12, textWidth + 18, 23, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#090713';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ship.name, ship.x, nameY);
    ctx.restore();

    // Power-up badges.
    const badges = [];
    if (ship.triple > 0) badges.push({ text: `×3 ${Math.ceil(ship.triple)}`, color: POWERUPS.triple.color });
    if (ship.rapid > 0) badges.push({ text: `» ${Math.ceil(ship.rapid)}`, color: POWERUPS.rapid.color });
    if (badges.length > 0) {
      const badgeY = nameY + 21;
      const totalWidth = badges.length * 42;
      badges.forEach((badge, index) => {
        const bx = ship.x - totalWidth / 2 + index * 42 + 20;
        ctx.save();
        ctx.fillStyle = '#0f0c27';
        ctx.strokeStyle = badge.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(bx - 19, badgeY - 9, 38, 18, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = badge.color;
        ctx.font = '900 11px "Arial Black", "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badge.text, bx, badgeY + 1);
        ctx.restore();
      });
    }
  }

  _drawDrone(ctx, drone, time) {
    const angle = Math.atan2(drone.vy, drone.vx);
    const pulse = 1 + Math.sin(time * 6 + drone.wobble) * 0.04;

    // Glow.
    ctx.save();
    ctx.shadowColor = drone.color;
    ctx.shadowBlur = 14;
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = drone.color;
    ctx.beginPath();
    ctx.arc(drone.x, drone.y, drone.r + 5, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(drone.x, drone.y);
    ctx.rotate(angle + Math.PI / 2);
    ctx.scale(pulse, pulse);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#090713';
    ctx.lineJoin = 'round';

    if (drone.kind === 'scout') {
      ctx.fillStyle = drone.color;
      ctx.beginPath();
      ctx.moveTo(0, -17);
      ctx.lineTo(13, 12);
      ctx.lineTo(0, 6);
      ctx.lineTo(-13, 12);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(0, 0, 3.4, 0, TAU);
      ctx.fill();
    } else if (drone.kind === 'fighter') {
      ctx.fillStyle = drone.color;
      ctx.beginPath();
      ctx.moveTo(0, -20);
      ctx.lineTo(17, -2);
      ctx.lineTo(9, 17);
      ctx.lineTo(0, 10);
      ctx.lineTo(-9, 17);
      ctx.lineTo(-17, -2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1b1235';
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(7, 5);
      ctx.lineTo(0, 9);
      ctx.lineTo(-7, 5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = drone.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffd4e0';
      ctx.beginPath();
      ctx.arc(0, 0, 3.2, 0, TAU);
      ctx.fill();
    } else {
      ctx.fillStyle = '#2a1330';
      ctx.beginPath();
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * TAU - Math.PI / 2;
        const radius = i % 2 === 0 ? drone.r + 3 : drone.r - 4;
        const px = Math.cos(a) * radius;
        const py = Math.sin(a) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = drone.color;
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(0, 0, 3.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // HP pips.
    if (drone.maxHp > 1) {
      const total = drone.maxHp;
      const startX = drone.x - ((total - 1) * 7) / 2;
      for (let i = 0; i < total; i += 1) {
        ctx.fillStyle = i < drone.hp ? drone.color : 'rgba(255, 255, 255, 0.18)';
        ctx.strokeStyle = '#090713';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(startX + i * 7 - 3, drone.y - drone.r - 15, 6, 8, 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // ── HUD / BANNER ──────────────────────────────────────────────────────────

  _updateHud() {
    if (this._hudSector) {
      this._hudSector.textContent = `Sector ${this.sector}/${SECTORS}`;
    }
    if (this._hudHostiles) {
      const pending = Math.max(0, this.sectorPlan.total - this.spawned);
      const count = this.drones.filter((drone) => drone.alive).length + pending;
      this._hudHostiles.textContent = count === 1 ? 'Hostiles 1' : `Hostiles ${count}`;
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
}
