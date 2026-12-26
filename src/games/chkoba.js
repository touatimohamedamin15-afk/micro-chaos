/**
 * Chkoba — Tunisian capture card game for 2–4 players (hidden hands).
 *
 * A 40-card deck (Dinari ♦, Seif ♠, Bastoni ♣, Tobji ♥; ranks 1–10). Four
 * cards open the table, then hands of three are dealt from the stock in
 * batches. Play a card to capture table cards of the same rank — or, for
 * number cards (1–7), any combination summing to ten. Face cards (8, 9, 10)
 * only fall to the same face. Sweeping the table earns a Chkoba point on the
 * spot. Once the stock and hands are empty, players count Carta (most cards),
 * Dinari (most diamonds), 7 Haya (the seven of Dinari) and Primiera (best
 * card per suit) — highest total wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  make,
  shuffleArray,
  weightedPick,
  tierFor,
  addScore,
  resultPlayers,
} from './_table.js';

const SUITS = Object.freeze([
  { id: 'dinari', glyph: '♦', red: true, diamond: true, name: 'Dinari' },
  { id: 'seif', glyph: '♠', red: false, diamond: false, name: 'Seif' },
  { id: 'bastoni', glyph: '♣', red: false, diamond: false, name: 'Bastoni' },
  { id: 'tobji', glyph: '♥', red: true, diamond: false, name: 'Tobji' },
]);
const SUIT_ORDER = Object.freeze({ dinari: 0, seif: 1, bastoni: 2, tobji: 3 });
const SUIT_BY_ID = Object.fromEntries(SUITS.map((suit) => [suit.id, suit]));
const RANKS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const FACE_RANKS = new Set([8, 9, 10]);
const PRIMIERA = Object.freeze({ 1: 16, 2: 12, 3: 13, 4: 14, 5: 15, 6: 18, 7: 21, 8: 10, 9: 10, 10: 10 });
const SEVEN_DINARI = '7-dinari';
const TABLE_START = 4;
const HAND_SIZE = 3;
const MAX_OPTIONS = 36;

const AI_STRATEGY = Object.freeze({
  easy: { think: 620, greed: 0.12, captureBias: 0.2, wild: 0.35 },
  medium: { think: 520, greed: 0.72, captureBias: 0.55, wild: 0.06 },
  hard: { think: 430, greed: 1.65, captureBias: 0.7, wild: 0 },
});

export class ChkobaGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.deck = [];
    this.table = [];
    this.hands = new Map();
    this.captured = new Map();
    this.chkobas = new Map();
    this._phase = 'idle';
    this._state = 'playing';
    this._awaitingNext = false;
    this._resolving = false;
    this._nextPlayer = null;
    this._turnToken = 0;
    this._selectedCardId = null;
    this._selectedOptions = [];
    this._message = '';
    this._deals = 0;
    this._ended = false;
    this._shell = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._shell = buildTableShell(this, {
      rootClass: 'chkoba-game',
      eyebrow: 'TUNISIAN CARD CLASSIC · HIDDEN HANDS',
      subtitle: 'Capture by equal rank or sum to ten, sweep the table for a Chkoba, then count Carta, Dinari, 7 Haya and Primiera at the end of the deck.',
      pills: [{ label: 'Stock 0' }, { label: 'Turn —' }, { label: 'Table 0' }],
      hint: '<strong>Tap a card</strong> in your hand, then choose a capture or place it on the table. <strong>Faces (8/9/10)</strong> only fall to the same face; number cards combine to ten. <strong>Ace = 1</strong>.',
    });
    this.listen(this._shell.stage, 'click', (event) => {
      const optionBtn = event.target.closest?.('[data-option-index]');
      if (optionBtn && !optionBtn.disabled) {
        this._humanChooseOption(Number(optionBtn.dataset.optionIndex));
        return;
      }
      const targetCard = event.target.closest?.('.chkoba-card.is-target');
      if (targetCard) {
        this._humanClickTarget(targetCard.dataset.cardId);
        return;
      }
      const handCard = event.target.closest?.('.chkoba-card.is-hand');
      if (handCard && !handCard.disabled) {
        this._selectHandCard(handCard.dataset.cardId);
      }
    });
    this._render();
  }

  onStart() {
    if (this._phase === 'over') return;
    this._phase = 'playing';
    this._state = 'playing';
    this._awaitingNext = false;
    this._resolving = false;
    this._selectedCardId = null;
    this._selectedOptions = [];
    this._buildDeck();
    this.beginTurn(this.players[0]);
  }

  onPause() {
    this._selectedOptions = [];
  }

  onResume() {
    this._render();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    this.deck = [];
    this.table = [];
    this.hands.clear();
    this.captured.clear();
    this.chkobas.clear();
    this._selectedCardId = null;
    this._selectedOptions = [];
    this._nextPlayer = null;
    this._shell = null;
  }

  // ── DECK + DEALING ────────────────────────────────────────────────────────

  _buildDeck() {
    const cards = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        cards.push({
          id: `${rank}-${suit.id}`,
          rank,
          suit: suit.id,
        });
      }
    }
    const shuffled = shuffleArray(cards);
    this.hands = new Map(this.players.map((player) => [player.id, []]));
    this.captured = new Map(this.players.map((player) => [player.id, []]));
    this.chkobas = new Map(this.players.map((player) => [player.id, 0]));
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this.table = shuffled.slice(0, TABLE_START);
    this.deck = shuffled.slice(TABLE_START);
    this._deals = 0;
    this._dealBatch();
  }

  _sortHand(cards) {
    return cards.sort((a, b) => SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit] || a.rank - b.rank);
  }

  _dealBatch() {
    if (this.deck.length < HAND_SIZE * this.players.length) return false;
    const count = HAND_SIZE * this.players.length;
    const batch = this.deck.splice(0, count);
    let cursor = 0;
    for (const player of this.players) {
      const hand = this.hands.get(player.id) || [];
      for (let i = 0; i < HAND_SIZE; i += 1) {
        if (batch[cursor]) hand.push(batch[cursor]);
        cursor += 1;
      }
      this.hands.set(player.id, this._sortHand(hand));
    }
    this._deals += 1;
    return true;
  }

  _allHandsEmpty() {
    for (const player of this.players) {
      if ((this.hands.get(player.id) || []).length > 0) return false;
    }
    return true;
  }

  // ── CAPTURE RULES ─────────────────────────────────────────────────────────

  _captureOptions(card, table) {
    const options = [];
    const seen = new Set();
    const add = (cards) => {
      if (!cards.length) return;
      const key = cards.map((entry) => entry.id).sort().join('|');
      if (seen.has(key)) return;
      seen.add(key);
      options.push(cards);
    };

    // 1. Same rank captures any single matching card (numbers and faces alike).
    for (const target of table) {
      if (target.rank === card.rank) add([target]);
    }

    // 2. Number cards (1–7) may combine number table cards to reach ten.
    //    Face cards never join a ten-combination and never fall to one.
    if (!FACE_RANKS.has(card.rank)) {
      const target = 10 - card.rank;
      const numbers = table
        .filter((entry) => !FACE_RANKS.has(entry.rank))
        .sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id));
      const chosen = [];
      const search = (start, remaining) => {
        if (options.length >= MAX_OPTIONS) return;
        if (remaining === 0 && chosen.length) {
          add([...chosen]);
          return;
        }
        if (remaining < 0) return;
        for (let i = start; i < numbers.length; i += 1) {
          const entry = numbers[i];
          if (entry.rank > remaining) continue;
          chosen.push(entry);
          search(i + 1, remaining - entry.rank);
          chosen.pop();
          if (options.length >= MAX_OPTIONS) return;
        }
      };
      if (target > 0) search(0, target);
    }

    return options;
  }

  _optionKey(option) {
    return option.map((entry) => entry.id).sort().join('|');
  }

  _enumerateActions(player) {
    const hand = this.hands.get(player.id) || [];
    const actions = [];
    for (const card of hand) {
      const options = this._captureOptions(card, this.table);
      if (options.length === 0) {
        actions.push({ card, option: null });
      } else {
        for (const option of options) actions.push({ card, option });
      }
    }
    return actions;
  }

  // ── TURN FLOW ─────────────────────────────────────────────────────────────

  onTurnStart(player) {
    if (this._ended || this._phase !== 'playing') return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._awaitingNext = false;
    this._resolving = false;
    this._selectedCardId = null;
    this._selectedOptions = [];
    this._nextPlayer = null;

    // Fresh batch when every hand ran dry.
    if (this._allHandsEmpty()) {
      if (this.deck.length >= HAND_SIZE * this.players.length) {
        this._dealBatch();
      } else if (this.deck.length === 0) {
        this._finishMatch();
        return;
      }
    }

    if (player.isAI) {
      this._message = `${player.name} (${String(player.difficulty || this.difficulty || 'easy').toUpperCase()} bot) studies the table…`;
    } else {
      this._message = `${player.name}, pick a card from your hand.`;
    }
    this._render();

    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing' || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id || this._resolving) return;
        const actions = this._enumerateActions(player);
        if (!actions.length) return;
        const action = this._aiPickAction(actions, strategy);
        this._applyPlay(player, action.card, action.option ? action.option.map((entry) => entry.id) : null, token, true);
      }, strategy.think);
    }
  }

  _aiPickAction(actions, strategy) {
    if (Math.random() < strategy.wild) {
      return actions[Math.floor(Math.random() * actions.length)];
    }
    return weightedPick(actions, (action) => {
      const score = this._scoreAction(action);
      const clamped = Math.max(-3.5, Math.min(7, score));
      const base = Math.exp(clamped * strategy.greed * 0.55);
      const captureMult = action.option ? 1 + strategy.captureBias : 1;
      return Math.max(0.02, base * captureMult);
    });
  }

  _scoreAction(action) {
    const captured = action.option || [];
    const cardsGain = captured.length;
    const diamondGain = captured.filter((entry) => SUIT_BY_ID[entry.suit]?.diamond).length;
    const sevenGain = captured.some((entry) => entry.id === SEVEN_DINARI) ? 1 : 0;
    const primeGain = captured.reduce((sum, entry) => sum + PRIMIERA[entry.rank], 0);
    const sweep = cardsGain > 0 && cardsGain === this.table.length ? 1 : 0;

    let score = cardsGain * 1.15 + diamondGain * 0.7 + sevenGain * 3.2 + primeGain * 0.028 + sweep * 3.4;

    if (!action.option) {
      // Trailing gifts captures to the table: penalise dangerous discards.
      const card = action.card;
      for (const other of this.table) {
        if (other.rank === card.rank) score -= 0.85;
        else if (!FACE_RANKS.has(other.rank) && !FACE_RANKS.has(card.rank) && other.rank + card.rank === 10) score -= 0.55;
      }
      // Face cards and the 7 of Dinari are painful to leave lying around.
      if (card.rank === 7 && card.suit === 'dinari') score -= 1.0;
      else if (FACE_RANKS.has(card.rank)) score -= 0.25;
      else if (card.suit === 'dinari' && card.rank >= 5) score -= 0.2;
      return score;
    }

    // Prefer capturing with the least valuable card when outcomes are similar.
    score -= (PRIMIERA[action.card.rank] - 12) * 0.012;
    return score;
  }

  _selectHandCard(cardId) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing') return;
    if (this._awaitingNext || this._resolving) return;
    const player = this.activePlayer;
    if (!player || player.isAI || !this._canHumanAct(player)) return;
    const hand = this.hands.get(player.id) || [];
    const card = hand.find((entry) => entry.id === cardId);
    if (!card) return;

    if (this._selectedCardId === cardId) {
      this._selectedCardId = null;
      this._selectedOptions = [];
      this._message = `${player.name}, pick a card from your hand.`;
      this._render();
      return;
    }
    this._selectedCardId = cardId;
    this._selectedOptions = this._captureOptions(card, this.table);
    this._message = this._selectedOptions.length
      ? `Choose how to capture with ${this._cardName(card)}.`
      : `No capture available — ${this._cardName(card)} will be placed on the table.`;
    this._render();
  }

  _humanChooseOption(optionIndex) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing') return;
    if (this._awaitingNext || this._resolving) return;
    const player = this.activePlayer;
    if (!player || player.isAI || !this._canHumanAct(player)) return;
    if (!this._selectedCardId) return;
    const option = this._selectedOptions[optionIndex] || null;
    if (this._selectedOptions.length > 0 && !option) return;
    this._applyPlay(
      player,
      { id: this._selectedCardId },
      option ? option.map((entry) => entry.id) : null,
      this._turnToken,
      false,
    );
  }

  _humanClickTarget(tableCardId) {
    if (!this._selectedCardId || !this._selectedOptions.length) return;
    const option = this._selectedOptions.find((entries) => entries.some((entry) => entry.id === tableCardId));
    if (!option) return;
    this._humanChooseOption(this._selectedOptions.indexOf(option));
  }

  _canHumanAct(player) {
    return this.lifecycle === 'playing'
      && this._phase === 'playing'
      && this._state === 'playing'
      && !this._awaitingNext
      && !this._resolving
      && this.activePlayer?.id === player.id;
  }

  /**
   * Apply a validated play. Human plays pass only the card id; the option
   * (array of table ids or null) is re-validated against the live table.
   */
  _applyPlay(player, cardRef, optionIds, token, fromAI) {
    if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing') return;
    if (this._resolving || this._awaitingNext) return;
    if (this.lifecycle !== 'playing') return;
    if (this.activePlayer?.id !== player.id) return;
    if (token !== this._turnToken) return;
    if (this.mode !== 'ai' && this.lifecycle === 'paused') return;

    const hand = this.hands.get(player.id) || [];
    const handIndex = hand.findIndex((entry) => entry.id === cardRef.id);
    if (handIndex === -1) return;
    const card = hand[handIndex];
    const options = this._captureOptions(card, this.table);

    let option = null;
    if (options.length > 0) {
      if (!Array.isArray(optionIds)) return;
      const wanted = [...optionIds].sort().join('|');
      option = options.find((entries) => this._optionKey(entries) === wanted) || null;
      if (!option) return;
    } else if (optionIds !== null) {
      return;
    }
    if (!fromAI) {
      // Keep the emit synchronous with the human click so the acting seat is unambiguous.
      this._resolving = true;
    } else {
      this._resolving = true;
    }
    this._commitPlay(player, card, handIndex, option, token);
  }

  _commitPlay(player, card, handIndex, option, token) {
    const hand = this.hands.get(player.id) || [];
    hand.splice(handIndex, 1);
    this.hands.set(player.id, hand);
    this._selectedCardId = null;
    this._selectedOptions = [];

    let note;
    let swept = false;
    if (option && option.length) {
      const takenIds = new Set(option.map((entry) => entry.id));
      this.table = this.table.filter((entry) => !takenIds.has(entry.id));
      const pile = this.captured.get(player.id) || [];
      pile.push(card, ...option);
      this.captured.set(player.id, pile);
      const names = option.map((entry) => this._cardName(entry)).join(' + ');
      const sum = option.reduce((total, entry) => total + entry.rank, 0) + card.rank;
      note = `${player.name} plays ${this._cardName(card)} and captures ${names}${option.length > 1 || option[0].rank !== card.rank ? ` (${sum})` : ''}.`;
      if (this.table.length === 0) {
        swept = true;
        const sweeps = (this.chkobas.get(player.id) || 0) + 1;
        this.chkobas.set(player.id, sweeps);
        addScore(this, this.scores, player.id, 1);
        note += ` CHKOBA! Table swept — ${player.name} +1.`;
      }
    } else {
      this.table.push(card);
      note = `${player.name} places ${this._cardName(card)} on the table.`;
    }

    this._message = note;
    this._render();

    if (this._allHandsEmpty() && this.deck.length === 0) {
      this._state = 'scoring';
      this._message = `${note} The stock is empty — counting the piles…`;
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token || this._state !== 'scoring') return;
        this._finishMatch();
      }, 1000);
      return;
    }

    const index = this.players.findIndex((entry) => entry.id === player.id);
    const next = this.players[(index + 1) % this.players.length];
    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._state !== 'playing' || this._turnToken !== token) return;
      if (this.activePlayer?.id !== player.id) return;
      this._handoffTo(next, token);
    }, swept ? 640 : 460);
  }

  _handoffTo(next, token) {
    if (this._ended || this.lifecycle !== 'playing') return;
    if (this._turnToken !== token) return;
    this._turnToken += 1; // invalidates the completing turn before the manager responds
    this._awaitingNext = true;
    this._resolving = false;
    this._nextPlayer = next;
    this._selectedCardId = null;
    this._selectedOptions = [];
    this._message = next.isAI
      ? `${next.name} is up next…`
      : `Pass the device to ${next.name}…`;
    this._render();
    this.emitTurnEnd(next);
  }

  // ── SCORING ───────────────────────────────────────────────────────────────

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._state = 'over';
    this._turnToken += 1;

    const breakdown = new Map();
    for (const player of this.players) {
      const cards = this.captured.get(player.id) || [];
      const diamonds = cards.filter((entry) => SUIT_BY_ID[entry.suit]?.diamond);
      const bestBySuit = new Map();
      for (const entry of cards) {
        const value = PRIMIERA[entry.rank] || 0;
        if (!bestBySuit.has(entry.suit) || value > bestBySuit.get(entry.suit)) bestBySuit.set(entry.suit, value);
      }
      const primiera = Array.from(bestBySuit.values()).reduce((total, value) => total + value, 0);
      breakdown.set(player.id, {
        cards: cards.length,
        diamonds: diamonds.length,
        sevenHaya: cards.some((entry) => entry.id === SEVEN_DINARI),
        primiera,
        sweeps: this.chkobas.get(player.id) || 0,
        cartaPoint: 0,
        dinariPoint: 0,
        sevenPoint: 0,
        primieraPoint: 0,
        total: this.chkobas.get(player.id) || 0,
      });
    }

    const uniqueTop = (valueOf) => {
      let best = -Infinity;
      let holder = null;
      let tie = false;
      for (const player of this.players) {
        const value = valueOf(player.id);
        if (value > best) {
          best = value;
          holder = player.id;
          tie = false;
        } else if (value === best) {
          tie = true;
        }
      }
      if (tie || best <= 0) return null;
      return holder;
    };

    const cartaId = uniqueTop((id) => breakdown.get(id).cards);
    const dinariId = uniqueTop((id) => breakdown.get(id).diamonds);
    const primieraId = uniqueTop((id) => breakdown.get(id).primiera);
    const sevenId = this.players.find((player) => breakdown.get(player.id).sevenHaya)?.id || null;

    if (cartaId) breakdown.get(cartaId).cartaPoint = 1;
    if (dinariId) breakdown.get(dinariId).dinariPoint = 1;
    if (primieraId) breakdown.get(primieraId).primieraPoint = 1;
    if (sevenId) breakdown.get(sevenId).sevenPoint = 1;

    for (const player of this.players) {
      const entry = breakdown.get(player.id);
      const total = entry.sweeps + entry.cartaPoint + entry.dinariPoint + entry.sevenPoint + entry.primieraPoint;
      entry.total = total;
      if ((this.scores.get(player.id) || 0) !== total) {
        this.scores.set(player.id, total);
        this.emitScoreUpdate(player.id, total);
      }
    }

    const top = Math.max(...this.players.map((player) => breakdown.get(player.id).total));
    const winnerIds = this.players
      .filter((player) => breakdown.get(player.id).total === top)
      .map((player) => player.id);
    const winners = this.players.filter((player) => winnerIds.includes(player.id));
    const names = winners.map((player) => player.name).join(' & ');
    const nameOf = (id) => (id ? this.getPlayer(id)?.name || '—' : 'tied');
    const summary = `${winnerIds.length > 1 ? `${names} share the Chkoba crown at ${top} pts` : `${names} take the Chkoba table with ${top} pts`} · Carta ${nameOf(cartaId)} · Dinari ${nameOf(dinariId)} · 7 Haya ${nameOf(sevenId)} · Primiera ${nameOf(primieraId)}.`;

    this._message = summary;
    this._render();
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: this._deals,
      summary,
      meta: {
        breakdown: Object.fromEntries(breakdown),
        stock: this.deck.length,
      },
    });
  }

  // ── VIEW HELPERS ──────────────────────────────────────────────────────────

  _viewer() {
    if (this.mode === 'ai') {
      return this.players.find((player) => !player.isAI) || null;
    }
    if (this._awaitingNext) return null;
    const active = this.activePlayer;
    return active && !active.isAI ? active : null;
  }

  _rankLabel(rank) {
    return rank === 1 ? 'A' : String(rank);
  }

  _cardName(card) {
    const suit = SUIT_BY_ID[card.suit];
    const rank = card.rank === 1 ? 'Ace' : card.rank === 8 ? '8' : card.rank === 9 ? '9' : card.rank === 10 ? '10' : String(card.rank);
    return `${rank} of ${suit?.name || card.suit}`;
  }

  _cardNode(card, { className = '', dataset = {}, title = '' } = {}) {
    const suit = SUIT_BY_ID[card.suit];
    const node = make('div', `chkoba-card ${className}`.trim());
    if (suit?.red) node.classList.add('is-red');
    if (suit?.diamond) node.classList.add('is-diamond');
    const rank = make('span', 'rank', this._rankLabel(card.rank));
    const glyph = make('span', 'suit', suit?.glyph || '?');
    node.append(rank, glyph);
    node.setAttribute('aria-label', this._cardName(card));
    if (title) node.title = title;
    for (const [key, value] of Object.entries(dataset)) node.dataset[key] = String(value);
    return node;
  }

  _backNode() {
    const back = make('div', 'chkoba-card is-back');
    back.setAttribute('aria-hidden', 'true');
    return back;
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _render() {
    if (!this._shell) return;
    const active = this.activePlayer;
    const viewer = this._viewer();
    const humanTurn = Boolean(
      active
      && !active.isAI
      && viewer
      && viewer.id === active.id
      && this.lifecycle === 'playing'
      && this._state === 'playing'
      && !this._awaitingNext
      && !this._resolving,
    );

    this._shell.setPills(
      `Stock ${this.deck.length}`,
      active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : '—',
      `Table ${this.table.length}`,
    );

    const layout = make('div', 'chkoba-layout');

    const banner = make('div', 'chkoba-banner', this._message || 'Chkoba');
    banner.setAttribute('aria-live', 'polite');
    layout.appendChild(banner);

    // Player piles summary
    const piles = make('div', 'chkoba-piles');
    for (const player of this.players) {
      const handCount = (this.hands.get(player.id) || []).length;
      const pile = this.captured.get(player.id) || [];
      const diamonds = pile.filter((entry) => SUIT_BY_ID[entry.suit]?.diamond).length;
      const pileEl = make('div', 'chkoba-pile');
      pileEl.style.setProperty('--pc', player.color || '#ffd23f');
      const activeMark = active?.id === player.id && !this._awaitingNext ? '▸ ' : '';
      pileEl.textContent = `${activeMark}${player.name}${player.isAI ? ' 🤖' : ''} · hand ${handCount} · pile ${pile.length} · ♦${diamonds} · Chkoba ${this.chkobas.get(player.id) || 0} · ${this.scores.get(player.id) || 0} pts`;
      piles.appendChild(pileEl);
    }
    layout.appendChild(piles);

    // Shared table
    const tableZone = make('div', 'chkoba-table');
    const tableLabel = make('div', 'chkoba-table-label', `Table · ${this.table.length} card${this.table.length === 1 ? '' : 's'}`);
    tableZone.appendChild(tableLabel);
    const selectedCard = this._selectedCardId && viewer
      ? (this.hands.get(viewer.id) || []).find((entry) => entry.id === this._selectedCardId)
      : null;
    if (this.table.length === 0) {
      const empty = make('div', 'table-muted', 'The table is empty — next capture sweeps it for a Chkoba!');
      empty.style.fontSize = '0.7rem';
      empty.style.fontWeight = '800';
      tableZone.appendChild(empty);
    }
    const targetIds = new Set();
    if (selectedCard && this._selectedOptions.length) {
      for (const option of this._selectedOptions) {
        if (option.length === 1) targetIds.add(option[0].id);
      }
    }
    for (const card of this.table) {
      const isTarget = targetIds.has(card.id);
      tableZone.appendChild(this._cardNode(card, {
        className: isTarget ? 'is-target' : '',
        dataset: isTarget ? { cardId: card.id } : {},
        title: isTarget ? 'Tap to capture' : '',
      }));
    }
    layout.appendChild(tableZone);

    // Capture choices for the selected hand card
    if (humanTurn && selectedCard) {
      const optionsWrap = make('div', 'chkoba-options');
      if (this._selectedOptions.length === 0) {
        const group = make('div', 'chkoba-option-group');
        const preview = this._cardNode(selectedCard);
        const btn = make('button', 'table-btn table-btn--teal chkoba-option-btn', 'Place on table');
        btn.type = 'button';
        btn.dataset.optionIndex = '0';
        group.append(preview, btn);
        optionsWrap.appendChild(group);
      } else {
        this._selectedOptions.forEach((option, index) => {
          const group = make('div', 'chkoba-option-group');
          const preview = this._cardNode(selectedCard);
          preview.style.opacity = '0.55';
          group.appendChild(preview);
          const plus = make('span', 'table-muted', '+');
          plus.style.fontWeight = '900';
          group.appendChild(plus);
          for (const entry of option) group.appendChild(this._cardNode(entry));
          const btn = make('button', 'table-btn table-btn--teal table-btn--small chkoba-option-btn', `Capture ${option.length} · Take`);
          btn.type = 'button';
          btn.dataset.optionIndex = String(index);
          group.appendChild(btn);
          optionsWrap.appendChild(group);
        });
      }
      layout.appendChild(optionsWrap);
    }

    // Hand area
    const handZone = make('div', 'chkoba-hand');
    if (viewer) {
      const hand = this.hands.get(viewer.id) || [];
      if (hand.length === 0) {
        const empty = make('div', 'table-muted', `${viewer.name} has no cards — waiting for the next deal.`);
        empty.style.fontSize = '0.7rem';
        empty.style.fontWeight = '800';
        handZone.appendChild(empty);
      }
      for (const card of hand) {
        const clickable = humanTurn && viewer.id === active?.id;
        const selected = this._selectedCardId === card.id;
        const node = this._cardNode(card, {
          className: `${clickable ? 'is-hand' : ''}${selected ? ' is-selected' : ''}`.trim(),
          dataset: clickable ? { cardId: card.id } : {},
        });
        if (clickable) {
          const btn = make('button', '', '');
          btn.type = 'button';
          btn.className = node.className;
          btn.classList.add('is-hand');
          btn.dataset.cardId = card.id;
          btn.replaceChildren(...node.childNodes);
          btn.setAttribute('aria-label', this._cardName(card));
          btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
          handZone.appendChild(btn);
        } else {
          handZone.appendChild(node);
        }
      }
    } else {
      const hidden = make('div', 'table-muted', this._awaitingNext
        ? `Hands are hidden while the device passes${this._nextPlayer ? ` to ${this._nextPlayer.name}` : ''}.`
        : 'Waiting for the next player.');
      hidden.style.fontSize = '0.7rem';
      hidden.style.fontWeight = '800';
      hidden.style.textAlign = 'center';
      hidden.style.width = '100%';
      handZone.appendChild(hidden);
    }
    layout.appendChild(handZone);

    // Foot row: prompt + hidden opponent hands marker
    const foot = make('div', 'chkoba-score-row');
    for (const player of this.players) {
      if (viewer && player.id === viewer.id) continue;
      const handCount = (this.hands.get(player.id) || []).length;
      const chip = make('span', 'table-chip');
      if (active?.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      chip.append(dot, document.createTextNode(`${player.name} · ${handCount} card${handCount === 1 ? '' : 's'} hidden`));
      foot.appendChild(chip);
    }

    this._shell.stage.replaceChildren(layout);

    const actionNodes = [];
    if (foot.childNodes.length) actionNodes.push(foot);
    if (humanTurn && !selectedCard) {
      const prompt = make('div', 'table-status', 'Tap one of your cards to see captures. Faces (8/9/10) only match the same face.');
      actionNodes.unshift(prompt);
    } else if (this._state === 'scoring') {
      const prompt = make('div', 'table-status', 'Stock empty — counting Carta, Dinari, 7 Haya and Primiera…');
      actionNodes.unshift(prompt);
    }
    this._shell.actions.replaceChildren(...actionNodes);

    if (this._state === 'over') this._shell.setLog('Chkoba complete — piles counted.');
    else if (this._awaitingNext) this._shell.setLog(`Waiting for ${this._nextPlayer?.name || 'the next player'}…`);
    else if (active?.isAI) this._shell.setLog(`${active.name} is a ${String(active.difficulty || this.difficulty || 'easy').toUpperCase()} bot. In hidden-info modes the table pauses behind a privacy curtain between humans.`);
    else this._shell.setLog('Same rank captures any card; number cards (A=1 to 7) also capture combinations totalling ten. Emptying the table is a Chkoba (+1).');
  }
}
