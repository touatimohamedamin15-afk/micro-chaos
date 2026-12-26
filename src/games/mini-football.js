/**
 * Mini Football — pocket 1v1 / 2v2 arcade soccer for 2–4 players.
 *
 * Steer with your joystick pad (or drag on the pitch / use keys) and tap KICK
 * to strike the ball at goal. First team to 5 goals — or the leader when the
 * two-minute clock runs out — wins. A level match goes to a 25-second golden
 * goal; if it is still level after that, the match is a draw.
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
  formatClock,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  createJoystickDeck,
  isEditableTarget,
} from './_shared.js';
import { teamIndexFor } from './_table.js';

const W = 960;
const H = 600;
const FIELD = Object.freeze({ left: 50, top: 104, right: W - 50, bottom: H - 28 });
const CX = (FIELD.left + FIELD.right) / 2;
const CY = (FIELD.top + FIELD.bottom) / 2;
const PLAYER_R = 20;
const BALL_R = 12;
const GOAL_H = 164;
const MATCH_TIME = 120;
const GOLDEN_TIME = 25;
const TARGET_GOALS = 5;
const PLAYER_SPEED = 292;
const FORMATION_SPEED = 1;
const KICK_RANGE = PLAYER_R + BALL_R + 24;
const KICK_COOLDOWN = 0.72;
const BALL_FRICTION = 0.6;
const MAX_BALL_SPEED = 980;
const TEAM_COLORS = Object.freeze(['#ff6b6b', '#35e3c3']);
const TEAM_NAMES = Object.freeze(['CORAL', 'TEAL']);

const AI_STRATEGY = Object.freeze({
  easy: { speedScale: 0.82, reaction: 0.24, spread: 150, kickChance: 0.55, kickCooldown: 1.05, support: 0.42 },
  medium: { speedScale: 0.92, reaction: 0.12, spread: 76, kickChance: 0.8, kickCooldown: 0.82, support: 0.5 },
  hard: { speedScale: 1.0, reaction: 0.055, spread: 28, kickChance: 0.95, kickCooldown: 0.66, support: 0.56 },
});

export class MiniFootballGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.teamScores = [0, 0];
    this.squad = [];
    this.ball = { x: CX, y: CY, vx: 0, vy: 0 };
    this.particles = [];
    this.clock = MATCH_TIME;
    this._golden = false;
    this._pendingFinishTeam = null;
    this._lastScorerTeam = null;
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 1.5;
    this._ended = false;
    this._controls = new Map();
    this._keys = new Set();
    this._drags = new Map();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillScore = null;
    this._pillClock = null;
    this._framePending = false;
    this._lastTs = 0;
    this._reducedMotion = false;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.scores = new Map(this.players.map((p) => [p.id, 0]));

    this.container.innerHTML = `
      <section class="arcade-game football-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">POCKET PITCH · 1v1 OR 2v2 SCRAMBLE</span>
            <p class="arcade-subtitle">Two minutes, first to five goals or the leader at the buzzer. Level at full time? Golden goal decides it.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill arcade-pill--live"><b data-pill="score">0 — 0</b></span>
            <span class="arcade-pill"><b data-pill="clock">2:00</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Mini Football pitch. Drag your control pad or the pitch to move and press KICK to shoot."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad (or your player on the pitch) to move, tap <b>KICK</b> near the ball to shoot.
          <strong>Keyboard:</strong> P1 arrows + Space · P2 WASD + F · P3 IJKL + U · P4 numpad + 0.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillScore = this.container.querySelector('[data-pill="score"]');
    this._pillClock = this.container.querySelector('[data-pill="clock"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0, kickLatch: false }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'KICK',
      onVector: (playerId, x, y) => {
        const control = this._controls.get(playerId);
        if (control) {
          control.x = x;
          control.y = y;
        }
      },
      onAction: (playerId) => this._triggerKick(playerId),
    });

    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._clearHeldInput());
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());

    // Direct pitch drag: grab one of your players and lead them with a finger.
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing' || this._phase !== 'playing' || this._state !== 'playing') return;
      const point = stagePoint(event, this._canvas, W, H);
      let picked = null;
      let best = Infinity;
      for (const member of this.squad) {
        if (member.isAI) continue;
        const d = distance(point.x, point.y, member.x, member.y);
        if (d < 130 && d < best) {
          best = d;
          picked = member;
        }
      }
      if (!picked) return;
      event.preventDefault();
      try { this._canvas.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
      this._drags.set(event.pointerId, { playerId: picked.id, x: point.x, y: point.y });
    });
    this.listen(this._canvas, 'pointermove', (event) => {
      const drag = this._drags.get(event.pointerId);
      if (!drag) return;
      const point = stagePoint(event, this._canvas, W, H);
      drag.x = point.x;
      drag.y = point.y;
    });
    const endDrag = (event) => this._drags.delete(event.pointerId);
    this.listen(this._canvas, 'pointerup', endDrag);
    this.listen(this._canvas, 'pointercancel', endDrag);
    this.listen(this._canvas, 'lostpointercapture', endDrag);
  }

  onStart() {
    this._phase = 'playing';
    this._buildSquad();
    this._beginMatch();
    this._framePending = true;
    this._lastTs = 0;
    this._pumpFrame();
  }

  onPause() {
    this._framePending = false;
    this._clearHeldInput();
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
    this.squad = [];
    this.particles = [];
    this._controls.clear();
    this._keys.clear();
    this._drags.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
    this._pillScore = null;
    this._pillClock = null;
  }

  _clearHeldInput() {
    this._keys.clear();
    this._drags.clear();
    for (const control of this._controls.values()) {
      control.x = 0;
      control.y = 0;
      control.kickLatch = false;
    }
  }

  // ── SQUAD + MATCH SETUP ──────────────────────────────────────────────────

  _teamColor(teamId) {
    return TEAM_COLORS[teamId] || '#ffd23f';
  }

  _ownGoalX(teamId) {
    return teamId === 0 ? FIELD.left : FIELD.right;
  }

  _attackDir(teamId) {
    return teamId === 0 ? 1 : -1;
  }

  _buildSquad() {
    const total = this.players.length;
    const membersByTeam = [[], []];
    const base = this.players.map((player, index) => {
      const team = teamIndexFor(index, total);
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      const entity = {
        id: player.id,
        name: player.name,
        color: player.color || this._teamColor(team),
        team,
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        seatIndex: index,
        slot: 0,
        x: CX,
        y: CY,
        vx: 0,
        vy: 0,
        inputX: 0,
        inputY: 0,
        kickCooldown: 0,
        kickFlash: 0,
        dashTimer: 0,
        aiClock: 0,
        aiTargetX: CX,
        aiTargetY: CY,
        aiWantKick: false,
        aiSpread: 0,
      };
      membersByTeam[team].push(entity);
      return entity;
    });
    for (const list of membersByTeam) {
      list.forEach((member, index) => { member.slot = index; });
    }
    this.squad = base;
    this._formation();
  }

  _formation() {
    const lists = [[], []];
    for (const member of this.squad) lists[member.team].push(member);
    for (const team of [0, 1]) {
      const dir = this._attackDir(team);
      lists[team].forEach((member, index) => {
        const isKeeper = lists[team].length > 1 && index === lists[team].length - 1;
        if (isKeeper) {
          member.x = CX - dir * 250;
          member.y = CY;
        } else {
          member.x = CX - dir * 120;
          member.y = CY + (team === 0 ? -1 : 1) * (index === 0 ? 36 : 0);
        }
        member.vx = 0;
        member.vy = 0;
        member.inputX = 0;
        member.inputY = 0;
        member.kickCooldown = 0;
        member.kickFlash = 0;
        member.dashTimer = 0;
        member.aiClock = 0;
        member.aiWantKick = false;
        member.aiTargetX = member.x;
        member.aiTargetY = member.y;
      });
    }
    this.ball = { x: CX, y: CY, vx: 0, vy: 0 };
  }

  _beginMatch() {
    this.teamScores = [0, 0];
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    for (const player of this.players) this.emitScoreUpdate(player.id, 0);
    this.clock = MATCH_TIME;
    this._golden = false;
    this._pendingFinishTeam = null;
    this._lastScorerTeam = null;
    this.particles = [];
    this._drags.clear();
    this._keys.clear();
    this._deck?.reset();
    this._formation();
    this._state = 'countdown';
    this._stateTimer = 1.6;
    this._message = 'Kick-off!';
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
    stepParticles(this.particles, dt, 2.2);

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'playing';
        this._message = this._golden ? 'Golden goal — next goal wins!' : 'Play!';
      }
      return;
    }

    if (this._state === 'goal') {
      this._stateTimer -= dt;
      for (const member of this.squad) {
        member.vx = damp(member.vx, 0, 9, dt);
        member.vy = damp(member.vy, 0, 9, dt);
        member.x = clampNumber(member.x + member.vx * dt, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
        member.y = clampNumber(member.y + member.vy * dt, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);
      }
      if (this._stateTimer <= 0) {
        if (this._pendingFinishTeam !== null) {
          const winnerTeam = this._pendingFinishTeam;
          this._pendingFinishTeam = null;
          this._finishMatch(winnerTeam);
          return;
        }
        if (this.clock <= 0) {
          if (!this._golden && this.teamScores[0] === this.teamScores[1]) {
            this._golden = true;
            this.clock = GOLDEN_TIME;
          } else {
            this._finishMatch(null);
            return;
          }
        }
        this._formation();
        this._state = 'countdown';
        this._stateTimer = 1.0;
        this._message = this._golden ? 'Golden goal!' : 'Kick-off!';
        for (const control of this._controls.values()) {
          control.x = 0;
          control.y = 0;
        }
      }
      return;
    }

    if (this._state !== 'playing') return;

    this.clock = Math.max(0, this.clock - dt);

    // Players
    for (const member of this.squad) {
      member.kickCooldown = Math.max(0, member.kickCooldown - dt);
      member.kickFlash = Math.max(0, member.kickFlash - dt);
      member.dashTimer = Math.max(0, member.dashTimer - dt);
      if (member.isAI) this._stepAi(member, dt);
      else this._stepHuman(member, dt);

      const speedScale = (member.dashTimer > 0 ? 1.42 : 1) * (member.isAI ? member.strategy.speedScale : 1);
      const speed = PLAYER_SPEED * speedScale;
      const response = member.isAI ? 11 + (1 - member.strategy.reaction * 3) * 5 : 17;
      member.vx = damp(member.vx, member.inputX * speed, response, dt);
      member.vy = damp(member.vy, member.inputY * speed, response, dt);
      member.x += member.vx * dt;
      member.y += member.vy * dt;
      member.x = clampNumber(member.x, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
      member.y = clampNumber(member.y, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);

      if (!member.isAI) {
        this._deck?.setCooldown(member.id, member.kickCooldown > 0.08);
      }
    }

    this._separatePlayers();
    this._stepBall(dt);

    // Buzzer
    if (this.clock <= 0 && this._state === 'playing') {
      if (!this._golden && this.teamScores[0] === this.teamScores[1]) {
        this._golden = true;
        this.clock = GOLDEN_TIME;
        this._formation();
        this._state = 'countdown';
        this._stateTimer = 1.4;
        this._message = 'Level at full time — GOLDEN GOAL!';
      } else {
        this._finishMatch(null);
      }
    }
  }

  _stepHuman(member, dt) {
    const control = this._controls.get(member.id);
    let ix = 0;
    let iy = 0;

    let drag = null;
    for (const entry of this._drags.values()) {
      if (entry.playerId === member.id) drag = entry;
    }
    if (drag) {
      const dx = drag.x - member.x;
      const dy = drag.y - member.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 5) {
        const strength = clampNumber(dist / 46, 0, 1);
        ix = (dx / dist) * strength;
        iy = (dy / dist) * strength;
      }
    } else {
      const layout = KEY_LAYOUTS[member.seatIndex % KEY_LAYOUTS.length] || KEY_LAYOUTS[0];
      const keys = readKeyVector(this._keys, layout);
      const joyX = control ? control.x : 0;
      const joyY = control ? control.y : 0;
      if (Math.abs(keys.x) > 0.05 || Math.abs(keys.y) > 0.05) {
        ix = keys.x;
        iy = keys.y;
      } else if (Math.abs(joyX) > 0.05 || Math.abs(joyY) > 0.05) {
        ix = joyX;
        iy = joyY;
      }
      const actionDown = layout.action.some((code) => this._keys.has(code));
      if (actionDown && control && !control.kickLatch) {
        control.kickLatch = true;
        this._triggerKick(member.id);
      } else if (!actionDown && control) {
        control.kickLatch = false;
      }
    }

    const length = Math.hypot(ix, iy);
    if (length > 1) {
      ix /= length;
      iy /= length;
    }
    member.inputX = ix;
    member.inputY = iy;
  }

  _stepAi(member, dt) {
    const s = member.strategy;
    const team = member.team;
    member.aiClock -= dt;
    if (member.aiClock <= 0) {
      member.aiClock = Math.max(0.04, s.reaction);
      this._refreshAiPlan(member);
    }
    const dx = member.aiTargetX - member.x;
    const dy = member.aiTargetY - member.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 4) {
      const strength = clampNumber(dist / 26, 0, 1);
      member.inputX = (dx / dist) * strength;
      member.inputY = (dy / dist) * strength;
    } else {
      member.inputX = 0;
      member.inputY = 0;
    }

    // Kick decision executes the moment the bot is in range.
    if (member.aiWantKick && member.kickCooldown <= 0) {
      const ballDist = distance(member.x, member.y, this.ball.x, this.ball.y);
      if (ballDist <= KICK_RANGE) {
        member.aiWantKick = false;
        this._performKick(member, member.aiSpread);
      } else if (ballDist > KICK_RANGE + 70) {
        member.aiWantKick = false;
      }
    }

    // If the ball is loose right next to a bot that did not plan a kick, it still pokes it.
    if (!member.aiWantKick && member.kickCooldown <= 0) {
      const ballDist = distance(member.x, member.y, this.ball.x, this.ball.y);
      if (ballDist <= PLAYER_R + BALL_R + 5 && Math.random() < 2.4 * dt) {
        this._performKick(member, s.spread * 1.4);
      }
    }
  }

  _refreshAiPlan(member) {
    const s = member.strategy;
    const team = member.team;
    const dir = this._attackDir(team);
    const ball = this.ball;
    const teammates = this.squad.filter((m) => m.team === team);
    const chaser = teammates.reduce((best, m) => {
      const d = distance(m.x, m.y, ball.x, ball.y) + (m.id === member.id ? -8 : 0);
      return (!best || d < best.d) ? { m, d } : best;
    }, null);

    const isChaser = chaser?.m.id === member.id;
    if (isChaser) {
      // Line up behind the ball on the goal-side so the next touch drives forward.
      const aimY = CY + clampNumber((ball.y - CY) * -0.18, -GOAL_H * 0.3, GOAL_H * 0.3);
      const toGoal = normalize(dir * 300, aimY - ball.y);
      const behind = PLAYER_R + BALL_R - 8;
      const tx = ball.x - (toGoal.x || dir) * behind;
      const ty = ball.y - toGoal.y * behind;
      member.aiTargetX = clampNumber(tx, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
      member.aiTargetY = clampNumber(ty, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);
      const ballDist = distance(member.x, member.y, ball.x, ball.y);
      if (ballDist < KICK_RANGE + 34) {
        member.aiSpread = s.spread;
        member.aiWantKick = Math.random() < s.kickChance;
      } else {
        member.aiWantKick = false;
      }
    } else {
      // Hold a support lane between the ball and our own goal.
      const ownGoalX = this._ownGoalX(team);
      const hold = 0.42 + s.support * 0.3;
      const supportX = ownGoalX + (ball.x - ownGoalX) * hold + dir * 46;
      const supportY = CY + (ball.y - CY) * 0.62;
      member.aiTargetX = clampNumber(supportX, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
      member.aiTargetY = clampNumber(supportY, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);
      member.aiWantKick = false;
    }
  }

  _triggerKick(playerId) {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing' || this._state !== 'playing') return;
    const member = this.squad.find((m) => m.id === playerId);
    if (!member || member.isAI || member.kickCooldown > 0) return;
    const ballDist = distance(member.x, member.y, this.ball.x, this.ball.y);
    if (ballDist <= KICK_RANGE) {
      this._performKick(member, 0);
      return;
    }
    // Out of range: short closing dash toward the ball with a light cooldown.
    const dir = normalize(this.ball.x - member.x, this.ball.y - member.y);
    member.vx += dir.x * 150;
    member.vy += dir.y * 150;
    member.dashTimer = 0.18;
    member.kickCooldown = 0.34;
    spawnBurst(this.particles, member.x, member.y, this._teamColor(member.team), 4, { speed: 90, life: 0.22, size: 2.5 });
  }

  _performKick(member, spread) {
    if (this._state !== 'playing') return;
    const ball = this.ball;
    const team = member.team;
    const dir = this._attackDir(team);
    const goalX = team === 0 ? FIELD.right + 24 : FIELD.left - 24;
    const ownGoalX = this._ownGoalX(team);
    // Do not accidentally smash it toward our own net when standing behind it.
    const ballOnGoalSide = dir > 0 ? ball.x > CX - 40 : ball.x < CX + 40;
    const targetX = ballOnGoalSide ? goalX : CX + dir * 300;
    const targetY = ballOnGoalSide
      ? CY + member.inputY * 62 + rand(-1, 1) * spread
      : ball.y + member.inputY * 90 + rand(-1, 1) * spread * 0.5;
    const aim = normalize(targetX - ball.x, targetY - ball.y);
    if (aim.length === 0) return;
    const power = clampNumber(690 + Math.hypot(member.vx, member.vy) * 0.32, 640, MAX_BALL_SPEED);
    ball.vx = aim.x * power;
    ball.vy = aim.y * power;
    ball.x = clampNumber(ball.x, FIELD.left + BALL_R + 2, FIELD.right - BALL_R - 2);
    ball.y = clampNumber(ball.y, FIELD.top + BALL_R + 2, FIELD.bottom - BALL_R - 2);
    // Keep the ball ahead of the kicker so it cannot tunnel back through them.
    const clearance = PLAYER_R + BALL_R + 3;
    ball.x = clampNumber(member.x + aim.x * clearance, FIELD.left + BALL_R + 2, FIELD.right - BALL_R - 2);
    ball.y = clampNumber(member.y + aim.y * clearance, FIELD.top + BALL_R + 2, FIELD.bottom - BALL_R - 2);

    member.kickCooldown = member.isAI ? member.strategy.kickCooldown : KICK_COOLDOWN;
    member.kickFlash = 0.24;
    member.aiWantKick = false;
    spawnBurst(this.particles, ball.x, ball.y, this._teamColor(team), 9, {
      speed: 190,
      life: 0.34,
      size: 3.2,
      angle: Math.atan2(aim.y, aim.x),
      spread: 1.5,
    });
  }

  _separatePlayers() {
    for (let i = 0; i < this.squad.length; i += 1) {
      for (let j = i + 1; j < this.squad.length; j += 1) {
        const a = this.squad[i];
        const b = this.squad[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = PLAYER_R * 2 - 2;
        if (dist >= minDist || dist < 0.001) continue;
        const nx = dx / dist;
        const ny = dy / dist;
        const push = (minDist - dist) / 2;
        a.x = clampNumber(a.x - nx * push, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
        a.y = clampNumber(a.y - ny * push, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);
        b.x = clampNumber(b.x + nx * push, FIELD.left + PLAYER_R, FIELD.right - PLAYER_R);
        b.y = clampNumber(b.y + ny * push, FIELD.top + PLAYER_R, FIELD.bottom - PLAYER_R);
      }
    }
  }

  _stepBall(dt) {
    const ball = this.ball;
    const friction = Math.exp(-BALL_FRICTION * dt);
    ball.vx *= friction;
    ball.vy *= friction;
    const speed = Math.hypot(ball.vx, ball.vy);
    if (speed > MAX_BALL_SPEED) {
      ball.vx = (ball.vx / speed) * MAX_BALL_SPEED;
      ball.vy = (ball.vy / speed) * MAX_BALL_SPEED;
    }
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    // Top / bottom touchlines
    if (ball.y < FIELD.top + BALL_R) {
      ball.y = FIELD.top + BALL_R;
      if (ball.vy < 0) ball.vy = -ball.vy * 0.84;
    } else if (ball.y > FIELD.bottom - BALL_R) {
      ball.y = FIELD.bottom - BALL_R;
      if (ball.vy > 0) ball.vy = -ball.vy * 0.84;
    }

    // Goal lines
    if (ball.x < FIELD.left + BALL_R) {
      if (Math.abs(ball.y - CY) < GOAL_H / 2 - BALL_R * 0.25) {
        this._scoreGoal(1);
        return;
      }
      ball.x = FIELD.left + BALL_R;
      if (ball.vx < 0) ball.vx = -ball.vx * 0.84;
      spawnBurst(this.particles, ball.x, ball.y, '#fff9ee', 3, { speed: 80, life: 0.2, size: 2.4 });
    } else if (ball.x > FIELD.right - BALL_R) {
      if (Math.abs(ball.y - CY) < GOAL_H / 2 - BALL_R * 0.25) {
        this._scoreGoal(0);
        return;
      }
      ball.x = FIELD.right - BALL_R;
      if (ball.vx > 0) ball.vx = -ball.vx * 0.84;
      spawnBurst(this.particles, ball.x, ball.y, '#fff9ee', 3, { speed: 80, life: 0.2, size: 2.4 });
    }

    // Player touches (dribbles and deflections)
    for (const member of this.squad) {
      const dx = ball.x - member.x;
      const dy = ball.y - member.y;
      const dist = Math.hypot(dx, dy);
      const minDist = PLAYER_R + BALL_R;
      if (dist >= minDist || dist < 0.001) continue;
      const n = normalize(dx, dy);
      if (n.length === 0) continue;
      ball.x = member.x + n.x * (minDist + 0.5);
      ball.y = member.y + n.y * (minDist + 0.5);
      const playerAlong = Math.max(0, member.vx * n.x + member.vy * n.y);
      const ballAlong = ball.vx * n.x + ball.vy * n.y;
      if (ballAlong < playerAlong + 95) {
        const touchPower = Math.min(430, 165 + playerAlong * 0.75);
        ball.vx = n.x * touchPower + member.vx * 0.42;
        ball.vy = n.y * touchPower + member.vy * 0.42;
      }
    }
  }

  _scoreGoal(teamId) {
    if (this._state !== 'playing') return;
    const team = teamId === 1 ? 1 : 0;
    this.teamScores[team] += 1;
    this._lastScorerTeam = team;
    const score = this.teamScores[team];
    const teamMembers = this.squad.filter((m) => m.team === team);
    for (const member of teamMembers) {
      this.scores.set(member.id, score);
      this.emitScoreUpdate(member.id, score);
    }
    this._state = 'goal';
    this._stateTimer = 1.45;
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.ball.x = team === 0 ? FIELD.right - 4 : FIELD.left + 4;
    this.ball.y = CY;
    const gx = team === 0 ? FIELD.right : FIELD.left;
    spawnBurst(this.particles, gx, CY, this._teamColor(team), 30, { speed: 300, life: 0.75, size: 4.6 });
    spawnBurst(this.particles, gx, CY, '#ffd23f', 16, { speed: 220, life: 0.6, size: 3.6 });
    // Freeze players for the celebration.
    for (const member of this.squad) {
      member.vx *= 0.2;
      member.vy *= 0.2;
      member.inputX = 0;
      member.inputY = 0;
    }

    if (score >= TARGET_GOALS || this._golden) {
      this._pendingFinishTeam = team;
      this._stateTimer = 1.3;
    }
  }

  // ── FINISH ───────────────────────────────────────────────────────────────

  _finishMatch(forcedTeam) {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._state = 'over';
    const [leftScore, rightScore] = this.teamScores;
    let winnerTeam = forcedTeam;
    if (winnerTeam === null || winnerTeam === undefined) {
      if (leftScore === rightScore) winnerTeam = -1;
      else winnerTeam = leftScore > rightScore ? 0 : 1;
    }
    let winnerIds = [];
    let summary;
    if (winnerTeam === -1) {
      summary = `Deadlock on the pitch — ${leftScore}–${rightScore} at the final whistle.`;
    } else {
      winnerIds = this.squad.filter((m) => m.team === winnerTeam).map((m) => m.id);
      const winners = this.players.filter((p) => winnerIds.includes(p.id));
      const names = winners.map((w) => w.name).join(' & ');
      const score = this.teamScores[winnerTeam];
      const conceded = this.teamScores[1 - winnerTeam];
      summary = `${names} win it ${score}–${conceded}${this._golden ? ' with a golden goal!' : ' on the pocket pitch!'}`;
    }
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: 1,
      summary,
      meta: {
        teamScores: { coral: leftScore, teal: rightScore },
        goldenGoal: this._golden,
        clock: Math.max(0, Math.ceil(this.clock)),
      },
    });
  }

  // ── RENDER ───────────────────────────────────────────────────────────────

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const time = performance.now() / 1000;

    if (this._pillScore) this._pillScore.textContent = `${this.teamScores[0]} — ${this.teamScores[1]}`;
    if (this._pillClock) {
      this._pillClock.textContent = this._state === 'playing'
        ? `${this._golden ? 'Golden ' : ''}${formatClock(this.clock)}`
        : this._golden ? `Golden ${formatClock(this.clock)}` : formatClock(this.clock);
    }

    // Stadium night backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0d2420');
    bg.addColorStop(1, '#071410');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Pitch stripes
    ctx.save();
    ctx.beginPath();
    ctx.rect(FIELD.left, FIELD.top, FIELD.right - FIELD.left, FIELD.bottom - FIELD.top);
    ctx.clip();
    const stripes = 10;
    const stripeW = (FIELD.right - FIELD.left) / stripes;
    for (let i = 0; i < stripes; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? '#145a3d' : '#11734a';
      ctx.fillRect(FIELD.left + i * stripeW, FIELD.top, stripeW + 1, FIELD.bottom - FIELD.top);
    }
    // Soft floodlight sheen
    const sheen = ctx.createRadialGradient(W / 2, FIELD.top, 20, W / 2, CY, 460);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.12)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(FIELD.left, FIELD.top, FIELD.right - FIELD.left, FIELD.bottom - FIELD.top);
    ctx.restore();

    // Pitch lines
    ctx.strokeStyle = 'rgba(255, 249, 238, 0.82)';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(FIELD.left, FIELD.top, FIELD.right - FIELD.left, FIELD.bottom - FIELD.top);
    ctx.beginPath();
    ctx.moveTo(CX, FIELD.top);
    ctx.lineTo(CX, FIELD.bottom);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(CX, CY, 74, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(CX, CY, 6, 0, TAU);
    ctx.fillStyle = 'rgba(255, 249, 238, 0.82)';
    ctx.fill();

    // Penalty boxes and goals
    const boxW = 108;
    const boxH = 250;
    ctx.strokeRect(FIELD.left, CY - boxH / 2, boxW, boxH);
    ctx.strokeRect(FIELD.right - boxW, CY - boxH / 2, boxW, boxH);
    // Left goal (team 0 defends, coral accent)
    ctx.fillStyle = 'rgba(9, 7, 19, 0.6)';
    ctx.fillRect(FIELD.left - 30, CY - GOAL_H / 2, 32, GOAL_H);
    ctx.strokeStyle = '#ff6b6b';
    ctx.lineWidth = 4;
    ctx.strokeRect(FIELD.left - 30, CY - GOAL_H / 2, 32, GOAL_H);
    // Right goal (team 1 defends, teal accent)
    ctx.fillStyle = 'rgba(9, 7, 19, 0.6)';
    ctx.fillRect(FIELD.right - 2, CY - GOAL_H / 2, 32, GOAL_H);
    ctx.strokeStyle = '#35e3c3';
    ctx.strokeRect(FIELD.right - 2, CY - GOAL_H / 2, 32, GOAL_H);

    // Goal net hatching
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255, 249, 238, 0.24)';
    for (let y = CY - GOAL_H / 2 + 14; y < CY + GOAL_H / 2; y += 14) {
      ctx.beginPath();
      ctx.moveTo(FIELD.left - 27, y);
      ctx.lineTo(FIELD.left - 2, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(FIELD.right + 2, y);
      ctx.lineTo(FIELD.right + 27, y);
      ctx.stroke();
    }

    // Team names / scores on the pitch aprons
    drawOutlinedText(ctx, `CORAL  ${this.teamScores[0]}`, FIELD.left + 16, FIELD.top - 22, {
      size: 20,
      fill: '#ff6b6b',
      align: 'left',
      lineWidth: 5,
    });
    drawOutlinedText(ctx, `${this.teamScores[1]}  TEAL`, FIELD.right - 16, FIELD.top - 22, {
      size: 20,
      fill: '#35e3c3',
      align: 'right',
      lineWidth: 5,
    });
    drawOutlinedText(ctx, this._golden ? 'GOLDEN GOAL' : '2:00 MATCH', CX, FIELD.top - 22, {
      size: 16,
      fill: '#ffd23f',
      lineWidth: 5,
    });

    // Players
    for (const member of this.squad) {
      const teamColor = this._teamColor(member.team);
      // Shadow
      ctx.beginPath();
      ctx.ellipse(member.x, member.y + PLAYER_R * 0.85, PLAYER_R * 0.86, PLAYER_R * 0.36, 0, 0, TAU);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
      ctx.fill();
      // Active kick flash ring
      if (member.kickFlash > 0) {
        ctx.beginPath();
        ctx.arc(member.x, member.y, PLAYER_R + 7 + (0.24 - member.kickFlash) * 30, 0, TAU);
        ctx.strokeStyle = `rgba(255, 210, 63, ${clampNumber(member.kickFlash / 0.24, 0, 1)})`;
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }
      // Body
      ctx.beginPath();
      ctx.arc(member.x, member.y, PLAYER_R, 0, TAU);
      ctx.fillStyle = teamColor;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Player accent band
      ctx.beginPath();
      ctx.arc(member.x, member.y, PLAYER_R - 6, 0, TAU);
      ctx.strokeStyle = 'rgba(9, 7, 19, 0.3)';
      ctx.lineWidth = 3;
      ctx.stroke();
      // Boot / direction tick
      ctx.beginPath();
      ctx.arc(member.x + member.inputX * 10, member.y + member.inputY * 10, 5.5, 0, TAU);
      ctx.fillStyle = 'rgba(255, 249, 238, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Cooldown ring
      if (member.kickCooldown > 0.05) {
        const cdMax = member.isAI ? member.strategy.kickCooldown : KICK_COOLDOWN;
        const ratio = clampNumber(member.kickCooldown / cdMax, 0, 1);
        ctx.beginPath();
        ctx.arc(member.x, member.y, PLAYER_R + 5, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - ratio));
        ctx.strokeStyle = 'rgba(255, 210, 63, 0.85)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      // Label
      drawOutlinedText(ctx, member.name.split(' ')[0].slice(0, 8), member.x, member.y - PLAYER_R - 12, {
        size: 12,
        fill: member.color || teamColor,
        lineWidth: 3.5,
      });
    }

    // Ball
    const ball = this.ball;
    const ballSpeed = Math.hypot(ball.vx, ball.vy);
    if (ballSpeed > 300) {
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = '#fff9ee';
      for (let i = 1; i <= 3; i += 1) {
        ctx.beginPath();
        ctx.arc(ball.x - ball.vx * 0.014 * i, ball.y - ball.vy * 0.014 * i, BALL_R * (1 - i * 0.22), 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.ellipse(ball.x, ball.y + BALL_R * 0.72, BALL_R * 0.9, BALL_R * 0.4, 0, 0, TAU);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, BALL_R, 0, TAU);
    ctx.fillStyle = '#fff9ee';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#090713';
    ctx.stroke();
    // Pentagon patch
    starPathSafe(ctx, ball.x, ball.y, 5, BALL_R * 0.5, -Math.PI / 2);
    ctx.fillStyle = '#1a1533';
    ctx.fill();

    drawParticles(ctx, this.particles);

    // Top HUD band
    const band = ctx.createLinearGradient(0, 0, 0, 86);
    band.addColorStop(0, 'rgba(7, 6, 20, 0.94)');
    band.addColorStop(1, 'rgba(7, 6, 20, 0.42)');
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, W, 86);

    // Scoreboard pill
    ctx.beginPath();
    ctx.roundRect(CX - 128, 10, 256, 48, 17);
    ctx.fillStyle = '#0c0920';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3b327a';
    ctx.stroke();
    // Team pips
    ctx.beginPath();
    ctx.arc(CX - 114, 34, 7, 0, TAU);
    ctx.fillStyle = '#ff6b6b';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(CX + 114, 34, 7, 0, TAU);
    ctx.fillStyle = '#35e3c3';
    ctx.fill();
    drawOutlinedText(ctx, `${this.teamScores[0]}  —  ${this.teamScores[1]}`, CX, 35, {
      size: 28,
      fill: '#ffd23f',
      lineWidth: 5,
    });

    // Clock
    const clockText = formatClock(this.clock);
    drawOutlinedText(ctx, clockText, 24, 30, {
      size: 24,
      fill: this.clock <= 15 && !this._golden ? '#ff6b6b' : '#fff9ee',
      align: 'left',
      lineWidth: 5,
    });
    drawOutlinedText(ctx, this._golden ? 'GOLDEN GOAL' : 'FIRST TO 5', 24, 58, {
      size: 12,
      fill: this._golden ? '#ffd23f' : '#b8afd4',
      align: 'left',
      lineWidth: 3,
    });
    const humanCount = this.squad.filter((m) => !m.isAI).length;
    drawOutlinedText(ctx, `${humanCount} human${humanCount === 1 ? '' : 's'} · ${this.squad.length - humanCount} bot${this.squad.length - humanCount === 1 ? '' : 's'}`, W - 24, 30, {
      size: 13,
      fill: '#d6cdea',
      align: 'right',
      lineWidth: 4,
    });
    drawOutlinedText(ctx, this._message || '', W - 24, 56, {
      size: 13,
      fill: '#ffd23f',
      align: 'right',
      lineWidth: 4,
    });

    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(6, 10, 8, 0.45)';
      ctx.fillRect(0, 86, W, H - 86);
      drawOutlinedText(ctx, this._golden ? 'GOLDEN GOAL' : 'KICK-OFF', W / 2, CY - 70, {
        size: 46,
        fill: '#ffd23f',
        lineWidth: 8,
      });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, CY + 8, {
        size: 84,
        fill: '#fff9ee',
        lineWidth: 9,
      });
      drawOutlinedText(ctx, 'Drag your pad to move · KICK near the ball to shoot', W / 2, CY + 96, {
        size: 19,
        fill: '#fff9ee',
        lineWidth: 5,
      });
    } else if (this._state === 'goal') {
      const scorer = this._lastScorerTeam === 1 ? 1 : 0;
      const color = this._teamColor(scorer);
      ctx.fillStyle = 'rgba(6, 10, 8, 0.55)';
      ctx.fillRect(0, 86, W, H - 86);
      const elapsed = 1.45 - this._stateTimer;
      const pop = 1 + Math.sin(Math.min(1, elapsed * 5.5) * Math.PI) * 0.1;
      ctx.save();
      ctx.translate(W / 2, CY - 24);
      ctx.scale(pop, pop);
      drawOutlinedText(ctx, 'GOAL!', 0, 0, { size: 96, fill: color, lineWidth: 11 });
      ctx.restore();
      drawOutlinedText(ctx, `${TEAM_NAMES[scorer]}  ${this.teamScores[0]} — ${this.teamScores[1]}`, W / 2, CY + 66, {
        size: 30,
        fill: '#fff9ee',
        lineWidth: 6,
      });
      if (this._pendingFinishTeam !== null) {
        drawOutlinedText(ctx, 'That is the match!', W / 2, CY + 112, { size: 22, fill: '#ffd23f', lineWidth: 5 });
      }
    } else if (this._state === 'playing' && ballSpeed < 40 && this.clock > 0 && this.clock < MATCH_TIME - 6
      && this.squad.every((m) => Math.hypot(m.vx, m.vy) < 8)) {
      drawOutlinedText(ctx, 'Ball is loose — go win it!', CX, FIELD.bottom - 18, {
        size: 15,
        fill: 'rgba(255, 249, 238, 0.72)',
        lineWidth: 4,
      });
    }
  }
}

/** Filled pentagon for the ball patch (no external helper needed). */
function starPathSafe(ctx, x, y, sides, radius, rotation = 0) {
  ctx.beginPath();
  for (let i = 0; i < sides; i += 1) {
    const angle = rotation + (i / sides) * TAU;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}
