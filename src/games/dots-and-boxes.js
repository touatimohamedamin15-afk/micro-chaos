/**
 * Dots & Boxes — classic pencil-and-paper duel for 2–4 players.
 * Tap between two adjacent dots to draw a line. Complete the fourth side of a
 * box to claim it (+1 point) and keep the turn; otherwise play passes on.
 * Most boxes when all 40 lines are drawn wins (ties share the lead).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  make,
  tierFor,
  addScore,
  resultPlayers,
  winnerIdsFor,
} from './_table.js';
import { fitArcadeCanvas, stagePoint } from './_shared.js';

const LOGICAL = 520;
const DOTS = 5; // 5x5 dots -> 4x4 boxes
const BOXES = DOTS - 1;
const MARGIN = 42;
const PITCH = (LOGICAL - MARGIN * 2) / (DOTS - 1);
const TOTAL_EDGES = BOXES * DOTS * 2;
const HIT_THRESHOLD = 30;

const AI_STRATEGY = Object.freeze({
  easy: { think: 650, safeChance: 0.35 },
  medium: { think: 520, safeChance: 0.78 },
  hard: { think: 420, safeChance: 1 },
});

export class DotsAndBoxesGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.lines = new Map(); // key -> ownerId
    this.boxes = new Map(); // key -> ownerId
    this._phase = 'idle';
    this._ended = false;
    this._locked = false;
    this._message = '';
    this._shell = null;
    this._canvas = null;
    this._ctx = null;
    this._turnToken = 0;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.lines = new Map();
    this.boxes = new Map();
    this._shell = buildTableShell(this, {
      rootClass: 'dots-boxes-game',
      eyebrow: 'PENCIL DUEL · 4×4 BOXES',
      subtitle: 'Draw lines between neighbouring dots. Close the fourth side of a box to claim it and shoot again.',
      pills: [{ label: 'Boxes —' }, { label: 'Turn —' }],
      hint: '<strong>Tap</strong> between two dots to draw a line. Complete a box to score +1 and keep your turn.',
      stageClass: 'dots-stage',
    });
    this._canvas = make('canvas', 'dots-canvas');
    this._canvas.width = LOGICAL;
    this._canvas.height = LOGICAL;
    this._canvas.setAttribute('aria-label', 'Dots and Boxes board. Tap an empty gap between two dots to draw a line.');
    this._canvas.style.cssText = 'display:block;width:100%;max-width:540px;aspect-ratio:1/1;margin:0 auto;border-radius:14px;touch-action:manipulation;cursor:pointer;background:#100c24;';
    this._shell.stage.replaceChildren(this._canvas);
    this._ctx = this._canvas.getContext('2d');

    this.listen(this._canvas, 'pointerdown', (event) => {
      if (this.lifecycle !== 'playing') return;
      event.preventDefault();
      const player = this.activePlayer;
      if (!player || player.isAI || this._locked || this._ended) return;
      const point = stagePoint(event, this._canvas, LOGICAL, LOGICAL);
      const edge = this._nearestEdge(point.x, point.y);
      if (!edge || this.lines.has(edge.key)) return;
      this._drawEdge(player, edge);
    });
  }

  onStart() {
    this._phase = 'playing';
    this._drawBoard();
    this.beginTurn(this.players[0]);
  }

  onPause() {}

  onResume() {
    this._drawBoard();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this.lines.clear();
    this.boxes.clear();
    this._shell = null;
    this._canvas = null;
    this._ctx = null;
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._locked = false;
    this._turnToken += 1;
    const token = this._turnToken;
    this._message = player.isAI ? `${player.name} is lining up a line…` : `${player.name}, draw a line.`;
    this._drawBoard();
    this._updateHud();
    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._locked || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id) return;
        const edge = this._pickAiEdge(player, strategy);
        if (edge) this._drawEdge(player, edge);
      }, strategy.think);
    }
  }

  // ── EDGE + BOX HELPERS ────────────────────────────────────────────────────

  _edgeEndpoints(key) {
    const [type, r, c] = key.split(':');
    if (type === 'h') {
      const row = Number(r);
      const col = Number(c);
      return {
        x1: MARGIN + col * PITCH,
        y1: MARGIN + row * PITCH,
        x2: MARGIN + (col + 1) * PITCH,
        y2: MARGIN + row * PITCH,
      };
    }
    const row = Number(r);
    const col = Number(c);
    return {
      x1: MARGIN + col * PITCH,
      y1: MARGIN + row * PITCH,
      x2: MARGIN + col * PITCH,
      y2: MARGIN + (row + 1) * PITCH,
    };
  }

  _nearestEdge(x, y) {
    let best = null;
    let bestDist = HIT_THRESHOLD;
    for (let r = 0; r < DOTS; r += 1) {
      for (let c = 0; c < BOXES; c += 1) {
        const key = `h:${r}:${c}`;
        if (this.lines.has(key)) continue;
        const e = this._edgeEndpoints(key);
        const dist = this._pointSegment(x, y, e.x1, e.y1, e.x2, e.y2);
        if (dist < bestDist) {
          bestDist = dist;
          best = { key, type: 'h', r, c };
        }
      }
    }
    for (let r = 0; r < BOXES; r += 1) {
      for (let c = 0; c < DOTS; c += 1) {
        const key = `v:${r}:${c}`;
        if (this.lines.has(key)) continue;
        const e = this._edgeEndpoints(key);
        const dist = this._pointSegment(x, y, e.x1, e.y1, e.x2, e.y2);
        if (dist < bestDist) {
          bestDist = dist;
          best = { key, type: 'v', r, c };
        }
      }
    }
    return best;
  }

  _pointSegment(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
  }

  _boxSides(r, c) {
    return [`h:${r}:${c}`, `h:${r + 1}:${c}`, `v:${r}:${c}`, `v:${r}:${c + 1}`];
  }

  _boxesCompletedByEdge(edge, lines = this.lines) {
    const completed = [];
    if (edge.type === 'h') {
      if (edge.r > 0 && this._boxWouldComplete(edge.r - 1, edge.c, edge.key, lines)) completed.push(`${edge.r - 1}:${edge.c}`);
      if (edge.r < BOXES && this._boxWouldComplete(edge.r, edge.c, edge.key, lines)) completed.push(`${edge.r}:${edge.c}`);
    } else {
      if (edge.c > 0 && this._boxWouldComplete(edge.r, edge.c - 1, edge.key, lines)) completed.push(`${edge.r}:${edge.c - 1}`);
      if (edge.c < BOXES && this._boxWouldComplete(edge.r, edge.c, edge.key, lines)) completed.push(`${edge.r}:${edge.c}`);
    }
    return completed;
  }

  _boxWouldComplete(r, c, addedKey, lines = this.lines) {
    if (this.boxes.has(`${r}:${c}`)) return false;
    return this._boxSides(r, c).every((key) => key === addedKey || lines.has(key));
  }

  _edgeList() {
    const all = [];
    for (let r = 0; r < DOTS; r += 1) {
      for (let c = 0; c < BOXES; c += 1) {
        const key = `h:${r}:${c}`;
        if (!this.lines.has(key)) all.push({ key, type: 'h', r, c });
      }
    }
    for (let r = 0; r < BOXES; r += 1) {
      for (let c = 0; c < DOTS; c += 1) {
        const key = `v:${r}:${c}`;
        if (!this.lines.has(key)) all.push({ key, type: 'v', r, c });
      }
    }
    return all;
  }

  /** Count how many boxes this move gifts to the next player (creates 3-sided boxes). */
  _giftCount(edge) {
    let gifts = 0;
    const sides = [];
    if (edge.type === 'h') {
      if (edge.r > 0) sides.push([edge.r - 1, edge.c]);
      if (edge.r < BOXES) sides.push([edge.r, edge.c]);
    } else {
      if (edge.c > 0) sides.push([edge.r, edge.c - 1]);
      if (edge.c < BOXES) sides.push([edge.r, edge.c]);
    }
    for (const [r, c] of sides) {
      if (this.boxes.has(`${r}:${c}`)) continue;
      const drawn = this._boxSides(r, c).filter((key) => this.lines.has(key) || key === edge.key).length;
      if (drawn === 3) gifts += 1;
    }
    return gifts;
  }

  _pickAiEdge(player, strategy) {
    const edges = this._edgeList();
    if (!edges.length) return null;
    // 1. Always take a scoring move, best double-cross first.
    const scoring = edges
      .map((edge) => ({ edge, boxes: this._boxesCompletedByEdge(edge).length }))
      .filter((item) => item.boxes > 0)
      .sort((a, b) => b.boxes - a.boxes);
    if (scoring.length) return scoring[0].edge;

    if (Math.random() < strategy.safeChance) {
      const scored = edges.map((edge) => ({ edge, gifts: this._giftCount(edge) }));
      const safe = scored.filter((item) => item.gifts === 0);
      const pool = safe.length ? safe : scored.sort((a, b) => a.gifts - b.gifts).slice(0, Math.max(1, Math.floor(scored.length / 3)));
      return pool[Math.floor(Math.random() * pool.length)].edge;
    }
    return edges[Math.floor(Math.random() * edges.length)];
  }

  _drawEdge(player, edge) {
    if (this._ended || this._locked || this.lines.has(edge.key)) return;
    this.lines.set(edge.key, player.id);
    const completed = this._boxesCompletedByEdge(edge);
    let scored = 0;
    for (const boxKey of completed) {
      if (this.boxes.has(boxKey)) continue;
      this.boxes.set(boxKey, player.id);
      scored += 1;
    }
    if (scored > 0) {
      addScore(this, this.scores, player.id, scored);
      this._message = scored > 1
        ? `${player.name} closed a double box! +${scored} and shoots again.`
        : `${player.name} closed a box! +1 and shoots again.`;
      this._drawBoard();
      this._updateHud();
      if (this.lines.size >= TOTAL_EDGES || this.boxes.size >= BOXES * BOXES) {
        this._locked = true;
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing') return;
          this._finish();
        }, 700);
        return;
      }
      // Same player shoots again.
      const index = this.players.findIndex((p) => p.id === player.id);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing') return;
        if (this.activePlayer?.id !== player.id) return;
        if (player.isAI) {
          this._turnToken += 1;
          const token = this._turnToken;
          const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
          this.setGameTimeout(() => {
            if (this._ended || this.lifecycle !== 'playing' || this._locked || this._turnToken !== token) return;
            if (this.activePlayer?.id !== player.id) return;
            const nextEdge = this._pickAiEdge(player, strategy);
            if (nextEdge) this._drawEdge(player, nextEdge);
          }, strategy.think);
        }
        void index;
      }, 520);
      return;
    }

    // No box: pass the turn.
    this._locked = true;
    this._message = `${player.name} drew a line — no box.`;
    this._drawBoard();
    this._updateHud();
    if (this.lines.size >= TOTAL_EDGES || this.boxes.size >= BOXES * BOXES) {
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing') return;
        this._finish();
      }, 650);
      return;
    }
    const index = this.players.findIndex((p) => p.id === player.id);
    const next = this.players[(index + 1) % this.players.length];
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      if (next) this.emitTurnEnd(next);
    }, 480);
  }

  _updateHud() {
    if (!this._shell) return;
    const active = this.activePlayer;
    this._shell.setPills(`${this.boxes.size}/${BOXES * BOXES} boxes`, active ? `${active.name}’s turn` : '—');
    const status = make('div', 'table-status');
    status.textContent = this._message || 'Tap between two dots to draw a line.';
    const row = make('div', 'table-row');
    for (const player of this.players) {
      const chip = make('span', 'table-chip');
      if (active?.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      chip.append(dot, document.createTextNode(`${player.name} · ${this.scores.get(player.id) || 0} boxes`));
      row.appendChild(chip);
    }
    this._shell.actions.replaceChildren(status, row);
    this._shell.setLog(this._phase === 'over' ? 'All lines drawn.' : 'A box needs all four sides. Closing one keeps the turn — closing two pays double.');
  }

  _finish() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._locked = true;
    const winnerIds = winnerIdsFor(this.players, this.scores);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const maxScore = Math.max(...Array.from(this.scores.values()));
    const summary = winners.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} share the box count at ${maxScore}!`
      : `${winners[0].name} ruled the grid with ${maxScore} boxes!`;
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: 1,
      summary,
    });
  }

  _drawBoard() {
    const ctx = this._ctx;
    if (!ctx || !this._canvas) return;
    fitArcadeCanvas(this._canvas, ctx, LOGICAL, LOGICAL);

    const bg = ctx.createLinearGradient(0, 0, LOGICAL, LOGICAL);
    bg.addColorStop(0, '#1a1438');
    bg.addColorStop(1, '#0c081c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, LOGICAL, LOGICAL);

    // Subtle grid glow
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    for (let r = 0; r < BOXES; r += 1) {
      for (let c = 0; c < BOXES; c += 1) {
        if ((r + c) % 2 === 0) {
          ctx.fillRect(MARGIN + c * PITCH, MARGIN + r * PITCH, PITCH, PITCH);
        }
      }
    }

    // Claimed boxes
    for (const [boxKey, ownerId] of this.boxes.entries()) {
      const [r, c] = boxKey.split(':').map(Number);
      const owner = this.players.find((p) => p.id === ownerId);
      const color = owner?.color || '#ffd23f';
      const x = MARGIN + c * PITCH;
      const y = MARGIN + r * PITCH;
      ctx.save();
      ctx.globalAlpha = 0.32;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x + 8, y + 8, PITCH - 16, PITCH - 16, 12);
      ctx.fill();
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.font = '700 16px "Arial Black", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff9ee';
      ctx.fillText((owner?.name || '').split(' ')[0].slice(0, 5), x + PITCH / 2, y + PITCH / 2 + 1);
      ctx.restore();
    }

    // Drawn lines
    for (const [edgeKey, ownerId] of this.lines.entries()) {
      const owner = this.players.find((p) => p.id === ownerId);
      const e = this._edgeEndpoints(edgeKey);
      ctx.strokeStyle = owner?.color || '#ffd23f';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(e.x1, e.y1);
      ctx.lineTo(e.x2, e.y2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(9,7,19,0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(e.x1 + 1, e.y1 + 2);
      ctx.lineTo(e.x2 + 1, e.y2 + 2);
      ctx.stroke();
    }

    // Dots
    for (let r = 0; r < DOTS; r += 1) {
      for (let c = 0; c < DOTS; c += 1) {
        const x = MARGIN + c * PITCH;
        const y = MARGIN + r * PITCH;
        ctx.fillStyle = '#090713';
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff9ee';
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Corner tag / status
    ctx.font = '700 12px "Arial Black", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,249,238,0.4)';
    ctx.fillText(`${this.lines.size}/${TOTAL_EDGES} LINES`, LOGICAL / 2, LOGICAL - 12);
  }
}
