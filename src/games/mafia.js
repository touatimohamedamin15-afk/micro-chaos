/**
 * Mafia — hidden-role social deduction for 5–6 players.
 *
 * 5 players: 1 Mafia, 1 Doctor, 1 Detective, 2 Villagers.
 * 6 players: 2 Mafia, 1 Doctor, 1 Detective, 2 Villagers.
 *
 * Night: the Mafia marks a victim, the Doctor may protect one living player,
 * the Detective may investigate one living player. Dawn reveals the outcome.
 * Day: every living player votes once; the most-voted suspect is eliminated
 * (a tie means nobody leaves). Mafia win at parity; the town wins once every
 * Mafia member is eliminated.
 *
 * Hidden-info flow: every human action (night role action or day vote) is its
 * own BaseMiniGame turn. After each action the game calls emitTurnEnd(next)
 * and stops; GameManager shows the privacy curtain before beginTurn(next).
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  make,
  shuffleArray,
  weightedPick,
  tierFor,
  resultPlayers,
} from './_table.js';

const ROLES = Object.freeze({
  mafia: {
    id: 'mafia',
    name: 'Mafia',
    team: 'mafia',
    blurb: 'Each night your syndicate eliminates one citizen. Blend in by day, steer the vote and reach parity with the town to win.',
  },
  doctor: {
    id: 'doctor',
    name: 'Doctor',
    team: 'town',
    blurb: 'Each night you may protect one living player (yourself included) from the Mafia kill. Keep the town alive and vote out the syndicate.',
  },
  detective: {
    id: 'detective',
    name: 'Detective',
    team: 'town',
    blurb: 'Each night you may investigate one living player and learn privately whether they are Mafia. Share your findings carefully by day.',
  },
  villager: {
    id: 'villager',
    name: 'Villager',
    team: 'town',
    blurb: 'No night power — your weapon is debate. Read the votes and help the town eliminate every Mafia member.',
  },
});

const NIGHT_TASK_TYPES = new Set(['mafia', 'doctor', 'detective']);

const AI_STRATEGY = Object.freeze({
  easy: {
    thinkTurn: 820,
    commitDelay: 540,
    voteNoise: 1.7,
    detectiveUse: 0.35,
    trustPenalty: 0.15,
    mafiaHeat: 0.3,
    doctorSelf: 0.35,
  },
  medium: {
    thinkTurn: 640,
    commitDelay: 480,
    voteNoise: 0.85,
    detectiveUse: 1,
    trustPenalty: 0.75,
    mafiaHeat: 0.9,
    doctorSelf: 0.22,
  },
  hard: {
    thinkTurn: 500,
    commitDelay: 420,
    voteNoise: 0.35,
    detectiveUse: 1.6,
    trustPenalty: 1.2,
    mafiaHeat: 1.5,
    doctorSelf: 0.14,
  },
});

export class MafiaGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this._phase = 'idle';
    this._stage = 'idle'; // idle | night | day-vote | resolve | over
    this._phaseTag = 'night';
    this._roles = new Map();
    this._alive = new Set();
    this._tasks = [];
    this._taskIndex = 0;
    this._activeTask = null;
    this._awaitingNext = false;
    this._resolving = false;
    this._nextPlayer = null;
    this._turnToken = 0;
    this._nightNumber = 0;
    this._dayNumber = 0;
    this._votes = new Map();
    this._heat = new Map();
    this._badVotes = new Map();
    this._findings = [];
    this._events = [];
    this._eventSeq = 0;
    this._nightKill = null;
    this._nightSave = null;
    this._doctorLastTarget = null;
    this._detectiveReport = null;
    this._message = '';
    this._ended = false;
    this._revealed = false;
    this._shell = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._shell = buildTableShell(this, {
      rootClass: 'mafia-game',
      eyebrow: 'TOWN UNDER SIEGE · HIDDEN ROLES · NIGHT & DAY',
      subtitle: 'Mafia strike at night, the town votes by day. Find the syndicate before they reach parity — or watch the town tear itself apart.',
      pills: [{ label: 'Round —' }, { label: 'Alive —' }, { label: 'Turn —' }],
      hint: '<strong>Pass & Play / Mix Mode:</strong> role cards and night actions stay behind the privacy curtain. <strong>Night:</strong> Mafia, Doctor and Detective act in secret order. <strong>Day:</strong> every living player votes once; most votes out, a tie saves everyone.',
    });

    this.listen(this._shell.stage, 'click', (event) => {
      const continueBtn = event.target.closest?.('[data-night-continue]');
      if (continueBtn && !continueBtn.disabled) {
        this._humanContinueNight();
        return;
      }
      const voteBtn = event.target.closest?.('[data-vote-target]');
      if (voteBtn && !voteBtn.disabled) {
        this._humanVote(this.activePlayer, voteBtn.dataset.voteTarget);
        return;
      }
      const nightBtn = event.target.closest?.('[data-night-target]');
      if (nightBtn && !nightBtn.disabled) {
        this._humanNightChoice(nightBtn.dataset.nightTarget);
        return;
      }
      const skipBtn = event.target.closest?.('[data-night-skip]');
      if (skipBtn && !skipBtn.disabled) {
        this._humanNightChoice(null);
      }
    });
    this._render();
  }

  onStart() {
    this._phase = 'playing';
    this._stage = 'night';
    this._phaseTag = 'night';
    this._ended = false;
    this._revealed = false;
    this._roles = new Map();
    this._alive = new Set(this.players.map((player) => player.id));
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._events = [];
    this._eventSeq = 0;
    this._findings = [];
    this._heat = new Map();
    this._badVotes = new Map();
    this._votes = new Map();
    this._nightNumber = 0;
    this._dayNumber = 0;
    this._nightKill = null;
    this._nightSave = null;
    this._doctorLastTarget = null;
    this._detectiveReport = null;
    this._resolving = false;
    this._awaitingNext = false;
    this._activeTask = null;
    this._nextPlayer = null;
    this._turnToken += 1;

    this._assignRoles();

    // Night 1 begins. The manager's initial curtain covered players[0];
    // onTurnStart() forwards to the real first actor if that is someone else.
    this._nightNumber = 1;
    this._tasks = this._buildNightTasks();
    this._taskIndex = 0;
    this._message = 'Night 1. The town sleeps…';
    this._render();
    this.beginTurn(this.players[0]);
  }

  onPause() {
    // Pending timers are frozen by BaseMiniGame; keep any detective report for resume.
  }

  onResume() {
    this._render();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._stage = 'over';
    this._turnToken += 1;
    this._tasks = [];
    this._activeTask = null;
    this._nextPlayer = null;
    this._roles.clear();
    this._alive.clear();
    this._votes.clear();
    this._heat.clear();
    this._badVotes.clear();
    this._findings = [];
    this._events = [];
    this._nightKill = null;
    this._nightSave = null;
    this._detectiveReport = null;
    this._shell = null;
  }

  // ── SETUP HELPERS ─────────────────────────────────────────────────────────

  _assignRoles() {
    const total = this.players.length;
    const mafiaCount = Math.max(1, Math.floor(total / 3)); // 5 → 1, 6 → 2
    const pool = [];
    for (let i = 0; i < mafiaCount; i += 1) pool.push(ROLES.mafia);
    pool.push(ROLES.doctor, ROLES.detective);
    while (pool.length < total) pool.push(ROLES.villager);
    const shuffledRoles = shuffleArray(pool.slice(0, total));
    this.players.forEach((player, index) => {
      this._roles.set(player.id, shuffledRoles[index] || ROLES.villager);
    });
  }

  _roleOf(playerId) {
    return this._roles.get(playerId) || ROLES.villager;
  }

  _alivePlayers() {
    return this.players.filter((player) => this._alive.has(player.id));
  }

  _livingByRoleTeam(team) {
    return this.players.filter((player) => this._alive.has(player.id) && this._roleOf(player.id).team === team);
  }

  _checkWinner() {
    const mafia = this._livingByRoleTeam('mafia').length;
    const town = this._livingByRoleTeam('town').length;
    if (mafia === 0) return 'town';
    if (mafia >= town) return 'mafia';
    return null;
  }

  _describeWin(winnerSide) {
    const mafia = this._livingByRoleTeam('mafia').length;
    const town = this._livingByRoleTeam('town').length;
    if (winnerSide === 'mafia') {
      return `the syndicate stands ${mafia} against ${town} and seizes the town.`;
    }
    return 'every last Mafia member has been rooted out — the town is safe.';
  }

  _pushEvent(label, text, { danger = false } = {}) {
    this._eventSeq += 1;
    this._events.push({ id: this._eventSeq, label, text, danger });
  }

  _humanPlayer() {
    return this.players.find((player) => !player.isAI) || null;
  }

  _buildNightTasks() {
    const tasks = [];
    const living = this._alivePlayers();
    const mafiaActor = living.find((player) => this._roleOf(player.id).id === 'mafia');
    if (mafiaActor) tasks.push({ type: 'mafia', playerId: mafiaActor.id });
    const doctor = living.find((player) => this._roleOf(player.id).id === 'doctor');
    if (doctor) tasks.push({ type: 'doctor', playerId: doctor.id });
    const detective = living.find((player) => this._roleOf(player.id).id === 'detective');
    if (detective) tasks.push({ type: 'detective', playerId: detective.id });
    return tasks;
  }

  _buildVoteTasks() {
    return this._alivePlayers().map((player) => ({ type: 'vote', playerId: player.id }));
  }

  // ── TURN ENTRY ────────────────────────────────────────────────────────────

  onTurnStart(player) {
    if (this._ended || this._phase !== 'playing' || this._stage === 'over') return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._nextPlayer = null;
    this._detectiveReport = null;

    const task = this._tasks[this._taskIndex];
    if (!task) return;
    const actor = this.getPlayer(task.playerId);
    if (!actor) return;

    // Initial handoff (or any mismatch): forward to the real actor. The
    // manager either opens a curtain or calls beginTurn(actor) immediately.
    if (actor.id !== player.id) {
      this._activeTask = null;
      this._resolving = false;
      this._awaitingNext = true;
      this._nextPlayer = actor;
      this._message = this._passMessage(actor, task);
      this._render();
      this.emitTurnEnd(actor);
      return;
    }

    this._awaitingNext = false;
    this._resolving = false;
    this._activeTask = task;

    if (actor.isAI) {
      const strategy = tierFor(AI_STRATEGY, actor, this.difficulty);
      this._message = task.type === 'vote'
        ? `${actor.name} is weighing the evidence…`
        : 'The night moves on…';
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
        if (this._activeTask !== task || this.activePlayer?.id !== actor.id || this._resolving) return;
        this._runAiTask(actor, task, strategy, token);
      }, strategy.thinkTurn);
      return;
    }

    this._message = this._humanPrompt(actor, task);
    this._render();
  }

  _passMessage(actor, task) {
    if (task.type === 'vote') return `Pass the device to ${actor.name} to cast a vote…`;
    return `Pass the device to ${actor.name} for the night action…`;
  }

  _humanPrompt(actor, task) {
    if (task.type === 'vote') return `${actor.name}, who is Mafia? Cast your vote.`;
    if (task.type === 'mafia') return `${actor.name}, you are the Mafia. Choose tonight’s target — or skip the kill.`;
    if (task.type === 'doctor') return `${actor.name}, you are the Doctor. Choose someone to protect tonight — or protect nobody.`;
    if (task.type === 'detective') return `${actor.name}, you are the Detective. Choose someone to investigate tonight — or skip.`;
    return `${actor.name}, it is your turn.`;
  }

  // ── HUMAN ACTIONS ─────────────────────────────────────────────────────────

  _isHumanTask(player, type) {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing') return false;
    if (this._awaitingNext || this._resolving) return false;
    const task = this._activeTask;
    if (!task || task !== this._tasks[this._taskIndex]) return false;
    if (task.type !== type) return false;
    return Boolean(player && !player.isAI && task.playerId === player.id && this.activePlayer?.id === player.id);
  }

  _humanVote(voter, targetId) {
    if (!this._isHumanTask(voter, 'vote')) return;
    if (this._stage !== 'day-vote') return;
    const target = this.getPlayer(targetId);
    if (!target || !this._alive.has(targetId) || targetId === voter.id) return;
    this._commitVote(voter, targetId, this._turnToken, 560);
  }

  _humanNightChoice(targetIdRaw) {
    if (this._stage !== 'night') return;
    const actor = this.activePlayer;
    const task = this._activeTask;
    if (!this._isHumanTask(actor, task?.type) || !NIGHT_TASK_TYPES.has(task.type)) return;
    const token = this._turnToken;
    const targetId = targetIdRaw === null || targetIdRaw === undefined || targetIdRaw === ''
      ? null
      : String(targetIdRaw);

    if (task.type === 'mafia') {
      if (targetId !== null) {
        const target = this.getPlayer(targetId);
        if (!target || !this._alive.has(targetId) || this._roleOf(targetId).team === 'mafia') return;
      }
      this._nightKill = targetId;
      this._resolving = true;
      this._message = targetId
        ? `You marked ${this.getPlayer(targetId).name} for elimination tonight.`
        : 'You hold fire tonight.';
      this._render();
      this.setGameTimeout(() => this._advanceTask(token), 640);
      return;
    }

    if (task.type === 'doctor') {
      if (targetId !== null && !this._alive.has(targetId)) return;
      this._nightSave = targetId;
      this._doctorLastTarget = targetId;
      this._resolving = true;
      this._message = targetId
        ? `You protected ${this.getPlayer(targetId).name} tonight.`
        : 'You take the night off — nobody is protected.';
      this._render();
      this.setGameTimeout(() => this._advanceTask(token), 640);
      return;
    }

    if (task.type === 'detective') {
      if (targetId === null) {
        this._resolving = true;
        this._message = 'You skip tonight’s investigation.';
        this._render();
        this.setGameTimeout(() => this._advanceTask(token), 560);
        return;
      }
      if (targetId === actor.id || !this._alive.has(targetId)) return;
      const target = this.getPlayer(targetId);
      const isMafia = this._roleOf(targetId).id === 'mafia';
      this._findings.push({
        detectiveId: actor.id,
        targetId,
        isMafia,
        night: this._nightNumber,
      });
      this._resolving = true;
      this._detectiveReport = { targetId, isMafia };
      this._message = `Investigation: ${target.name} is ${isMafia ? 'MAFIA!' : 'not Mafia.'}`;
      this._render();
      // Wait for the human to read the finding and tap Continue.
    }
  }

  _humanContinueNight() {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing') return;
    if (this._stage !== 'night' || !this._detectiveReport) return;
    const actor = this.activePlayer;
    const task = this._activeTask;
    if (!actor || actor.isAI || !task || task !== this._tasks[this._taskIndex]) return;
    if (task.type !== 'detective' || task.playerId !== actor.id) return;
    this._detectiveReport = null;
    this._advanceTask(this._turnToken);
  }

  _commitVote(voter, targetId, token, delay) {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing' || this._stage !== 'day-vote') return;
    if (this._turnToken !== token || this._activeTask !== this._tasks[this._taskIndex]) return;
    const task = this._activeTask;
    if (!task || task.type !== 'vote' || task.playerId !== voter.id || this.activePlayer?.id !== voter.id) return;
    if (this._resolving) return;
    const target = this.getPlayer(targetId);
    if (!target || !this._alive.has(targetId) || targetId === voter.id) return;

    this._votes.set(voter.id, targetId);
    if (this._roleOf(targetId).team === 'mafia') {
      this._heat.set(voter.id, (this._heat.get(voter.id) || 0) + 1);
    }
    this._pushEvent(`Day ${this._dayNumber}`, `${voter.name} votes for ${target.name}.`);
    this._resolving = true;
    this._message = `${voter.name} votes for ${target.name}.`;
    this._render();
    this.setGameTimeout(() => this._advanceTask(token), Math.max(200, Number(delay) || 460));
  }

  // ── AI BRAINS ─────────────────────────────────────────────────────────────

  _runAiTask(actor, task, strategy, token) {
    if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
    if (this._activeTask !== task || this._resolving) return;

    if (task.type === 'vote') {
      const targetId = this._aiPickVote(actor, strategy);
      if (targetId) this._commitVote(actor, targetId, token, strategy.commitDelay);
      else this._advanceTask(token);
      return;
    }

    if (task.type === 'mafia') {
      this._nightKill = this._aiMafiaTarget(actor, strategy);
      this._finishNightAiAction(token, strategy);
      return;
    }

    if (task.type === 'doctor') {
      this._nightSave = this._aiDoctorTarget(actor, strategy);
      this._doctorLastTarget = this._nightSave;
      this._finishNightAiAction(token, strategy);
      return;
    }

    if (task.type === 'detective') {
      const targetId = this._aiDetectiveTarget(actor);
      if (targetId) {
        this._findings.push({
          detectiveId: actor.id,
          targetId,
          isMafia: this._roleOf(targetId).id === 'mafia',
          night: this._nightNumber,
        });
      }
      this._finishNightAiAction(token, strategy);
    }
  }

  _finishNightAiAction(token, strategy) {
    this._resolving = true;
    this._message = 'The night moves on…';
    this._render();
    this.setGameTimeout(() => this._advanceTask(token), strategy.commitDelay);
  }

  _aiMafiaTarget(actor, strategy) {
    const targets = this.players.filter((player) => (
      this._alive.has(player.id) && this._roleOf(player.id).team !== 'mafia'
    ));
    if (!targets.length) return null;
    const pick = weightedPick(targets, (target) => (
      1
      + (this._heat.get(target.id) || 0) * strategy.mafiaHeat * 1.5
      + Math.random() * 0.25
    ));
    return pick?.id || null;
  }

  _aiDoctorTarget(actor, strategy) {
    const living = this._alivePlayers();
    if (!living.length) return null;
    let pool = living;
    if (living.length > 2 && strategy !== AI_STRATEGY.easy) {
      const withoutRepeat = living.filter((player) => player.id !== this._doctorLastTarget);
      if (withoutRepeat.length) pool = withoutRepeat;
    }
    const pick = weightedPick(pool, (target) => {
      let weight = 1 + (target.id === actor.id ? strategy.doctorSelf * 2 : 0);
      // Mafia tends to silence players who voted against the syndicate.
      weight *= 1 + (this._heat.get(target.id) || 0) * (0.3 + strategy.trustPenalty * 0.7);
      weight *= 0.85 + Math.random() * 0.3;
      return Math.max(0.05, weight);
    });
    return pick?.id || null;
  }

  _aiDetectiveTarget(actor) {
    const candidates = this.players.filter((player) => (
      this._alive.has(player.id) && player.id !== actor.id
    ));
    if (!candidates.length) return null;
    const inspected = new Set(
      this._findings.filter((entry) => entry.detectiveId === actor.id).map((entry) => entry.targetId),
    );
    const fresh = candidates.filter((player) => !inspected.has(player.id));
    const pool = fresh.length ? fresh : candidates;
    return pool[Math.floor(Math.random() * pool.length)]?.id || null;
  }

  _aiPickVote(voter, strategy) {
    const candidates = this.players.filter((player) => (
      this._alive.has(player.id) && player.id !== voter.id
    ));
    if (!candidates.length) return null;

    const voterRole = this._roleOf(voter.id);
    const isMafia = voterRole.team === 'mafia';
    const findings = isMafia
      ? []
      : this._findings.filter((entry) => entry.detectiveId === voter.id);

    const pick = weightedPick(candidates, (target) => {
      let weight = 1;

      if (isMafia) {
        const ally = this._roleOf(target.id).team === 'mafia';
        if (ally) {
          weight *= 0.04;
        } else {
          weight *= 1 + (this._heat.get(target.id) || 0) * strategy.mafiaHeat * 0.9;
        }
        weight *= Math.exp((Math.random() - 0.5) * strategy.voteNoise * 1.5);
        return Math.max(0.002, weight);
      }

      const known = findings.find((entry) => entry.targetId === target.id);
      if (known) {
        if (known.isMafia) weight *= 1 + 14 * strategy.detectiveUse;
        else weight *= Math.max(0.05, 1 - 0.8 * strategy.detectiveUse);
      }
      const bad = this._badVotes.get(target.id) || 0;
      if (bad > 0) weight *= Math.exp(bad * strategy.trustPenalty);
      weight *= Math.exp((Math.random() - 0.5) * strategy.voteNoise * 2.1);
      return Math.max(0.002, weight);
    });
    return pick?.id || null;
  }

  // ── PHASE SCHEDULING ──────────────────────────────────────────────────────

  _advanceTask(token) {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing') return;
    if (this._turnToken !== token) return;
    this._resolving = false;
    this._activeTask = null;
    this._detectiveReport = null;
    this._taskIndex += 1;

    if (this._taskIndex < this._tasks.length) {
      const nextTask = this._tasks[this._taskIndex];
      const nextActor = this.getPlayer(nextTask.playerId);
      if (!nextActor) {
        this._advanceTask(token);
        return;
      }
      this._awaitingNext = true;
      this._nextPlayer = nextActor;
      this._message = this._passMessage(nextActor, nextTask);
      this._render();
      this.emitTurnEnd(nextActor);
      return;
    }

    this._resolvePhase(token);
  }

  _resolvePhase(token) {
    if (this._ended || this.lifecycle !== 'playing' || this._phase !== 'playing') return;
    if (this._turnToken !== token) return;
    this._turnToken += 1;
    const resolveToken = this._turnToken;
    this._activeTask = null;
    this._awaitingNext = false;
    this._resolving = true;
    this._detectiveReport = null;

    if (this._stage === 'night') {
      this._message = 'Dawn is breaking…';
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
        this._applyNight(resolveToken);
      }, 820);
      return;
    }

    if (this._stage === 'day-vote') {
      this._message = 'Counting the votes…';
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
        this._applyVote(resolveToken);
      }, 780);
    }
  }

  _applyNight(resolveToken) {
    this._stage = 'resolve';
    const killId = this._nightKill;
    const saveId = this._nightSave;
    const target = killId ? this.getPlayer(killId) : null;
    let dawnText;

    if (target && this._alive.has(killId)) {
      if (saveId === killId) {
        dawnText = 'nobody was eliminated in the night.';
        this._pushEvent(`Night ${this._nightNumber}`, 'Nobody was eliminated.');
      } else {
        const role = this._roleOf(killId);
        this._alive.delete(killId);
        dawnText = `${target.name} was eliminated in the night — they were the ${role.name}.`;
        this._pushEvent(`Night ${this._nightNumber}`, `${target.name} was eliminated — they were the ${role.name}.`, { danger: true });
      }
    } else {
      dawnText = 'nobody was eliminated in the night.';
      this._pushEvent(`Night ${this._nightNumber}`, 'Nobody was eliminated.');
    }
    this._nightKill = null;
    this._nightSave = null;
    this._message = `Dawn breaks: ${dawnText}`;
    this._render();

    const winner = this._checkWinner();
    if (winner) {
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
        this._finishGame(winner, this._describeWin(winner));
      }, 900);
      return;
    }

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
      this._beginPhase('day-vote', resolveToken);
    }, 900);
  }

  _applyVote(resolveToken) {
    this._stage = 'resolve';
    const living = this._alivePlayers();
    const counts = new Map(living.map((player) => [player.id, 0]));
    for (const targetId of this._votes.values()) {
      if (counts.has(targetId)) counts.set(targetId, counts.get(targetId) + 1);
    }
    let max = 0;
    for (const value of counts.values()) max = Math.max(max, value);
    const leaders = max > 0 ? living.filter((player) => counts.get(player.id) === max) : [];
    let resultText;

    if (leaders.length === 1) {
      const out = leaders[0];
      const role = this._roleOf(out.id);
      this._alive.delete(out.id);
      this._pushEvent(`Day ${this._dayNumber}`, `${out.name} was voted out — they were the ${role.name}.`, { danger: true });
      resultText = `${out.name} is voted out — they were the ${role.name}!`;
      if (role.team === 'town') {
        for (const [voterId, targetId] of this._votes.entries()) {
          if (targetId === out.id) this._badVotes.set(voterId, (this._badVotes.get(voterId) || 0) + 1);
        }
      }
    } else if (leaders.length > 1) {
      const names = leaders.map((player) => player.name).join(' & ');
      this._pushEvent(`Day ${this._dayNumber}`, `The vote is tied (${names}) — nobody is eliminated.`);
      resultText = `Tied vote (${names}) — nobody is eliminated.`;
    } else {
      this._pushEvent(`Day ${this._dayNumber}`, 'No votes were cast — nobody is eliminated.');
      resultText = 'No votes were cast — nobody is eliminated.';
    }

    this._message = resultText;
    this._render();

    const winner = this._checkWinner();
    if (winner) {
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
        this._finishGame(winner, this._describeWin(winner));
      }, 950);
      return;
    }

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== resolveToken) return;
      this._beginPhase('night', resolveToken);
    }, 950);
  }

  _beginPhase(stage, expectedToken = null) {
    if (this._ended || this._phase !== 'playing') return;
    if (expectedToken !== null && this._turnToken !== expectedToken) return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._stage = stage;
    this._activeTask = null;
    this._resolving = false;
    this._detectiveReport = null;
    this._awaitingNext = false;
    this._nextPlayer = null;

    if (stage === 'night') {
      this._nightNumber += 1;
      this._phaseTag = 'night';
      this._nightKill = null;
      this._nightSave = null;
      this._tasks = this._buildNightTasks();
      this._message = `Night ${this._nightNumber}. The town sleeps…`;
    } else {
      this._dayNumber += 1;
      this._phaseTag = 'day';
      this._votes = new Map();
      this._tasks = this._buildVoteTasks();
      this._message = `Day ${this._dayNumber}. Discuss — then every living player votes.`;
    }

    if (!this._tasks.length) {
      this._resolvePhase(token);
      return;
    }

    this._taskIndex = 0;
    const firstTask = this._tasks[0];
    const nextActor = this.getPlayer(firstTask.playerId);
    if (!nextActor) {
      this._resolvePhase(token);
      return;
    }
    this._awaitingNext = true;
    this._nextPlayer = nextActor;
    this._message = stage === 'night'
      ? `Night ${this._nightNumber} falls. Pass the device to ${nextActor.name} for the first night action…`
      : `Day ${this._dayNumber}. Pass the device to ${nextActor.name} to vote…`;
    this._render();
    this.emitTurnEnd(nextActor);
  }

  // ── FINISH ────────────────────────────────────────────────────────────────

  _finishGame(winnerSide, detail) {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._stage = 'over';
    this._revealed = true;
    this._turnToken += 1;
    this._resolving = false;
    this._awaitingNext = false;
    this._activeTask = null;
    this._detectiveReport = null;
    this._nextPlayer = null;

    const winners = this.players.filter((player) => this._roleOf(player.id).team === winnerSide);
    const winnerIds = winners.map((player) => player.id);
    for (const player of this.players) {
      const score = winnerIds.includes(player.id) ? 1 : 0;
      this.scores.set(player.id, score);
      this.emitScoreUpdate(player.id, score);
    }

    const names = winners.map((player) => player.name).join(' & ');
    const nightWord = `${this._nightNumber} night${this._nightNumber === 1 ? '' : 's'}`;
    const summary = winnerSide === 'mafia'
      ? `The Mafia (${names}) win after ${nightWord} — ${detail}`
      : `The town wins after ${nightWord} — ${detail}`;
    this._message = summary;
    this._render();

    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds,
      rounds: Math.max(1, this._nightNumber + this._dayNumber),
      summary,
      meta: {
        winnerSide,
        nights: this._nightNumber,
        days: this._dayNumber,
        roles: Object.fromEntries(this.players.map((player) => [player.id, this._roleOf(player.id).id])),
        mafiaIds: this.players.filter((player) => this._roleOf(player.id).team === 'mafia').map((player) => player.id),
        survivors: this._alivePlayers().map((player) => player.id),
        events: this._events.map((event) => ({ label: event.label, text: event.text })),
      },
    });
  }

  // ── RENDER HELPERS ────────────────────────────────────────────────────────

  _viewer() {
    if (this._stage === 'idle' || this._stage === 'over') return null;
    if (this.mode === 'ai') return this._humanPlayer();
    if (this._awaitingNext || this._stage === 'resolve') return null;
    const task = this._activeTask;
    if (!task) return null;
    const actor = this.getPlayer(task.playerId);
    return actor && !actor.isAI ? actor : null;
  }

  _roleTitle(role) {
    if (role.id === 'mafia') return 'You are the Mafia';
    if (role.id === 'doctor') return 'You are the Doctor';
    if (role.id === 'detective') return 'You are the Detective';
    return 'You are a Villager';
  }

  _renderRoleCard(viewer) {
    if (!viewer || this._phase !== 'playing') return null;
    const role = this._roleOf(viewer.id);
    const variant = role.id === 'mafia'
      ? 'role-card--mafia'
      : role.id === 'villager' ? 'role-card--teal' : 'role-card--special';
    const card = make('div', `role-card ${variant}`);
    card.appendChild(make('span', 'role-card-kicker', 'Secret role · your eyes only'));
    card.appendChild(make('h3', '', this._roleTitle(role)));
    card.appendChild(make('p', '', role.blurb));

    if (role.id === 'mafia') {
      const partners = this.players.filter((player) => (
        player.id !== viewer.id && this._roleOf(player.id).id === 'mafia'
      ));
      if (partners.length) {
        const names = partners.map((player) => `${player.name}${this._alive.has(player.id) ? '' : ' (out)'}`).join(', ');
        card.appendChild(make('p', '', `Syndicate partner: ${names}. Protect each other by day!`));
      } else {
        card.appendChild(make('p', '', 'You work alone — keep your head down and let the town tear itself apart.'));
      }
    } else if (role.id === 'doctor') {
      const last = this._doctorLastTarget ? this.getPlayer(this._doctorLastTarget) : null;
      card.appendChild(make('p', '', last
        ? `Last protected: ${last.name}${this._alive.has(last.id) ? '' : ' (out)'}.`
        : 'You have not protected anyone yet.'));
    } else if (role.id === 'detective') {
      const notes = this._findings.filter((entry) => entry.detectiveId === viewer.id);
      if (notes.length) {
        const text = notes.map((entry) => {
          const target = this.getPlayer(entry.targetId);
          return `${target?.name || 'Unknown'} — ${entry.isMafia ? 'MAFIA!' : 'not Mafia'}`;
        }).join(' · ');
        card.appendChild(make('p', '', `Your case notes: ${text}.`));
      } else {
        card.appendChild(make('p', '', 'Your case file is empty — investigate someone tonight.'));
      }
    }
    return card;
  }

  _renderControls(panel, actor, task) {
    if (task.type === 'vote') {
      const grid = make('div', 'option-grid');
      for (const target of this._alivePlayers()) {
        if (target.id === actor.id) continue;
        const btn = make('button', 'table-btn table-btn--coral', target.name);
        btn.type = 'button';
        btn.dataset.voteTarget = target.id;
        btn.setAttribute('aria-label', `Vote for ${target.name}`);
        grid.appendChild(btn);
      }
      panel.appendChild(grid);
      panel.appendChild(make('p', 'social-note', 'Most votes is eliminated. A tied vote means nobody leaves — and the Mafia strike again at night.'));
      return;
    }

    if (task.type === 'mafia') {
      const grid = make('div', 'option-grid');
      for (const target of this._alivePlayers()) {
        if (this._roleOf(target.id).team === 'mafia') continue;
        const btn = make('button', 'table-btn table-btn--teal', `Eliminate ${target.name}`);
        btn.type = 'button';
        btn.dataset.nightTarget = target.id;
        grid.appendChild(btn);
      }
      panel.appendChild(grid);
      const skip = make('button', 'table-btn table-btn--ghost table-btn--small', 'Skip the kill tonight');
      skip.type = 'button';
      skip.dataset.nightSkip = '1';
      panel.appendChild(skip);
      panel.appendChild(make('p', 'social-note', 'Only your syndicate knows this choice. At dawn the town learns who was eliminated.'));
      return;
    }

    if (task.type === 'doctor') {
      const grid = make('div', 'option-grid');
      for (const target of this._alivePlayers()) {
        const label = target.id === actor.id ? `Protect ${target.name} (you)` : `Protect ${target.name}`;
        const btn = make('button', 'table-btn table-btn--teal', label);
        btn.type = 'button';
        btn.dataset.nightTarget = target.id;
        grid.appendChild(btn);
      }
      panel.appendChild(grid);
      const skip = make('button', 'table-btn table-btn--ghost table-btn--small', 'Protect nobody');
      skip.type = 'button';
      skip.dataset.nightSkip = '1';
      panel.appendChild(skip);
      panel.appendChild(make('p', 'social-note', 'If the Mafia targets the player you protect, nobody is eliminated at dawn.'));
      return;
    }

    if (task.type === 'detective') {
      const grid = make('div', 'option-grid');
      for (const target of this._alivePlayers()) {
        if (target.id === actor.id) continue;
        const btn = make('button', 'table-btn table-btn--teal', `Investigate ${target.name}`);
        btn.type = 'button';
        btn.dataset.nightTarget = target.id;
        grid.appendChild(btn);
      }
      panel.appendChild(grid);
      const skip = make('button', 'table-btn table-btn--ghost table-btn--small', 'Skip the investigation');
      skip.type = 'button';
      skip.dataset.nightSkip = '1';
      panel.appendChild(skip);
      panel.appendChild(make('p', 'social-note', 'The result appears here for your eyes only. Remember it for the day vote!'));
    }
  }

  _renderEventLog() {
    const list = make('ul', 'event-log');
    if (!this._events.length) {
      const item = make('li', 'event-item');
      item.append(
        make('b', '', 'Night 1: '),
        document.createTextNode('The town sleeps. Night actions and role cards stay behind the privacy curtain.'),
      );
      list.appendChild(item);
      return list;
    }
    for (const event of this._events) {
      const item = make('li', `event-item${event.danger ? ' is-danger' : ''}`);
      item.append(make('b', '', `${event.label}: `), document.createTextNode(event.text));
      list.appendChild(item);
    }
    return list;
  }

  _renderRoster(viewer) {
    const revealed = this._revealed || this._stage === 'over';
    const grid = make('div', 'player-grid');
    for (const player of this.players) {
      const alive = this._alive.has(player.id);
      const role = this._roleOf(player.id);
      const tag = make('span', 'player-tag');
      tag.style.setProperty('--pc', player.color || '#ffd23f');
      tag.classList.toggle('is-active', !this._awaitingNext && this._activeTask?.playerId === player.id);
      tag.classList.toggle('is-dead', !alive);

      const name = make('span', '', `${player.name}${player.isAI ? ' 🤖' : ''}${viewer && viewer.id === player.id ? ' (you)' : ''}`);
      tag.appendChild(name);

      let note;
      if (revealed) note = role.name;
      else if (!alive) note = `out · ${role.name}`;
      else if (this._awaitingNext) note = 'waiting';
      else if (this._activeTask?.playerId === player.id) note = 'acting';
      else note = 'alive';
      tag.appendChild(make('small', '', note));
      grid.appendChild(tag);
    }
    return grid;
  }

  _phaseChipText() {
    if (this._stage === 'over') return 'REVEAL · GAME OVER';
    if (this._stage === 'night') return `NIGHT ${this._nightNumber}`;
    if (this._stage === 'day-vote') return `DAY ${this._dayNumber} · VOTE`;
    if (this._stage === 'resolve') {
      return this._phaseTag === 'night'
        ? `NIGHT ${this._nightNumber} · DAWN`
        : `DAY ${this._dayNumber} · VOTE COUNT`;
    }
    return 'GETTING READY';
  }

  _render() {
    if (!this._shell) return;
    const actor = this.activePlayer;
    const viewer = this._viewer();
    const task = this._activeTask;
    const atTask = Boolean(task && task === this._tasks[this._taskIndex]);
    const humanTurn = Boolean(
      this.lifecycle === 'playing'
      && this._phase === 'playing'
      && !this._awaitingNext
      && !this._resolving
      && task
      && atTask
      && actor
      && !actor.isAI
      && task.playerId === actor.id,
    );
    const aiThinking = Boolean(
      this.lifecycle === 'playing'
      && this._phase === 'playing'
      && !this._awaitingNext
      && !this._resolving
      && task
      && atTask
      && actor
      && actor.isAI
      && task.playerId === actor.id
      && this._stage !== 'resolve'
      && this._stage !== 'over',
    );

    this._shell.setPills(
      this._stage === 'over' ? 'Final' : this._stage === 'idle' ? 'Roles —' : `Night ${this._nightNumber} · Day ${this._dayNumber}`,
      `${this._alive.size} alive`,
      this._awaitingNext
        ? `Pass → ${this._nextPlayer?.name || '…'}`
        : actor ? `${actor.name}${actor.isAI ? ' (bot)' : ''}` : '—',
    );

    const panel = make('div', 'social-panel');

    // Phase chip + headline
    const nightTone = this._stage === 'over' ? false : this._phaseTag === 'night';
    const chip = make('div', `mafia-phase ${nightTone ? 'is-night' : 'is-day'}`, this._phaseChipText());
    panel.appendChild(chip);
    panel.appendChild(make('p', 'social-big', this._message || 'Get ready…'));

    // Pass instruction while waiting for the curtain
    if (this._awaitingNext) {
      panel.appendChild(make('p', 'social-note', this._nextPlayer?.isAI
        ? `${this._nextPlayer.name} (bot) is up next…`
        : `Pass the device to ${this._nextPlayer?.name || 'the next player'} — their private role card waits behind the curtain.`));
    }

    // Secret role card for the current viewer only
    const roleCard = this._renderRoleCard(viewer);
    if (roleCard) panel.appendChild(roleCard);

    // Active human controls
    if (humanTurn && task) {
      this._renderControls(panel, actor, task);
    } else if (this._resolving && this._detectiveReport) {
      panel.appendChild(make('p', 'social-note', 'This finding is for your eyes only. By day you can argue for your suspect — or keep your cover.'));
      const wrap = make('div', 'social-input-row');
      const btn = make('button', 'table-btn table-btn--primary', 'Got it — continue');
      btn.type = 'button';
      btn.dataset.nightContinue = '1';
      wrap.appendChild(btn);
      panel.appendChild(wrap);
    } else if (aiThinking && actor) {
      const tier = String(actor.difficulty || this.difficulty || 'easy').toUpperCase();
      panel.appendChild(make('p', 'social-note', `${actor.name} (${tier} bot) is thinking…`));
    }

    // Public town record
    panel.appendChild(make('p', 'social-note', 'Town record'));
    panel.appendChild(this._renderEventLog());

    // Public roster (roles only shown when revealed or eliminated)
    panel.appendChild(this._renderRoster(viewer));

    panel.appendChild(make('p', 'social-note', 'Mafia win once they equal or outnumber the town. The town wins when every Mafia member is eliminated.'));

    this._shell.stage.replaceChildren(panel);
    const logEl = panel.querySelector('.event-log');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;

    // Footer chips: phase counts + scores
    const row = make('div', 'table-row');
    const countChip = make('span', 'table-chip');
    countChip.textContent = this._stage === 'over'
      ? `Nights ${this._nightNumber} · Days ${this._dayNumber}`
      : `Night ${this._nightNumber} · Day ${this._dayNumber} · ${this._alive.size} alive`;
    row.appendChild(countChip);
    for (const player of this.players) {
      const chipScore = make('span', 'table-chip');
      if (!this._awaitingNext && this._activeTask?.playerId === player.id) chipScore.classList.add('is-active');
      const dot = make('span', '', '●');
      dot.style.color = player.color || '#ffd23f';
      chipScore.append(dot, document.createTextNode(`${player.name} · ${this.scores.get(player.id) || 0}`));
      row.appendChild(chipScore);
    }
    this._shell.actions.replaceChildren(row);

    if (this._stage === 'over') {
      this._shell.setLog('Game over — every role is revealed. Mafia win at parity; the town wins when all Mafia are gone.');
    } else if (this._awaitingNext) {
      this._shell.setLog(`Waiting for ${this._nextPlayer?.name || 'the next player'}…`);
    } else if (this._stage === 'night') {
      this._shell.setLog('Night order: Mafia marks a target, the Doctor may protect one player, the Detective may investigate one player. Actions stay private.');
    } else if (this._stage === 'day-vote') {
      this._shell.setLog('Every living player votes once. The most-voted suspect is eliminated; a tied vote eliminates nobody.');
    } else {
      this._shell.setLog('Resolving the phase…');
    }
  }
}
