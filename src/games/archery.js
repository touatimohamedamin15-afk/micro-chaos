/**
 * Archery — read the wind and drop arrows onto drifting targets.
 * 3 arrows per turn, 3 rounds. Most points wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  pickRandom,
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
const BOW = Object.freeze({ x: 120, y: 478 });
const ARROWS_PER_TURN = 3;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const GRAVITY = 520;
const ARROW_SPEED = 760;
const GROUND_Y = 560;

const TARGET_TYPES = Object.freeze([
  { key: 'large', value: 5, radius: 38, color: '#35e3c3' },
  { key: 'medium', value: 10, radius: 27, color: '#ffd23f' },
  { key: 'small', value: 15, radius: 17, color: '#ff6b6b' },
]);

const AI_STRATEGY = Object.freeze({
  easy: { jitter: 120, delay: 820, aimTime: 0.75 },
  medium: { jitter: 62, delay: 700, aimTime: 0.72 },
  hard: { jitter: 22, delay: 580, aimTime: 0.7 },
});

export class ArcheryGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this.wind = 0;
    this.targets = [];
    this.arrows = [];
    this.particles = [];
    this._phase = 'idle';
    this._arrowsLeft = ARROWS_PER_TURN;
    this._aim = { x: 640, y: 240 };
    this._turnIndex = 0;
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
    this._cooldown = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game archery-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">WINDY RANGE - LOOSE THREE ARROWS</span>
            <p class="arcade-subtitle">Aim with your finger (or arrows) and tap to loose. Mind the wind - it pushes every shot off line.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="wind">Wind 0</b></span>
            <span class="arcade-pill"><b data-pill="turn">Turn</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Archery range. Aim and tap to fire arrows at drifting targets."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap where you want the arrow to land. <strong>Keyboard:</strong> move aim with arrows/WASD, Space to shoot.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillWind = this.container.querySelector('[data-pill="wind"]');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointermove', (event) => {
      if (this.lifecycle !== 'playing') return;
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._aim.x = point.x;
      this._aim.y = Math.min(point.y, GROUND_Y - 10);
    });
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._aim.x = point.x;
      this._aim.y = Math.min(point.y, GROUND_Y - 10);
      this._humanShoot(player);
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
    this.beginTurn(this.players[0]);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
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
    this.targets = [];
    this.arrows = [];
    this.particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._arrowsLeft = ARROWS_PER_TURN;
    this.arrows = [];
    this._cooldown = 0;
    this._keys.clear();
    if (this.targets.length === 0) this._spawnTargets();
    this._updatePills(player);
    if (player.isAI) this._scheduleAi(player);
  }

  _spawnTargets() {
    this.wind = Math.round(rand(-70, 70));
    this.targets = [];
    for (let i = 0; i < 3; i += 1) {
      const type = TARGET_TYPES[i];
      this.targets.push({
        ...type,
        baseY: 130 + i * 84 + rand(-14, 14),
        x: rand(430, 860),
        phase: rand(0, TAU),
        speed: rand(0.5, 1.1) * (i % 2 === 0 ? 1 : -1),
        alive: true,
        respawn: 0,
      });
    }
  }

  _scheduleAi(player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (this.activePlayer?.id !== player.id) return;
      if (this._arrowsLeft <= 0) return;
      // A previous arrow may still be in flight: wait for it and retry rather
      // than dropping the bot's remaining arrows for this turn.
      if (this.arrows.some((a) => a.playerId === player.id)) {
        this._scheduleAi(player);
        return;
      }
      const alive = this.targets.filter((t) => t.alive);
      if (!alive.length) {
        this.setGameTimeout(() => this._scheduleAi(player), 250);
        return;
      }
      const target = player.difficulty === 'hard'
        ? alive.reduce((best, t) => (t.value > best.value ? t : best), alive[0])
        : pickRandom(alive);
      this._aiShoot(player, target, strategy);
      // Queue the bot's next arrow in this turn; _step only hands the turn
      // over once every arrow has landed.
      if (this._arrowsLeft > 0 && !this._ended && this.activePlayer?.id === player.id) {
        this._scheduleAi(player);
      }
    }, strategy.delay);
  }

  _aiShoot(player, target, strategy) {
    // Lead the target with the chosen flight time, then add tiered jitter.
    const t = strategy.aimTime;
    const tx = target.x + target.speed * 72 * t + this.wind * 0.35 * t + rand(-strategy.jitter, strategy.jitter);
    const ty = target.baseY + rand(-strategy.jitter * 0.5, strategy.jitter * 0.5);
    const dx = tx - BOW.x;
    const dy = ty - BOW.y;
    const vx = dx / t;
    const vy = (dy - 0.5 * GRAVITY * t * t) / t;
    this._launchArrow(player, vx, vy);
  }

  _humanShoot(player) {
    if (this._cooldown > 0 || this._arrowsLeft <= 0) return;
    const dx = this._aim.x - BOW.x;
    const dy = this._aim.y - BOW.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const vx = (dx / len) * ARROW_SPEED;
    const vy = (dy / len) * ARROW_SPEED;
    this._launchArrow(player, vx, vy);
  }

  _launchArrow(player, vx, vy) {
    if (this._ended || this._arrowsLeft <= 0) return;
    this._arrowsLeft -= 1;
    this._cooldown = 0.28;
    this.arrows.push({
      x: BOW.x + 26,
      y: BOW.y - 16,
      vx,
      vy,
      playerId: player.id,
      color: player.color || '#ffd23f',
      alive: true,
      stuck: false,
    });
    this._updatePills(player);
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
    if (this._cooldown > 0) this._cooldown = Math.max(0, this._cooldown - dt);

    // Keyboard aim for human
    const player = this.activePlayer;
    if (player && !player.isAI) {
      const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
      const has = (codes) => codes.some((c) => this._keys.has(c));
      const speed = 330 * dt;
      if (has(layout.left)) this._aim.x -= speed;
      if (has(layout.right)) this._aim.x += speed;
      if (has(layout.up)) this._aim.y -= speed;
      if (has(layout.down)) this._aim.y += speed;
      this._aim.x = clampNumber(this._aim.x, 60, W - 20);
      this._aim.y = clampNumber(this._aim.y, 40, GROUND_Y - 10);
      if (has(layout.action)) this._humanShoot(player);
    }

    // Targets drift gently
    for (const target of this.targets) {
      if (target.alive) {
        target.phase += dt * target.speed;
        target.x += Math.sin(target.phase * 0.9) * 62 * dt * (target.speed > 0 ? 1 : -1) * 2;
        target.x = clampNumber(target.x, 420, W - 70);
      } else {
        target.respawn -= dt;
        if (target.respawn <= 0) {
          target.alive = true;
          target.x = rand(460, W - 100);
          target.phase = rand(0, TAU);
        }
      }
    }

    // Arrows
    let flightsLeft = 0;
    for (const arrow of this.arrows) {
      if (!arrow.alive) continue;
      if (arrow.stuck) continue;
      arrow.vy += GRAVITY * dt;
      arrow.vx += this.wind * dt;
      arrow.x += arrow.vx * dt;
      arrow.y += arrow.vy * dt;

      // Target collisions
      for (const target of this.targets) {
        if (!target.alive) continue;
        const dist = Math.hypot(arrow.x - target.x, arrow.y - target.baseY);
        if (dist <= target.radius) {
          target.alive = false;
          target.respawn = 2.6;
          const owner = this.getPlayer(arrow.playerId);
          if (owner) {
            const next = (this.scores.get(owner.id) || 0) + target.value;
            this.scores.set(owner.id, next);
            this.emitScoreUpdate(owner.id, next);
          }
          spawnBurst(this.particles, target.x, target.baseY, target.color, 20, { speed: 200, life: 0.6, size: 4.5 });
          arrow.alive = false;
          break;
        }
      }

      if (!arrow.alive) continue;
      if (arrow.y >= GROUND_Y || arrow.x < -30 || arrow.x > W + 30) {
        arrow.alive = false;
        if (arrow.y >= GROUND_Y) spawnBurst(this.particles, arrow.x, GROUND_Y, '#8d7aa8', 7, { speed: 90, life: 0.35, size: 3 });
      } else {
        flightsLeft += 1;
      }
    }
    this.arrows = this.arrows.filter((a) => a.alive);
    stepParticles(this.particles, dt, 2.2);

    // Turn bookkeeping once every arrow has landed
    if (this._arrowsLeft <= 0 && flightsLeft === 0) {
      const current = this.activePlayer;
      if (current) {
        this._arrowsLeft = -1; // mark turn resolved
        this._finishTurn(current);
      }
    }
  }

  _finishTurn(player) {
    if (this._ended) return;
    this._arrowsLeft = 0;
    const index = this.players.findIndex((p) => p.id === player.id);
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      this.round += 1;
      this._spawnTargets();
    }
    const values = this.players.map((p) => this.scores.get(p.id) || 0);
    const top = Math.max(...values);
    const tied = values.filter((v) => v === top).length > 1;
    if (this.round > BASE_ROUNDS && (!tied || this.round > MAX_ROUNDS)) {
      this._finishMatch();
      return;
    }
    const next = this.players[nextIndex];
    if (next) this.emitTurnEnd(next);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} shot straightest with ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round - 1,
      summary,
    });
  }

  _updatePills(player) {
    if (this._pillRound) this._pillRound.textContent = `Round ${Math.min(this.round, MAX_ROUNDS)}/${BASE_ROUNDS}`;
    if (this._pillWind) {
      const dir = this.wind > 5 ? '>>>' : this.wind < -5 ? '<<<' : '--';
      this._pillWind.textContent = `Wind ${dir} ${Math.abs(this.wind)}`;
    }
    if (this._pillTurn && player) {
      const left = Math.max(0, this._arrowsLeft);
      this._pillTurn.textContent = `${player.name} - ${left} arrow${left === 1 ? '' : 's'}`;
    }
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Sky
    const sky = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    sky.addColorStop(0, '#1b1445');
    sky.addColorStop(0.6, '#40307a');
    sky.addColorStop(1, '#734e7a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Distant hills
    ctx.fillStyle = '#16203a';
    ctx.beginPath();
    ctx.ellipse(260, 560, 360, 130, 0, Math.PI, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(760, 560, 420, 150, 0, Math.PI, TAU);
    ctx.fill();

    // Ground
    ctx.fillStyle = '#123326';
    ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
    ctx.fillStyle = '#1d4a36';
    ctx.fillRect(0, GROUND_Y, W, 14);

    // Wind streaks
    ctx.strokeStyle = 'rgba(255,210,63,0.35)';
    ctx.lineWidth = 2;
    const t = performance.now() / 1000;
    for (let i = 0; i < 7; i += 1) {
      const y = 60 + i * 58;
      const x = ((t * (this.wind * 0.9) + i * 190) % (W + 200)) - 100;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 46 * Math.sign(this.wind || 1), y);
      ctx.stroke();
    }

    // Targets
    for (const target of this.targets) {
      if (!target.alive) continue;
      ctx.fillStyle = target.color;
      ctx.beginPath();
      ctx.arc(target.x, target.baseY, target.radius, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(target.x, target.baseY, target.radius * 0.56, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(target.x, target.baseY, target.radius * 0.28, 0, TAU);
      ctx.fill();
      // String / stick so it reads as a hanging target balloon
      ctx.strokeStyle = '#d8d2c4';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(target.x, target.baseY + target.radius);
      ctx.lineTo(target.x, target.baseY + target.radius + 26);
      ctx.stroke();
    }

    // Bow + archer platform
    ctx.fillStyle = '#3a2a55';
    ctx.fillRect(40, GROUND_Y - 46, 130, 46);
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(BOW.x - 6, BOW.y, 42, -1.25, 1.25);
    ctx.stroke();
    ctx.strokeStyle = '#fff9ee';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(BOW.x + 6, BOW.y - 40);
    ctx.lineTo(BOW.x - 2, BOW.y);
    ctx.lineTo(BOW.x + 6, BOW.y + 40);
    ctx.stroke();

    // Human aim reticle
    const player = this.activePlayer;
    if (player && !player.isAI && this.lifecycle === 'playing') {
      ctx.strokeStyle = '#fff9ee';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(this._aim.x, this._aim.y, 15, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(this._aim.x - 24, this._aim.y);
      ctx.lineTo(this._aim.x - 7, this._aim.y);
      ctx.moveTo(this._aim.x + 7, this._aim.y);
      ctx.lineTo(this._aim.x + 24, this._aim.y);
      ctx.moveTo(this._aim.x, this._aim.y - 24);
      ctx.lineTo(this._aim.x, this._aim.y - 7);
      ctx.moveTo(this._aim.x, this._aim.y + 7);
      ctx.lineTo(this._aim.x, this._aim.y + 24);
      ctx.stroke();
      // Dotted trajectory preview (first few ticks without wind correction)
      ctx.fillStyle = 'rgba(255,249,238,0.4)';
      let px = BOW.x + 26;
      let py = BOW.y - 16;
      let pvx = this._aim.x - BOW.x;
      let pvy = this._aim.y - BOW.y;
      const plen = Math.hypot(pvx, pvy) || 1;
      pvx = (pvx / plen) * ARROW_SPEED;
      pvy = (pvy / plen) * ARROW_SPEED;
      for (let i = 0; i < 5; i += 1) {
        pvy += GRAVITY * 0.06;
        px += pvx * 0.06;
        py += pvy * 0.06;
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, TAU);
        ctx.fill();
      }
    }

    // Arrows
    for (const arrow of this.arrows) {
      const angle = Math.atan2(arrow.vy, arrow.vx);
      ctx.save();
      ctx.translate(arrow.x, arrow.y);
      ctx.rotate(angle);
      ctx.strokeStyle = arrow.color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.lineTo(6, 0);
      ctx.stroke();
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(2, -6);
      ctx.lineTo(2, 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    drawParticles(ctx, this.particles);

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 20, 30, { size: 22, fill: '#ffd23f', align: 'left' });
    const windDir = this.wind > 0 ? '>>>' : this.wind < 0 ? '<<<' : '--';
    drawOutlinedText(ctx, `Wind ${windDir} ${Math.abs(this.wind)}`, W - 20, 30, { size: 20, fill: '#59d8ff', align: 'right' });
    if (player) {
      const left = Math.max(0, this._arrowsLeft);
      const hint = player.isAI ? `${player.name} is lining up a shot...` : `${player.name} - arrows left ${left}`;
      drawOutlinedText(ctx, hint, 20, 62, { size: 18, fill: '#fff9ee', align: 'left' });
    }
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 22, { size: 19, fill: '#ffd23f' });
  }
}
