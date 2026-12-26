/**
 * BaseMiniGame — the strict lifecycle contract every mini-game implements.
 *
 * Required subclass hooks:
 *   onInit()                 build DOM + local state (do not start timers)
 *   onStart()                begin the game / first turn
 *   onDestroy()              release anything the base helpers do not know about
 *
 * Optional subclass hooks:
 *   onTurnStart(player)      called by GameManager when the privacy curtain clears
 *   onPause() / onResume()   freeze/restart any custom animation loops
 *
 * Games MUST use the helper methods for timers, animation frames and listeners
 * so destroy() is guaranteed to leave nothing running. Never keep a reference
 * to the game instance after GameManager has destroyed it.
 */
export class BaseMiniGame {
  constructor() {
    if (new.target === BaseMiniGame) {
      throw new TypeError('BaseMiniGame is abstract. Extend it and implement onInit/onStart.');
    }

    /** @type {HTMLElement|null} */
    this.container = null;
    /** @type {object|null} */
    this.config = null;
    /** @type {Array<object>} */
    this.players = [];
    /** @type {string|null} */
    this.difficulty = null;
    /** @type {string|null} */
    this.mode = null;
    /** @type {object|null} */
    this.callbacks = null;
    /** @type {object|null} */
    this.activePlayer = null;

    this._lifecycle = 'idle'; // idle | initialized | playing | paused | destroyed
    this._gameOverEmitted = false;
    this._timerId = 0;
    this._timers = new Map();
    this._frameIds = new Set();
    this._listenerRecords = [];
  }

  get lifecycle() {
    return this._lifecycle;
  }

  get isDestroyed() {
    return this._lifecycle === 'destroyed';
  }

  get isPaused() {
    return this._lifecycle === 'paused';
  }

  // ── PUBLIC LIFECYCLE ──────────────────────────────────────────────────────

  /**
   * Mount the game.
   * @param {HTMLElement} container clean mount node owned by GameManager
   * @param {{
   *   players: Array<{id:string,name:string,isAI:boolean,difficulty?:string}>,
   *   difficulty: 'easy'|'medium'|'hard',
   *   mode: 'ai'|'pass'|'mix',
   *   callbacks: {
   *     onScoreUpdate:(playerId:string, score:number)=>void,
   *     onTurnEnd:(nextPlayer:object)=>void,
   *     onGameOver:(results:object)=>void
   *   }
   * }} config
   */
  init(container, config) {
    if (this._lifecycle !== 'idle') {
      throw new Error(`[${this.constructor.name}] init() can only be called once.`);
    }
    if (!(container instanceof HTMLElement)) {
      throw new TypeError(`[${this.constructor.name}] init() requires a DOM container.`);
    }
    if (!config || !Array.isArray(config.players) || config.players.length < 2) {
      throw new TypeError(`[${this.constructor.name}] init() requires a players array.`);
    }

    this.container = container;
    this.config = config;
    this.players = config.players;
    this.difficulty = config.difficulty || 'easy';
    this.mode = config.mode || 'pass';
    this.callbacks = {
      onScoreUpdate: typeof config.callbacks?.onScoreUpdate === 'function'
        ? config.callbacks.onScoreUpdate
        : () => {},
      onTurnEnd: typeof config.callbacks?.onTurnEnd === 'function'
        ? config.callbacks.onTurnEnd
        : () => {},
      onGameOver: typeof config.callbacks?.onGameOver === 'function'
        ? config.callbacks.onGameOver
        : () => {},
    };

    this._lifecycle = 'initialized';
    this.onInit();
    return this;
  }

  start() {
    if (this._lifecycle !== 'initialized') {
      throw new Error(`[${this.constructor.name}] start() requires an initialized game.`);
    }
    this._lifecycle = 'playing';
    this.onStart();
  }

  /**
   * Called by GameManager after a turn boundary / privacy curtain is cleared.
   * Games should not advance turns on their own after emitting onTurnEnd.
   */
  beginTurn(playerOrId) {
    if (this._lifecycle !== 'playing') {
      console.warn(`[${this.constructor.name}] beginTurn() ignored in state "${this._lifecycle}".`);
      return;
    }
    const player = typeof playerOrId === 'string'
      ? this.players.find((entry) => entry.id === playerOrId)
      : playerOrId;
    if (!player) {
      throw new Error(`[${this.constructor.name}] beginTurn() received an unknown player.`);
    }
    this.activePlayer = player;
    this.onTurnStart(player);
  }

  pause() {
    if (this._lifecycle !== 'playing') return false;
    this._lifecycle = 'paused';
    this._freezeTimers();
    this._cancelAllFrames();
    this.onPause();
    return true;
  }

  resume() {
    if (this._lifecycle !== 'paused') return false;
    this._lifecycle = 'playing';
    this.onResume();
    this._thawTimers();
    return true;
  }

  /**
   * Idempotent teardown. Clears every helper-owned timer, frame and listener,
   * then empties the mount node. Safe to call at any point, including after an
   * exception during onInit().
   */
  destroy() {
    if (this._lifecycle === 'destroyed') return;
    this._lifecycle = 'destroyed';

    try {
      this.onDestroy();
    } catch (error) {
      console.error(`[${this.constructor.name}] onDestroy() failed:`, error);
    }

    this._clearAllTimers();
    this._cancelAllFrames();
    for (const record of this._listenerRecords) {
      try {
        record.target.removeEventListener(record.type, record.handler, record.options);
      } catch (error) {
        console.error(`[${this.constructor.name}] listener cleanup failed:`, error);
      }
    }
    this._listenerRecords = [];

    if (this.container) this.container.replaceChildren();
    this.callbacks = null;
    this.activePlayer = null;
    this.container = null;
    this.config = null;
    this.players = [];
  }

  // ── SUBCLASS HOOKS ────────────────────────────────────────────────────────

  /** @abstract */
  onInit() {
    throw new Error(`[${this.constructor.name}] must implement onInit().`);
  }

  /** @abstract */
  onStart() {
    throw new Error(`[${this.constructor.name}] must implement onStart().`);
  }

  onTurnStart(_player) {}

  onPause() {}

  onResume() {}

  onDestroy() {}

  // ── GAME -> MANAGER CALLBACKS ─────────────────────────────────────────────

  emitScoreUpdate(playerId, score) {
    if (this.isDestroyed || !this.callbacks) return;
    const player = this.players.find((entry) => entry.id === playerId);
    if (!player) {
      console.warn(`[${this.constructor.name}] emitScoreUpdate() unknown player "${playerId}".`);
      return;
    }
    const numericScore = Number(score);
    if (!Number.isFinite(numericScore)) return;
    this.callbacks.onScoreUpdate(playerId, numericScore);
  }

  /**
   * Tell the manager the current turn is finished. The game must stop here:
   * do not start the next turn until GameManager calls beginTurn().
   */
  emitTurnEnd(nextPlayerOrId) {
    if (this.isDestroyed || !this.callbacks) return;
    const nextPlayer = typeof nextPlayerOrId === 'string'
      ? this.players.find((entry) => entry.id === nextPlayerOrId)
      : nextPlayerOrId;
    if (!nextPlayer) {
      console.warn(`[${this.constructor.name}] emitTurnEnd() received an unknown player.`);
      return;
    }
    this.callbacks.onTurnEnd(nextPlayer);
  }

  emitGameOver(results) {
    if (this.isDestroyed || this._gameOverEmitted || !this.callbacks) return;
    this._gameOverEmitted = true;
    this.callbacks.onGameOver({
      ...(results || {}),
      gameId: this.config?.gameId || results?.gameId,
    });
  }

  // ── SAFE HELPERS (timers / frames / listeners) ────────────────────────────

  getPlayer(playerId) {
    return this.players.find((player) => player.id === playerId) || null;
  }

  /** Tracked timeout; automatically frozen on pause and cleared on destroy. */
  setGameTimeout(callback, delay) {
    if (this.isDestroyed) return -1;
    if (typeof callback !== 'function') throw new TypeError('setGameTimeout() needs a callback.');
    const record = {
      id: ++this._timerId,
      type: 'timeout',
      callback,
      remaining: Math.max(0, Number(delay) || 0),
      startedAt: 0,
      handle: null,
    };
    this._timers.set(record.id, record);
    if (this._lifecycle !== 'paused') this._armTimer(record);
    return record.id;
  }

  clearGameTimeout(id) {
    const record = this._timers.get(id);
    if (!record || record.type !== 'timeout') return;
    if (record.handle !== null) clearTimeout(record.handle);
    this._timers.delete(id);
  }

  /** Tracked interval with the same pause/destroy guarantees. */
  setGameInterval(callback, delay) {
    if (this.isDestroyed) return -1;
    if (typeof callback !== 'function') throw new TypeError('setGameInterval() needs a callback.');
    const interval = Math.max(16, Number(delay) || 16);
    const record = {
      id: ++this._timerId,
      type: 'interval',
      callback,
      interval,
      remaining: interval,
      startedAt: 0,
      handle: null,
    };
    this._timers.set(record.id, record);
    if (this._lifecycle !== 'paused') this._armTimer(record);
    return record.id;
  }

  clearGameInterval(id) {
    const record = this._timers.get(id);
    if (!record || record.type !== 'interval') return;
    if (record.handle !== null) clearTimeout(record.handle);
    this._timers.delete(id);
  }

  clearGameTimer(id) {
    const record = this._timers.get(id);
    if (!record) return;
    if (record.handle !== null) clearTimeout(record.handle);
    this._timers.delete(id);
  }

  /**
   * One-shot animation frame. If you build a loop, request the next frame from
   * inside the callback and restart the loop in onResume() after a pause.
   */
  requestGameFrame(callback) {
    if (this.isDestroyed) return -1;
    const id = requestAnimationFrame((timestamp) => {
      this._frameIds.delete(id);
      if (this._lifecycle !== 'destroyed' && this._lifecycle !== 'paused') {
        callback(timestamp);
      }
    });
    this._frameIds.add(id);
    return id;
  }

  cancelGameFrame(id) {
    if (this._frameIds.has(id)) {
      cancelAnimationFrame(id);
      this._frameIds.delete(id);
    }
  }

  /** Add an event listener that destroy() will remove automatically. */
  listen(target, type, handler, options) {
    if (this.isDestroyed) return () => {};
    target.addEventListener(type, handler, options);
    const record = { target, type, handler, options };
    this._listenerRecords.push(record);
    return () => {
      target.removeEventListener(type, handler, options);
      this._listenerRecords = this._listenerRecords.filter((entry) => entry !== record);
    };
  }

  // ── INTERNAL TIMER ENGINE ─────────────────────────────────────────────────

  _armTimer(record) {
    if (!this._timers.has(record.id) || this._lifecycle === 'destroyed' || this._lifecycle === 'paused') return;
    record.startedAt = performance.now();
    record.handle = setTimeout(() => {
      record.handle = null;
      if (!this._timers.has(record.id) || this._lifecycle === 'destroyed' || this._lifecycle === 'paused') return;

      if (record.type === 'timeout') {
        this._timers.delete(record.id);
        try {
          record.callback();
        } catch (error) {
          console.error(`[${this.constructor.name}] timeout callback failed:`, error);
        }
        return;
      }

      record.remaining = record.interval;
      try {
        record.callback();
      } catch (error) {
        console.error(`[${this.constructor.name}] interval callback failed:`, error);
        this._timers.delete(record.id);
        return;
      }
      if (this._timers.has(record.id)) this._armTimer(record);
    }, record.remaining);
  }

  _freezeTimers() {
    const now = performance.now();
    for (const record of this._timers.values()) {
      if (record.handle === null) continue;
      clearTimeout(record.handle);
      record.handle = null;
      record.remaining = Math.max(0, record.remaining - (now - record.startedAt));
      record.startedAt = 0;
    }
  }

  _thawTimers() {
    for (const record of this._timers.values()) this._armTimer(record);
  }

  _clearAllTimers() {
    for (const record of this._timers.values()) {
      if (record.handle !== null) clearTimeout(record.handle);
    }
    this._timers.clear();
  }

  _cancelAllFrames() {
    for (const id of this._frameIds) cancelAnimationFrame(id);
    this._frameIds.clear();
  }
}
