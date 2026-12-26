/**
 * Memory Match — hidden-information card table for 2–4 players.
 *
 * Flip two cards per turn. A match scores +1 and keeps the turn; a miss hands
 * over. Bots remember revealed cards only as reliably as their tier allows.
 * Pass & Play / Mix Mode use the PassAndPlayCurtain on every human handoff.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  tierFor,
  make,
  shuffleArray,
  addScore,
  resultPlayers,
  winnerIdsFor,
} from './_table.js';

const SYMBOLS = Object.freeze(['🍕', '🚀', '🐙', '🌵', '⚡', '🎲', '🍩', '🧩', '👾', '💎', '🍉', '🛸']);
const RESOLVE_DELAY = 620;
const FLIP_BACK_DELAY = 260;
const AI_STEP = 390;

/** Explicit three-tier bot memory + decision brain. */
const AI_STRATEGY = Object.freeze({
  easy: {
    memoryChance: 0.3,
    knownPairChance: 0.42,
    secondKnownChance: 0.48,
    thinkDelay: 780,
    stepDelay: AI_STEP + 130,
  },
  medium: {
    memoryChance: 0.72,
    knownPairChance: 0.88,
    secondKnownChance: 0.86,
    thinkDelay: 600,
    stepDelay: AI_STEP,
  },
  hard: {
    memoryChance: 1,
    knownPairChance: 1,
    secondKnownChance: 1,
    thinkDelay: 430,
    stepDelay: AI_STEP - 90,
  },
});

export class MemoryMatchGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.cards = [];
    this.pairsLeft = 0;
    this._flipped = [];
    this._lock = false;
    this._ended = false;
    this._phase = 'idle';
    this._aiMemory = new Map();
    this._aiPlan = null;
    this._message = '';
    this._shell = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._aiMemory = new Map();
    for (const player of this.players) {
      if (player.isAI) this._aiMemory.set(player.id, new Map());
    }
    this._shell = buildTableShell(this, {
      rootClass: 'memory-game',
      eyebrow: 'SHARED CARD TABLE · HIDDEN PAIRS',
      subtitle: 'Flip two cards. Match a pair to score +1 and keep the turn; miss and the table passes on.',
      pills: [{ label: 'Pairs —' }, { label: 'Turn —' }],
      hint: '<strong>Tap</strong> two cards to reveal them. <strong>Bots</strong> remember only as much as Easy / Medium / Hard allows.',
    });
    this.listen(this._shell.stage, 'click', (event) => {
      const button = event.target.closest?.('.memory-card');
      if (!button || button.disabled) return;
      this._onCardClick(Number(button.dataset.index));
    });
    this._render();
  }

  onStart() {
    this._buildDeck();
    this._phase = 'playing';
    this.beginTurn(this.players[0]);
  }

  onPause() {
    // Pending resolve/continue timers freeze with the game; keep the board locked
    // until they thaw so a resumed click cannot race the pending transition.
  }

  onResume() {
    this._render();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this.cards = [];
    this._flipped = [];
    this._aiMemory.clear();
    this._aiPlan = null;
    this._shell = null;
  }

  // ── DECK + TURN FLOW ──────────────────────────────────────────────────────

  _buildDeck() {
    const pairs = this.players.length >= 4 ? 10 : 8;
    const symbols = shuffleArray(SYMBOLS).slice(0, pairs);
    const deck = shuffleArray(symbols.flatMap((symbol) => [symbol, symbol]));
    this.cards = deck.map((symbol, index) => ({
      index,
      symbol,
      faceUp: false,
      matched: false,
      ownerId: null,
    }));
    this.pairsLeft = pairs;
    this._flipped = [];
    this._lock = false;
    this._aiPlan = null;
    this._aiMemory.forEach((memory) => memory.clear());
    this._message = 'Flip two cards to begin.';
  }

  onTurnStart(player) {
    if (this._ended) return;
    this._flipped = [];
    this._lock = false;
    this._aiPlan = null;
    this._message = player.isAI ? `${player.name} is scanning the table…` : `${player.name}, flip two cards.`;
    this._render();
    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this.lifecycle !== 'playing' || this.activePlayer?.id !== player.id || this._ended) return;
        this._runAiTurn(player, strategy);
      }, strategy.thinkDelay);
    }
  }

  _onCardClick(index) {
    if (this._ended || this._phase !== 'playing' || this._lock) return;
    const player = this.activePlayer;
    if (!player || player.isAI || this.lifecycle !== 'playing') return;
    const card = this.cards[index];
    if (!card || card.matched || card.faceUp || this._flipped.length >= 2) return;
    this._revealCard(index);
    if (this._flipped.length === 2) {
      this._lock = true;
      this._message = 'Checking the pair…';
      this._render();
      this.setGameTimeout(() => this._resolvePair(), RESOLVE_DELAY);
    } else {
      this._message = 'Pick one more card.';
      this._render();
    }
  }

  _revealCard(index) {
    const card = this.cards[index];
    card.faceUp = true;
    this._flipped.push(index);
    this._witness(index);
  }

  /** Reveal is remembered by each bot according to its memoryChance tier. */
  _witness(index) {
    const card = this.cards[index];
    if (!card) return;
    for (const bot of this.players) {
      if (!bot.isAI) continue;
      const strategy = tierFor(AI_STRATEGY, bot, this.difficulty);
      if (card.matched) continue;
      const memory = this._aiMemory.get(bot.id);
      if (!memory) continue;
      if (Math.random() <= strategy.memoryChance) memory.set(index, card.symbol);
    }
  }

  _resolvePair() {
    if (this._ended || this._phase !== 'playing' || this._flipped.length !== 2) return;
    const player = this.activePlayer;
    if (!player) return;
    const [a, b] = this._flipped;
    const first = this.cards[a];
    const second = this.cards[b];
    if (!first || !second) return;

    if (first.symbol === second.symbol) {
      first.matched = true;
      second.matched = true;
      first.ownerId = player.id;
      second.ownerId = player.id;
      this.pairsLeft -= 1;
      this._flipped = [];
      // Stay locked until _continueTurn so fast taps cannot open a fresh
      // pick that the pending turn-continuation would wipe.
      this._lock = true;
      addScore(this, this.scores, player.id, 1);
      this._message = `Match! ${player.name} banks +1 and keeps the turn.`;
      this._render();
      if (this.pairsLeft <= 0) {
        this.setGameTimeout(() => this._finish(), 560);
        return;
      }
      this.setGameTimeout(() => {
        if (this._ended) return;
        if (this.lifecycle !== 'playing' || this.activePlayer?.id !== player.id) return;
        this._continueTurn(player);
      }, 540);
      return;
    }

    this._lock = true;
    this._message = 'No match — cards flip back.';
    this._render();
    this.setGameTimeout(() => {
      if (this._ended || this._phase !== 'playing') return;
      first.faceUp = false;
      second.faceUp = false;
      this._flipped = [];
      this._render();
      const next = this._nextPlayer(player);
      this.setGameTimeout(() => {
        if (this._ended || this._phase !== 'playing' || this.lifecycle !== 'playing') return;
        this.emitTurnEnd(next);
      }, FLIP_BACK_DELAY);
    }, 330);
  }

  _continueTurn(player) {
    if (this._ended || this._phase !== 'playing') return;
    this._flipped = [];
    this._lock = false;
    this._aiPlan = null;
    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this._message = `${player.name} found a pair and goes again…`;
      this._render();
      this.setGameTimeout(() => {
        if (this.lifecycle !== 'playing' || this.activePlayer?.id !== player.id || this._ended) return;
        this._runAiTurn(player, strategy);
      }, strategy.thinkDelay);
    } else {
      this._message = 'Match — go again! Flip two more cards.';
      this._render();
    }
  }

  _nextPlayer(player) {
    const index = this.players.findIndex((entry) => entry.id === player.id);
    return this.players[(index + 1) % this.players.length];
  }

  // ── BOT BRAIN ─────────────────────────────────────────────────────────────

  _runAiTurn(player, strategy) {
    if (this._ended || this._phase !== 'playing' || this.activePlayer?.id !== player.id) return;
    this._flipped = [];
    this._lock = false;
    this._aiPlan = null;
    const first = this._aiPickFirst(player, strategy);
    if (first === null) return;
    this._flipForAi(player, first, () => {
      if (this._ended || this.activePlayer?.id !== player.id) return;
      const second = this._aiPickSecond(player, strategy);
      if (second === null) return;
      this._flipForAi(player, second, () => {
        if (this._ended || this.activePlayer?.id !== player.id) return;
        this._lock = true;
        this._message = `${player.name} checks the pair…`;
        this._render();
        this.setGameTimeout(() => this._resolvePair(), RESOLVE_DELAY);
      });
    });
  }

  _flipForAi(player, index, next) {
    if (this._ended || this.activePlayer?.id !== player.id) return;
    const card = this.cards[index];
    if (!card || card.matched || card.faceUp) return;
    const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
    this._revealCard(index);
    this._message = `${player.name} flips a card…`;
    this._render();
    this.setGameTimeout(next, strategy.stepDelay);
  }

  _availableIndices() {
    return this.cards
      .filter((card) => !card.matched && !card.faceUp)
      .map((card) => card.index);
  }

  _knownPairs(player) {
    const memory = this._aiMemory.get(player.id);
    if (!memory) return [];
    const bySymbol = new Map();
    for (const [index, symbol] of memory.entries()) {
      const card = this.cards[index];
      if (!card || card.matched || card.faceUp) continue;
      if (!bySymbol.has(symbol)) bySymbol.set(symbol, []);
      bySymbol.get(symbol).push(index);
    }
    const pairs = [];
    for (const indices of bySymbol.values()) {
      for (let i = 0; i + 1 < indices.length; i += 2) pairs.push([indices[i], indices[i + 1]]);
    }
    return pairs;
  }

  _aiPickFirst(player, strategy) {
    const available = this._availableIndices();
    if (!available.length) return null;
    const pairs = this._knownPairs(player);
    if (pairs.length && Math.random() <= strategy.knownPairChance) {
      const pair = pairs[Math.floor(Math.random() * pairs.length)];
      this._aiPlan = { mate: pair[1], symbol: this.cards[pair[0]].symbol };
      return pair[0];
    }
    const memory = this._aiMemory.get(player.id) || new Map();
    const unknown = available.filter((index) => !memory.has(index));
    const pool = unknown.length ? unknown : available;
    this._aiPlan = null;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  _aiPickSecond(player, strategy) {
    const available = this._availableIndices();
    if (!available.length) return null;
    const firstIndex = this._flipped[0];
    const firstCard = this.cards[firstIndex];
    if (!firstCard) return available[0];
    const memory = this._aiMemory.get(player.id) || new Map();

    let knownMate = null;
    if (this._aiPlan?.mate && this._aiPlan.symbol === firstCard.symbol && available.includes(this._aiPlan.mate)) {
      knownMate = this._aiPlan.mate;
    } else {
      for (const index of available) {
        if (memory.get(index) === firstCard.symbol) {
          knownMate = index;
          break;
        }
      }
    }
    if (knownMate !== null && Math.random() <= strategy.secondKnownChance) return knownMate;

    const unknown = available.filter((index) => !memory.has(index));
    const pool = unknown.length ? unknown : available;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // ── FINISH + RENDER ───────────────────────────────────────────────────────

  _finish() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._message = 'Table cleared!';
    const winnerIds = winnerIdsFor(this.players, this.scores);
    const winners = this.players.filter((player) => winnerIds.includes(player.id));
    const names = winners.map((player) => player.name).join(' & ');
    const summary = winners.length > 1
      ? `${names} split the pairs in a dead heat.`
      : `${names} swept the memory table with ${this.scores.get(winners[0].id)} pairs.`;
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: 1,
      summary,
      meta: { pairs: this.scores.get(winners[0].id), scores: Object.fromEntries(this.scores) },
    });
  }

  _render() {
    if (!this._shell) return;
    const active = this.activePlayer;
    this._shell.setPills(`${this.pairsLeft} pairs left`, active ? `${active.name}’s turn` : '—');

    const grid = make('div', 'memory-grid');
    const canHumanClick = this.lifecycle === 'playing'
      && this._phase === 'playing'
      && !this._lock
      && active
      && !active.isAI
      && this._flipped.length < 2;
    for (const card of this.cards) {
      const owner = card.ownerId ? this.players.find((player) => player.id === card.ownerId) : null;
      const button = make('button', 'memory-card');
      button.type = 'button';
      button.dataset.index = String(card.index);
      button.style.setProperty('--pc', owner?.color || '#35e3c3');
      button.classList.toggle('is-up', card.faceUp && !card.matched);
      button.classList.toggle('is-matched', card.matched);
      button.textContent = card.faceUp || card.matched ? card.symbol : '';
      const clickable = canHumanClick && !card.faceUp && !card.matched;
      button.disabled = !clickable;
      button.setAttribute(
        'aria-label',
        card.faceUp || card.matched
          ? `Card showing ${card.symbol}${card.matched ? `, matched by ${owner?.name || 'a player'}` : ''}`
          : 'Face-down card',
      );
      grid.appendChild(button);
    }
    this._shell.stage.replaceChildren(grid);

    const status = make('div', 'table-status');
    status.textContent = this._message || 'Match pairs to score.';
    const scores = make('div', 'table-row');
    for (const player of this.players) {
      const chip = make('span', 'table-chip');
      if (active?.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      chip.append(dot, document.createTextNode(`${player.name} · ${this.scores.get(player.id) || 0}`));
      scores.appendChild(chip);
    }
    this._shell.actions.replaceChildren(status, scores);
    this._shell.setLog(this._phase === 'over' ? 'Table cleared.' : 'Each match = +1 pair and another turn. A miss passes the turn.');
  }
}
