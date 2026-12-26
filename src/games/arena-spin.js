/**
 * Arena Spin — dodge rotating sweeper blades and bump rivals into them.
 *
 * Every ring round drops 2–4 bumper pucks into a saw-blade pit. Touching a
 * blade costs a heart; DASH shoves a rival across the floor and into the
 * sweep. Last puck with a heart left takes +3. With 3–4 players the final
 * puck clipped earns +1. Three rounds, then sudden-spin tiebreaks.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  distance,
  normalize,
  pointSegmentDistance,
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
const CX = W / 2;
const CY = H / 2;
const RING_R = 238;
const HUB_R = 44;
const PUCK_R = 17;
const BLADE_HALF = 5.5;
const BLADE_START = HUB_R + 9;
const BLADE_END = RING_R - 14;
const START_HEARTS = 2;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 8;
const COUNTDOWN = 2.1;
const ROUND_OVER_DELAY = 1.85;
const STORM_START = 16;
const STORM_RAMP = 7;
const STORM_MAX_BONUS = 1.75;
const ACCEL = 700;
const MAX_SPEED = 208;
const DASH_SPEED = 570;
const DASH_TIME = 0.27;
const DASH_COOLDOWN = 1.78;
const SHOVE = 545;
const ROUND_WIN_POINTS = 3;
const RUNNER_UP_POINTS = 1;

/** Explicit three-tier bot brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    thinkEvery: 0.5,
    gapAwareness: 0.34,
    steerError: 0.5,
    safeLead: 0.2,
    dashChance: 0.2,
    dashRange: 126,
    radiusTarget: 126,
    dashSafety: 0.1,
    wanderChance: 0.26,
    nominateDanger: false,
  },
  medium: {
    thinkEvery: 0.22,
    gapAwareness: 0.8,
    steerError: 0.15,
    safeLead: 0.48,
    dashChance: 0.58,
    dashRange: 168,
    radiusTarget: 143,
    dashSafety: 0.55,
    wanderChance: 0.04,
    nominateDanger: true,
  },
  hard: {
    thinkEvery: 0.085,
    gapAwareness: 0.98,
    steerError: 0.032,
    safeLead: 0.74,
    dashChance: 0.9,
    dashRange: 198,
    radiusTarget: 152,
    dashSafety: 0.92,
    wanderChance: 0,
    nominateDanger: true,
  },
});

function rotateVector(x, y, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export class ArenaSpinGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.pucks = [];
    this.particles = [];
    this.round = 1;
    this.roundsPlayed = 0;
    this.roundWinners = [];
    this.roundHistory = [];
    this.roundOutOrder = [];
    this.state = 'idle';
    this.roundTimer = 0;
    this.bladeTime = 0;
    this.bladeBase = 0;
    this.bladeSpeed = 0.74;
    this.bladeBaseSpeed = 0.74;
    this.playTime = 0;
    this.stormActive = false;
    this.armCount = 3;
    this.bladeColor = '#35e3c3';
    this.gameTime = 0;
    this._ended = false;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._keyActionHeld = new Set();
    this._humanControls = new Map();
    this._humanDashQueue = new Set();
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
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game spin-game" data-spin-root>
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">BLADE PIT · SURVIVE THE SWEEP</span>
            <p class="arcade-subtitle">The blades never stop. Ride the gaps, then DASH a rival into the sweep.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-hud-round>Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-hud-alive>0 spinning</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap">
          <canvas class="arcade-canvas" width="${W}" height="${H}" data-canvas
            aria-label="Circular arena with rotating sweeper blades. Drag your pad to dodge and tap DASH to bump rivals into blades."></canvas>
          <div class="arcade-banner" data-banner aria-live="polite"></div>
          <span class="arcade-corner-tag">2 HEARTS</span>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your colour pad to skate the gaps, tap <b>DASH</b> to shoulder rivals.
          <span class="arcade-legend-keys"><strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U.</span>
        </p>
      </section>
    `;

    this._root = this.container.querySelector('[data-spin-root]');
    this._canvas = this.container.querySelector('[data-canvas]');
    this._ctx = this._canvas.getContext('2d');
    this._banner = this.container.querySelector('[data-banner]');
    this._hudRound = this.container.querySelector('[data-hud-round]');
    this._hudAlive = this.container.querySelector('[data-hud-alive]');

    const humans = this.players.filter((player) => !player.isAI);
    this._humanControls = new Map(humans.map((player) => [player.id, { x: 0, y: 0 }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'DASH',
      onVector: (playerId, x, y) => {
        const control = this._humanControls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
      },
      onAction: (playerId) => {
        if (this.state === 'playing') this._humanDashQueue.add(playerId);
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
    this._humanDashQueue.clear();
    this._deck?.reset();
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
    this._humanControls.clear();
    this.pucks = [];
    this.particles = [];
  }

  // ── ROUND FLOW ────────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this.state = 'countdown';
    this.roundTimer = COUNTDOWN;
    this.roundOutOrder = [];
    this.particles = [];
    this.bladeTime = 0;
    this.bladeBase = -Math.PI / 2;
    this.playTime = 0;
    this.stormActive = false;
    const n = this.players.length;
    this.armCount = n === 3 ? 3 : 4;
    const baseSpeed = Math.min(1.22, 0.74 + Math.max(0, roundNumber - 1) * 0.085);
    this.bladeBaseSpeed = baseSpeed;
    this.bladeSpeed = (roundNumber % 2 === 0 ? -1 : 1) * baseSpeed;
    const bladePalette = ['#35e3c3', '#ff6b9d', '#ffd23f', '#9b8cff'];
    this.bladeColor = bladePalette[(roundNumber - 1) % bladePalette.length];

    this._hideBanner();
    this._clearKeyboard();
    this._humanDashQueue.clear();
    this._deck?.reset();
    for (const control of this._humanControls.values()) {
      control.x = 0;
      control.y = 0;
    }

    const gapStep = TAU / this.armCount;
    const gapStride = this.armCount / n;
    this.pucks = this.players.map((player, index) => {
      const gapIndex = index * gapStride;
      const angle = this.bladeBase + (gapIndex + 0.5) * gapStep;
      let radius = 134;
      if (n === 4) radius = index % 2 === 0 ? 116 : 158;
      const x = CX + Math.cos(angle) * radius;
      const y = CY + Math.sin(angle) * radius;
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        x,
        y,
        vx: 0,
        vy: 0,
        r: PUCK_R,
        facing: angle + Math.PI / 2,
        alive: true,
        hearts: START_HEARTS,
        invuln: 0.55,
        stun: 0,
        dash: 0,
        dashCooldown: 0.4,
        inputX: 0,
        inputY: 0,
        wobble: rand(0, TAU),
        ai: {
          timer: rand(0.06, 0.3),
          moveX: 0,
          moveY: 0,
          dashDir: null,
          gapIndex: 0,
        },
      };
    });
    this._updateHud();
  }

  _endRound() {
    if (this.state !== 'playing') return;
    this.state = 'roundOver';
    this.roundTimer = ROUND_OVER_DELAY;
    this.roundsPlayed += 1;

    const alive = this.pucks.filter((puck) => puck.alive);
    const winner = alive[0] || null;
    const runnerUpId = this.players.length >= 3 && this.roundOutOrder.length > 0
      ? this.roundOutOrder[this.roundOutOrder.length - 1]
      : null;

    const awards = [];
    if (winner) {
      this._addScore(winner.id, ROUND_WIN_POINTS);
      awards.push({ id: winner.id, points: ROUND_WIN_POINTS, reason: 'spinWinner' });
    }
    if (runnerUpId && runnerUpId !== winner?.id) {
      this._addScore(runnerUpId, RUNNER_UP_POINTS);
      awards.push({ id: runnerUpId, points: RUNNER_UP_POINTS, reason: 'runnerUp' });
    }
    this.roundWinners.push(winner?.id || null);
    this.roundHistory.push({
      round: this.round,
      winnerId: winner?.id || null,
      eliminationOrder: [...this.roundOutOrder],
      awards,
    });

    if (winner) {
      const runnerUp = runnerUpId ? this.getPlayer(runnerUpId) : null;
      const extra = runnerUp ? ` · ${runnerUp.name} +${RUNNER_UP_POINTS}` : '';
      this._setBanner(`${winner.name} survives the spin! +${ROUND_WIN_POINTS}${extra}`, 'win', ROUND_OVER_DELAY - 0.2);
    } else {
      this._setBanner('The blades cleared the floor!', 'danger', ROUND_OVER_DELAY - 0.2);
    }
    for (const puck of this.pucks) {
      puck.inputX = 0;
      puck.inputY = 0;
    }
    this._updateHud();
  }

  _updateBladeStorm() {
    const elapsed = this.playTime - STORM_START;
    if (elapsed <= 0) return;
    if (!this.stormActive) {
      this.stormActive = true;
      this._setBanner('BLADE STORM — THE SWEEP ACCELERATES!', 'danger', 1.4);
    }
    const sign = Math.sign(this.bladeBaseSpeed) || 1;
    const bonus = Math.min(STORM_MAX_BONUS, (elapsed / STORM_RAMP) * STORM_MAX_BONUS);
    this.bladeSpeed = sign * (this.bladeBaseSpeed + bonus);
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
        ? `${names} danced through the blades${tiebreakUsed ? ' and won the sudden-spin tiebreak' : ' across three rounds'}.`
        : 'The sweeper blades took everyone.',
      meta: {
        roundHistory: this.roundHistory,
        roundWinners: [...this.roundWinners],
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
    if (this._bannerHideAt && this.gameTime >= this._bannerHideAt) this._hideBanner();

    if (this.state === 'countdown') {
      this.roundTimer -= dt;
      if (this.roundTimer <= 0) {
        this.state = 'playing';
        this.roundTimer = 0;
        for (const puck of this.pucks) {
          puck.dashCooldown = Math.max(puck.dashCooldown, 0.25);
          puck.invuln = Math.max(puck.invuln, 0.45);
        }
        this._setBanner('SPIN!', 'go', 0.85);
      }
    } else if (this.state === 'playing') {
      this.playTime += dt;
      this._updateBladeStorm();
      this.bladeTime += dt;
      this._pollHumans();
      this._updatePucks(dt);
      this._resolvePuckCollisions();
      this._constrainPucks();
      this._updateBlades();
      this._updateCooldownButtons();
    } else if (this.state === 'roundOver') {
      this.roundTimer -= dt;
      this.bladeTime += dt * 0.35;
      for (const puck of this.pucks) {
        if (!puck.alive) continue;
        puck.vx *= Math.exp(-5 * dt);
        puck.vy *= Math.exp(-5 * dt);
        puck.x += puck.vx * dt;
        puck.y += puck.vy * dt;
      }
      this._constrainPucks();
      if (this.roundTimer <= 0) this._advanceAfterRound();
    }

    stepParticles(this.particles, dt, 2.5);
  }

  _pollHumans() {
    const humans = this.players.filter((player) => !player.isAI);
    humans.forEach((player, index) => {
      const puck = this.pucks.find((entry) => entry.id === player.id);
      if (!puck || !puck.alive) return;
      const deckControl = this._humanControls.get(player.id) || { x: 0, y: 0 };
      const layout = KEY_LAYOUTS[index];
      const keyVector = readKeyVector(this._keys, layout);
      let x = deckControl.x;
      let y = deckControl.y;
      if (Math.hypot(keyVector.x, keyVector.y) > 0.05) {
        x = keyVector.x;
        y = keyVector.y;
      }
      puck.inputX = x;
      puck.inputY = y;

      const actionDown = isAnyKeyDown(this._keys, layout.action);
      if (actionDown && !this._keyActionHeld.has(player.id)) {
        this._keyActionHeld.add(player.id);
        this._humanDashQueue.add(player.id);
      } else if (!actionDown) {
        this._keyActionHeld.delete(player.id);
      }

      if (this._humanDashQueue.has(player.id)) {
        this._humanDashQueue.delete(player.id);
        const length = Math.hypot(x, y);
        const dirX = length > 0.2 ? x / length : Math.cos(puck.facing);
        const dirY = length > 0.2 ? y / length : Math.sin(puck.facing);
        this._tryDash(puck, dirX, dirY);
      }
    });
    this._humanDashQueue.clear();
  }

  _updatePucks(dt) {
    for (const puck of this.pucks) {
      if (!puck.alive) continue;
      puck.invuln = Math.max(0, puck.invuln - dt);
      puck.stun = Math.max(0, puck.stun - dt);
      puck.dash = Math.max(0, puck.dash - dt);
      puck.dashCooldown = Math.max(0, puck.dashCooldown - dt);
      puck.wobble += dt * 6;

      if (puck.isAI) {
        this._thinkAI(puck, dt);
        if (puck.ai.dashDir && puck.stun <= 0) {
          const dir = puck.ai.dashDir;
          puck.ai.dashDir = null;
          this._tryDash(puck, dir.x, dir.y);
        }
      }

      let inputX = puck.isAI ? puck.ai.moveX : puck.inputX;
      let inputY = puck.isAI ? puck.ai.moveY : puck.inputY;
      if (puck.stun > 0) { inputX = 0; inputY = 0; }
      const inputLength = Math.hypot(inputX, inputY);
      if (inputLength > 0.08) {
        puck.facing = Math.atan2(inputY, inputX);
        puck.vx += (inputX / inputLength) * ACCEL * Math.min(1, inputLength) * dt;
        puck.vy += (inputY / inputLength) * ACCEL * Math.min(1, inputLength) * dt;
      }
      const friction = Math.exp(-(puck.dash > 0 ? 2.05 : 3.3) * dt);
      puck.vx *= friction;
      puck.vy *= friction;
      const speedCap = puck.dash > 0 ? 610 : (puck.stun > 0 ? SHOVE + 40 : MAX_SPEED);
      const speed = Math.hypot(puck.vx, puck.vy);
      if (speed > speedCap) {
        puck.vx = (puck.vx / speed) * speedCap;
        puck.vy = (puck.vy / speed) * speedCap;
      }
      puck.x += puck.vx * dt;
      puck.y += puck.vy * dt;
    }
  }

  _tryDash(puck, dirX, dirY) {
    if (!puck.alive || puck.stun > 0 || puck.dashCooldown > 0 || puck.dash > 0) return false;
    const length = Math.hypot(dirX, dirY) || 1;
    const dx = dirX / length;
    const dy = dirY / length;
    if (puck.isAI && puck.difficulty !== 'easy') {
      // Basic safeguard: never launch straight through a blade at point-blank range.
      const safe = this._dashPathSafe(puck, dx, dy, puck.difficulty === 'hard' ? 0.7 : 0.35);
      if (!safe) return false;
    }
    puck.vx = puck.vx * 0.35 + dx * DASH_SPEED;
    puck.vy = puck.vy * 0.35 + dy * DASH_SPEED;
    puck.facing = Math.atan2(dy, dx);
    puck.dash = DASH_TIME;
    puck.dashCooldown = DASH_COOLDOWN;
    if (!this._reducedMotion) {
      spawnBurst(this.particles, puck.x - dx * 20, puck.y - dy * 20, puck.color, 7, {
        speed: 120,
        life: 0.32,
        size: 3.2,
        angle: Math.atan2(-dy, -dx),
        spread: 1.2,
      });
    }
    return true;
  }

  _dashPathSafe(puck, dx, dy, safety) {
    // Simulate the dash against blades at several points along its acceleration curve.
    const requiredClearance = 4 + safety * 10;
    for (const t of [0.1, 0.19, 0.27, 0.34]) {
      const reach = DASH_SPEED * t;
      const px = puck.x + dx * reach;
      const py = puck.y + dy * reach;
      const radial = Math.hypot(px - CX, py - CY);
      if (radial > RING_R - PUCK_R - 10) return false;
      const clearance = this._bladeInfo(px, py, t).clearance;
      if (clearance < requiredClearance) return false;
    }
    return true;
  }

  _resolvePuckCollisions() {
    for (let i = 0; i < this.pucks.length; i += 1) {
      const a = this.pucks[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.pucks.length; j += 1) {
        const b = this.pucks[j];
        if (!b.alive) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;
        if (dist >= minDist) continue;
        if (dist < 0.001) {
          dx = Math.cos(i + j * 1.7);
          dy = Math.sin(i + j * 1.7);
          dist = 0.001;
        }
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;
        a.x -= nx * overlap * 0.5;
        a.y -= ny * overlap * 0.5;
        b.x += nx * overlap * 0.5;
        b.y += ny * overlap * 0.5;

        const aDashing = a.dash > 0;
        const bDashing = b.dash > 0;
        const contactX = (a.x + b.x) / 2;
        const contactY = (a.y + b.y) / 2;

        if (aDashing && bDashing) {
          a.vx = a.vx * 0.15 - nx * 365;
          a.vy = a.vy * 0.15 - ny * 365;
          b.vx = b.vx * 0.15 + nx * 365;
          b.vy = b.vy * 0.15 + ny * 365;
          a.dash = 0;
          b.dash = 0;
          a.stun = Math.max(a.stun, 0.2);
          b.stun = Math.max(b.stun, 0.2);
          spawnBurst(this.particles, contactX, contactY, '#fff9ee', 12, { speed: 210, life: 0.42, size: 4 });
        } else if (aDashing || bDashing) {
          const attacker = aDashing ? a : b;
          const victim = aDashing ? b : a;
          const towardX = aDashing ? nx : -nx;
          const towardY = aDashing ? ny : -ny;
          victim.vx = victim.vx * 0.25 + towardX * SHOVE;
          victim.vy = victim.vy * 0.25 + towardY * SHOVE;
          victim.stun = Math.max(victim.stun, 0.32);
          attacker.vx = attacker.vx * 0.24 - towardX * 105;
          attacker.vy = attacker.vy * 0.24 - towardY * 105;
          attacker.dash = 0;
          attacker.dashCooldown = Math.max(attacker.dashCooldown, 0.95);
          spawnBurst(this.particles, contactX, contactY, attacker.color, 14, {
            speed: 240,
            life: 0.42,
            size: 4.1,
            angle: Math.atan2(towardY, towardX),
            spread: 2.1,
          });
        } else {
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          if (vn < 0) {
            const impulse = -(1.5 * vn) / 2;
            a.vx -= nx * impulse;
            a.vy -= ny * impulse;
            b.vx += nx * impulse;
            b.vy += ny * impulse;
          }
        }
      }
    }
  }

  _constrainPucks() {
    for (const puck of this.pucks) {
      if (!puck.alive) continue;
      // Solid outer rim
      const dx = puck.x - CX;
      const dy = puck.y - CY;
      const radial = Math.hypot(dx, dy) || 1;
      const maxRadial = RING_R - puck.r - 4;
      if (radial > maxRadial) {
        const nx = dx / radial;
        const ny = dy / radial;
        puck.x = CX + nx * maxRadial;
        puck.y = CY + ny * maxRadial;
        const vn = puck.vx * nx + puck.vy * ny;
        if (vn > 0) {
          puck.vx -= vn * nx * 1.45;
          puck.vy -= vn * ny * 1.45;
        }
      }
      // Solid centre hub
      const hx = puck.x - CX;
      const hy = puck.y - CY;
      const hubDist = Math.hypot(hx, hy) || 1;
      const minRadial = HUB_R + puck.r + 4;
      if (hubDist < minRadial) {
        const nx = hx / hubDist;
        const ny = hy / hubDist;
        puck.x = CX + nx * minRadial;
        puck.y = CY + ny * minRadial;
        const vn = puck.vx * nx + puck.vy * ny;
        if (vn < 0) {
          puck.vx -= vn * nx * 1.3;
          puck.vy -= vn * ny * 1.3;
        }
      }
    }
  }

  _updateBlades() {
    for (const puck of this.pucks) {
      if (!puck.alive || puck.invuln > 0) continue;
      const info = this._bladeInfo(puck.x, puck.y, 0);
      if (info.clearance > 0) continue;

      puck.hearts -= 1;
      puck.invuln = 1.25;
      puck.stun = Math.max(puck.stun, 0.16);

      // Swept along the blade's rotation, plus a little outward kick.
      const rx = info.closestX - CX;
      const ry = info.closestY - CY;
      const radial = Math.hypot(rx, ry) || 1;
      const sign = Math.sign(this.bladeSpeed) || 1;
      const tangentX = (-ry / radial) * sign;
      const tangentY = (rx / radial) * sign;
      puck.vx = puck.vx * 0.2 + tangentX * 250 + (rx / radial) * 105;
      puck.vy = puck.vy * 0.2 + tangentY * 250 + (ry / radial) * 105;
      spawnBurst(this.particles, puck.x, puck.y, this.bladeColor, 14, {
        speed: 240,
        life: 0.46,
        size: 4,
        angle: Math.atan2(tangentY, tangentX),
        spread: 1.9,
      });
      spawnBurst(this.particles, puck.x, puck.y, '#fff9ee', 6, { speed: 140, life: 0.3, size: 3 });

      if (puck.hearts <= 0) {
        this._eliminatePuck(puck);
        if (this.state !== 'playing') return;
      } else {
        this._setBanner(`${puck.name} clipped! ${puck.hearts} heart left`, 'danger', 0.8);
      }
    }
  }

  _eliminatePuck(puck) {
    if (!puck.alive) return;
    puck.alive = false;
    puck.hearts = 0;
    puck.vx = 0;
    puck.vy = 0;
    this.roundOutOrder.push(puck.id);
    spawnBurst(this.particles, puck.x, puck.y, puck.color, 22, { speed: 270, life: 0.62, size: 4.8 });
    spawnBurst(this.particles, puck.x, puck.y, this.bladeColor, 12, { speed: 190, life: 0.42, size: 3.8 });
    this._setBanner(`${puck.name} is swept out!`, 'danger', 1.0);
    this._updateHud();
    const remaining = this.pucks.filter((entry) => entry.alive);
    if (remaining.length <= 1) this._endRound();
  }

  /**
   * Signed clearance from a point to the nearest blade edge at bladeTime + tau.
   * Negative means the point is inside a blade's sweep thickness.
   */
  _bladeInfo(x, y, tau = 0) {
    const time = this.bladeTime + tau;
    const step = TAU / this.armCount;
    let best = Infinity;
    let closestX = x;
    let closestY = y;
    let bestAngle = 0;
    for (let i = 0; i < this.armCount; i += 1) {
      const angle = this.bladeBase + (time * this.bladeSpeed) + i * step;
      const ax = CX + Math.cos(angle) * BLADE_START;
      const ay = CY + Math.sin(angle) * BLADE_START;
      const bx = CX + Math.cos(angle) * BLADE_END;
      const by = CY + Math.sin(angle) * BLADE_END;
      const d = pointSegmentDistance(x, y, ax, ay, bx, by);
      const clearance = d - (PUCK_R + BLADE_HALF);
      if (clearance < best) {
        best = clearance;
        bestAngle = angle;
        const abx = bx - ax;
        const aby = by - ay;
        const lenSq = abx * abx + aby * aby;
        const t = clampNumber(((x - ax) * abx + (y - ay) * aby) / lenSq, 0, 1);
        closestX = ax + abx * t;
        closestY = ay + aby * t;
      }
    }
    return { clearance: best, closestX, closestY, armAngle: bestAngle };
  }

  _updateCooldownButtons() {
    if (!this._deck) return;
    for (const puck of this.pucks) {
      if (puck.isAI) continue;
      this._deck.setCooldown(puck.id, !puck.alive || puck.dashCooldown > 0.12);
    }
  }

  // ── AI ────────────────────────────────────────────────────────────────────

  _thinkAI(puck, dt) {
    const ai = puck.ai;
    ai.timer -= dt;
    if (ai.timer > 0) return;
    const strategy = AI_STRATEGY[puck.difficulty] || AI_STRATEGY.easy;
    ai.timer = strategy.thinkEvery * rand(0.88, 1.14);

    const radialX = puck.x - CX;
    const radialY = puck.y - CY;
    const radial = Math.hypot(radialX, radialY) || 1;
    const currentAngle = Math.atan2(radialY, radialX);
    const step = TAU / this.armCount;

    // Pick the rotating gap that will be closest to us at the look-ahead time.
    let bestGap = 0;
    let bestDiff = Infinity;
    const futureBase = this.bladeBase + (this.bladeTime + strategy.safeLead) * this.bladeSpeed;
    for (let k = 0; k < this.armCount; k += 1) {
      const gapAngle = futureBase + (k + 0.5) * step;
      const delta = Math.abs(((currentAngle - gapAngle + Math.PI * 3) % TAU) - Math.PI);
      if (delta < bestDiff) {
        bestDiff = delta;
        bestGap = k;
      }
    }
    ai.gapIndex = bestGap;

    const targetAngle = futureBase + (bestGap + 0.5) * step;
    const radiusTarget = strategy.radiusTarget + (puck.difficulty === 'hard' ? 6 : 0);
    const targetX = CX + Math.cos(targetAngle) * radiusTarget;
    const targetY = CY + Math.sin(targetAngle) * radiusTarget;
    let toTarget = normalize(targetX - puck.x, targetY - puck.y);
    if (toTarget.length === 0) toTarget = { x: Math.cos(targetAngle + Math.PI / 2), y: Math.sin(targetAngle + Math.PI / 2) };

    // Panic correction: if any blade is about to sweep our exact spot, shift along the gap.
    const nearClearance = this._bladeInfo(puck.x, puck.y, 0).clearance;
    const soonClearance = this._bladeInfo(puck.x, puck.y, 0.16).clearance;
    if ((nearClearance < 12 || soonClearance < 4) && strategy.gapAwareness > 0.4) {
      const tangentAngle = targetAngle + Math.PI / 2 + (this.bladeSpeed < 0 ? Math.PI : 0);
      const urgentX = puck.x + Math.cos(tangentAngle) * 52;
      const urgentY = puck.y + Math.sin(tangentAngle) * 52;
      const urgent = normalize(CX + Math.cos(targetAngle) * radiusTarget - urgentX, CY + Math.sin(targetAngle) * radiusTarget - urgentY);
      toTarget = normalize(urgent.x * 0.65 + toTarget.x * 0.35, urgent.y * 0.65 + toTarget.y * 0.35);
    }

    let moveX = toTarget.x * strategy.gapAwareness;
    let moveY = toTarget.y * strategy.gapAwareness;
    if (Math.random() < strategy.wanderChance) {
      const angle = rand(0, TAU);
      moveX += Math.cos(angle) * (1 - strategy.gapAwareness);
      moveY += Math.sin(angle) * (1 - strategy.gapAwareness);
    } else {
      // A small tangent drift helps bots ride the rotation instead of fighting it.
      const drift = 0.22 * (1 - strategy.gapAwareness);
      moveX += Math.cos(targetAngle + Math.PI / 2) * drift;
      moveY += Math.sin(targetAngle + Math.PI / 2) * drift;
    }

    // Stay off the rim and hub.
    if (radial > RING_R - 44) {
      moveX -= (radialX / radial) * 0.7;
      moveY -= (radialY / radial) * 0.7;
    } else if (radial < HUB_R + 38) {
      moveX += (radialX / radial) * 0.6;
      moveY += (radialY / radial) * 0.6;
    }

    if (strategy.steerError > 0) {
      const rotated = rotateVector(moveX, moveY, rand(-strategy.steerError, strategy.steerError));
      moveX = rotated.x;
      moveY = rotated.y;
    }
    const move = normalize(moveX, moveY);
    ai.moveX = move.x;
    ai.moveY = move.y;

    // Dash planning
    let dashDir = null;
    if (puck.dashCooldown <= 0 && puck.stun <= 0) {
      const rivals = this.pucks.filter((entry) => entry.alive && entry.id !== puck.id);
      let victim = null;
      let bestCost = Infinity;
      for (const rival of rivals) {
        const d = distance(puck.x, puck.y, rival.x, rival.y);
        if (d > strategy.dashRange || d < 26) continue;
        const lowHearts = (START_HEARTS - rival.hearts) * 58;
        const blind = rival.invuln > 0.3 ? 70 : 0;
        const cost = d + lowHearts + blind;
        if (cost < bestCost) {
          bestCost = cost;
          victim = rival;
        }
      }
      if (victim) {
        const lead = puck.difficulty === 'easy' ? 0 : 0.14;
        const predX = victim.x + victim.vx * lead;
        const predY = victim.y + victim.vy * lead;
        const dir = normalize(predX - puck.x, predY - puck.y);
        if (dir.length > 0) {
          const dirX = dir.x;
          const dirY = dir.y;
          // Where will the victim land after a clean shove?
          const pushX = predX + (predX - puck.x) / Math.max(1, distance(puck.x, puck.y, predX, predY)) * 86 + victim.vx * 0.18;
          const pushY = predY + (predY - puck.y) / Math.max(1, distance(puck.x, puck.y, predX, predY)) * 86 + victim.vy * 0.18;
          const postDanger = this._bladeInfo(pushX, pushY, 0.3).clearance;
          const selfAheadX = puck.x + dirX * 78;
          const selfAheadY = puck.y + dirY * 78;
          const selfClear = this._bladeInfo(selfAheadX, selfAheadY, 0.25).clearance;
          const inBounds = Math.hypot(selfAheadX - CX, selfAheadY - CY) < RING_R - PUCK_R - 8;
          const selfSafe = inBounds && selfClear > (puck.difficulty === 'hard' ? 12 : 4);

          let wantsDash;
          if (strategy.nominateDanger) {
            const dangerTrigger = puck.difficulty === 'hard' ? 44 : 24;
            const opportunistic = puck.difficulty === 'hard' ? 0.22 : 0.14;
            wantsDash = Math.random() < (postDanger < dangerTrigger ? strategy.dashChance : opportunistic);
          } else {
            wantsDash = Math.random() < strategy.dashChance;
          }
          const pathSafe = puck.difficulty === 'easy'
            || this._dashPathSafe(puck, dirX, dirY, strategy.dashSafety);
          if (wantsDash && selfSafe && pathSafe) {
            dashDir = { x: dirX, y: dirY };
          }
        }
      }
    }
    ai.dashDir = dashDir;
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _render() {
    if (!this._ctx || !this._canvas) return;
    const ctx = this._ctx;
    fitArcadeCanvas(this._canvas, ctx, W, H);
    const time = this.gameTime;

    // Arena backdrop
    const bg = ctx.createRadialGradient(CX, CY, 30, CX, CY, 610);
    bg.addColorStop(0, '#1a1c48');
    bg.addColorStop(0.48, '#11102d');
    bg.addColorStop(1, '#070612');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Ambient grid dots
    ctx.save();
    ctx.globalAlpha = 0.14;
    for (let i = 0; i < 18; i += 1) {
      const a = (i / 18) * TAU + time * 0.02;
      ctx.fillStyle = i % 2 === 0 ? this.bladeColor : '#ffd23f';
      ctx.beginPath();
      ctx.arc(CX + Math.cos(a) * 312, CY + Math.sin(a) * 268, 3, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Outer pit ring with hazard ticks
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#f2eadb';
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R + 17, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#090713';
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R + 13, 0, TAU);
    ctx.fill();

    // Hazard stripes on the outer rim
    ctx.save();
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R + 11, 0, TAU);
    ctx.arc(CX, CY, RING_R + 1, 0, TAU, true);
    ctx.clip();
    ctx.fillStyle = this.bladeColor;
    ctx.fillRect(CX - RING_R - 16, CY - RING_R - 16, RING_R * 2 + 32, RING_R * 2 + 32);
    ctx.fillStyle = '#141026';
    for (let i = 0; i < 48; i += 1) {
      ctx.save();
      ctx.translate(CX, CY);
      ctx.rotate((i / 48) * TAU + time * 0.12);
      ctx.fillRect(RING_R + 1, -3, 12, 7);
      ctx.restore();
    }
    ctx.restore();

    // Arena disc
    const disc = ctx.createRadialGradient(CX, CY, 20, CX, CY, RING_R);
    disc.addColorStop(0, '#221b4a');
    disc.addColorStop(0.5, '#151132');
    disc.addColorStop(1, '#0d0a22');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#090713';
    ctx.stroke();

    // Floor rings + radial spokes
    ctx.save();
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R - 1, 0, TAU);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 2;
    for (let r = 74; r < RING_R; r += 43) {
      ctx.beginPath();
      ctx.arc(CX, CY, r, 0, TAU);
      ctx.stroke();
    }
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * TAU;
      ctx.beginPath();
      ctx.moveTo(CX + Math.cos(a) * (HUB_R + 6), CY + Math.sin(a) * (HUB_R + 6));
      ctx.lineTo(CX + Math.cos(a) * RING_R, CY + Math.sin(a) * RING_R);
      ctx.stroke();
    }
    // Rotation direction arrows near the rim
    const dir = Math.sign(this.bladeSpeed) || 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU + 0.4;
      const rr = RING_R - 30;
      const px = CX + Math.cos(a) * rr;
      const py = CY + Math.sin(a) * rr;
      const tangent = a + dir * Math.PI / 2;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(tangent);
      ctx.beginPath();
      ctx.moveTo(-9, -6);
      ctx.lineTo(6, 0);
      ctx.lineTo(-9, 6);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // Blade sweep ghost trails
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.armCount; i += 1) {
      const angle = this.bladeBase + this.bladeTime * this.bladeSpeed + i * (TAU / this.armCount);
      const fade = Math.sign(this.bladeSpeed) * -0.16;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(CX + Math.cos(angle + fade) * BLADE_START, CY + Math.sin(angle + fade) * BLADE_START);
      ctx.lineTo(CX + Math.cos(angle + fade) * BLADE_END, CY + Math.sin(angle + fade) * BLADE_END);
      ctx.stroke();
    }
    ctx.restore();

    // Sweeper blades
    for (let i = 0; i < this.armCount; i += 1) {
      const angle = this.bladeBase + this.bladeTime * this.bladeSpeed + i * (TAU / this.armCount);
      const ax = CX + Math.cos(angle) * BLADE_START;
      const ay = CY + Math.sin(angle) * BLADE_START;
      const bx = CX + Math.cos(angle) * BLADE_END;
      const by = CY + Math.sin(angle) * BLADE_END;
      const gx = CX + Math.cos(angle) * ((BLADE_START + BLADE_END) / 2);
      const gy = CY + Math.sin(angle) * ((BLADE_START + BLADE_END) / 2);

      ctx.save();
      ctx.shadowColor = this.bladeColor;
      ctx.shadowBlur = 18;
      const bladeGrad = ctx.createLinearGradient(ax, ay, bx, by);
      bladeGrad.addColorStop(0, '#fff9ee');
      bladeGrad.addColorStop(0.32, this.bladeColor);
      bladeGrad.addColorStop(1, this.bladeColor);
      ctx.strokeStyle = bladeGrad;
      ctx.lineWidth = BLADE_HALF * 2 + 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.restore();

      // Dark spine + teeth to make the blade read clearly at phone size
      ctx.strokeStyle = 'rgba(9, 7, 19, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(angle);
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(0, 0, 10, 0, TAU);
      ctx.fill();
      ctx.fillStyle = this.bladeColor;
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Spiked tip
      ctx.fillStyle = '#fff9ee';
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bx, by, 7, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }

    // Centre hub spinner
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    const hub = ctx.createRadialGradient(CX - 12, CY - 14, 5, CX, CY, HUB_R);
    hub.addColorStop(0, '#5a5678');
    hub.addColorStop(0.55, '#332c52');
    hub.addColorStop(1, '#17122c');
    ctx.fillStyle = hub;
    ctx.beginPath();
    ctx.arc(CX, CY, HUB_R, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#090713';
    ctx.beginPath();
    ctx.arc(CX, CY, HUB_R, 0, TAU);
    ctx.stroke();
    ctx.save();
    ctx.translate(CX, CY);
    ctx.rotate(-this.bladeTime * this.bladeSpeed * 1.4);
    ctx.strokeStyle = this.bladeColor;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i += 1) {
      ctx.rotate(TAU / 3);
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, 1.3);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    // Pucks
    for (const puck of this.pucks) {
      if (puck.alive) this._drawPuck(ctx, puck, time);
    }

    drawParticles(ctx, this.particles);

    // Countdown overlay
    if (this.state === 'countdown') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.44)';
      ctx.fillRect(0, 0, W, H);
      const count = Math.max(1, Math.ceil(this.roundTimer));
      const pulse = 1 + (1 - (this.roundTimer % 1)) * 0.12;
      ctx.save();
      ctx.translate(CX, CY - 24);
      ctx.scale(pulse, pulse);
      drawOutlinedText(ctx, String(count), 0, 0, {
        size: 150,
        fill: this.bladeColor,
        stroke: '#090713',
        lineWidth: 18,
      });
      ctx.restore();
      drawOutlinedText(
        ctx,
        this.round > BASE_ROUNDS ? 'SUDDEN-SPIN TIEBREAK · READ THE GAPS' : `ROUND ${this.round} · READ THE GAPS`,
        CX,
        CY + 92,
        { size: 23, fill: '#fff9ee', lineWidth: 7 },
      );
    }

    if (this.state === 'roundOver') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.22)';
      ctx.fillRect(0, 0, W, H);
    }
  }

  _drawPuck(ctx, puck, time) {
    const spd = Math.hypot(puck.vx, puck.vy);
    const dashing = puck.dash > 0;
    const blinking = puck.invuln > 0 && Math.floor(time * 16 + puck.wobble) % 2 === 0;
    const bob = Math.sin(time * 7 + puck.wobble) * (spd > 20 ? 2 : 0.9);

    // Player colour aura
    ctx.save();
    ctx.globalAlpha = blinking ? 0.4 : 0.9;
    ctx.strokeStyle = puck.color;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(puck.x, puck.y + 4, puck.r + 9 + Math.sin(time * 4 + puck.wobble) * 1.5, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Dash streaks
    if (dashing) {
      const speed = spd || 1;
      const ux = puck.vx / speed;
      const uy = puck.vy / speed;
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = puck.color;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i += 1) {
        const off = (i - 1.5) * 10;
        const sx = puck.x - ux * 24 - uy * off;
        const sy = puck.y - uy * 24 + ux * off;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - ux * (24 + i * 5), sy - uy * (24 + i * 5));
        ctx.stroke();
      }
      ctx.restore();
    }

    // Shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.beginPath();
    ctx.ellipse(puck.x + 2, puck.y + puck.r * 0.9, puck.r * 0.98, puck.r * 0.4, 0, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.translate(puck.x, puck.y + bob);

    // Bumper tyre rim
    ctx.fillStyle = '#0f0b20';
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, puck.r + 3, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Body disc
    const body = ctx.createRadialGradient(-6, -7, 3, 0, 0, puck.r);
    body.addColorStop(0, '#fff9ee');
    body.addColorStop(0.25, puck.color);
    body.addColorStop(1, '#1a1433');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(0, 0, puck.r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Direction visor
    ctx.rotate(puck.facing);
    ctx.fillStyle = '#090713';
    ctx.beginPath();
    ctx.roundRect(2, -7, 11, 14, 4);
    ctx.fill();
    ctx.fillStyle = dashing ? '#fff9ee' : puck.color;
    ctx.beginPath();
    ctx.arc(8, 0, 3.6, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Dash cooldown arc
    if (puck.dashCooldown > 0.05) {
      const progress = clampNumber(puck.dashCooldown / DASH_COOLDOWN, 0, 1);
      ctx.beginPath();
      ctx.arc(puck.x, puck.y + bob, puck.r + 5, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
      ctx.strokeStyle = 'rgba(9, 7, 19, 0.6)';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Hearts
    for (let i = 0; i < START_HEARTS; i += 1) {
      drawHeart(
        ctx,
        puck.x + (i - (START_HEARTS - 1) / 2) * 17,
        puck.y - puck.r - 17,
        15,
        i < puck.hearts ? puck.color : '#403858',
        i >= puck.hearts,
      );
    }

    // Name plate
    const nameY = puck.y + puck.r + 25;
    ctx.save();
    ctx.font = '900 14px "Arial Black", "Segoe UI", system-ui, sans-serif';
    const width = ctx.measureText(puck.name).width;
    ctx.fillStyle = puck.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(puck.x - width / 2 - 9, nameY - 12, width + 18, 23, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#090713';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(puck.name, puck.x, nameY);
    ctx.restore();
  }

  // ── HUD / INPUT HELPERS ───────────────────────────────────────────────────

  _updateHud() {
    if (this._hudRound) {
      this._hudRound.textContent = this.round <= BASE_ROUNDS
        ? `Round ${this.round}/${BASE_ROUNDS}`
        : `Tiebreak ${this.round - BASE_ROUNDS}`;
    }
    if (this._hudAlive) {
      const alive = this.pucks.filter((puck) => puck.alive).length;
      this._hudAlive.textContent = this.state === 'roundOver'
        ? `${alive} spinning · blade break`
        : `${alive} spinning`;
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

  _onKeyDown(event) {
    if (isEditableTarget(event.target)) return;
    const humans = this.players.filter((player) => !player.isAI);
    const active = new Set();
    humans.forEach((player, index) => {
      const layout = KEY_LAYOUTS[index];
      if (!layout) return;
      for (const code of [...layout.up, ...layout.down, ...layout.left, ...layout.right, ...layout.action]) {
        active.add(code);
      }
    });
    if (active.has(event.code)) {
      event.preventDefault();
      this._keys.add(event.code);
    }
  }

  _clearKeyboard() {
    this._keys.clear();
    this._keyActionHeld.clear();
  }
}
