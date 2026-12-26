/**
 * Whack Hammer — arcade whack-off. Tap glowing targets as they pop out of
 * nine holes: regular moles score +1, golden moles +3, bombs cost -2 and
 * reset your combo. Every player takes one 15-second shift; highest total wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  randInt,
  fitArcadeCanvas,
  stagePoint,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  isEditableTarget,
} from './_shared.js';

const W = 390;
const H = 460;
const HOLES = 3;
const SHIFT_TIME = 15;
const AI_BLITZ = 6.5;
const HOLE_R = 44;
const HIT_RADIUS = 52;
const GRID_LEFT = 30;
const GRID_TOP = 55;
const GRID_STEP = 95;

const KINDS = Object.freeze({
  mole: { emoji: '🐹', value: 1, color: '#ffd23f', weight: 0.7 },
  gold: { emoji: '🌟', value: 3, color: '#fff08a', weight: 0.16 },
  bomb: { emoji: '💣', value: -2, color: '#ff4d6d', weight: 0.14 },
});

const AI_STRATEGY = Object.freeze({
  easy: { think: 0.52, bombBlunder: 0.34, missChance: 0.28 },
  medium: { think: 0.4, bombBlunder: 0.14, missChance: 0.12 },
  hard: { think: 0.3, bombBlunder: 0.03, missChance: 0.03 },
});

export class WhackHammerGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this._phase = 'idle';
    this._targets = [];
    this._particles = [];
    this._turnTime = SHIFT_TIME;
    this._blitz = false;
    this._spawnTimer = 0.3;
    this._combo = 0;
    this._aiClock = 0;
    this._flash = 0;
    this._flashText = '';
    this._flashColor = '#fff9ee';
    this._cursor = { x: W / 2, y: H / 2 };
    this._keyHeld = new Set();
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
    this._keys = new Set();
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game whack-hammer-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">WHACK SHIFT · MIND THE BOMBS</span>
            <p class="arcade-subtitle">Tap moles for points and build a combo. Golden moles pay triple — bombs cost 2 and wipe your combo.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="shift">Shift 1</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="turn">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Whack Hammer. Tap the popping moles and avoid bombs."></canvas>
        </div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap a mole to whack it. <strong>Keyboard:</strong> arrows move the hammer, Space whacks.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillTurn = this.container.querySelector('[data-pill="turn"]');

    this.listen(this._canvas, 'pointermove', (event) => {
      if (this.lifecycle !== 'playing') return;
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._cursor = { x: point.x, y: point.y };
    });
    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI) return;
      const point = stagePoint(event, this._canvas, W, H);
      this._cursor = { x: point.x, y: point.y };
      this._whackAt(player, point.x, point.y);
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
    this._targets = [];
    this._particles = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._targets = [];
    this._particles = [];
    this._combo = 0;
    this._flash = 0;
    this._spawnTimer = 0.25;
    this._aiClock = 0.5;
    this._blitz = Boolean(player.isAI);
    this._turnTime = this._blitz ? AI_BLITZ : SHIFT_TIME;
    this._cursor = { x: W / 2, y: H / 2 + 40 };
    this._keys.clear();
    if (this._pillTurn) this._pillTurn.textContent = `${player.name} · 0 pts`;
  }

  _holeCenter(index) {
    const row = Math.floor(index / HOLES);
    const col = index % HOLES;
    return {
      x: GRID_LEFT + col * GRID_STEP,
      y: GRID_TOP + row * GRID_STEP,
    };
  }

  _pickKind() {
    const roll = Math.random();
    let acc = 0;
    for (const [key, def] of Object.entries(KINDS)) {
      acc += def.weight;
      if (roll <= acc) return key;
    }
    return 'mole';
  }

  _spawnTarget() {
    const occupied = new Set(this._targets.map((t) => t.hole));
    const free = [];
    for (let i = 0; i < HOLES * HOLES; i += 1) if (!occupied.has(i)) free.push(i);
    if (!free.length) return;
    const hole = free[randInt(0, free.length - 1)];
    const kind = this._pickKind();
    const def = KINDS[kind];
    const center = this._holeCenter(hole);
    const target = {
      hole,
      kind,
      emoji: def.emoji,
      value: def.value,
      color: def.color,
      x: center.x,
      y: center.y,
      age: 0,
      life: this._blitz ? rand(1.4, 2.1) : rand(1.05, 1.65),
    };
    this._targets.push(target);
    // Small decoy chance: an extra target pops up alongside on later shifts.
    if (this._targets.length < 3 && Math.random() < 0.28) {
      const others = free.filter((h) => h !== hole);
      if (others.length) {
        const extraHole = others[randInt(0, others.length - 1)];
        const ek = this._pickKind();
        const eDef = KINDS[ek];
        const ec = this._holeCenter(extraHole);
        this._targets.push({
          hole: extraHole,
          kind: ek,
          emoji: eDef.emoji,
          value: eDef.value,
          color: eDef.color,
          x: ec.x,
          y: ec.y,
          age: 0,
          life: this._blitz ? rand(1.4, 2.1) : rand(1.0, 1.5),
        });
      }
    }
  }

  _whackAt(player, x, y) {
    if (this._ended || this.lifecycle !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    let hit = null;
    let best = Infinity;
    for (const target of this._targets) {
      if (target.age < 0.18) continue;
      const d = Math.hypot(target.x - x, target.y - y);
      if (d <= HIT_RADIUS && d < best) {
        best = d;
        hit = target;
      }
    }
    if (!hit) {
      this._combo = 0;
      spawnBurst(this._particles, x, y, '#8f86ad', 4, { speed: 90, life: 0.25, size: 2.5 });
      return;
    }
    this._targets = this._targets.filter((t) => t !== hit);
    if (hit.kind === 'bomb') {
      this._combo = 0;
      const next = (this.scores.get(player.id) || 0) + hit.value;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._flash = 0.4;
      this._flashText = 'BOMB! -2';
      this._flashColor = '#ff4d6d';
      spawnBurst(this._particles, hit.x, hit.y, '#ff4d6d', 16, { speed: 210, life: 0.45, size: 4 });
      return;
    }
    this._combo += 1;
    const bonus = Math.floor(this._combo / 3);
    const gained = hit.value + bonus;
    const next = (this.scores.get(player.id) || 0) + gained;
    this.scores.set(player.id, next);
    this.emitScoreUpdate(player.id, next);
    this._flash = 0.32;
    this._flashText = `+${gained}${bonus > 0 ? `  COMBO x${this._combo}` : ''}`;
    this._flashColor = hit.color;
    spawnBurst(this._particles, hit.x, hit.y, hit.color, 10, { speed: 180, life: 0.38, size: 3.5 });
  }

  _aiStep(dt, player) {
    const strategy = AI_STRATEGY[player.difficulty || this.difficulty] || AI_STRATEGY.easy;
    this._aiClock -= dt;
    if (this._aiClock > 0) return;
    this._aiClock = strategy.think + rand(-0.06, 0.08);
    const ready = this._targets.filter((t) => t.age > 0.15);
    if (!ready.length) {
      this._aiClock = 0.12;
      return;
    }
    const safe = ready.filter((t) => t.kind !== 'bomb');
    let pick = null;
    if (safe.length && Math.random() > strategy.bombBlunder) {
      const gold = safe.find((t) => t.kind === 'gold');
      pick = gold || safe[randInt(0, safe.length - 1)];
    } else {
      pick = ready[randInt(0, ready.length - 1)];
    }
    if (!pick) return;
    if (Math.random() < strategy.missChance) {
      this._flash = 0.2;
      this._flashText = 'MISS';
      this._flashColor = '#d8d2c4';
      return;
    }
    this._whackAt(player, pick.x, pick.y);
  }

  _handleKeys(dt, player) {
    if (player.isAI) return;
    const layout = KEY_LAYOUTS[player.seatIndex || 0] || KEY_LAYOUTS[0];
    const has = (codes) => codes.some((code) => this._keys.has(code));
    const speed = 520 * dt;
    if (has(layout.left)) this._cursor.x -= speed;
    if (has(layout.right)) this._cursor.x += speed;
    if (has(layout.up)) this._cursor.y -= speed;
    if (has(layout.down)) this._cursor.y += speed;
    this._cursor.x = clampNumber(this._cursor.x, 30, W - 30);
    this._cursor.y = clampNumber(this._cursor.y, 120, H - 40);
    const actionDown = has(layout.action);
    if (actionDown && !this._keyHeld.has(player.id)) {
      this._keyHeld.add(player.id);
      this._whackAt(player, this._cursor.x, this._cursor.y);
    } else if (!actionDown) {
      this._keyHeld.delete(player.id);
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
    const player = this.activePlayer;
    if (!player) return;

    this._turnTime = Math.max(0, this._turnTime - dt);
    if (this._flash > 0) this._flash = Math.max(0, this._flash - dt);

    if (this._pillTurn) {
      this._pillTurn.textContent = `${player.name} · ${this.scores.get(player.id) || 0} pts · ${Math.ceil(this._turnTime)}s`;
    }

    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0 && this._targets.length < 3) {
      this._spawnTarget();
      this._spawnTimer = this._blitz ? rand(0.24, 0.36) : rand(0.42, 0.68);
    }

    for (const target of this._targets) target.age += dt;
    this._targets = this._targets.filter((t) => t.age < t.life);

    if (player.isAI) this._aiStep(dt, player);
    else this._handleKeys(dt, player);

    stepParticles(this._particles, dt, 2.2);

    if (this._turnTime <= 0) this._finishTurn(player);
  }

  _finishTurn(player) {
    if (this._ended) return;
    const index = this.players.findIndex((p) => p.id === player.id);
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      this._finishMatch();
      return;
    }
    this.emitTurnEnd(this.players[nextIndex]);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = `${winners.map((w) => w.name).join(' & ')} ruled the hammer shift with ${maxScore} pts!`;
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

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#2a1838');
    bg.addColorStop(1, '#100b20');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Checker stage floor
    for (let r = 0; r < 3; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        const center = this._holeCenter(r * HOLES + c);
        ctx.fillStyle = (r + c) % 2 === 0 ? 'rgba(255,210,63,0.05)' : 'rgba(53,227,195,0.045)';
        ctx.beginPath();
        ctx.roundRect(center.x - 76, center.y - 72, 152, 144, 20);
        ctx.fill();
      }
    }

    // Holes
    for (let i = 0; i < HOLES * HOLES; i += 1) {
      const { x, y } = this._holeCenter(i);
      ctx.fillStyle = '#080612';
      ctx.beginPath();
      ctx.ellipse(x, y + 8, HOLE_R, HOLE_R * 0.66, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,210,63,0.32)';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, y + 4, HOLE_R - 10, HOLE_R * 0.58 - 6, 0, 0, TAU);
      ctx.stroke();
    }

    // Targets rising out of holes
    const sortedTargets = [...this._targets].sort((a, b) => a.y - b.y);
    for (const target of sortedTargets) {
      const rise = clampNumber(target.age / 0.15, 0, 1);
      const fall = clampNumber((target.life - target.age) / 0.16, 0, 1);
      const pop = Math.min(rise, fall);
      const r = 42 * pop;
      if (r <= 2) continue;
      const bob = Math.sin(target.age * 9) * 3;
      ctx.save();
      ctx.translate(target.x, target.y + 2 - 16 * pop + bob);
      ctx.fillStyle = target.color;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.font = `${Math.round(r * 1.25)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#090713';
      ctx.fillText(target.emoji, 0, 2);
      if (target.kind !== 'mole') {
        drawOutlinedText(ctx, target.kind === 'gold' ? '+3' : '-2', 0, -r - 10, {
          size: 16,
          fill: target.color,
          stroke: '#090713',
        });
      }
      ctx.restore();
    }

    drawParticles(ctx, this._particles);

    // Hammer cursor for humans
    const player = this.activePlayer;
    if (player && !player.isAI && this.lifecycle === 'playing') {
      const { x, y } = this._cursor;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.5);
      ctx.fillStyle = '#c98b4b';
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(-5, 2, 10, 44, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ff6b6b';
      ctx.beginPath();
      ctx.roundRect(-24, -20, 48, 26, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,249,238,0.35)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.arc(x, y, 46, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Flash text
    if (this._flash > 0 && this._flashText) {
      drawOutlinedText(ctx, this._flashText, W / 2, 100, {
        size: 34,
        fill: this._flashColor,
        stroke: '#090713',
      });
    }

    // HUD
    drawOutlinedText(ctx, player ? (player.isAI ? `${player.name} is on a blitz!` : `${player.name}: tap the moles!`) : '', 22, 34, {
      size: 22,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `${Math.ceil(this._turnTime)}s`, W - 24, 34, {
      size: 26,
      fill: this._turnTime < 4 ? '#ff4d6d' : '#35e3c3',
      align: 'right',
    });

    // Shift timer bar
    const total = this._blitz ? AI_BLITZ : SHIFT_TIME;
    const ratio = clampNumber(this._turnTime / total, 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.beginPath();
    ctx.roundRect(24, H - 34, W - 48, 14, 7);
    ctx.fill();
    ctx.fillStyle = ratio < 0.28 ? '#ff4d6d' : '#ffd23f';
    ctx.beginPath();
    ctx.roundRect(24, H - 34, Math.max(10, (W - 48) * ratio), 14, 7);
    ctx.fill();

    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ');
    drawOutlinedText(ctx, scoreLine, W / 2, H - 58, { size: 19, fill: '#fff9ee' });
  }
}
