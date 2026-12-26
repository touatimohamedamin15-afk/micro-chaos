/**
 * Math Reflex — speed arithmetic showdown for 2–4 players.
 *
 * Ten equations are shared around the table. On your turn pick the right
 * answer before the 9-second clock empties: correct answers score base 10
 * plus a growing streak bonus, wrong answers (or a timeout) reset the streak.
 * Highest total after ten equations wins; bots trade accuracy for speed by
 * tier.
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

const TOTAL_EQUATIONS = 10;
const TURN_TIME = 9;
const TICK_MS = 100;
const RESOLVE_DELAY = 880;
const BASE_POINTS = 10;
const STREAK_STEP = 2;

const AI_STRATEGY = Object.freeze({
  easy: { thinkMin: 650, thinkMax: 1250, accuracy: 0.56 },
  medium: { thinkMin: 450, thinkMax: 850, accuracy: 0.8 },
  hard: { thinkMin: 280, thinkMax: 540, accuracy: 0.95 },
});

export class MathReflexGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.streaks = new Map();
    this.equationsPlayed = 0;
    this.equation = '';
    this.answer = 0;
    this.options = [];
    this._phase = 'idle';
    this._ended = false;
    this._resolved = false;
    this._timeLeft = TURN_TIME;
    this._timerInterval = -1;
    this._turnToken = 0;
    this._message = '';
    this._shell = null;
    this._barFill = null;
    this._clockLabel = null;
    this._feedback = null;
  }

  onInit() {
    this.scores = new Map(this.players.map((p) => [p.id, 0]));
    this.streaks = new Map(this.players.map((p) => [p.id, 0]));
    this._shell = buildTableShell(this, {
      rootClass: 'math-reflex-game',
      eyebrow: 'ARITHMETIC SPRINT · TEN EQUATIONS',
      subtitle: 'Everyone faces the same ten equations in turn. Be fast, be right, and build a streak for bonus points.',
      pills: [{ label: 'Equation —' }, { label: 'Turn —' }, { label: 'Clock —' }],
      hint: '<strong>Tap</strong> the correct answer button. <strong>Correct</strong> = 10 pts + streak bonus; a miss or timeout resets your streak.',
    });

    this.listen(this._shell.actions, 'click', (event) => {
      const button = event.target.closest?.('[data-option]');
      if (!button || button.disabled) return;
      this._humanAnswer(Number(button.dataset.option));
    });
  }

  onStart() {
    this._phase = 'playing';
    this.equationsPlayed = 0;
    this.beginTurn(this.players[0]);
  }

  onPause() {}
  onResume() {
    this._updateClockUi();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._clearTimer();
    this._shell = null;
    this._barFill = null;
    this._clockLabel = null;
    this._feedback = null;
  }

  // ── TURN FLOW ─────────────────────────────────────────────────────────────

  onTurnStart(player) {
    if (this._ended) return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._clearTimer();
    this._resolved = false;
    this._timeLeft = TURN_TIME;
    this._feedback = null;
    this._generateEquation();
    this._message = player.isAI
      ? `${player.name} is crunching the numbers…`
      : `${player.name}, pick the right answer before the clock runs out.`;
    this._renderRound(player);
    this._startClock(player, token);

    if (player.isAI) {
      const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
      const think = strategy.thinkMin + Math.random() * (strategy.thinkMax - strategy.thinkMin);
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._resolved || this._turnToken !== token) return;
        if (this.activePlayer?.id !== player.id) return;
        const correct = Math.random() <= strategy.accuracy;
        let choice = this.options.indexOf(this.answer);
        if (!correct) {
          const wrong = this.options.map((_, index) => index).filter((index) => index !== choice);
          choice = wrong[Math.floor(Math.random() * wrong.length)];
        }
        this._resolveAnswer(player, choice, token, false);
      }, think);
    }
  }

  _generateEquation() {
    const useMultiply = this.equationsPlayed >= 5 && Math.random() < 0.42;
    let a;
    let b;
    let op;
    let answer;
    if (useMultiply) {
      a = 2 + Math.floor(Math.random() * 8);
      b = 2 + Math.floor(Math.random() * 8);
      op = '×';
      answer = a * b;
    } else {
      op = Math.random() < 0.55 ? '+' : '−';
      a = 3 + Math.floor(Math.random() * 18);
      b = 2 + Math.floor(Math.random() * 17);
      if (op === '−' && b > a) [a, b] = [b, a];
      answer = op === '+' ? a + b : a - b;
    }
    this.equation = `${a} ${op} ${b} = ?`;
    this.answer = answer;

    const options = new Set([answer]);
    let guard = 0;
    while (options.size < 4 && guard < 80) {
      guard += 1;
      const delta = (1 + Math.floor(Math.random() * Math.max(4, Math.min(9, answer + 3)))) * (Math.random() < 0.5 ? -1 : 1);
      const wrong = answer + delta;
      if (wrong < 0 || wrong === answer) continue;
      options.add(wrong);
    }
    while (options.size < 4) options.add(answer + options.size + 3);
    this.options = [...options].sort(() => Math.random() - 0.5);
  }

  _startClock(player, token) {
    this._clearTimer();
    this._updateClockUi();
    this._timerInterval = this.setGameInterval(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._resolved || this._turnToken !== token) return;
      if (this.activePlayer?.id !== player.id) return;
      this._timeLeft = Math.max(0, this._timeLeft - TICK_MS / 1000);
      this._updateClockUi();
      if (this._timeLeft <= 0.0001) {
        this._resolveTimeout(player, token);
      }
    }, TICK_MS);
  }

  _clearTimer() {
    if (this._timerInterval !== -1) {
      this.clearGameInterval(this._timerInterval);
      this._timerInterval = -1;
    }
  }

  _humanAnswer(index) {
    if (this._ended || this._phase !== 'playing' || this._resolved || this.lifecycle !== 'playing') return;
    const player = this.activePlayer;
    if (!player || player.isAI) return;
    const token = this._turnToken;
    this._resolveAnswer(player, index, token, false);
  }

  _resolveTimeout(player, token) {
    if (this._ended || this._resolved || this._turnToken !== token) return;
    this._resolveAnswer(player, -1, token, true);
  }

  _resolveAnswer(player, chosenIndex, token, timedOut) {
    if (this._ended || this._phase !== 'playing' || this._resolved || this._turnToken !== token) return;
    if (this.activePlayer?.id !== player.id) return;
    this._resolved = true;
    this._clearTimer();

    const chosen = timedOut ? null : this.options[chosenIndex];
    const correct = chosen === this.answer;
    if (correct) {
      const nextStreak = (this.streaks.get(player.id) || 0) + 1;
      this.streaks.set(player.id, nextStreak);
      const bonus = (nextStreak - 1) * STREAK_STEP;
      const points = BASE_POINTS + bonus;
      addScore(this, this.scores, player.id, points);
      this._message = `${player.name} nails it! +${points}${bonus > 0 ? ` (streak ×${nextStreak}, +${bonus} bonus)` : ''}`;
    } else {
      this.streaks.set(player.id, 0);
      this._message = timedOut
        ? `Time's up for ${player.name} — streak reset.`
        : `${player.name} missed — streak reset.`;
    }

    this._feedback = {
      chosenIndex: chosenIndex >= 0 ? chosenIndex : null,
      correctIndex: this.options.indexOf(this.answer),
      correct,
      timedOut,
    };
    this._renderResolution(player);
    if (player.isAI) this._updateHud(player);

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing') return;
      this._afterResolution(player, token);
    }, RESOLVE_DELAY);
  }

  _afterResolution(player, token) {
    if (this._ended || this._phase !== 'playing' || this._turnToken !== token) return;
    this.equationsPlayed += 1;
    if (this.equationsPlayed >= TOTAL_EQUATIONS) {
      this._finishMatch();
      return;
    }
    const index = this.players.findIndex((p) => p.id === player.id);
    const next = this.players[(index + 1) % this.players.length];
    this.emitTurnEnd(next);
  }

  _finishMatch() {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._clearTimer();
    const winnerIds = winnerIdsFor(this.players, this.scores);
    const winners = this.players.filter((p) => winnerIds.includes(p.id));
    const topScore = Math.max(...this.players.map((p) => this.scores.get(p.id) || 0));
    const summary = winners.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} split the math crown at ${topScore} pts!`
      : `${winners[0]?.name || 'Winner'} conquered all ten equations with ${topScore} pts!`;
    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: TOTAL_EQUATIONS,
      summary,
      meta: {
        equations: this.equationsPlayed,
        streaks: Object.fromEntries(this.streaks),
      },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _updateHud(player = this.activePlayer) {
    if (!this._shell) return;
    const active = player || this.activePlayer;
    this._shell.setPills(
      `${Math.min(this.equationsPlayed + 1, TOTAL_EQUATIONS)}/${TOTAL_EQUATIONS}`,
      active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : '—',
      `${Math.max(0, this._timeLeft).toFixed(1)}s`,
    );
  }

  _updateClockUi() {
    const ratio = Math.max(0, Math.min(1, this._timeLeft / TURN_TIME));
    if (this._barFill) {
      this._barFill.style.width = `${Math.round(ratio * 100)}%`;
      this._barFill.style.background = ratio <= 0.3 ? '#ff6b6b' : ratio <= 0.6 ? '#ffd23f' : '#35e3c3';
    }
    if (this._clockLabel) {
      this._clockLabel.textContent = `${Math.max(0, this._timeLeft).toFixed(1)}s`;
      this._clockLabel.style.color = ratio <= 0.3 ? '#ff6b6b' : '#fff9ee';
    }
    this._updateHud();
  }

  _renderRound(player) {
    if (!this._shell) return;
    this._shell.setPills(
      `${Math.min(this.equationsPlayed + 1, TOTAL_EQUATIONS)}/${TOTAL_EQUATIONS}`,
      `${player.name}${player.isAI ? ' (bot)' : ''}`,
      `${TURN_TIME.toFixed(1)}s`,
    );

    const panel = make('div', 'table-panel');
    panel.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;';

    const tag = make('div', 'table-status');
    tag.style.color = player.color || '#ffd23f';
    tag.textContent = player.isAI ? `${player.name} is thinking…` : `${player.name}'s equation`;

    const eqBox = make('div', 'social-big');
    eqBox.style.cssText = 'width:100%;padding:18px 10px;border:3px solid #090713;border-radius:16px;background:linear-gradient(160deg,#2d2360,#151030);font-size:clamp(1.7rem,8vw,2.5rem);letter-spacing:0.03em;box-shadow:4px 5px 0 rgba(0,0,0,0.35);';
    eqBox.textContent = this.equation;

    const timerRow = make('div', '');
    timerRow.style.cssText = 'display:flex;align-items:center;gap:9px;width:100%;max-width:420px;';
    const track = make('div', '');
    track.style.cssText = 'flex:1;height:14px;border:2px solid #090713;border-radius:999px;background:#0f0b22;overflow:hidden;';
    this._barFill = make('div', '');
    this._barFill.style.cssText = 'height:100%;width:100%;background:#35e3c3;border-radius:999px;transition:width 0.1s linear,background 0.15s linear;';
    track.appendChild(this._barFill);
    this._clockLabel = make('b', '');
    this._clockLabel.style.cssText = 'min-width:48px;font-size:0.95rem;font-weight:900;color:#fff9ee;text-align:right;';
    this._clockLabel.textContent = `${TURN_TIME.toFixed(1)}s`;
    timerRow.append(track, this._clockLabel);

    const status = make('p', 'table-status');
    status.style.color = '#d6cdea';
    status.textContent = this._message;

    panel.append(tag, eqBox, timerRow, status);
    this._shell.stage.replaceChildren(panel);

    // Answer buttons in the actions strip.
    const grid = make('div', 'option-grid');
    grid.style.maxWidth = '520px';
    const locked = player.isAI || this._resolved;
    this.options.forEach((value, index) => {
      const button = make('button', 'table-btn table-btn--primary math-option');
      button.type = 'button';
      button.dataset.option = String(index);
      button.textContent = String(value);
      button.disabled = locked;
      button.style.fontSize = '1.15rem';
      button.style.minHeight = '52px';
      grid.appendChild(button);
    });

    const streakRow = make('div', 'table-row');
    for (const entry of this.players) {
      const chip = make('span', 'table-chip');
      if (entry.id === player.id) chip.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = entry.color || '#ffd23f';
      chip.append(dot, document.createTextNode(`${entry.name} · ${this.scores.get(entry.id) || 0} pts · streak ${this.streaks.get(entry.id) || 0}`));
      streakRow.appendChild(chip);
    }

    this._shell.actions.replaceChildren(grid, streakRow);
    this._feedback = null;
  }

  _renderResolution(player) {
    if (!this._shell) return;
    this._shell.setPills(
      `${Math.min(this.equationsPlayed + 1, TOTAL_EQUATIONS)}/${TOTAL_EQUATIONS}`,
      `${player.name}${player.isAI ? ' (bot)' : ''}`,
      '—',
    );
    this._updateClockUi();

    const buttons = this._shell.actions.querySelectorAll('[data-option]');
    buttons.forEach((button, index) => {
      button.disabled = true;
      button.classList.remove('table-btn--primary');
      if (index === this._feedback?.correctIndex) {
        button.classList.add('table-btn--teal');
      } else if (index === this._feedback?.chosenIndex) {
        button.classList.add('table-btn--coral');
      } else {
        button.classList.add('table-btn--ghost');
      }
    });

    const status = this._shell.stage.querySelector('.table-status:last-of-type');
    if (status) {
      status.textContent = this._message;
      status.style.color = this._feedback?.correct ? '#35e3c3' : '#ff8b8b';
    }

    const row = this._shell.actions.querySelector('.table-row');
    if (row) {
      row.replaceChildren();
      for (const entry of this.players) {
        const chip = make('span', 'table-chip');
        if (entry.id === player.id) chip.classList.add('is-active');
        const dot = make('span', '', '●');
        dot.style.color = entry.color || '#ffd23f';
        chip.append(dot, document.createTextNode(`${entry.name} · ${this.scores.get(entry.id) || 0} pts · streak ${this.streaks.get(entry.id) || 0}`));
        row.appendChild(chip);
      }
    }
  }
}
