/**
 * Pure-ish DOM builders for AppUI. Keeping markup construction here makes the
 * UI controller easier to read and gives future screens reusable pieces.
 * All user-entered strings are inserted with textContent (never innerHTML).
 */
import { el, clear, initials } from '../utils/dom.js';
import { GAME_CATEGORIES } from '../data/gameCatalog.js';

export const MODE_COPY = Object.freeze({
  ai: { label: 'VS AI', short: 'VS AI', icon: '🤖' },
  pass: { label: 'PASS & PLAY', short: 'Pass & Play', icon: '📱' },
  mix: { label: 'MIX MODE', short: 'Mix Mode', icon: '🎭' },
});

const setupColors = ['#ffd23f', '#ff6b6b', '#35e3c3', '#9b8cff', '#ff9f43', '#6ee7ff'];

export function modeBadgeText(session) {
  const mode = MODE_COPY[session.mode] || MODE_COPY.pass;
  if (session.mode === 'pass') return mode.label;
  const difficulty = String(session.difficulty || 'easy');
  return `${mode.label} · ${difficulty.charAt(0).toUpperCase()}${difficulty.slice(1)} bots`;
}

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function playerCountLabel(definition) {
  return definition.minPlayers === definition.maxPlayers
    ? `${definition.minPlayers} players`
    : `${definition.minPlayers}–${definition.maxPlayers} players`;
}

export function seatColor(index) {
  return setupColors[index % setupColors.length];
}

/** Game card used in the home catalog. */
export function buildGameCard(definition, meta) {
  const ready = definition.status === 'ready';
  const card = el('button', `game-card${ready ? ' is-ready' : ''}`);
  card.type = 'button';
  card.dataset.gameId = definition.id;
  card.dataset.category = definition.category;
  card.dataset.status = definition.status;
  card.setAttribute(
    'aria-label',
    `${definition.title}. ${meta.label}. ${playerCountLabel(definition)}. ${ready ? 'Play now' : 'Coming soon'}.`,
  );

  const top = el('span', 'game-card-top');
  const icon = el('span', 'game-card-icon', definition.icon);
  icon.setAttribute('aria-hidden', 'true');
  const status = el('span', 'game-card-status', ready ? 'PLAY NOW' : 'SOON');
  top.append(icon, status);

  const category = el('span', 'game-card-cat', `${meta.icon} ${meta.shortLabel}`);
  const title = el('span', 'game-card-title', definition.title);
  const tagline = el('span', 'game-card-tagline', definition.tagline || definition.description);

  const foot = el('span', 'game-card-foot');
  const seats = el('span', 'game-card-meta', `👥 ${definition.minPlayers === definition.maxPlayers
    ? definition.minPlayers
    : `${definition.minPlayers}–${definition.maxPlayers}`}`);
  const minutes = el('span', 'game-card-meta', `⏱ ${definition.estimatedMinutes} min`);
  foot.append(seats, minutes);

  card.append(top, category, title, tagline, foot);
  return card;
}

/** One filter chip. */
export function buildFilterChip(id, label, icon, count, active) {
  const button = el('button', `filter-chip${active ? ' is-active' : ''}`);
  button.type = 'button';
  button.dataset.filter = id;
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-selected', String(active));

  const glyph = el('span', 'filter-icon', icon);
  glyph.setAttribute('aria-hidden', 'true');
  const text = el('span', 'filter-label', label);
  const badge = el('span', 'filter-count', String(count));
  button.append(glyph, text, badge);
  return button;
}

/** Render the horizontal player/score rail. Preserves scroll on updates. */
export function renderScoreboard(container, { players, activePlayerId, bumpId = null, mode = 'pass' }) {
  const scrollLeft = container.scrollLeft;
  const fragment = document.createDocumentFragment();

  for (const player of players) {
    const active = player.id === activePlayerId;
    const chip = el('div', 'score-chip');
    chip.setAttribute('role', 'listitem');
    chip.dataset.playerId = player.id;
    chip.style.setProperty('--player-color', player.color || '#ffd23f');
    if (active) chip.classList.add('is-active');
    if (player.isAI) chip.classList.add('is-ai');
    if (bumpId === player.id) chip.classList.add('is-bump');
    const score = Number.isFinite(player.score) ? player.score : 0;
    chip.setAttribute(
      'aria-label',
      `${player.name}, ${player.isAI ? 'AI bot' : 'human'}, ${score} points${active ? ', active turn' : ''}`,
    );

    const avatar = el('span', 'score-avatar', player.avatar || initials(player.name));
    avatar.setAttribute('aria-hidden', 'true');

    const info = el('span', 'score-info');
    const nameLine = el('span', 'score-name-line');
    nameLine.append(el('span', 'score-name', player.name));
    if (player.isAI) {
      const aiTag = el('span', 'ai-tag', 'AI');
      nameLine.append(aiTag);
    }

    let metaText;
    if (player.isAI) {
      metaText = `BOT · ${String(player.difficulty || 'easy').toUpperCase()}`;
    } else {
      metaText = mode === 'ai' ? 'YOU · HUMAN' : 'HUMAN';
    }
    const meta = el('span', 'score-meta', metaText);
    info.append(nameLine, meta);

    const value = el('span', 'score-value', String(score));
    if (active) {
      const flag = el('span', 'score-turn-flag', 'TURN');
      chip.append(flag);
    }
    chip.append(avatar, info, value);
    fragment.append(chip);
  }

  clear(container);
  container.append(fragment);
  container.scrollLeft = scrollLeft;
}

/** Build the setup roster row for a human seat. */
export function buildHumanRosterRow(index, name, totalRows) {
  const row = el('div', 'roster-row roster-row--human');
  row.dataset.rosterIndex = String(index);
  const color = seatColor(index);

  const avatar = el('span', 'roster-avatar', name.trim() ? initials(name) : '?');
  avatar.dataset.avatarIndex = String(index);
  avatar.style.setProperty('--seat-color', color);
  avatar.setAttribute('aria-hidden', 'true');

  const label = el('label', 'roster-field');
  const caption = el('span', 'roster-caption', `Seat ${index + 1} · Human`);
  const input = el('input', 'roster-input');
  input.type = 'text';
  input.maxLength = 14;
  input.value = name;
  input.placeholder = index === 0 ? 'Your name' : `Player ${index + 1}`;
  input.dataset.nameIndex = String(index);
  input.autocomplete = 'off';
  input.autocapitalize = 'words';
  input.spellcheck = false;
  input.setAttribute('aria-label', `Name for human seat ${index + 1}`);
  label.append(caption, input);

  row.append(avatar, label);
  return row;
}

/** Build a read-only seat card for a bot. */
export function buildBotRosterRow(seatIndex, difficultyLabel) {
  const row = el('div', 'roster-row roster-row--bot');
  const avatar = el('span', 'roster-avatar roster-avatar--bot', 'AI');
  avatar.setAttribute('aria-hidden', 'true');
  avatar.style.setProperty('--seat-color', seatColor(seatIndex - 1));

  const copy = el('div', 'roster-bot-copy');
  copy.append(
    el('span', 'roster-caption', `Seat ${seatIndex} · Bot`),
    el('span', 'roster-bot-name', 'Auto-named rival'),
  );
  const tag = el('span', 'roster-bot-tag', difficultyLabel);
  row.append(avatar, copy, tag);
  return row;
}

/** Winner announcement copy. */
export function buildResultCopy(result, definition) {
  const winners = (result.winnerIds || [])
    .map((id) => result.players.find((player) => player.id === id))
    .filter(Boolean);
  const names = winners.map((winner) => winner.name);
  const gameTitle = result.gameTitle || definition?.title || 'the game';
  const fallbackSummary = result.summary || `${gameTitle} is in the books.`;

  if (winners.length === 0) {
    return {
      kicker: 'NO CONTEST',
      icon: '🫥',
      headline: 'Nobody cracked it.',
      sub: result.summary || 'No winner this round — run it back?',
    };
  }
  if (winners.length === 1) {
    const winner = winners[0];
    const isYou = !winner.isAI && winner.name.trim().toLocaleLowerCase() === 'you';
    return {
      kicker: winner.isAI ? 'BOT VICTORY' : 'WINNER',
      icon: winner.isAI ? '🤖' : '🏆',
      headline: winner.isAI
        ? `${winner.name} takes it.`
        : isYou
          ? 'You win!'
          : `${winner.name} wins!`,
      sub: fallbackSummary,
    };
  }
  return {
    kicker: 'SHARED VICTORY',
    icon: '🤝',
    headline: winners.length === 2 ? `${names[0]} & ${names[1]} share it.` : 'Dead heat at the top.',
    sub: result.summary || `${names.join(', ')} finish level on ${winners[0].score} points.`,
  };
}

/** Final standings inside the result overlay. */
export function renderResultRoster(container, result) {
  clear(container);
  const winnerIds = new Set(result.winnerIds || []);
  for (const player of result.players) {
    const won = winnerIds.has(player.id);
    const row = el('div', `result-row${won ? ' is-winner' : ''}${player.isAI ? ' is-ai' : ''}`);
    row.setAttribute('role', 'listitem');
    row.style.setProperty('--player-color', player.color || '#ffd23f');

    const rank = el('span', 'result-rank', String(player.rank || '–'));
    const avatar = el('span', 'result-avatar', player.avatar || initials(player.name));
    avatar.setAttribute('aria-hidden', 'true');

    const main = el('span', 'result-player-main');
    const nameLine = el('span', 'result-name-line');
    nameLine.append(el('span', 'result-name', player.name));
    if (player.isAI) nameLine.append(el('span', 'ai-tag', 'AI'));
    if (won) nameLine.append(el('span', 'winner-tag', 'WINNER'));
    const meta = el(
      'span',
      'result-player-meta',
      player.isAI
        ? `Bot · ${String(player.difficulty || result.difficulty || 'easy').toUpperCase()}`
        : 'Human',
    );
    main.append(nameLine, meta);

    const score = el('span', 'result-score');
    score.append(el('strong', '', String(player.score)), el('small', '', 'PTS'));
    row.append(rank, avatar, main, score);
    container.append(row);
  }
}

/** Expandable match receipts under the result roster. */
export function renderResultReceipts(container, result) {
  clear(container);
  const players = result.players || [];
  const humans = players.filter((player) => !player.isAI).length;
  const bots = players.length - humans;
  const mode = MODE_COPY[result.mode]?.short || 'Game';
  const modeLine = bots > 0 && result.mode !== 'pass'
    ? `${mode} · ${String(result.difficulty || 'easy').replace(/^./, (c) => c.toUpperCase())} bots`
    : mode;

  const rows = [
    ['Mode', modeLine],
    ['Table', `${humans} human${humans === 1 ? '' : 's'} · ${bots} bot${bots === 1 ? '' : 's'}`],
    ['Rounds', result.rounds ? String(result.rounds) : '—'],
    ['Match time', formatDuration(result.durationMs)],
  ];

  const winningNumbers = result.meta?.winningNumbers;
  if (Array.isArray(winningNumbers)) {
    rows.push([
      'Winning picks',
      winningNumbers.length ? winningNumbers.join(' · ') : 'None — all picks were shared',
    ]);
  }

  for (const [label, value] of rows) {
    const row = el('div', 'receipt-row');
    row.append(el('span', 'receipt-label', label), el('strong', 'receipt-value', value));
    container.append(row);
  }
}

/** Full stats modal body. */
export function renderStats(container, { summary, allStats, registry }) {
  clear(container);

  const overview = el('div', 'stats-overview');
  const cards = [
    ['🎮', summary.plays, 'Games played'],
    ['🏆', summary.humanWins, 'Human wins'],
    ['🤖', summary.aiWins, 'Bot wins'],
    ['🤝', summary.draws, 'No-winner rounds'],
  ];
  for (const [icon, value, label] of cards) {
    const card = el('div', 'stat-card');
    const glyph = el('span', 'stat-card-icon', icon);
    glyph.setAttribute('aria-hidden', 'true');
    card.append(glyph, el('strong', 'stat-card-value', String(value)), el('span', 'stat-card-label', label));
    overview.append(card);
  }
  container.append(overview);

  const played = Object.entries(allStats)
    .filter(([, stats]) => stats.plays > 0)
    .sort((a, b) => (b[1].lastPlayed || 0) - (a[1].lastPlayed || 0));

  if (played.length === 0) {
    const featured = registry.getReady()[0];
    const empty = el('div', 'stats-empty');
    empty.append(
      el('span', 'stats-empty-icon', '🎲'),
      el('h3', '', 'No records yet.'),
      el('p', '', 'Finish a match and your wins, best scores, and rivalries will show up here.'),
    );
    if (featured) {
      const button = el('button', 'btn btn-primary', `Play ${featured.title}`);
      button.type = 'button';
      button.dataset.statsPlay = featured.id;
      empty.append(button);
    }
    container.append(empty);
  } else {
    const sectionHead = el('div', 'stats-section-head');
    sectionHead.append(el('h3', '', 'By game'), el('span', '', `${played.length} in rotation`));
    container.append(sectionHead);

    const list = el('div', 'stats-games');
    for (const [gameId, stats] of played) {
      const definition = registry.get(gameId);
      const row = el('article', 'stat-game');
      const icon = el('span', 'stat-game-icon', definition?.icon || '🎮');
      icon.setAttribute('aria-hidden', 'true');

      const main = el('div', 'stat-game-main');
      main.append(el('strong', 'stat-game-title', definition?.title || gameId));
      const bits = [
        `${stats.plays} play${stats.plays === 1 ? '' : 's'}`,
        `${stats.humanWins} human win${stats.humanWins === 1 ? '' : 's'}`,
        `${stats.aiWins} bot win${stats.aiWins === 1 ? '' : 's'}`,
      ];
      if (stats.draws > 0) bits.push(`${stats.draws} draw${stats.draws === 1 ? '' : 's'}`);
      main.append(el('span', 'stat-game-meta', bits.join(' · ')));

      const best = el('div', 'stat-game-best');
      best.append(el('span', 'stat-best-label', 'Human best'));
      if (Number.isFinite(stats.bestHumanScore) && stats.bestHumanScore !== null) {
        best.append(
          el('strong', 'stat-best-value', `${stats.bestHumanScore} pts`),
          el('span', 'stat-best-player', stats.bestPlayer || '—'),
        );
      } else {
        best.append(el('strong', 'stat-best-value', '—'));
      }

      row.append(icon, main, best);
      list.append(row);
    }
    container.append(list);
  }

  if (summary.recentPlayers.length > 0) {
    const regulars = el('div', 'stats-regulars');
    regulars.append(el('h3', '', 'Recent players'));
    const chips = el('div', 'player-chips');
    for (const name of summary.recentPlayers) {
      const chip = el('span', 'player-chip');
      const avatar = el('span', 'player-chip-avatar', initials(name));
      avatar.setAttribute('aria-hidden', 'true');
      chip.append(avatar, el('span', '', name));
      chips.append(chip);
    }
    regulars.append(chips);
    container.append(regulars);
  }

  container.append(el('p', 'stats-footnote', 'Records and names are stored only on this device.'));
}

/** Help modal body: sections = [{ heading, body?, items? }]. */
export function renderHelp(container, sections) {
  clear(container);
  for (const section of sections) {
    const block = el('section', 'help-block');
    block.append(el('h3', '', section.heading));
    if (section.body) block.append(el('p', '', section.body));
    if (Array.isArray(section.items) && section.items.length > 0) {
      const list = el('ul', 'help-list');
      for (const item of section.items) list.append(el('li', '', item));
      block.append(list);
    }
    container.append(block);
  }
}

export { GAME_CATEGORIES };
