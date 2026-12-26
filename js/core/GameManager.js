/**
 * GameManager — the hub's finite state machine and game lifecycle owner.
 *
 * States:
 *   HOME ──▶ SETUP ──▶ PLAYING ──▶ RESULT ──▶ HOME
 *                        │  ▲        └──▶ PLAYING (rematch)
 *                        ▼  │
 *                 PASS_CURTAIN        PLAYING ⇄ PAUSED
 *
 * Privacy routing is automatic:
 *   hasHiddenInfo && mode !== 'ai' && next player is human
 *     => pause game, show opaque PassAndPlayCurtain, resume + beginTurn on ready.
 *
 * Turn contract:
 *   1. A game commits its turn result and calls emitTurnEnd(nextPlayer).
 *   2. It stops there. The manager either calls beginTurn(nextPlayer) now
 *      (AI / non-hidden / vs-AI) or after the privacy curtain is unlocked.
 *   3. Hidden-info games must also request an initial curtain: the manager
 *      shows it before start(), then start() opens the first turn.
 */
import { initials } from '../utils/dom.js';

export const APP_STATES = Object.freeze({
  HOME: 'HOME',
  SETUP: 'SETUP',
  PASS_CURTAIN: 'PASS_CURTAIN',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  RESULT: 'RESULT',
});

export const MODE_LABELS = Object.freeze({
  ai: 'VS AI',
  pass: 'PASS & PLAY',
  mix: 'MIX MODE',
});

const VALID_MODES = new Set(Object.keys(MODE_LABELS));
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);
const PLAYER_COLORS = Object.freeze([
  '#ffd23f',
  '#ff6b6b',
  '#35e3c3',
  '#9b8cff',
  '#ff9f43',
  '#6ee7ff',
]);
const BOT_NAMES = Object.freeze(['Nova', 'Rex', 'Mika', 'Zed', 'Pip']);

const TRANSITIONS = Object.freeze({
  [APP_STATES.HOME]: new Set([APP_STATES.SETUP]),
  [APP_STATES.SETUP]: new Set([APP_STATES.HOME, APP_STATES.PLAYING]),
  [APP_STATES.PLAYING]: new Set([
    APP_STATES.PAUSED,
    APP_STATES.PASS_CURTAIN,
    APP_STATES.RESULT,
    APP_STATES.HOME,
  ]),
  [APP_STATES.PASS_CURTAIN]: new Set([APP_STATES.PLAYING, APP_STATES.HOME]),
  [APP_STATES.PAUSED]: new Set([APP_STATES.PLAYING, APP_STATES.HOME]),
  [APP_STATES.RESULT]: new Set([APP_STATES.PLAYING, APP_STATES.HOME, APP_STATES.SETUP]),
});

export class GameManager {
  constructor({ registry, storage, curtain, ui, sound }) {
    this.registry = registry;
    this.storage = storage;
    this.curtain = curtain;
    this.ui = ui;
    this.sound = sound;

    this._state = APP_STATES.HOME;
    this._session = null;
    this._game = null;
    this._lastSetup = null;
    this._sessionToken = 0;
    this._disposed = false;

    this._onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && this._state === APP_STATES.PLAYING) {
        this.pauseGame();
      }
    };
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    document.body.dataset.gameState = this._state;
  }

  get state() {
    return this._state;
  }

  get session() {
    return this._session;
  }

  get canRematch() {
    return this._state === APP_STATES.RESULT && Boolean(this._lastSetup);
  }

  // ── NAVIGATION ────────────────────────────────────────────────────────────

  /** HOME -> SETUP. Coming-soon games never leave HOME. */
  openSetup(gameId) {
    if (this._disposed) return;
    const definition = this.registry.get(gameId);
    if (!definition) return;

    if (definition.status !== 'ready') {
      const nextReady = this.registry.getReady()[0];
      this._playSound('error');
      this.ui.showToast(
        `${definition.title} is coming soon. ${nextReady ? `${nextReady.title} is ready to play now.` : 'More games are on the way.'}`,
        'info',
      );
      return;
    }

    if (this._state !== APP_STATES.HOME) return;
    this._playSound('select');
    this._transition(APP_STATES.SETUP);
    this.ui.openSetup(definition);
  }

  /** SETUP -> HOME (cancel setup modal). */
  closeSetup() {
    if (this._state !== APP_STATES.SETUP) return;
    this.ui.hideSetup();
    this._transition(APP_STATES.HOME);
    this.ui.showHome();
  }

  /**
   * SETUP -> PLAYING. Validates the setup, mounts the game, and either starts
   * it immediately or shows the initial privacy curtain first.
   * @returns {boolean} true when the launch succeeded
   */
  startGame(gameId, setupInput) {
    if (this._state !== APP_STATES.SETUP) {
      console.warn('[GameManager] startGame() ignored: not in SETUP.');
      return false;
    }
    return this._launch(gameId, setupInput);
  }

  // ── PAUSE / QUIT ──────────────────────────────────────────────────────────

  pauseGame() {
    if (this._state !== APP_STATES.PLAYING || !this._game || !this._session) return;
    try {
      if (!this._game.pause()) return;
      this._transition(APP_STATES.PAUSED);
      this._playSound('click');
      this.ui.showPause(this._session.definition, this._session);
    } catch (error) {
      this._failSession(error);
    }
  }

  resumeGame() {
    if (this._state !== APP_STATES.PAUSED || !this._game || !this._session) return;
    try {
      this.ui.hidePause();
      this._transition(APP_STATES.PLAYING);
      this._playSound('click');
      this._game.resume();
    } catch (error) {
      this._failSession(error);
    }
  }

  /** Exit from pause / pause overlay -> HOME. */
  quitToHome() {
    this.goHome();
  }

  /** RESULT -> HOME, optionally scrolling the catalog into view. */
  nextGame() {
    if (this._state !== APP_STATES.RESULT) return;
    this.goHome({ scrollToCatalog: true });
  }

  /**
   * Return to HOME from any active state, invalidating pending async curtain
   * callbacks and fully destroying the mounted game.
   */
  goHome({ scrollToCatalog = false } = {}) {
    if (this._disposed) return;
    const previous = this._state;
    if (previous === APP_STATES.HOME) {
      this.ui.showHome({ scrollToCatalog });
      return;
    }
    if (!TRANSITIONS[previous]?.has(APP_STATES.HOME)) {
      throw new Error(`[GameManager] Cannot go HOME from ${previous}.`);
    }

    // Invalidate any pending curtain promise BEFORE hiding it.
    this._sessionToken += 1;
    this._session = null;
    this._lastSetup = null;

    this.curtain.hide();
    this.ui.hidePause();
    this.ui.hideResult();
    this.ui.hideSetup();
    this._destroyCurrentGame();

    this._transition(APP_STATES.HOME);
    this.ui.showHome({ scrollToCatalog });
  }

  /** RESULT -> PLAYING using the exact same seats and settings. */
  rematch() {
    if (this._state !== APP_STATES.RESULT || !this._lastSetup) return;
    const { gameId, setup } = this._lastSetup;
    this._launch(gameId, setup);
  }

  // ── LAUNCH PIPELINE ───────────────────────────────────────────────────────

  _launch(gameId, setupInput) {
    let session = null;
    let game = null;

    try {
      const definition = this.registry.get(gameId);
      if (!definition) throw new Error(`Unknown game "${gameId}".`);
      if (definition.status !== 'ready') throw new Error(`${definition.title} is not playable yet.`);

      const setup = this._normalizeSetup(definition, setupInput);
      const players = this._buildPlayers(setup);
      const token = ++this._sessionToken;

      // Invalidate any old async work and wipe the previous mounted instance.
      this.curtain.hide();
      this._destroyCurrentGame();

      session = {
        token,
        gameId,
        definition,
        mode: setup.mode,
        difficulty: setup.difficulty,
        players,
        activePlayerId: players[0].id,
        setup,
        startedAt: Date.now(),
        turnSerial: 0,
        result: null,
      };

      this._lastSetup = { gameId, setup: this._cloneSetup(setup) };
      this._session = session;

      this.ui.hideSetup();
      this.ui.hideResult();
      this.ui.hidePause();

      const mount = this.ui.showGame(definition, session);
      game = this.registry.createGame(gameId);
      this._game = game;

      game.init(mount, {
        gameId,
        players,
        difficulty: session.difficulty,
        mode: session.mode,
        callbacks: {
          onScoreUpdate: (playerId, score) => this._handleScoreUpdate(token, playerId, score),
          onTurnEnd: (nextPlayer) => this._handleTurnEnd(token, nextPlayer),
          onGameOver: (results) => this._handleGameOver(token, results),
        },
      });

      this._transition(APP_STATES.PLAYING);
      this._renderGameState();
      this.storage.rememberPlayerNames(session.setup.humanNames);

      const firstPlayer = players[0];
      if (this._needsCurtain(firstPlayer)) {
        this._transition(APP_STATES.PASS_CURTAIN);
        this._runInitialCurtain(session, game, firstPlayer);
      } else {
        this._playSound('select');
        game.start();
      }
      return true;
    } catch (error) {
      console.error('[GameManager] Launch failed:', error);
      // Destroy a half-initialized game, invalidate the token, return HOME.
      this._sessionToken += 1;
      this._session = null;
      this._lastSetup = null;
      if (this._game === game) this._destroyCurrentGame();
      else if (game) {
        try { game.destroy(); } catch (destroyError) { console.error(destroyError); }
      }
      this.curtain.hide();
      this.ui.hidePause();
      this.ui.hideResult();
      this.ui.hideSetup();
      if (this._state !== APP_STATES.HOME) {
        if (TRANSITIONS[this._state]?.has(APP_STATES.HOME)) this._transition(APP_STATES.HOME);
        this.ui.showHome();
      }
      this.ui.showToast(error?.message || 'Could not start that game.', 'error');
      return false;
    }
  }

  /** Initial hidden-info handoff: show curtain, then start the freshly mounted game. */
  async _runInitialCurtain(session, game, firstPlayer) {
    let action = 'dismissed';
    try {
      action = await this.curtain.show({
        playerName: firstPlayer.name,
        gameTitle: session.definition.title,
        copy: 'The first hidden pick is about to appear. Make sure only the named player is looking.',
      });
    } catch (error) {
      console.error('[GameManager] Curtain failed:', error);
      this._failSession(error);
      return;
    }

    if (!this._isCurrent(session, game) || this._state !== APP_STATES.PASS_CURTAIN) return;

    if (action === 'quit') {
      this.goHome();
      return;
    }
    if (action !== 'ready') return; // dismissed by goHome()

    try {
      this._transition(APP_STATES.PLAYING);
      this._renderGameState();
      this._playSound('select');
      game.start();
    } catch (error) {
      this._failSession(error);
    }
  }

  // ── GAME CALLBACKS ────────────────────────────────────────────────────────

  _handleScoreUpdate(token, playerId, score) {
    const session = this._session;
    if (!session || session.token !== token || this._disposed) return;
    const player = session.players.find((entry) => entry.id === playerId);
    if (!player || !Number.isFinite(score)) return;

    player.score = score;
    if (this._state === APP_STATES.PLAYING || this._state === APP_STATES.PAUSED) {
      this._renderGameState({ bumpId: playerId });
    }
  }

  /**
   * Turn boundary from a game. The manager takes ownership of advancing to the
   * next player: immediate beginTurn() when no curtain is needed, otherwise
   * pause -> curtain -> resume -> beginTurn().
   */
  _handleTurnEnd(token, nextPlayerInput) {
    const session = this._session;
    const game = this._game;
    if (!session || session.token !== token || this._disposed) return;
    if (this._state !== APP_STATES.PLAYING || !game) {
      console.warn('[GameManager] onTurnEnd ignored outside PLAYING.');
      return;
    }

    const nextPlayer = typeof nextPlayerInput === 'string'
      ? session.players.find((player) => player.id === nextPlayerInput)
      : session.players.find((player) => player.id === nextPlayerInput?.id);
    if (!nextPlayer) {
      this._failSession(new Error('Game emitted onTurnEnd for an unknown player.'));
      return;
    }

    session.turnSerial += 1;
    const serial = session.turnSerial;
    session.activePlayerId = nextPlayer.id;
    this._renderGameState();

    if (!this._needsCurtain(nextPlayer)) {
      try {
        // The game is still in 'playing' lifecycle here; beginTurn() opens it.
        game.beginTurn(nextPlayer);
      } catch (error) {
        this._failSession(error);
      }
      return;
    }

    const runCurtain = async () => {
      try {
        if (!game.pause()) {
          throw new Error('Game could not be paused for the privacy curtain.');
        }
        if (!this._isCurrent(session, game, serial)) return;

        this._transition(APP_STATES.PASS_CURTAIN);
        const action = await this.curtain.show({
          playerName: nextPlayer.name,
          gameTitle: session.definition.title,
          copy: 'The screen is locked. No peeking — the next move is yours alone.',
        });

        if (!this._isCurrent(session, game, serial) || this._state !== APP_STATES.PASS_CURTAIN) return;

        if (action === 'quit') {
          this.goHome();
          return;
        }
        if (action !== 'ready') return;

        this._transition(APP_STATES.PLAYING);
        this._renderGameState();
        this._playSound('select');
        if (!game.resume()) {
          throw new Error('Game could not resume after the privacy curtain.');
        }
        game.beginTurn(nextPlayer);
      } catch (error) {
        this._failSession(error);
      }
    };
    runCurtain();
  }

  _handleGameOver(token, rawResults) {
    const session = this._session;
    if (!session || session.token !== token || this._disposed) return;
    if (this._state !== APP_STATES.PLAYING) {
      console.warn('[GameManager] onGameOver ignored outside PLAYING.');
      return;
    }

    try {
      const finishedGame = this._game;
      this._game = null;

      const result = this._normalizeResults(session, rawResults);
      const persistence = this.storage.recordGameResult(result);
      result.newHighScore = persistence.newHighScore;
      result.previousBest = persistence.previousBest;
      session.result = result;

      // Keep the session's roster synchronized for any debug / stats consumer.
      for (const resultPlayer of result.players) {
        const player = session.players.find((entry) => entry.id === resultPlayer.id);
        if (player) player.score = resultPlayer.score;
      }

      this._transition(APP_STATES.RESULT);
      this._playSound(result.winnerIds.some((id) => result.players.find((p) => p.id === id && !p.isAI)) ? 'win' : 'lock');
      this.ui.showResult(result);

      // Destroy after the emitting stack unwinds; the result overlay owns UI.
      queueMicrotask(() => {
        if (finishedGame) {
          try { finishedGame.destroy(); } catch (error) { console.error('[GameManager] Destroy failed:', error); }
        }
      });
    } catch (error) {
      this._failSession(error);
    }
  }

  // ── HELPERS ───────────────────────────────────────────────────────────────

  _needsCurtain(player) {
    const session = this._session;
    if (!session || !player) return false;
    return Boolean(session.definition.hasHiddenInfo && session.mode !== 'ai' && !player.isAI);
  }

  _isCurrent(session, game, serial = null) {
    if (!session || this._session !== session || this._game !== game) return false;
    if (serial !== null && session.turnSerial !== serial) return false;
    return !this._disposed;
  }

  _normalizeSetup(definition, input) {
    if (!input || typeof input !== 'object') throw new Error('Setup details are missing.');
    const mode = input.mode;
    if (!VALID_MODES.has(mode)) throw new Error('Choose a valid play mode.');

    const totalPlayers = Number(input.totalPlayers);
    if (!Number.isInteger(totalPlayers)) throw new Error('Player count must be a whole number.');
    if (totalPlayers < definition.minPlayers || totalPlayers > definition.maxPlayers) {
      throw new Error(
        `${definition.title} needs ${definition.minPlayers === definition.maxPlayers
          ? definition.minPlayers
          : `${definition.minPlayers}–${definition.maxPlayers}`} players.`,
      );
    }

    const difficulty = VALID_DIFFICULTIES.has(input.difficulty) ? input.difficulty : 'easy';
    const inputNames = Array.isArray(input.humanNames) ? input.humanNames : [];

    let humanCount;
    if (mode === 'ai') humanCount = 1;
    else if (mode === 'pass') humanCount = totalPlayers;
    else humanCount = inputNames.length;

    if (mode === 'mix' && (humanCount < 1 || humanCount >= totalPlayers)) {
      throw new Error('Mix Mode needs at least one human and at least one bot.');
    }
    if (inputNames.length !== humanCount) {
      throw new Error('Enter a name for every human seat.');
    }

    const humanNames = inputNames.map((name) => String(name ?? '').trim());
    for (const name of humanNames) {
      if (!name) throw new Error('Every human seat needs a name.');
      if (name.length > 14) throw new Error('Player names can be at most 14 characters.');
    }
    const uniqueNames = new Set(humanNames.map((name) => name.toLocaleLowerCase()));
    if (uniqueNames.size !== humanNames.length) {
      throw new Error('Human player names must be different so passes are unambiguous.');
    }

    return {
      mode,
      totalPlayers,
      humanNames,
      botCount: totalPlayers - humanCount,
      difficulty,
    };
  }

  _buildPlayers(setup) {
    const namesInUse = new Set(setup.humanNames.map((name) => name.toLocaleLowerCase()));
    const players = [];

    setup.humanNames.forEach((name, index) => {
      players.push({
        id: `p${index + 1}`,
        seat: index + 1,
        name,
        isAI: false,
        difficulty: null,
        color: PLAYER_COLORS[index % PLAYER_COLORS.length],
        avatar: initials(name),
        score: 0,
      });
    });

    for (let botIndex = 0; botIndex < setup.botCount; botIndex += 1) {
      const baseName = BOT_NAMES[botIndex % BOT_NAMES.length];
      let botName = baseName;
      let suffix = 2;
      while (namesInUse.has(botName.toLocaleLowerCase())) {
        botName = `${baseName} ${suffix}`;
        suffix += 1;
      }
      namesInUse.add(botName.toLocaleLowerCase());

      const index = players.length;
      players.push({
        id: `p${index + 1}`,
        seat: index + 1,
        name: botName,
        isAI: true,
        difficulty: setup.difficulty,
        color: PLAYER_COLORS[index % PLAYER_COLORS.length],
        avatar: initials(botName),
        score: 0,
      });
    }

    return players;
  }

  _normalizeResults(session, rawResults) {
    const raw = rawResults && typeof rawResults === 'object' ? rawResults : {};
    const rawPlayers = Array.isArray(raw.players) ? raw.players : [];

    const withScores = session.players.map((player) => {
      const provided = rawPlayers.find((entry) => entry.id === player.id);
      const score = Number(provided?.score);
      return { ...player, score: Number.isFinite(score) ? score : player.score };
    });

    const sorted = [...withScores].sort((a, b) => b.score - a.score || a.seat - b.seat);
    let previousScore = null;
    let currentRank = 0;
    sorted.forEach((player, index) => {
      if (player.score !== previousScore) {
        currentRank = index + 1;
        previousScore = player.score;
      }
      player.rank = currentRank;
    });

    let winnerIds;
    if (Array.isArray(raw.winnerIds)) {
      winnerIds = [...new Set(raw.winnerIds.filter((id) => withScores.some((player) => player.id === id)))];
    } else {
      const topScore = sorted[0]?.score ?? 0;
      winnerIds = topScore > 0 ? sorted.filter((player) => player.score === topScore).map((player) => player.id) : [];
    }

    const playedAt = Date.now();
    return {
      gameId: session.gameId,
      gameTitle: session.definition.title,
      gameIcon: session.definition.icon,
      category: session.definition.category,
      mode: session.mode,
      modeLabel: MODE_LABELS[session.mode],
      difficulty: session.difficulty,
      players: sorted,
      winnerIds,
      rounds: Number.isFinite(raw.rounds) ? raw.rounds : null,
      summary: typeof raw.summary === 'string' ? raw.summary : '',
      meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
      playedAt,
      durationMs: Math.max(0, playedAt - session.startedAt),
      newHighScore: false,
    };
  }

  _renderGameState({ bumpId = null } = {}) {
    const session = this._session;
    if (!session) return;
    this.ui.updateGame({
      definition: session.definition,
      session,
      players: session.players,
      activePlayerId: session.activePlayerId,
      bumpId,
    });
  }

  _destroyCurrentGame() {
    const game = this._game;
    this._game = null;
    if (!game) return;
    try {
      game.destroy();
    } catch (error) {
      console.error('[GameManager] Error while destroying game:', error);
    }
  }

  _failSession(error) {
    if (this._disposed) return;
    console.error('[GameManager] Fatal game error, returning HOME:', error);
    try {
      this.goHome();
    } catch (homeError) {
      console.error('[GameManager] Failed to recover to HOME:', homeError);
    }
    this.ui.showToast('The game hit a snag and was closed safely.', 'error');
  }

  _playSound(name) {
    try {
      this.sound?.play(name);
    } catch (error) {
      console.warn('[GameManager] Sound failed:', error);
    }
  }

  _transition(nextState) {
    if (this._state === nextState) return;
    const allowed = TRANSITIONS[this._state];
    if (!allowed?.has(nextState)) {
      throw new Error(`[GameManager] Illegal state transition ${this._state} -> ${nextState}.`);
    }
    this._state = nextState;
    document.body.dataset.gameState = nextState;
  }

  _cloneSetup(setup) {
    return JSON.parse(JSON.stringify(setup));
  }

  /** Remove global listeners; called on page unload / hot reload. */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._sessionToken += 1;
    this._session = null;
    this._lastSetup = null;
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    this.curtain?.hide();
    this._destroyCurrentGame();
    this.sound?.dispose?.();
  }
}
