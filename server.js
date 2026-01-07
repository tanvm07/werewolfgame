/**
 * LAN Werewolf Game server
 *
 * Installation: npm install
 * Start: npm start
 * Connect: http://<LAN-IP>:3000
 */

const path = require('path');
const os = require('os');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

const PHASES = {
  LOBBY: 'lobby',
  NIGHT: 'night',
  DAY: 'day',
  DEFENSE: 'defense',
  LYNCH: 'lynch',
  TRANSITION: 'transition',
  GAME_OVER: 'game_over',
};

const ROLE_INFO = {
  villager: {
    name: 'Villager',
    team: 'village',
    description: 'An innocent townsperson with no special actions.',
  },
  werewolf: {
    name: 'Werewolf',
    team: 'werewolf',
    description: 'Works with other werewolves to eliminate townsfolk each night.',
    nightlyAction: 'vote',
  },
  doctor: {
    name: 'Doctor',
    team: 'village',
    description: 'Chooses one player to protect from attacks each night (may self-save).',
    nightlyAction: 'save',
  },
  investigator: {
    name: 'Investigator',
    team: 'village',
    description: "Can learn one player's role each night.",
    nightlyAction: 'investigate',
  },
  clown: {
    name: 'Clown',
    team: 'neutral',
    description:
      'Wins individually when executed. The town loses its next trial, the pack loses its next hunt if they kill you, and investigators read you as a Werewolf.',
  },
  wolf_cub: {
    name: 'Wolf Cub',
    team: 'werewolf',
    description: 'Counts as a werewolf. If lynched, the pack gets two kills the following night.',
    nightlyAction: 'vote',
  },
  mason: {
    name: 'Mason',
    team: 'village',
    description: 'Knows the other mason at the start of the game. Loyal to the village.',
  },
};

const MODE_DEFINITIONS = {
  simple: {
    label: 'Simple',
    minPlayers: 5,
    description: 'Villagers, Werewolves, Doctor, Investigator.',
  },
  spicy: {
    label: 'Spicy',
    minPlayers: 5,
    description: 'Simple roles plus one random special (Clown, Wolf Cub, or duo Masons).',
  },
  superSpicy: {
    label: 'Super Spicy',
    minPlayers: 7,
    description: 'Simple roles plus Clown, Wolf Cub, and both Masons.',
  },
};

const NIGHT_DURATION = 60 * 1000;
const DISCUSSION_DURATION = 2 * 60 * 1000;
const DEFENSE_DURATION = 30 * 1000;
const LYNCH_DURATION = 45 * 1000;
const TRANSITION_DURATION = 6 * 1000;
const WHISPER_MAX_LENGTH = 160;

const AVATARS = [
  'owl.svg',
  'fox.svg',
  'bat.svg',
  'cat.svg',
  'crow.svg',
  'deer.svg',
  'wolf.svg',
  'stag.svg',
  'pumpkin.svg',
  'ghost.svg',
  'witch.svg',
  'skeleton.svg',
  'vampire.svg',
  'zombie.svg',
  'frankenstein.svg',
  'spider.svg',
];

const SOUNDS = {
  lobby: 'start.wav',
  nightStart: 'night.wav',
  nightEnd: 'dawn.wav',
  kill: 'eliminate.wav',
  vote: 'vote.wav',
  victory: 'victory.wav',
};

const state = createInitialState();

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

server.listen(PORT, () => {
  console.log(`Werewolf server running on port ${PORT}`);
});

io.on('connection', (socket) => {
  sendStateToSocket(socket);

  socket.on('hello', (payload) => {
    if (payload && payload.playerId) {
      reconnectPlayer(socket, payload.playerId);
    } else {
      sendStateToSocket(socket);
    }
  });

  socket.on('declareHost', ({ name }) => {
    const trimmed = safeName(name);
    if (!trimmed) {
      socket.emit('errorMessage', 'Please provide a name before claiming host.');
      return;
    }
    if (state.hostId && state.hostId !== socket.id) {
      socket.emit('errorMessage', 'Host already claimed.');
      return;
    }

    state.hostId = socket.id;

    let player = getPlayerBySocket(socket.id);
    if (!player) {
      player = addPlayer(socket, trimmed);
    } else {
      player.name = trimmed;
    }
    player.isHost = true;
    pushAnnouncement(`${player.name} is hosting the game.`);
    announceLanLinks();
    queueSound('lobby');
    broadcastState();
  });

  socket.on('joinLobby', ({ name }) => {
    const trimmed = safeName(name);
    if (!trimmed) {
      socket.emit('errorMessage', 'Enter a name between 2 and 16 characters.');
      return;
    }

    if (state.phase !== PHASES.LOBBY) {
      socket.emit('errorMessage', 'Game already in progress. Please wait for the next round.');
      return;
    }

    if (state.players.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      socket.emit('errorMessage', 'That name is taken. Try another.');
      return;
    }

    const player = addPlayer(socket, trimmed);
    pushAnnouncement(`${player.name} joined the lobby.`);
    broadcastState();
  });

  socket.on('setReady', ({ ready }) => {
    const player = getPlayerBySocket(socket.id);
    if (!player || state.phase !== PHASES.LOBBY) {
      return;
    }
    player.ready = Boolean(ready);
    broadcastState();
  });

  socket.on('startGame', ({ mode }) => {
    if (!isHost(socket.id)) {
      socket.emit('errorMessage', 'Only the host can start the game.');
      return;
    }
    if (!MODE_DEFINITIONS[mode]) {
      socket.emit('errorMessage', 'Unknown mode selected.');
      return;
    }
    if (state.phase !== PHASES.LOBBY) {
      socket.emit('errorMessage', 'Game already in progress.');
      return;
    }
    if (state.players.length < MODE_DEFINITIONS[mode].minPlayers) {
      socket.emit(
        'errorMessage',
        `Need at least ${MODE_DEFINITIONS[mode].minPlayers} players for ${MODE_DEFINITIONS[mode].label}.`
      );
      return;
    }
    startGame(mode);
  });

  socket.on('submitWerewolfVote', ({ targetId }) => {
    if (!canSubmitNightAction(socket.id, 'vote')) {
      return;
    }
    const target = state.players.find((p) => p.id === targetId && p.alive);
    const acting = getPlayerBySocket(socket.id);
    if (!target || !acting) {
      return;
    }
    state.nightActions.werewolfVotes[acting.id] = target.id;
    pushPrivateLog(acting.id, `You voted to attack ${target.name}.`);
    maybeResolveNightEarly();
    broadcastState();
  });

  socket.on('submitDoctorSave', ({ targetId }) => {
    if (!canSubmitNightAction(socket.id, 'save')) {
      return;
    }
    const acting = getPlayerBySocket(socket.id);
    const target = state.players.find((p) => p.id === targetId);
    if (!target) {
      return;
    }
    state.nightActions.doctor = target.id;
    pushPrivateLog(acting.id, `You prepared to protect ${target.name}.`);
    maybeResolveNightEarly();
    broadcastState();
  });

  socket.on('submitInvestigation', ({ targetId }) => {
    if (!canSubmitNightAction(socket.id, 'investigate')) {
      return;
    }
    const acting = getPlayerBySocket(socket.id);
    const target = state.players.find((p) => p.id === targetId);
    if (!target) {
      return;
    }
    state.nightActions.investigator = target.id;
    pushPrivateLog(acting.id, `You will investigate ${target.name}.`);
    maybeResolveNightEarly();
    broadcastState();
  });

  socket.on('sendWhisper', ({ targetId, message }) => {
    if (state.phase !== PHASES.NIGHT) {
      return;
    }
    const sender = getPlayerBySocket(socket.id);
    if (!sender || !sender.alive) {
      return;
    }
    if (state.nightActions.whispers[sender.id]) {
      socket.emit('errorMessage', 'You already whispered this night.');
      return;
    }
    const target = state.players.find((p) => p.id === targetId && p.alive);
    if (!target || target.id === sender.id) {
      socket.emit('errorMessage', 'Pick another player to whisper to.');
      return;
    }
    if (typeof message !== 'string') {
      socket.emit('errorMessage', 'Enter a short message to whisper.');
      return;
    }
    let sanitized = message.trim().replace(/\s+/g, ' ');
    if (!sanitized) {
      socket.emit('errorMessage', 'Enter a short message to whisper.');
      return;
    }
    if (sanitized.length > WHISPER_MAX_LENGTH) {
      sanitized = sanitized.slice(0, WHISPER_MAX_LENGTH).trim();
    }
    state.nightActions.whispers[sender.id] = {
      targetId: target.id,
      message: sanitized,
      time: Date.now(),
    };
    pushPrivateLog(sender.id, `You whispered to ${target.name}: ${sanitized}`);
    pushPrivateLog(target.id, `${sender.name} whispered: ${sanitized}`);
    broadcastState();
  });

  socket.on('voteToEndDiscussion', () => {
    if (state.phase !== PHASES.DAY) {
      return;
    }
    const player = getPlayerBySocket(socket.id);
    if (!player || !player.alive) {
      return;
    }
    state.discussionEndVotes.add(player.id);
    checkDiscussionVote();
    broadcastState();
  });

  socket.on('submitDefenseVote', ({ targetId }) => {
    if (state.phase !== PHASES.DEFENSE) {
      return;
    }
    const player = getPlayerBySocket(socket.id);
    const target = state.players.find((p) => p.id === targetId && p.alive);
    if (!player || !target || !player.alive) {
      return;
    }
    state.defenseVotes[player.id] = target.id;
    maybeResolveDefenseEarly();
    broadcastState();
  });

  socket.on('submitLynchVote', ({ decision }) => {
    if (state.phase !== PHASES.LYNCH) {
      return;
    }
    const player = getPlayerBySocket(socket.id);
    if (!player || !player.alive) {
      return;
    }
    if (!['execute', 'spare'].includes(decision)) {
      return;
    }
    state.lynchVotes[player.id] = decision;
    maybeResolveLynchEarly();
    broadcastState();
  });

  socket.on('resetGame', () => {
    if (!isHost(socket.id)) {
      socket.emit('errorMessage', 'Only the host can reset.');
      return;
    }
    resetToLobby();
  });

  socket.on('disconnect', () => {
    const player = getPlayerBySocket(socket.id);
    if (player) {
      player.connected = false;
      player.socketId = null;
      pushAnnouncement(`${player.name} disconnected.`);
      broadcastState();
    } else if (state.hostId === socket.id) {
      state.hostId = null;
      pushAnnouncement('Host disconnected. Another player may claim host.');
      broadcastState();
    }
  });
});

function createInitialState() {
  return {
    hostId: null,
    phase: PHASES.LOBBY,
    mode: null,
    players: [],
    logs: [],
    nightCount: 0,
    dayCount: 0,
    pendingDoubleKill: false,
    doubleKillActive: false,
    masons: [],
    nightActions: {
      werewolfVotes: {},
      doctor: null,
      investigator: null,
      whispers: {},
    },
    defenseVotes: {},
    lynchVotes: {},
    discussionEndVotes: new Set(),
    defenseTarget: null,
    trialTargets: [],
    currentTrialIndex: 0,
    lanLinks: getLanLinks(),
    werewolfRange: null,
    actualWolfCount: null,
    gameSummary: null,
    skipTrials: 0,
    skipWerewolfAttack: 0,
    werewolvesSilenced: false,
    clownWinners: [],
    phaseEndsAt: null,
    timers: {
      phase: null,
    },
    announcements: [],
    pendingSounds: [],
    winner: null,
    winningTeam: null,
    highlightEvent: null,
  };
}

function resetTransientState() {
  clearPhaseTimer();
  state.nightActions = { werewolfVotes: {}, doctor: null, investigator: null, whispers: {} };
  state.defenseVotes = {};
  state.lynchVotes = {};
  state.discussionEndVotes = new Set();
  state.defenseTarget = null;
  state.trialTargets = [];
  state.currentTrialIndex = 0;
  state.announcements = [];
  state.pendingSounds = [];
  state.phaseEndsAt = null;
}

function resetToLobby() {
  clearPhaseTimer();
  state.phase = PHASES.LOBBY;
  state.mode = null;
  state.logs = [];
  state.nightCount = 0;
  state.dayCount = 0;
  state.pendingDoubleKill = false;
  state.doubleKillActive = false;
  state.masons = [];
  state.winner = null;
  state.winningTeam = null;
  state.players.forEach((player) => {
    player.role = null;
    player.alignment = null;
    player.alive = true;
    player.ready = false;
    player.privateLog = [];
    player.investigationResults = [];
    player.revealedRole = null;
  });
  state.werewolfRange = null;
  state.actualWolfCount = null;
  state.gameSummary = null;
  state.skipTrials = 0;
  state.skipWerewolfAttack = 0;
  state.werewolvesSilenced = false;
  state.clownWinners = [];
  state.highlightEvent = null;
  resetTransientState();
  pushAnnouncement('Returned to lobby.');
  queueSound('lobby');
  broadcastState();
}

function addPlayer(socket, name) {
  const avatar = pickAvatar();
  const player = {
    id: generateId(),
    name,
    avatar,
    role: null,
    alignment: null,
    alive: true,
    ready: false,
    socketId: socket.id,
    connected: true,
    privateLog: [],
    isHost: false,
    investigationResults: [],
    revealedRole: null,
  };
  socket.data.playerId = player.id;
  state.players.push(player);
  return player;
}

function reconnectPlayer(socket, playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) {
    sendStateToSocket(socket);
    return;
  }
  player.socketId = socket.id;
  player.connected = true;
  socket.data.playerId = player.id;
  if (player.isHost) {
    state.hostId = socket.id;
    announceLanLinks();
  }
  pushAnnouncement(`${player.name} reconnected.`);
  broadcastState();
}

function startGame(modeKey) {
  const mode = MODE_DEFINITIONS[modeKey];
  if (!mode) {
    return;
  }
  state.skipTrials = 0;
  state.skipWerewolfAttack = 0;
  state.werewolvesSilenced = false;
  state.clownWinners = [];
  state.highlightEvent = null;
  assignRoles(modeKey);
  state.mode = modeKey;
  state.phase = PHASES.NIGHT;
  state.nightCount = 1;
  state.dayCount = 0;
  state.logs = [];
  state.winner = null;
  state.winningTeam = null;
  state.pendingDoubleKill = false;
  state.doubleKillActive = false;
  state.gameSummary = null;
  state.players.forEach((player) => {
    const roleInfo = ROLE_INFO[player.role];
    player.alive = true;
    player.ready = false;
    player.privateLog = [
      {
        id: generateId(),
        text: `Your role is ${roleInfo.name}.`,
        time: Date.now(),
      },
    ];
    player.investigationResults = [];
    player.revealedRole = null;
    if (roleInfo.team === 'werewolf') {
      const packmates = state.players
        .filter((other) => other.id !== player.id && ROLE_INFO[other.role]?.team === 'werewolf')
        .map((other) => other.name);
      if (packmates.length > 0) {
        player.privateLog.push({
          id: generateId(),
          text: `You sense your packmates: ${packmates.join(', ')}.`,
          time: Date.now(),
        });
      }
    }
    if (state.masons.includes(player.id)) {
      const others = state.masons
        .filter((otherId) => otherId !== player.id)
        .map((otherId) => getPlayerById(otherId)?.name)
        .filter(Boolean);
      if (others.length > 0) {
        player.privateLog.push({
          id: generateId(),
          text: `You sense a fellow Mason: ${others.join(', ')}.`,
          time: Date.now(),
        });
      }
    }
  });
  queueSound('nightStart');
  pushLog({ text: `Night ${state.nightCount} begins.`, phase: PHASES.NIGHT });
  resetTransientState();
  if (state.werewolfRange) {
    const { min, max } = state.werewolfRange;
    const rangeText = min === max ? `${min} werewolf` : `${min}–${max} werewolves`;
    pushLog({ text: `Rumors whisper of ${rangeText} stalking the village.`, phase: PHASES.NIGHT });
  }
  applyWerewolfSilence();
  setPhaseTimer(NIGHT_DURATION, resolveNight);
  announceLanLinks();
  broadcastState();
}

function assignRoles(modeKey) {
  const players = shuffle([...state.players]);
  const total = players.length;

  let specials = [];
  if (modeKey === 'spicy') {
    const options = [];
    if (total >= 6) {
      options.push(['mason', 'mason']);
    }
    options.push(['clown']);
    options.push(['wolf_cub']);
    specials = options[Math.floor(Math.random() * options.length)];
  } else if (modeKey === 'superSpicy') {
    specials = ['clown', 'wolf_cub', 'mason', 'mason'];
  }

  const baseSpecialCount = 2 + specials.length; // doctor + investigator
  if (baseSpecialCount >= total) {
    throw new Error('Not enough players to distribute roles.');
  }

  const remainingSlots = total - baseSpecialCount;
  if (remainingSlots <= 0) {
    throw new Error('Role assignment failed because of insufficient players.');
  }

  let minWolfCount = Math.max(1, Math.floor(total * 0.2));
  let maxWolfCount = Math.max(minWolfCount, Math.floor(total * 0.33));
  minWolfCount = Math.min(minWolfCount, remainingSlots);
  maxWolfCount = Math.min(Math.max(minWolfCount, maxWolfCount), remainingSlots);
  if (maxWolfCount < 1) {
    maxWolfCount = 1;
  }
  if (minWolfCount < 1) {
    minWolfCount = 1;
  }
  if (minWolfCount > maxWolfCount) {
    minWolfCount = maxWolfCount;
  }
  const wolfCount = randomIntInclusive(minWolfCount, maxWolfCount);
  const villagersNeeded = remainingSlots - wolfCount;
  if (villagersNeeded < 0) {
    throw new Error('Role assignment failed because of insufficient players.');
  }
  state.werewolfRange = { min: minWolfCount, max: maxWolfCount };
  state.actualWolfCount = wolfCount;

  const roles = [];
  for (let i = 0; i < wolfCount; i += 1) {
    roles.push('werewolf');
  }
  roles.push('doctor');
  roles.push('investigator');
  specials.forEach((role) => roles.push(role));
  for (let i = 0; i < villagersNeeded; i += 1) {
    roles.push('villager');
  }

  shuffle(roles);
  const masonIds = [];
  players.forEach((player, index) => {
    const role = roles[index] || 'villager';
    player.role = role;
    player.alignment = ROLE_INFO[role].team;
    if (role === 'mason') {
      masonIds.push(player.id);
    }
  });
  state.masons = masonIds;
}

function safeName(raw) {
  if (!raw) {
    return null;
  }
  const trimmed = String(raw).trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2 || trimmed.length > 16) {
    return null;
  }
  return trimmed;
}

function pickAvatar() {
  const counts = {};
  AVATARS.forEach((file) => {
    counts[file] = 0;
  });
  state.players.forEach((player) => {
    if (counts[player.avatar] !== undefined) {
      counts[player.avatar] += 1;
    }
  });
  const sorted = AVATARS.slice().sort((a, b) => counts[a] - counts[b]);
  return sorted[0];
}

function isHost(socketId) {
  return state.hostId === socketId;
}

function getPlayerBySocket(socketId) {
  if (!socketId) {
    return null;
  }
  return state.players.find((p) => p.socketId === socketId);
}

function getPlayerById(playerId) {
  return state.players.find((p) => p.id === playerId);
}

function canSubmitNightAction(socketId, type) {
  if (state.phase !== PHASES.NIGHT) {
    return false;
  }
  const player = getPlayerBySocket(socketId);
  if (!player || !player.alive) {
    return false;
  }
  const role = ROLE_INFO[player.role];
  if (!role || role.nightlyAction !== type) {
    return false;
  }
  return true;
}

function maybeResolveNightEarly() {
  if (state.phase !== PHASES.NIGHT) {
    return;
  }
  const aliveWerewolves = state.players.filter(
    (p) => p.alive && ROLE_INFO[p.role]?.team === 'werewolf' && ROLE_INFO[p.role]?.nightlyAction === 'vote'
  );
  const wolvesDone = aliveWerewolves.every((wolf) => state.nightActions.werewolfVotes[wolf.id]);
  const doctor = state.players.find((p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'save');
  const docDone = !doctor || Boolean(state.nightActions.doctor);
  const investigator = state.players.find((p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'investigate');
  const investigatorDone = !investigator || Boolean(state.nightActions.investigator);

  if (wolvesDone && docDone && investigatorDone) {
    resolveNight();
  }
}

function resolveNight() {
  if (state.phase !== PHASES.NIGHT) {
    return;
  }
  clearPhaseTimer();
  const summary = [];
  const alive = state.players.filter((p) => p.alive);
  const doctorTarget = state.nightActions.doctor;
  const investigatorTarget = state.nightActions.investigator;
  const doctorPlayer = state.players.find((p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'save');
  const investigatorPlayer = state.players.find((p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'investigate');
  const doubleKillThisNight = state.doubleKillActive;

  let nightKills = [];
  if (!state.werewolvesSilenced) {
    const werewolfVotes = tally(Object.values(state.nightActions.werewolfVotes));
    const wolfTargets = rankVotes(werewolfVotes);
    if (wolfTargets.length > 0) {
      nightKills.push(wolfTargets[0]);
      if (doubleKillThisNight) {
        const alternative = wolfTargets.find((candidate) => candidate !== nightKills[0]);
        if (alternative) {
          nightKills.push(alternative);
        } else {
          const eligible = alive
            .map((p) => p.id)
            .filter((id) => id !== nightKills[0] && id !== doctorTarget);
          if (eligible.length > 0) {
            nightKills.push(eligible[Math.floor(Math.random() * eligible.length)]);
          }
        }
      }
    }
    nightKills = Array.from(new Set(nightKills));
  } else {
    summary.push('The pack was too shaken to hunt this night.');
  }
  const protectedId = doctorTarget || null;

  const killedPlayers = [];
  const savedPlayers = [];
  nightKills.forEach((targetId) => {
    const target = getPlayerById(targetId);
    if (!target || !target.alive) {
      return;
    }
    if (protectedId === targetId) {
      summary.push(`${target.name} was attacked but survived thanks to protection.`);
      if (doctorPlayer) {
        pushPrivateLog(
          doctorPlayer.id,
          `You successfully saved ${target.name}${target.id === doctorPlayer.id ? ' (yourself)' : ''}.`
        );
      }
      if (target.id !== doctorPlayer?.id) {
        pushPrivateLog(target.id, 'You were attacked last night but survived!');
      }
      savedPlayers.push(target);
      return;
    }
    target.alive = false;
    revealRole(target);
    killedPlayers.push(target);
    summary.push(`${target.name} was found dead in the morning.`);
    if (target.role === 'clown') {
      if (!state.clownWinners.includes(target.id)) {
        state.clownWinners.push(target.id);
      }
      state.skipWerewolfAttack = Math.max(state.skipWerewolfAttack, 1);
      summary.push("The Clown's final laugh rattles the pack, claiming a solo victory. The wolves will miss their next hunt.");
    }
  });

  if (investigatorTarget) {
    const target = getPlayerById(investigatorTarget);
    if (investigatorPlayer && investigatorPlayer.alive && target) {
      const info = ROLE_INFO[target.role];
      const perceivedName = target.role === 'clown' ? 'Werewolf' : info ? info.name : 'mystery role';
      const perceivedTeam = target.role === 'clown' ? 'werewolf' : info ? info.team : 'unknown';
      pushPrivateLog(investigatorPlayer.id, `${target.name} appears to be a ${perceivedName}.`);
      investigatorPlayer.investigationResults = investigatorPlayer.investigationResults || [];
      investigatorPlayer.investigationResults.push({
        id: target.id,
        name: target.name,
        role: perceivedName,
        alignment: perceivedTeam,
        time: Date.now(),
      });
      if (investigatorPlayer.investigationResults.length > 12) {
        investigatorPlayer.investigationResults.splice(
          0,
          investigatorPlayer.investigationResults.length - 12
        );
      }
    }
  }

  if (!protectedId && nightKills.length === 0) {
    if (!state.werewolvesSilenced) {
      summary.push('The night was quiet. No one was harmed.');
    }
  }

  if (killedPlayers.length > 0) {
    state.highlightEvent = {
      scope: 'night',
      type: 'kill',
      victims: killedPlayers.map(summarizePlayer),
      saved: savedPlayers.map(summarizePlayer),
    };
  } else if (savedPlayers.length > 0) {
    state.highlightEvent = {
      scope: 'night',
      type: 'saved',
      saved: savedPlayers.map(summarizePlayer),
    };
  } else {
    state.highlightEvent = {
      scope: 'night',
      type: 'none',
    };
  }

  state.doubleKillActive = false;
  state.werewolvesSilenced = false;

  if (killedPlayers.length > 0) {
    killedPlayers.forEach((victim) => {
      pushAnnouncement(`${victim.name} has died.`);
    });
    queueSound('kill');
  }

  pushLog({
    text: `Night ${state.nightCount} ends.`,
    phase: PHASES.NIGHT,
  });
  summary.forEach((line) => pushLog({ text: line, phase: PHASES.NIGHT }));

  state.nightCount += 1;
  state.phase = PHASES.DAY;
  state.dayCount += 1;
  resetTransientState();
  pushLog({ text: `Day ${state.dayCount} begins.`, phase: PHASES.DAY });
  queueSound('nightEnd');

  if (checkForWin()) {
    return;
  }

  state.phase = PHASES.DAY;
  setPhaseTimer(DISCUSSION_DURATION, startDefensePhase);
  broadcastState();
}

function checkDiscussionVote() {
  const alive = state.players.filter((p) => p.alive);
  if (alive.length === 0) {
    return;
  }
  if (state.discussionEndVotes.size > alive.length / 2) {
    startDefensePhase();
  }
}

function startDefensePhase() {
  if (state.phase !== PHASES.DAY) {
    return;
  }
  clearPhaseTimer();
  if (state.skipTrials > 0) {
    state.skipTrials -= 1;
    pushLog({
      text: 'The town is reeling from the Clown’s antics. No accusations will be heard today.',
      phase: PHASES.DAY,
    });
    queueSound('nightStart');
    resetTransientState();
    if (checkForWin()) {
      return;
    }
    state.phase = PHASES.TRANSITION;
    setPhaseTimer(TRANSITION_DURATION, startNextNight);
    broadcastState();
    return;
  }
  state.trialTargets = [];
  state.currentTrialIndex = 0;
  state.defenseTarget = null;
  state.phase = PHASES.DEFENSE;
  pushAnnouncement('Accuse a suspect. Highest votes will stand trial.');
  queueSound('vote');
  setPhaseTimer(DEFENSE_DURATION, startLynchPhase);
  broadcastState();
}

function maybeResolveDefenseEarly() {
  if (state.phase !== PHASES.DEFENSE) {
    return;
  }
  const alive = state.players.filter((p) => p.alive).length;
  const votes = Object.keys(state.defenseVotes).length;
  if (votes === alive) {
    startLynchPhase();
  }
}

function startLynchPhase() {
  if (state.phase !== PHASES.DEFENSE) {
    return;
  }
  clearPhaseTimer();
  const tallyResult = tally(Object.values(state.defenseVotes));
  const contenders = Object.entries(tallyResult).filter(
    ([targetId, count]) => targetId && count > 0
  );
  if (contenders.length === 0) {
    pushLog({
      text: 'No one was accused strongly enough to stand trial.',
      phase: PHASES.DAY,
    });
    queueSound('nightStart');
    resetTransientState();
    if (checkForWin()) {
      return;
    }
    state.phase = PHASES.TRANSITION;
    setPhaseTimer(TRANSITION_DURATION, startNextNight);
    broadcastState();
    return;
  }

  const highestCount = Math.max(...contenders.map(([, count]) => count));
  const trialPlayers = contenders
    .filter(([, count]) => count === highestCount)
    .map(([targetId]) => getPlayerById(targetId))
    .filter((player) => player && player.alive);

  if (trialPlayers.length === 0) {
    pushLog({
      text: 'No living suspects were eligible to stand trial.',
      phase: PHASES.DAY,
    });
    queueSound('nightStart');
    resetTransientState();
    if (checkForWin()) {
      return;
    }
    state.phase = PHASES.TRANSITION;
    setPhaseTimer(TRANSITION_DURATION, startNextNight);
    broadcastState();
    return;
  }

  state.trialTargets = trialPlayers.map((player) => player.id);
  state.currentTrialIndex = 0;
  state.defenseTarget = state.trialTargets[0];

  if (trialPlayers.length === 1) {
    pushLog({
      text: `${trialPlayers[0].name} stands accused and will have a moment to defend.`,
      phase: PHASES.DAY,
    });
  } else {
    const names = trialPlayers.map((player) => player.name).join(', ');
    pushLog({
      text: `${names} stand accused and will each face the town's judgment.`,
      phase: PHASES.DAY,
    });
  }

  state.phase = PHASES.LYNCH;
  state.lynchVotes = {};
  setPhaseTimer(LYNCH_DURATION, resolveLynch);
  broadcastState();
}

function maybeResolveLynchEarly() {
  if (state.phase !== PHASES.LYNCH) {
    return;
  }
  const alive = state.players.filter((p) => p.alive).length;
  const votes = Object.keys(state.lynchVotes).length;
  if (votes === alive) {
    resolveLynch();
  }
}

function resolveLynch() {
  if (state.phase !== PHASES.LYNCH) {
    return;
  }
  clearPhaseTimer();
  const target = getPlayerById(state.defenseTarget);
  if (!target || !target.alive) {
    if (advanceToNextTrial()) {
      return;
    }
    pushLog({ text: 'The town could not agree on anyone to lynch.', phase: PHASES.DAY });
    startNextNight();
    return;
  }

  const votes = tally(Object.values(state.lynchVotes));
  const executeVotes = votes.execute || 0;
  const spareVotes = votes.spare || 0;
  const aliveCount = state.players.filter((p) => p.alive).length;
  const majority = Math.floor(aliveCount / 2) + 1;

  if (executeVotes >= majority || (executeVotes > spareVotes && executeVotes > 0)) {
    target.alive = false;
    revealRole(target);
    pushLog({ text: `${target.name} was lynched by the village.`, phase: PHASES.DAY });
    queueSound('kill');
    state.highlightEvent = {
      scope: 'day',
      type: 'execution',
      victims: [summarizePlayer(target)],
    };
    if (target.role === 'clown') {
      if (!state.clownWinners.includes(target.id)) {
        state.clownWinners.push(target.id);
      }
      state.skipTrials = Math.max(state.skipTrials, 1);
      pushLog(
        {
          text: 'The Clown cackles as the town falls into disarray. Tomorrow there will be no trial.',
          phase: PHASES.DAY,
        }
      );
      pushLog({ text: `${target.name} claims a solo Clown victory!`, phase: PHASES.DAY });
    } else if (target.role === 'wolf_cub') {
      state.pendingDoubleKill = true;
      pushLog({
        text: 'The Wolf Cub cried out. The pack will strike twice next night!',
        phase: PHASES.DAY,
      });
    }
  } else {
    pushLog({
      text: `${target.name} was spared. The town will rest uneasily.`,
      phase: PHASES.DAY,
    });
  }

  if (checkForWin()) {
    return;
  }

  if (advanceToNextTrial()) {
    return;
  }

  state.phase = PHASES.TRANSITION;
  setPhaseTimer(TRANSITION_DURATION, startNextNight);
  broadcastState();
}

function advanceToNextTrial() {
  if (state.phase !== PHASES.LYNCH) {
    return false;
  }
  if (!Array.isArray(state.trialTargets) || state.trialTargets.length === 0) {
    return false;
  }
  const startIndex = (state.currentTrialIndex || 0) + 1;
  for (let idx = startIndex; idx < state.trialTargets.length; idx += 1) {
    const candidate = getPlayerById(state.trialTargets[idx]);
    if (candidate && candidate.alive) {
      state.currentTrialIndex = idx;
      state.defenseTarget = candidate.id;
      state.lynchVotes = {};
      pushLog({
        text: `${candidate.name} now stands accused and will have a moment to defend.`,
        phase: PHASES.DAY,
      });
      setPhaseTimer(LYNCH_DURATION, resolveLynch);
      broadcastState();
      return true;
    }
  }
  return false;
}

function startNextNight() {
  if (state.phase === PHASES.GAME_OVER) {
    return;
  }
  resetTransientState();
  if (state.pendingDoubleKill) {
    state.doubleKillActive = true;
    state.pendingDoubleKill = false;
  } else {
    state.doubleKillActive = false;
  }
  state.phase = PHASES.NIGHT;
  pushLog({ text: `Night ${state.nightCount} begins.`, phase: PHASES.NIGHT });
  queueSound('nightStart');
  applyWerewolfSilence();
  setPhaseTimer(NIGHT_DURATION, resolveNight);
  broadcastState();
}

function applyWerewolfSilence() {
  state.werewolvesSilenced = false;
  if (state.skipWerewolfAttack > 0) {
    state.skipWerewolfAttack -= 1;
    state.werewolvesSilenced = true;
    pushLog({ text: 'The pack is shaken and cannot strike tonight.', phase: PHASES.NIGHT });
  }
}

function endGame(message) {
  clearPhaseTimer();
  state.phase = PHASES.GAME_OVER;
  revealAllRoles();
  state.gameSummary = buildGameSummary(message);
  const summary = state.gameSummary;
  pushLog({ text: message, phase: PHASES.GAME_OVER });
  if (summary) {
    const survivorLine = summary.survivors.length
      ? `Survivors: ${summary.survivors.map((s) => `${s.name} (${s.role})`).join(', ')}`
      : 'Survivors: none';
    const fallenLine = summary.fallen.length
      ? `Fallen: ${summary.fallen.map((f) => `${f.name} (${f.role})`).join(', ')}`
      : 'Fallen: none';
    pushLog({ text: survivorLine, phase: PHASES.GAME_OVER });
    pushLog({ text: fallenLine, phase: PHASES.GAME_OVER });
    if (summary.actualWerewolves != null) {
      pushLog({ text: `Actual werewolves in play: ${summary.actualWerewolves}.`, phase: PHASES.GAME_OVER });
    }
    if (summary.clownWinners && summary.clownWinners.length > 0) {
      const names = summary.clownWinners.map((winner) => winner.name).join(', ');
      pushLog({ text: `Clown solo victory achieved by: ${names}.`, phase: PHASES.GAME_OVER });
    }
  }
  queueSound('victory');
  broadcastState();
}

function checkForWin() {
  if (state.phase === PHASES.GAME_OVER) {
    return true;
  }
  const alive = state.players.filter((p) => p.alive);
  const werewolves = alive.filter((p) => ROLE_INFO[p.role]?.team === 'werewolf');
  const villagers = alive.filter((p) => ROLE_INFO[p.role]?.team === 'village');
  if (werewolves.length === 0 && state.mode) {
    state.winner = 'village';
    state.winningTeam = 'The Village prevails!';
    endGame('All werewolves have been eliminated. Villagers win!');
    return true;
  }
  if (werewolves.length > 0 && werewolves.length >= villagers.length) {
    state.winner = 'werewolves';
    state.winningTeam = 'The Werewolves feast tonight!';
    endGame('Werewolves have overtaken the village.');
    return true;
  }
  return false;
}

function pushLog(entry) {
  state.logs.push({
    id: generateId(),
    time: Date.now(),
    ...entry,
  });
  if (state.logs.length > 200) {
    state.logs.splice(0, state.logs.length - 200);
  }
}

function pushAnnouncement(text) {
  state.announcements.push({
    id: generateId(),
    text,
    time: Date.now(),
  });
  if (state.announcements.length > 10) {
    state.announcements.shift();
  }
}

function pushPrivateLog(playerId, text) {
  const player = getPlayerById(playerId);
  if (!player) {
    return;
  }
  player.privateLog.push({
    id: generateId(),
    text,
    time: Date.now(),
  });
  if (player.privateLog.length > 100) {
    player.privateLog.splice(0, player.privateLog.length - 100);
  }
}

function queueSound(key) {
  const file = SOUNDS[key];
  if (!file) {
    return;
  }
  state.pendingSounds.push({
    id: generateId(),
    file,
  });
}

function sendStateToSocket(socket) {
  const payload = {
    publicState: buildPublicState(),
  };
  if (socket.data && socket.data.playerId) {
    payload.privateState = buildPrivateState(socket.data.playerId);
  }
  socket.emit('state', payload);
}

function broadcastState() {
  const publicState = buildPublicState();
  io.sockets.sockets.forEach((socket) => {
    const payload = { publicState };
    if (socket.data && socket.data.playerId) {
      payload.privateState = buildPrivateState(socket.data.playerId);
    }
    socket.emit('state', payload);
  });
  state.pendingSounds = [];
  state.announcements = [];
  state.highlightEvent = null;
}

function buildPublicState() {
  const aliveWerewolves = state.players.filter(
    (p) => p.alive && ROLE_INFO[p.role]?.team === 'werewolf'
  ).length;
  return {
    phase: state.phase,
    mode: state.mode,
    hostId: state.hostId,
    nightCount: state.nightCount,
    dayCount: state.dayCount,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      avatar: player.avatar,
      alive: player.alive,
      connected: player.connected,
      isHost: player.isHost,
      ready: player.ready,
      revealedRole:
        player.revealedRole || (state.phase === PHASES.GAME_OVER ? ROLE_INFO[player.role]?.name : null),
    })),
    logs: state.logs,
    phaseEndsAt: state.phaseEndsAt,
    defenseTarget: state.phase === PHASES.LYNCH ? state.defenseTarget : null,
    trialTargets: state.phase === PHASES.LYNCH ? state.trialTargets : [],
    currentTrialIndex: state.phase === PHASES.LYNCH ? state.currentTrialIndex : null,
    pendingSounds: state.pendingSounds,
    announcements: state.announcements,
    discussionVotes: Array.from(state.discussionEndVotes),
    votesSummary: state.phase === PHASES.LYNCH ? state.lynchVotes : {},
    werewolfCountHint: state.phase === PHASES.GAME_OVER ? aliveWerewolves : undefined,
    winner: state.winner,
    winningTeam: state.winningTeam,
    werewolfRange: state.werewolfRange,
    lanLinks: state.lanLinks,
    gameSummary: state.phase === PHASES.GAME_OVER ? state.gameSummary : null,
    port: PORT,
    clownWinners: state.clownWinners
      .map((id) => getPlayerById(id))
      .filter(Boolean)
      .map((player) => ({ id: player.id, name: player.name })),
    highlightEvent: state.highlightEvent,
  };
}

function buildPrivateState(playerId) {
  const player = getPlayerById(playerId);
  if (!player) {
    return null;
  }
  const roleInfo = player.role ? ROLE_INFO[player.role] : null;
  const alivePlayers = state.players.filter((p) => p.alive).map((p) => ({
    id: p.id,
    name: p.name,
  }));
  let availableActions = [];
  if (state.phase === PHASES.NIGHT && player.alive && roleInfo?.nightlyAction) {
    if (roleInfo.nightlyAction === 'vote') {
      availableActions = alivePlayers.filter((p) => p.id !== player.id);
    } else if (roleInfo.nightlyAction === 'save') {
      availableActions = alivePlayers;
    } else if (roleInfo.nightlyAction === 'investigate') {
      availableActions = alivePlayers.filter((p) => p.id !== player.id);
    }
  }
  const whisperAvailable =
    state.phase === PHASES.NIGHT && player.alive && !state.nightActions.whispers[player.id];
  const whisperTargets = state.players
    .filter((p) => p.alive && p.id !== player.id)
    .map((p) => ({ id: p.id, name: p.name }));
  const packmates =
    roleInfo?.team === 'werewolf'
      ? state.players
          .filter((p) => p.id !== player.id && ROLE_INFO[p.role]?.team === 'werewolf')
          .map((p) => ({
            id: p.id,
            name: p.name,
            alive: p.alive,
            role: ROLE_INFO[p.role]?.name || 'Unknown',
          }))
      : [];
  const fellowMasons =
    player.role === 'mason'
      ? state.players
          .filter((p) => p.id !== player.id && p.role === 'mason')
          .map((p) => ({
            id: p.id,
            name: p.name,
            alive: p.alive,
          }))
      : [];
  const trialQueue =
    state.phase === PHASES.LYNCH && Array.isArray(state.trialTargets)
      ? state.trialTargets
          .map((trialId, idx) => {
            const trialPlayer = getPlayerById(trialId);
            if (!trialPlayer) {
              return null;
            }
            return {
              id: trialPlayer.id,
              name: trialPlayer.name,
              alive: trialPlayer.alive,
              order: idx,
            };
          })
          .filter(Boolean)
      : [];
  const currentTrialIndex =
    state.phase === PHASES.LYNCH && typeof state.currentTrialIndex === 'number'
      ? state.currentTrialIndex
      : null;
  return {
    you: {
      id: player.id,
      name: player.name,
      alive: player.alive,
      role: player.role,
      roleName: roleInfo?.name || null,
      alignment: roleInfo?.team || null,
      description: roleInfo?.description || 'Role will be decided soon.',
      revealedRole: player.revealedRole || (state.phase === PHASES.GAME_OVER ? roleInfo?.name || null : null),
    },
    availableActions,
    privateLog: player.privateLog,
    guide: ROLE_INFO,
    defenseTarget:
      state.phase === PHASES.LYNCH && state.defenseTarget
        ? state.players
            .filter((p) => p.id === state.defenseTarget)
            .map((p) => ({ id: p.id, name: p.name }))[0]
        : null,
    whisper: {
      available: whisperAvailable,
      used: !whisperAvailable,
      targets: whisperTargets,
      maxLength: WHISPER_MAX_LENGTH,
    },
    intel: {
      packmates,
      fellowMasons,
      investigationResults: (player.investigationResults || []).map((result) => ({ ...result })),
    },
    trialQueue: {
      list: trialQueue,
      currentIndex: currentTrialIndex,
    },
    clownWinners: state.clownWinners
      .map((id) => getPlayerById(id))
      .filter(Boolean)
      .map((p) => ({ id: p.id, name: p.name })),
    werewolfRange: state.werewolfRange,
    lanLinks: state.lanLinks,
    gameSummary: state.phase === PHASES.GAME_OVER ? state.gameSummary : null,
    mode: state.mode,
    port: PORT,
  };
}

function summarizePlayer(player) {
  if (!player) {
    return null;
  }
  return { id: player.id, name: player.name };
}

function tally(votes) {
  const counts = {};
  votes.forEach((vote) => {
    if (!vote) {
      return;
    }
    counts[vote] = (counts[vote] || 0) + 1;
  });
  return counts;
}

function rankVotes(counts) {
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
}

function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function shuffle(arr) {
  const array = arr.slice();
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function randomIntInclusive(min, max) {
  const floorMin = Math.ceil(min);
  const floorMax = Math.floor(max);
  if (floorMax <= floorMin) {
    return floorMin;
  }
  return Math.floor(Math.random() * (floorMax - floorMin + 1)) + floorMin;
}

function revealRole(player, force = false) {
  if (!player) {
    return;
  }
  if (!force && state.mode !== 'simple') {
    return;
  }
  const info = ROLE_INFO[player.role];
  player.revealedRole = info ? info.name : 'Unknown';
}

function revealAllRoles() {
  state.players.forEach((player) => {
    revealRole(player, true);
  });
}

function buildGameSummary(finalMessage) {
  const roles = state.players.map((player) => {
    const info = ROLE_INFO[player.role];
    return {
      id: player.id,
      name: player.name,
      role: info ? info.name : 'Unknown',
      team: info ? info.team : 'unknown',
      alive: player.alive,
    };
  });
  const clownWinners = state.clownWinners
    .map((id) => getPlayerById(id))
    .filter(Boolean)
    .map((player) => ({
      id: player.id,
      name: player.name,
      role: ROLE_INFO[player.role]?.name || 'Clown',
    }));
  return {
    message: finalMessage,
    winner: state.winner,
    winningTeam: state.winningTeam,
    survivors: roles.filter((entry) => entry.alive),
    fallen: roles.filter((entry) => !entry.alive),
    roles,
    werewolfRange: state.werewolfRange,
    actualWerewolves: state.actualWolfCount,
    clownWinners,
  };
}

function getLanLinks() {
  try {
    const nets = os.networkInterfaces();
    const links = [];
    Object.values(nets).forEach((interfaces) => {
      (interfaces || []).forEach((iface) => {
        if (iface && iface.family === 'IPv4' && !iface.internal && iface.address) {
          links.push(iface.address);
        }
      });
    });
    return Array.from(new Set(links));
  } catch (_err) {
    return [];
  }
}

function refreshLanLinks() {
  state.lanLinks = getLanLinks();
  return state.lanLinks;
}

function announceLanLinks() {
  const links = refreshLanLinks();
  const phase = state.phase || PHASES.LOBBY;
  if (links.length === 0) {
    const fallback = `Share the lobby at http://<LAN-IP>:${PORT}`;
    pushAnnouncement(fallback);
    pushLog({ text: fallback, phase });
    return;
  }
  const urls = links.map((link) => `http://${link}:${PORT}`);
  urls.forEach((url) => {
    pushAnnouncement(`Share this LAN link: ${url}`);
  });
  pushLog({ text: `LAN links: ${urls.join(' / ')}`, phase });
}

function setPhaseTimer(duration, callback) {
  clearPhaseTimer();
  if (duration === null || duration === undefined) {
    state.phaseEndsAt = null;
    return;
  }
  state.phaseEndsAt = Date.now() + duration;
  state.timers.phase = setTimeout(callback, duration);
}

function clearPhaseTimer() {
  if (state.timers.phase) {
    clearTimeout(state.timers.phase);
    state.timers.phase = null;
  }
  state.phaseEndsAt = null;
}
