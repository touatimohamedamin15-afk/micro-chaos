/**
 * Shared DOM + scoring helpers for turn-based table and social games.
 * No timers or listeners are created here; games must register events
 * through BaseMiniGame helpers so destroy() can always clean up.
 */

export function make(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '' && text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

export function clearNode(node) {
  if (node) node.replaceChildren();
}

export function shuffleArray(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function pickRandom(items) {
  if (!items.length) return null;
  return items[Math.floor(Math.random() * items.length)];
}

export function weightedPick(items, weightOf) {
  if (!items.length) return null;
  let total = 0;
  for (const item of items) total += Math.max(0, weightOf(item));
  if (total <= 0) return pickRandom(items);
  let roll = Math.random() * total;
  for (const item of items) {
    roll -= Math.max(0, weightOf(item));
    if (roll <= 0) return item;
  }
  return items[items.length - 1];
}

export function rollDie(sides = 6) {
  return 1 + Math.floor(Math.random() * sides);
}

export function winnerIdsFor(players, scores, { allowZero = true } = {}) {
  const values = players.map((player) => scores.get(player.id) || 0);
  const top = Math.max(...values);
  if (!allowZero && top <= 0) return [];
  return players.filter((player) => (scores.get(player.id) || 0) === top).map((player) => player.id);
}

export function resultPlayers(players, scores) {
  return players.map((player) => ({ id: player.id, score: Number(scores.get(player.id) || 0) }));
}

export function addScore(game, scores, playerId, points) {
  const next = (scores.get(playerId) || 0) + points;
  scores.set(playerId, next);
  game.emitScoreUpdate(playerId, next);
  return next;
}

export function playerLabel(player) {
  return player.isAI ? `${player.name} (${String(player.difficulty || 'easy').toUpperCase()} bot)` : player.name;
}

/**
 * Build the standard dark arcade game surface for DOM-based games.
 * Returns the section root and a map of named live HUD pills.
 */
export function buildTableShell(game, {
  rootClass = '',
  eyebrow,
  subtitle,
  pills = [],
  hint = '',
  stageClass = '',
  stageExtra = '',
}) {
  const pillMarkup = pills
    .map((pill, index) => `<span class="arcade-pill${pill.live ? ' arcade-pill--live' : ''}"><b data-table-pill="${index}">${pill.label || ''}</b></span>`)
    .join('');
  const root = make('section', `arcade-game table-game ${rootClass}`.trim());
  root.innerHTML = `
    <header class="arcade-top">
      <div class="arcade-top-copy">
        <span class="arcade-eyebrow">${eyebrow}</span>
        <p class="arcade-subtitle">${subtitle}</p>
      </div>
      <div class="arcade-pills">${pillMarkup}</div>
    </header>
    <div class="table-panel ${stageClass}" data-table-stage></div>
    ${stageExtra}
    <div class="table-actions" data-table-actions></div>
    <p class="table-log" data-table-log aria-live="polite"></p>
    ${hint ? `<p class="arcade-legend arcade-legend--solo">${hint}</p>` : ''}
  `;
  game.container.replaceChildren(root);
  const pillEls = pills.map((_, index) => root.querySelector(`[data-table-pill="${index}"]`));
  return {
    root,
    stage: root.querySelector('[data-table-stage]'),
    actions: root.querySelector('[data-table-actions]'),
    log: root.querySelector('[data-table-log]'),
    pillEls,
    setPills(...values) {
      values.forEach((value, index) => {
        if (pillEls[index]) pillEls[index].textContent = String(value ?? '');
      });
    },
    setLog(text) {
      if (this.log) this.log.textContent = text || '';
    },
  };
}

/** A color-accented, thumb-sized button wired with the tracked listener helper. */
export function makeButton(game, label, className, onClick, { disabled = false, title = '' } = {}) {
  const button = make('button', `table-btn ${className}`.trim(), label);
  button.type = 'button';
  if (disabled) button.disabled = true;
  if (title) button.title = title;
  if (onClick) {
    game.listen(button, 'click', (event) => {
      event.preventDefault();
      if (button.disabled) return;
      onClick(event);
    });
  }
  return button;
}

/** Team split used by 2v2 games: seats 0+2 vs 1+3 for four, 0 vs 1 for two. */
export function teamIndexFor(seatIndex, totalPlayers) {
  if (totalPlayers === 4) return seatIndex % 2;
  if (totalPlayers === 3) return seatIndex === 2 ? 0 : seatIndex;
  return seatIndex % 2;
}

/**
 * Shared ring of three-tier AI values. Each game defines its own explicit
 * AI_STRATEGY object and only uses this helper to pick the active tier.
 */
export function tierFor(aiStrategy, player, fallbackDifficulty = 'easy') {
  const key = player?.difficulty || fallbackDifficulty || 'easy';
  return aiStrategy[key] || aiStrategy.easy;
}
