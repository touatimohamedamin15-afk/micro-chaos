# Micro Chaos — Party & Mini-Games Hub

**Play it live:** <https://touatimohamedamin15-afk.github.io/micro-chaos/>

One phone. 33 games. Pass it around, face the bots, or mix friends and AI at the same table.

Micro Chaos is a complete, mobile-first party hub: **all 33 games in the catalog are playable**, with three play modes, a privacy curtain for hidden-information games, pause/auto-pause, local records, synthesized audio, and responsive portrait layouts. Everything is vanilla ES6 modules, HTML, and CSS with **zero dependencies, no build step, and no paid or external assets**.

Design and architecture live in [`docs/GDD.md`](docs/GDD.md).

---

## Run it locally

ES modules need `http://` (or `https://`); opening `index.html` directly from `file://` will not load the app. There is nothing to install or build.

**Option A — bundled zero-dependency Node server**

```bash
npm start
# or: node server.js
```

Open <http://127.0.0.1:5173>. Requires Node 18+ (uses only built-in `node:` modules).

- `PORT=8080 npm start` changes the port (default `5173`; in PowerShell set `$env:PORT=8080` first).
- `HOST=0.0.0.0 npm start` exposes it to a phone on the same network (default `127.0.0.1`).
- `server.js` serves only files inside this project folder and sets `Cache-Control: no-cache`, so refresh always picks up changes.

**Option B — any other static server**

From this folder, use whichever you already have — for example VS Code Live Server, `npx serve .`, `php -S 127.0.0.1:5173`, or `python -m http.server 5173`. Then open its URL.

---

## The games (33 ready)

| Category | Count | Games |
|---|---|---|
| **Quick Action & Arcade** | 25 | Sumo Showdown, Tank Battle, Arena Spin, Space Shooters, Alien UFO Dodge, Meteor Dodge, Mini Football, Darts, Archery, Air Hockey, Pool Billiards, Knife Hit, Top-Down Racing, Zigzag Slope, Worms Slither, Chicken Hop, Frog Hop, Ice Break Maze, Hungry Hippos, Fishing, Whack Hammer, Emoji Tap, Safe Cracker, Bear Target, Rocket Dodge |
| **Classic Board & Card** | 6 | Math Reflex, Dots & Boxes, Memory Match, Ludo Dice Race, Crystal Ball, Chkoba |
| **Social Deduction & Party** | 2 | Mr. White, Mafia |

- **Seats:** 2–4 players for most games; **Air Hockey** is 2-player only; **Mr. White** is 4–6 players; **Mafia** is 5–6 players.
- **Hidden information** (privacy curtain in Pass & Play and Mix Mode): **Memory Match**, **Chkoba**, **Mr. White**, and **Mafia**.
- **Controls:** every game is touch/pointer first with keyboard fallbacks for desktop. Action games use on-screen controls (virtual stick, drag, or tap) and portrait-friendly boards.

---

## How to play

Open the hub and tap any game card (or **Play** on the featured game), pick a mode, set the table, and tap **Start**.

### Three play modes

| Mode | Seats | Humans | Bots | Privacy curtain |
|---|---|---|---|---|
| **VS AI** | Game's min–max | You (seat 1) | Remaining seats, each set to Easy / Medium / Hard | Never (only one human is looking) |
| **Pass & Play** | Game's min–max | Every seat | None | Before every human turn in hidden-info games |
| **Mix Mode** | Game's min–max | 1 to total − 1 humans (first seats), only when the game supports 3+ seats | Remaining seats, same difficulty | Only before human turns in hidden-info games — never on bot turns |

- **Total seats** uses a stepper bounded by the game's `minPlayers`–`maxPlayers`. In Mix Mode a second stepper chooses how many seats are human; bots fill the rest.
- **Names** are prefilled from recent players on this device. Names are trimmed, 1–14 characters, and must be unique case-insensitively. Empty or duplicate seats show an inline error, mark the offending fields, shake the sheet, and focus the first problem.
- **Bot difficulty** (shown whenever a bot is seated) explains each tier: Easy is relaxed, Medium punishes patterns, Hard reads patterns and avoids repeats.
- A **privacy notice** previews the curtain in setup for hidden-info games outside VS AI.
- Every game exposes its rules on the setup sheet and from the pause menu (**How to play**).

### Privacy curtain (Pass & Play + Mix Mode, hidden-info games)

- A full-screen, opaque overlay (`#privacyCurtain`) covers the hub and game before **each human turn** — including the opening turn of a match in Pass & Play / Mix Mode.
- While covered, the hub root is `inert`, background timers are frozen (`game.pause()`), and focus is trapped on the curtain: **I'm Ready** and **Quit game**. Escape does not dismiss it.
- Tapping **I'm Ready** resumes the game and starts that player's turn. Bot turns never trigger the curtain.
- **Quit game** (or quitting from pause, or the hub brand during play) returns HOME, invalidates pending curtain callbacks with a session token, and destroys the game cleanly.

### Pause, help, results

- **Pause** via the in-game pause button, or automatically by switching tabs/apps (`visibilitychange` → hidden). All tracked timers and animation frames freeze and resume from the remaining time; returning to the tab does not auto-resume.
- Pause sheet: **Resume game**, **How to play** (opened above pause; Escape closes help first), and **Quit to hub**.
- **Result overlay:** winner headline (human, bot, shared, or no-contest), ranked roster with points and winner tags, **New personal best** pill when a human beats their previous best (only shown for > 0), expandable **Match receipts** (mode, table, rounds, match time), then **Rematch**, **Next game** (returns to the catalog, scrolled to it), or **Back to hub**.
- **Rematch** reuses the exact normalized setup (same mode, seats, names, difficulty) with fresh scores.
- **How it works** on HOME explains the three modes, curtain, pause, and records.
- **Sound** toggles synthesized WebAudio bleeps (no audio files); the setting persists. **Stats** opens the Hall of Chaos: games played, human wins, bot wins, no-winner rounds, per-game records with human best, and recent players.

### Home catalog controls

- Filter chips: **All games** (33), **Arcade** (25), **Board & Card** (6), **Social** (2).
- Cancel / × / backdrop / Escape closes setup and restores the exact HOME scroll position.
- The layout stays overflow-free down to 390 px wide (checked on every screen of every game).

---

## Local data

Everything is stored on-device in `localStorage` under the single key `microChaos.hub.v1`:

```json
{
  "version": 1,
  "settings": { "sound": true },
  "recentPlayers": ["Ava", "Ben"],
  "games": {
    "sumo": {
      "plays": 1,
      "humanWins": 1,
      "aiWins": 0,
      "draws": 0,
      "bestHumanScore": 6,
      "bestPlayer": "Ava",
      "lastPlayed": 1797627523018,
      "lastMode": "ai"
    }
  }
}
```

- Malformed JSON, wrong field types, or missing data fall back to safe defaults instead of breaking boot.
- If storage is blocked or a write fails (quota/private mode), the app logs a warning and keeps working in memory for the session.
- A game result counts as a human win if any human is among the winners, otherwise a bot win if any bot won, otherwise a draw. Best human score updates only on a strictly higher score (the first result sets it).
- Reset all local data from the browser console:

```js
localStorage.removeItem('microChaos.hub.v1');
location.reload();
```

---

## Project structure

```text
micro choas/
├─ index.html                  Static shell: header, HOME, game HUD, every overlay, privacy curtain, toast
├─ assets/
│  └─ styles.css               Mobile-first arcade design system, animations, responsive + a11y rules
├─ js/
│  ├─ main.js                  Composition root; exposes window.__MICRO_CHAOS__; pagehide → dispose
│  ├─ data/
│  │  └─ gameCatalog.js        All 33 frozen catalog entries (25 arcade, 6 board, 2 social)
│  ├─ core/
│  │  ├─ GameRegistry.js       Validates definitions; queries by category/ready; createGame(id)
│  │  ├─ GameManager.js        State machine (HOME, SETUP, PASS_CURTAIN, PLAYING, PAUSED, RESULT)
│  │  ├─ BaseMiniGame.js       Lifecycle base class + tracked timers, frames, listeners
│  │  ├─ PassAndPlayCurtain.js Opaque privacy overlay controller (promise + focus trap)
│  │  ├─ StorageManager.js     Versioned localStorage wrapper and stats aggregation
│  │  └─ SoundManager.js       Lazy synthesized WebAudio bleeps
│  ├─ games/
│  │  └─ MockTestGame.js       Bluff Bid (Phase 2 prototype; not registered in the catalog)
│  ├─ ui/
│  │  ├─ AppUI.js              DOM controller: catalog, setup form, HUD, modals, toasts, key handling
│  │  └─ renderers.js          DOM builders for cards, chips, scoreboard, roster, results, stats, help
│  └─ utils/
│     ├─ dom.js                $, $$, el, clear, escapeHTML, initials, clamp, nextPaint
│     └─ random.js             randomInt, pick, shuffle, weightedPick
├─ src/
│  └─ games/
│     ├─ _shared.js            Arcade canvas helpers, shared controls, AI/keyboard utilities
│     ├─ _table.js             DOM table shell, turn/score helpers for board & social games
│     └─ <33 game modules>.js  One self-contained BaseMiniGame subclass per playable game
├─ docs/
│  └─ GDD.md                   Game Design Document (Phase 1) + core architecture details (Phase 2)
├─ server.js                   Optional zero-dependency static file server
├─ package.json                "type": "module" + npm start script (no dependencies)
└─ README.md
```

### Architecture in one minute

- `GameManager` owns navigation, session state, turn advancement, persistence, and teardown. It is the only place that decides whether a privacy curtain is needed: `definition.hasHiddenInfo && mode !== 'ai' && !player.isAI`.
- `AppUI` renders only what the manager gives it and forwards user intents; games never touch storage or the manager directly.
- Every game extends `BaseMiniGame`:

  | Method / helper | Purpose |
  |---|---|
  | `init(container, config)` → `onInit()` | One-time mount, receives players, difficulty, mode, and callbacks |
  | `start()` → `onStart()` | Starts the match (after the initial curtain, if any) |
  | `beginTurn(player)` → `onTurnStart(player)` | Called by the manager for every turn; games never start the next turn themselves |
  | `pause()` / `resume()` → `onPause()` / `onResume()` | Freezes and thaws all tracked timers and frames |
  | `destroy()` → `onDestroy()` | Idempotent teardown; clears timers, frames, listeners, mount |
  | `emitScoreUpdate(id, score)`, `emitTurnEnd(next)`, `emitGameOver(results)` | Callbacks to the manager (`onScoreUpdate`, `onTurnEnd`, `onGameOver`) |
  | `setGameTimeout`, `setGameInterval`, `clearGameTimer`, `requestGameFrame`, `cancelGameFrame`, `listen` | Mandatory tracked async/listener helpers so pause and destroy are leak-free |

- **DOM board/card/social games** build their table with `buildTableShell` / `setGameTimeout` and drive turns through `onTurnStart(player)`.
- **Canvas arcade games** fit their board with `fitArcadeCanvas`, pump frames through `requestGameFrame` (a single pending rAF flag cleared on pause/destroy), use timestamp deltas, and reset their control deck on pause/resume.
- Hidden-info games show a curtain before the first human turn (before `start()`), then before each later human turn. Games must never render private values while covered — see the privacy protocol and anti-leak checklist in `docs/GDD.md` §6.

### Adding a game later

1. Create `src/games/your-game.js` exporting a class that extends `BaseMiniGame` (use only tracked timers/frames/listeners).
2. Add a catalog entry in `js/data/gameCatalog.js` with the correct `category`, `minPlayers`/`maxPlayers`, `hasHiddenInfo`, `aiSupported: true`, `rules`, `status: 'ready'`, and `factory: () => new YourGame()`.
3. Handle all three modes (VS AI, Pass & Play, Mix Mode), cap AI strength by `player.difficulty` (`easy` / `medium` / `hard`), report score/turn/game-over through the callbacks, and keep private DOM out of the stage until the active human's turn begins.
4. Run the smoke checks below at mobile width (360–390 px) and desktop.

`GameRegistry` throws early on malformed catalog entries, duplicate ids, unsupported seat ranges, or a `ready` game without a factory.

---

## QA smoke checklist

### Verified in-browser on this build

- **Catalog:** 33 cards; 25 Arcade / 6 Board & Card / 2 Social; all 33 `ready`; filters show 33 / 25 / 6 / 2.
- **All 33 games completed end-to-end in VS AI** with real pointer/keyboard input through the real UI, each producing a valid result payload (players, winners, rounds, summary) with **zero unexpected console or page errors**:
  - Arcade (25): sumo, tank-battle, arena-spin, space-shooters, alien-ufo-dodge, meteor-dodge, mini-football, darts, archery, air-hockey, pool-billiards, knife-hit, top-down-racing, zigzag-slope, worms-slither, chicken-hop, frog-hop, ice-break-maze, hungry-hippos, fishing, whack-hammer, emoji-tap, safe-cracker, bear-target, rocket-dodge.
  - Board & Card (6): math-reflex, dots-and-boxes, memory-match, ludo-dice-race, crystal-ball, chkoba.
  - Social (2): mr-white, mafia.
- **Hidden-info modes:** Mafia verified in VS AI (5 players), Pass & Play (5 players), and Mix Mode (4 humans + 2 bots, 6 players); Mr. White verified in VS AI and Pass & Play (5 players). Memory Match and Chkoba implement the same curtain hook (`onTurnEnd(nextPlayer)`) and were verified in VS AI plus the 390 px layout sweep. Curtains appear only before human turns; bot turns never trigger them.
- **Pause / resume / quit sweep — all 33 games:** pause froze state (`PAUSED`, active timers and rAF frozen, keys cleared), resume restored play from the remaining time, and quit returned to HOME with the game destroyed, mount emptied, and tracked listeners/timers at zero.
- **Mobile layout — all 33 games at 390 px:** HOME, every setup sheet, in-game screen, and the Pass & Play privacy curtain all have `scrollWidth === clientWidth` with no overflowing elements.
- **Static checks:** all 49 project JS files pass `node --check`; the import check across the 33 game modules, 2 shared helpers, and catalog (36 files) reports 0 unresolved imports; no stubs or `TODO`s in game code.
- **Fixes made during QA:** Fishing AI aim/meter scheduling, Archery AI arrow rescheduling, Memory Match pair-lock handling, Mafia night-continue deadlock, and Chicken Hop AI rewritten as a tiered lookahead route planner so Easy < Medium < Hard.

### Quick console checks

With the app open in DevTools:

```js
__MICRO_CHAOS__.registry.size                         // 33
__MICRO_CHAOS__.registry.getReady().length            // 33
__MICRO_CHAOS__.registry.getCategoryCounts()          // { all: 33, arcade: 25, board: 6, social: 2 }
__MICRO_CHAOS__.manager.state                         // current GameManager state
__MICRO_CHAOS__.manager.session?.players              // active seats, scores, AI flags
__MICRO_CHAOS__.storage.getSummary()                  // local records overview
```

### Manual checks worth repeating on new games or UI edits

1. Launch a hidden-info game in Pass & Play and confirm nothing private is visible behind or after the curtain until **I'm Ready**.
2. Pause mid-reveal or mid-AI-turn; confirm nothing animates or advances until Resume.
3. Quit from the curtain and from pause; confirm HOME is clean and console shows no errors.
4. Finish a match, rematch, finish again, and confirm receipts, new-best pill, stats, and localStorage stay consistent.
5. Repeat at 360–390 px width and with keyboard only (Tab/Shift+Tab trapped in the open modal or curtain; Escape closes only the topmost modal, never the curtain).

---

## Scope & current limits

- **Implemented:** all 33 catalog games (25 arcade, 6 board & card, 2 social) with VS AI, Pass & Play, and Mix Mode; hub UI/UX, registry, state machine, lifecycle base class, privacy curtain, setup validation, pause/auto-pause, results and receipts, local stats/recents/audio persistence, sound toggle, and synthesized sounds.
- **Not implemented:** online/remote multiplayer, accounts or cloud sync, native app packaging, and custom themes. See `docs/GDD.md` §13 for the phased roadmap.
