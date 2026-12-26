/**
 * Mr. White — hidden-role word deduction party game for 4–6 players.
 *
 * Everyone except Mr. White secretly sees the same secret word. Players give
 * one spoken clue in turn order (typed here), then the table votes out a
 * suspect. Vote out Mr. White and they get one last guess at the word; vote
 * out anyone else — or split the vote — and Mr. White wins on the spot.
 *
 * Hidden-info flow: every human clue-giver, voter and (if caught) Mr. White
 * gets a clean turn through BaseMiniGame.beginTurn()/emitTurnEnd(), so the
 * GameManager privacy curtain covers every handoff in Pass & Play / Mix Mode.
 */
import { BaseMiniGame } from '../../js/core/BaseMiniGame.js';
import {
  buildTableShell,
  make,
  pickRandom,
  weightedPick,
  tierFor,
  resultPlayers,
  winnerIdsFor,
} from './_table.js';

const WORDS = Object.freeze([
  { word: 'Pizza', clues: ['Cheesy', 'Slices', 'Oven', 'Delivery', 'Italy'] },
  { word: 'Beach', clues: ['Sandy', 'Waves', 'Sunscreen', 'Seashells', 'Umbrella'] },
  { word: 'Football', clues: ['Goal', 'Referee', 'Stadium', 'Penalty', 'Jersey'] },
  { word: 'Coffee', clues: ['Espresso', 'Caffeine', 'Morning', 'Beans', 'Steam'] },
  { word: 'Winter', clues: ['Snowman', 'Scarf', 'Frost', 'Skiing', 'December'] },
  { word: 'Wedding', clues: ['Vows', 'Rings', 'Bouquet', 'Reception', 'Bride'] },
  { word: 'Library', clues: ['Books', 'Quiet', 'Shelves', 'Borrow', 'Librarian'] },
  { word: 'Volcano', clues: ['Lava', 'Eruption', 'Ash', 'Crater', 'Magma'] },
  { word: 'Chocolate', clues: ['Cocoa', 'Melted', 'Truffle', 'Sweet', 'Brown'] },
  { word: 'Rainbow', clues: ['Colors', 'Prism', 'Storm', 'Arc', 'Spectrum'] },
  { word: 'Elephant', clues: ['Trunk', 'Tusks', 'Herd', 'Savanna', 'Enormous'] },
  { word: 'Piano', clues: ['Keys', 'Ivory', 'Melody', 'Recital', 'Chords'] },
  { word: 'Airport', clues: ['Runway', 'Passport', 'Luggage', 'Departures', 'Terminal'] },
  { word: 'Hospital', clues: ['Nurses', 'Ward', 'Surgery', 'Ambulance', 'Patients'] },
  { word: 'Bicycle', clues: ['Pedals', 'Helmet', 'Spokes', 'Cycling', 'Handlebar'] },
  { word: 'Camera', clues: ['Lens', 'Shutter', 'Photos', 'Flash', 'Tripod'] },
  { word: 'Garden', clues: ['Flowers', 'Shovel', 'Weeds', 'Greenhouse', 'Soil'] },
  { word: 'Vampire', clues: ['Fangs', 'Coffin', 'Garlic', 'Sunlight', 'Cape'] },
  { word: 'Mirror', clues: ['Reflection', 'Glass', 'Bathroom', 'Frame', 'Vanity'] },
  { word: 'Clock', clues: ['Ticking', 'Hands', 'Alarm', 'Midnight', 'Pendulum'] },
  { word: 'Ice Cream', clues: ['Scoops', 'Cone', 'Vanilla', 'Sprinkles', 'Melted'] },
  { word: 'Dragon', clues: ['Fire', 'Scales', 'Wings', 'Knight', 'Mythical'] },
  { word: 'Treasure', clues: ['Chest', 'Gold', 'Map', 'Buried', 'Island'] },
  { word: 'Spider', clues: ['Web', 'Eight', 'Venom', 'Silk', 'Crawl'] },
  { word: 'Ocean', clues: ['Deep', 'Tides', 'Whale', 'Salty', 'Current'] },
  { word: 'Cinema', clues: ['Popcorn', 'Screen', 'Ticket', 'Seats', 'Trailer'] },
  { word: 'Snowman', clues: ['Carrot', 'Frosty', 'Buttons', 'Shiver', 'Scarf'] },
  { word: 'Birthday', clues: ['Candles', 'Cake', 'Presents', 'Wish', 'Party'] },
  { word: 'Smartphone', clues: ['Apps', 'Battery', 'Texting', 'Charging', 'Pocket'] },
  { word: 'Thunderstorm', clues: ['Lightning', 'Boom', 'Clouds', 'Downpour', 'Rumble'] },
]);

const GENERIC_CLUES = Object.freeze([
  'Thing', 'Stuff', 'Object', 'Popular', 'Classic', 'Everyday', 'Colorful', 'Cozy',
  'Famous', 'Simple', 'Useful', 'Common', 'Lovely', 'Modern', 'Mystery', 'Random',
]);

const MAX_CLUE_LENGTH = 48;
const AI_STRATEGY = Object.freeze({
  easy: {
    clueStyle: 'easy',
    infer: 0,
    guessSkill: 0.08,
    voteTemp: 0.35,
    voteNoise: 2.1,
    thinkClue: 760,
    thinkVote: 620,
    thinkGuess: 1150,
  },
  medium: {
    clueStyle: 'medium',
    infer: 0.55,
    guessSkill: 0.5,
    voteTemp: 0.85,
    voteNoise: 1.2,
    thinkClue: 640,
    thinkVote: 520,
    thinkGuess: 950,
  },
  hard: {
    clueStyle: 'hard',
    infer: 0.96,
    guessSkill: 0.9,
    voteTemp: 1.7,
    voteNoise: 0.45,
    thinkClue: 520,
    thinkVote: 440,
    thinkGuess: 780,
  },
});

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clueFitsEntry(clueText, entry) {
  const clueNorm = normalizeText(clueText);
  if (!clueNorm) return false;
  const wordNorm = normalizeText(entry.word);
  if (wordNorm && clueNorm.includes(wordNorm)) return true;
  const clueTokens = clueNorm.split(' ');
  return entry.clues.some((clue) => {
    const entryNorm = normalizeText(clue);
    if (!entryNorm) return false;
    if (clueNorm.includes(entryNorm)) return true;
    return entryNorm.split(' ').some((token) => token.length >= 4 && clueTokens.includes(token));
  });
}

export class MrWhiteGame extends BaseMiniGame {
  constructor() {
    super();
    this.scores = new Map();
    this.clues = [];
    this.votes = [];
    this._phase = 'idle';
    this._stage = 'idle'; // idle | clues | vote | guess | over
    this._wordEntry = null;
    this._whiteId = null;
    this._cursor = 0;
    this._turnToken = 0;
    this._awaitingNext = false;
    this._resolving = false;
    this._nextPlayer = null;
    this._revealed = false;
    this._ended = false;
    this._message = '';
    this._draft = '';
    this._guessDraft = '';
    this._shell = null;
  }

  // ── LIFECYCLE ─────────────────────────────────────────────────────────────

  onInit() {
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._shell = buildTableShell(this, {
      rootClass: 'mr-white-game',
      eyebrow: 'HIDDEN-ROLE WORD DEDUCTION · SECRET ROLES',
      subtitle: 'One player is Mr. White and has no idea what the secret word is. Give a one-word clue in turn, then vote out the suspect.',
      pills: [{ label: 'Phase —' }, { label: 'Clues 0' }, { label: 'Turn —' }],
      hint: '<strong>Pass & Play / Mix Mode:</strong> the privacy curtain hides your role card until it is your turn. <strong>Speak-free:</strong> type your clue — it cannot contain the secret word. <strong>Mr. White:</strong> if caught, one final guess at the word wins it all.',
    });

    this.listen(this._shell.stage, 'submit', (event) => {
      const form = event.target.closest?.('form[data-form]');
      if (!form) return;
      event.preventDefault();
      if (form.dataset.form === 'clue') {
        const input = form.querySelector('[data-input="clue"]');
        this._humanSubmitClue(this.activePlayer, input ? input.value : '');
      } else if (form.dataset.form === 'guess') {
        const input = form.querySelector('[data-input="guess"]');
        this._humanSubmitGuess(this.activePlayer, input ? input.value : '');
      }
    });
    this.listen(this._shell.stage, 'click', (event) => {
      const voteBtn = event.target.closest?.('[data-vote-target]');
      if (voteBtn && !voteBtn.disabled) {
        this._humanCastVote(this.activePlayer, voteBtn.dataset.voteTarget);
      }
    });
    this._render();
  }

  onStart() {
    this._phase = 'playing';
    this._stage = 'clues';
    this._awaitingNext = false;
    this._resolving = false;
    this._revealed = false;
    this._ended = false;
    this.clues = [];
    this.votes = [];
    this._cursor = 0;
    this._draft = '';
    this._guessDraft = '';
    this._wordEntry = pickRandom(WORDS);
    const white = pickRandom(this.players);
    this._whiteId = white.id;
    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this._message = 'Roles are dealt. First clue giver, check your role card!';
    this.beginTurn(this.players[0]);
  }

  onPause() {
    // Nothing animated; role view is rebuilt on resume / next beginTurn.
  }

  onResume() {
    this._render();
  }

  onDestroy() {
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    this.clues = [];
    this.votes = [];
    this._wordEntry = null;
    this._whiteId = null;
    this._nextPlayer = null;
    this._shell = null;
  }

  // ── SMALL HELPERS ─────────────────────────────────────────────────────────

  get _whitePlayer() {
    return this.getPlayer(this._whiteId);
  }

  _playerIndex(playerId) {
    return this.players.findIndex((player) => player.id === playerId);
  }

  _viewer() {
    if (!this._wordEntry || !this._whiteId) return null;
    if (this.mode === 'ai') return this.players.find((player) => !player.isAI) || null;
    if (this._awaitingNext || this._revealed) return null;
    const active = this.activePlayer;
    return active && !active.isAI ? active : null;
  }

  _canHumanAct(player) {
    return Boolean(
      player
      && !player.isAI
      && this.lifecycle === 'playing'
      && this._phase === 'playing'
      && !this._awaitingNext
      && !this._resolving
      && this.activePlayer?.id === player.id,
    );
  }

  _clueFor(playerId) {
    return this.clues.find((entry) => entry.playerId === playerId) || null;
  }

  _voteFor(voterId) {
    return this.votes.find((entry) => entry.voterId === voterId) || null;
  }

  // ── TURN ENTRY (from GameManager after any curtain) ───────────────────────

  onTurnStart(player) {
    if (this._ended || this._phase !== 'playing') return;
    this._turnToken += 1;
    const token = this._turnToken;
    this._awaitingNext = false;
    this._resolving = false;
    this._nextPlayer = null;
    this._cursor = Math.max(0, this._playerIndex(player.id));
    this._draft = '';
    this._guessDraft = '';

    if (this._stage === 'clues') {
      this._message = player.isAI
        ? `${player.name} is thinking of a clue…`
        : `${player.name}, check your role and give one clue.`;
      this._render();
      if (player.isAI) {
        const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
          if (this._stage !== 'clues' || this.activePlayer?.id !== player.id || this._resolving) return;
          this._recordClueAndAdvance(player, this._aiClue(player, strategy), token);
        }, strategy.thinkClue);
      }
      return;
    }

    if (this._stage === 'vote') {
      this._message = player.isAI
        ? `${player.name} is weighing the clues…`
        : `${player.name}, who is Mr. White? Cast your vote.`;
      this._render();
      if (player.isAI) {
        const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
          if (this._stage !== 'vote' || this.activePlayer?.id !== player.id || this._resolving) return;
          const targetId = this._aiVoteChoice(player, strategy);
          if (targetId) this._recordVoteAndAdvance(player, targetId, token);
        }, strategy.thinkVote);
      }
      return;
    }

    if (this._stage === 'guess') {
      if (player.id !== this._whiteId) return;
      this._message = player.isAI
        ? `${player.name} is Mr. White and has one guess at the secret word…`
        : `${player.name}, you were caught as Mr. White! One guess at the secret word.`;
      this._render();
      if (player.isAI) {
        const strategy = tierFor(AI_STRATEGY, player, this.difficulty);
        this.setGameTimeout(() => {
          if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
          if (this._stage !== 'guess' || this.activePlayer?.id !== player.id || this._resolving) return;
          this._submitGuess(player, this._aiGuessWord(player, strategy), token, true);
        }, strategy.thinkGuess);
      }
    }
  }

  /** Neutral handoff: clear private views, then let GameManager route the turn. */
  _handoffTo(next, token, message) {
    if (this._ended || this._phase !== 'playing') return;
    if (this._turnToken !== token) return;
    this._turnToken += 1;
    this._awaitingNext = true;
    this._resolving = false;
    this._nextPlayer = next;
    this._draft = '';
    this._guessDraft = '';
    this._message = message;
    this._render();
    this.emitTurnEnd(next);
  }

  // ── CLUE PHASE ────────────────────────────────────────────────────────────

  _humanSubmitClue(player, rawValue) {
    if (!this._canHumanAct(player) || this._stage !== 'clues') return;
    const raw = String(rawValue ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) {
      this._message = 'Type a clue first — one word or a short phrase.';
      this._draft = '';
      this._render();
      return;
    }
    if (raw.length > MAX_CLUE_LENGTH) {
      this._message = `Keep clues short — ${MAX_CLUE_LENGTH} characters max.`;
      this._draft = raw.slice(0, MAX_CLUE_LENGTH);
      this._render();
      return;
    }
    const norm = normalizeText(raw);
    const wordNorm = normalizeText(this._wordEntry.word);
    const containsWord = wordNorm && new RegExp(`(^|[^a-z0-9])${escapeRegExp(wordNorm)}([^a-z0-9]|$)`).test(norm);
    if (containsWord || !norm) {
      this._message = 'That clue gives away the secret word — try a different clue!';
      this._draft = raw;
      this._render();
      return;
    }
    this._recordClueAndAdvance(player, raw, this._turnToken);
  }

  _recordClueAndAdvance(player, text, token) {
    if (this._ended || this.lifecycle !== 'playing' || this._stage !== 'clues') return;
    if (this._turnToken !== token || this.activePlayer?.id !== player.id || this._resolving) return;
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CLUE_LENGTH);
    if (!clean) return;
    this.clues.push({ playerId: player.id, text: clean });
    this._draft = '';
    this._resolving = true;
    this._message = `${player.name} clues: “${clean}”`;
    this._render();

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
      if (this._stage !== 'clues' || this.activePlayer?.id !== player.id) return;
      const nextIndex = this._cursor + 1;
      if (nextIndex < this.players.length) {
        this._handoffTo(this.players[nextIndex], token, `${this.players[nextIndex].name} is next for a clue.`);
        return;
      }
      this._stage = 'vote';
      this._cursor = 0;
      this._handoffTo(this.players[0], token, 'All clues are in — time to vote!');
    }, 480);
  }

  // ── VOTE PHASE ────────────────────────────────────────────────────────────

  _humanCastVote(player, targetId) {
    if (!this._canHumanAct(player) || this._stage !== 'vote') return;
    if (!targetId || targetId === player.id) return;
    const target = this.getPlayer(targetId);
    if (!target) return;
    this._recordVoteAndAdvance(player, targetId, this._turnToken);
  }

  _recordVoteAndAdvance(player, targetId, token) {
    if (this._ended || this.lifecycle !== 'playing' || this._stage !== 'vote') return;
    if (this._turnToken !== token || this.activePlayer?.id !== player.id || this._resolving) return;
    const target = this.getPlayer(targetId);
    if (!target || target.id === player.id) return;
    this.votes.push({ voterId: player.id, targetId: target.id });
    this._resolving = true;
    this._message = `${player.name} votes for ${target.name}.`;
    this._render();

    this.setGameTimeout(() => {
      if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
      if (this._stage !== 'vote' || this.activePlayer?.id !== player.id) return;
      const nextIndex = this._cursor + 1;
      if (nextIndex < this.players.length) {
        this._handoffTo(this.players[nextIndex], token, `${this.players[nextIndex].name} is next to vote.`);
        return;
      }
      this._message = 'All votes are in — counting the ballots…';
      this._render();
      this.setGameTimeout(() => {
        if (this._ended || this.lifecycle !== 'playing' || this._turnToken !== token) return;
        if (this._stage !== 'vote') return;
        this._resolveVote(token);
      }, 760);
    }, 380);
  }

  _tallyVotes() {
    const counts = new Map(this.players.map((player) => [player.id, 0]));
    for (const vote of this.votes) {
      if (counts.has(vote.targetId)) counts.set(vote.targetId, counts.get(vote.targetId) + 1);
    }
    const max = Math.max(...counts.values());
    const leaders = this.players.filter((player) => counts.get(player.id) === max).map((player) => player.id);
    return { counts, max, leaders };
  }

  _resolveVote(token) {
    if (this._ended || this.lifecycle !== 'playing' || this._stage !== 'vote') return;
    if (this._turnToken !== token) return;
    const { counts, max, leaders } = this._tallyVotes();
    this._resolving = false;

    if (leaders.length !== 1 || max <= 0) {
      this._revealed = true;
      this._stage = 'over';
      this._message = 'The vote is split — nobody is voted out!';
      this._finishReveal('white', {
        reason: 'split',
        detail: 'The table could not agree on a single suspect, so nobody was eliminated. Mr. White slips away with the win!',
      });
      return;
    }

    const eliminatedId = leaders[0];
    const eliminated = this.getPlayer(eliminatedId);
    if (eliminatedId !== this._whiteId) {
      this._revealed = true;
      this._stage = 'over';
      this._finishReveal('white', {
        reason: 'wrong-vote',
        detail: `${eliminated?.name || 'An innocent'} was voted out — but they were a civilian. Mr. White escapes with the win!`,
      });
      return;
    }

    // Caught! Mr. White gets one final guess through a proper turn handoff.
    this._stage = 'guess';
    this._cursor = Math.max(0, this._playerIndex(eliminatedId));
    this._resolving = false;
    const white = this.getPlayer(eliminatedId);
    this._handoffTo(white, token, `${white.name} is Mr. White! One final guess at the secret word…`);
  }

  // ── FINAL GUESS ───────────────────────────────────────────────────────────

  _humanSubmitGuess(player, rawValue) {
    if (!this._canHumanAct(player) || this._stage !== 'guess' || player.id !== this._whiteId) return;
    const raw = String(rawValue ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) {
      this._message = 'Type the secret word to lock in your guess.';
      this._guessDraft = '';
      this._render();
      return;
    }
    this._submitGuess(player, raw, this._turnToken, false);
  }

  _submitGuess(player, rawWord, token, fromAI) {
    if (this._ended || this.lifecycle !== 'playing' || this._stage !== 'guess') return;
    if (this._turnToken !== token || this.activePlayer?.id !== player.id || player.id !== this._whiteId) return;
    if (this._resolving) return;
    const guess = String(rawWord ?? '').replace(/\s+/g, ' ').trim();
    if (!guess) return;
    this._resolving = true;
    const correct = normalizeText(guess) === normalizeText(this._wordEntry.word);
    this._revealed = true;
    this._stage = 'over';
    this._finishReveal(correct ? 'white' : 'civilians', {
      reason: correct ? 'correct-guess' : 'wrong-guess',
      guess,
      fromAI: Boolean(fromAI),
      detail: correct
        ? `${player.name} was caught as Mr. White — but guessed “${this._wordEntry.word}” correctly and steals the win!`
        : `${player.name} was caught as Mr. White and guessed “${guess}” — wrong! The civilians win!`,
    });
  }

  // ── AI BRAINS ─────────────────────────────────────────────────────────────

  _inferCandidateEntries() {
    const scores = WORDS.map((entry) => {
      let score = 0;
      for (const clue of this.clues) {
        if (clueFitsEntry(clue.text, entry)) score += 1;
      }
      return { entry, score };
    }).filter((item) => item.score > 0);
    if (!scores.length) return [];
    const max = Math.max(...scores.map((item) => item.score));
    const top = scores.filter((item) => item.score === max).map((item) => item.entry);
    return top.length ? top : [];
  }

  _aiClue(player, strategy) {
    const used = new Set(this.clues.map((clue) => normalizeText(clue.text)));
    const isWhite = player.id === this._whiteId;

    if (isWhite) {
      if (Math.random() < strategy.infer) {
        const candidates = this._inferCandidateEntries();
        if (candidates.length) {
          const entry = pickRandom(candidates);
          const options = entry.clues.filter((clue) => !used.has(normalizeText(clue)));
          if (options.length) return pickRandom(options);
        }
      }
      const generics = GENERIC_CLUES.filter((clue) => !used.has(normalizeText(clue)));
      return pickRandom(generics.length ? generics : GENERIC_CLUES);
    }

    const entry = this._wordEntry;
    const unused = entry.clues.filter((clue) => !used.has(normalizeText(clue)));
    if (!unused.length) return pickRandom(GENERIC_CLUES);
    if (strategy.clueStyle === 'easy') return unused[0];
    if (strategy.clueStyle === 'medium') return pickRandom(unused);
    // Hard civilians lean on the vaguer end of the clue list.
    const start = Math.max(0, unused.length - 2);
    return pickRandom(unused.slice(start));
  }

  _aiVoteChoice(voter, strategy) {
    const others = this.players.filter((player) => player.id !== voter.id);
    if (!others.length) return null;
    if (voter.id === this._whiteId) {
      // Mr. White keeps his head down and spreads suspicion randomly.
      return pickRandom(others).id;
    }

    const secret = this._wordEntry;
    const scored = others.map((suspect) => {
      const clue = this._clueFor(suspect.id);
      let suspicion = 0;
      if (clue) {
        const norm = normalizeText(clue.text);
        if (clueFitsEntry(clue.text, secret)) suspicion -= 2.4;
        else if (GENERIC_CLUES.some((generic) => norm.includes(normalizeText(generic)))) suspicion += 2.1;
        else if (norm.length <= 3) suspicion += 0.8;
        else if (norm.split(' ').length >= 4) suspicion += 0.35; // overly wordy clues dodge the point
      } else {
        suspicion += 0.3;
      }
      suspicion += (Math.random() - 0.5) * 2 * strategy.voteNoise;
      return { id: suspect.id, suspicion };
    });
    const chosen = weightedPick(scored, (item) => Math.exp(Math.max(-3, Math.min(5, item.suspicion * strategy.voteTemp))));
    return chosen ? chosen.id : pickRandom(others).id;
  }

  _aiGuessWord(white, strategy) {
    const scored = WORDS.map((entry) => {
      let score = 0;
      for (const clue of this.clues) {
        if (clue.playerId !== white.id && clueFitsEntry(clue.text, entry)) score += 1;
      }
      return { entry, score };
    }).sort((a, b) => b.score - a.score);
    const topScore = scored[0]?.score || 0;
    if (topScore <= 0 || Math.random() > strategy.guessSkill) {
      return pickRandom(WORDS).word;
    }
    const top = scored.filter((item) => item.score === topScore).map((item) => item.entry);
    return pickRandom(top).word;
  }

  // ── REVEAL + GAME OVER ────────────────────────────────────────────────────

  _finishReveal(winnerSide, { reason, detail, guess = null, fromAI = false }) {
    if (this._ended) return;
    this._ended = true;
    this._phase = 'over';
    this._turnToken += 1;
    const white = this._whitePlayer;
    const word = this._wordEntry.word;
    const whiteWins = winnerSide === 'white';
    const winnerIds = whiteWins
      ? (white ? [white.id] : [])
      : this.players.filter((player) => player.id !== this._whiteId).map((player) => player.id);

    for (const player of this.players) {
      const score = winnerIds.includes(player.id) ? 1 : 0;
      this.scores.set(player.id, score);
      this.emitScoreUpdate(player.id, score);
    }

    const summary = `${detail} ${white ? `Mr. White was ${white.name}` : 'Mr. White'} · secret word: “${word}”.`;
    this._message = summary;
    this._render();

    this.emitGameOver({
      players: resultPlayers(this.players, this.scores),
      winnerIds: winnerIds.length ? winnerIds : winnerIdsFor(this.players, this.scores),
      rounds: 1,
      summary,
      meta: {
        secretWord: word,
        mrWhiteId: this._whiteId,
        mrWhiteName: white?.name || '',
        winnerSide,
        reason,
        guess,
        guessByAI: Boolean(fromAI),
        clues: this.clues.map((clue) => ({ ...clue })),
        votes: this.votes.map((vote) => ({ ...vote })),
      },
    });
  }

  // ── RENDER ────────────────────────────────────────────────────────────────

  _renderRoleCard(viewer) {
    if (!viewer || !this._wordEntry || !this._whiteId) return null;
    const isWhite = viewer.id === this._whiteId;
    const card = make('div', `role-card ${isWhite ? 'role-card--white' : 'role-card--teal'}`);
    const kicker = make('span', 'role-card-kicker', 'Secret role · your eyes only');
    const title = make('h3', '', isWhite ? 'You are Mr. White' : 'You are a Civilian');
    card.append(kicker, title);
    if (isWhite) {
      const copy = make('p', '', 'You do NOT know the secret word. Bluff a clue that blends in, dodge the vote — and if they catch you, guess the word to steal the win.');
      card.appendChild(copy);
    } else {
      const word = make('div', 'secret-word', this._wordEntry.word);
      const copy = make('p', '', 'Everyone except Mr. White shares this word. Give a clue that proves you know it without making it too easy for the imposter.');
      card.append(word, copy);
    }
    return card;
  }

  _renderClueList(revealed) {
    const list = make('ul', 'clue-list');
    for (const clue of this.clues) {
      const player = this.getPlayer(clue.playerId);
      const item = make('li', 'clue-item');
      if (revealed && clue.playerId === this._whiteId) item.classList.add('is-mafia');
      const who = make('b', '', `${player?.name || 'Player'}${revealed && clue.playerId === this._whiteId ? ' (Mr. White)' : ''}: `);
      item.append(who, document.createTextNode(`“${clue.text}”`));
      list.appendChild(item);
    }
    return list;
  }

  _renderVoteLog() {
    const list = make('ul', 'event-log');
    for (const vote of this.votes) {
      const voter = this.getPlayer(vote.voterId);
      const target = this.getPlayer(vote.targetId);
      const item = make('li', 'event-item');
      if (vote.targetId === this._whiteId && this._revealed) item.classList.add('is-danger');
      item.textContent = `${voter?.name || 'Player'} voted for ${target?.name || 'Player'}`;
      list.appendChild(item);
    }
    return list;
  }

  _renderPlayerGrid(active) {
    const grid = make('div', 'player-grid');
    for (const player of this.players) {
      const tag = make('span', 'player-tag');
      tag.style.setProperty('--pc', player.color || '#ffd23f');
      if (active?.id === player.id && !this._awaitingNext) tag.classList.add('is-active');
      const mark = make('span', '', player.isAI ? '🤖' : '🙂');
      tag.appendChild(mark);
      const nameText = make('span', '', player.name);
      tag.appendChild(nameText);
      const clue = this._clueFor(player.id);
      const vote = this._voteFor(player.id);
      let note = '';
      if (this._revealed && player.id === this._whiteId) note = 'Mr. White';
      else if (this._stage === 'clues' && clue) note = 'clued';
      else if (this._stage === 'vote' && vote) note = 'voted';
      else if (this._stage === 'vote' && clue) note = 'clued';
      if (note) {
        const small = make('small', '', note);
        tag.appendChild(small);
      }
      grid.appendChild(tag);
    }
    return grid;
  }

  _renderRoleHintNote(viewer) {
    if (!viewer) return make('p', 'social-note', 'Role cards stay hidden between passes — the next player will unlock theirs behind the privacy curtain.');
    const isWhite = viewer.id === this._whiteId;
    return make('p', 'social-note', isWhite
      ? 'Mr. White tip: listen for the shape of the clues, then borrow an idea that sounds safe.'
      : 'Civilian tip: be clear enough to prove you know the word, vague enough that Mr. White cannot steal it.');
  }

  _render() {
    if (!this._shell) return;
    const active = this.activePlayer;
    const viewer = this._viewer();
    const phaseLabel = this._stage === 'clues' ? 'Clue phase'
      : this._stage === 'vote' ? 'Vote phase'
        : this._stage === 'guess' ? 'Final guess'
          : this._stage === 'over' ? 'Reveal' : 'Dealing roles';
    const phaseClass = this._stage === 'clues' ? 'is-day' : 'is-night';
    this._shell.setPills(
      phaseLabel,
      `${this.clues.length} clue${this.clues.length === 1 ? '' : 's'}`,
      this._awaitingNext ? `Passing to ${this._nextPlayer?.name || 'next'}` : active ? `${active.name}${active.isAI ? ' (bot)' : ''}` : '—',
    );

    const panel = make('div', 'social-panel');

    // Phase chip + big prompt
    const phaseChip = make('div', `mafia-phase ${phaseClass}`, this._stage === 'over' ? 'ROUND COMPLETE' : phaseLabel.toUpperCase());
    panel.appendChild(phaseChip);
    const prompt = make('p', 'social-big', this._message || 'Get ready…');
    panel.appendChild(prompt);

    // Role card (only for the current viewer)
    const roleCard = this._renderRoleCard(viewer);
    if (roleCard) panel.appendChild(roleCard);

    // Stage body
    if (this._stage === 'clues' || this._stage === 'vote' || this._stage === 'guess' || this._stage === 'over') {
      if (this.clues.length) {
        const clueLabel = make('p', 'social-note', this._revealed ? 'Clues — Mr. White’s clue is highlighted.' : 'Clues on the table, in speaking order:');
        panel.append(clueLabel, this._renderClueList(this._revealed));
      }
    }

    if (this._stage === 'clues' && active) {
      if (!active.isAI && !this._awaitingNext && !this._resolving && this.lifecycle === 'playing') {
        const form = make('form', 'social-input-row');
        form.dataset.form = 'clue';
        form.setAttribute('autocomplete', 'off');
        const input = make('input', 'social-input');
        input.type = 'text';
        input.maxLength = MAX_CLUE_LENGTH;
        input.placeholder = 'One clue for the secret word…';
        input.dataset.input = 'clue';
        input.value = this._draft || '';
        input.setAttribute('aria-label', 'Your clue');
        input.enterKeyHint = 'send';
        const btn = make('button', 'table-btn table-btn--primary', 'Give clue');
        btn.type = 'submit';
        form.append(input, btn);
        panel.appendChild(form);
      } else if (active.isAI && !this._awaitingNext) {
        const note = make('p', 'social-note', `${active.name} (${String(active.difficulty || this.difficulty || 'easy').toUpperCase()} bot) is choosing a clue…`);
        panel.appendChild(note);
      }
    }

    if (this._stage === 'vote' && active) {
      if (!active.isAI && !this._awaitingNext && !this._resolving && this.lifecycle === 'playing') {
        const grid = make('div', 'option-grid');
        for (const player of this.players) {
          if (player.id === active.id) continue;
          const clue = this._clueFor(player.id);
          const btn = make('button', 'table-btn table-btn--coral', `${player.name}${clue ? ` — “${clue.text}”` : ''}`);
          btn.type = 'button';
          btn.dataset.voteTarget = player.id;
          btn.setAttribute('aria-label', `Vote out ${player.name}`);
          grid.appendChild(btn);
        }
        panel.appendChild(grid);
        panel.appendChild(make('p', 'social-note', 'Tap a suspect to vote them out. Most votes leaves the game; a tied vote lets Mr. White escape.'));
      } else if (active.isAI && !this._awaitingNext) {
        panel.appendChild(make('p', 'social-note', `${active.name} (${String(active.difficulty || this.difficulty || 'easy').toUpperCase()} bot) is deciding whom to trust…`));
      }
    }

    if (this.votes.length) {
      panel.appendChild(make('p', 'social-note', 'Votes cast so far:'));
      panel.appendChild(this._renderVoteLog());
    }

    if (this._stage === 'guess' && active) {
      if (!active.isAI && !this._awaitingNext && !this._resolving && this.lifecycle === 'playing' && active.id === this._whiteId) {
        const form = make('form', 'social-input-row');
        form.dataset.form = 'guess';
        form.setAttribute('autocomplete', 'off');
        const input = make('input', 'social-input');
        input.type = 'text';
        input.maxLength = 32;
        input.placeholder = 'Type the secret word…';
        input.dataset.input = 'guess';
        input.value = this._guessDraft || '';
        input.setAttribute('aria-label', 'Final guess at the secret word');
        input.enterKeyHint = 'done';
        const btn = make('button', 'table-btn table-btn--primary', 'Lock in guess');
        btn.type = 'submit';
        form.append(input, btn);
        panel.appendChild(form);
        panel.appendChild(make('p', 'social-note', 'One shot: match the secret word exactly and Mr. White wins; miss and the civilians win.'));
      } else if (active.isAI && !this._awaitingNext) {
        panel.appendChild(make('p', 'social-note', `${active.name} stares at the ceiling, stalling for time…`));
      }
    }

    if (this._stage === 'over' && this._whitePlayer) {
      panel.appendChild(make('p', 'social-big', `Mr. White was ${this._whitePlayer.name} · secret word: “${this._wordEntry?.word}”`));
    }

    if (this._awaitingNext && !this._revealed) {
      panel.appendChild(make('p', 'social-note', this._nextPlayer?.isAI
        ? `${this._nextPlayer.name} (bot) is up next…`
        : `Pass the device to ${this._nextPlayer?.name || 'the next player'} — their private role card waits behind the curtain.`));
    }

    // Public roster
    panel.appendChild(this._renderPlayerGrid(active));
    panel.appendChild(this._renderRoleHintNote(viewer));

    this._shell.stage.replaceChildren(panel);

    // Action row: compact stage summary (the real controls live inside the panel)
    const row = make('div', 'table-row');
    const chipPhase = make('span', 'table-chip');
    chipPhase.textContent = `${phaseLabel} · step ${Math.min((this._stage === 'vote' ? this.votes.length : this.clues.length) + 1, this.players.length)}/${this.players.length}`;
    row.appendChild(chipPhase);
    const chipWord = make('span', 'table-chip');
    chipWord.textContent = this._revealed ? `Word: ${this._wordEntry?.word || '—'}` : `Word: ${viewer && viewer.id !== this._whiteId ? this._wordEntry?.word : 'hidden'}`;
    row.appendChild(chipWord);
    for (const player of this.players) {
      const chip = make('span', 'table-chip');
      if (active?.id === player.id && !this._awaitingNext) chip.classList.add('is-active');
      chip.textContent = `${player.name} ${this.scores.get(player.id) || 0}`;
      row.appendChild(chip);
    }
    this._shell.actions.replaceChildren(row);

    if (this._stage === 'over') this._shell.setLog('Round over — Mr. White is unmasked.');
    else if (this._awaitingNext) this._shell.setLog(`Waiting for ${this._nextPlayer?.name || 'the next player'}…`);
    else if (this._stage === 'guess') this._shell.setLog('Mr. White was voted out and gets one final guess at the secret word.');
    else if (this._stage === 'vote') this._shell.setLog('Each player votes once for a suspect. Tally the votes at the end of the round.');
    else this._shell.setLog('Each player gives one clue. Never say the secret word itself. Bots read the room at their difficulty tier.');
  }
}
