/**
 * Ludo Dice Race — compact dice race for 2–4 players.
 *
 * Roll a six to launch a token from the yard, then advance tokens around the
 * 40-tile neon track. Rolling a six grants another roll. Landing on a lone
 * rival token on an open tile sends it back to the yard; star tiles are safe
 * zones. Exact rolls are needed to reach HOME — first token home wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  TAU,
  clampNumber,
  fitArcadeCanvas,
  drawOutlinedText,
  roundedRectPath,
  starPath,
  isEditableTarget,
} from './_shared.js';
import {
  buildTableShell,
  make,
  rollDie,
  tierFor,
  resultPlayers,
  winnerIdsFor,
} from './_table.js';

const W = 960;
const BH = 560;
const TRACK_LEN = 40;
const TOKENS_PER_PLAYER = 2;
const SAFE_TILES = new Set([0, 8, 16, 24, 32]);
const TILE_R = 26;

const AI_STRATEGY = Object.freeze({
  easy: { random: 0.55, think: 760, rollDelay: 720 },
  medium: { random: 0.2, think: 560, rollDelay: 600 },
  hard: { random: 0.0, think: 420, rollDelay: 500 },
});

export class LudoDiceRaceGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.diceValue = 0;
    this.tokens = [];
    this._phase = 'idle';
    this._state = 'roll';
    this._die = 0;
    this._legal = [];
    this._turnToken = 0;
    this._message = '';
    this._ended = false;
    this._shell = null;
    this._canvas = null;
    this._ctx = null;
    this._rollBtn = null;
    this._track = [];
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this._track = this._buildTrack();

    this._shell = buildTableShell(this, {
      rootClass: 'ludo-game',
      eyebrow: 'DICE RACE · 40-TILE NEON RING',
      subtitle: 'Roll, launch on a six, and race around the ring. Land on a lone rival outside the star tiles to send them home.',
      pills: [{ label: 'Turn —' }, { label: 'Die —' }, { label: 'Tokens —' }],
      hint: '<strong>Tap ROLL</strong> (or press Space) then pick which token to advance. <strong>Sixes</strong> launch from the yard and grant another roll; <strong>stars</strong> are safe.',
    });

    const wrap = make('div', '');
    wrap.style.cssText = 'width:100%;display:flex;justify-content:center;';
    this._canvas = make('canvas', 'arcade-canvas');
    this._canvas.width = W;
    this._canvas.height = BH;
    this._canvas.style.cssText = 'width:100%;max-width:960px;height:auto;aspect-ratio:960/560;display:block;border-radius:14px;touch-action:manipulation;';
    this._canvas.setAttribute('aria-label', 'Ludo Dice Race board. The center panel shows the die and your tokens.');
    wrap.appendChild(this._canvas);
    this._shell.stage.replaceChildren(wrap);
    this._ctx = this._canvas.getContext('2d');

    this.listen(this._shell.actions, 'click', (event) => {
      const roll = event.target.closest?.('[data-roll]');
      if (roll && !roll.disabled) {
        this._humanRoll();
        return;
      }
      const tokenBtn = event.target.closest?.('[data-token]');
      if (tokenBtn && !tokenBtn.disabled) {
        this._chooseToken(tokenBtn.dataset.token);
      }
    });
    this.listen(this._canvas, 'click', () => {
      if (this._state === 'roll') this._humanRoll();
    });
    this.listen(window, 'keydown', (event) => {
      if (isEditableTarget(event.target)) return;
      if (this.lifecycle !== 'playing' || this._phase !== 'playing') return;
      if ((event.code === 'Space' || event.code === 'Enter') && this._state === 'roll') {
        event.preventDefault();
        this._humanRoll();
        return;
      }
      const digitMatch = /^(?:Digit|Numpad)([1-4])$/.exec(event.code);
      if (digitMatch && this._state === 'choose') {
        const move = this._legal[Number(digitMatch[1]) - 1];
        if (move) this._chooseToken(move.tokenId);
      }
    });
    this.listen(window, 'resize', () => this._drawBoard());
    this._render();
  }

  onStart() {
    this._phase = 'playing';
    this._setupTokens();
    this.diceValue = 0;
    this.beginTurn(this.players[0]);
  }

  onPause() {}

  onResume() {
    this._drawBoard();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    this.tokens = [];
    this._legal = [];
    this._track = [];
    this._shell = null;
    this._canvas = null;
    this._ctx = null;
  }

  // ── TRACK GEOMETRY ────────────────────────────────────────────────────────

  _buildTrack() {
    const cx = W / 2;
    const cy = BH / 2;
    const halfW = 316;
    const halfH = 192;
    const r = 88;
    const left = cx - halfW;
    const right = cx + halfW;
    const top = cy - halfH;
    const bottom = cy + halfH;
    const straightW = halfW * 2 - r * 2;
    const straightH = halfH * 2 - r * 2;
    const arc = (Math.PI * r) / 2;
    const perimeter = straightW * 2 + straightH * 2 + arc * 4;

    const sample = (dist) => {
      let d = ((dist % perimeter) + perimeter) % perimeter;
      if (d < straightW) return { x: left + r + d, y: top };
      d -= straightW;
      if (d < arc) {
        const a = -Math.PI / 2 + (d / arc) * (Math.PI / 2);
        return { x: right - r + Math.cos(a) * r, y: top + r + Math.sin(a) * r };
      }
      d -= arc;
      if (d < straightH) return { x: right, y: top + r + d };
      d -= straightH;
      if (d < arc) {
        const a = (d / arc) * (Math.PI / 2);
        return { x: right - r + Math.cos(a) * r, y: bottom - r + Math.sin(a) * r };
      }
      d -= arc;
      if (d < straightW) return { x: right - r - d, y: bottom };
      d -= straightW;
      if (d < arc) {
        const a = Math.PI / 2 + (d / arc) * (Math.PI / 2);
        return { x: left + r + Math.cos(a) * r, y: bottom - r + Math.sin(a) * r };
      }
      d -= arc;
      if (d < straightH) return { x: left, y: bottom - r - d };
      d -= straightH;
      const a = Math.PI + (d / arc) * (Math.PI / 2);
      return { x: left + r + Math.cos(a) * r, y: top + r + Math.sin(a) * r };
    };

    const points = [];
    for (let i = 0; i < TRACK_LEN; i += 1) {
      const p = sample((i / TRACK_LEN) * perimeter);
      points.push({ x: p.x, y: p.y, angle: 0 });
    }
    for (let i = 0; i < TRACK_LEN; i += 1) {
      const prev = points[(i - 1 + TRACK_LEN) % TRACK_LEN];
      const next = points[(i + 1) % TRACK_LEN];
      points[i].angle = Math.atan2(next.y - prev.y, next.x - prev.x);
    }
    return points;
  }

  _startOffset(playerIndex) {
    return Math.floor((playerIndex * TRACK_LEN) / this.players.length);
  }

  _absoluteTile(token) {
    const playerIndex = this.players.findIndex((p) => p.id === token.playerId);
    const offset = this._startOffset(Math.max(0, playerIndex));
    return (offset + token.progress) % TRACK_LEN;
  }

  // ── SETUP + TURN FLOW ─────────────────────────────────────────────────────

  _setupTokens() {
    this.tokens = [];
    this.players.forEach((player, playerIndex) => {
      for (let i = 0; i < TOKENS_PER_PLAYER; i += 1) {
        this.tokens.push({
          id: `${player.id}-t${i}`,
          playerId: player.id,
          playerIndex,
          slot: i,
          label: String.fromCharCode(65 + i),
          progress: -1,
          home: false,
        });
      }
    });
    this._legal = [];
    this._syncAllScores();
  }

  _scoreForPlayer(playerId) {
    let total = 0;
    for (const token of this.tokens) {
      if (token.playerId !== playerId) continue;
      if (token.home || token.progress >= TRACK_LEN) total += TRACK_LEN + 1;
      else if (token.progress >= 0) total += token.progress + 1;
    }
    return total;
  }

  _syncAllScores() {
    for (const player of this.players) {
      const next = this._scoreForPlayer(player.id);
      if ((this.scores.get(player.id) || 0) === next) continue;
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
    }
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._state = 'roll';
    this._legal = [];
    this._die = 0;
    this.diceValue = 0;
    this._message = player.isAI
      ? `${player.name} is rattling the dice…`
      : `${player.name}, tap ROLL!`;
    this._render();
    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id) return;
        this._roll(player, token);
      }, strategy.rollDelay);
    }
  }

  _humanRoll() {
    if (this._ended || this._phase !== 'playing' || this._state !== 'roll') return;
    const player = this.activePlayer;
    if (!player || player.isAI || this.lifecycle !== 'playing') return;
    this._roll(player, this._turnToken);
  }

  _roll(player, token) {
    if (this._ended || this._state !== 'roll' || this._turnToken !== token) return;
    if (this.activePlayer?.id !== player.id) return;
    this._die = rollDie(6);
    this.diceValue = this._die;
    this._legal = this._computeLegalMoves(player, this._die);

    if (!this._legal.length) {
      this._message = `${player.name} rolled ${this._die} — no legal move.`;
      this._state = 'wait';
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
        this._passTurn(player);
      }, 850);
      return;
    }

    this._message = `${player.name} rolled ${this._die}!`;
    if (this._legal.length === 1) {
      this._state = 'wait';
      this._render();
      const move = this._legal[0];
      const delay = player.isAI ? 520 : 460;
      this.setGameTimeout(() => {
        if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
        if (this.activePlayer?.id !== player.id) return;
        this._applyMove(move, player, token);
      }, delay);
      return;
    }

    this._state = 'choose';
    this._render();
    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
        if (this.activePlayer?.id !== player.id || this._state !== 'choose') return;
        const move = this._aiChooseMove(player, this._legal, strategy);
        this._applyMove(move, player, token);
      }, strategy.think);
    }
  }

  _computeLegalMoves(player, die) {
    const moves = [];
    for (const token of this.tokens) {
      if (token.playerId !== player.id || token.home) continue;
      if (token.progress < 0) {
        if (die === 6) moves.push({ tokenId: token.id, token, from: -1, to: 0, kind: 'launch' });
        continue;
      }
      const to = token.progress + die;
      if (to <= TRACK_LEN) {
        moves.push({ tokenId: token.id, token, from: token.progress, to, kind: to === TRACK_LEN ? 'home' : 'move' });
      }
    }
    return moves;
  }

  _chooseToken(tokenId) {
    if (this._ended || this._phase !== 'playing' || this._state !== 'choose') return;
    const player = this.activePlayer;
    if (!player || player.isAI || this.lifecycle !== 'playing') return;
    const move = this._legal.find((entry) => entry.tokenId === tokenId);
    if (!move) return;
    this._state = 'wait';
    this._applyMove(move, player, this._turnToken);
  }

  _aiChooseMove(player, moves, strategy) {
    if (Math.random() < strategy.random) {
      return moves[Math.floor(Math.random() * moves.length)];
    }
    let best = moves[0];
    let bestScore = -Infinity;
    for (const move of moves) {
      let score = move.to;
      if (move.kind === 'home') score += 500;
      if (move.kind === 'launch') score += 70;
      const landing = (this._startOffset(move.token.playerIndex) + move.to) % TRACK_LEN;
      if (move.to < TRACK_LEN && !SAFE_TILES.has(landing)) {
        const onTile = this.tokens.filter(
          (t) => !t.home && t.progress >= 0 && t.progress < TRACK_LEN && t.playerId !== player.id && this._absoluteTile(t) === landing,
        );
        if (onTile.length === 1) score += 260; // capture!
        const alone = move.to < TRACK_LEN
          && this.tokens.filter((t) => t.playerId !== player.id && !t.home && t.progress >= 0 && this._absoluteTile(t) === landing).length === 1;
        if (alone) score += 40;
      }
      if (move.to < TRACK_LEN && SAFE_TILES.has(landing)) score += 45;
      if (score > bestScore) {
        bestScore = score;
        best = move;
      }
    }
    return best;
  }

  _applyMove(move, player, token) {
    if (this._ended || this._turnToken !== token || this._phase !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    const moving = this.tokens.find((t) => t.id === move.tokenId);
    if (!moving) return;

    moving.progress = move.to;
    let note = '';
    if (move.kind === 'launch') {
      note = `${player.name} launches Token ${moving.label}!`;
    } else if (move.kind === 'home') {
      moving.home = true;
      note = `${player.name} brings Token ${moving.label} HOME!`;
    } else {
      note = `${player.name} advances Token ${moving.label} by ${this._die}.`;
    }

    // Capture check
    if (moving.progress < TRACK_LEN) {
      const landing = this._absoluteTile(moving);
      if (!SAFE_TILES.has(landing)) {
        const rivalsHere = this.tokens.filter(
          (t) => t.playerId !== player.id
            && !t.home
            && t.progress >= 0
            && t.progress < TRACK_LEN
            && this._absoluteTile(t) === landing,
        );
        if (rivalsHere.length === 1) {
          const victim = rivalsHere[0];
          victim.progress = -1;
          const victimPlayer = this.getPlayer(victim.playerId);
          note += ` ${victimPlayer?.name || 'Rival'}'s token is sent back to the yard!`;
        } else if (rivalsHere.length > 1) {
          note += ' The rival pair holds the tile.';
        }
      } else if (rivalsHereOnSafe(this, moving, landing)) {
        note += ' Safe on a star tile.';
      }
    }

    this.diceValue = this._die;
    this._legal = [];
    this._syncAllScores();
    this._message = note;
    this._render();

    if (move.kind === 'home') {
      this.setGameTimeout(() => {
        if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
        this._finishMatch(player);
      }, 520);
      return;
    }

    if (this._die === 6) {
      // Extra roll for the same player.
      this.setGameTimeout(() => {
        if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
        this._state = 'roll';
        this._message = `${player.name} rolled a six — roll again!`;
        this._render();
        if (player.isAI) {
          const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
          this.setGameTimeout(() => {
            if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
            this._roll(player, token);
          }, strategy.rollDelay);
        }
      }, 620);
      return;
    }

    this.setGameTimeout(() => {
      if (this._ended || this._turnToken !== token || this.lifecycle !== 'playing') return;
      this._passTurn(player);
    }, 620);
  }

  _passTurn(player) {
    if (this._ended || this._phase !== 'playing') return;
    const index = this.players.findIndex((p) => p.id === player.id);
    if (index === -1) return;
    const next = this.players[(index + 1) % this.players.length];
    this.emitTurnEnd(next);
  }

  _finishMatch(winner) {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    const winnerIds = winner ? [winner.id] : winnerIdsFor(this.players, this.scores);
    const top = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const summary = `${winner?.name || 'Winner'} brought a token HOME first with ${top} pts!`;
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: 1,
      summary,
      meta: { tokens: Object.fromEntries(this.players.map((p) => [p.id, this.tokens.filter((t) => t.playerId === p.id && t.home).length])) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _render() {
    if (!this._shell) return;
    const active = this.activePlayer;
    const activeMoves = this._legal.filter((move) => move.token.playerId === active?.id);
    this._shell.setPills(
      active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : '—',
      this._die > 0 ? `${this._die}` : '—',
      active
        ? this.tokens
          .filter((t) => t.playerId === active.id)
          .map((t) => (t.home ? `${t.label}🏠` : t.progress < 0 ? `${t.label}·yard` : `${t.label}@${t.progress}`))
          .join(' ')
        : '—',
    );

    this._drawBoard();

    const canRoll = Boolean(active && !active.isAI && this._state === 'roll' && this._phase === 'playing');
    const canChoose = Boolean(active && !active.isAI && this._state === 'choose' && this._phase === 'playing');

    const nodes = [];
    const rollBtn = make('button', 'table-btn table-btn--primary', this._die > 0 ? `🎲 Rolled ${this._die} — ROLL` : '🎲 ROLL');
    rollBtn.type = 'button';
    rollBtn.dataset.roll = '1';
    rollBtn.disabled = !canRoll;
    nodes.push(rollBtn);

    if (canChoose) {
      activeMoves.forEach((move, index) => {
        const label = move.kind === 'launch'
          ? `Launch Token ${move.token.label}`
          : move.kind === 'home'
            ? `Token ${move.token.label} → HOME 🏠`
            : `Token ${move.token.label} +${this._die}`;
        const btn = make('button', 'table-btn table-btn--teal', `${index + 1}. ${label}`);
        btn.type = 'button';
        btn.dataset.token = move.tokenId;
        btn.disabled = false;
        nodes.push(btn);
      });
    }

    const status = make('div', 'table-status', this._message || 'Tap ROLL to begin.');
    status.setAttribute('aria-live', 'polite');
    nodes.unshift(status);

    const scoreRow = make('div', 'table-row');
    for (const player of this.players) {
      const chip = make('span', 'table-chip');
      if (active?.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      const homeCount = this.tokens.filter((t) => t.playerId === player.id && t.home).length;
      chip.append(dot, document.createTextNode(`${player.name} · ${this.scores.get(player.id) || 0} pts · ${homeCount}/${TOKENS_PER_PLAYER} home`));
      scoreRow.appendChild(chip);
    }
    nodes.push(scoreRow);
    this._shell.actions.replaceChildren(...nodes);

    if (this._phase === 'over') this._shell.setLog('Race complete!');
    else if (active?.isAI) this._shell.setLog(`${active.name} (${String(active.difficulty || this.difficulty || 'easy').toUpperCase()} bot) is taking a turn.`);
    else if (this._state === 'choose') this._shell.setLog('Pick which token to advance — safe star tiles are outlined in gold.');
    else this._shell.setLog('Sixes launch from the yard and grant an extra roll. Stars are safe zones.');
  }

  _drawBoard() {
    const ctx = this._ctx;
    const canvas = this._canvas;
    if (!ctx || !canvas) return;
    fitArcadeCanvas(canvas, ctx, W, BH);

    // Backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, BH);
    bg.addColorStop(0, '#1a1536');
    bg.addColorStop(1, '#0c0920');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, BH);

    // Board plate
    roundedRectPath(ctx, 70, 22, W - 140, BH - 44, 30);
    ctx.fillStyle = 'rgba(12, 9, 32, 0.72)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#2b224d';
    ctx.stroke();

    // Start-tile positions by player
    const startTiles = new Map();
    this.players.forEach((player, index) => {
      const pos = this._startOffset(index);
      if (!startTiles.has(pos)) startTiles.set(pos, []);
      startTiles.get(pos).push(player.color || '#ffd23f');
    });

    // Track tiles
    for (let i = 0; i < TRACK_LEN; i += 1) {
      const tile = this._track[i];
      if (!tile) continue;
      const safe = SAFE_TILES.has(i);
      ctx.save();
      ctx.translate(tile.x, tile.y);
      ctx.rotate(tile.angle);
      roundedRectPath(ctx, -TILE_R, -TILE_R, TILE_R * 2, TILE_R * 2, 10);
      ctx.fillStyle = safe ? '#2c2458' : '#18122f';
      ctx.fill();
      ctx.lineWidth = safe ? 3 : 2;
      ctx.strokeStyle = safe ? '#ffd23f' : '#342b63';
      ctx.stroke();
      ctx.restore();

      if (safe) {
        ctx.save();
        ctx.translate(tile.x, tile.y);
        starPath(ctx, 0, 0, 5, 13, 6);
        ctx.fillStyle = 'rgba(255, 210, 63, 0.9)';
        ctx.fill();
        ctx.restore();
      }

      const starters = startTiles.get(i);
      if (starters && starters.length) {
        ctx.save();
        ctx.translate(tile.x, tile.y);
        ctx.rotate(tile.angle);
        ctx.lineWidth = 5;
        ctx.strokeStyle = starters[0];
        roundedRectPath(ctx, -TILE_R + 3, -TILE_R + 3, TILE_R * 2 - 6, TILE_R * 2 - 6, 8);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Center panel
    const centerX = W / 2;
    const centerY = BH / 2;
    ctx.fillStyle = 'rgba(20, 16, 48, 0.94)';
    roundedRectPath(ctx, centerX - 156, centerY - 118, 312, 236, 26);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3b316e';
    ctx.stroke();

    // Die face
    const dieSize = 92;
    roundedRectPath(ctx, centerX - dieSize / 2, centerY - 96, dieSize, dieSize, 18);
    ctx.fillStyle = '#fff9ee';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#090713';
    ctx.stroke();
    if (this._die > 0) {
      drawOutlinedText(ctx, String(this._die), centerX, centerY - 48, {
        size: 54,
        fill: '#ff6b6b',
        stroke: '#090713',
        lineWidth: 0,
      });
    } else {
      drawOutlinedText(ctx, '?', centerX, centerY - 48, {
        size: 44,
        fill: '#2b224d',
        stroke: '#090713',
        lineWidth: 0,
      });
    }

    const active = this.activePlayer;
    drawOutlinedText(ctx, active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : 'Ludo Dice Race', centerX, centerY + 28, {
      size: 20,
      fill: active?.color || '#ffd23f',
    });
    drawOutlinedText(ctx, this._state === 'choose' ? 'Pick a token below' : this._state === 'roll' ? 'Tap ROLL (or Space)' : 'Moving…', centerX, centerY + 62, {
      size: 15,
      fill: '#d6cdea',
    });
    drawOutlinedText(ctx, '★ = safe tile   ·   6 = launch + extra roll', centerX, centerY + 92, {
      size: 12,
      fill: '#9e95bd',
    });

    // Draw tokens grouped by absolute tile
    const groups = new Map();
    for (const token of this.tokens) {
      if (token.home || token.progress < 0) continue;
      if (token.progress >= TRACK_LEN) continue;
      const tileIndex = this._absoluteTile(token);
      if (!groups.has(tileIndex)) groups.set(tileIndex, []);
      groups.get(tileIndex).push(token);
    }
    for (const [tileIndex, list] of groups.entries()) {
      const tile = this._track[tileIndex];
      if (!tile) continue;
      list.forEach((token, position) => {
        const player = this.getPlayer(token.playerId);
        const spread = list.length > 1 ? (position - (list.length - 1) / 2) * 17 : 0;
        const px = tile.x + spread;
        const py = tile.y - 2 - (list.length > 1 ? Math.abs(spread) * 0.12 : 0);
        ctx.beginPath();
        ctx.arc(px, py, 12.5, 0, TAU);
        ctx.fillStyle = player?.color || '#ffd23f';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#090713';
        ctx.stroke();
        drawOutlinedText(ctx, token.label, px, py + 0.5, {
          size: 12,
          fill: '#090713',
          stroke: '#fff9ee',
          lineWidth: 0,
        });
      });
    }

    // Yard + home trays near the bottom corners
    this.players.forEach((player, index) => {
      const yardCount = this.tokens.filter((t) => t.playerId === player.id && t.progress < 0 && !t.home).length;
      const homeCount = this.tokens.filter((t) => t.playerId === player.id && t.home).length;
      const x = index % 2 === 0 ? 150 : W - 150;
      const y = index < 2 ? 46 : BH - 46;
      drawOutlinedText(ctx, `${player.name}  ·  yard ${yardCount}  ·  home ${homeCount}`, x, y, {
        size: 13,
        fill: player.color || '#fff9ee',
        lineWidth: 4,
      });
    });
  }
}

/** Tiny helper kept outside the class so the move note stays readable. */
function rivalsHereOnSafe(game, moving, landing) {
  return game.tokens.some(
    (t) => t.playerId !== moving.playerId
      && !t.home
      && t.progress >= 0
      && t.progress < TRACK_LEN
      && game._absoluteTile(t) === landing,
  );
}
