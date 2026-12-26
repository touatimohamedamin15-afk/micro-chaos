/**
 * Sumo Showdown — top-down ring shover for 2–4 players.
 *
 * Drag your rikishi around the dohyo and DASH into rivals to launch them past
 * the rope. Last wrestler inside takes the ring (+3). With 3–4 players the
 * final wrestler eliminated earns a +1 consolation point. Three rounds, then
 * sudden-ring tiebreaks while the lead is shared.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  distance,
  normalize,
  fitArcadeCanvas,
  drawOutlinedText,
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
const FIGHTER_R = 31;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 8;
const COUNTDOWN = 2.1;
const ROUND_OVER_DELAY = 1.85;
const ACCEL = 680;
const MAX_SPEED = 208;
const DASH_SPEED = 610;
const DASH_TIME = 0.3;
const DASH_COOLDOWN = 1.7;
const SHOVE = 840;
const ROUND_WIN_POINTS = 3;
const RUNNER_UP_POINTS = 1;

/** Explicit three-tier bot brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    thinkEvery: 0.52,
    steerError: 0.55,
    edgeCaution: 0.35,
    dashRange: 150,
    dashChance: 0.24,
    dashLead: 0,
    flankOffset: 0,
    wanderChance: 0.28,
    counterChance: 0,
  },
  medium: {
    thinkEvery: 0.24,
    steerError: 0.18,
    edgeCaution: 0.78,
    dashRange: 196,
    dashChance: 0.64,
    dashLead: 0.12,
    flankOffset: 14,
    wanderChance: 0.06,
    counterChance: 0.25,
  },
  hard: {
    thinkEvery: 0.11,
    steerError: 0.04,
    edgeCaution: 0.96,
    dashRange: 226,
    dashChance: 0.94,
    dashLead: 0.24,
    flankOffset: 20,
    wanderChance: 0,
    counterChance: 0.7,
  },
});

function rotateVector(x, y, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export class SumoGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.fighters = [];
    this.round = 1;
    this.roundsPlayed = 0;
    this.roundWinners = [];
    this.roundHistory = [];
    this.roundOutOrder = [];
    this.state = 'idle';
    this.roundTimer = 0;
    this.gameTime = 0;
    this.particles = [];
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
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game sumo-game" data-sumo-root>
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">DOHYO RUMBLE · LAST RIKISHI STANDING</span>
            <p class="arcade-subtitle">Shove every rival over the rope. Dash with timing — momentum can carry you out too.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-hud-round>Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-hud-alive>0 alive</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap">
          <canvas class="arcade-canvas" width="${W}" height="${H}" data-canvas
            aria-label="Top-down sumo ring. Drag your control pad to steer and tap DASH to charge rivals."></canvas>
          <div class="arcade-banner" data-banner aria-live="polite"></div>
          <span class="arcade-corner-tag">RING ${ROUND_WIN_POINTS} PTS</span>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your colour pad to move, tap <b>DASH</b> to lunge.
          <span class="arcade-legend-keys"><strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U.</span>
        </p>
      </section>
    `;

    this._root = this.container.querySelector('[data-sumo-root]');
    this._canvas = this.container.querySelector('[data-canvas]');
    this._ctx = this._canvas.getContext('2d');
    this._banner = this.container.querySelector('[data-banner]');
    this._hudRound = this.container.querySelector('[data-hud-round]');
    this._hudAlive = this.container.querySelector('[data-hud-alive]');
    this._reducedMotion = reduced;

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
    this.fighters = [];
    this.particles = [];
  }

  // ── ROUND FLOW ────────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this.state = 'countdown';
    this.roundTimer = COUNTDOWN;
    this.roundOutOrder = [];
    this.particles = [];
    this._humanDashQueue.clear();
    this._clearKeyboard();
    this._deck?.reset();
    this._hideBanner();

    const n = this.players.length;
    const baseAngle = n === 2 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / n;
    this.fighters = this.players.map((player, index) => {
      const angle = baseAngle + (index * TAU) / n;
      const radius = 132;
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
        r: FIGHTER_R,
        facing: Math.atan2(CY - y, CX - x),
        alive: true,
        stun: 0,
        dash: 0,
        dashCooldown: 0.35,
        wobble: rand(0, TAU),
        inputX: 0,
        inputY: 0,
        ai: {
          timer: rand(0.05, 0.2),
          moveX: 0,
          moveY: 0,
          dashDir: null,
          mode: 'steady',
        },
      };
    });

    for (const control of this._humanControls.values()) {
      control.x = 0;
      control.y = 0;
    }
    this._updateHud();
  }

  _endRound() {
    if (this.state !== 'playing') return;
    this.state = 'roundOver';
    this.roundTimer = ROUND_OVER_DELAY;

    const alive = this.fighters.filter((fighter) => fighter.alive);
    const winner = alive[0] || null;
    const eliminatedCount = this.roundOutOrder.length;
    const runnerUpId = this.players.length >= 3 && eliminatedCount > 0
      ? this.roundOutOrder[eliminatedCount - 1]
      : null;

    this.roundsPlayed += 1;
    const awards = [];
    if (winner) {
      this._addScore(winner.id, ROUND_WIN_POINTS);
      awards.push({ id: winner.id, points: ROUND_WIN_POINTS, reason: 'ringWinner' });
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
      this._setBanner(`${winner.name} takes the ring! +${ROUND_WIN_POINTS}${extra}`, 'win', ROUND_OVER_DELAY - 0.2);
    } else {
      this._setBanner('Ring cleared — no survivor!', 'danger', ROUND_OVER_DELAY - 0.2);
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
    const topScore = this._topScore();
    const totals = this.players.map((player) => ({
      ...player,
      score: this.scores.get(player.id) || 0,
    }));
    const winnerIds = topScore > 0 ? this._topPlayerIds(topScore) : [];
    const winners = totals.filter((player) => winnerIds.includes(player.id));
    const winnerNames = winners.map((player) => player.name).join(' & ');
    const tiebreakUsed = this.roundsPlayed > BASE_ROUNDS;
    this.emitGameOver({
      gameId: this.config?.gameId,
      players: totals,
      winnerIds,
      rounds: this.roundsPlayed,
      summary: winners.length
        ? `${winnerNames} ruled the dohyo${tiebreakUsed ? ' after a sudden-ring tiebreak' : ` across ${BASE_ROUNDS} rounds`}.`
        : 'Nobody stayed inside the rope.',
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
    if (this._bannerHideAt && this.gameTime >= this._bannerHideAt) {
      this._hideBanner();
    }

    if (this.state === 'countdown') {
      this.roundTimer -= dt;
      if (this.roundTimer <= 0) {
        this.state = 'playing';
        this.roundTimer = 0;
        for (const fighter of this.fighters) fighter.dashCooldown = 0.25;
        this._setBanner('HAJIME! GO!', 'go', 0.9);
      }
    } else if (this.state === 'playing') {
      this._pollHumans();
      this._updateFighters(dt);
      this._resolveCollisions();
      this._checkRingOuts();
      this._updateCooldownButtons();
    } else if (this.state === 'roundOver') {
      this.roundTimer -= dt;
      for (const fighter of this.fighters) {
        if (!fighter.alive) continue;
        fighter.vx *= Math.exp(-5 * dt);
        fighter.vy *= Math.exp(-5 * dt);
        fighter.x += fighter.vx * dt;
        fighter.y += fighter.vy * dt;
      }
      if (this.roundTimer <= 0) this._advanceAfterRound();
    }

    stepParticles(this.particles, dt, 2.6);
  }

  _pollHumans() {
    const humans = this.players.filter((player) => !player.isAI);
    humans.forEach((player, index) => {
      const fighter = this.fighters.find((entry) => entry.id === player.id);
      if (!fighter || !fighter.alive) return;
      const deckControl = this._humanControls.get(player.id) || { x: 0, y: 0 };
      const layout = KEY_LAYOUTS[index];
      const keyVector = readKeyVector(this._keys, layout);
      let x = deckControl.x;
      let y = deckControl.y;
      if (Math.hypot(keyVector.x, keyVector.y) > 0.05) {
        x = keyVector.x;
        y = keyVector.y;
      }
      fighter.inputX = x;
      fighter.inputY = y;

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
        const dirX = length > 0.2 ? x / length : Math.cos(fighter.facing);
        const dirY = length > 0.2 ? y / length : Math.sin(fighter.facing);
        this._tryDash(fighter, dirX, dirY);
      }
    });
    this._humanDashQueue.clear();
  }

  _updateFighters(dt) {
    for (const fighter of this.fighters) {
      if (!fighter.alive) continue;
      fighter.stun = Math.max(0, fighter.stun - dt);
      fighter.dash = Math.max(0, fighter.dash - dt);
      fighter.dashCooldown = Math.max(0, fighter.dashCooldown - dt);
      fighter.wobble += dt * (3 + Math.hypot(fighter.vx, fighter.vy) * 0.02);

      if (fighter.isAI) {
        this._thinkAI(fighter, dt);
        if (fighter.ai.dashDir && fighter.stun <= 0) {
          const dir = fighter.ai.dashDir;
          fighter.ai.dashDir = null;
          this._tryDash(fighter, dir.x, dir.y);
        }
      }

      let inputX = fighter.isAI ? fighter.ai.moveX : fighter.inputX;
      let inputY = fighter.isAI ? fighter.ai.moveY : fighter.inputY;
      if (fighter.stun > 0) {
        inputX = 0;
        inputY = 0;
      }
      const inputLength = Math.hypot(inputX, inputY);
      if (inputLength > 0.08) {
        fighter.facing = Math.atan2(inputY, inputX);
        fighter.vx += (inputX / Math.max(1, inputLength)) * ACCEL * Math.min(1, inputLength) * dt;
        fighter.vy += (inputY / Math.max(1, inputLength)) * ACCEL * Math.min(1, inputLength) * dt;
      }

      const friction = Math.exp(-(fighter.dash > 0 ? 2.05 : 3.25) * dt);
      fighter.vx *= friction;
      fighter.vy *= friction;
      const speedCap = fighter.dash > 0 ? DASH_SPEED : (fighter.stun > 0 ? SHOVE + 40 : MAX_SPEED);
      const speed = Math.hypot(fighter.vx, fighter.vy);
      if (speed > speedCap) {
        fighter.vx = (fighter.vx / speed) * speedCap;
        fighter.vy = (fighter.vy / speed) * speedCap;
      }
      fighter.x += fighter.vx * dt;
      fighter.y += fighter.vy * dt;
    }
  }

  _tryDash(fighter, dirX, dirY) {
    if (!fighter.alive || fighter.stun > 0 || fighter.dashCooldown > 0 || fighter.dash > 0) return false;
    const length = Math.hypot(dirX, dirY) || 1;
    const dx = dirX / length;
    const dy = dirY / length;
    fighter.vx = fighter.vx * 0.35 + dx * DASH_SPEED;
    fighter.vy = fighter.vy * 0.35 + dy * DASH_SPEED;
    fighter.facing = Math.atan2(dy, dx);
    fighter.dash = DASH_TIME;
    fighter.dashCooldown = DASH_COOLDOWN;
    if (!this._reducedMotion) {
      spawnBurst(this.particles, fighter.x - dx * 26, fighter.y - dy * 26, fighter.color, 8, {
        speed: 130,
        life: 0.35,
        size: 3.4,
        angle: Math.atan2(-dy, -dx),
        spread: 1.2,
      });
    }
    return true;
  }

  _resolveCollisions() {
    for (let i = 0; i < this.fighters.length; i += 1) {
      const a = this.fighters[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.fighters.length; j += 1) {
        const b = this.fighters[j];
        if (!b.alive) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;
        if (dist >= minDist) continue;
        if (dist < 0.001) {
          dx = Math.cos(i + j);
          dy = Math.sin(i + j);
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
          a.vx = a.vx * 0.15 - nx * 380;
          a.vy = a.vy * 0.15 - ny * 380;
          b.vx = b.vx * 0.15 + nx * 380;
          b.vy = b.vy * 0.15 + ny * 380;
          a.dash = 0;
          b.dash = 0;
          a.stun = Math.max(a.stun, 0.2);
          b.stun = Math.max(b.stun, 0.2);
          spawnBurst(this.particles, contactX, contactY, '#fff9ee', 14, { speed: 220, life: 0.45, size: 4 });
        } else if (aDashing || bDashing) {
          const attacker = aDashing ? a : b;
          const victim = aDashing ? b : a;
          const towardX = aDashing ? nx : -nx;
          const towardY = aDashing ? ny : -ny;
          victim.vx = victim.vx * 0.25 + towardX * SHOVE;
          victim.vy = victim.vy * 0.25 + towardY * SHOVE;
          victim.stun = Math.max(victim.stun, 0.34);
          attacker.vx = attacker.vx * 0.22 - towardX * 110;
          attacker.vy = attacker.vy * 0.22 - towardY * 110;
          attacker.dash = 0;
          attacker.dashCooldown = Math.max(attacker.dashCooldown, 0.95);
          spawnBurst(this.particles, contactX, contactY, attacker.color, 15, {
            speed: 250,
            life: 0.45,
            size: 4.2,
            angle: Math.atan2(towardY, towardX),
            spread: 2.1,
          });
          spawnBurst(this.particles, contactX, contactY, '#fff9ee', 6, {
            speed: 160,
            life: 0.3,
            size: 3.2,
          });
        } else {
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          if (vn < 0) {
            const impulse = -(1.55 * vn) / 2;
            a.vx -= nx * impulse;
            a.vy -= ny * impulse;
            b.vx += nx * impulse;
            b.vy += ny * impulse;
          }
        }
      }
    }
  }

  _checkRingOuts() {
    const alive = this.fighters.filter((fighter) => fighter.alive);
    if (alive.length <= 1) {
      this._endRound();
      return;
    }
    const radialOf = (fighter) => Math.hypot(fighter.x - CX, fighter.y - CY);
    const candidates = alive.filter((fighter) => radialOf(fighter) > RING_R);
    if (candidates.length === 0) return;

    let removable = candidates;
    if (candidates.length >= alive.length) {
      // Everyone crossed together: the wrestler closest to the centre hangs on.
      const survivor = [...candidates].sort((a, b) => radialOf(a) - radialOf(b))[0];
      removable = candidates.filter((fighter) => fighter !== survivor);
    }

    for (const fighter of removable) {
      if (this.fighters.filter((entry) => entry.alive).length <= 1) break;
      fighter.alive = false;
      fighter.vx = 0;
      fighter.vy = 0;
      fighter.dash = 0;
      fighter.stun = 0;
      this.roundOutOrder.push(fighter.id);
      const angle = Math.atan2(fighter.y - CY, fighter.x - CX);
      const edgeX = CX + Math.cos(angle) * RING_R;
      const edgeY = CY + Math.sin(angle) * RING_R;
      spawnBurst(this.particles, edgeX, edgeY, fighter.color, 18, {
        speed: 230,
        life: 0.6,
        size: 4.6,
        angle,
        spread: 1.8,
      });
      spawnBurst(this.particles, edgeX, edgeY, '#fff9ee', 8, { speed: 150, life: 0.4, size: 3 });
      if (this.state === 'playing') {
        this._setBanner(`${fighter.name} is out!`, 'danger', 0.9);
      }
    }

    this._updateHud();
    const remaining = this.fighters.filter((fighter) => fighter.alive);
    if (remaining.length <= 1) this._endRound();
  }

  _updateCooldownButtons() {
    if (!this._deck) return;
    for (const fighter of this.fighters) {
      if (fighter.isAI) continue;
      this._deck.setCooldown(fighter.id, !fighter.alive || fighter.dashCooldown > 0.12);
    }
  }

  // ── AI ────────────────────────────────────────────────────────────────────

  _thinkAI(fighter, dt) {
    const ai = fighter.ai;
    ai.timer -= dt;
    if (ai.timer > 0) return;
    const strategy = AI_STRATEGY[fighter.difficulty] || AI_STRATEGY.easy;
    ai.timer = strategy.thinkEvery * rand(0.86, 1.16);

    const radialX = fighter.x - CX;
    const radialY = fighter.y - CY;
    const radial = Math.hypot(radialX, radialY) || 1;
    const outX = radialX / radial;
    const outY = radialY / radial;
    const inX = -outX;
    const inY = -outY;
    const rivals = this.fighters.filter((entry) => entry.alive && entry.id !== fighter.id);
    if (rivals.length === 0) {
      ai.moveX = inX;
      ai.moveY = inY;
      return;
    }

    let moveX = inX;
    let moveY = inY;
    let dashDir = null;

    if (fighter.difficulty === 'easy') {
      // Deliberate mistakes: sometimes wander, sometimes chase lazily.
      const nearest = rivals.reduce((best, rival) => (
        !best || distance(fighter.x, fighter.y, rival.x, rival.y) < distance(fighter.x, fighter.y, best.x, best.y)
          ? rival
          : best
      ), null);
      if (Math.random() < strategy.wanderChance) {
        const angle = rand(0, TAU);
        moveX = Math.cos(angle);
        moveY = Math.sin(angle);
      } else {
        const toRival = normalize(nearest.x - fighter.x, nearest.y - fighter.y);
        const chase = rand(0, 0.38);
        moveX = inX * (1 - chase) + toRival.x * chase;
        moveY = inY * (1 - chase) + toRival.y * chase;
        if (radial > RING_R - 78) {
          moveX = inX;
          moveY = inY;
        }
      }
      if (nearest && fighter.dashCooldown <= 0) {
        const d = distance(fighter.x, fighter.y, nearest.x, nearest.y);
        if (d < strategy.dashRange && Math.random() < strategy.dashChance) {
          const dir = normalize(nearest.x - fighter.x, nearest.y - fighter.y);
          dashDir = rotateVector(dir.x, dir.y, rand(-strategy.steerError, strategy.steerError));
        }
      }
    } else {
      const target = this._pickTarget(fighter, rivals, strategy);
      const targetRadialX = target.x - CX;
      const targetRadialY = target.y - CY;
      const targetRadial = Math.hypot(targetRadialX, targetRadialY);
      let targetOutX = targetRadial > 18 ? targetRadialX / targetRadial : (target.x - fighter.x) / (Math.hypot(target.x - fighter.x, target.y - fighter.y) || 1);
      let targetOutY = targetRadial > 18 ? targetRadialY / targetRadial : (target.y - fighter.y) / (Math.hypot(target.x - fighter.x, target.y - fighter.y) || 1);

      const lead = strategy.dashLead;
      const predTargetX = target.x + target.vx * lead;
      const predTargetY = target.y + target.vy * lead;
      const spotRadius = Math.max(10, Math.hypot(predTargetX - CX, predTargetY - CY) - (FIGHTER_R * 2 + strategy.flankOffset) - (target.dash > 0 ? 8 : 0));
      const spotX = CX + targetOutX * spotRadius;
      const spotY = CY + targetOutY * spotRadius;

      const inDangerZone = radial > RING_R - (fighter.difficulty === 'hard' ? 108 : 92);
      const toSpotX = spotX - fighter.x;
      const toSpotY = spotY - fighter.y;
      const toSpotLength = Math.hypot(toSpotX, toSpotY);
      const toTarget = normalize(predTargetX - fighter.x, predTargetY - fighter.y);

      // Counter a rival's charge before getting flattened near the rope.
      const chargingRival = rivals.find((rival) => {
        if (rival.dash <= 0) return false;
        const d = distance(fighter.x, fighter.y, rival.x, rival.y);
        if (d > 172) return false;
        const dir = normalize(fighter.x - rival.x, fighter.y - rival.y);
        const speed = Math.hypot(rival.vx, rival.vy) || 1;
        return (rival.vx / speed) * dir.x + (rival.vy / speed) * dir.y > 0.62;
      });

      if (chargingRival && Math.random() < strategy.counterChance) {
        const away = normalize(fighter.x - chargingRival.x, fighter.y - chargingRival.y);
        // Sidestep perpendicular, choosing the lane that leads back toward centre.
        let sideX = -away.y;
        let sideY = away.x;
        if (sideX * inX + sideY * inY < 0) {
          sideX = -sideX;
          sideY = -sideY;
        }
        moveX = sideX * 0.78 + inX * 0.22;
        moveY = sideY * 0.78 + inY * 0.22;
        if (fighter.difficulty === 'hard' && fighter.dashCooldown <= 0 && radial < RING_R - 70) {
          dashDir = { x: sideX, y: sideY };
        }
      } else if (inDangerZone) {
        const caution = strategy.edgeCaution;
        const flankPull = 1 - caution;
        moveX = inX * caution + (toSpotLength > 4 ? toSpotX / toSpotLength : 0) * flankPull;
        moveY = inY * caution + (toSpotLength > 4 ? toSpotY / toSpotLength : 0) * flankPull;
      } else if (toSpotLength > 38) {
        moveX = toSpotX / toSpotLength;
        moveY = toSpotY / toSpotLength;
        if (fighter.difficulty === 'medium' && Math.random() < 0.08) {
          // Medium occasionally cuts a corner and charges early.
          moveX = moveX * 0.6 + toTarget.x * 0.4;
          moveY = moveY * 0.6 + toTarget.y * 0.4;
        }
      } else {
        moveX = toTarget.x;
        moveY = toTarget.y;
      }

      if (fighter.difficulty === 'hard') {
        // Hard keeps a razor-thin shooting lane open for a counter-dash.
        const orbit = toSpotLength > 22 && toSpotLength < 70 ? 0.16 : 0;
        moveX += -toTarget.y * orbit;
        moveY += toTarget.x * orbit;
      }

      const steerError = strategy.steerError;
      if (steerError > 0) {
        const rotated = rotateVector(moveX, moveY, rand(-steerError, steerError));
        moveX = rotated.x;
        moveY = rotated.y;
      }

      const distToTarget = distance(fighter.x, fighter.y, predTargetX, predTargetY);
      const dirToTarget = normalize(predTargetX - fighter.x, predTargetY - fighter.y);
      const pushAlignment = dirToTarget.x * targetOutX + dirToTarget.y * targetOutY;
      const dashDistance = 118;
      const projectedX = fighter.x + dirToTarget.x * dashDistance;
      const projectedY = fighter.y + dirToTarget.y * dashDistance;
      const projectedRadial = Math.hypot(projectedX - CX, projectedY - CY);
      const dots = dashDir ? dashDir.x * dirToTarget.x + dashDir.y * dirToTarget.y : 0;

      if (!dashDir && fighter.dashCooldown <= 0 && fighter.stun <= 0
        && distToTarget < strategy.dashRange && distToTarget > 24
        && pushAlignment > (fighter.difficulty === 'hard' ? 0.56 : 0.42)
        && projectedRadial < RING_R - 16
        && (fighter.difficulty !== 'hard' || radial < RING_R - 92 || dots > 0)
        && Math.random() < strategy.dashChance) {
        // Only launch outward when the attacker is not flirting with the rope.
        if (!(pushAlignment > 0.78 && radial > RING_R - 74)) {
          dashDir = { x: dirToTarget.x, y: dirToTarget.y };
        }
      }
    }

    const move = normalize(moveX, moveY);
    ai.moveX = move.x;
    ai.moveY = move.y;
    ai.dashDir = dashDir;
  }

  _pickTarget(fighter, rivals, strategy) {
    if (fighter.difficulty === 'medium') {
      return rivals.reduce((best, rival) => (
        !best || distance(fighter.x, fighter.y, rival.x, rival.y) < distance(fighter.x, fighter.y, best.x, best.y)
          ? rival
          : best
      ), null);
    }
    // Hard hunts whoever is closest to the rope, weighted by travel distance.
    let best = null;
    let bestCost = Infinity;
    for (const rival of rivals) {
      const rivalRadial = Math.hypot(rival.x - CX, rival.y - CY);
      const edgeRoom = RING_R - rivalRadial;
      const travel = distance(fighter.x, fighter.y, rival.x, rival.y);
      const vulnerability = (rival.dash > 0 ? 24 : 0) + (rival.stun > 0 ? 26 : 0);
      const cost = edgeRoom + travel * (0.34 - Math.min(0.08, strategy.steerError)) - vulnerability;
      if (cost < bestCost) {
        bestCost = cost;
        best = rival;
      }
    }
    return best || rivals[0];
  }

  // ── RENDERING ─────────────────────────────────────────────────────────────

  _render() {
    if (!this._ctx || !this._canvas) return;
    const ctx = this._ctx;
    fitArcadeCanvas(this._canvas, ctx, W, H);
    const time = this.gameTime;

    // Arena backdrop
    const bg = ctx.createRadialGradient(CX, CY, 40, CX, CY, 650);
    bg.addColorStop(0, '#2a1c52');
    bg.addColorStop(0.52, '#160f2c');
    bg.addColorStop(1, '#080611');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Spotlights / floor dots
    ctx.save();
    ctx.globalAlpha = 0.22;
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * TAU + Math.PI / 12;
      const x = CX + Math.cos(angle) * 330;
      const y = CY + Math.sin(angle) * 250;
      ctx.fillStyle = i % 2 === 0 ? '#ffd23f' : '#35e3c3';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Dohyo clay platform
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 12;
    const clay = ctx.createRadialGradient(CX - 40, CY - 70, 20, CX, CY, RING_R);
    clay.addColorStop(0, '#eab676');
    clay.addColorStop(0.62, '#c68a4a');
    clay.addColorStop(1, '#8f5a2d');
    ctx.fillStyle = clay;
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Platform edge + inner markings
    ctx.lineWidth = 9;
    ctx.strokeStyle = '#090713';
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R + 4, 0, TAU);
    ctx.stroke();

    ctx.save();
    ctx.globalAlpha = 0.22;
    ctx.strokeStyle = '#5c3517';
    ctx.lineWidth = 2;
    for (let r = 78; r < RING_R - 24; r += 42) {
      ctx.beginPath();
      ctx.arc(CX, CY, r, 0, TAU);
      ctx.stroke();
    }
    for (let i = 0; i < 16; i += 1) {
      const a = (i / 16) * TAU;
      ctx.beginPath();
      ctx.moveTo(CX + Math.cos(a) * 58, CY + Math.sin(a) * 58);
      ctx.lineTo(CX + Math.cos(a) * (RING_R - 16), CY + Math.sin(a) * (RING_R - 16));
      ctx.stroke();
    }
    ctx.restore();

    // Rope boundary (alternating arcade segments)
    ctx.lineWidth = 11;
    ctx.lineCap = 'butt';
    const segments = 24;
    for (let i = 0; i < segments; i += 1) {
      const start = (i / segments) * TAU + time * 0.04;
      ctx.strokeStyle = i % 2 === 0 ? '#ffd23f' : '#ff6b6b';
      ctx.beginPath();
      ctx.arc(CX, CY, RING_R - 4, start, start + TAU / segments - 0.025);
      ctx.stroke();
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#090713';
    ctx.beginPath();
    ctx.arc(CX, CY, RING_R - 10.5, 0, TAU);
    ctx.stroke();

    // Centre emblem
    ctx.save();
    ctx.translate(CX, CY);
    ctx.rotate(time * 0.05);
    ctx.globalAlpha = 0.17;
    ctx.strokeStyle = '#3c1f0a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, 54, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-32, 0);
    ctx.lineTo(32, 0);
    ctx.moveTo(0, -32);
    ctx.lineTo(0, 32);
    ctx.stroke();
    ctx.restore();
    drawOutlinedText(ctx, '道', CX, CY + 2, {
      size: 46,
      fill: 'rgba(255, 248, 234, 0.24)',
      lineWidth: 0,
      weight: 900,
    });

    // Start-position salt piles at the four cardinal points
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU - Math.PI / 2;
      const x = CX + Math.cos(a) * (RING_R - 26);
      const y = CY + Math.sin(a) * (RING_R - 26);
      ctx.fillStyle = 'rgba(255, 248, 234, 0.78)';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, TAU);
      ctx.fill();
    }

    // Fighters
    for (const fighter of this.fighters) {
      if (!fighter.alive) continue;
      this._drawFighter(ctx, fighter, time);
    }

    drawParticles(ctx, this.particles);

    // Countdown overlay
    if (this.state === 'countdown') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.42)';
      ctx.fillRect(0, 0, W, H);
      const count = Math.max(1, Math.ceil(this.roundTimer));
      const pulse = 1 + (1 - (this.roundTimer % 1)) * 0.12;
      ctx.save();
      ctx.translate(CX, CY - 18);
      ctx.scale(pulse, pulse);
      drawOutlinedText(ctx, String(count), 0, 0, {
        size: 150,
        fill: '#ffd23f',
        stroke: '#090713',
        lineWidth: 18,
      });
      ctx.restore();
      drawOutlinedText(ctx, this.round > BASE_ROUNDS ? 'SUDDEN RING TIEBREAK' : `ROUND ${this.round} · READY YOUR GRIP`, CX, CY + 96, {
        size: 23,
        fill: '#fff9ee',
        stroke: '#090713',
        lineWidth: 7,
      });
    }

    if (this.state === 'roundOver') {
      ctx.fillStyle = 'rgba(9, 7, 19, 0.2)';
      ctx.fillRect(0, 0, W, H);
    }
  }

  _drawFighter(ctx, fighter, time) {
    const isDashing = fighter.dash > 0;
    const stunned = fighter.stun > 0;
    const speed = Math.hypot(fighter.vx, fighter.vy);
    const bob = Math.sin(time * 8 + fighter.wobble) * (speed > 20 ? 2.2 : 1.1);

    // Player aura ring
    ctx.save();
    ctx.globalAlpha = 0.88;
    ctx.lineWidth = 4;
    ctx.strokeStyle = fighter.color;
    ctx.beginPath();
    ctx.arc(fighter.x, fighter.y + 5, fighter.r + 10 + Math.sin(time * 4 + fighter.wobble) * 1.5, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // Shadow
    ctx.fillStyle = 'rgba(9, 7, 19, 0.36)';
    ctx.beginPath();
    ctx.ellipse(fighter.x, fighter.y + fighter.r * 0.92, fighter.r * 0.92, fighter.r * 0.34, 0, 0, TAU);
    ctx.fill();

    // Dash streak
    if (isDashing) {
      const dirSpeed = Math.hypot(fighter.vx, fighter.vy) || 1;
      const dirX = fighter.vx / dirSpeed;
      const dirY = fighter.vy / dirSpeed;
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = fighter.color;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i += 1) {
        const offset = (i - 1.5) * 13;
        const startX = fighter.x - dirX * 34 - dirY * offset;
        const startY = fighter.y - dirY * 34 + dirX * offset;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(startX - dirX * (30 + i * 6), startY - dirY * (30 + i * 6));
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.translate(fighter.x, fighter.y + bob);

    // Chunky sumo body
    const bodyRadius = fighter.r;
    const skin = ctx.createRadialGradient(-10, -13, 4, 0, 0, bodyRadius + 4);
    skin.addColorStop(0, '#ffe2c4');
    skin.addColorStop(0.62, '#f1c193');
    skin.addColorStop(1, '#c98f63');
    ctx.fillStyle = skin;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, bodyRadius, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Mawashi belt (player colour)
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, bodyRadius - 1.5, 0.14 * Math.PI, 0.86 * Math.PI);
    ctx.arc(0, 6, bodyRadius - 11, 0.86 * Math.PI, 0.14 * Math.PI, true);
    ctx.closePath();
    ctx.fillStyle = fighter.color;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.restore();

    // Belt knot
    ctx.fillStyle = fighter.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-13, 4, 26, 10, 5);
    ctx.fill();
    ctx.stroke();

    // Topknot
    ctx.fillStyle = '#24172a';
    ctx.beginPath();
    ctx.ellipse(0, -bodyRadius + 6, 12, 7, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Face looking toward facing direction
    const lookX = Math.cos(fighter.facing) * 4.5;
    const lookY = Math.sin(fighter.facing) * 3;
    ctx.fillStyle = '#090713';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(side * 9 + lookX, -8 + lookY, 3.1, 0, TAU);
      ctx.fill();
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#090713';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-13 + lookX, -15 + lookY);
    ctx.lineTo(-5 + lookX, -12 + lookY);
    ctx.moveTo(13 + lookX, -15 + lookY);
    ctx.lineTo(5 + lookX, -12 + lookY);
    ctx.stroke();
    if (isDashing) {
      ctx.fillStyle = '#7a1c1c';
      ctx.beginPath();
      ctx.ellipse(lookX, 2 + lookY, 5.5, 4.2, 0, 0, TAU);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(-4 + lookX, 1 + lookY);
      ctx.quadraticCurveTo(lookX, 5 + lookY, 4 + lookX, 1 + lookY);
      ctx.stroke();
    }

    // Dash cooldown arc
    if (fighter.dashCooldown > 0.05) {
      const progress = clampNumber(fighter.dashCooldown / DASH_COOLDOWN, 0, 1);
      ctx.beginPath();
      ctx.arc(0, 4, fighter.r + 4, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
      ctx.strokeStyle = 'rgba(9, 7, 19, 0.55)';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Stun stars
    if (stunned) {
      ctx.fillStyle = '#ffd23f';
      for (let i = 0; i < 3; i += 1) {
        const angle = time * 6 + (i / 3) * TAU;
        const sx = Math.cos(angle) * 26;
        const sy = -fighter.r - 13 + Math.sin(angle) * 6;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.4, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // Name plate
    const nameY = fighter.y + fighter.r + 29;
    ctx.save();
    ctx.font = '900 15px "Arial Black", "Segoe UI", system-ui, sans-serif';
    const textWidth = ctx.measureText(fighter.name).width;
    ctx.fillStyle = fighter.color;
    ctx.strokeStyle = '#090713';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(fighter.x - textWidth / 2 - 10, nameY - 13, textWidth + 20, 24, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#090713';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fighter.name, fighter.x, nameY);
    ctx.restore();

    if (isDashing) {
      drawOutlinedText(ctx, 'DASH!', fighter.x, fighter.y - fighter.r - 20, {
        size: 15,
        fill: fighter.color,
        stroke: '#090713',
        lineWidth: 5,
      });
    }
  }

  // ── HUD / INPUT HELPERS ───────────────────────────────────────────────────

  _updateHud() {
    if (this._hudRound) {
      this._hudRound.textContent = this.round <= BASE_ROUNDS
        ? `Round ${this.round}/${BASE_ROUNDS}`
        : `Tiebreak ${this.round - BASE_ROUNDS}`;
    }
    if (this._hudAlive) {
      const alive = this.fighters.filter((fighter) => fighter.alive).length;
      this._hudAlive.textContent = this.state === 'roundOver'
        ? `${alive} standing · ring over`
        : `${alive} alive`;
    }
  }

  _setBanner(text, tone = 'info', duration = 1.4) {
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
