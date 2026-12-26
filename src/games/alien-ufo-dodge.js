/**
 * Alien UFO Dodge — zero-G tractor-beam survival for 2–4 players.
 *
 * Drag anywhere on the deck to thrust your astronaut out of the saucer's
 * sweeping tractor beam and away from its aimed plasma orbs. The beam fills a
 * tether meter while you are inside it; fill it and you are abducted. Two
 * hearts absorb plasma hits. The last pilot adrift takes +3, and with 3–4
 * players the final pilot eliminated banks +1. Three rounds, then sudden-death
 * tiebreaks while the lead is shared.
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
const CX = W / 2;
const PILOT_R = 15;
const PILOT_SPEED = 336;
const START_HEARTS = 2;
const BEAM_HALF = 56;
const BEAM_CHARGE = 0.95;
const BEAM_ACTIVE = 1.4;
const BEAM_GAP = 1.35;
const BEAM_FILL = 0.9;
const TETHER_DECAY = 0.7;
const ORB_R = 8;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 8;
const COUNTDOWN = 2.1;
const ROUND_OVER_DELAY = 2.05;
const ROUND_WIN_POINTS = 3;
const RUNNER_UP_POINTS = 1;
const OVERLOAD_TIME = 56;

const SPAWN_SETS = Object.freeze({
  2: Object.freeze([
    Object.freeze({ x: 332, y: 478 }),
    Object.freeze({ x: 628, y: 478 }),
  ]),
  3: Object.freeze([
    Object.freeze({ x: 272, y: 486 }),
    Object.freeze({ x: 480, y: 510 }),
    Object.freeze({ x: 688, y: 486 }),
  ]),
  4: Object.freeze([
    Object.freeze({ x: 236, y: 464 }),
    Object.freeze({ x: 398, y: 504 }),
    Object.freeze({ x: 562, y: 504 }),
    Object.freeze({ x: 724, y: 464 }),
  ]),
});

/** Explicit three-tier bot brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    thinkEvery: 0.4,
    speedScale: 0.8,
    response: 5.2,
    beamAwareness: 0.4,
    beamBuffer: 54,
    lookAhead: 0.22,
    orbAwareness: 0.42,
    orbRadius: 64,
    wallMargin: 44,
    spread: 0,
    patrolWeight: 0.78,
    avoidWeight: 1.35,
    wanderChance: 0.34,
    steerError: 0.36,
  },
  medium: {
    thinkEvery: 0.16,
    speedScale: 0.93,
    response: 6.4,
    beamAwareness: 0.86,
    beamBuffer: 78,
    lookAhead: 0.32,
    orbAwareness: 0.84,
    orbRadius: 98,
    wallMargin: 64,
    spread: 0.26,
    patrolWeight: 0.62,
    avoidWeight: 1.9,
    wanderChance: 0.06,
    steerError: 0.13,
  },
  hard: {
    thinkEvery: 0.065,
    speedScale: 1,
    response: 7.2,
    beamAwareness: 1,
    beamBuffer: 94,
    lookAhead: 0.42,
    orbAwareness: 1,
    orbRadius: 130,
    wallMargin: 78,
    spread: 0.5,
    patrolWeight: 0.54,
    avoidWeight: 2.4,
    wanderChance: 0,
    steerError: 0.02,
  },
});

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
    20,
  );
}

function rotateVector(x, y, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export class AlienUfoDodgeGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.pilots = [];
    this.orbs = [];
    this.particles = [];
    this.stars = [];
    this.round = 1;
    this.roundsPlayed = 0;
    this.roundWinners = [];
    this.roundHistory = [];
    this.roundOutOrder = [];
    this.orbHits = 0;
    this.abductions = 0;
    this.state = 'idle';
    this.roundTimer = 0;
    this.gameTime = 0;
    this.playTime = 0;
    this.escalation = 0;
    this.suddenDeath = false;
    this.shake = 0;
    this.ufo = { x: CX, y: 58, idleSeed: 0 };
    this.beam = { phase: 'idle', timer: BEAM_GAP, targetId: null, lastTargetId: null };
    this.orbTimer = 1.8;
    this.ufoMoveSpeed = 245;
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
    this._hudRound = null;
    this._hudAlive = null;
    this._reducedMotion = false;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const stars = [];
    for (let i = 0; i < 84; i += 1) {
      stars.push({
        x: rand(ARENA.left, ARENA.right),
        y: rand(ARENA.top, ARENA.bottom),
        depth: rand(0.25, 1),
        size: rand(0.7, 2.2),
        phase: rand(0, TAU),
        tone: Math.random() < 0.24 ? '#a8e6ff' : (Math.random() < 0.5 ? '#fff4d6' : '#d0bcff'),
      });
    }
    this.stars = stars;

    const humans = this.players.filter((player) => !player.isAI);
    this._humanIndex = new Map(humans.map((player, index) => [player.id, index]));

    this.container.innerHTML = `
      <section class="arcade-game arcade-game--direct ufo-game" data-ufo-root>
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">ZERO-G DODGE · ESCAPE THE SAUCER</span>
            <p class="arcade-subtitle">Drag to thrust through the lanes. Slip the tractor beam, dodge plasma orbs, and be the last pilot adrift.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-hud-round>Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-hud-alive>0 adrift</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" data-canvas
            aria-label="Zero-G dodge arena. Drag on the canvas to thrust your astronaut away from the flying saucer's tractor beam and plasma orbs."></canvas>
          <div class="arcade-banner" data-banner aria-live="polite"></div>
          <span class="arcade-corner-tag">2 HEARTS</span>
        </div>
        <p class="arcade-legend arcade-legend--solo">
          <strong>Touch:</strong> drag anywhere on the deck to thrust your astronaut (one finger per pilot).
          <span class="arcade-legend-keys"><strong>Keyboard:</strong> P1 arrows · P2 WASD · P3 IJKL · P4 numpad.</span>
        </p>
      </section>
    `;

    this._root = this.container.querySelector('[data-ufo-root]');
    this._canvas = this.container.querySelector('[data-canvas]');
    this._ctx = this._canvas.getContext('2d');
    this._banner = this.container.querySelector('[data-banner]');
    this._hudRound = this.container.querySelector('[data-hud-round]');
    this._hudAlive = this.container.querySelector('[data-hud-alive]');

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
    this._beginRound(1);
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
    this._hudRound = null;
    this._hudAlive = null;
    this._humanIndex.clear();
    this.pilots = [];
    this.orbs = [];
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
    const humans = this.pilots.filter((pilot) => !pilot.isAI && pilot.alive);
    if (humans.length === 0) return;

    const free = humans.filter((pilot) => pilot.pointerId === null);
    if (free.length === 0) return;
    let pilot = free[0];
    let best = distance(point.x, point.y, pilot.x, pilot.y);
    for (let i = 1; i < free.length; i += 1) {
      const d = distance(point.x, point.y, free[i].x, free[i].y);
      if (d < best) {
        best = d;
        pilot = free[i];
      }
    }

    pilot.pointerId = event.pointerId;
    pilot.hasTarget = true;
    pilot.targetX = clampNumber(point.x, ARENA.left + PILOT_R, ARENA.right - PILOT_R);
    pilot.targetY = clampNumber(point.y, ARENA.top + PILOT_R, ARENA.bottom - PILOT_R);
    this._pointerOwners.set(event.pointerId, pilot.id);
    try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
  }

  _onPointerMove(event) {
    if (!this._pointerOwners.has(event.pointerId)) return;
    if (this.state !== 'playing') return;
    event.preventDefault();
    const pilot = this.pilots.find((entry) => entry.id === this._pointerOwners.get(event.pointerId));
    if (!pilot || !pilot.alive) return;
    const point = this._canvasPoint(event);
    pilot.targetX = clampNumber(point.x, ARENA.left + PILOT_R, ARENA.right - PILOT_R);
    pilot.targetY = clampNumber(point.y, ARENA.top + PILOT_R, ARENA.bottom - PILOT_R);
  }

  _onPointerEnd(event) {
    if (!this._pointerOwners.has(event.pointerId)) return;
    const pilotId = this._pointerOwners.get(event.pointerId);
    this._pointerOwners.delete(event.pointerId);
    const pilot = this.pilots.find((entry) => entry.id === pilotId);
    if (pilot && pilot.pointerId === event.pointerId) {
      pilot.pointerId = null;
      pilot.hasTarget = false;
    }
    try { this._canvas?.releasePointerCapture(event.pointerId); } catch (error) { /* already released */ }
  }

  _clearPointers() {
    for (const pilot of this.pilots) {
      pilot.pointerId = null;
      pilot.hasTarget = false;
    }
    for (const pointerId of this._pointerOwners.keys()) {
      try { this._canvas?.releasePointerCapture(pointerId); } catch (error) { /* optional */ }
    }
    this._pointerOwners.clear();
  }

  _clearPilotPointer(pilot) {
    if (pilot.pointerId !== null) {
      this._pointerOwners.delete(pilot.pointerId);
      try { this._canvas?.releasePointerCapture(pilot.pointerId); } catch (error) { /* optional */ }
      pilot.pointerId = null;
    }
    pilot.hasTarget = false;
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

  // ── ROUND FLOW ────────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this.state = 'countdown';
    this.roundTimer = COUNTDOWN;
    this.roundOutOrder = [];
    this.particles = [];
    this.orbs = [];
    this.roundTimer = COUNTDOWN;
    this.playTime = 0;
    this.escalation = 0;
    this.suddenDeath = false;
    this.shake = 0;
    this.ufo.x = CX;
    this.ufo.idleSeed = rand(0, TAU);
    this.beam = { phase: 'idle', timer: BEAM_GAP, targetId: null, lastTargetId: null };
    this.orbTimer = 1.85;
    this.ufoMoveSpeed = Math.min(310, 244 + Math.max(0, roundNumber - 1) * 12);

    this._hideBanner();
    this._clearKeyboard();
    this._clearPointers();

    const spawns = SPAWN_SETS[this.players.length] || SPAWN_SETS[4];
    this.pilots = this.players.map((player, index) => {
      const spawn = spawns[index];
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
        r: PILOT_R,
        facing: -Math.PI / 2,
        hearts: START_HEARTS,
        tether: 0,
        invuln: 2.2,
        alive: true,
        hasTarget: false,
        targetX: spawn.x,
        targetY: spawn.y,
        pointerId: null,
        wobble: rand(0, TAU),
        homeX: spawn.x,
        homeY: spawn.y,
        ai: {
          timer: rand(0.05, 0.22),
          moveX: 0,
          moveY: 0,
          beamEscapeDir: 0,
          beamEscapeTimer: 0,
          targetX: spawn.x,
          targetY: spawn.y,
        },
      };
    });
    this._updateHud();
  }

  _pickBeamTarget() {
    const alive = this.pilots.filter((pilot) => pilot.alive);
    if (alive.length === 0) return null;
    const last = this.beam.lastTargetId;
    const pool = alive.length > 1 ? alive.filter((pilot) => pilot.id !== last) : alive;
    return pool[Math.floor(Math.random() * pool.length)] || alive[0];
  }

  _beginBeamCharge() {
    const target = this._pickBeamTarget();
    if (!target) return;
    this.beam.phase = 'charge';
    this.beam.timer = BEAM_CHARGE;
    this.beam.targetId = target.id;
    this._setBanner(`Tractor lock on ${target.name}!`, 'warn', 0.9);
  }

  _stepBeam(dt) {
    const beam = this.beam;
    const oldX = this.ufo.x;

    if (this.suddenDeath) {
      if (beam.phase !== 'active') {
        beam.phase = 'active';
        beam.timer = 999;
      }
      let target = this._pilotById(beam.targetId);
      if (!target || !target.alive) {
        target = this._nearestAlivePilot(this.ufo.x);
        beam.targetId = target ? target.id : null;
      }
      if (target) {
        const speed = 420;
        const dx = clampNumber(target.x - this.ufo.x, -speed * dt, speed * dt);
        this.ufo.x += dx;
      }
      this.ufo.x += Math.sin(this.gameTime * 23) * 0.5;
      this.ufo.x = clampNumber(this.ufo.x, ARENA.left + 68, ARENA.right - 68);
      return;
    }

    if (beam.phase === 'idle') {
      const sway = CX + Math.sin(this.gameTime * 0.44 + this.ufo.idleSeed) * 205;
      this.ufo.x = damp(this.ufo.x, sway, 1.65, dt);
      beam.timer -= dt;
      if (beam.timer <= 0) this._beginBeamCharge();
    } else if (beam.phase === 'charge') {
      const target = this._pilotById(beam.targetId);
      if (target && target.alive) {
        const dx = clampNumber(target.x - this.ufo.x, -this.ufoMoveSpeed * dt, this.ufoMoveSpeed * dt);
        this.ufo.x += dx;
      }
      beam.timer -= dt;
      if (beam.timer <= 0) {
        beam.phase = 'active';
        beam.timer = BEAM_ACTIVE;
        beam.lastTargetId = beam.targetId;
        this.shake = Math.max(this.shake, this._reducedMotion ? 0 : 0.22);
      }
    } else if (beam.phase === 'active') {
      const target = this._pilotById(beam.targetId);
      if (target && target.alive) {
        const chase = this.ufoMoveSpeed * 0.86;
        const dx = clampNumber(target.x - this.ufo.x, -chase * dt, chase * dt);
        this.ufo.x += dx;
      }
      beam.timer -= dt;
      if (beam.timer <= 0) {
        beam.phase = 'idle';
        beam.timer = BEAM_GAP * (1 - this.escalation * 0.35);
        beam.targetId = null;
      }
    }

    this.ufo.x = clampNumber(this.ufo.x, ARENA.left + 68, ARENA.right - 68);
    void oldX;
  }

  _beamHalfWidth() {
    if (!this.suddenDeath) return BEAM_HALF;
    return Math.min(190, BEAM_HALF + Math.max(0, this.playTime - OVERLOAD_TIME) * 16);
  }

  _applyTractorBeam(dt) {
    const half = this._beamHalfWidth();
    const active = this.beam.phase === 'active';
    const fillRate = 0.9 + Math.min(0.24, Math.max(0, this.round - 1) * 0.035) + this.escalation * 0.22;

    for (const pilot of this.pilots) {
      if (!pilot.alive) continue;
      const inBeam = active
        && pilot.y > this.ufo.y + 26
        && Math.abs(pilot.x - this.ufo.x) < half + pilot.r * 0.34;

      if (!inBeam) {
        pilot.tether = Math.max(0, pilot.tether - dt * TETHER_DECAY);
        continue;
      }

      pilot.tether = Math.min(1, pilot.tether + dt * fillRate);
      const pullX = clampNumber((this.ufo.x - pilot.x) * 5.1, -385, 385);
      pilot.vx += pullX * dt;
      pilot.vy -= 205 * dt;

      if (pilot.tether >= 1) {
        this._eliminatePilot(pilot, 'abducted');
        if (this.state !== 'playing') return;
      }
    }
  }

  _endRound() {
    if (this.state !== 'playing') return;
    this.state = 'roundOver';
    this.roundTimer = ROUND_OVER_DELAY;
    this.roundsPlayed += 1;
    this.beam.phase = 'idle';
    this.beam.targetId = null;
    this.orbs = [];
    this._clearPointers();
    this._clearKeyboard();

    const alive = this.pilots.filter((pilot) => pilot.alive);
    const winner = alive[0] || null;
    const runnerUpId = this.players.length >= 3 && this.roundOutOrder.length > 0
      ? this.roundOutOrder[this.roundOutOrder.length - 1]
      : null;

    const awards = [];
    if (winner) {
      this._addScore(winner.id, ROUND_WIN_POINTS);
      awards.push({ id: winner.id, points: ROUND_WIN_POINTS, reason: 'lastAdrift' });
    }
    if (runnerUpId && runnerUpId !== winner?.id) {
      const runnerUp = this._pilotById(runnerUpId);
      if (runnerUp) {
        this._addScore(runnerUp.id, RUNNER_UP_POINTS);
        awards.push({ id: runnerUp.id, points: RUNNER_UP_POINTS, reason: 'runnerUp' });
      }
    }

    this.roundWinners.push(winner?.id || null);
    this.roundHistory.push({
      round: this.round,
      winnerId: winner?.id || null,
      runnerUpId,
      eliminationOrder: [...this.roundOutOrder],
      awards,
    });

    if (winner) {
      const runnerUp = runnerUpId && runnerUpId !== winner.id ? this._pilotById(runnerUpId) : null;
      const extra = runnerUp ? ` · ${runnerUp.name} +${RUNNER_UP_POINTS}` : '';
      this._setBanner(`${winner.name} stays adrift! +${ROUND_WIN_POINTS}${extra}`, 'win', ROUND_OVER_DELAY - 0.25);
    } else {
      this._setBanner('The saucer cleared the whole deck!', 'danger', ROUND_OVER_DELAY - 0.25);
    }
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
    this._clearPointers();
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
        ? `${names} slipped the saucer${tiebreakUsed ? ' and escaped with the sudden-death tiebreak' : ' across three rounds'}.`
        : 'Nobody escaped the saucer tonight.',
      meta: {
        roundHistory: this.roundHistory,
        roundWinners: [...this.roundWinners],
        orbHits: this.orbHits,
        abductions: this.abductions,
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
        this._setBanner(`ROUND ${this.round} — EVADE!`, 'go', 0.95);
      }
    } else if (this.state === 'playing') {
      this._stepPlaying(dt);
    } else if (this.state === 'roundOver') {
      this.roundTimer -= dt;
      if (this.roundTimer <= 0) this._advanceAfterRound();
    }

    stepParticles(this.particles, dt, 2.2);
  }

  _stepPlaying(dt) {
    this.playTime += dt;
    this.escalation = clampNumber((this.playTime - 26) / 20, 0, 1);
    if (this.playTime >= OVERLOAD_TIME && !this.suddenDeath && this._aliveCount() > 1) {
      this.suddenDeath = true;
      this.escalation = 1;
      const nearest = this._nearestAlivePilot(this.ufo.x);
      this.beam.phase = 'active';
      this.beam.timer = 999;
      this.beam.targetId = nearest ? nearest.id : null;
      this.orbTimer = Math.min(this.orbTimer, 0.45);
      this.shake = Math.max(this.shake, 0.45);
      this._setBanner('SAUCER OVERLOAD — beam locked wide!', 'danger', 1.6);
    }

    this._stepBeam(dt);
    this._updateOrbTimer(dt);
    this._updatePilots(dt);
    if (this.state !== 'playing') return;
    this._applyTractorBeam(dt);
    if (this.state !== 'playing') return;
    this._updateOrbs(dt);
    if (this.state !== 'playing') return;
    this._resolvePilotBumps();
  }

  // ── PILOTS ────────────────────────────────────────────────────────────────

  _updatePilots(dt) {
    for (const pilot of this.pilots) {
      if (!pilot.alive) continue;
      pilot.invuln = Math.max(0, pilot.invuln - dt);
      pilot.wobble += dt * 5;
      const strategy = pilot.isAI ? (AI_STRATEGY[pilot.difficulty] || AI_STRATEGY.easy) : null;
      const maxSpeed = PILOT_SPEED * (strategy ? strategy.speedScale : 1);
      let desiredX = 0;
      let desiredY = 0;

      if (strategy) {
        this._thinkAI(pilot, dt, strategy);
        desiredX = pilot.ai.moveX * maxSpeed;
        desiredY = pilot.ai.moveY * maxSpeed;
      } else {
        const humanIndex = this._humanIndex.get(pilot.id) || 0;
        const keyVector = readKeyVector(this._keys, KEY_LAYOUTS[humanIndex]);
        const keyLength = Math.hypot(keyVector.x, keyVector.y);
        if (keyLength > 0.08) {
          desiredX = (keyVector.x / Math.max(1, keyLength)) * maxSpeed;
          desiredY = (keyVector.y / Math.max(1, keyLength)) * maxSpeed;
        } else if (pilot.hasTarget) {
          const dx = pilot.targetX - pilot.x;
          const dy = pilot.targetY - pilot.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 3.5) {
            const speed = Math.min(maxSpeed, dist * 8.5);
            desiredX = (dx / dist) * speed;
            desiredY = (dy / dist) * speed;
          }
        }
      }

      const response = strategy ? strategy.response : 7.8;
      pilot.vx = damp(pilot.vx, desiredX, response, dt);
      pilot.vy = damp(pilot.vy, desiredY, response, dt);
      pilot.x += pilot.vx * dt;
      pilot.y += pilot.vy * dt;
      clampToArena(pilot, pilot.r + 8);

      const speed = Math.hypot(pilot.vx, pilot.vy);
      if (speed > 18) {
        pilot.facing = dampAngle(pilot.facing, Math.atan2(pilot.vy, pilot.vx), 11, dt);
      }
    }
  }

  _resolvePilotBumps() {
    for (let i = 0; i < this.pilots.length; i += 1) {
      const a = this.pilots[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.pilots.length; j += 1) {
        const b = this.pilots[j];
        if (!b.alive) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const min = a.r + b.r + 4;
        if (dist >= min) continue;
        const nx = dist > 0.001 ? dx / dist : 1;
        const ny = dist > 0.001 ? dy / dist : 0;
        const push = (min - dist) * 0.5;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn < 0) {
          const impulse = -(0.7 * vn) / 2;
          a.vx -= nx * impulse;
          a.vy -= ny * impulse;
          b.vx += nx * impulse;
          b.vy += ny * impulse;
        }
      }
    }
  }

  _hitPilot(pilot, sourceX, sourceY) {
    if (!pilot.alive || pilot.invuln > 0 || this.state !== 'playing') return;
    pilot.hearts -= 1;
    pilot.invuln = 1.45;
    pilot.tether = Math.max(0, pilot.tether - 0.28);
    this.orbHits += 1;
    this.shake = Math.max(this.shake, 0.28);

    const away = normalize(pilot.x - sourceX, pilot.y - sourceY);
    pilot.vx += away.x * 265;
    pilot.vy += away.y * 265;
    spawnBurst(this.particles, pilot.x, pilot.y, '#ff5d8f', 12, { speed: 210, life: 0.42, size: 3.8 });
    spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 8, { speed: 145, life: 0.34, size: 3.2 });

    if (pilot.hearts <= 0) {
      this._eliminatePilot(pilot, 'zapped');
      return;
    }
    this._setBanner(`${pilot.name} zapped! ${pilot.hearts} heart left — keep moving`, 'danger', 0.9);
  }

  _eliminatePilot(pilot, reason) {
    if (!pilot.alive) return;
    pilot.alive = false;
    pilot.hearts = 0;
    if (reason === 'abducted') {
      pilot.tether = 1;
      this.abductions += 1;
    }
    pilot.vx = 0;
    pilot.vy = 0;
    this._clearPilotPointer(pilot);
    this.roundOutOrder.push(pilot.id);

    const burstColor = reason === 'abducted' ? '#9cff6e' : '#ff5d8f';
    spawnBurst(this.particles, pilot.x, pilot.y, pilot.color, 18, { speed: 250, life: 0.58, size: 4.4 });
    spawnBurst(this.particles, pilot.x, pilot.y, burstColor, 14, { speed: 205, life: 0.5, size: 4 });
    spawnBurst(this.particles, pilot.x, pilot.y, '#fff9ee', 7, { speed: 130, life: 0.32, size: 2.8 });
    this.shake = Math.max(this.shake, 0.34);

    this._setBanner(
      reason === 'abducted' ? `${pilot.name} got beamed up by the saucer!` : `${pilot.name} is out of orbit!`,
      'danger',
      1.1,
    );
    this._updateHud();
    if (this._aliveCount() <= 1) this._endRound();
  }

  _aliveCount() {
    let count = 0;
    for (const pilot of this.pilots) if (pilot.alive) count += 1;
    return count;
  }

  _pilotById(playerId) {
    return this.pilots.find((pilot) => pilot.id === playerId) || null;
  }

  _nearestAlivePilot(x) {
    let best = null;
    let bestDist = Infinity;
    for (const pilot of this.pilots) {
      if (!pilot.alive) continue;
      const d = Math.abs(pilot.x - x);
      if (d < bestDist) {
        bestDist = d;
        best = pilot;
      }
    }
    return best;
  }

  // ── PLASMA ORBS ───────────────────────────────────────────────────────────

  _updateOrbTimer(dt) {
    this.orbTimer -= dt;
    if (this.orbTimer > 0) return;
    const interval = Math.max(0.42, (1.36 - Math.max(0, this.round - 1) * 0.1) * (1 - this.escalation * 0.32));
    this.orbTimer = interval * rand(0.86, 1.14);
    this._fireOrbs();
  }

  _fireOrbs() {
    const alive = this.pilots.filter((pilot) => pilot.alive);
    if (alive.length === 0) return;
    let volley = 1;
    if (this.round >= 3) volley += 1;
    if (this.escalation >= 0.45) volley += 1;
    if (this.escalation >= 0.95) volley += 1;
    if (this.suddenDeath) volley = 4;

    const speed = Math.min(330, 196 + Math.max(0, this.round - 1) * 15 + this.escalation * 42);
    const lead = 0.24 + Math.min(0.38, Math.max(0, this.round - 1) * 0.04) + this.escalation * 0.12;
    const pools = [...alive];
    for (let i = 0; i < volley; i += 1) {
      if (pools.length === 0) pools.push(...alive);
      const targetIndex = Math.floor(Math.random() * pools.length);
      const target = pools.splice(targetIndex, 1)[0];
      const originX = clampNumber(this.ufo.x + rand(-42, 42), ARENA.left + 24, ARENA.right - 24);
      const originY = this.ufo.y + 30;
      const travel = distance(originX, originY, target.x, target.y) / speed;
      const aimX = target.x + target.vx * travel * lead;
      const aimY = target.y + target.vy * travel * lead;
      let angle = Math.atan2(aimY - originY, aimX - originX);
      angle += rand(-0.11, 0.11);
      this.orbs.push({
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        r: ORB_R,
        age: 0,
        wobble: rand(0, TAU),
        ownerId: target.id,
        alive: true,
      });
    }
    spawnBurst(this.particles, this.ufo.x, this.ufo.y + 26, '#ff5d8f', 5, {
      speed: 135,
      life: 0.28,
      size: 3,
      angle: Math.PI / 2,
      spread: 1.5,
    });
  }

  _updateOrbs(dt) {
    for (const orb of this.orbs) {
      if (!orb.alive) continue;
      orb.age += dt;
      orb.wobble += dt * 9;
      orb.x += orb.vx * dt;
      orb.y += orb.vy * dt;

      if (orb.age > 6.5
        || orb.x < ARENA.left - 14 || orb.x > ARENA.right + 14
        || orb.y < ARENA.top - 14 || orb.y > ARENA.bottom + 14) {
        orb.alive = false;
        spawnBurst(this.particles, orb.x, orb.y, '#ff5d8f', 3, { speed: 70, life: 0.24, size: 2.6 });
        continue;
      }

      for (const pilot of this.pilots) {
        if (!pilot.alive || pilot.invuln > 0) continue;
        if (distance(orb.x, orb.y, pilot.x, pilot.y) > orb.r + pilot.r) continue;
        orb.alive = false;
        spawnBurst(this.particles, orb.x, orb.y, '#ff5d8f', 8, { speed: 180, life: 0.34, size: 3.4 });
        this._hitPilot(pilot, orb.x - orb.vx * 0.1, orb.y - orb.vy * 0.1);
        break;
      }
      if (this.state !== 'playing') return;
    }
    this.orbs = this.orbs.filter((orb) => orb.alive !== false);
  }

  // ── AI ────────────────────────────────────────────────────────────────────

  _thinkAI(pilot, dt, strategy) {
    const ai = pilot.ai;
    ai.beamEscapeTimer = Math.max(0, ai.beamEscapeTimer - dt);
    ai.timer -= dt;
    if (ai.timer > 0) return;
    ai.timer = strategy.thinkEvery * rand(0.86, 1.14);

    const x = pilot.x;
    const y = pilot.y;
    let avoidX = 0;
    let avoidY = 0;

    // 1) Tractor beam: read the pursuit curve and thrust out sideways early.
    const beam = this.beam;
    if (beam.phase === 'charge' || beam.phase === 'active') {
      const target = this._pilotById(beam.targetId);
      const goalX = target && target.alive ? target.x : this.ufo.x;
      const look = strategy.lookAhead * (beam.phase === 'charge' ? 1 : 0.65);
      const travel = clampNumber(goalX - this.ufo.x, -this.ufoMoveSpeed * look, this.ufoMoveSpeed * look);
      const futureX = this.ufo.x + travel;
      const gap = Math.abs(x - futureX);
      const aware = Math.random() <= strategy.beamAwareness;

      if (aware && gap < strategy.beamBuffer) {
        const leftRoom = x - (ARENA.left + pilot.r + 22);
        const rightRoom = (ARENA.right - pilot.r - 22) - x;
        let side = Math.sign(x - futureX);
        if (side === 0) side = rightRoom >= leftRoom ? 1 : -1;
        if (side > 0 && rightRoom < 44) side = leftRoom >= rightRoom ? -1 : 1;
        if (side < 0 && leftRoom < 44) side = rightRoom >= leftRoom ? 1 : -1;
        ai.beamEscapeDir = side;
        ai.beamEscapeTimer = Math.max(ai.beamEscapeTimer, strategy.thinkEvery + 0.22);
        const urgency = 1 - gap / strategy.beamBuffer;
        avoidX += side * strategy.avoidWeight * (0.72 + urgency * 0.9);
      } else if (aware && ai.beamEscapeTimer > 0 && ai.beamEscapeDir !== 0) {
        const leftRoom = x - (ARENA.left + pilot.r + 30);
        const rightRoom = (ARENA.right - pilot.r - 30) - x;
        const blocked = (ai.beamEscapeDir > 0 && rightRoom < 26) || (ai.beamEscapeDir < 0 && leftRoom < 26);
        if (!blocked) avoidX += ai.beamEscapeDir * strategy.avoidWeight * 0.82;
        else ai.beamEscapeTimer = 0;
      }
    } else {
      ai.beamEscapeTimer = 0;
    }

    // 2) Plasma orb interception: sweep look-ahead samples and lean perpendicular.
    if (Math.random() <= strategy.orbAwareness) {
      const times = strategy.thinkEvery > 0.25 ? [0.2, 0.42, 0.7] : [0.12, 0.26, 0.46, 0.72];
      for (const orb of this.orbs) {
        for (const baseT of times) {
          const t = baseT * (0.82 + strategy.lookAhead * 0.65);
          const ox = orb.x + orb.vx * t;
          const oy = orb.y + orb.vy * t;
          const px = x + pilot.vx * t * 0.38;
          const py = y + pilot.vy * t * 0.38;
          const dx = px - ox;
          const dy = py - oy;
          const d = Math.hypot(dx, dy);
          const threshold = orb.r + pilot.r + strategy.orbRadius * (1.15 - t * 0.55);
          if (d >= threshold) continue;
          let nx = dx;
          let ny = dy;
          if (d < 0.01) {
            const speed = Math.hypot(orb.vx, orb.vy) || 1;
            nx = -orb.vy / speed;
            ny = orb.vx / speed;
          }
          const closeness = 1 - d / threshold;
          avoidX += (nx / Math.max(1, Math.hypot(nx, ny))) * strategy.avoidWeight * (0.55 + closeness * 0.85);
          avoidY += (ny / Math.max(1, Math.hypot(nx, ny))) * strategy.avoidWeight * (0.55 + closeness * 0.85);
        }
      }
    }

    // 3) Wall repulsion so dodges do not pin the bot in a corner.
    const margin = strategy.wallMargin;
    const wallWeight = strategy.avoidWeight * 0.85;
    if (x - ARENA.left < margin) avoidX += ((margin - (x - ARENA.left)) / margin) * wallWeight;
    if (ARENA.right - x < margin) avoidX -= ((margin - (ARENA.right - x)) / margin) * wallWeight;
    if (y - ARENA.top < margin) avoidY += ((margin - (y - ARENA.top)) / margin) * wallWeight;
    if (ARENA.bottom - y < margin) avoidY -= ((margin - (ARENA.bottom - y)) / margin) * wallWeight;

    // 4) Spread out from rivals (better tiers only) to avoid shared splash lanes.
    if (strategy.spread > 0) {
      for (const other of this.pilots) {
        if (other === pilot || !other.alive) continue;
        const dx = x - other.x;
        const dy = y - other.y;
        const d = Math.hypot(dx, dy);
        if (d < 1 || d > 132) continue;
        const weight = (1 - d / 132) * strategy.spread;
        avoidX += (dx / d) * weight;
        avoidY += (dy / d) * weight;
      }
    }

    const avoidLength = Math.hypot(avoidX, avoidY);
    const movingHomeX = pilot.homeX + Math.cos(this.gameTime * 0.36 + pilot.index * 1.83) * 205;
    const movingHomeY = 410 + Math.sin(this.gameTime * 0.5 + pilot.index * 1.37) * 88;
    const home = normalize(movingHomeX - x, movingHomeY - y);
    let moveX = avoidX + home.x * strategy.patrolWeight;
    let moveY = avoidY + home.y * strategy.patrolWeight;

    // While actively evading, keep the home pull lighter so bots commit to the dodge.
    if (avoidLength > 0.85) {
      moveX = avoidX * 1.12 + home.x * strategy.patrolWeight * 0.4;
      moveY = avoidY * 1.12 + home.y * strategy.patrolWeight * 0.4;
    }

    if (Math.random() < strategy.wanderChance) {
      const wanderAngle = rand(0, TAU);
      const wander = strategy.wanderChance * 0.85;
      moveX = moveX * (1 - wander) + Math.cos(wanderAngle) * wander;
      moveY = moveY * (1 - wander) + Math.sin(wanderAngle) * wander;
    }

    const move = normalize(moveX, moveY);
    if (move.length < 0.02) {
      const drift = rand(0, TAU);
      ai.moveX = Math.cos(drift) * 0.45;
      ai.moveY = Math.sin(drift) * 0.45;
      return;
    }
    if (strategy.steerError > 0) {
      const rotated = rotateVector(move.x, move.y, rand(-strategy.steerError, strategy.steerError));
      ai.moveX = rotated.x;
      ai.moveY = rotated.y;
    } else {
      ai.moveX = move.x;
      ai.moveY = move.y;
    }
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _render() {
    if (!this._ctx || !this._canvas) return;
    const ctx = this._ctx;
    fitArcadeCanvas(this._canvas, ctx, W, H);
    const time = this.gameTime;

    // Deep orbit backdrop.
    const bg = ctx.createRadialGradient(CX, H * 0.4, 40, CX, H / 2, 650);
    bg.addColorStop(0, '#201a50');
    bg.addColorStop(0.48, '#100d2b');
    bg.addColorStop(1, '#060512');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    if (this.shake > 0 && !this._reducedMotion) {
      const strength = this.shake * 13;
      ctx.translate(rand(-strength, strength), rand(-strength, strength));
    }

    roundedArenaPath(ctx);
    ctx.save();
    ctx.clip();

    // Nebula tints.
    const warp = ctx.createRadialGradient(CX, ARENA.bottom - 60, 20, CX, ARENA.bottom - 60, 360);
    warp.addColorStop(0, 'rgba(53, 227, 195, 0.16)');
    warp.addColorStop(1, 'rgba(53, 227, 195, 0)');
    ctx.fillStyle = warp;
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, ARENA.bottom - ARENA.top);

    // Stars.
    for (const star of this.stars) {
      const twinkle = 0.4 + 0.4 * Math.sin(time * (0.55 + star.depth) + star.phase);
      ctx.globalAlpha = twinkle * star.depth;
      ctx.fillStyle = star.tone;
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.size * star.depth, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Zero-G lanes.
    const laneTop = 152;
    const laneBottom = ARENA.bottom - 3;
    const laneCount = 4;
    const laneHeight = (laneBottom - laneTop) / laneCount;
    for (let i = 0; i < laneCount; i += 1) {
      const y = laneTop + i * laneHeight;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.028)' : 'rgba(8, 6, 22, 0.14)';
      ctx.fillRect(ARENA.left, y, ARENA.right - ARENA.left, laneHeight);
    }
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 14]);
    for (let i = 1; i < laneCount; i += 1) {
      const y = laneTop + i * laneHeight;
      ctx.beginPath();
      ctx.moveTo(ARENA.left + 18, y);
      ctx.lineTo(ARENA.right - 18, y);
      ctx.stroke();
    }
    ctx.restore();

    // Vertical lane guides.
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1.5;
    for (let x = ARENA.left + 100; x < ARENA.right; x += 100) {
      ctx.beginPath();
      ctx.moveTo(x, laneTop);
      ctx.lineTo(x, laneBottom);
      ctx.stroke();
    }
    ctx.restore();

    // Hangar bay stripes behind the saucer.
    ctx.save();
    ctx.fillStyle = 'rgba(9, 7, 25, 0.72)';
    ctx.fillRect(ARENA.left, ARENA.top, ARENA.right - ARENA.left, 104);
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.32)';
    ctx.lineWidth = 2;
    ctx.setLineDash([14, 12]);
    ctx.beginPath();
    ctx.moveTo(ARENA.left + 14, ARENA.top + 108);
    ctx.lineTo(ARENA.right - 14, ARENA.top + 108);
    ctx.stroke();
    ctx.restore();

    // Tractor beam (under pilots and orbs).
    this._drawBeam(ctx, time);

    // Plasma orbs.
    for (const orb of this.orbs) {
      if (!orb.alive) continue;
      this._drawOrb(ctx, orb, time);
    }

    // Tractor target brackets while charging / firing.
    if (this.beam.phase === 'charge' || this.beam.phase === 'active') {
      const target = this._pilotById(this.beam.targetId);
      if (target && target.alive) this._drawLockReticle(ctx, target, time);
    }

    // Pilots.
    for (const pilot of this.pilots) {
      if (pilot.alive) this._drawPilot(ctx, pilot, time);
    }

    drawParticles(ctx, this.particles);
    this._drawUfo(ctx, time);

    ctx.restore(); // clip

    // Arena frame.
    roundedArenaPath(ctx);
    ctx.lineWidth = 7;
    ctx.strokeStyle = '#090713';
    ctx.stroke();
    roundedArenaPath(ctx, 4);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(156, 255, 110, 0.45)';
    ctx.stroke();

    // Countdown overlay.
    if (this.state === 'countdown') {
      ctx.fillStyle = 'rgba(6, 5, 17, 0.5)';
      ctx.fillRect(0, 0, W, H);
      const count = Math.max(1, Math.ceil(this.roundTimer));
      const pulse = 1 + (1 - (this.roundTimer % 1)) * 0.12;
      ctx.save();
      ctx.translate(CX, H / 2 - 18);
      ctx.scale(pulse, pulse);
      drawOutlinedText(ctx, String(count), 0, 0, {
        size: 146,
        fill: '#9cff6e',
        stroke: '#090713',
        lineWidth: 18,
      });
      ctx.restore();
      drawOutlinedText(
        ctx,
        this.round <= BASE_ROUNDS ? `ROUND ${this.round} OF ${BASE_ROUNDS} · BRACE` : `SUDDEN-DEATH ROUND ${this.round - BASE_ROUNDS}`,
        CX,
        H / 2 + 90,
        { size: 23, fill: '#fff9ee', lineWidth: 7 },
      );
    }

    if (this.state === 'roundOver' || this.state === 'finished') {
      ctx.fillStyle = 'rgba(6, 5, 17, 0.25)';
      ctx.fillRect(0, 0, W, H);
    }

    ctx.restore();
  }

  _drawBeam(ctx, time) {
    const beam = this.beam;
    if (beam.phase !== 'charge' && beam.phase !== 'active') return;
    const half = this._beamHalfWidth();
    const topY = this.ufo.y + 22;
    const bottomY = ARENA.bottom;
    const x = this.ufo.x;
    const active = beam.phase === 'active';
    const pulse = 0.5 + 0.5 * Math.sin(time * 18);

    ctx.save();
    if (active) {
      // Soft outer glow.
      const outer = ctx.createLinearGradient(x - half - 24, 0, x + half + 24, 0);
      outer.addColorStop(0, 'rgba(156, 255, 110, 0)');
      outer.addColorStop(0.28, `rgba(156, 255, 110, ${0.14 + pulse * 0.06})`);
      outer.addColorStop(0.5, `rgba(214, 255, 196, ${0.34 + pulse * 0.08})`);
      outer.addColorStop(0.72, `rgba(156, 255, 110, ${0.14 + pulse * 0.06})`);
      outer.addColorStop(1, 'rgba(156, 255, 110, 0)');
      ctx.fillStyle = outer;
      ctx.fillRect(x - half - 24, topY, (half + 24) * 2, bottomY - topY);

      // Core column.
      const core = ctx.createLinearGradient(0, topY, 0, bottomY);
      core.addColorStop(0, `rgba(156, 255, 110, ${0.46 + pulse * 0.1})`);
      core.addColorStop(0.55, 'rgba(111, 246, 255, 0.2)');
      core.addColorStop(1, 'rgba(111, 246, 255, 0.06)');
      ctx.fillStyle = core;
      ctx.fillRect(x - half, topY, half * 2, bottomY - topY);

      // Edges.
      ctx.strokeStyle = `rgba(206, 255, 184, ${0.72 + pulse * 0.22})`;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(x - half, topY);
      ctx.lineTo(x - half, bottomY);
      ctx.moveTo(x + half, topY);
      ctx.lineTo(x + half, bottomY);
      ctx.stroke();

      // Energy chevrons travelling up the beam.
      ctx.strokeStyle = 'rgba(236, 255, 224, 0.5)';
      ctx.lineWidth = 3;
      const step = 56;
      const offset = (time * 150) % step;
      for (let y = bottomY - offset; y > topY + 10; y -= step) {
        const chevronWidth = Math.min(half * 0.55, 34);
        ctx.beginPath();
        ctx.moveTo(x - chevronWidth, y);
        ctx.lineTo(x, y - 15);
        ctx.lineTo(x + chevronWidth, y);
        ctx.stroke();
      }
    } else {
      // Warning column: amber hatching and dashed edges.
      ctx.fillStyle = `rgba(255, 210, 63, ${0.07 + pulse * 0.04})`;
      ctx.fillRect(x - half, topY, half * 2, bottomY - topY);
      ctx.strokeStyle = `rgba(255, 210, 63, ${0.62 + pulse * 0.22})`;
      ctx.lineWidth = 3;
      ctx.setLineDash([13, 10]);
      ctx.lineDashOffset = -time * 44;
      ctx.beginPath();
      ctx.moveTo(x - half, topY);
      ctx.lineTo(x - half, bottomY);
      ctx.moveTo(x + half, topY);
      ctx.lineTo(x + half, bottomY);
      ctx.stroke();
      ctx.setLineDash([]);
      // Warning labels at the mouth of the beam.
      drawOutlinedText(ctx, 'TRACTOR BEAM', x, topY + 26, {
        size: 15,
        fill: '#ffd23f',
        stroke: '#090713',
        lineWidth: 5,
      });
      drawOutlinedText(ctx, 'MOVE!', x, topY + 50, {
        size: 20,
        fill: '#fff9ee',
        stroke: '#090713',
        lineWidth: 6,
      });
    }
    ctx.restore();
  }

  _drawLockReticle(ctx, pilot, time) {
    const color = this.beam.phase === 'active' ? '#9cff6e' : '#ffd23f';
    const radius = 32 + Math.sin(time * 9) * 3;
    ctx.save();
    ctx.translate(pilot.x, pilot.y);
    ctx.rotate(time * 1.4);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.globalAlpha = 0.85;
    for (let i = 0; i < 4; i += 1) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(radius, -10);
      ctx.lineTo(radius, -radius + 5);
      ctx.lineTo(radius - 10, -radius);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawOrb(ctx, orb, time) {
    const speed = Math.hypot(orb.vx, orb.vy) || 1;
    const ux = orb.vx / speed;
    const uy = orb.vy / speed;
    const radius = orb.r + Math.sin(time * 12 + orb.wobble) * 1.1;

    ctx.save();
    // Tail.
    ctx.strokeStyle = 'rgba(255, 93, 143, 0.36)';
    ctx.lineWidth = radius * 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(orb.x - ux * 28, orb.y - uy * 28);
    ctx.lineTo(orb.x, orb.y);
    ctx.stroke();

    ctx.shadowColor = '#ff5d8f';
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#ff5d8f';
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, radius, 0, TAU);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffd7e5';
    ctx.beginPath();
    ctx.arc(orb.x - ux * 1.5, orb.y - uy * 1.5, radius * 0.48, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(orb.x, orb.y, radius + 2.5, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  _drawUfo(ctx, time) {
    const x = this.ufo.x;
    const y = this.ufo.y;
    const bob = Math.sin(time * 2.4) * 2.5;
    const alert = this.beam.phase === 'charge' || this.beam.phase === 'active';
    const blink = Math.sin(time * (alert ? 14 : 4.5)) > 0;

    ctx.save();
    ctx.translate(x, y + bob);

    // Under-glow.
    const glow = ctx.createRadialGradient(0, 10, 8, 0, 10, 84);
    glow.addColorStop(0, alert ? 'rgba(156, 255, 110, 0.32)' : 'rgba(110, 231, 255, 0.2)');
    glow.addColorStop(1, 'rgba(110, 231, 255, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 12, 86, 0, TAU);
    ctx.fill();

    // Underside engine glow.
    ctx.fillStyle = alert ? '#9cff6e' : '#6ee7ff';
    ctx.beginPath();
    ctx.ellipse(0, 22, 24 + (blink ? 3 : 0), 7, 0, 0, TAU);
    ctx.fill();

    // Saucer hull.
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#090713';
    const hull = ctx.createLinearGradient(0, -10, 0, 28);
    hull.addColorStop(0, '#e7ecff');
    hull.addColorStop(0.5, '#aeb5e0');
    hull.addColorStop(1, '#5b568f');
    ctx.fillStyle = hull;
    ctx.beginPath();
    ctx.ellipse(0, 9, 66, 21, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Rim stripe.
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 9, 66, 21, 0, 0, TAU);
    ctx.clip();
    ctx.fillStyle = 'rgba(9, 7, 19, 0.32)';
    ctx.fillRect(-70, 15, 140, 14);
    ctx.restore();

    // Rim lights.
    for (let i = 0; i < 7; i += 1) {
      const spread = (i - 3) / 3.4;
      const lx = spread * 48;
      const ly = 9 + Math.sqrt(Math.max(0, 1 - spread * spread)) * 13;
      const on = Math.sin(time * 6 + i * 1.25) > -0.1;
      ctx.fillStyle = on ? (i % 2 === 0 ? '#ffd23f' : '#ff6b9d') : '#3a3564';
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }

    // Dome.
    const dome = ctx.createRadialGradient(-10, -25, 3, 0, -10, 32);
    dome.addColorStop(0, '#d9ffe9');
    dome.addColorStop(0.45, alert ? '#9cff6e' : '#6ee7ff');
    dome.addColorStop(1, '#1c7b7b');
    ctx.fillStyle = dome;
    ctx.beginPath();
    ctx.arc(0, -3, 27, Math.PI, TAU);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.stroke();

    // Little alien silhouette in the dome.
    ctx.fillStyle = '#1a2b3d';
    ctx.beginPath();
    ctx.ellipse(0, -16, 11, 14, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#d9ffe9';
    ctx.beginPath();
    ctx.ellipse(-5, -17, 3.6, 5.4, -0.35, 0, TAU);
    ctx.ellipse(5, -17, 3.6, 5.4, 0.35, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#090713';
    ctx.beginPath();
    ctx.ellipse(-4.6, -16, 1.8, 3.2, -0.3, 0, TAU);
    ctx.ellipse(4.6, -16, 1.8, 3.2, 0.3, 0, TAU);
    ctx.fill();

    // Dome glass glint.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -3, 19, Math.PI * 1.12, Math.PI * 1.38);
    ctx.stroke();

    ctx.restore();
  }

  _drawPilot(ctx, pilot, time) {
    const blink = pilot.invuln > 0 && Math.floor(time * 16) % 2 === 0;
    const speed = Math.hypot(pilot.vx, pilot.vy);
    const fx = Math.cos(pilot.facing);
    const fy = Math.sin(pilot.facing);

    ctx.save();
    ctx.globalAlpha = blink ? 0.45 : 1;

    // Thruster jet behind the pilot when moving.
    if (speed > 42) {
      const jet = 12 + Math.sin(time * 26 + pilot.wobble) * 5 + Math.min(12, speed * 0.035);
      const bx = -fx;
      const by = -fy;
      ctx.save();
      ctx.strokeStyle = hexToRgba(pilot.color, 0.76);
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pilot.x + bx * 13, pilot.y + by * 13);
      ctx.lineTo(pilot.x + bx * (15 + jet), pilot.y + by * (15 + jet));
      ctx.stroke();
      ctx.strokeStyle = '#fff9ee';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pilot.x + bx * 13, pilot.y + by * 13);
      ctx.lineTo(pilot.x + bx * (15 + jet * 0.55), pilot.y + by * (15 + jet * 0.55));
      ctx.stroke();
      ctx.restore();
    }

    // Ground halo.
    ctx.save();
    ctx.globalAlpha *= 0.5;
    ctx.fillStyle = pilot.color;
    ctx.shadowColor = pilot.color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.ellipse(pilot.x, pilot.y + 15, 18, 6, 0, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Tether ring while being pulled by the beam.
    if (pilot.tether > 0.015) {
      ctx.save();
      ctx.rotate(0);
      ctx.strokeStyle = 'rgba(9, 7, 19, 0.72)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(pilot.x, pilot.y, pilot.r + 9, -Math.PI / 2, -Math.PI / 2 + TAU);
      ctx.stroke();
      const hue = pilot.tether > 0.7 ? '#ff6b6b' : (pilot.tether > 0.4 ? '#ffd23f' : '#9cff6e');
      ctx.strokeStyle = hue;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(pilot.x, pilot.y, pilot.r + 9, -Math.PI / 2, -Math.PI / 2 + TAU * pilot.tether);
      ctx.stroke();
      ctx.restore();
    }

    // Jetpack behind suit.
    ctx.save();
    ctx.translate(pilot.x, pilot.y);
    ctx.rotate(pilot.facing + Math.PI / 2);
    ctx.fillStyle = '#4b4478';
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(-10, 8, 20, 12, 4);
    ctx.fill();
    ctx.stroke();
    // Side boots / gloves.
    ctx.fillStyle = pilot.color;
    ctx.beginPath();
    ctx.arc(-15, 2, 6, 0, TAU);
    ctx.arc(15, 2, 6, 0, TAU);
    ctx.fill();
    ctx.stroke();
    // Suit body.
    ctx.fillStyle = pilot.color;
    ctx.beginPath();
    ctx.arc(0, 0, pilot.r, 0, TAU);
    ctx.fill();
    ctx.stroke();
    // Helmet shell.
    ctx.fillStyle = '#fff9ee';
    ctx.beginPath();
    ctx.arc(0, -3, 9, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.stroke();
    // Visor.
    ctx.fillStyle = '#151233';
    ctx.beginPath();
    ctx.ellipse(0, -4.4, 6, 4.8, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(126, 247, 255, 0.85)';
    ctx.beginPath();
    ctx.ellipse(-2, -5.8, 2.2, 1.2, -0.4, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Hearts above the pilot.
    const heartY = pilot.y - pilot.r - 22;
    const heartStart = pilot.x - 7.5;
    for (let i = 0; i < START_HEARTS; i += 1) {
      drawHeart(ctx, heartStart + i * 15, heartY, 14, pilot.color, i >= pilot.hearts);
    }

    // Name pill below the pilot.
    const nameY = pilot.y + pilot.r + 24;
    ctx.save();
    ctx.font = '900 13px "Arial Black", "Segoe UI", system-ui, sans-serif';
    const textWidth = ctx.measureText(pilot.name).width;
    ctx.fillStyle = pilot.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(pilot.x - textWidth / 2 - 8, nameY - 11, textWidth + 16, 21, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#090713';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pilot.name, pilot.x, nameY);
    ctx.restore();

    ctx.restore();
  }

  // ── HUD / BANNER ──────────────────────────────────────────────────────────

  _updateHud() {
    if (this._hudRound) {
      this._hudRound.textContent = this.round <= BASE_ROUNDS
        ? `Round ${this.round}/${BASE_ROUNDS}`
        : `Tiebreak ${this.round - BASE_ROUNDS}`;
    }
    if (this._hudAlive) {
      const count = this._aliveCount();
      this._hudAlive.textContent = count === 1 ? '1 adrift' : `${count} adrift`;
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
