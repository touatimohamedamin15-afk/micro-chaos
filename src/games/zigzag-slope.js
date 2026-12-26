/**
 * Zigzag Slope — downhill switchback slider for 2–4 players.
 *
 * Each slider auto-descends a narrow zigzag chute. Tap LEFT or RIGHT to flip
 * direction at the glowing turn gates: flip at the right moment and you stay
 * centred, flip too early or late and you slide off the cliff. First slider
 * down banks +3, next slider down adds +1 (3–4 players); last one on the
 * slope takes the round if nobody makes it. Three rounds, then tiebreaks
 * while the lead is tied (max five).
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
  isEditableTarget,
} from './_shared.js';

const W = 960;
const H = 600;
const TOP = 112;
const BOTTOM = 554;
const SEGMENTS = 5;
const SEG_H = (BOTTOM - TOP) / SEGMENTS;
const AMP = 42;
const TOL = 40;
const COL_MAX = 292;
const COL_GAP = 14;
const MARGIN_X = 26;
const BASE_SPEED = 108;
const ROUND_TIME = 28;
const COUNTDOWN = 1.4;
const ROUND_OVER_DELAY = 2.0;
const BASE_ROUNDS = 3;
const MAX_ROUNDS = 5;
const AWARDS = [3, 1, 0, 0];

const AI_STRATEGY = Object.freeze({
  easy: { reaction: 0.18, jitterMin: 0.55, jitterMax: 1.75, speedScale: 0.9 },
  medium: { reaction: 0.105, jitterMin: 0.62, jitterMax: 1.85, speedScale: 0.97 },
  hard: { reaction: 0.08, jitterMin: 0.85, jitterMax: 1.2, speedScale: 1.03 },
});

export class ZigzagSlopeGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.round = 1;
    this.racers = [];
    this.particles = [];
    this._phase = 'idle';
    this._state = 'countdown';
    this._stateTimer = 0;
    this._roundTimer = ROUND_TIME;
    this._finishOrder = [];
    this._outOrder = [];
    this._lastRanking = [];
    this._ended = false;
    this._keys = new Set();
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
    this._pillActive = null;
    this._deckHost = null;
    this._framePending = false;
    this._lastTs = 0;
    this._reducedMotion = false;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.container.innerHTML = `
      <section class="arcade-game zigzag-game">
        <header class="arcade-top">
          <div class="arcade-top-copy">
            <span class="arcade-eyebrow">SWITCHBACK SLIDE · FLIP THE CORNERS</span>
            <p class="arcade-subtitle">Tap LEFT or RIGHT to flip direction at each glowing gate. Miss the switch and you slide right off the mountain.</p>
          </div>
          <div class="arcade-pills">
            <span class="arcade-pill"><b data-pill="round">Round 1/${BASE_ROUNDS}</b></span>
            <span class="arcade-pill arcade-pill--live"><b data-pill="active">0 sliders</b></span>
          </div>
        </header>
        <div class="arcade-canvas-wrap arcade-canvas-wrap--direct">
          <canvas class="arcade-canvas" width="${W}" height="${H}" aria-label="Zigzag Slope. Tap left or right at each gate to follow the switchback track."></canvas>
        </div>
        <div class="arcade-deck" data-deck></div>
        <p class="arcade-legend">
          <strong>Touch:</strong> tap your <b>LEFT / RIGHT</b> buttons at each switchback.
          <strong>Keyboard:</strong> P1 ←/→ · P2 A/D · P3 J/L · P4 Numpad 4/6.
        </p>
      </section>
    `;
    this._canvas = this.container.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    this._pillRound = this.container.querySelector('[data-pill="round"]');
    this._pillActive = this.container.querySelector('[data-pill="active"]');
    this._deckHost = this.container.querySelector('[data-deck]');

    this._buildTouchDeck();

    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      this._keys.add(event.code);
    });
    this.listen(window, 'keyup', (event) => this._keys.delete(event.code));
    this.listen(window, 'blur', () => this._keys.clear());
    this.listen(this.container, 'contextmenu', (event) => event.preventDefault());
  }

  _buildTouchDeck() {
    const host = this._deckHost;
    if (!host) return;
    const humans = this.players.filter((p) => !p.isAI);
    host.hidden = humans.length === 0;
    host.replaceChildren();
    for (const player of humans) {
      const pad = document.createElement('div');
      pad.className = 'arcade-pad';
      pad.style.setProperty('--pc', player.color || '#ffd23f');

      const head = document.createElement('div');
      head.className = 'arcade-pad-head';
      const dot = document.createElement('span');
      dot.className = 'arcade-pad-dot';
      const name = document.createElement('span');
      name.className = 'arcade-pad-name';
      name.textContent = player.name;
      head.append(dot, name);

      const row = document.createElement('div');
      row.className = 'arcade-pad-row';
      for (const dir of [-1, 1]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'arcade-act';
        btn.textContent = dir < 0 ? '◀ LEFT' : 'RIGHT ▶';
        btn.setAttribute('aria-label', `${dir < 0 ? 'Flip left' : 'Flip right'} for ${player.name}`);
        btn.style.flex = '1 1 0';
        this.listen(btn, 'pointerdown', (event) => {
          event.preventDefault();
          this._humanFlip(player.id, dir);
        });
        row.appendChild(btn);
      }
      pad.append(head, row);
      host.appendChild(pad);
    }
  }

  _laneLayout() {
    const count = this.players.length;
    const available = (W - MARGIN_X * 2 - COL_GAP * (count - 1)) / count;
    const colW = Math.min(COL_MAX, available);
    const totalW = colW * count + COL_GAP * (count - 1);
    const startX = (W - totalW) / 2;
    return Array.from({ length: count }, (_, index) => {
      const left = startX + index * (colW + COL_GAP);
      return {
        left,
        right: left + colW,
        cx: left + colW / 2,
        colW,
      };
    });
  }

  _centerX(lane, y) {
    const rel = clampNumber(y - TOP, 0, BOTTOM - TOP - 0.001);
    const seg = Math.floor(rel / SEG_H);
    const t = (rel - seg * SEG_H) / SEG_H;
    return seg % 2 === 0 ? lane.cx - AMP + t * AMP * 2 : lane.cx + AMP - t * AMP * 2;
  }

  _corridorDir(y) {
    const rel = clampNumber(y - TOP, 0, BOTTOM - TOP - 0.001);
    const seg = Math.floor(rel / SEG_H);
    return seg % 2 === 0 ? 1 : -1;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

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
    this.racers = [];
    this.particles = [];
    this._finishOrder = [];
    this._outOrder = [];
    this._lastRanking = [];
    this._keys.clear();
    this._canvas = null;
    this._ctx = null;
    this._pillRound = null;
    this._pillActive = null;
    this._deckHost = null;
  }

  // ── ROUND SETUP ───────────────────────────────────────────────────────────

  _beginRound(roundNumber) {
    this.round = roundNumber;
    this._state = 'countdown';
    this._stateTimer = COUNTDOWN;
    this._roundTimer = ROUND_TIME;
    this._finishOrder = [];
    this._outOrder = [];
    this._lastRanking = [];
    this.particles = [];
    this._keys.clear();

    const lanes = this._laneLayout();
    this._lanes = lanes;
    this.racers = this.players.map((player, index) => {
      const lane = lanes[index];
      const strategy = AI_STRATEGY[player.difficulty || this.difficulty || 'easy'] || AI_STRATEGY.easy;
      return {
        id: player.id,
        name: player.name,
        color: player.color || '#ffd23f',
        isAI: player.isAI,
        difficulty: player.difficulty || this.difficulty || 'easy',
        strategy,
        laneIndex: index,
        x: lane.cx - AMP,
        y: TOP + 2,
        dir: 1,
        alive: true,
        finished: false,
        finishOrder: 0,
        prevLeft: false,
        prevRight: false,
        aiPlannedGate: -1,
        aiFlipY: 0,
        aiFlippedGate: -1,
        sparkClock: 0,
      };
    });
    if (this._pillRound) this._pillRound.textContent = `Round ${roundNumber}/${MAX_ROUNDS}`;
    this._updateActivePill();
  }

  _updateActivePill() {
    if (!this._pillActive) return;
    const active = this.racers.filter((racer) => racer.alive && !racer.finished).length;
    this._pillActive.textContent = `${active} sliding`;
  }

  _humanFlip(playerId, dir) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'running') return;
    const racer = this.racers.find((r) => r.id === playerId);
    if (!racer || racer.isAI || !racer.alive || racer.finished) return;
    this._setDir(racer, dir);
  }

  _setDir(racer, dir) {
    if (!racer.alive || racer.finished) return;
    if (racer.dir === dir) return;
    racer.dir = dir;
    spawnBurst(this.particles, racer.x, racer.y + 8, racer.color, 5, {
      speed: 95,
      life: 0.28,
      size: 2.6,
    });
  }

  // ── FRAME LOOP ────────────────────────────────────────────────────────────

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
      if (this._stateTimer <= 0) this._state = 'running';
      return;
    }
    if (this._state === 'roundOver') {
      this._stateTimer -= dt;
      if (this._stateTimer <= 0) this._afterRound();
      return;
    }
    if (this._state !== 'running') return;

    this._roundTimer -= dt;
    if (this._roundTimer <= 0) {
      this._roundTimer = 0;
      this._endRound(true);
      return;
    }

    const slope = (AMP * 2) / SEG_H;

    for (const racer of this.racers) {
      if (!racer.alive || racer.finished) continue;
      const lane = this._lanes[racer.laneIndex];
      const speed = BASE_SPEED * (racer.isAI ? racer.strategy.speedScale : 1);

      if (racer.isAI) {
        this._stepAiRacer(racer, speed);
      } else {
        const layout = KEY_LAYOUTS[racer.laneIndex] || KEY_LAYOUTS[0];
        const keys = readKeyVector(this._keys, layout);
        const leftDown = keys.x < -0.1;
        const rightDown = keys.x > 0.1;
        if (leftDown && !racer.prevLeft) this._setDir(racer, -1);
        if (rightDown && !racer.prevRight) this._setDir(racer, 1);
        racer.prevLeft = leftDown;
        racer.prevRight = rightDown;
      }

      const dy = speed * dt;
      racer.y += dy;
      racer.x += racer.dir * slope * dy;

      if (racer.y >= BOTTOM) {
        racer.y = BOTTOM;
        racer.finished = true;
        racer.finishOrder = this._finishOrder.length + 1;
        this._finishOrder.push(racer.id);
        spawnBurst(this.particles, racer.x, racer.y, racer.color, 22, { speed: 210, life: 0.65, size: 4 });
        this._updateActivePill();
        continue;
      }

      const center = this._centerX(lane, racer.y);
      const cdir = this._corridorDir(racer.y);
      if (racer.dir === cdir) {
        const pull = 1 - Math.exp(-4.2 * dt);
        racer.x += (center - racer.x) * pull;
      }
      const offset = Math.abs(racer.x - center);
      if (offset > TOL) {
        racer.alive = false;
        this._outOrder.push(racer.id);
        spawnBurst(this.particles, racer.x, racer.y, '#ff6b6b', 20, { speed: 200, life: 0.6, size: 3.8 });
        spawnBurst(this.particles, racer.x, racer.y, racer.color, 10, { speed: 140, life: 0.45, size: 3 });
        this._updateActivePill();
        continue;
      }

      // Sparkle trail
      if (!this._reducedMotion) {
        racer.sparkClock += dt;
        if (racer.sparkClock > 0.05) {
          racer.sparkClock = 0;
          this.particles.push({
            x: racer.x + rand(-4, 4),
            y: racer.y - 8,
            vx: rand(-14, 14),
            vy: rand(12, 42),
            life: 0.3,
            maxLife: 0.3,
            size: rand(1.6, 3),
            color: racer.color,
            gravity: 0,
          });
        }
      }
    }

    if (this.racers.every((racer) => racer.finished || !racer.alive)) {
      this._endRound(false);
    }
  }

  _stepAiRacer(racer, speed) {
    const rel = clampNumber(racer.y - TOP, 0, BOTTOM - TOP - 0.001);
    const seg = Math.floor(rel / SEG_H);
    // Upcoming switch after this segment (if any)
    if (seg < SEGMENTS - 1) {
      if (racer.aiPlannedGate !== seg) {
        racer.aiPlannedGate = seg;
        const boundaryY = TOP + (seg + 1) * SEG_H;
        const s = racer.strategy;
        const lead = s.reaction * speed * rand(s.jitterMin, s.jitterMax);
        racer.aiFlipY = boundaryY - lead;
      }
      if (racer.aiFlippedGate !== seg && racer.y >= racer.aiFlipY) {
        racer.aiFlippedGate = seg;
        const nextDir = (seg + 1) % 2 === 0 ? 1 : -1;
        this._setDir(racer, nextDir);
      }
    }
  }

  _endRound(timedOut) {
    if (this._state !== 'running') return;
    this._state = 'roundOver';
    this._stateTimer = ROUND_OVER_DELAY;

    let ranking;
    if (timedOut) {
      const stillSliding = this.racers
        .filter((racer) => racer.alive && !racer.finished)
        .sort((a, b) => b.y - a.y);
      ranking = [
        ...this._finishOrder,
        ...stillSliding.map((racer) => racer.id),
        ...[...this._outOrder].reverse(),
      ];
    } else {
      ranking = [...this._finishOrder, ...[...this._outOrder].reverse()];
    }
    this._lastRanking = ranking;

    ranking.forEach((id, place) => {
      const award = AWARDS[place] || 0;
      if (award <= 0) return;
      const racer = this.racers.find((r) => r.id === id);
      const next = (this.scores.get(id) || 0) + award;
      this.scores.set(id, next);
      this.emitScoreUpdate(id, next);
      if (racer) {
        spawnBurst(this.particles, racer.x, Math.min(racer.y, BOTTOM - 20), racer.color, 16 + place * 4, {
          speed: 200,
          life: 0.7,
          size: 4,
        });
      }
    });
  }

  _afterRound() {
    if (this._ended) return;
    const tied = this._isTied();
    const mustContinue = this.round < BASE_ROUNDS || (tied && this.round < MAX_ROUNDS);
    if (mustContinue) this._beginRound(this.round + 1);
    else this._finishMatch();
  }

  _isTied() {
    const values = this.players.map((p) => this.scores.get(p.id) || 0);
    const top = Math.max(...values);
    return values.filter((v) => v === top).length > 1;
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._state = 'over';
    const top = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const winnerIds = this.players.filter((p) => (this.scores.get(p.id) || 0) === top).map((p) => p.id);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const summary = winnerIds.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} carve the slope together at ${top} pts!`
      : `${winners[0]?.name || 'Winner'} carved every switchback for ${top} pts!`;
    this.emitGameOver({
      players: this.players.map((p) => ({ id: p.id, score: this.scores.get(p.id) || 0 })),
      winnerIds,
      rounds: this.round,
      summary,
      meta: { scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _trackPoints(lane) {
    const points = [];
    points.push({ x: lane.cx - AMP, y: TOP });
    for (let seg = 0; seg < SEGMENTS; seg += 1) {
      const y = TOP + (seg + 1) * SEG_H;
      const x = seg % 2 === 0 ? lane.cx + AMP : lane.cx - AMP;
      points.push({ x, y });
    }
    return points;
  }

  _render() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, H);
    const time = performance.now() / 1000;

    // Snowy night sky
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0c1030');
    sky.addColorStop(0.55, '#141b46');
    sky.addColorStop(1, '#1c2757');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    for (let i = 0; i < 80; i += 1) {
      const x = (i * 137.5) % W;
      const y = ((i * 71.3) % (BOTTOM - 20)) + 10;
      const s = 1 + (i % 3) * 0.5;
      ctx.fillRect(x, y, s, s);
    }

    if (!this._lanes) return;

    // Draw each player's chute
    this._lanes.forEach((lane, index) => {
      const points = this._trackPoints(lane);
      const player = this.players[index];
      const color = player?.color || '#35e3c3';

      // Column panel
      ctx.fillStyle = 'rgba(10, 9, 30, 0.5)';
      ctx.fillRect(lane.left, 96, lane.colW, H - 112);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2;
      ctx.strokeRect(lane.left, 96, lane.colW, H - 112);

      // Outer glow of corridor
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
      ctx.strokeStyle = 'rgba(124, 92, 255, 0.22)';
      ctx.lineWidth = TOL * 2 + 28;
      ctx.stroke();
      ctx.strokeStyle = '#0b0922';
      ctx.lineWidth = TOL * 2 + 8;
      ctx.stroke();
      ctx.strokeStyle = '#2c2560';
      ctx.lineWidth = TOL * 2 - 2;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      // Switch gates
      for (let seg = 0; seg < SEGMENTS - 1; seg += 1) {
        const y = TOP + (seg + 1) * SEG_H;
        const x = seg % 2 === 0 ? lane.cx + AMP : lane.cx - AMP;
        const nextDir = (seg + 1) % 2 === 0 ? 1 : -1;
        const pulse = 0.6 + Math.sin(time * 5 + seg) * 0.28;
        ctx.save();
        ctx.translate(x, y);
        ctx.fillStyle = `rgba(255, 210, 63, ${0.18 + pulse * 0.22})`;
        ctx.fillRect(-TOL - 4, -13, (TOL + 4) * 2, 26);
        ctx.strokeStyle = 'rgba(255, 210, 63, 0.85)';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-TOL - 4, -13, (TOL + 4) * 2, 26);
        // next direction chevrons
        ctx.strokeStyle = '#fff9ee';
        ctx.lineWidth = 3;
        for (let c = 0; c < 2; c += 1) {
          const ox = nextDir * (c * 11 - (nextDir > 0 ? 8 : 3));
          ctx.beginPath();
          ctx.moveTo(ox - nextDir * 5, -6);
          ctx.lineTo(ox + nextDir * 3, 0);
          ctx.lineTo(ox - nextDir * 5, 6);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Finish line
      for (let i = 0; i < 10; i += 1) {
        ctx.fillStyle = i % 2 === 0 ? '#fff9ee' : '#151029';
        ctx.fillRect(lane.cx - TOL - 2 + (i % 5) * ((TOL * 2 + 4) / 5), BOTTOM - 6 + Math.floor(i / 5) * 8, (TOL * 2 + 4) / 5, 8);
      }

      // Column header
      drawOutlinedText(ctx, `${player?.name || ''}  ·  ${this.scores.get(player?.id) || 0}`, lane.cx, 88, {
        size: 16,
        fill: color,
        lineWidth: 4,
      });
    });

    // Draw racers
    for (const racer of this.racers) {
      if (!racer.alive || racer.finished) continue;
      const color = racer.color || '#ffd23f';
      const bob = Math.sin(time * 9 + racer.laneIndex) * 1.4;
      ctx.save();
      ctx.translate(racer.x, racer.y + bob);
      ctx.beginPath();
      ctx.ellipse(0, 12, 13, 6, 0, 0, TAU);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#090713';
      ctx.stroke();
      // Direction arrow on body
      ctx.strokeStyle = '#090713';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-5 * racer.dir, -5);
      ctx.lineTo(5 * racer.dir, 0);
      ctx.lineTo(-5 * racer.dir, 5);
      ctx.stroke();
      // Tiny goggles
      ctx.beginPath();
      ctx.arc(-3.5 * racer.dir, -6, 2.2, 0, TAU);
      ctx.arc(3.5 * racer.dir, -6, 2.2, 0, TAU);
      ctx.fillStyle = '#fff9ee';
      ctx.fill();
      ctx.restore();
    }

    drawParticles(ctx, this.particles);

    // HUD
    drawOutlinedText(ctx, `ROUND ${Math.min(this.round, MAX_ROUNDS)} / ${BASE_ROUNDS}`, 20, 30, {
      size: 22,
      fill: '#ffd23f',
      align: 'left',
    });
    drawOutlinedText(ctx, `Clock ${Math.max(0, this._roundTimer).toFixed(1)}s`, W - 20, 30, {
      size: 19,
      fill: '#fff9ee',
      align: 'right',
    });
    const scoresLine = this.players
      .map((p) => `${p.name.split(' ')[0]} ${this.scores.get(p.id) || 0}`)
      .join('   ·   ');
    drawOutlinedText(ctx, scoresLine, W / 2, 60, { size: 17, fill: '#d6cdea', lineWidth: 4 });

    // Overlays
    if (this._state === 'countdown') {
      ctx.fillStyle = 'rgba(7, 8, 26, 0.5)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, `RUN ${this.round}`, W / 2, H / 2 - 32, { size: 42, fill: '#ffd23f' });
      drawOutlinedText(ctx, String(Math.max(1, Math.ceil(this._stateTimer))), W / 2, H / 2 + 34, { size: 64, fill: '#fff9ee' });
      drawOutlinedText(ctx, 'Tap LEFT / RIGHT to flip at each glowing gate', W / 2, H / 2 + 98, { size: 19, fill: '#d6cdea' });
    } else if (this._state === 'roundOver') {
      ctx.fillStyle = 'rgba(7, 8, 26, 0.66)';
      ctx.fillRect(0, 0, W, H);
      drawOutlinedText(ctx, 'RUN OVER', W / 2, 204, { size: 42, fill: '#ffd23f' });
      this._lastRanking.slice(0, 4).forEach((id, place) => {
        const racer = this.racers.find((r) => r.id === id);
        if (!racer) return;
        const award = AWARDS[place] || 0;
        drawOutlinedText(
          ctx,
          `${place + 1}. ${racer.name}${award > 0 ? `   +${award}` : ''}`,
          W / 2,
          270 + place * 44,
          { size: 24, fill: racer.color || '#fff9ee' },
        );
      });
    }
  }
}
