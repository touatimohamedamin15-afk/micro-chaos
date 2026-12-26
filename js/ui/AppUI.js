/**
 * AppUI — DOM controller for the hub shell, catalog, setup flow, overlays and
 * HUD. It owns no game state: navigation and lifecycle actions are forwarded
 * to GameManager, which is attached with connect(manager) after construction.
 */
import { clamp, clear, initials } from '../utils/dom.js';
import { GAME_CATEGORIES } from '../data/gameCatalog.js';
import {
  MODE_COPY,
  modeBadgeText,
  playerCountLabel,
  buildGameCard,
  buildFilterChip,
  renderScoreboard,
  buildHumanRosterRow,
  buildBotRosterRow,
  buildResultCopy,
  renderResultRoster,
  renderResultReceipts,
  renderStats,
  renderHelp,
} from './renderers.js';

const MODE_HINTS = {
  ai: 'Solo run: you take one seat against bots filling the rest. Pick a difficulty below.',
  pass: 'All seats are human. Share one phone and take turns — hidden-info games add a privacy curtain.',
  mix: 'Friends plus bots at the same table. Humans take the first seats; bots fill the remaining ones.',
};

const DIFFICULTY = {
  easy: {
    label: 'Easy',
    hint: 'Relaxed bots. Great for learning the rules and enjoying the banter.',
  },
  medium: {
    label: 'Medium',
    hint: 'Balanced bots. They punish obvious patterns but still leave the door open.',
  },
  hard: {
    label: 'Hard',
    hint: 'Ruthless bots. They read patterns, avoid repeats, and rarely blunder.',
  },
};

const ID_MAP = {
  app: 'app',
  homeScreen: 'homeScreen',
  gameScreen: 'gameScreen',
  brandLink: 'brandLink',
  soundToggle: 'soundToggle',
  statsBtn: 'statsBtn',
  heroPlayBtn: 'heroPlayBtn',
  heroPlayLabel: 'heroPlayLabel',
  howItWorksBtn: 'howItWorksBtn',
  catalog: 'catalog',
  filterBar: 'filterBar',
  gameGrid: 'gameGrid',
  emptyState: 'emptyState',
  catalogCount: 'catalogCount',
  pauseBtn: 'pauseBtn',
  gameHelpBtn: 'gameHelpBtn',
  gameCategoryBadge: 'gameCategoryBadge',
  gameTitle: 'gameTitle',
  modeBadge: 'modeBadge',
  turnIndicator: 'turnIndicator',
  scoreboard: 'scoreboard',
  gameMount: 'gameMount',
  setupModal: 'setupModal',
  setupIcon: 'setupIcon',
  setupCategory: 'setupCategory',
  setupGameTitle: 'setupGameTitle',
  setupTagline: 'setupTagline',
  setupCloseBtn: 'setupCloseBtn',
  setupForm: 'setupForm',
  modeTabs: 'modeTabs',
  modeHint: 'modeHint',
  totalMinus: 'totalMinus',
  totalPlus: 'totalPlus',
  totalOut: 'totalOut',
  totalHint: 'totalHint',
  mixHumanRow: 'mixHumanRow',
  mixHint: 'mixHint',
  humanMinus: 'humanMinus',
  humanPlus: 'humanPlus',
  humanOut: 'humanOut',
  rosterList: 'rosterList',
  setupError: 'setupError',
  difficultySection: 'difficultySection',
  difficultySeg: 'difficultySeg',
  difficultyHint: 'difficultyHint',
  privacyNote: 'privacyNote',
  setupCancelBtn: 'setupCancelBtn',
  setupStartBtn: 'setupStartBtn',
  setupStartLabel: 'setupStartLabel',
  pauseModal: 'pauseModal',
  pauseGameName: 'pauseGameName',
  pauseModeLine: 'pauseModeLine',
  pauseResumeBtn: 'pauseResumeBtn',
  pauseHowBtn: 'pauseHowBtn',
  pauseQuitBtn: 'pauseQuitBtn',
  resultModal: 'resultModal',
  resultKicker: 'resultKicker',
  resultIcon: 'resultIcon',
  resultHeadline: 'resultHeadline',
  resultSub: 'resultSub',
  newHighScore: 'newHighScore',
  resultRoster: 'resultRoster',
  resultReceipts: 'resultReceipts',
  rematchBtn: 'rematchBtn',
  nextGameBtn: 'nextGameBtn',
  resultHomeBtn: 'resultHomeBtn',
  statsModal: 'statsModal',
  statsCloseBtn: 'statsCloseBtn',
  statsContent: 'statsContent',
  helpModal: 'helpModal',
  helpKicker: 'helpKicker',
  helpTitle: 'helpTitle',
  helpContent: 'helpContent',
  helpCloseBtn: 'helpCloseBtn',
  helpDoneBtn: 'helpDoneBtn',
  privacyCurtain: 'privacyCurtain',
  toast: 'toast',
  toastIcon: 'toastIcon',
  toastMessage: 'toastMessage',
};

export class AppUI {
  constructor({ registry, storage, sound }) {
    this.registry = registry;
    this.storage = storage;
    this.sound = sound;
    this.manager = null;

    /** Filter currently selected on HOME. */
    this.filter = 'all';
    /** @type {null | object} Transient setup form state. */
    this._setup = null;
    /** @type {null | Array<{id:string,name:string}>} */
    this._featured = null;

    this._homeScrollY = 0;
    this._restoreHomeScroll = false;
    this._toastTimer = null;
    this._setupShakeTimer = null;
    this._helpReturnFocus = null;
    this._statsReturnFocus = null;

    for (const [property, id] of Object.entries(ID_MAP)) {
      this[property] = document.getElementById(id);
      if (!this[property]) throw new Error(`[AppUI] Missing DOM element #${id}`);
    }
    this.setupSheet = this.setupModal.querySelector('.setup-sheet');
    this.resultCard = this.resultModal.querySelector('.result-card');
    this.resultDetails = this.resultModal.querySelector('.result-receipts');

    this._bindGlobalEvents();
    this._bindSetupEvents();

    this._renderAudioButton();
    this._renderHero();
    this._renderFilters();
    this._renderCatalog();
  }

  /** Attach the state machine after both objects exist. */
  connect(manager) {
    this.manager = manager;
    if (manager.state === 'HOME') this.showHome();
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PUBLIC METHODS CALLED BY GAMEMANAGER
  // ══════════════════════════════════════════════════════════════════════════

  showHome({ scrollToCatalog = false } = {}) {
    this.homeScreen.hidden = false;
    this.gameScreen.hidden = true;
    this.setupModal.hidden = true;
    this.pauseModal.hidden = true;
    this.resultModal.hidden = true;
    this.statsModal.hidden = true;
    this.helpModal.hidden = true;
    this._setup = null;
    this._syncBodyLock();

    document.title = 'Micro Chaos — Party Game Hub';
    this._renderHero();
    this._renderFilters();
    this._renderCatalog();

    if (scrollToCatalog) {
      this._restoreHomeScroll = false;
      requestAnimationFrame(() => {
        this.catalog.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } else if (this._restoreHomeScroll) {
      const y = this._homeScrollY;
      this._restoreHomeScroll = false;
      requestAnimationFrame(() => window.scrollTo({ top: y, left: 0, behavior: 'auto' }));
    } else {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
  }

  /** HOME -> SETUP. Builds setup defaults and opens the modal. */
  openSetup(definition) {
    const meta = GAME_CATEGORIES[definition.category];
    this._homeScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    this._restoreHomeScroll = true;

    this.setupIcon.textContent = definition.icon;
    this.setupCategory.textContent = `${meta.icon} ${meta.label.toUpperCase()}`;
    this.setupGameTitle.textContent = definition.title;
    this.setupTagline.textContent = definition.tagline || definition.description;

    this._setup = {
      definition,
      mode: 'ai',
      total: clamp(3, definition.minPlayers, definition.maxPlayers),
      humanCount: 1,
      difficulty: 'medium',
      names: [],
    };
    this._fillSetupNames();
    this._clearSetupError();
    this._renderSetup();

    this.setupModal.hidden = false;
    this._syncBodyLock();
    requestAnimationFrame(() => {
      if (this.setupModal.hidden) return;
      const activeTab = this.modeTabs.querySelector('.mode-tab[aria-selected="true"]');
      activeTab?.focus({ preventScroll: true });
    });
  }

  /** Close setup without navigating (GameManager handles state + home). */
  hideSetup() {
    this.setupModal.hidden = true;
    this._setup = null;
    this._clearSetupError();
    this._syncBodyLock();
  }

  /**
   * Mount a fresh game screen and hand back the clean container for the game.
   * @returns {HTMLElement}
   */
  showGame(definition, session) {
    const meta = GAME_CATEGORIES[definition.category];
    this._restoreHomeScroll = false;
    this._setup = null;

    this.setupModal.hidden = true;
    this.pauseModal.hidden = true;
    this.resultModal.hidden = true;
    this.statsModal.hidden = true;
    this.helpModal.hidden = true;
    this._syncBodyLock();

    this.homeScreen.hidden = true;
    this.gameScreen.hidden = false;
    this.gameScreen.dataset.category = definition.category;
    this.gameCategoryBadge.textContent = `${meta.icon} ${meta.shortLabel.toUpperCase()}`;
    this.gameTitle.textContent = definition.title;
    this.modeBadge.textContent = modeBadgeText(session);
    this.turnIndicator.textContent = 'Get ready…';
    this.turnIndicator.classList.remove('is-ai', 'is-human');

    clear(this.scoreboard);
    clear(this.gameMount);
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    document.title = `${definition.title} · Micro Chaos`;
    return this.gameMount;
  }

  /** Refresh scoreboard + active-turn HUD after score/turn events. */
  updateGame({ session, players, activePlayerId, bumpId = null }) {
    if (!session) return;
    this.modeBadge.textContent = modeBadgeText(session);
    renderScoreboard(this.scoreboard, {
      players,
      activePlayerId,
      bumpId,
      mode: session.mode,
    });

    const active = players.find((player) => player.id === activePlayerId) || null;
    this.turnIndicator.classList.toggle('is-ai', Boolean(active?.isAI));
    this.turnIndicator.classList.toggle('is-human', Boolean(active && !active.isAI));
    this.turnIndicator.textContent = active
      ? (active.isAI
        ? `${active.name} is thinking…`
        : active.name.toLocaleLowerCase() === 'you'
          ? 'Your turn'
          : `${active.name}’s turn`)
      : 'Get ready…';

    if (bumpId) this._playSound('reveal');
  }

  showPause(definition, session) {
    const humans = session.players.filter((player) => !player.isAI).length;
    this.pauseGameName.textContent = `${definition.icon} ${definition.title}`;
    this.pauseModeLine.textContent = `${modeBadgeText(session)} · ${session.players.length} players · ${humans} human${humans === 1 ? '' : 's'}`;
    this._openLayer(this.pauseModal, this.pauseResumeBtn);
  }

  hidePause() {
    if (this.pauseModal.hidden) return;
    this.pauseModal.hidden = true;
    this._syncBodyLock();
  }

  showResult(result) {
    const definition = this.registry.get(result.gameId) || null;
    const copy = buildResultCopy(result, definition);

    this.resultCard.dataset.category = result.category || 'arcade';
    this.resultKicker.textContent = copy.kicker;
    this.resultIcon.textContent = copy.icon;
    this.resultHeadline.textContent = copy.headline;
    this.resultSub.textContent = copy.sub;

    const humans = result.players.filter((player) => !player.isAI);
    const bestHuman = humans.reduce(
      (best, player) => (best === null || player.score > best.score ? player : best),
      null,
    );
    const showBest = result.newHighScore && bestHuman && bestHuman.score > 0;
    this.newHighScore.hidden = !showBest;
    if (showBest) {
      const detail = result.previousBest === null || result.previousBest === undefined
        ? `${bestHuman.score} pts`
        : `${bestHuman.score} pts (was ${result.previousBest})`;
      this.newHighScore.querySelector('span').textContent = `New personal best · ${detail}`;
    }

    renderResultRoster(this.resultRoster, result);
    renderResultReceipts(this.resultReceipts, result);
    if (this.resultDetails) this.resultDetails.open = false;

    this._openLayer(this.resultModal, this.rematchBtn);
  }

  hideResult() {
    if (this.resultModal.hidden) return;
    this.resultModal.hidden = true;
    this._syncBodyLock();
  }

  /** Small non-blocking feedback banner. */
  showToast(message, tone = 'info') {
    window.clearTimeout(this._toastTimer);
    const text = String(message || '');
    this.toastMessage.textContent = text;
    this.toast.dataset.tone = tone;
    this.toastIcon.textContent = tone === 'error' ? '!' : tone === 'success' ? '✓' : 'i';
    this.toast.hidden = false;
    this.toast.classList.remove('is-visible');
    // Force a reflow so repeated toasts replay the entrance animation.
    void this.toast.offsetWidth;
    this.toast.classList.add('is-visible');
    this._toastTimer = window.setTimeout(() => {
      this.toast.classList.remove('is-visible');
      this.toast.hidden = true;
    }, 3400);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // HOME: CATALOG, FILTERS, HERO
  // ══════════════════════════════════════════════════════════════════════════

  _renderHero() {
    const ready = this.registry.getReady();
    this._featured = ready[0] || null;
    this.heroPlayBtn.disabled = !this._featured;
    this.heroPlayBtn.dataset.gameId = this._featured?.id || '';
    this.heroPlayLabel.textContent = this._featured ? `Play ${this._featured.title}` : 'Coming soon';
  }

  _renderFilters() {
    const counts = this.registry.getCategoryCounts();
    const fragment = document.createDocumentFragment();
    fragment.append(buildFilterChip('all', 'All games', '✦', counts.all, this.filter === 'all'));
    for (const meta of Object.values(GAME_CATEGORIES)) {
      fragment.append(
        buildFilterChip(meta.id, meta.shortLabel, meta.icon, counts[meta.id] || 0, this.filter === meta.id),
      );
    }
    this.filterBar.replaceChildren(fragment);
  }

  _renderCatalog() {
    const games = this.registry.getByCategory(this.filter);
    const fragment = document.createDocumentFragment();
    for (const definition of games) {
      fragment.append(buildGameCard(definition, GAME_CATEGORIES[definition.category]));
    }
    this.gameGrid.replaceChildren(fragment);
    this.emptyState.hidden = games.length > 0;
    this.catalogCount.textContent = `Showing ${games.length} of ${this.registry.size} games`;
  }

  _handleFilterClick(event) {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    const next = button.dataset.filter;
    if (!next || next === this.filter) return;
    this.filter = next;
    this._playSound('click');
    this._renderFilters();
    this._renderCatalog();
    const active = this.filterBar.querySelector(`[data-filter="${next}"]`);
    active?.focus({ preventScroll: true });
  }

  // ══════════════════════════════════════════════════════════════════════════
  // SETUP FORM
  // ══════════════════════════════════════════════════════════════════════════

  _fillSetupNames() {
    const state = this._setup;
    if (!state) return;
    const recents = this.storage.getRecentPlayers();
    state.names.length = Math.min(state.names.length, state.humanCount);

    while (state.names.length < state.humanCount) {
      const index = state.names.length;
      const used = new Set(
        state.names
          .map((name) => String(name || '').trim().toLocaleLowerCase())
          .filter(Boolean),
      );
      let candidate = recents[index] || '';
      if (!candidate || used.has(candidate.toLocaleLowerCase())) {
        const base = index === 0 ? 'You' : `Player ${index + 1}`;
        candidate = base;
        let attempt = 2;
        while (used.has(candidate.toLocaleLowerCase())) {
          candidate = `${base} ${attempt}`;
          attempt += 1;
        }
      }
      state.names.push(candidate);
    }
  }

  _renderSetup() {
    const state = this._setup;
    if (!state) return;
    const { definition, mode, total, humanCount, difficulty } = state;
    const min = definition.minPlayers;
    const max = definition.maxPlayers;
    const bots = total - humanCount;

    // Mode tabs
    for (const button of this.modeTabs.querySelectorAll('[data-mode]')) {
      const selected = button.dataset.mode === mode;
      button.setAttribute('aria-selected', String(selected));
      button.classList.toggle('is-selected', selected);
    }
    this.modeHint.textContent = MODE_HINTS[mode];

    // Seats
    this.totalOut.textContent = String(total);
    this.totalMinus.disabled = total <= min;
    this.totalPlus.disabled = total >= max;
    this.totalHint.textContent = min === max
      ? `This game is built for ${min} players.`
      : `This game seats ${min}–${max} players.`;

    // Mix Mode human count
    this.mixHumanRow.hidden = mode !== 'mix';
    if (mode === 'mix') {
      this.humanOut.textContent = String(humanCount);
      this.humanMinus.disabled = humanCount <= 1;
      this.humanPlus.disabled = humanCount >= total - 1;
      this.mixHint.textContent = bots === 1
        ? '1 bot fills the last seat.'
        : `${bots} bots fill the remaining seats.`;
    }

    // Difficulty
    const hasBots = bots > 0;
    this.difficultySection.hidden = !hasBots;
    for (const button of this.difficultySeg.querySelectorAll('[data-difficulty]')) {
      const selected = button.dataset.difficulty === difficulty;
      button.setAttribute('aria-pressed', String(selected));
      button.classList.toggle('is-selected', selected);
    }
    this.difficultyHint.textContent = DIFFICULTY[difficulty].hint;

    // Roster
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < humanCount; index += 1) {
      fragment.append(buildHumanRosterRow(index, state.names[index] || '', humanCount));
    }
    const difficultyLabel = DIFFICULTY[difficulty].label;
    for (let botIndex = 0; botIndex < bots; botIndex += 1) {
      fragment.append(buildBotRosterRow(humanCount + botIndex + 1, difficultyLabel));
    }
    this.rosterList.replaceChildren(fragment);

    // Privacy preview
    this.privacyNote.hidden = !(definition.hasHiddenInfo && mode !== 'ai');

    // Primary action copy
    this.setupStartLabel.textContent = `Start ${total}-player game`;
  }

  _setSetupMode(mode) {
    const state = this._setup;
    if (!state || !MODE_COPY[mode] || state.mode === mode) return;
    state.mode = mode;
    if (mode === 'ai') state.humanCount = 1;
    else if (mode === 'pass') state.humanCount = state.total;
    else state.humanCount = Math.min(2, state.total - 1);
    this._fillSetupNames();
    this._clearSetupError();
    this._playSound('click');
    this._renderSetup();
  }

  _changeSetupTotal(delta) {
    const state = this._setup;
    if (!state) return;
    const { minPlayers, maxPlayers } = state.definition;
    const next = clamp(state.total + delta, minPlayers, maxPlayers);
    if (next === state.total) return;
    state.total = next;
    if (state.mode === 'ai') state.humanCount = 1;
    else if (state.mode === 'pass') state.humanCount = next;
    else state.humanCount = clamp(state.humanCount, 1, next - 1);
    this._fillSetupNames();
    this._clearSetupError();
    this._playSound('click');
    this._renderSetup();
  }

  _changeMixHumans(delta) {
    const state = this._setup;
    if (!state || state.mode !== 'mix') return;
    const next = clamp(state.humanCount + delta, 1, state.total - 1);
    if (next === state.humanCount) return;
    state.humanCount = next;
    this._fillSetupNames();
    this._clearSetupError();
    this._playSound('click');
    this._renderSetup();
  }

  _setDifficulty(difficulty) {
    const state = this._setup;
    if (!state || !DIFFICULTY[difficulty] || state.difficulty === difficulty) return;
    state.difficulty = difficulty;
    this._playSound('click');
    this._renderSetup();
  }

  _handleRosterInput(event) {
    const input = event.target.closest('[data-name-index]');
    if (!input || !this._setup) return;
    const index = Number(input.dataset.nameIndex);
    if (!Number.isInteger(index)) return;
    this._setup.names[index] = input.value;

    const avatar = this.rosterList.querySelector(`[data-avatar-index="${index}"]`);
    if (avatar) avatar.textContent = input.value.trim() ? initials(input.value) : '?';
    if (!this.setupError.hidden) this._clearSetupError();
  }

  _validateSetup() {
    const state = this._setup;
    if (!state) return null;
    const inputs = Array.from(this.rosterList.querySelectorAll('[data-name-index]'));
    const names = state.names.slice(0, state.humanCount).map((name) => String(name || '').trim());
    const invalid = new Set();
    const seen = new Map();
    let message = '';
    let focusTarget = null;

    for (let index = 0; index < names.length; index += 1) {
      const name = names[index];
      const input = inputs[index] || null;
      if (!name) {
        invalid.add(index);
        if (!message) {
          message = `Seat ${index + 1} needs a player name.`;
          focusTarget = input;
        }
        continue;
      }
      if (name.length > 14) {
        invalid.add(index);
        if (!message) {
          message = 'Player names can be at most 14 characters.';
          focusTarget = input;
        }
        continue;
      }
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) {
        invalid.add(seen.get(key));
        invalid.add(index);
        if (!message) {
          message = `Every human needs a different name — “${name}” is already taken.`;
          focusTarget = input;
        }
      } else {
        seen.set(key, index);
      }
    }

    for (const input of inputs) {
      const index = Number(input.dataset.nameIndex);
      const isBad = invalid.has(index);
      input.classList.toggle('is-invalid', isBad);
      if (isBad) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }

    if (message) {
      this._showSetupError(message, focusTarget);
      return null;
    }

    this._clearSetupError();
    return {
      mode: state.mode,
      totalPlayers: state.total,
      humanNames: names,
      difficulty: state.difficulty,
    };
  }

  _showSetupError(message, focusTarget = null) {
    this.setupError.textContent = message;
    this.setupError.hidden = false;
    this._playSound('error');
    focusTarget?.focus({ preventScroll: false });

    this.setupSheet.classList.remove('is-shaking');
    void this.setupSheet.offsetWidth;
    this.setupSheet.classList.add('is-shaking');
    window.clearTimeout(this._setupShakeTimer);
    this._setupShakeTimer = window.setTimeout(() => {
      this.setupSheet.classList.remove('is-shaking');
    }, 420);
  }

  _clearSetupError() {
    if (!this.setupError) return;
    this.setupError.hidden = true;
    this.setupError.textContent = '';
    for (const input of this.rosterList.querySelectorAll('.roster-input')) {
      input.classList.remove('is-invalid');
      input.removeAttribute('aria-invalid');
    }
  }

  _handleSetupSubmit(event) {
    event.preventDefault();
    if (!this._setup || !this.manager) return;
    const input = this._validateSetup();
    if (!input) return;
    const gameId = this._setup.definition.id;
    // GameManager closes the modal on success, or returns HOME with a toast.
    this.manager.startGame(gameId, input);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // HELP, STATS, LAYERS, SOUND
  // ══════════════════════════════════════════════════════════════════════════

  _openHowItWorks() {
    const sections = [
      {
        heading: '1 · Pick a game and a mode',
        body: 'Every game in the hub supports three ways to play on the same device:',
        items: [
          'VS AI — you against 1–5 bots on Easy, Medium, or Hard.',
          'Pass & Play — 2–6 humans share one phone and take turns.',
          'Mix Mode — local humans plus bots in the remaining seats.',
        ],
      },
      {
        heading: '2 · Pass safely',
        body: 'Games with hidden information show an opaque privacy curtain before each human turn in Pass & Play or Mix Mode. The game pauses, the named player taps “I’m Ready”, and only then does the next secret appear.',
      },
      {
        heading: '3 · Pause without panic',
        body: 'Hit pause — or simply switch apps — and every timer freezes. Resume continues from the exact same moment. Quitting ends the current match and returns to the hub.',
      },
      {
        heading: '4 · Results and bragging rights',
        body: 'Winners, high scores, and win counts save locally on this device. Rematch keeps the exact same seats and settings; Next game returns you to the catalog.',
      },
    ];
    this._openHelp({
      kicker: 'HOUSE RULES',
      title: 'How Micro Chaos works',
      sections,
      returnFocus: this.howItWorksBtn,
    });
  }

  _openGameHelp() {
    const definition = this.manager?.session?.definition;
    if (!definition) return;
    const rules = definition.rules?.length
      ? [...definition.rules]
      : [definition.description || 'Rules for this game are coming soon.'];
    const privacy = definition.hasHiddenInfo
      ? ' Hidden information is protected: in Pass & Play and Mix Mode, the privacy curtain holds the table between human turns.'
      : ' This is open-information play, so turns hand over without a privacy curtain.';

    this._openHelp({
      kicker: `${GAME_CATEGORIES[definition.category].shortLabel.toUpperCase()} · ${playerCountLabel(definition).toUpperCase()}`,
      title: `${definition.icon} ${definition.title}`,
      sections: [
        { heading: 'The rules', items: rules },
        {
          heading: 'Seats, modes & privacy',
          body: `Seats ${playerCountLabel(definition)}. Supports VS AI, Pass & Play, and Mix Mode on one device.${privacy}`,
        },
      ],
      returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : this.gameHelpBtn,
    });
  }

  _openHelp({ kicker, title, sections, returnFocus }) {
    this.helpKicker.textContent = kicker;
    this.helpTitle.textContent = title;
    renderHelp(this.helpContent, sections);
    this._helpReturnFocus = returnFocus || null;
    this._openLayer(this.helpModal, this.helpCloseBtn);
  }

  _closeHelp({ restoreFocus = true } = {}) {
    if (this.helpModal.hidden) return;
    this.helpModal.hidden = true;
    this._syncBodyLock();
    const target = this._helpReturnFocus;
    this._helpReturnFocus = null;
    if (restoreFocus && target?.isConnected && target.getClientRects().length > 0) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  _openStats() {
    const summary = this.storage.getSummary();
    const allStats = this.storage.getAllGameStats();
    renderStats(this.statsContent, { summary, allStats, registry: this.registry });
    this._statsReturnFocus = this.statsBtn;
    this._playSound('click');
    this._openLayer(this.statsModal, this.statsCloseBtn);
  }

  _closeStats({ restoreFocus = true } = {}) {
    if (this.statsModal.hidden) return;
    this.statsModal.hidden = true;
    this._syncBodyLock();
    const target = this._statsReturnFocus || this.statsBtn;
    this._statsReturnFocus = null;
    if (restoreFocus && target?.isConnected && target.getClientRects().length > 0) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  _openLayer(layer, focusTarget = null) {
    layer.hidden = false;
    this._syncBodyLock();
    if (!focusTarget) return;
    requestAnimationFrame(() => {
      if (!layer.hidden && focusTarget.isConnected && focusTarget.getClientRects().length > 0) {
        focusTarget.focus({ preventScroll: true });
      }
    });
  }

  _syncBodyLock() {
    const layers = [
      this.setupModal,
      this.pauseModal,
      this.resultModal,
      this.statsModal,
      this.helpModal,
    ];
    document.body.classList.toggle('modal-open', layers.some((layer) => layer && !layer.hidden));
  }

  _renderAudioButton() {
    const enabled = this.storage.soundEnabled;
    this.soundToggle.dataset.enabled = String(enabled);
    this.soundToggle.setAttribute('aria-pressed', String(enabled));
    this.soundToggle.setAttribute('aria-label', enabled ? 'Mute sound' : 'Unmute sound');
  }

  _toggleSound() {
    const next = !this.storage.soundEnabled;
    this.storage.setSoundEnabled(next);
    this.sound?.unlock();
    this.sound?.setEnabled(next);
    this._renderAudioButton();
    if (next) this._playSound('click');
  }

  _playSound(name) {
    try {
      this.sound?.play(name);
    } catch (error) {
      console.warn('[AppUI] Sound failed:', error);
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // EVENT WIRING
  // ══════════════════════════════════════════════════════════════════════════

  _bindGlobalEvents() {
    this.brandLink.addEventListener('click', () => {
      this._playSound('click');
      if (!this.manager) return;
      if (this.manager.state === 'HOME') {
        this.filter = 'all';
        this._renderFilters();
        this._renderCatalog();
        window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
      } else {
        this.manager.goHome();
      }
    });

    this.soundToggle.addEventListener('click', () => this._toggleSound());
    this.statsBtn.addEventListener('click', () => this._openStats());
    this.howItWorksBtn.addEventListener('click', () => this._openHowItWorks());

    this.heroPlayBtn.addEventListener('click', () => {
      const gameId = this.heroPlayBtn.dataset.gameId || this._featured?.id;
      if (gameId) {
        this._playSound('click');
        this.manager?.openSetup(gameId);
      }
    });

    this.filterBar.addEventListener('click', (event) => this._handleFilterClick(event));

    this.gameGrid.addEventListener('click', (event) => {
      const card = event.target.closest('[data-game-id]');
      if (!card) return;
      this.manager?.openSetup(card.dataset.gameId);
    });

    // In-game controls
    this.pauseBtn.addEventListener('click', () => this.manager?.pauseGame());
    this.gameHelpBtn.addEventListener('click', () => {
      this._playSound('click');
      this._openGameHelp();
    });

    // Pause overlay
    this.pauseResumeBtn.addEventListener('click', () => this.manager?.resumeGame());
    this.pauseQuitBtn.addEventListener('click', () => this.manager?.quitToHome());
    this.pauseHowBtn.addEventListener('click', () => {
      this._playSound('click');
      this._openGameHelp();
    });
    this.pauseModal.querySelector('[data-pause-backdrop]')?.addEventListener('click', () => {
      if (this.helpModal.hidden) this.manager?.resumeGame();
    });

    // Result overlay
    this.rematchBtn.addEventListener('click', () => {
      this._playSound('click');
      this.manager?.rematch();
    });
    this.nextGameBtn.addEventListener('click', () => {
      this._playSound('click');
      this.manager?.nextGame();
    });
    this.resultHomeBtn.addEventListener('click', () => {
      this._playSound('click');
      this.manager?.goHome();
    });

    // Stats overlay
    this.statsCloseBtn.addEventListener('click', () => this._closeStats());
    this.statsModal.querySelector('[data-close-stats]')?.addEventListener('click', () => this._closeStats());
    this.statsContent.addEventListener('click', (event) => {
      const play = event.target.closest('[data-stats-play]');
      if (!play) return;
      const gameId = play.dataset.statsPlay;
      this._closeStats({ restoreFocus: false });
      this._playSound('click');
      this.manager?.openSetup(gameId);
    });

    // Help overlay
    this.helpCloseBtn.addEventListener('click', () => this._closeHelp());
    this.helpDoneBtn.addEventListener('click', () => this._closeHelp());
    this.helpModal.querySelector('[data-close-help]')?.addEventListener('click', () => this._closeHelp());

    document.addEventListener('keydown', (event) => this._handleDocumentKeyDown(event));
  }

  _bindSetupEvents() {
    this.setupForm.addEventListener('submit', (event) => this._handleSetupSubmit(event));
    this.setupCloseBtn.addEventListener('click', () => this.manager?.closeSetup());
    this.setupCancelBtn.addEventListener('click', () => this.manager?.closeSetup());
    this.setupModal.querySelector('[data-close-setup]')?.addEventListener('click', () => this.manager?.closeSetup());

    this.modeTabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-mode]');
      if (button) this._setSetupMode(button.dataset.mode);
    });

    this.difficultySeg.addEventListener('click', (event) => {
      const button = event.target.closest('[data-difficulty]');
      if (button) this._setDifficulty(button.dataset.difficulty);
    });

    this.totalMinus.addEventListener('click', () => this._changeSetupTotal(-1));
    this.totalPlus.addEventListener('click', () => this._changeSetupTotal(1));
    this.humanMinus.addEventListener('click', () => this._changeMixHumans(-1));
    this.humanPlus.addEventListener('click', () => this._changeMixHumans(1));
    this.rosterList.addEventListener('input', (event) => this._handleRosterInput(event));
  }

  _handleDocumentKeyDown(event) {
    if (event.key === 'Escape') {
      if (!this.helpModal.hidden) {
        event.preventDefault();
        this._closeHelp();
      } else if (!this.statsModal.hidden) {
        event.preventDefault();
        this._closeStats();
      } else if (!this.setupModal.hidden) {
        event.preventDefault();
        this.manager?.closeSetup();
      } else if (!this.pauseModal.hidden) {
        event.preventDefault();
        this.manager?.resumeGame();
      }
      return;
    }

    if (event.key !== 'Tab') return;

    // Trap focus inside the topmost visible modal layer. DOM order doubles as
    // stacking order: setup < pause < result < stats < help.
    const layers = Array.from(document.querySelectorAll('.modal-layer'))
      .filter((layer) => !layer.hidden && layer.getClientRects().length > 0);
    if (layers.length === 0) return;
    const layer = layers[layers.length - 1];
    const focusable = Array.from(layer.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), [href], select, textarea, [tabindex]:not([tabindex="-1"])',
    )).filter((node) => node.getClientRects().length > 0 && !node.hidden);

    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (!layer.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
