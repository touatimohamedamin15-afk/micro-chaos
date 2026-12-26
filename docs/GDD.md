# Micro Chaos — Game Design Document

**Version:** 0.2 (Phase 1 + Phase 2)  
**Status:** Phase 2 core implemented; **Bluff Bid** is the playable proof-of-concept.  
**Platform:** Mobile-first web app (vanilla ES modules, zero runtime dependencies, no build step).  
**One-liner:** One phone. 34 games. Pass it around, face the bots, or mix friends and AI at the same table.

---

## 1. Vision & Design Pillars

Micro Chaos is a party-game hub for people sharing **one device**. It replaces loose instructions, score sheets, and "whose turn is it?" arguments with a consistent table flow that works for every game in the catalog.

1. **One phone, everyone plays.** 2–6 seats; humans and bots can share the same table.
2. **Three ways to play every game.** `VS AI`, `Pass & Play`, and `Mix Mode` use one setup flow and one rules contract.
3. **No peeking by construction.** Hidden-information games get an automatic, opaque privacy curtain between human turns.
4. **Pause means paused.** Timers, reveals, and bot turns freeze and resume exactly where they stopped.
5. **Arcade energy, zero friction.** Bold high-contrast UI, thick borders, chunky buttons, instant play, no accounts, no installs, no paid or external dependencies.
6. **Fair expansion.** Phase 2 core is built once so Phase 3 games only implement rules and rendering against the same contract.

### Phase boundaries

| Phase | Deliverable | Status |
|---|---|---|
| Phase 1 | GDD, 34-game catalog, information architecture, unified flow | Complete |
| Phase 2 | Working modular core + `PassAndPlayCurtain` + storage + playable proof-of-concept game (**Bluff Bid**) | Complete (this build) |
| Phase 3+ | Remaining 33 catalog games implemented in waves against the contract in §5 | Planned |

**Explicitly out of scope for Phase 2:** implementing all 34 games, online multiplayer, accounts/cloud sync, native wrappers, paid services, and third-party JS/CSS/font dependencies.

---

## 2. Target Audience & Constraints

- **Players:** groups of 2–6 friends/family on a couch, in a car, at a café, or at a party; also solo players practising against bots.
- **Device:** mobile phones first (tested down to ~360 px wide with safe-area insets), then tablets/desktop as progressive enhancement.
- **Session length:** 1–15 minutes per game; instant rematch and one-tap return to the catalog.
- **Network:** after files are loaded, no network is required. No analytics, no remote assets, no external fonts.
- **Persistence:** `localStorage` only, namespaced under `microChaos.hub.v1`; degrades to in-memory if storage is blocked or malformed.
- **Accessibility:** semantic buttons, focus-visible rings, focus traps inside modals/curtain, live regions for turn/score/toast updates, `prefers-reduced-motion` and `prefers-contrast` support.
- **Audio:** optional synthesized WebAudio bleeps (no audio files); global mute persists across sessions.

---

## 3. Play Modes

| Mode | Key | Seats | Humans | Bots | Difficulty | Privacy curtain |
|---|---|---|---|---|---|---|
| **VS AI** | `ai` | `minPlayers–maxPlayers` | 1 (seat 1) | All remaining seats | Easy / Medium / Hard | Never (solo screen) |
| **Pass & Play** | `pass` | `minPlayers–maxPlayers` | All seats | 0 | N/A (hidden) | Before each human turn in hidden-info games |
| **Mix Mode** | `mix` | `minPlayers–maxPlayers` | 1 to `total − 1` (first seats) | Remaining seats | Easy / Medium / Hard | Before each human turn in hidden-info games |

### Setup rules (enforced by `AppUI` and `GameManager._normalizeSetup`)

- Mode must be `ai`, `pass`, or `mix`; total seats must be an integer inside the game's `[minPlayers, maxPlayers]`.
- `ai`: exactly one human name; all other seats become bots.
- `pass`: exactly `totalPlayers` human names; no difficulty selection.
- `mix`: at least one human and at least one bot; `humanNames.length` must equal the chosen human count (1 … total − 1).
- Names: trimmed, 1–14 characters, non-empty, unique case-insensitively (so "Ava" and "ava" collide).
- Difficulties: only `easy`, `medium`, `hard` are accepted (defaults to `easy` defensively).
- Bot names are generated deterministically from `Nova, Rex, Mika, Zed, Pip`; duplicates against human names get a numeric suffix.
- Seats receive fixed colors: `#ffd23f`, `#ff6b6b`, `#35e3c3`, `#9b8cff`, `#ff9f43`, `#6ee7ff`.
- Defaults on opening setup: mode `ai`, difficulty `medium`, total seats `clamp(3, minPlayers, maxPlayers)`.
- Recent human names prefill the roster (newest first); empty seats fall back to `You` / `Player N`.

---

## 4. Unified User Flow

### 4.1 State machine (`GameManager`)

```
                 ┌─────────── closeSetup / brand ───────────┐
                 ▼                                          │
   ┌──────┐   openSetup   ┌───────┐   startGame   ┌─────────┴──┐
   │ HOME │ ────────────▶ │ SETUP │ ────────────▶ │  PLAYING   │ ◀──────┐
   └──────┘               └───────┘               └─────┬──────┘        │
      ▲                                             │    │               │
      │                            pauseGame        │    │ turn needs    │
      │                                             ▼    │ curtain       │
      │                                        ┌─────────┐│               │
      │                                        │ PAUSED  ││               │
      │                                        └────┬────┘│               │
      │                                    resume   │     ▼               │
      │                                        └────▶│ ┌──────────────┐  │
      │                                              │ │ PASS_CURTAIN │──┘ ready
      │                                              │ └──────┬───────┘
      │                                              ▼        │ quit
      │                                        ┌──────────┐   │
      └─────────────── goHome / quit ─────────│  RESULT  │◀──┘ (also from PLAYING)
                 ▲                             └────┬─────┘
                 │                                  │ rematch
                 └──────── nextGame / goHome ──────┴──────▶ PLAYING
```

`HOME → SETUP → PLAYING` is the only forward path. `PASS_CURTAIN` can be entered from `PLAYING` (turn handoff) or during launch after `init()` but before `start()` (initial hidden pick). `RESULT` may go to `PLAYING` (rematch with identical normalized setup), `HOME`, or `SETUP` (allowed by table; UI flow uses `HOME`).

`document.body.dataset.gameState` mirrors the current state for CSS (e.g., hides the hub header during play). The header reflows and modals lock body scroll via `body.modal-open`; the privacy curtain uses `body.curtain-open`.

### 4.2 Primary journeys

1. **Browse → play a demo:** HOME → filter chips (`All / Arcade / Board & Card / Social`) → click **Bluff Bid** or hero **Play Bluff Bid** → setup sheet → Start → game (with initial curtain if `pass`/`mix`) → pause/resume or finish → result overlay → **Rematch**, **Next game** (returns to hub scrolled to catalog), or **Back to hub**.
2. **Coming-soon game:** tapping any of the 33 `coming_soon` cards never leaves HOME; a toast explains the game is coming soon and points at the ready game.
3. **Cancel setup:** Cancel, ×, backdrop, or Escape calls `GameManager.closeSetup()` and restores the exact HOME scroll position.
4. **Pause:** pause button or tab/app hidden (`visibilitychange` → hidden) pauses a `PLAYING` game. Pause sheet offers Resume, How to play, Quit to hub. Timers freeze; resuming continues remaining time.
5. **How to play:** available on HOME (house rules) and in-game/pause (rules + seats + privacy note for the active game).
6. **Stats:** header trophy button opens Hall of Chaos (session totals + per-game records + recent names + empty state CTA).

### 4.3 Launch pipeline (`GameManager._launch`)

1. Validate definition (`status === 'ready'`) and normalize setup; build players; bump session token (invalidates stale async curtains).
2. Hide prior curtain/overlays, destroy any previous game instance, clear the mount node via `ui.showGame`.
3. Create game from registry factory, call `game.init(mount, config)` with callbacks bound to the session token.
4. Transition to `PLAYING`, render HUD, remember human names.
5. If the first player needs a curtain → transition `PASS_CURTAIN` and await initial curtain; on `ready` transition to `PLAYING`, call `game.start()`. Otherwise call `game.start()` immediately (VS AI never shows a curtain).
6. Any thrown error destroys the half-initialized game, returns to `HOME`, and shows an error toast.

### 4.4 Rematch & exit

- `rematch()` reuses the stored normalized setup exactly (same seats, names, mode, difficulty) from `RESULT → PLAYING`.
- `nextGame()` / `goHome({ scrollToCatalog: true })` resets to HOME and scrolls the catalog into view.
- `goHome()` from any active state increments the session token **before** hiding the curtain/destroying the game, so pending curtain promises are ignored. It also clears `_lastSetup`, `_session`, and the mount.
- `dispose()` removes the global `visibilitychange` listener, hides the curtain, destroys the game, and disposes audio (wired to `pagehide` in `main.js`).

---

## 5. Standardized Mini-Game Contract

Every catalog entry declares its definition in `js/data/gameCatalog.js`; the registry validates it and creates instances through `factory`. All games extend `BaseMiniGame`.

### 5.1 Definition schema (`GameRegistry`)

| Field | Type | Rules |
|---|---|---|
| `id` | string | unique kebab-case identifier |
| `title` | string | display name |
| `category` | `arcade` \| `board` \| `social` | drives badges/accents |
| `minPlayers`, `maxPlayers` | integers | `2 ≤ min ≤ max ≤ 6` |
| `hasHiddenInfo` | boolean | true → privacy curtain in Pass & Play and Mix Mode |
| `aiSupported` | boolean | Phase 2 catalog sets all true |
| `status` | `ready` \| `coming_soon` | only `ready` can launch |
| `icon`, `tagline`, `description`, `estimatedMinutes` | strings/number | catalog + help presentation |
| `rules` | string[] | shown in setup help sheet |
| `factory` | `() => BaseMiniGame` | required when `status === 'ready'` |

`createDefaultRegistry()` registers all 34 entries; `GameRegistry.createGame(id)` enforces that the game is ready and that the factory returns a `BaseMiniGame` instance.

### 5.2 Lifecycle

```
new Game() ──init(container, config)──▶ initialized ──start()──▶ playing ⇄ paused
                                                                    │
                                                                    ▼
                                                                destroyed (idempotent)
```

| Method | Owner | Behaviour |
|---|---|---|
| `init(container, config)` | `GameManager` | One-time mount. Validates container and ≥2 players. Stores config, calls `onInit()`. |
| `start()` | `GameManager` | Only from `initialized`. Sets `playing`, calls `onStart()`. |
| `beginTurn(playerOrId)` | `GameManager` | Sets `activePlayer`, calls `onTurnStart(player)`. Called after launch/AI turns or after the curtain unlocks. |
| `pause()` / `resume()` | `GameManager` | `playing → paused` freezes all tracked timers, cancels tracked rAF, calls `onPause()`. Resume calls `onResume()`, then re-arms timers with remaining time. |
| `destroy()` | `GameManager` | Idempotent; calls `onDestroy()`, clears timers/rAF/listeners, empties the mount, nulls references. |

**Subclass hooks**

- Required: `onInit()`, `onStart()`, `onDestroy()`.
- Optional: `onTurnStart(player)`, `onPause()`, `onResume()`.

**Callbacks given to the game (`config.callbacks`)**

| Callback | Signature | Meaning |
|---|---|---|
| `onScoreUpdate` | `(playerId, score)` | Persist/reflect a new total; manager updates HUD and bumps the chip. |
| `onTurnEnd` | `(nextPlayerOrId)` | Current turn is over. The game **must stop here** and must not start the next turn itself. |
| `onGameOver` | `(results)` | Final results; emitted at most once. Manager normalizes, persists, and shows RESULT. |

**Tracked helpers (mandatory for anything asynchronous)**

- `setGameTimeout(cb, delay)` / `clearGameTimeout(id)`
- `setGameInterval(cb, delay)` / `clearGameInterval(id)`
- `clearGameTimer(id)`
- `requestGameFrame(cb)` / `cancelGameFrame(id)`
- `listen(target, type, handler, options)` → returns remover; all listeners removed on destroy.
- `getPlayer(id)`, `emitScoreUpdate`, `emitTurnEnd`, `emitGameOver`.

Games must not use bare `setTimeout`, `setInterval`, `requestAnimationFrame`, or unremoved listeners, or pause/destroy guarantees break.

### 5.3 Turn ownership protocol (critical)

1. A game commits its local turn result and calls `emitTurnEnd(nextPlayer)`.
2. The game stops. `GameManager._handleTurnEnd` validates the next player and updates `activePlayerId`.
3. If no curtain is needed (AI turn, VS AI mode, or non-hidden game), the manager calls `game.beginTurn(nextPlayer)` synchronously.
4. If a curtain is needed, the manager pauses the game, transitions to `PASS_CURTAIN`, shows the curtain, and — on **I'm Ready** — transitions to `PLAYING`, calls `game.resume()`, then `game.beginTurn(nextPlayer)`.
5. A hidden-information game with a human first player also gets an initial curtain **before** `start()`; `start()` runs only after the first ready confirmation.

This keeps turn order in one place, removes timer races around privacy screens, and guarantees the curtain is never bypassed by an eager game timer.

### 5.4 Normalized results contract

`emitGameOver` accepts:

```js
{
  players: [{ id, score }],      // optional; unknown scores fall back to session scores
  winnerIds: ['p1', ...],        // optional; otherwise highest positive score(s), [] when top score is 0
  rounds: 3,                     // optional number
  summary: '...',                // optional sentence for the result overlay
  meta: { ... }                  // optional game-specific receipts (e.g. winningNumbers)
}
```

The manager sorts by score (ties share rank), computes `newHighScore`/`previousBest` via storage, attaches mode/title/icon/duration, then emits the full result object to `AppUI.showResult`.

---

## 6. Pass & Play Privacy Protocol

### 6.1 Trigger condition

```
needsCurtain(player) = definition.hasHiddenInfo
                    && session.mode !== 'ai'
                    && player.isAI === false
```

- A hidden-info game in **Pass & Play** or **Mix Mode** triggers the curtain before **every human turn**, including the opening turn of the match and the opening turn of later rounds.
- **AI turns never trigger it** — even in Mix Mode. The bots act on the same shared screen while the state remains `PLAYING`.
- Hidden-info games played in **VS AI** never trigger it (only one human is looking).
- The check lives exclusively in `GameManager._needsCurtain`; UI code never decides privacy.

### 6.2 Curtain experience (`PassAndPlayCurtain`)

- Full-viewport fixed overlay (`z-index: 400`, `position: fixed`, opaque layered background, opacity 1) above header, game, and modals; the hub is additionally marked `inert` so taps/keystrokes cannot reach playfield controls behind it.
- Copy shows the next player's name, game title, privacy explanation, and a single primary button **“I’m Ready →”**. “Quit game” is a secondary text button.
- Opening the curtain sets `aria-hidden="false"`, `body.curtain-open` (scroll lock), focuses **I’m Ready** after paint, and traps Tab between Ready and Quit.
- Resolves its promise with `'ready' | 'quit' | 'dismissed'`. `hide()`/`destroy()` resolve any pending promise as `'dismissed'`. Previous focus is restored after closing.
- **No secrets are rendered while covered:** during an inter-turn curtain the game is in `paused` lifecycle and the stage shows only the sealed/lock or waiting panel; during the initial curtain `start()` has not run and the stage is empty.
- **Token invalidation:** `GameManager` increments `session.token`/`turnSerial` on exit or rematch. When a curtain promise resolves, `_isCurrent(session, game, serial)` rejects stale outcomes before resuming or starting.

### 6.3 Turn-boundary sequence (hidden info, human next)

1. Active player locks/submits their move privately.
2. Game emits `onTurnEnd(nextPlayer)` and stops.
3. Manager updates HUD active seat, calls `game.pause()` (freezing timers), transitions to `PASS_CURTAIN`.
4. Curtain covers screen; app root is inert; body scroll locked; Ready focused.
5. Next player confirms **I’m Ready** (or Quit → `goHome()`).
6. Manager transitions to `PLAYING`, calls `game.resume()`, then `game.beginTurn(nextPlayer)`.
7. Game renders only the new active player’s private information and starts their timer.

### 6.4 Game-specific privacy notes

| Game | Why privacy matters | Required handling behind the curtain |
|---|---|---|
| **Chkoba** | Each player holds a private 4-card hand; table captures and pile state are public. | Hand fan and any "capture hint" UI are cleared/hidden on `onTurnStart` for the incoming player; never leave the previous player's hand in the DOM. Before showing cards, render a generic hand-back/“Player X’s turn” placeholder while curtain is up. Discard/pile and score are public and may remain. |
| **Domino** | Private hands (up to 7 tiles each); the boneyard/remaining count is public, tile faces are not. | Hand tiles (and pip values/filter highlights) must be absent from the stage until Ready. If the draw pile auto-draw reveals tiles, reveal only to the current human after `beginTurn`. AI hands stay face-down in Mix Mode; only the played tile enters public board state. |
| **Mr. White** | One secret word is shown to everyone except Mr. White; role reveal is private per device pass. | Use the **initial curtain before first reveal**; each player taps through a personal role/word card, then a curtain handoff before the next player's reveal. A player may see “You are Mr. White — you do not know the word” (never the word). After all reveals, hide role cards until voting; do not list the word in public clue phase. Include a "put the phone face down" prompt. |
| **Mafia** | Role cards (Mafia, Detective/Doctor, Town) and night actions are private; day discussion is public. | Initial curtain per player for role reveal (one at a time with curtain between). Night phase: curtain before waking each role/player for their secret action; role UI must be passive until that player's turn. Day phase is public. Elimination reveal must not expose unused roles. In Mix Mode bots are valid role holders and never trigger the curtain; their secret actions stay hidden. |

**Patterns for the other 12 hidden-info catalog games**

- **Hand-based card games** (`color-clash`, `memory-match` if hands/memory privatised): same as Domino/Chkoba — wipe the previous hand before the curtain, render current hand only in `onTurnStart`.
- **Single-device secret choice/word reveals** (`penalty-shootout`, `bomb-tag`, `spyfall`, `undercover`, `charades`, `truth-or-dare`, `would-you-rather`, `never-have-i-ever`, `codenames`): reveal one player's prompt/secret at a time; insert a curtain handoff between people; when a single shared decision is made secretly (e.g., votes), open the curtain, collect it, and hand over before revealing results.
- **Bluff Bid**: secret number grid is rendered only for the active human; AI bids never appear until the round reveal; the reveal panel is public.

### 6.5 Anti-leak checklist for new games

- [ ] No private value appears in the DOM before the curtain clears (`innerText`, attributes, `aria-label`, `data-*`, or CSS content).
- [ ] Previous player's private UI is replaced with a neutral waiting/sealed panel at turn end.
- [ ] All turn delays use tracked timers so pause freezes them.
- [ ] The game never calls `beginTurn` itself; only `emitTurnEnd`.
- [ ] `hasHiddenInfo` is `true` in the catalog for any game with per-player secrets.
- [ ] Multi-step reveals (role → role → role) request a curtain between each private screen, not only at turn boundaries.

---

## 7. Proof-of-Concept Game: Bluff Bid

- **Catalog id:** `bluff-bid` · **Category:** Social Deduction & Party · **Seats:** 2–6 · **Hidden info:** Yes · **AI:** Yes · **Duration:** ~4 min.
- **Premise:** A three-round duel of secret bids. Lock a number from 1 to 20; only a number nobody else copied can score.
- **Rules**
  1. Each round each player secretly picks an integer from **1 to 20**.
  2. The **highest number picked by exactly one player** earns that player **+3 points**.
  3. If every picked number is shared (no unique pick), the round scores nothing.
  4. After **3 rounds**, highest total wins; ties are shared. A match where nobody scores at all is a no-contest round.
- **Turn order:** round 1 starts at seat 1; each later round rotates the opener by one seat (`(round − 1) % players.length`) so no seat keeps first-mover advantage.
- **Round anatomy:** private 5×4 pick grid (1–20) → selection note + **Lock in** → sealed handoff panel (`TURN_HANDOFF_MS = 420 ms`) → next player/AI → round reveal (`REVEAL_MS = 2500 ms`, all picks sorted high-to-low with the round winner highlighted) → next round or final result.
- **HUD integration:** score chip bump on `emitScoreUpdate`; active chip/turn indicator driven by manager; paused root dims the stage.
- **Privacy behavior verified:** initial curtain for first human in pass/mix; curtain before each later human turn; zero curtains during AI-only turns or VS AI.
- **Result receipts:** mode/difficulty, table composition, rounds, match time, and winning numbers (`meta.winningNumbers`).
- **Why this game proves the core:** it exercises hidden information, every mode, both human and AI turn sources, tracked timers, scoring calls, pause/resume, rematch, quit, results, and clean destroy.

### Bluff Bid AI behaviour (`MockTestGame._chooseAI`)

| Difficulty | Policy | Timing |
|---|---|---|
| **Easy** | Uniform random 1–20. | 1000–1500 ms |
| **Medium** | Weighted toward the top half (1–5: ×0.7, 6–12: ×1.2, 13–20: ×1.9); dampens repeats of last round's numbers (×0.55) and recent winning numbers (×0.35); avoids own previous pick (×0.12). | 800–1200 ms |
| **Hard** | Strong high-number bias (1–5: ×0.25, 6–10: ×0.65, 11–15: ×1.5, 16–20: ×2.6) with an extra nudge on 19 (×1.15), avoids recent winners harder (×0.18), trims repeats (×0.7), and avoids its own prior pick (×0.12). | 600–950 ms |

All AI choices still stay in 1–20 and can bluff low occasionally; difficulty is expressed through distribution, not cheating or reading human picks.

---

## 8. AI Difficulty Framework (all 34 games)

Global rule: **Easy** is forgiving and readable, **Medium** punishes obvious patterns while leaving openings, **Hard** is optimal-ish and adapts to history. No difficulty ever sees hidden human input or bypasses the privacy curtain. AI turns in Pass & Play/Mix never trigger the curtain.

| Category | Easy | Medium | Hard | Representative application |
|---|---|---|---|---|
| **Quick Action & Arcade** (reaction, timing, physics) | Slower reactions, wider timing windows, frequent misses, predictable patterns. | Average human reaction band, occasional feints, capitalises on repeated player habits. | Near-frame-perfect timing, feints, tracks player patterns and punishes openings. | **Sumo Wrestling:** pushes in bursts, Hard times counters. **Reaction Duel:** Easy false-starts sometimes; Hard waits for green and reacts fastest. **Air Hockey / Hoop Shot / Penalty Shootout:** aim jitter shrinks; Hard anticipates shot placement. **Bomb Tag:** Hard passes fastest under pressure. |
| **Classic Board & Card** (turn-based strategy, dice, hands) | Random legal moves / shallow 1-ply checks; misses tactical captures. | 2-ply heuristics: takes immediate captures, blocks threats, values centre/position; avoids known blunders. | Deeper search or tuned evaluation: multi-move traps, card-counting where legal, strong endgame; handles hidden hands only via public information. | **Chess/Checkers/Connect Four/Othello:** minimax depth/heuristic quality. **Ludo/Snakes & Ladders/Backgammon:** dice decisions (e.g. bearing off) improve; dice remain random. **Domino/Chkoba/Color Clash:** card-counting from played tiles/cards only. **Tic-Tac-Toe:** Hard never loses; Easy picks randomly. |
| **Social Deduction & Party** (information asymmetry, bluffing, voting) | Random answers/accusations; inconsistent logic; may make obvious tells. | Uses public clues/tiles, weights recent evidence, avoids repeats; bluffs occasionally. | Pattern-aware, avoids recent/known outcomes, balances deception and deduction, tracks votes and inconsistencies. | **Bluff Bid:** weighted high unique bids with history avoidance. **Mr. White/Undercover/Spyfall:** clue specificity/abstraction varies; Hard detects vague clues and defends convincingly. **Mafia:** Hard fake-claims coherently, protects teammates, votes with momentum. **Codenames:** spymaster picks multi-word cliques; Hard avoids assassin and opponent words. **Charades/Party prompts:** bot takes performer/guesser role only with predefined non-private prompts. |

**Implementation expectations per difficulty tier**

- **Easy:** low branching factor / random legal choice with simple guardrails; slower pacing; telegraphs intent.
- **Medium:** weighted heuristics, basic lookahead/memory, avoids repeating the exact previous mistake/pick.
- **Hard:** deeper lookahead or history-conditioned weights, adapts across rounds, minimal deliberate blunders, tighter timing; must still respect hidden-information boundaries.

---

## 9. The 34-Game Catalog

**Distribution:** 12 Arcade · 12 Board & Card · 10 Social (34 total). **16 hidden-information games**, **18 open-information games**; all list `aiSupported: true`. One game is `ready` (**Bluff Bid**); 33 are `coming_soon` and intentionally locked behind an informational toast.

### 9.1 Quick Action & Arcade (12)

| id | Game | Players | Hidden | AI | Status | Min | Hook |
|---|---|---|---|---|---|---|---|
| `sumo-wrestling` | 🤼 Sumo Wrestling | 2 | No | Yes | Coming soon | 2 | Shove. Hold. Repeat. |
| `tank-battle` | 💥 Tank Battle | 2–4 | No | Yes | Coming soon | 3 | One shell. One chance. |
| `mini-football` | ⚽ Mini Football | 2 | No | Yes | Coming soon | 4 | Two buttons. Total chaos. |
| `darts` | 🎯 Darts | 2–4 | No | Yes | Coming soon | 4 | Aim for the impossible. |
| `top-down-racing` | 🏎️ Top-Down Racing | 2–4 | No | Yes | Coming soon | 3 | Drift. Dodge. Dominate. |
| `arm-wrestling` | 💪 Arm Wrestling | 2 | No | Yes | Coming soon | 1 | Mash. Sweat. Win. |
| `penalty-shootout` | 🥅 Penalty Shootout | 2 | Yes | Yes | Coming soon | 3 | Nerves of steel. |
| `hoop-shot` | 🏀 Hoop Shot | 2–4 | No | Yes | Coming soon | 2 | Bounce. Swish. Repeat. |
| `air-hockey` | 🏒 Air Hockey | 2 | No | Yes | Coming soon | 3 | Fast hands only. |
| `bomb-tag` | 🧨 Bomb Tag | 2–6 | Yes | Yes | Coming soon | 2 | Don't be holding it. |
| `stack-rush` | 🧱 Stack Rush | 2–4 | No | Yes | Coming soon | 2 | Build high. Don’t blink. |
| `reaction-duel` | ⚡ Reaction Duel | 2–6 | No | Yes | Coming soon | 2 | First tap wins. |

### 9.2 Classic Board & Card (12)

| id | Game | Players | Hidden | AI | Status | Min | Hook |
|---|---|---|---|---|---|---|---|
| `chkoba` | 🃏 Chkoba | 2–4 | Yes | Yes | Coming soon | 8 | The Lebanese classic. |
| `domino` | 🁫 Domino | 2–4 | Yes | Yes | Coming soon | 7 | Match the ends. |
| `ludo` | 🎲 Ludo | 2–4 | No | Yes | Coming soon | 10 | Roll. Chase. Home. |
| `backgammon` | 🎲 Backgammon | 2 | No | Yes | Coming soon | 9 | The original risk engine. |
| `checkers` | ⚪ Checkers | 2 | No | Yes | Coming soon | 6 | Jump or be jumped. |
| `chess` | ♟️ Chess | 2 | No | Yes | Coming soon | 15 | Think three moves ahead. |
| `othello` | ⚫ Othello | 2 | No | Yes | Coming soon | 6 | Flip the board. |
| `connect-four` | 🔴 Connect Four | 2 | No | Yes | Coming soon | 4 | Four in a row. |
| `tic-tac-toe` | ❌ Tic-Tac-Toe | 2 | No | Yes | Coming soon | 2 | Three is enough. |
| `snakes-ladders` | 🐍 Snakes & Ladders | 2–4 | No | Yes | Coming soon | 6 | Climb or slide. |
| `memory-match` | 🧠 Memory Match | 2–4 | Yes | Yes | Coming soon | 5 | Remember everything. |
| `color-clash` | 🌈 Color Clash | 2–6 | Yes | Yes | Coming soon | 6 | Match colors, hide cards. |

### 9.3 Social Deduction & Party (10)

| id | Game | Players | Hidden | AI | Status | Min | Hook |
|---|---|---|---|---|---|---|---|
| `mr-white` | 🕵️ Mr. White | 4–6 | Yes | Yes | Coming soon | 8 | Who knows too little? |
| `mafia` | 🎭 Mafia | 5–6 | Yes | Yes | Coming soon | 12 | Trust nobody. |
| `spyfall` | 🕶️ Spyfall | 3–6 | Yes | Yes | Coming soon | 7 | One of you is lost. |
| `undercover` | 🪪 Undercover | 4–6 | Yes | Yes | Coming soon | 7 | Almost the same word. |
| `charades` | 🎬 Charades | 2–6 | Yes | Yes | Coming soon | 6 | Act fast. Guess faster. |
| `truth-or-dare` | 😈 Truth or Dare | 2–6 | Yes | Yes | Coming soon | 8 | No safe answers. |
| `would-you-rather` | 🤔 Would You Rather | 2–6 | Yes | Yes | Coming soon | 6 | Impossible choices. |
| `never-have-i-ever` | 🙈 Never Have I Ever | 3–6 | Yes | Yes | Coming soon | 7 | Honesty is optional. |
| `codenames` | 🗝️ Codenames | 4–6 | Yes | Yes | Coming soon | 10 | One word. Many traps. |
| `bluff-bid` | 🤫 Bluff Bid | 2–6 | Yes | Yes | **Ready** | 4 | Highest unique wins. |

Each catalog definition also carries a short description and 3–4 rule bullets surfaced in setup/help.

---

## 10. UI / UX & Visual System

### 10.1 Visual language

- **Mood:** bold neo-arcade / party zine. Deep ink backgrounds (`#090713`, `#141026`) with radial aurora glows; warm paper sheets (`#fff8ea`); thick 2.5–3 px ink borders; hard offset shadows (`4px 4px 0 var(--ink)`).
- **Category accents:** Arcade = yellow `#ffd23f`, Board & Card = teal `#35e3c3`, Social = pink `#ff6b9d`; secondary highlights violet `#9b8cff`, coral `#ff5d73`, orange `#ff9f43`.
- **Type:** display stack `"Arial Black", "Arial Bold", Impact, system-ui` with tight tracking for titles; system body stack for speed/offline reliability (no web fonts).
- **Components:** sticker hero collage, sticky header with sound toggle + stats, sticky filter chips, 2-column mobile game cards (3–4 columns wider), bottom sheets for setup, centered sheets for pause/help/stats, full-screen result card with confetti, full-screen privacy curtain.
- **Motion:** card lift, chip bump, sheet pop/slide-up, shake on validation error, stage transitions, result pop/confetti, orbit spinner, curtain fade/lid blink. All are disabled/reduced under `prefers-reduced-motion`.

### 10.2 Screens & controls

| Screen/layer | Key elements | Notes |
|---|---|---|
| **HOME** | Brand, sound toggle, stats button, hero (eyebrow, headline, CTA Play Bluff Bid, How it works), mode strip, catalog heading + count, filter tabs, 34-card grid, footer | Filter selection survives setup round-trip; cancel restores scroll. |
| **SETUP sheet** | Game header, mode tabs, seat stepper, Mix human stepper (mix only), roster (human inputs + bot rows), difficulty segmented control (when bots exist), privacy preview, inline error, Cancel / Start | Inputs update initials live; validation marks invalid seats and focuses first error. |
| **GAME shell** | Pause button, category badge + title, help button, mode pill, turn indicator, horizontal scoreboard, game mount, tip line | Hub header hidden; body state `PLAYING`. |
| **PAUSE sheet** | Pause title, game/mode summary, Resume, How to play, Quit to hub, backdrop | Escape closes help first if stacked; otherwise resumes. |
| **RESULT overlay** | Kicker, icon, headline, summary, new-best pill, ranked roster (winner tags, bot difficulty, points), expandable Match receipts, Rematch / Next game, Back to hub | Confetti, category-colored shadow; shared/no-contest copy variants. |
| **STATS sheet** | 4 overview counters, per-game records (plays, human/bot wins, best human score + holder), recent players, footnote; empty-state CTA | Reads `StorageManager` on open. |
| **HELP sheet** | Contextual kicker/title, rules blocks | Stack topmost above pause; closes on Escape/backdrop/buttons. |
| **PRIVACY CURTAIN** | Privacy kicker, eye illustration, “Pass the device to {name}”, copy, game chip, rule divider, **I’m Ready**, Quit game | Opaque; app inert; focus trapped. |
| **TOAST** | Icon + message, auto-dismiss 3.4 s | Tones: info/error/success; used for coming-soon, launch errors, recovery. |

### 10.3 Accessibility notes

- Native `<button>`s for all pointer targets; inputs have labels/aria-labels; current mode/difficulty reflected with `aria-selected`/`aria-pressed`.
- Turn indicator and score chips use `aria-live="polite"`/descriptive labels; toasts are `role="status"`.
- Visible `:focus-visible` outlines (dark outlines inside paper sheets); focus moves to a logical control on modal open and returns on close.
- Modals trap Tab/Shift+Tab; Escape closes the topmost layer in order help → stats → setup → pause. Curtain traps focus independently and ignores Escape.
- Decorative emoji/icons are `aria-hidden`; skip link jumps to `#catalog`; reduced-motion and high-contrast media queries.

---

## 11. Technical Architecture

### 11.1 File map

```
index.html                    Static shell: header, home, game HUD, all overlays/curtain/toast
assets/styles.css             Mobile-first design system, components, animations, accessibility
js/
  main.js                     Composition root; wires registry/storage/sound/UI/curtain/manager; pagehide dispose
  data/gameCatalog.js         34 frozen definitions, GAME_CATEGORIES, PLAYABLE_GAME_IDS
  core/
    GameRegistry.js           Validation, category queries, ready queries, createGame()
    GameManager.js            State machine, launch/rematch/quit/pause, turn & curtain routing, result normalization
    BaseMiniGame.js           Lifecycle, tracked timers/rAF/listeners, callback emitters
    PassAndPlayCurtain.js     Opaque overlay controller with promise API + focus trap/inert
    StorageManager.js         Versioned localStorage + safe fallback + stats aggregation
    SoundManager.js           Lazy WebAudio synthesized bleeps, persisted mute
  games/
    MockTestGame.js           Bluff Bid proof-of-concept
  ui/
    AppUI.js                  DOM controller: catalog, setup form/validation, HUD, modals, stats/help, toasts, Escape/Tab
    renderers.js              Pure-ish DOM builders: cards, chips, scoreboard, results, receipts, stats, help
  utils/
    dom.js                    `$`, `$$`, `el`, `clear`, `escapeHTML`, `initials`, `clamp`, `nextPaint`
    random.js                 `randomInt`, `pick`, `shuffle`, `weightedPick`
docs/GDD.md                   This document
README.md                     Run instructions, controls, verification smoke checks
server.js                     Optional zero-dependency local static server (npm start / node server.js)
```

### 11.2 Dependency direction

```
gameCatalog ──▶ MockTestGame ──▶ BaseMiniGame ──▶ utils
      │
GameRegistry ──▶ GameManager ──▶ { StorageManager, SoundManager, PassAndPlayCurtain, AppUI }
                       │                                      │
                   main.js ───────────────────────────────────┴──▶ index.html + styles.css
```

- `AppUI` never owns game state; it forwards commands to `GameManager` and renders the data it is given.
- `GameManager` never touches raw DOM selectors; all UI goes through `ui.*` and `curtain.*`.
- Games never import `GameManager` or storage; they only see the callback config and helpers.

### 11.3 Persistence schema (`localStorage["microChaos.hub.v1"]`)

```json
{
  "version": 1,
  "settings": { "sound": true },
  "recentPlayers": ["Ava", "Ben", "Cy"],
  "games": {
    "bluff-bid": {
      "plays": 4,
      "humanWins": 3,
      "aiWins": 1,
      "draws": 0,
      "bestHumanScore": 6,
      "bestPlayer": "Ava",
      "lastPlayed": 1797627523018,
      "lastMode": "mix"
    }
  }
}
```

- Load is defensive: malformed JSON, wrong types, missing fields fall back per-field, never crashing boot.
- `recordGameResult`: increments plays; any human winner counts as a human win; otherwise any AI winner counts as a bot win; otherwise a draw. Best human score updates only on strictly higher score (first result sets it).
- Recent players: trimmed, case-insensitively unique, newest first, capped at 12.
- Storage failures (private mode, quota) log a warning and fall back to in-memory data.

### 11.4 Sound & error handling

- `SoundManager` lazily creates an `AudioContext` on unlock/first play and synthesizes short tones for `click | select | lock | curtain | reveal | win | error` (and `play(name)` safely ignores unknown names). Audio failures never interrupt gameplay.
- All game callbacks are token-guarded. Curtain callbacks validate session, game identity, state, and turn serial.
- Launch errors, timer callback errors, and fatal manager errors are caught; fatal errors destroy the game, invalidate pending async work, return HOME, and toast the user.
- `pagehide` triggers `manager.dispose()`.

---

## 12. QA & Acceptance Checklist

### 12.1 Automated/structural checks available without Node

This environment may not have Node; the app is plain ES modules and runs from any static HTTP server (see README). Browser verification is performed in the in-app browser with `window.__MICRO_CHAOS__` exposed for inspection.

### 12.2 Acceptance checklist (Phase 2)

**Registry & catalog**

- [x] 34 games registered: 12 arcade + 12 board + 10 social.
- [x] Every entry has `id`, `title`, `category`, `minPlayers`, `maxPlayers`, `hasHiddenInfo`, `aiSupported`, `status`.
- [x] Exactly one `ready` entry (`bluff-bid`); 33 `coming_soon`.
- [x] Coming-soon card click stays on HOME and shows an explanatory toast.
- [x] Filters (All/Arcade/Board & Card/Social) show correct counts (34/12/12/10) and empty state is available defensively.

**State machine / navigation**

- [x] `HOME ↔ SETUP`, `SETUP → PLAYING`, `PLAYING ⇄ PAUSED`, `PLAYING → PASS_CURTAIN → PLAYING`, `PLAYING → RESULT`, `RESULT → PLAYING (rematch)`, `RESULT → HOME`, any active → `HOME`.
- [x] Illegal transitions throw (developer safety); `goHome` invalidates tokens before hiding curtain/destroying game.
- [x] Cancel / × / backdrop / Escape closes setup and restores HOME scroll.
- [x] Rematch uses identical seats, names, mode, and difficulty; scores reset to 0.
- [x] Next game returns HOME scrolled to the catalog; Back to hub returns HOME top.

**Modes**

- [x] VS AI: 1 human + 1–5 bots, no privacy curtain, easy/medium/hard selectable and persisted for the match.
- [x] Pass & Play: all seats human, difficulty hidden, curtain before every human turn in hidden-info games (initial + inter-turn).
- [x] Mix Mode: humans in first seats, bots fill remainder; human stepper bounds 1…total−1; curtain only for humans, never for bots.
- [x] Difficulty segment hidden when no bots; privacy preview shown only for hidden-info games outside VS AI.

**Bluff Bid / MockTestGame**

- [x] 3 rounds; picks 1–20; highest unique pick earns +3; all-shared round scores nothing; highest total wins; ties shared.
- [x] Lock-in flow, 420 ms handoff, 2500 ms reveal, rotating round opener.
- [x] AI easy/medium/hard branches run through tracked timers and produce legal picks (1–20).
- [x] Pause during a pending handoff/AI timer freezes the timer; resume continues from remaining time.
- [x] Destroy clears mount, timers, delegated listener, and in-flight game reference; no console errors on result/rematch/quit.
- [x] Shared victory (2+ winners), human winner, bot winner, and no-winner copy variants exist in UI builders.

**Privacy curtain**

- [x] Full-screen, fixed, opaque overlay above all app chrome; app root inert; body scroll locked while open.
- [x] Initial curtain appears before `start()` for hidden-info Pass & Play / Mix; stage is empty until ready.
- [x] Inter-turn curtain appears after `onTurnEnd` for the next human; game lifecycle is `paused` while covered.
- [x] “I’m Ready” resolves, resumes, and begins next turn; “Quit game” returns HOME with clean teardown.
- [x] AI turns in Mix Mode never show the curtain and run with `state === PLAYING`, `curtainHidden === true`, `inert === false`.
- [x] Focus moves to Ready, Tab is trapped, focus restored afterward; Escape does not dismiss the curtain.
- [x] Stale curtain callbacks after quit/rematch are ignored via session token/serial validation.

**Pause / help / stats / audio**

- [x] Pause sheet shows game, mode/difficulty, seat/human counts; Resume, How to play, Quit work.
- [x] `visibilitychange` to hidden auto-pauses; returning visible does not auto-resume.
- [x] Help over pause: Escape closes help only, second Escape resumes; focus restoration verified.
- [x] In-game help lists game rules and privacy behavior; house rules explain modes + privacy.
- [x] Stats overview counts and per-game stats update after matches; empty state CTA opens setup for Bluff Bid.
- [x] Sound toggle persists through reload, updates icon state (`data-enabled`, `aria-pressed`, label) and SoundManager; localStorage stats/recents survive reload.

**Security / robustness**

- [x] All user-entered names rendered with `textContent`/DOM APIs (no innerHTML injection).
- [x] Setup validation rejects empty, >14 chars, and case-insensitive duplicate names.
- [x] Refresh/reload with malformed localStorage degrades gracefully; storage write failures are caught.
- [x] No external fonts, scripts, images, CDNs, or paid dependencies; favicon is inline data URI.
- [x] Reduced-motion media query suppresses animations/confetti; focus-visible outlines present.

**Manual test hints**

1. Use a local HTTP server (ES modules do not load from `file://`). See `README.md`.
2. Watch DevTools console for zero errors during: launch VS AI, lock/next-AI/reveal, remind tie, pass-and-play curtain handoffs, mix mode AI turns, rematch, pause/quit.
3. In the console: `__MICRO_CHAOS__.manager.state`, `__MICRO_CHAOS__.registry.size`, `__MICRO_CHAOS__.storage.getSummary()`, `localStorage.getItem('microChaos.hub.v1')`.

---

## 13. Roadmap

| Phase | Scope |
|---|---|
| **Phase 3A** | Implement 2–3 games per category against §5–§6; extract shared card/hand render helpers if duplication appears. |
| **Phase 3B** | Fill remaining arcade and board/card titles; add per-game rule copy review and mobile layout passes. |
| **Phase 3C** | Implement hidden-role social games (Mr. White, Mafia, Spyfall, Undercover, Codenames etc.) using multi-step forced reveal + curtain handoffs. |
| **Later** | Optional shared “table session” scoreboard across games, themes, difficulty tuning from stats, installable PWA shell — still without paid dependencies. |

**Definition of done for every future game:** registered definition (correct `hasHiddenInfo`, seats, AI), full `BaseMiniGame` lifecycle, only tracked timers/listeners, curtain-safe private DOM, all three modes verified, three AI tiers respected, results/receipts working, clean destroy/rematch, zero console errors, and mobile overflow check at 360–390 px width.
