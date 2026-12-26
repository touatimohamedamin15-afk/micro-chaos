/**
 * Hungry Hippos — a feeding-frenzy pond for 2–4 players.
 * Steer your hippo with the drag pad, lunge with CHOMP and snap up rolling
 * fruit before rivals. Berries +1, melons +2, golden pears +3. Soap bubbles
 * stun for a moment. Three 14-second feeding rounds; most points wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  rand,
  fitArcadeCanvas,
  drawOutlinedText,
  spawnBurst,
  stepParticles,
  drawParticles,
  KEY_LAYOUTS,
  readKeyVector,
  createJoystickDeck,
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const POND = Object.freeze({ left: 60, top: 92, right: W - 60, bottom: H - 54 });
const HIPPO_R = 30;
const BASE_SPEED = 240;
const LUNGE_SPEED = 540;
const LUNGE_TIME = 0.2;
const LUNGE_COOLDOWN = 0.75;
const ROUND_TIME = 14;
const BASE_ROUNDS = 3;
const STUN_TIME = 1.1;

const FRUITS = Object.freeze([
  { kind: 'berry', emoji: '🍓', value: 1, color: '#ff5d7a', weight: 0.56, radius: 17 },
  { kind: 'melon', emoji: '🍉', value: 2, color: '#35e3c3', weight: 0.3, radius: 20 },
  { kind: 'pear', emoji: '🍐', value: 3, color: '#ffd23f', weight: 0.14, radius: 18 },
]);

const AI_STRATEGY = Object.freeze({
  easy: { speed: 155, lungeSkill: 0.3, think: 0.35, noise: 90 },
  medium: { speed: 190, lungeSkill: 0.65, think: 0.22, noise: 45 },
  hard: { speed: 222, lungeSkill: 0.95, think: 0.12, noise: 12 },
});

const SPAWN_POINTS = Object.freeze({
  2: [{ x: 250, y: 360 }, { x: 710, y: 360 }],
  3: [{ x: 220, y: 380 }, { x: 740, y: 380 }, { x: 480, y: 500 }],
  4: [{ x: 210, y: 330 }, { x: 750, y: 330 }, { x: 330, y: 500 }, { x: 630, y: 500 }],
});

export class HungryHipposGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 1.2;
    this._roundTimer = ROUND_TIME;
    this._hippos = [];
    this._fruits = [];
    this._bubbles = [];
    this._particles = [];
    this._spawnTimer = 0;
    this._bubbleTimer = 0;
    this._controls = new Map();
    this._actionQueued = new Set();
    this._keys = new Set();
    this._deck = null;
    this._ended = false;
    this._canvas = null;
    this._ctx = null;
    this._framePending = false;
    this._lastTs = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.container.innerHTML = `
      <section class="arcade-game hungry-hippos-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">FEEDING FRENZY · THREE ROUNDS</span>
            <p class="arcade-subtitle">Steer your hippo around the pond and gobble fruit before rivals. CHOMP lunges forward — dodge the soap bubbles or get stunned.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="status">Ready</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Hungry Hippos. Steer your hippo to eat fruit and dodge soap bubbles."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> drag your pad to swim, tap CHOMP to lunge. <strong>Keyboard:</strong> P1 arrows + Space, P2 WASD + F, P3 IJKL + U, P4 numpad + 0.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillStatus = this.container.querySelector('[data-pill="status"]');

    const humans = this.players.filter((p) => !p.isAI);
    this._controls = new Map(humans.map((p) => [p.id, { x: 0, y: 0 }]));
    this._deck = createJoystickDeck({
      game: this,
      container: this.container.querySelector('[data-deck]'),
      humans,
      actionLabel: 'CHOMP',
      onVector: (playerId, x, y) => {
        const c = this._controls.get(playerId);
        if (c) {
          c.x = x;
          c.y = y;
        }
      },
      onAction: (playerId) => this._actionQueued.add(playerId),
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
    this._beginRound(1);
  }

  onPause() {
    this._framePending = false;
    this._keys.clear();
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
    this._hippos = [];
    this._fruits = [];
    this._bubbles = [];
    this._particles = [];
    this._controls.clear();
    this._actionQueued.clear();
    this._keys.clear();
    this._deck = null;
    this._canvas = null;
    this._ctx = null;
  }

  _beginRound(number) {
    this.round = number;
    this._state = 'countdown';
    this._stateTimer = 1.2;
    this._roundTimer = ROUND_TIME;
    this._fruits = [];
    this._bubbles = [];
    this._particles = [];
    this._spawnTimer = 0.2;
    this._bubbleTimer = 1.1;
    this._keys.clear();
    this._deck?.reset();
    for (const c of this._controls.values()) {
      c.x = 0;
      c.y = 0;
    }
    this._actionQueued.clear();
    const spots = SPAWN_POINTS[this.players.length] || SPAWN_POINTS[2];
    this._hippos = this.players.map((player, index) => ({
      playerId: player.id,
      name: player.name,
      color: player.color || '#ff9f43',
      isAI: player.isAI,
      difficulty: player.difficulty || this.difficulty || 'easy',
      seatIndex: index,
      x: spots[index]?.x || W / 2,
      y: spots[index]?.y || H / 2,
      vx: 0,
      vy: 0,
      dirX: index % 2 === 0 ? 1 : -1,
      dirY: 0,
      stun: 0,
      lunge: 0,
      cooldown: 0,
      chomp: 0,
      aiThink: 0,
      aiTarget: null,
      aiJitterX: 0,
      aiJitterY: 0,
    }));
    if (this._pillRound) this._pillRound.textContent = `Round ${number}/${BASE_ROUNDS}`;
    if (this._pillStatus) this._pillStatus.textContent = 'Ready...';
  }

  _pickFruitKind() {
    const roll = Math.random();
    let acc = 0;
    for (const fruit of FRUITS) {
      acc += fruit.weight;
      if (roll <= acc) return fruit;
    }
    return FRUITS[0];
  }

  _spawnFruit() {
    if (this._fruits.length >= 7) return;
    const def = this._pickFruitKind();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const x = rand(POND.left + 50, POND.right - 50);
      const y = rand(POND.top + 50, POND.bottom - 50);
      const clear = this._fruits.every((f) => Math.hypot(f.x - x, f.y - y) > 76)
        && this._hippos.every((h) => Math.hypot(h.x - x, h.y - y) > 70);
      if (clear) {
        this._fruits.push({
          kind: def.kind,
          emoji: def.emoji,
          value: def.value,
          color: def.color,
          radius: def.radius,
          x,
          y,
          vx: rand(-38, 38),
          vy: rand(-34, 34),
          age: 0,
          phase: rand(0, TAU),
        });
        return;
      }
    }
  }

  _spawnBubble() {
    if (this._bubbles.length >= 5) return;
    const x = rand(POND.left + 60, POND.right - 60);
    const y = rand(POND.top + 60, POND.bottom - 60);
    if (this._hippos.some((h) => Math.hypot(h.x - x, h.y - y) < 90)) return;
    this._bubbles.push({
      x,
      y,
      vx: rand(-46, 46),
      vy: rand(-40, 40),
      radius: 26,
      life: rand(5, 8),
      phase: rand(0, TAU),
    });
  }

  _tryChomp(hippo) {
    if (hippo.cooldown > 0 || hippo.stun > 0 || hippo.lunge > 0) return;
    hippo.lunge = LUNGE_TIME;
    hippo.cooldown = LUNGE_COOLDOWN;
    hippo.chomp = 0.24;
    if (Math.hypot(hippo.dirX, hippo.dirY) < 0.2) {
      hippo.dirX = 1;
      hippo.dirY = 0;
    }
    const len = Math.hypot(hippo.dirX, hippo.dirY) || 1;
    hippo.dirX /= len;
    hippo.dirY /= len;
    spawnBurst(this._particles, hippo.x, hippo.y, hippo.color, 5, { speed: 90, life: 0.25, size: 2.5 });
  }

  _step(dt) {
    if (this._phase !== 'playing' || this.lifecycle !== 'playing') return;
    stepParticles(this._particles, dt, 2.2);

    if (this._state === 'countdown') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        this._state = 'feeding';
        if (this._pillStatus) this._pillStatus.textContent = 'FEED!';
      }
      return;
    }

    if (this._state === 'roundOver') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) {
        if (this.round >= BASE_ROUNDS) this._finishMatch();
        else this._beginRound(this.round + 1);
      }
      return;
    }

    // Feeding
    this._roundTimer = Math.max(0, this._roundTimer - dt);
    if (this._pillStatus) this._pillStatus.textContent = `FEED! ${Math.ceil(this._roundTimer)}s`;

    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0) {
      this._spawnFruit();
      this._spawnTimer = rand(0.5, 0.85);
    }
    this._bubbleTimer -= dt;
    if (this._bubbleTimer <= 0) {
      this._spawnBubble();
      this._bubbleTimer = rand(1.5, 2.6);
    }

    // Drift fruit and bubbles
    for (const fruit of this._fruits) {
      fruit.age += dt;
      fruit.x += fruit.vx * dt;
      fruit.y += fruit.vy * dt;
      if (fruit.x < POND.left + 34) {
        fruit.x = POND.left + 34;
        fruit.vx = Math.abs(fruit.vx);
      } else if (fruit.x > POND.right - 34) {
        fruit.x = POND.right - 34;
        fruit.vx = -Math.abs(fruit.vx);
      }
      if (fruit.y < POND.top + 34) {
        fruit.y = POND.top + 34;
        fruit.vy = Math.abs(fruit.vy);
      } else if (fruit.y > POND.bottom - 34) {
        fruit.y = POND.bottom - 34;
        fruit.vy = -Math.abs(fruit.vy);
      }
      fruit.vx *= Math.exp(-0.5 * dt);
      fruit.vy *= Math.exp(-0.5 * dt);
    }
    for (let i = this._bubbles.length - 1; i >= 0; i -= 1) {
      const bubble = this._bubbles[i];
      bubble.life -= dt;
      bubble.x += bubble.vx * dt;
      bubble.y += bubble.vy * dt;
      if (bubble.x < POND.left + 34 || bubble.x > POND.right - 34) bubble.vx *= -1;
      if (bubble.y < POND.top + 34 || bubble.y > POND.bottom - 34) bubble.vy *= -1;
      bubble.x = clampNumber(bubble.x, POND.left + 34, POND.right - 34);
      bubble.y = clampNumber(bubble.y, POND.top + 34, POND.bottom - 34);
      if (bubble.life <= 0) this._bubbles.splice(i, 1);
    }

    // Hippos
    for (const hippo of this._hippos) {
      if (hippo.cooldown > 0) hippo.cooldown = Math.max(0, hippo.cooldown - dt);
      if (hippo.chomp > 0) hippo.chomp = Math.max(0, hippo.chomp - dt);
      if (hippo.stun > 0) {
        hippo.stun = Math.max(0, hippo.stun - dt);
        hippo.vx *= Math.exp(-8 * dt);
        hippo.vy *= Math.exp(-8 * dt);
        hippo.x = clampNumber(hippo.x + hippo.vx * dt, POND.left + HIPPO_R, POND.right - HIPPO_R);
        hippo.y = clampNumber(hippo.y + hippo.vy * dt, POND.top + HIPPO_R, POND.bottom - HIPPO_R);
        hippo.lunge = 0;
        continue;
      }

      let ix = 0;
      let iy = 0;
      let wantChomp = false;
      if (hippo.isAI) {
        const strategy = AI_STRATEGY[hippo.difficulty] || AI_STRATEGY.easy;
        hippo.aiThink -= dt;
        if (hippo.aiThink <= 0) {
          hippo.aiThink = strategy.think;
          hippo.aiJitterX = rand(-strategy.noise, strategy.noise);
          hippo.aiJitterY = rand(-strategy.noise, strategy.noise);
          // Pick the juiciest reachable fruit.
          let best = null;
          let bestScore = -Infinity;
          for (const fruit of this._fruits) {
            const d = Math.hypot(fruit.x - hippo.x, fruit.y - hippo.y);
            const danger = this._bubbles.some((b) => Math.hypot(b.x - (hippo.x + fruit.x) / 2, b.y - (hippo.y + fruit.y) / 2) < 70);
            const score = fruit.value * 46 - d - (danger ? 150 : 0);
            if (score > bestScore) {
              bestScore = score;
              best = fruit;
            }
          }
          hippo.aiTarget = best ? { x: best.x, y: best.y } : null;
        }
        let tx = hippo.aiTarget?.x ?? W / 2;
        let ty = hippo.aiTarget?.y ?? (POND.top + POND.bottom) / 2;
        // Repel from bubbles.
        for (const bubble of this._bubbles) {
          const d = Math.hypot(bubble.x - hippo.x, bubble.y - hippo.y);
          if (d < 96 && d > 0.1) {
            tx = hippo.x - ((bubble.x - hippo.x) / d) * 140;
            ty = hippo.y - ((bubble.y - hippo.y) / d) * 140;
          }
        }
        tx += hippo.aiJitterX * 0.3;
        ty += hippo.aiJitterY * 0.3;
        const dx = tx - hippo.x;
        const dy = ty - hippo.y;
        const len = Math.hypot(dx, dy);
        if (len > 14) {
          ix = dx / len;
          iy = dy / len;
        }
        const target = hippo.aiTarget;
        if (target && len < 118 && hippo.cooldown <= 0 && Math.random() < strategy.lungeSkill) wantChomp = true;
        hippo.vx = ix * strategy.speed;
        hippo.vy = iy * strategy.speed;
      } else {
        const c = this._controls.get(hippo.playerId) || { x: 0, y: 0 };
        const layout = KEY_LAYOUTS[hippo.seatIndex % KEY_LAYOUTS.length] || KEY_LAYOUTS[0];
        const keyVec = readKeyVector(this._keys, layout);
        ix = keyVec.x || c.x || 0;
        iy = keyVec.y || c.y || 0;
        const len = Math.hypot(ix, iy);
        if (len > 1) {
          ix /= len;
          iy /= len;
        }
        const keyAction = layout.action.some((code) => this._keys.has(code));
        if (this._actionQueued.has(hippo.playerId) || keyAction) {
          wantChomp = true;
          this._actionQueued.delete(hippo.playerId);
        }
        const speed = BASE_SPEED;
        hippo.vx = ix * speed;
        hippo.vy = iy * speed;
      }

      if (wantChomp) {
        const len = Math.hypot(ix, iy);
        if (len > 0.2) {
          hippo.dirX = ix / len;
          hippo.dirY = iy / len;
        }
        this._tryChomp(hippo);
      }

      let moveSpeed = 0;
      if (hippo.lunge > 0) {
        hippo.lunge = Math.max(0, hippo.lunge - dt);
        moveSpeed = LUNGE_SPEED;
        hippo.x += hippo.dirX * moveSpeed * dt;
        hippo.y += hippo.dirY * moveSpeed * dt;
      } else {
        if (Math.hypot(hippo.vx, hippo.vy) > 12) {
          const len = Math.hypot(hippo.vx, hippo.vy);
          hippo.dirX = hippo.vx / len;
          hippo.dirY = hippo.vy / len;
        }
        hippo.x += hippo.vx * dt;
        hippo.y += hippo.vy * dt;
      }
      hippo.x = clampNumber(hippo.x, POND.left + HIPPO_R, POND.right - HIPPO_R);
      hippo.y = clampNumber(hippo.y, POND.top + HIPPO_R, POND.bottom - HIPPO_R);

      // Bubble collisions
      for (let i = this._bubbles.length - 1; i >= 0; i -= 1) {
        const bubble = this._bubbles[i];
        if (Math.hypot(bubble.x - hippo.x, bubble.y - hippo.y) < bubble.radius + HIPPO_R * 0.8) {
          this._bubbles.splice(i, 1);
          hippo.stun = STUN_TIME;
          hippo.lunge = 0;
          spawnBurst(this._particles, hippo.x, hippo.y, '#9fe8ff', 14, { speed: 170, life: 0.45, size: 3.5 });
          break;
        }
      }

      // Fruit eating
      if (hippo.stun <= 0) {
        const reach = HIPPO_R + (hippo.lunge > 0 ? 34 : 16);
        for (let i = this._fruits.length - 1; i >= 0; i -= 1) {
          const fruit = this._fruits[i];
          // Munch from the mouth side of the hippo.
          const mouthX = hippo.x + hippo.dirX * HIPPO_R * 0.7;
          const mouthY = hippo.y + hippo.dirY * HIPPO_R * 0.7;
          if (Math.hypot(fruit.x - mouthX, fruit.y - mouthY) < reach + fruit.radius * 0.4) {
            this._fruits.splice(i, 1);
            const next = (this.scores.get(hippo.playerId) || 0) + fruit.value;
            this.scores.set(hippo.playerId, next);
            this.emitScoreUpdate(hippo.playerId, next);
            hippo.chomp = 0.2;
            spawnBurst(this._particles, fruit.x, fruit.y, fruit.color, 10, { speed: 170, life: 0.4, size: 3.5 });
            break;
          }
        }
      }
    }

    if (this._roundTimer <= 0) {
      this._state = 'roundOver';
      this._stateTimer = 1.5;
      if (this._pillStatus) this._pillStatus.textContent = 'Feeding over!';
    }
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    const entries = Array.from(this.scores.entries());
    const maxScore = Math.max(...entries.map(([, s]) => s));
    const winnerIds = entries.filter(([, s]) => s === maxScore).map(([id]) => id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = maxScore <= 0
      ? 'The pond stayed quiet — nobody got a bite!'
      : `${winners.map((w) => w.name).join(' & ')} gobbled ${maxScore} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: BASE_ROUNDS,
      summary,
    });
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

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);

    // Surrounding grass and pool
    ctx.fillStyle = '#10281e';
    ctx.fillRect(0, 0, W, H);
    const pond = ctx.createRadialGradient(W / 2, 320, 60, W / 2, 320, 520);
    pond.addColorStop(0, '#1b6f9a');
    pond.addColorStop(1, '#0d3c5c');
    ctx.fillStyle = pond;
    ctx.beginPath();
    ctx.roundRect(POND.left - 12, POND.top - 12, POND.right - POND.left + 24, POND.bottom - POND.top + 24, 60);
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#c9a25b';
    ctx.stroke();

    // Water ripples
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 2;
    const t = performance.now() / 1000;
    for (let i = 0; i < 6; i += 1) {
      const y = POND.top + 40 + i * 72;
      ctx.beginPath();
      for (let x = POND.left; x <= POND.right; x += 28) {
        const yy = y + Math.sin(x / 46 + t * 1.4 + i) * 5;
        if (x === POND.left) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }

    // Lily pads
    for (let i = 0; i < 5; i += 1) {
      const px = POND.left + 90 + ((i * 197) % (POND.right - POND.left - 180));
      const py = POND.top + 70 + ((i * 131) % (POND.bottom - POND.top - 140));
      ctx.fillStyle = 'rgba(46,204,113,0.25)';
      ctx.beginPath();
      ctx.arc(px, py, 26, 0.3, TAU - 0.2);
      ctx.lineTo(px, py);
      ctx.closePath();
      ctx.fill();
    }

    // Bubbles
    for (const bubble of this._bubbles) {
      const wobble = 1 + Math.sin(t * 4 + bubble.phase) * 0.06;
      ctx.save();
      ctx.translate(bubble.x, bubble.y);
      ctx.scale(wobble, 2 - wobble);
      const g = ctx.createRadialGradient(-8, -8, 3, 0, 0, bubble.radius);
      g.addColorStop(0, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.5, 'rgba(159,232,255,0.4)');
      g.addColorStop(1, 'rgba(159,232,255,0.12)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, bubble.radius, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#9fe8ff';
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.beginPath();
      ctx.arc(-8, -9, 4, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Fruits
    for (const fruit of this._fruits) {
      const bob = Math.sin(t * 2.6 + fruit.phase) * 2;
      ctx.save();
      ctx.translate(fruit.x, fruit.y + bob);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.ellipse(2, 8, fruit.radius, fruit.radius * 0.45, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = fruit.color;
      ctx.beginPath();
      ctx.arc(0, 0, fruit.radius + 5, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      ctx.font = `${Math.round(fruit.radius * 1.55)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#090713';
      ctx.fillText(fruit.emoji, 0, 2);
      ctx.restore();
    }

    // Hippos
    for (const hippo of this._hippos) {
      const angle = Math.atan2(hippo.dirY, hippo.dirX);
      ctx.save();
      ctx.translate(hippo.x, hippo.y);
      if (hippo.stun > 0) ctx.globalAlpha = 0.55;
      // shadow
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.ellipse(3, 6, HIPPO_R * 1.05, HIPPO_R * 0.7, 0, 0, TAU);
      ctx.fill();
      ctx.rotate(angle);
      // body
      ctx.fillStyle = hippo.color;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#090713';
      ctx.beginPath();
      ctx.ellipse(0, 0, HIPPO_R * 1.12, HIPPO_R * 0.86, 0, 0, TAU);
      ctx.fill();
      ctx.stroke();
      // ears
      ctx.beginPath();
      ctx.arc(-HIPPO_R * 0.5, -HIPPO_R * 0.72, 8, 0, TAU);
      ctx.arc(-HIPPO_R * 0.5, HIPPO_R * 0.72, 8, 0, TAU);
      ctx.fill();
      ctx.stroke();
      // snout
      const open = hippo.chomp > 0 ? 1.35 : 1;
      ctx.fillStyle = '#ffd6e0';
      ctx.beginPath();
      ctx.ellipse(HIPPO_R * 0.72, 0, HIPPO_R * 0.5 * open, HIPPO_R * 0.64, 0, 0, TAU);
      ctx.fill();
      ctx.stroke();
      // nostrils
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(HIPPO_R * 0.86, -7, 3, 0, TAU);
      ctx.arc(HIPPO_R * 0.86, 7, 3, 0, TAU);
      ctx.fill();
      // eyes
      ctx.fillStyle = '#fff9ee';
      ctx.beginPath();
      ctx.arc(HIPPO_R * 0.1, -HIPPO_R * 0.5, 6, 0, TAU);
      ctx.arc(HIPPO_R * 0.1, HIPPO_R * 0.5, 6, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#090713';
      ctx.beginPath();
      ctx.arc(HIPPO_R * 0.18, -HIPPO_R * 0.5, 2.6, 0, TAU);
      ctx.arc(HIPPO_R * 0.18, HIPPO_R * 0.5, 2.6, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Label
      drawOutlinedText(ctx, hippo.name.split(' ')[0], hippo.x, hippo.y - HIPPO_R - 20, {
        size: 14,
        fill: hippo.color,
        lineWidth: 4,
      });
      if (hippo.stun > 0) {
        drawOutlinedText(ctx, '💫', hippo.x, hippo.y - HIPPO_R - 40, { size: 20, lineWidth: 0 });
      }
    }

    drawParticles(ctx, this._particles);

    // HUD
    drawOutlinedText(ctx, `Round ${Math.min(this.round, BASE_ROUNDS)} / ${BASE_ROUNDS}`, 24, 34, {
      size: 24,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `${Math.max(0, Math.ceil(this._roundTimer))}s`, W - 26, 34, {
      size: 26,
      fill: '#35e3c3',
      align: 'right',
    });
    const scoreLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoreLine, W / 2, 34, { size: 20, fill: '#fff9ee' });

    // State banners
    if (this._state === 'countdown') {
      drawOutlinedText(ctx, 'READY', W / 2, H / 2 - 20, { size: 48, fill: '#ffd23f' });
      drawOutlinedText(ctx, 'FEEDING STARTS IN...', W / 2, H / 2 + 30, { size: 22, fill: '#fff9ee' });
    } else if (this._state === 'roundOver') {
      drawOutlinedText(ctx, `ROUND ${this.round} OVER!`, W / 2, H / 2, { size: 44, fill: '#ffd23f' });
    }
  }
}
