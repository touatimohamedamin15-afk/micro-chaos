/**
 * Shared helpers for the rebuilt 33-game catalog.
 *
 * Everything here is deliberately framework-free: math, canvas sizing,
 * particles, keyboard layouts and the touch joystick deck used by the
 * top-down arena games. No timers or listeners are created outside the
 * BaseMiniGame tracking helpers, so pause/resume/destroy stay leak-free.
 */
import { clamp } from '../../js/utils/dom.js';

export const TAU = Math.PI * 2;
export const clampNumber = (value, min, max) => clamp(value, min, max);

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Frame-rate independent exponential smoothing. */
export function damp(current, target, lambda, dt) {
  return target + (current - target) * Math.exp(-lambda * dt);
}

export function rand(min = 0, max = 1) {
  return min + Math.random() * (max - min);
}

export function randInt(min, max) {
  return Math.floor(rand(min, max + 1));
}

export function pickRandom(items) {
  return items[Math.floor(Math.random() * items.length)];
}

export function distance(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

export function normalize(x, y) {
  const length = Math.hypot(x, y);
  if (length < 0.0001) return { x: 0, y: 0, length: 0 };
  return { x: x / length, y: y / length, length };
}

/** Signed shortest turn from one angle to another, in (-PI, PI]. */
export function angleDelta(from, to) {
  let delta = (to - from) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta <= -Math.PI) delta += TAU;
  return delta;
}

export function dampAngle(current, target, lambda, dt) {
  return current + angleDelta(current, target) * (1 - Math.exp(-lambda * dt));
}

/** Distance from point P to segment AB in 2D. */
export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lengthSq = abx * abx + aby * aby;
  if (lengthSq < 0.0001) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lengthSq, 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/** Strip #rgb / #rrggbb into an rgba() string. Falls back to arcade yellow. */
export function hexToRgba(hex, alpha = 1) {
  const fallback = `rgba(255, 210, 63, ${alpha})`;
  if (typeof hex !== 'string') return fallback;
  let clean = hex.trim().replace('#', '');
  if (clean.length === 3) clean = clean.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  const value = parseInt(clean, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Keep the canvas backing store crisp while drawing in logical units. */
export function fitArcadeCanvas(canvas, ctx, logicalW, logicalH) {
  const rect = canvas.getBoundingClientRect();
  const cssWidth = Math.max(1, rect.width);
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(pixelWidth * (logicalH / logicalW)));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const scaleX = pixelWidth / logicalW;
  const scaleY = pixelHeight / logicalH;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
}

/** Convert a pointer event's client coordinates into logical stage coords. */
export function stagePoint(event, canvas, logicalW, logicalH) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  return {
    x: ((event.clientX - rect.left) / width) * logicalW,
    y: ((event.clientY - rect.top) / height) * logicalH,
  };
}

export function formatClock(seconds) {
  const safe = Math.max(0, Math.ceil(Number(seconds) || 0));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, '0')}`;
}

// ── CANVAS DRAWING HELPERS ──────────────────────────────────────────────────

export function roundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function starPath(ctx, x, y, points, outerRadius, innerRadius, rotation = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const radius = i % 2 === 0 ? outerRadius : innerRadius;
    const angle = rotation + (i * Math.PI) / points;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function drawOutlinedText(ctx, text, x, y, options = {}) {
  const {
    size = 18,
    fill = '#fff9ee',
    stroke = '#090713',
    lineWidth = 5,
    align = 'center',
    baseline = 'middle',
    weight = 900,
    family = '"Arial Black", "Segoe UI", system-ui, sans-serif',
  } = options;
  ctx.save();
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.lineJoin = 'round';
  if (lineWidth > 0) {
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function drawHeart(ctx, x, y, size, color, empty = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, size * 0.34);
  ctx.bezierCurveTo(-size * 0.75, -size * 0.22, -size * 0.42, -size * 0.8, 0, -size * 0.34);
  ctx.bezierCurveTo(size * 0.42, -size * 0.8, size * 0.75, -size * 0.22, 0, size * 0.34);
  ctx.closePath();
  ctx.fillStyle = empty ? 'rgba(255,255,255,0.14)' : color;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size * 0.14);
  ctx.strokeStyle = '#090713';
  ctx.stroke();
  ctx.restore();
}

// ── PARTICLES ───────────────────────────────────────────────────────────────

export function spawnBurst(particles, x, y, color, count = 10, options = {}) {
  const {
    speed = 150,
    life = 0.55,
    size = 4,
    angle = 0,
    spread = TAU,
    gravity = 0,
  } = options;
  for (let i = 0; i < count; i += 1) {
    const direction = angle + (Math.random() - 0.5) * spread;
    const velocity = speed * (0.35 + Math.random() * 0.8);
    const particleLife = life * (0.65 + Math.random() * 0.5);
    particles.push({
      x,
      y,
      vx: Math.cos(direction) * velocity,
      vy: Math.sin(direction) * velocity,
      life: particleLife,
      maxLife: particleLife,
      size: size * (0.6 + Math.random() * 0.7),
      color,
      gravity,
    });
  }
  // Keep the pool bounded even in bullet-heavy scenes.
  if (particles.length > 320) particles.splice(0, particles.length - 320);
}

export function stepParticles(particles, dt, drag = 2.4) {
  const dragFactor = Math.exp(-drag * dt);
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    p.vx *= dragFactor;
    p.vy *= dragFactor;
    p.vy += p.gravity * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
}

export function drawParticles(ctx, particles) {
  for (const p of particles) {
    const alpha = clamp(p.life / p.maxLife, 0, 1);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.5, p.size * (0.4 + alpha * 0.6)), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ── KEYBOARD FALLBACK ───────────────────────────────────────────────────────

/** Per-human keyboard layouts for the joystick arena games. */
export const KEY_LAYOUTS = Object.freeze([
  { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'], action: ['Space', 'Enter'] },
  { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], action: ['KeyF', 'ShiftLeft'] },
  { up: ['KeyI'], down: ['KeyK'], left: ['KeyJ'], right: ['KeyL'], action: ['KeyU'] },
  { up: ['Numpad8', 'Digit8'], down: ['Numpad5', 'Numpad2', 'Digit5'], left: ['Numpad4', 'Digit4'], right: ['Numpad6', 'Digit6'], action: ['Numpad0', 'Digit0'] },
]);

/** Per-human keyboard layouts for the drag-to-fly games (no action key). */
export const DRAG_KEY_LAYOUTS = Object.freeze([
  { up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'], left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'] },
  { up: ['KeyI'], down: ['KeyK'], left: ['KeyJ'], right: ['KeyL'] },
  { up: ['Numpad8', 'Digit8'], down: ['Numpad5', 'Numpad2', 'Digit5'], left: ['Numpad4', 'Digit4'], right: ['Numpad6', 'Digit6'] },
]);

export function readKeyVector(keys, layout) {
  if (!layout) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  if (layout.left.some((code) => keys.has(code))) x -= 1;
  if (layout.right.some((code) => keys.has(code))) x += 1;
  if (layout.up.some((code) => keys.has(code))) y -= 1;
  if (layout.down.some((code) => keys.has(code))) y += 1;
  if (x !== 0 && y !== 0) {
    x *= Math.SQRT1_2;
    y *= Math.SQRT1_2;
  }
  return { x, y };
}

export function isAnyKeyDown(keys, codes) {
  if (!Array.isArray(codes)) return false;
  return codes.some((code) => keys.has(code));
}

export function layoutCodes(layouts) {
  const codes = new Set();
  for (const layout of layouts) {
    for (const code of layout.up) codes.add(code);
    for (const code of layout.down) codes.add(code);
    for (const code of layout.left) codes.add(code);
    for (const code of layout.right) codes.add(code);
    for (const code of layout.action || []) codes.add(code);
  }
  return codes;
}

// ── TOUCH JOYSTICK DECK ─────────────────────────────────────────────────────

/**
 * Builds one colour-coded control pod per human player: a drag joystick zone
 * plus an action button (DASH / FIRE). All listeners are registered through
 * the game's tracked listen() helper so destroy() removes them automatically.
 *
 * @param {object} options
 * @param {import('../../js/core/BaseMiniGame.js').BaseMiniGame} options.game
 * @param {HTMLElement} options.container
 * @param {Array<object>} options.humans
 * @param {string} [options.actionLabel]
 * @param {(playerId:string, x:number, y:number)=>void} options.onVector
 * @param {(playerId:string)=>void} [options.onAction]
 * @param {(playerId:string)=>void} [options.onActionRelease]
 */
export function createJoystickDeck({
  game,
  container,
  humans,
  actionLabel = 'DASH',
  onVector,
  onAction = () => {},
  onActionRelease = () => {},
}) {
  const hasHumans = Array.isArray(humans) && humans.length > 0;
  container.hidden = !hasHumans;
  container.replaceChildren();
  if (!hasHumans) {
    return { reset() {}, setCooldown() {}, hasHuman: () => false };
  }

  const releases = [];
  const buttons = new Map();

  humans.forEach((player) => {
    const color = player.color || '#ffd23f';
    const pad = document.createElement('div');
    pad.className = 'arcade-pad';
    pad.dataset.padPlayer = player.id;
    pad.style.setProperty('--pc', color);

    const head = document.createElement('div');
    head.className = 'arcade-pad-head';
    const dot = document.createElement('span');
    dot.className = 'arcade-pad-dot';
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'arcade-pad-name';
    name.textContent = player.name;
    head.append(dot, name);

    const row = document.createElement('div');
    row.className = 'arcade-pad-row';

    const joy = document.createElement('div');
    joy.className = 'arcade-joy';
    joy.setAttribute('role', 'group');
    joy.setAttribute('aria-label', `${player.name} steering pad — drag to steer`);
    const knob = document.createElement('span');
    knob.className = 'arcade-joy-knob';
    knob.setAttribute('aria-hidden', 'true');
    const joyHint = document.createElement('span');
    joyHint.className = 'arcade-joy-hint';
    joyHint.textContent = 'DRAG';
    joyHint.setAttribute('aria-hidden', 'true');
    joy.append(knob, joyHint);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'arcade-act';
    button.textContent = actionLabel;
    button.setAttribute('aria-label', `${actionLabel} for ${player.name}`);
    buttons.set(player.id, button);

    let activePointer = null;
    let held = false;

    const releaseJoy = () => {
      if (!activePointer) return;
      const pointerId = activePointer.id;
      activePointer = null;
      joy.classList.remove('is-active');
      knob.style.transform = 'translate(0px, 0px)';
      try { joy.releasePointerCapture(pointerId); } catch (error) { /* already released */ }
      onVector(player.id, 0, 0);
    };

    const updateJoy = (event) => {
      if (!activePointer || event.pointerId !== activePointer.id) return;
      const dx = event.clientX - activePointer.ox;
      const dy = event.clientY - activePointer.oy;
      const radius = 34;
      let nx = dx / radius;
      let ny = dy / radius;
      const length = Math.hypot(nx, ny);
      if (length > 1) {
        nx /= length;
        ny /= length;
      }
      knob.style.transform = `translate(${(nx * 22).toFixed(1)}px, ${(ny * 22).toFixed(1)}px)`;
      onVector(player.id, nx, ny);
    };

    game.listen(joy, 'pointerdown', (event) => {
      if (activePointer) return;
      event.preventDefault();
      activePointer = { id: event.pointerId, ox: event.clientX, oy: event.clientY };
      joy.classList.add('is-active');
      try { joy.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
      knob.style.transform = 'translate(0px, 0px)';
      updateJoy(event);
    });
    game.listen(joy, 'pointermove', (event) => updateJoy(event));
    game.listen(joy, 'pointerup', (event) => {
      if (activePointer && event.pointerId === activePointer.id) releaseJoy();
    });
    game.listen(joy, 'pointercancel', (event) => {
      if (activePointer && event.pointerId === activePointer.id) releaseJoy();
    });
    game.listen(joy, 'lostpointercapture', (event) => {
      if (activePointer && event.pointerId === activePointer.id) releaseJoy();
    });

    const releaseAction = () => {
      if (!held) return;
      held = false;
      button.classList.remove('is-held');
      onActionRelease(player.id);
    };

    const pressAction = () => {
      if (held) return;
      held = true;
      button.classList.add('is-held');
      onAction(player.id);
    };

    game.listen(button, 'pointerdown', (event) => {
      event.preventDefault();
      try { button.setPointerCapture(event.pointerId); } catch (error) { /* optional */ }
      pressAction();
    });
    game.listen(button, 'pointerup', () => releaseAction());
    game.listen(button, 'pointercancel', () => releaseAction());
    game.listen(button, 'lostpointercapture', () => releaseAction());
    game.listen(button, 'keydown', (event) => {
      if (event.code !== 'Space' && event.code !== 'Enter') return;
      event.preventDefault();
      pressAction();
    });
    game.listen(button, 'keyup', (event) => {
      if (event.code !== 'Space' && event.code !== 'Enter') return;
      releaseAction();
    });
    game.listen(button, 'blur', () => releaseAction());

    row.append(joy, button);
    pad.append(head, row);
    container.appendChild(pad);

    releases.push(() => {
      if (activePointer) releaseJoy();
      releaseAction();
    });
  });

  return {
    reset() {
      for (const release of releases) release();
    },
    setCooldown(playerId, cooling) {
      const button = buttons.get(playerId);
      if (!button) return;
      button.classList.toggle('is-cooling', Boolean(cooling));
    },
    hasHuman(playerId) {
      return buttons.has(playerId);
    },
  };
}

/** True when a keyboard event originated inside a focused control. */
export function isEditableTarget(target) {
  return target instanceof HTMLElement && Boolean(target.closest('button, input, textarea, select, a'));
}
