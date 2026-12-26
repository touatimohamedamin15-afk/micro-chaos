/**
 * StorageManager — namespaced, versioned localStorage persistence.
 *
 * Stored data:
 *   settings.sound          global sound preference
 *   recentPlayers           unique human names for fast setup
 *   games[gameId]           plays, human/AI wins, draws, best human score
 *
 * All reads are defensive: malformed/blocked storage degrades to an in-memory
 * session instead of crashing the hub.
 */
const STORAGE_KEY = 'microChaos.hub.v1';
const DATA_VERSION = 1;
const MAX_RECENT_PLAYERS = 12;

const emptyGameStats = () => ({
  plays: 0,
  humanWins: 0,
  aiWins: 0,
  draws: 0,
  bestHumanScore: null,
  bestPlayer: null,
  lastPlayed: null,
  lastMode: null,
});

const defaultData = () => ({
  version: DATA_VERSION,
  settings: { sound: true },
  recentPlayers: [],
  games: {},
});

export class StorageManager {
  /** @param {Storage|null} storage */
  constructor(storage = globalThis.localStorage) {
    this._storage = null;
    try {
      this._storage = storage || null;
      // Probe once so private-mode browsers fail here, not mid-game.
      if (this._storage) {
        const probe = '__micro_chaos_probe__';
        this._storage.setItem(probe, '1');
        this._storage.removeItem(probe);
      }
    } catch (error) {
      console.warn('[StorageManager] localStorage unavailable; using memory only.', error);
      this._storage = null;
    }
    this._data = this._load();
  }

  get soundEnabled() {
    return this._data.settings.sound !== false;
  }

  setSoundEnabled(enabled) {
    this._data.settings.sound = Boolean(enabled);
    this._persist();
    return this._data.settings.sound;
  }

  getRecentPlayers() {
    return [...this._data.recentPlayers];
  }

  /** Store trimmed human names, newest first, case-insensitively unique. */
  rememberPlayerNames(names) {
    const normalized = names
      .map((name) => String(name || '').trim().slice(0, 18))
      .filter(Boolean);

    const seen = new Set();
    const merged = [];
    for (const name of [...normalized, ...this._data.recentPlayers]) {
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(name);
    }
    this._data.recentPlayers = merged.slice(0, MAX_RECENT_PLAYERS);
    this._persist();
  }

  getGameStats(gameId) {
    const stored = this._data.games[gameId];
    return { ...emptyGameStats(), ...(stored || {}) };
  }

  getAllGameStats() {
    const result = {};
    for (const [gameId, stats] of Object.entries(this._data.games)) {
      result[gameId] = { ...emptyGameStats(), ...stats };
    }
    return result;
  }

  /**
   * Persist one finished match and return whether a local human set a new best.
   * @param {{
   *   gameId:string, players:Array<{id:string,name:string,isAI:boolean,score:number}>,
   *   winnerIds:string[], playedAt?:number, mode?:string
   * }} result
   */
  recordGameResult(result) {
    if (!result || typeof result.gameId !== 'string') {
      throw new TypeError('[StorageManager] recordGameResult() requires a gameId.');
    }

    const players = Array.isArray(result.players) ? result.players : [];
    const humans = players.filter((player) => !player.isAI);
    const bestHuman = humans.reduce(
      (best, player) => (best === null || player.score > best.score ? player : best),
      null,
    );

    const stats = { ...emptyGameStats(), ...(this._data.games[result.gameId] || {}) };
    stats.plays += 1;
    stats.lastPlayed = result.playedAt || Date.now();
    stats.lastMode = result.mode || null;

    const winnerIds = Array.isArray(result.winnerIds) ? result.winnerIds : [];
    const winners = winnerIds
      .map((id) => players.find((player) => player.id === id))
      .filter(Boolean);

    if (winners.some((player) => !player.isAI)) {
      stats.humanWins += 1;
    } else if (winners.some((player) => player.isAI)) {
      stats.aiWins += 1;
    } else {
      stats.draws += 1;
    }

    const previousBest = stats.bestHumanScore;
    let newHighScore = false;
    if (bestHuman) {
      if (previousBest === null || bestHuman.score > previousBest) {
        stats.bestHumanScore = bestHuman.score;
        stats.bestPlayer = bestHuman.name;
        newHighScore = true;
      }
    }

    this._data.games[result.gameId] = stats;
    this._persist();
    return {
      newHighScore,
      previousBest,
      stats: { ...stats },
    };
  }

  /** Aggregate numbers for the stats drawer. */
  getSummary() {
    const values = Object.values(this._data.games);
    const totals = values.reduce(
      (accumulator, stats) => {
        accumulator.plays += stats.plays || 0;
        accumulator.humanWins += stats.humanWins || 0;
        accumulator.aiWins += stats.aiWins || 0;
        accumulator.draws += stats.draws || 0;
        return accumulator;
      },
      { plays: 0, humanWins: 0, aiWins: 0, draws: 0 },
    );

    return {
      ...totals,
      gamesTouched: values.filter((stats) => stats.plays > 0).length,
      recentPlayers: this.getRecentPlayers(),
    };
  }

  _load() {
    const fallback = defaultData();
    if (!this._storage) return fallback;

    try {
      const raw = this._storage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;

      const data = defaultData();
      if (parsed.settings && typeof parsed.settings === 'object') {
        data.settings.sound = parsed.settings.sound !== false;
      }
      if (Array.isArray(parsed.recentPlayers)) {
        data.recentPlayers = parsed.recentPlayers
          .filter((name) => typeof name === 'string')
          .map((name) => name.trim().slice(0, 18))
          .filter(Boolean)
          .slice(0, MAX_RECENT_PLAYERS);
      }
      if (parsed.games && typeof parsed.games === 'object') {
        for (const [gameId, stats] of Object.entries(parsed.games)) {
          if (!stats || typeof stats !== 'object') continue;
          const clean = emptyGameStats();
          for (const key of ['plays', 'humanWins', 'aiWins', 'draws']) {
            clean[key] = Number.isFinite(stats[key]) ? Math.max(0, Math.floor(stats[key])) : 0;
          }
          clean.bestHumanScore = Number.isFinite(stats.bestHumanScore) ? stats.bestHumanScore : null;
          clean.bestPlayer = typeof stats.bestPlayer === 'string' ? stats.bestPlayer : null;
          clean.lastPlayed = Number.isFinite(stats.lastPlayed) ? stats.lastPlayed : null;
          clean.lastMode = typeof stats.lastMode === 'string' ? stats.lastMode : null;
          data.games[gameId] = clean;
        }
      }
      return data;
    } catch (error) {
      console.warn('[StorageManager] Could not read saved data; starting fresh.', error);
      return fallback;
    }
  }

  _persist() {
    if (!this._storage) return;
    try {
      this._storage.setItem(STORAGE_KEY, JSON.stringify(this._data));
    } catch (error) {
      console.warn('[StorageManager] Save failed (quota/private mode). Continuing in memory.', error);
    }
  }
}
