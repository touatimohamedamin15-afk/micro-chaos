/**
 * Crystal Ball — pattern-prediction showdown for 2–4 players.
 *
 * Each round the orb reveals a run of four symbols followed by a hidden next
 * symbol. Set your wager (1–3 crystals), then call what comes next. A correct
 * call banks the stake; a miss loses it (never below zero). Every third
 * correct call in a row adds a +2 exact-reading bonus. Five rounds; highest
 * crystal count wins.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  make,
  addScore,
  tierFor,
  shuffleArray,
  weightedPick,
  winnerIdsFor,
  resultPlayers,
} from './_table.js';

const SYMBOLS = Object.freeze(['🔮', '⭐', '🌙', '🔥']);
const TOTAL_ROUNDS = 5;
const WAGERS = [1, 2, 3];
const BONUS_EVERY = 3;
const BONUS_POINTS = 2;
const RESOLVE_DELAY = 1250;

const AI_STRATEGY = Object.freeze({
  easy: { wagers: [0.62, 0.3, 0.08], accuracy: 0.44, wagerThink: 800, pickThink: 700 },
  medium: { wagers: [0.3, 0.45, 0.25], accuracy: 0.68, wagerThink: 650, pickThink: 560 },
  hard: { wagers: [0.14, 0.32, 0.54], accuracy: 0.9, wagerThink: 520, pickThink: 440 },
});

export class CrystalBallGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.streaks = new Map();
    this.round = 1;
    this.puzzle = { visible: [], answer: SYMBOLS[0] };
    this._phase = 'idle';
    this._wager = 0;
    this._chosen = '';
    this._resolved = false;
    this._reveal = false;
    this._correct = false;
    this._message = '';
    this._turnToken = 0;
    this._ended = false;
    this._shell = null;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.streaks = new Map(this.players.map((p) => [p.id, 0]));
    this._shell = buildTableShell(this, {
      rootClass: 'crystal-ball-game',
      eyebrow: 'CRYSTAL ORB · PATTERN WAGERS',
      subtitle: 'Read the run of symbols, set your wager, then call what the crystal reveals next. Five rounds decide the seer.',
      pills: [{ label: 'Round —' }, { label: 'Turn —' }, { label: 'Wager —' }],
      hint: '<strong>Tap</strong> a wager, then tap the symbol you think comes next. Correct calls bank the stake; misses lose it. Three correct calls in a row earn a +2 bonus.',
    });
    this.listen(this._shell.stage, 'click', (event) => {
      const wagerBtn = event.target.closest?.('[data-wager]');
      if (wagerBtn && !wagerBtn.disabled) {
        this._pickWager(Number(wagerBtn.dataset.wager));
        return;
      }
      const symbolBtn = event.target.closest?.('[data-symbol]');
      if (symbolBtn && !symbolBtn.disabled) {
        this._pickSymbol(symbolBtn.dataset.symbol);
      }
    });
    this._render();
  }

  onStart() {
    this._phase = 'playing';
    this.beginTurn(this.players[0]);
  }

  onPause() {}

  onResume() {
    this._render();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    this._shell = null;
    this.puzzle = { visible: [], answer: SYMBOLS[0] };
  }

  // ── TURN FLOW ─────────────────────────────────────────────────────────────

  onTurnStart(player) {
    if (this._ended) return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._wager = 0;
    this._chosen = '';
    this._resolved = false;
    this._reveal = false;
    this._correct = false;
    this.puzzle = this._buildPuzzle();
    this._message = player.isAI
      ? `${player.name} gazes into the crystal…`
      : `${player.name}, set your wager for the next reveal.`;
    this._render();

    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id) return;
        const wager = weightedPick(WAGERS, (value) => strategy.wagers[WAGERS.indexOf(value)]);
        this._wager = wager;
        this._message = `${player.name} wagers ${wager} and focuses…`;
        this._render();
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
          if (this.activePlayer?.id !== player.id || this._resolved) return;
          const hit = Math.random() <= strategy.accuracy;
          let choice = this.puzzle.answer;
          if (!hit) {
            const wrong = SYMBOLS.filter((symbol) => symbol !== this.puzzle.answer);
            choice = wrong[Math.floor(Math.random() * wrong.length)];
          }
          this._resolve(player, choice, token);
        }, strategy.pickThink);
      }, strategy.wagerThink);
    }
  }

  _buildPuzzle() {
    const cycleLength = Math.random() < 0.55 ? 2 : 3;
    const pool = shuffleArray(SYMBOLS);
    const cycle = pool.slice(0, cycleLength);
    const offset = Math.floor(Math.random() * cycleLength);
    const visible = [];
    for (let i = 0; i < 4; i += 1) {
      visible.push(cycle[(offset + i) % cycleLength]);
    }
    const answer = cycle[(offset + 4) % cycleLength];
    return { visible, answer };
  }

  _pickWager(value) {
    if (this._ended || this._phase !== 'playing' || this._resolved || this._wager > 0) return;
    const player = this.activePlayer;
    if (!player || player.isAI || this.lifecycle !== 'playing') return;
    if (!WAGERS.includes(value)) return;
    this._wager = value;
    this._message = `Wager ${value} locked. Now choose the next symbol.`;
    this._render();
  }

  _pickSymbol(symbol) {
    if (this._ended || this._phase !== 'playing' || this._resolved) return;
    if (this._wager <= 0) return;
    const player = this.activePlayer;
    if (!player || player.isAI || this.lifecycle !== 'playing') return;
    if (!SYMBOLS.includes(symbol)) return;
    this._resolve(player, symbol, this._turnToken);
  }

  _resolve(player, chosen, token) {
    if (this._ended || this._phase !== 'playing' || this._resolved || this._turnToken !== token) return;
    if (this.activePlayer?.id !== player.id) return;
    this._resolved = true;
    this._reveal = true;
    this._chosen = chosen;
    const stake = Math.max(1, this._wager);
    const correct = chosen === this.puzzle.answer;
    this._correct = correct;

    if (correct) {
      let points = stake;
      const nextStreak = (this.streaks.get(player.id) || 0) + 1;
      this.streaks.set(player.id, nextStreak);
      let bonusText = '';
      if (nextStreak % BONUS_EVERY === 0) {
        points += BONUS_POINTS;
        bonusText = ` Exact-reading bonus +${BONUS_POINTS}!`;
      }
      addScore(this, this.scores, player.id, points);
      this._message = `${player.name} called ${chosen}! +${points} crystals.${bonusText}`;
    } else {
      this.streaks.set(player.id, 0);
      const current = this.scores.get(player.id) || 0;
      const next = Math.max(0, current - stake);
      this.scores.set(player.id, next);
      this.emitScoreUpdate(player.id, next);
      this._message = `${player.name} called ${chosen}, but the orb showed ${this.puzzle.answer}. −${stake} crystals.`;
    }
    this._render();

    this.setGameTimeout(() => {
      if (this._ended || this._phase !== 'playing' || this._turnToken !== token) return;
      if (this.lifecycle !== 'playing') return;
      this._advanceTurn(player);
    }, RESOLVE_DELAY);
  }

  _advanceTurn(fromPlayer) {
    if (this._ended || this._phase !== 'playing') return;
    const index = this.players.findIndex((p) => p.id === fromPlayer.id);
    if (index === -1) return;
    const nextIndex = (index + 1) % this.players.length;
    if (nextIndex === 0) {
      this.round += 1;
      if (this.round > TOTAL_ROUNDS) {
        this._finishMatch();
        return;
      }
    }
    const next = this.players[nextIndex];
    this.emitTurnEnd(next);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    const winnerIds = winnerIdsFor(this.players, this.scores);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const topScore = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const summary = winners.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} share the crystal vision at ${topScore} crystals.`
      : `${winners[0]?.name || 'Winner'} read the orb perfectly and banked ${topScore} crystals!`;
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: TOTAL_ROUNDS,
      summary,
      meta: { scores: Object.fromEntries(this.scores) },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _render() {
    if (!this._shell) return;
    const active = this.activePlayer;
    this._shell.setPills(
      `${Math.min(this.round, TOTAL_ROUNDS)}/${TOTAL_ROUNDS}`,
      active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : '—',
      this._wager > 0 ? `${this._wager} 💎` : 'Not set',
    );

    const panel = make('div', 'crystal-panel');

    const orb = make('div', 'crystal-orb', this._reveal ? this.puzzle.answer : '🔮');
    orb.setAttribute('aria-hidden', 'true');

    const sequence = make('div', 'crystal-sequence');
    for (const symbol of this.puzzle.visible) {
      const token = make('span', 'crystal-token', symbol);
      sequence.appendChild(token);
    }
    const nextSlot = make('span', 'crystal-token', this._reveal ? this.puzzle.answer : '?');
    nextSlot.classList.add(this._reveal ? 'is-next' : 'is-empty');
    nextSlot.setAttribute('aria-label', this._reveal ? `The next symbol was ${this.puzzle.answer}` : 'Hidden next symbol');
    sequence.appendChild(nextSlot);
    sequence.setAttribute('aria-label', 'Crystal pattern sequence');

    const prompt = make('p', 'crystal-prompt', this._message);
    prompt.setAttribute('aria-live', 'polite');

    // Wager row
    const wagerRow = make('div', 'crystal-wager-row');
    const canWager = Boolean(active && !active.isAI && !this._resolved && this._wager === 0 && this._phase === 'playing');
    WAGERS.forEach((value) => {
      const btn = make('button', 'table-btn table-btn--violet', `Wager ${value} 💎`);
      btn.type = 'button';
      btn.dataset.wager = String(value);
      btn.disabled = !canWager;
      if (this._wager === value) btn.classList.add('is-selected');
      btn.setAttribute('aria-label', `Wager ${value} crystals`);
      wagerRow.appendChild(btn);
    });

    // Symbol row
    const symbolRow = make('div', 'crystal-symbol-row');
    const canPick = Boolean(active && !active.isAI && !this._resolved && this._wager > 0 && this._phase === 'playing');
    SYMBOLS.forEach((symbol) => {
      const btn = make('button', 'table-btn', symbol);
      btn.type = 'button';
      btn.dataset.symbol = symbol;
      btn.disabled = !canPick;
      if (!canPick && this._reveal && symbol === this.puzzle.answer) {
        btn.classList.add('table-btn--teal');
      } else if (this._resolved && symbol === this._chosen && !this._correct) {
        btn.classList.add('table-btn--coral');
      } else if (this._wager > 0) {
        btn.classList.add('table-btn--primary');
      }
      btn.setAttribute('aria-label', `Predict ${symbol}`);
      symbolRow.appendChild(btn);
    });

    // Score chips
    const meta = make('div', 'crystal-meta');
    for (const player of this.players) {
      const chip = make('span', 'table-chip');
      if (active?.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      chip.append(
        dot,
        document.createTextNode(`${player.name} · ${this.scores.get(player.id) || 0} 💎 · streak ${this.streaks.get(player.id) || 0}`),
      );
      meta.appendChild(chip);
    }

    panel.append(orb, sequence, prompt, wagerRow, symbolRow, meta);
    this._shell.stage.replaceChildren(panel);

    if (this._phase === 'over') {
      this._shell.setLog('The crystal dims. Match complete.');
    } else if (this._resolved) {
      this._shell.setLog(this._correct ? 'Correct call — stake banked.' : 'Missed call — stake lost.');
    } else if (active?.isAI) {
      this._shell.setLog(`${active.name} is reading the pattern…`);
    } else {
      this._shell.setLog('Set a wager, then call the next symbol in the pattern.');
    }
  }
}
