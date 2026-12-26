/**
 * MockTestGame — "Bluff Bid", the Phase 2 proof-of-concept game.
 *
 * It deliberately exercises every core contract:
 *   • hidden per-turn information (secret number) => Pass & Play curtain
 *   • human/AI mixed seats => AI difficulty branches
 *   • tracked timers => clean pause/resume/destroy
 *   • manager-owned turn advancement => no hidden timer races
 *
 * Rules: 3 rounds. Every player secretly picks 1–20. The highest number that
 * nobody else picked scores 3 points. Highest total wins; ties are shared.
 */
import { BaseMiniGame } from '../core/BaseMiniGame.js';
import { el } from '../utils/dom.js';
import { randomInt, weightedPick } from '../utils/random.js';

const ROUNDS = 3;
const MAX_PICK = 20;
const ROUND_POINTS = 3;
const REVEAL_MS = 2500;
const TURN_HANDOFF_MS = 420;
const AI_DELAY = {
  easy: [1000, 1500],
  medium: [800, 1200],
  hard: [600, 950],
};

export class MockTestGame extends BaseMiniGame {
  constructor() {
    super();
    this.round = 1;
    this.phase = 'idle'; // idle | picking | locked | reveal | finished
    this.scores = new Map();
    this.picks = new Map();
    this.turnOrder = [];
    this.turnIndex = 0;
    this.selectedNumber = null;
    this.lastPickByPlayer = new Map();
    this.previousRoundPicks = new Map();
    this.winningNumbers = [];
    this.roundHistory = [];
    this._root = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this.container.innerHTML = `
      <section class="bluff-game" data-bluff-root>
        <header class="bluff-header">
          <div>
            <span class="eyebrow">SECRET-NUMBER DUEL</span>
            <div class="bluff-round-line">Round <strong data-round-number>1</strong> <span>/ ${ROUNDS}</span></div>
          </div>
          <div class="round-pips" data-round-pips aria-label="Round progress"></div>
        </header>
        <div class="bluff-score-rule">
          <span>Highest <strong>unique</strong> pick</span>
          <span class="bluff-points">+${ROUND_POINTS}</span>
        </div>
        <div class="bluff-stage" data-stage aria-live="polite"></div>
        <p class="bluff-footnote">Nobody sees your pick until the round reveal.</p>
      </section>
    `;

    this._root = this.container.querySelector('[data-bluff-root]');
    this._stage = this.container.querySelector('[data-stage]');
    this._roundNumber = this.container.querySelector('[data-round-number]');
    this._roundPips = this.container.querySelector('[data-round-pips]');
    this._renderRoundPips();

    // One delegated listener survives every internal re-render.
    this.listen(this._root, 'click', (event) => this._handleClick(event));
  }

  onStart() {
    this._setupRound(1);
    this.beginTurn(this._playerForTurn(0));
  }

  onTurnStart(player) {
    this.phase = 'picking';
    this.selectedNumber = null;
    this.turnIndex = this.turnOrder.findIndex((id) => id === player.id);
    this._renderActiveTurn(player);

    if (player.isAI) {
      const [minDelay, maxDelay] = AI_DELAY[player.difficulty] || AI_DELAY.easy;
      const delay = randomInt(minDelay, maxDelay);
      this.setGameTimeout(() => {
        if (this.phase !== 'picking' || this.activePlayer?.id !== player.id) return;
        this._lockPick(player, this._chooseAI(player));
      }, delay);
    }
  }

  onPause() {
    this._root?.classList.add('is-paused');
  }

  onResume() {
    this._root?.classList.remove('is-paused');
  }

  onDestroy() {
    this._root?.classList.remove('is-paused');
    this._root = null;
  }

  // ── ROUND FLOW ────────────────────────────────────────────────────────────

  _setupRound(roundNumber) {
    this.round = roundNumber;
    this.phase = 'picking';
    this.selectedNumber = null;
    this.picks.clear();
    this.turnIndex = 0;

    // Rotate who opens each round so seat order cannot farm an advantage.
    const startIndex = (roundNumber - 1) % this.players.length;
    this.turnOrder = [
      ...this.players.slice(startIndex),
      ...this.players.slice(0, startIndex),
    ].map((player) => player.id);

    if (this._roundNumber) this._roundNumber.textContent = String(roundNumber);
    this._renderRoundPips();
    this._renderWaiting(`Round ${roundNumber}`, 'Pass the device. Your secret pick is coming up.');
  }

  _renderActiveTurn(player) {
    this.phase = 'picking';
    this.selectedNumber = null;

    if (player.isAI) {
      this._stage.replaceChildren(
        el('div', 'bluff-thinking', ''),
      );
      const thinking = this._stage.firstElementChild;
      thinking.innerHTML = `
        <span class="eyebrow">BOT THINKING</span>
        <div class="thinking-orbit" aria-hidden="true"><span></span><span></span><span></span></div>
        <h3 class="bluff-title" data-thinking-title></h3>
        <p class="bluff-copy">The bid is hidden from every seat at the table.</p>
      `;
      thinking.querySelector('[data-thinking-title]').textContent = `${player.name} is choosing…`;
      return;
    }

    const prompt = el('div', 'bluff-prompt');
    prompt.innerHTML = `
      <span class="eyebrow">SECRET PICK</span>
      <h3 class="bluff-title" data-human-title></h3>
      <p class="bluff-copy">Choose a number from 1 to ${MAX_PICK}. Lock it before anyone can peek.</p>
      <div class="number-grid" data-number-grid role="group" aria-label="Choose a secret number"></div>
      <div class="bluff-lock-row">
        <span class="selection-note" data-selection-note>Tap a number</span>
        <button class="btn btn-primary bluff-lock-btn" type="button" data-lock disabled>Lock in</button>
      </div>
    `;
    prompt.querySelector('[data-human-title]').textContent = `${player.name}, pick in secret.`;

    const grid = prompt.querySelector('[data-number-grid]');
    for (let number = 1; number <= MAX_PICK; number += 1) {
      const tile = el('button', 'number-tile', String(number));
      tile.type = 'button';
      tile.dataset.pick = String(number);
      tile.setAttribute('aria-label', `Secret number ${number}`);
      grid.appendChild(tile);
    }

    this._stage.replaceChildren(prompt);
  }

  _renderLocked(player) {
    this.phase = 'locked';
    const panel = el('div', 'bluff-locked');
    panel.innerHTML = `
      <div class="lock-stamp" aria-hidden="true">🔒</div>
      <span class="eyebrow">BID SEALED</span>
      <h3 class="bluff-title" data-locked-title></h3>
      <p class="bluff-copy" data-locked-copy></p>
    `;
    panel.querySelector('[data-locked-title]').textContent = player.name.trim().toLocaleLowerCase() === 'you'
      ? 'You’re locked in.'
      : `${player.name} is locked in.`;
    panel.querySelector('[data-locked-copy]').textContent = player.isAI
      ? 'The bot has committed its secret number.'
      : 'Keep the screen angled away while the next player takes over.';
    this._stage.replaceChildren(panel);
  }

  _renderWaiting(title, copy) {
    const panel = el('div', 'bluff-waiting');
    panel.innerHTML = `
      <span class="eyebrow">NEXT UP</span>
      <h3 class="bluff-title" data-wait-title></h3>
      <p class="bluff-copy" data-wait-copy></p>
    `;
    panel.querySelector('[data-wait-title]').textContent = title;
    panel.querySelector('[data-wait-copy]').textContent = copy;
    this._stage.replaceChildren(panel);
  }

  _revealRound() {
    this.phase = 'reveal';
    this.previousRoundPicks = new Map(this.picks);

    const counts = new Map();
    for (const number of this.picks.values()) {
      counts.set(number, (counts.get(number) || 0) + 1);
    }

    let winningNumber = null;
    let winnerId = null;
    for (const [playerId, number] of this.picks.entries()) {
      if (counts.get(number) !== 1) continue;
      if (winningNumber === null || number > winningNumber) {
        winningNumber = number;
        winnerId = playerId;
      }
    }

    const winner = winnerId ? this.getPlayer(winnerId) : null;
    if (winner && winningNumber !== null) {
      const newScore = (this.scores.get(winner.id) || 0) + ROUND_POINTS;
      this.scores.set(winner.id, newScore);
      this.winningNumbers.push(winningNumber);
      this.emitScoreUpdate(winner.id, newScore);
    }

    this.roundHistory.push({
      round: this.round,
      winningNumber,
      winnerId,
      picks: Array.from(this.picks.entries()).map(([playerId, number]) => ({
        playerId,
        number,
      })),
    });
    this._renderRoundPips();
    this._renderReveal(winner, winningNumber);

    this.setGameTimeout(() => {
      if (this.round >= ROUNDS) {
        this._finishGame();
        return;
      }
      this._setupRound(this.round + 1);
      const nextPlayer = this._playerForTurn(0);
      // The manager owns the handoff: curtain (if needed) then beginTurn().
      this.emitTurnEnd(nextPlayer);
    }, REVEAL_MS);
  }

  _renderReveal(winner, winningNumber) {
    const panel = el('div', 'bluff-reveal');
    const heading = el('div', 'reveal-heading');
    heading.innerHTML = `
      <span class="eyebrow">ROUND ${this.round} REVEAL</span>
      <h3 class="bluff-title" data-reveal-title></h3>
      <p class="bluff-copy" data-reveal-copy></p>
    `;
    heading.querySelector('[data-reveal-title]').textContent = winner
      ? (winner.name.trim().toLocaleLowerCase() === 'you'
        ? 'You take the round.'
        : `${winner.name} takes the round.`)
      : 'No unique pick. Nobody scores.';
    heading.querySelector('[data-reveal-copy]').textContent = winner
      ? `The highest unshared number was ${winningNumber}. +${ROUND_POINTS} points.`
      : 'Every pick had a twin. Nobody scores this round.';
    panel.appendChild(heading);

    const list = el('div', 'reveal-list');
    const sorted = [...this.players].sort(
      (a, b) => (this.picks.get(b.id) || 0) - (this.picks.get(a.id) || 0),
    );
    for (const player of sorted) {
      const picked = this.picks.get(player.id);
      const row = el('div', 'reveal-row');
      if (player.id === winner?.id) row.classList.add('is-winner');
      row.innerHTML = `
        <span class="reveal-avatar"></span>
        <span class="reveal-name"></span>
        <span class="reveal-pick"></span>
        <span class="reveal-points"></span>
      `;
      const avatar = row.querySelector('.reveal-avatar');
      avatar.textContent = player.name.charAt(0).toUpperCase();
      avatar.style.setProperty('--player-color', player.color || '#ffd23f');
      row.querySelector('.reveal-name').textContent = player.isAI ? `${player.name} · AI` : player.name;
      row.querySelector('.reveal-pick').textContent = String(picked);
      row.querySelector('.reveal-points').textContent = player.id === winner?.id
        ? `+${ROUND_POINTS}`
        : '+0';
      list.appendChild(row);
    }
    panel.appendChild(list);
    this._stage.replaceChildren(panel);
  }

  _finishGame() {
    this.phase = 'finished';
    const totals = this.players.map((player) => ({
      ...player,
      score: this.scores.get(player.id) || 0,
    }));
    const topScore = Math.max(...totals.map((player) => player.score));
    const winnerIds = topScore > 0
      ? totals.filter((player) => player.score === topScore).map((player) => player.id)
      : [];

    this.emitGameOver({
      gameId: this.config?.gameId,
      players: totals,
      winnerIds,
      rounds: ROUNDS,
      summary: winnerIds.length
        ? 'Highest unique secret bid across three rounds.'
        : 'Three rounds of perfect duplication. Nobody cracked the vault.',
      meta: {
        winningNumbers: [...this.winningNumbers],
        roundHistory: this.roundHistory,
      },
    });
  }

  // ── INPUT + AI ────────────────────────────────────────────────────────────

  _handleClick(event) {
    const pickButton = event.target.closest('[data-pick]');
    if (pickButton && this.phase === 'picking' && !this.activePlayer?.isAI) {
      this.selectedNumber = Number(pickButton.dataset.pick);
      for (const tile of this._stage.querySelectorAll('[data-pick]')) {
        tile.classList.toggle('is-selected', tile === pickButton);
      }
      const lockButton = this._stage.querySelector('[data-lock]');
      if (lockButton) lockButton.disabled = false;
      const note = this._stage.querySelector('[data-selection-note]');
      if (note) note.textContent = `Number ${this.selectedNumber} selected`;
      return;
    }

    const lockButton = event.target.closest('[data-lock]');
    if (lockButton && !lockButton.disabled && this.activePlayer && !this.activePlayer.isAI) {
      if (!Number.isInteger(this.selectedNumber)) return;
      this._lockPick(this.activePlayer, this.selectedNumber);
    }
  }

  _lockPick(player, number) {
    if (this.phase !== 'picking' || !this.activePlayer || this.activePlayer.id !== player.id) return;
    if (!Number.isInteger(number) || number < 1 || number > MAX_PICK) return;

    this.phase = 'locked';
    this.picks.set(player.id, number);
    this.lastPickByPlayer.set(player.id, number);
    this._renderLocked(player);

    this.setGameTimeout(() => {
      const currentIndex = this.turnOrder.indexOf(player.id);
      const nextId = this.turnOrder[currentIndex + 1];
      if (nextId) {
        const nextPlayer = this.getPlayer(nextId);
        if (nextPlayer) this.emitTurnEnd(nextPlayer);
        return;
      }
      this._revealRound();
    }, TURN_HANDOFF_MS);
  }

  _chooseAI(player) {
    const difficulty = player.difficulty || this.difficulty || 'easy';
    if (difficulty === 'easy') return randomInt(1, MAX_PICK);

    const lastPick = this.lastPickByPlayer.get(player.id);
    const recentRoundPicks = new Set(this.previousRoundPicks.values());
    const recentWinners = new Set(this.winningNumbers.slice(-2));
    const entries = [];

    for (let number = 1; number <= MAX_PICK; number += 1) {
      let weight;
      if (difficulty === 'medium') {
        // Medium favors the top half but still bluffs low now and then.
        weight = number <= 5 ? 0.7 : number <= 12 ? 1.2 : 1.9;
        if (recentRoundPicks.has(number)) weight *= 0.55;
        if (recentWinners.has(number)) weight *= 0.35;
      } else {
        // Hard concentrates on high unique values, dodges recent winners and
        // its own previous pick, and keeps a small unpredictable tail.
        weight = number <= 5 ? 0.25 : number <= 10 ? 0.65 : number <= 15 ? 1.5 : 2.6;
        if (recentRoundPicks.has(number)) weight *= 0.7;
        if (recentWinners.has(number)) weight *= 0.18;
        if (number === Math.max(1, MAX_PICK - 1)) weight *= 1.15;
      }
      if (number === lastPick) weight *= 0.12;
      entries.push({ value: number, weight });
    }

    const picked = weightedPick(entries);
    return Number.isInteger(picked) ? picked : randomInt(1, MAX_PICK);
  }

  // ── SMALL RENDER HELPERS ──────────────────────────────────────────────────

  _playerForTurn(index) {
    const id = this.turnOrder[index];
    return this.getPlayer(id) || this.players[0];
  }

  _renderRoundPips() {
    if (!this._roundPips) return;
    this._roundPips.replaceChildren();
    for (let round = 1; round <= ROUNDS; round += 1) {
      const pip = el('span', 'round-pip');
      if (round < this.round) pip.classList.add('is-done');
      if (round === this.round) pip.classList.add('is-current');
      pip.textContent = String(round);
      this._roundPips.appendChild(pip);
    }
  }
}
