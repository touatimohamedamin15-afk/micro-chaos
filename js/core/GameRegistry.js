/**
 * GameRegistry — the single source of truth for "what games exist".
 *
 * Every entry follows the same descriptor contract so the UI, storage, AI
 * setup, and privacy routing never need game-specific conditionals:
 *   id, title, category, minPlayers, maxPlayers, hasHiddenInfo,
 *   aiSupported, status, icon, tagline, description, rules[], factory?
 */
import { GAME_CATALOG, GAME_CATEGORIES } from '../data/gameCatalog.js';

const REQUIRED_BOOLEANS = ['hasHiddenInfo', 'aiSupported'];
const VALID_STATUSES = new Set(['ready', 'coming_soon']);
const VALID_CATEGORIES = new Set(Object.keys(GAME_CATEGORIES));
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class GameRegistry {
  /** @param {Array<object>} catalog */
  constructor(catalog = []) {
    this._games = new Map();
    for (const definition of catalog) this.register(definition);
  }

  get size() {
    return this._games.size;
  }

  /** Register one game descriptor. Throws early on malformed data. */
  register(rawDefinition) {
    if (!rawDefinition || typeof rawDefinition !== 'object') {
      throw new TypeError('[GameRegistry] A game definition must be an object.');
    }

    const definition = { ...rawDefinition };

    if (typeof definition.id !== 'string' || !ID_PATTERN.test(definition.id)) {
      throw new Error(`[GameRegistry] Invalid game id: ${String(definition.id)}`);
    }
    if (this._games.has(definition.id)) {
      throw new Error(`[GameRegistry] Duplicate game id: ${definition.id}`);
    }
    if (typeof definition.title !== 'string' || !definition.title.trim()) {
      throw new Error(`[GameRegistry] Game "${definition.id}" needs a title.`);
    }
    if (!VALID_CATEGORIES.has(definition.category)) {
      throw new Error(`[GameRegistry] Game "${definition.id}" has unknown category "${definition.category}".`);
    }
    for (const flag of REQUIRED_BOOLEANS) {
      if (typeof definition[flag] !== 'boolean') {
        throw new Error(`[GameRegistry] Game "${definition.id}" must define boolean "${flag}".`);
      }
    }
    if (!Number.isInteger(definition.minPlayers) || !Number.isInteger(definition.maxPlayers)) {
      throw new Error(`[GameRegistry] Game "${definition.id}" needs integer player counts.`);
    }
    if (definition.minPlayers < 2 || definition.maxPlayers > 6 || definition.minPlayers > definition.maxPlayers) {
      throw new Error(`[GameRegistry] Game "${definition.id}" has an unsupported player range.`);
    }
    if (!VALID_STATUSES.has(definition.status)) {
      throw new Error(`[GameRegistry] Game "${definition.id}" has invalid status "${definition.status}".`);
    }
    if (definition.status === 'ready' && typeof definition.factory !== 'function') {
      throw new Error(`[GameRegistry] Ready game "${definition.id}" must provide a factory().`);
    }

    // Defensive normalization for optional presentation fields.
    definition.icon = definition.icon || '🎮';
    definition.tagline = definition.tagline || '';
    definition.description = definition.description || '';
    definition.rules = Array.isArray(definition.rules) ? [...definition.rules] : [];
    definition.estimatedMinutes = Number.isFinite(definition.estimatedMinutes)
      ? definition.estimatedMinutes
      : 3;

    this._games.set(definition.id, Object.freeze(definition));
    return this;
  }

  has(id) {
    return this._games.has(id);
  }

  get(id) {
    return this._games.get(id) || null;
  }

  getAll() {
    return Array.from(this._games.values());
  }

  getByCategory(category) {
    if (category === 'all') return this.getAll();
    return this.getAll().filter((entry) => entry.category === category);
  }

  getReady() {
    return this.getAll().filter((entry) => entry.status === 'ready');
  }

  getPlayableForCategory(category = 'all') {
    return this.getByCategory(category).filter((entry) => entry.status === 'ready');
  }

  /** Counts used by the filter chips. */
  getCategoryCounts() {
    const counts = { all: this.size };
    for (const id of VALID_CATEGORIES) counts[id] = 0;
    for (const entry of this._games.values()) counts[entry.category] += 1;
    return counts;
  }

  /**
   * Instantiate a ready game. Coming-soon entries intentionally throw instead
   * of returning a fake module, so a UI bug can never launch unfinished code.
   */
  createGame(id) {
    const definition = this._games.get(id);
    if (!definition) throw new Error(`[GameRegistry] Unknown game "${id}".`);
    if (definition.status !== 'ready' || typeof definition.factory !== 'function') {
      throw new Error(`[GameRegistry] Game "${id}" is not playable yet.`);
    }
    const instance = definition.factory();
    if (!instance || typeof instance.init !== 'function') {
      throw new Error(`[GameRegistry] Factory for "${id}" did not return a BaseMiniGame.`);
    }
    return instance;
  }
}

/** Build the registry for the current build with all 33 catalog entries. */
export function createDefaultRegistry() {
  const registry = new GameRegistry(GAME_CATALOG);
  if (registry.size !== 33) {
    console.warn(`[GameRegistry] Expected 33 games in the Micro Chaos catalog, found ${registry.size}.`);
  }
  return registry;
}

export { GAME_CATEGORIES };
