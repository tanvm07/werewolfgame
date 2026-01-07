(function () {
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

  const LOCAL_PHASE_DURATIONS = {
    night: NIGHT_DURATION,
    day: DISCUSSION_DURATION,
    defense: DEFENSE_DURATION,
    lynch: LYNCH_DURATION,
    transition: TRANSITION_DURATION,
  };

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

  function randomId() {
    return Math.random().toString(36).slice(2, 10);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  class LocalSocket {
    constructor(controller) {
      this.controller = controller;
      this.handlers = {};
    }

    on(event, handler) {
      if (!this.handlers[event]) {
        this.handlers[event] = new Set();
      }
      this.handlers[event].add(handler);
    }

    off(event, handler) {
      if (this.handlers[event]) {
        this.handlers[event].delete(handler);
      }
    }

    emit(event, payload) {
      this.controller.handleHumanEmit(event, payload);
    }

    trigger(event, payload) {
      if (!this.handlers[event]) {
        return;
      }
      this.handlers[event].forEach((handler) => {
        handler(payload);
      });
    }

    triggerConnect() {
      this.trigger('connect');
    }

    disconnect() {
      // no-op for local socket
    }
  }

  class LocalGameController {
    constructor(options = {}) {
      this.options = options;
      this.state = createInitialState();
      this.durationFactor = options.fastMode ? 0.3 : 1;
      this.human = null;
      this.aiPlayers = [];
      this.socket = new LocalSocket(this);
      this.aiInterval = null;
      this.aiTimeouts = new Set();
      this.showRolesDebug = Boolean(options.showRoles);
      this.fastMode = Boolean(options.fastMode);
      this.localMode = true;
      this.phaseStartedAt = null;
      this.pendingEarlyResolve = null;
    }

    createSocket() {
      return this.socket;
    }

    initialize() {
      const playerName = this.options.playerName || 'Tester';
      const player = this.addHumanPlayer(playerName);
      this.state.hostId = player.id;
      player.isHost = true;
      player.ready = true;
      this.state.players.forEach((p) => {
        if (p.id === player.id) {
          p.ready = true;
          p.isHost = true;
        }
      });
      const aiCount = Math.max(5, Math.min(10, 5 + Math.floor(Math.random() * 6)));
      const aiPlayers = window.AIEngine
        ? window.AIEngine.generateAIPlayers(aiCount, { AVATARS, ROLE_INFO })
        : [];
      aiPlayers.forEach((ai) => {
        this.addAIPlayer(ai);
      });
      this.emitState();
      window.setTimeout(() => {
        this.startGame(this.options.mode || 'simple');
      }, 250);
    }

    restart() {
      this.clearTimers();
      this.state = createInitialState();
      this.durationFactor = this.fastMode ? 0.3 : 1;
      this.aiPlayers = [];
      this.human = null;
      this.phaseStartedAt = null;
      this.pendingEarlyResolve = null;
    }

    playAgain() {
      if (!this.human) {
        return;
      }
      const name = this.human.name;
      const mode = this.options.mode || 'simple';
      const fastMode = this.fastMode;
      const showRoles = this.showRolesDebug;
      this.restart();
      this.options = { playerName: name, mode, fastMode, showRoles };
      this.fastMode = fastMode;
      this.durationFactor = this.fastMode ? 0.3 : 1;
      this.showRolesDebug = showRoles;
      this.initialize();
      if (this.showRolesDebug) {
        this.setShowRoles(true);
      }
    }

    getPhaseDuration(phaseKey) {
      const base = LOCAL_PHASE_DURATIONS[phaseKey] || DISCUSSION_DURATION;
      const scaled = this.fastMode ? Math.max(600, Math.round(base * this.durationFactor)) : base;
      return scaled;
    }

    getHumanNightActionType() {
      if (!this.human || !this.human.alive) {
        return null;
      }
      return ROLE_INFO[this.human.role]?.nightlyAction || null;
    }

    hasHumanNightActionPending() {
      const type = this.getHumanNightActionType();
      if (!type) {
        return false;
      }
      if (type === 'vote') {
        return !this.state.nightActions.werewolfVotes[this.human.id];
      }
      if (type === 'save') {
        return this.state.nightActions.doctor === null;
      }
      if (type === 'investigate') {
        return this.state.nightActions.investigator === null;
      }
      return false;
    }

    setShowRoles(flag) {
      this.showRolesDebug = Boolean(flag);
      this.emitState();
    }

    addHumanPlayer(name) {
      const player = {
        id: `human_${randomId()}`,
        name,
        avatar: pickAvatar(this.state.players),
        role: null,
        alignment: null,
        alive: true,
        ready: true,
        socketId: 'human',
        connected: true,
        privateLog: [],
        isHost: true,
        investigationResults: [],
        revealedRole: null,
      };
      this.human = player;
      this.state.players.push(player);
      return player;
    }

    addAIPlayer(aiPlayer) {
      const player = {
        id: aiPlayer.id,
        name: aiPlayer.name,
        avatar: aiPlayer.avatar,
        role: null,
        alignment: null,
        alive: true,
        ready: true,
        socketId: aiPlayer.id,
        connected: true,
        privateLog: [],
        isHost: false,
        investigationResults: [],
        aiProfile: aiPlayer.aiProfile || {},
        revealedRole: null,
      };
      this.state.players.push(player);
      this.aiPlayers.push(player);
      return player;
    }

    handleHumanEmit(event, payload) {
      switch (event) {
        case 'joinLobby':
          // Already joined in offline mode
          break;
        case 'hello':
          this.emitState();
          break;
        case 'declareHost':
          if (this.human && payload?.name) {
            this.human.name = payload.name.trim() || this.human.name;
            this.emitState();
          }
          break;
        case 'setReady':
          if (this.human) {
            this.human.ready = Boolean(payload?.ready);
            this.emitState();
          }
          break;
        case 'startGame':
          this.startGame(payload?.mode || this.options.mode || 'simple');
          break;
        case 'resetGame':
          this.resetToLobby();
          break;
        case 'submitWerewolfVote':
          this.submitWerewolfVote(this.human?.id, payload?.targetId);
          break;
        case 'submitDoctorSave':
          this.submitDoctorSave(this.human?.id, payload?.targetId);
          break;
        case 'submitInvestigation':
          this.submitInvestigation(this.human?.id, payload?.targetId);
          break;
        case 'sendWhisper':
          this.sendWhisper(this.human?.id, payload?.targetId, payload?.message);
          break;
        case 'voteToEndDiscussion':
          this.voteToEndDiscussion(this.human?.id);
          break;
        case 'submitDefenseVote':
          this.submitDefenseVote(this.human?.id, payload?.targetId);
          break;
        case 'submitLynchVote':
          this.submitLynchVote(this.human?.id, payload?.decision);
          break;
        default:
          break;
      }
    }

    resetToLobby() {
      this.clearTimers();
      this.state = createInitialState();
      this.durationFactor = this.fastMode ? 0.3 : 1;
      const name = this.options.playerName || 'Tester';
      this.aiPlayers = [];
      this.human = null;
      this.addHumanPlayer(name);
      this.state.hostId = this.human.id;
      this.human.isHost = true;
      const aiCount = Math.max(5, Math.min(10, 5 + Math.floor(Math.random() * 6)));
      const aiPlayers = window.AIEngine
        ? window.AIEngine.generateAIPlayers(aiCount, { AVATARS, ROLE_INFO })
        : [];
      aiPlayers.forEach((ai) => {
        this.addAIPlayer(ai);
      });
      this.emitState();
      window.setTimeout(() => {
        this.startGame(this.options.mode || 'simple');
      }, 200);
    }

    startGame(modeKey) {
      const mode = MODE_DEFINITIONS[modeKey] ? modeKey : 'simple';
      this.options.mode = mode;
      if (this.state.players.length < MODE_DEFINITIONS[mode].minPlayers) {
        this.pushToast('Not enough players for this mode.');
        return;
      }
      this.state.skipTrials = 0;
      this.state.skipWerewolfAttack = 0;
      this.state.werewolvesSilenced = false;
      this.state.clownWinners = [];
      this.assignRoles(mode);
      this.state.mode = mode;
      this.state.phase = PHASES.NIGHT;
      this.state.nightCount = 1;
      this.state.dayCount = 0;
      this.state.logs = [];
      this.state.winner = null;
      this.state.winningTeam = null;
      this.state.pendingDoubleKill = false;
      this.state.doubleKillActive = false;
      this.state.players.forEach((player) => {
        player.alive = true;
        player.ready = false;
        player.privateLog = [
          {
            id: randomId(),
            text: `Your role is ${ROLE_INFO[player.role].name}.`,
            time: Date.now(),
          },
        ];
        player.investigationResults = [];
        player.revealedRole = null;
        if (ROLE_INFO[player.role]?.team === 'werewolf') {
          const packmates = this.state.players
            .filter((other) => other.id !== player.id && ROLE_INFO[other.role]?.team === 'werewolf')
            .map((other) => other.name);
          if (packmates.length > 0) {
            player.privateLog.push({
              id: randomId(),
              text: `You sense your packmates: ${packmates.join(', ')}.`,
              time: Date.now(),
            });
          }
        }
        if (this.state.masons.includes(player.id)) {
          const others = this.state.masons
            .filter((otherId) => otherId !== player.id)
            .map((otherId) => this.getPlayerById(otherId)?.name)
            .filter(Boolean);
          if (others.length > 0) {
            player.privateLog.push({
              id: randomId(),
              text: `You sense a fellow Mason: ${others.join(', ')}.`,
              time: Date.now(),
            });
          }
        }
      });
      this.queueSound('nightStart');
      this.pushLog({ text: `Night ${this.state.nightCount} begins.`, phase: PHASES.NIGHT });
      resetTransientState(this.state);
      if (this.state.werewolfRange) {
        const { min, max } = this.state.werewolfRange;
        const rangeText = min === max ? `${min} werewolf` : `${min}–${max} werewolves`;
        this.pushLog({ text: `Rumors whisper of ${rangeText} stalking the village.`, phase: PHASES.NIGHT });
      }
      this.applyWerewolfSilence();
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('night'), () => this.resolveNight());
      this.startAICycle();
    }

    assignRoles(modeKey) {
      const players = shuffle(this.state.players.slice());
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

      const baseSpecialCount = 2 + specials.length;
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
      this.state.werewolfRange = { min: minWolfCount, max: maxWolfCount };
      this.state.actualWolfCount = wolfCount;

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
      this.state.players = players;
      this.state.masons = masonIds;
      this.aiPlayers = this.state.players.filter((p) => p.aiProfile);
    }

    resolveNight() {
      if (this.state.phase !== PHASES.NIGHT) {
        return;
      }
      this.clearPhaseTimer();
      this.stopAICycle();
      const summary = [];
      const alive = this.state.players.filter((p) => p.alive);
      const doctorTarget = this.state.nightActions.doctor;
      const investigatorTarget = this.state.nightActions.investigator;
      const doctorPlayer = this.state.players.find(
        (p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'save'
      );
      const investigatorPlayer = this.state.players.find(
        (p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'investigate'
      );
      const doubleKillThisNight = this.state.doubleKillActive;

      let nightKills = [];
      if (!this.state.werewolvesSilenced) {
        const werewolfVotes = tally(Object.values(this.state.nightActions.werewolfVotes));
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
      nightKills.forEach((targetId) => {
        const target = this.getPlayerById(targetId);
        if (!target || !target.alive) {
          return;
        }
        if (protectedId === targetId) {
          summary.push(`${target.name} was attacked but survived thanks to protection.`);
          if (doctorPlayer) {
            this.pushPrivateLog(
              doctorPlayer.id,
              `You successfully saved ${target.name}${target.id === doctorPlayer.id ? ' (yourself)' : ''}.`
            );
          }
          if (target.id !== doctorPlayer?.id) {
            this.pushPrivateLog(target.id, 'You were attacked last night but survived!');
          }
          return;
        }
        target.alive = false;
        this.revealRole(target);
        killedPlayers.push(target);
        summary.push(`${target.name} was found dead in the morning.`);
        if (target.role === 'clown') {
          if (!this.state.clownWinners.includes(target.id)) {
            this.state.clownWinners.push(target.id);
          }
          this.state.skipWerewolfAttack = Math.max(this.state.skipWerewolfAttack, 1);
        summary.push("The Clown's final laugh rattles the pack, claiming a solo victory. The wolves will miss their next hunt.");
        }
      });

      if (investigatorTarget) {
        const target = this.getPlayerById(investigatorTarget);
        if (investigatorPlayer && investigatorPlayer.alive && target) {
          const info = ROLE_INFO[target.role];
          const perceivedName = target.role === 'clown' ? 'Werewolf' : info ? info.name : 'mystery role';
          const perceivedTeam = target.role === 'clown' ? 'werewolf' : info ? info.team : 'unknown';
          this.pushPrivateLog(
            investigatorPlayer.id,
            `${target.name} appears to be a ${perceivedName}.`
          );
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
        if (!this.state.werewolvesSilenced) {
          summary.push('The night was quiet. No one was harmed.');
        }
      }

      this.state.doubleKillActive = false;
      this.state.werewolvesSilenced = false;

      if (killedPlayers.length > 0) {
        killedPlayers.forEach((victim) => {
          this.pushAnnouncement(`${victim.name} has died.`);
        });
        this.queueSound('kill');
      }

      this.pushLog({
        text: `Night ${this.state.nightCount} ends.`,
        phase: PHASES.NIGHT,
      });
      summary.forEach((line) => this.pushLog({ text: line, phase: PHASES.NIGHT }));

      this.state.nightCount += 1;
      this.state.phase = PHASES.DAY;
      this.state.dayCount += 1;
      resetTransientState(this.state);
      this.pushLog({ text: `Day ${this.state.dayCount} begins.`, phase: PHASES.DAY });
      this.queueSound('nightEnd');

      if (this.checkForWin()) {
        return;
      }

      this.state.phase = PHASES.DAY;
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('day'), () => this.startDefensePhase());
      this.startAICycle();
    }

    voteToEndDiscussion(playerId) {
      if (this.state.phase !== PHASES.DAY) {
        return;
      }
      const player = this.getPlayerById(playerId);
      if (!player || !player.alive) {
        return;
      }
      this.state.discussionEndVotes.add(player.id);
      this.checkDiscussionVote();
      this.emitState();
    }

    checkDiscussionVote() {
      const alive = this.state.players.filter((p) => p.alive);
      if (alive.length === 0) {
        return;
      }
      const hostId = this.human?.id;
      const hostAlive = hostId && this.getPlayerById(hostId)?.alive;
      if (this.state.discussionEndVotes.size > alive.length / 2) {
        if (!hostAlive || this.state.discussionEndVotes.has(hostId)) {
          this.startDefensePhase();
        }
      }
    }

    startDefensePhase() {
      if (this.state.phase !== PHASES.DAY) {
        return;
      }
      this.clearPhaseTimer();
      this.stopAICycle();
      if (this.state.skipTrials > 0) {
        this.state.skipTrials -= 1;
        this.pushLog({
          text: 'The town is reeling from the Clown’s antics. No accusations will be heard today.',
          phase: PHASES.DAY,
        });
        this.queueSound('nightStart');
        resetTransientState(this.state);
        if (this.checkForWin()) {
          return;
        }
        this.state.phase = PHASES.TRANSITION;
        this.emitState();
        this.startPhaseTimer(this.getPhaseDuration('transition'), () => this.startNextNight());
        return;
      }
      this.state.trialTargets = [];
      this.state.currentTrialIndex = 0;
      this.state.defenseTarget = null;
      this.state.phase = PHASES.DEFENSE;
      this.pushAnnouncement('Accuse a suspect. Highest votes will stand trial.');
      this.queueSound('vote');
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('defense'), () => this.startLynchPhase());
      this.startAICycle();
    }

    submitDefenseVote(playerId, targetId) {
      if (this.state.phase !== PHASES.DEFENSE) {
        return;
      }
      const player = this.getPlayerById(playerId);
      const target = this.state.players.find((p) => p.id === targetId && p.alive);
      if (!player || !target || !player.alive) {
        return;
      }
      this.state.defenseVotes[player.id] = target.id;
      this.maybeResolveDefenseEarly();
      this.emitState();
    }

    maybeResolveDefenseEarly() {
      if (this.state.phase !== PHASES.DEFENSE) {
        return;
      }
      const alive = this.state.players.filter((p) => p.alive).length;
      const votes = Object.keys(this.state.defenseVotes).length;
      if (votes === alive) {
        const hostId = this.human?.id;
        const hostAlive = hostId && this.getPlayerById(hostId)?.alive;
        if (!hostAlive || this.state.defenseVotes[hostId]) {
          this.startLynchPhase();
        }
      }
    }

    startLynchPhase() {
      if (this.state.phase !== PHASES.DEFENSE) {
        return;
      }
      this.clearPhaseTimer();
      this.stopAICycle();
      const tallyResult = tally(Object.values(this.state.defenseVotes));
      const contenders = Object.entries(tallyResult).filter(
        ([targetId, count]) => targetId && count > 0
      );
      if (contenders.length === 0) {
        this.pushLog({
          text: 'No one was accused strongly enough to stand trial.',
          phase: PHASES.DAY,
        });
        this.queueSound('nightStart');
        resetTransientState(this.state);
        if (this.checkForWin()) {
          return;
        }
        this.state.phase = PHASES.TRANSITION;
        this.emitState();
        this.startPhaseTimer(this.getPhaseDuration('transition'), () => this.startNextNight());
        return;
      }

      const highestCount = Math.max(...contenders.map(([, count]) => count));
      const trialPlayers = contenders
        .filter(([, count]) => count === highestCount)
        .map(([targetId]) => this.getPlayerById(targetId))
        .filter((player) => player && player.alive);

      if (trialPlayers.length === 0) {
        this.pushLog({
          text: 'No living suspects were eligible to stand trial.',
          phase: PHASES.DAY,
        });
        this.queueSound('nightStart');
        resetTransientState(this.state);
        if (this.checkForWin()) {
          return;
        }
        this.state.phase = PHASES.TRANSITION;
        this.emitState();
        this.startPhaseTimer(this.getPhaseDuration('transition'), () => this.startNextNight());
        return;
      }

      this.state.trialTargets = trialPlayers.map((player) => player.id);
      this.state.currentTrialIndex = 0;
      this.state.defenseTarget = this.state.trialTargets[0];

      if (trialPlayers.length === 1) {
        this.pushLog({
          text: `${trialPlayers[0].name} stands accused and will have a moment to defend.`,
          phase: PHASES.DAY,
        });
      } else {
        const names = trialPlayers.map((player) => player.name).join(', ');
        this.pushLog({
          text: `${names} stand accused and will each face the town's judgment.`,
          phase: PHASES.DAY,
        });
      }

      this.state.phase = PHASES.LYNCH;
      this.state.lynchVotes = {};
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('lynch'), () => this.resolveLynch());
      this.startAICycle();
    }

    submitLynchVote(playerId, decision) {
      if (this.state.phase !== PHASES.LYNCH) {
        return;
      }
      const player = this.getPlayerById(playerId);
      if (!player || !player.alive) {
        return;
      }
      if (!['execute', 'spare'].includes(decision)) {
        return;
      }
      this.state.lynchVotes[player.id] = decision;
      this.maybeResolveLynchEarly();
      this.emitState();
    }

    maybeResolveLynchEarly() {
      if (this.state.phase !== PHASES.LYNCH) {
        return;
      }
      const alive = this.state.players.filter((p) => p.alive).length;
      const votes = Object.keys(this.state.lynchVotes).length;
      if (votes === alive) {
        const hostId = this.human?.id;
        const hostAlive = hostId && this.getPlayerById(hostId)?.alive;
        if (!hostAlive || this.state.lynchVotes[hostId]) {
          this.resolveLynch();
        }
      }
    }

    resolveLynch() {
      if (this.state.phase !== PHASES.LYNCH) {
        return;
      }
      this.clearPhaseTimer();
      this.stopAICycle();
      const target = this.getPlayerById(this.state.defenseTarget);
      if (!target || !target.alive) {
        if (this.advanceToNextTrial()) {
          return;
        }
        this.pushLog({ text: 'The town could not agree on anyone to lynch.', phase: PHASES.DAY });
        this.startNextNight();
        return;
      }

      const votes = tally(Object.values(this.state.lynchVotes));
      const executeVotes = votes.execute || 0;
      const spareVotes = votes.spare || 0;
      const aliveCount = this.state.players.filter((p) => p.alive).length;
      const majority = Math.floor(aliveCount / 2) + 1;

      if (executeVotes >= majority || (executeVotes > spareVotes && executeVotes > 0)) {
        target.alive = false;
        this.revealRole(target);
        this.pushLog({ text: `${target.name} was lynched by the village.`, phase: PHASES.DAY });
        this.queueSound('kill');
        if (target.role === 'clown') {
          if (!this.state.clownWinners.includes(target.id)) {
            this.state.clownWinners.push(target.id);
          }
          this.state.skipTrials = Math.max(this.state.skipTrials, 1);
          this.pushLog({
            text: 'The Clown cackles as the town falls into disarray. Tomorrow there will be no trial.',
            phase: PHASES.DAY,
          });
          this.pushLog({ text: `${target.name} claims a solo Clown victory!`, phase: PHASES.DAY });
        } else if (target.role === 'wolf_cub') {
          this.state.pendingDoubleKill = true;
          this.pushLog({
            text: 'The Wolf Cub cried out. The pack will strike twice next night!',
            phase: PHASES.DAY,
          });
        }
      } else {
        this.pushLog({
          text: `${target.name} was spared. The town will rest uneasily.`,
          phase: PHASES.DAY,
        });
      }

      if (this.checkForWin()) {
        return;
      }

      if (this.advanceToNextTrial()) {
        return;
      }

      this.state.phase = PHASES.TRANSITION;
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('transition'), () => this.startNextNight());
    }

    advanceToNextTrial() {
      if (this.state.phase !== PHASES.LYNCH) {
        return false;
      }
      if (!Array.isArray(this.state.trialTargets) || this.state.trialTargets.length === 0) {
        return false;
      }
      const startIndex = (this.state.currentTrialIndex || 0) + 1;
      for (let idx = startIndex; idx < this.state.trialTargets.length; idx += 1) {
        const candidate = this.getPlayerById(this.state.trialTargets[idx]);
        if (candidate && candidate.alive) {
          this.state.currentTrialIndex = idx;
          this.state.defenseTarget = candidate.id;
          this.state.lynchVotes = {};
          this.pushLog({
            text: `${candidate.name} now stands accused and will have a moment to defend.`,
            phase: PHASES.DAY,
          });
          this.emitState();
          this.startPhaseTimer(this.getPhaseDuration('lynch'), () => this.resolveLynch());
          this.startAICycle();
          return true;
        }
      }
      return false;
    }

    startNextNight() {
      if (this.state.phase === PHASES.GAME_OVER) {
        return;
      }
      resetTransientState(this.state);
      if (this.state.pendingDoubleKill) {
        this.state.doubleKillActive = true;
        this.state.pendingDoubleKill = false;
      } else {
        this.state.doubleKillActive = false;
      }
      this.state.phase = PHASES.NIGHT;
      this.pushLog({ text: `Night ${this.state.nightCount} begins.`, phase: PHASES.NIGHT });
      this.queueSound('nightStart');
      this.applyWerewolfSilence();
      this.emitState();
      this.startPhaseTimer(this.getPhaseDuration('night'), () => this.resolveNight());
      this.startAICycle();
    }

    applyWerewolfSilence() {
      this.state.werewolvesSilenced = false;
      if (this.state.skipWerewolfAttack > 0) {
        this.state.skipWerewolfAttack -= 1;
        this.state.werewolvesSilenced = true;
        this.pushLog({ text: 'The pack is shaken and cannot strike tonight.', phase: PHASES.NIGHT });
      }
    }

    endGame(message) {
      this.clearPhaseTimer();
      this.stopAICycle();
      this.state.phase = PHASES.GAME_OVER;
      this.revealAllRoles();
      this.state.gameSummary = buildGameSummary(this.state, message);
      this.state.localMode = true;
      this.pushLog({ text: message, phase: PHASES.GAME_OVER });
      if (this.state.gameSummary) {
        const survivorLine = this.state.gameSummary.survivors.length
          ? `Survivors: ${this.state.gameSummary.survivors
              .map((s) => `${s.name} (${s.role})`)
              .join(', ')}`
          : 'Survivors: none';
        const fallenLine = this.state.gameSummary.fallen.length
          ? `Fallen: ${this.state.gameSummary.fallen.map((f) => `${f.name} (${f.role})`).join(', ')}`
          : 'Fallen: none';
        this.pushLog({ text: survivorLine, phase: PHASES.GAME_OVER });
        this.pushLog({ text: fallenLine, phase: PHASES.GAME_OVER });
        if (this.state.gameSummary.actualWerewolves != null) {
          this.pushLog({
            text: `Actual werewolves in play: ${this.state.gameSummary.actualWerewolves}.`,
            phase: PHASES.GAME_OVER,
          });
        }
        if (this.state.gameSummary.clownWinners && this.state.gameSummary.clownWinners.length > 0) {
          const names = this.state.gameSummary.clownWinners.map((winner) => winner.name).join(', ');
          this.pushLog({ text: `Clown solo victory achieved by: ${names}.`, phase: PHASES.GAME_OVER });
        }
      }
      this.queueSound('victory');
      this.emitState();
    }

    checkForWin() {
      if (this.state.phase === PHASES.GAME_OVER) {
        return true;
      }
      const alive = this.state.players.filter((p) => p.alive);
      const werewolves = alive.filter((p) => ROLE_INFO[p.role]?.team === 'werewolf');
      const villagers = alive.filter((p) => ROLE_INFO[p.role]?.team === 'village');
      if (werewolves.length === 0 && this.state.mode) {
        this.state.winner = 'village';
        this.state.winningTeam = 'The Village prevails!';
        this.endGame('All werewolves have been eliminated. Villagers win!');
        return true;
      }
      if (werewolves.length > 0 && werewolves.length >= villagers.length) {
        this.state.winner = 'werewolves';
        this.state.winningTeam = 'The Werewolves feast tonight!';
        this.endGame('Werewolves have overtaken the village.');
        return true;
      }
      return false;
    }

    revealRole(player, force = false) {
      if (!player) {
        return;
      }
      if (!force && this.state.mode !== 'simple') {
        return;
      }
      const info = ROLE_INFO[player.role];
      player.revealedRole = info ? info.name : 'Unknown';
    }

    revealAllRoles() {
      this.state.players.forEach((player) => {
        const info = ROLE_INFO[player.role];
        player.revealedRole = info ? info.name : 'Unknown';
      });
    }

    submitWerewolfVote(playerId, targetId) {
      if (!playerId || !targetId || this.state.phase !== PHASES.NIGHT) {
        return;
      }
      const player = this.getPlayerById(playerId);
      const target = this.state.players.find((p) => p.id === targetId && p.alive);
      if (!player || !target || !player.alive) {
        return;
      }
      if (ROLE_INFO[player.role]?.nightlyAction !== 'vote') {
        return;
      }
      this.state.nightActions.werewolfVotes[player.id] = target.id;
      this.pushPrivateLog(player.id, `You voted to attack ${target.name}.`);
      this.maybeResolveNightEarly();
      this.emitState();
    }

    submitDoctorSave(playerId, targetId) {
      if (!playerId || !targetId || this.state.phase !== PHASES.NIGHT) {
        return;
      }
      const player = this.getPlayerById(playerId);
      const target = this.state.players.find((p) => p.id === targetId);
      if (!player || !target || !player.alive) {
        return;
      }
      if (ROLE_INFO[player.role]?.nightlyAction !== 'save') {
        return;
      }
      this.state.nightActions.doctor = target.id;
      this.pushPrivateLog(player.id, `You prepared to protect ${target.name}.`);
      this.maybeResolveNightEarly();
      this.emitState();
    }

    submitInvestigation(playerId, targetId) {
      if (!playerId || !targetId || this.state.phase !== PHASES.NIGHT) {
        return;
      }
      const player = this.getPlayerById(playerId);
      const target = this.state.players.find((p) => p.id === targetId);
      if (!player || !target || !player.alive) {
        return;
      }
      if (ROLE_INFO[player.role]?.nightlyAction !== 'investigate') {
        return;
      }
      this.state.nightActions.investigator = target.id;
      this.pushPrivateLog(player.id, `You will investigate ${target.name}.`);
      this.maybeResolveNightEarly();
      this.emitState();
    }

    sendWhisper(playerId, targetId, message) {
      if (this.state.phase !== PHASES.NIGHT) {
        return;
      }
      const sender = this.getPlayerById(playerId);
      const target = this.state.players.find((p) => p.id === targetId && p.alive);
      if (!sender || !sender.alive || !target || sender.id === target.id) {
        return;
      }
      if (this.state.nightActions.whispers[sender.id]) {
        return;
      }
      if (typeof message !== 'string') {
        return;
      }
      let sanitized = message.trim().replace(/\s+/g, ' ');
      if (!sanitized) {
        return;
      }
      if (sanitized.length > 160) {
        sanitized = sanitized.slice(0, 160).trim();
      }
      this.state.nightActions.whispers[sender.id] = {
        targetId: target.id,
        message: sanitized,
        time: Date.now(),
      };
      this.pushPrivateLog(sender.id, `You whispered to ${target.name}: ${sanitized}`);
      this.pushPrivateLog(target.id, `${sender.name} whispered: ${sanitized}`);
      this.emitState();
    }

    maybeResolveNightEarly() {
      if (this.state.phase !== PHASES.NIGHT) {
        return;
      }
      const aliveWerewolves = this.state.players.filter(
        (p) =>
          p.alive &&
          ROLE_INFO[p.role]?.team === 'werewolf' &&
          ROLE_INFO[p.role]?.nightlyAction === 'vote'
      );
      const wolvesDone = aliveWerewolves.every((wolf) => this.state.nightActions.werewolfVotes[wolf.id]);
      const doctor = this.state.players.find(
        (p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'save'
      );
      const docDone = !doctor || Boolean(this.state.nightActions.doctor);
      const investigator = this.state.players.find(
        (p) => p.alive && ROLE_INFO[p.role]?.nightlyAction === 'investigate'
      );
      const investigatorDone = !investigator || Boolean(this.state.nightActions.investigator);

      if (!wolvesDone || !docDone || !investigatorDone) {
        return;
      }

      const hostActionType = this.getHumanNightActionType();
      const hostPending = this.hasHumanNightActionPending();
      if (hostPending) {
        return;
      }

      const elapsed = this.phaseStartedAt ? Date.now() - this.phaseStartedAt : 0;
      const fullDuration = this.getPhaseDuration('night');

      if (!hostActionType && elapsed < fullDuration) {
        // Human has nothing to do; wait until timer fires.
        return;
      }

      if (hostActionType && elapsed < 500) {
        if (this.pendingEarlyResolve) {
          return;
        }
        this.pendingEarlyResolve = setTimeout(() => {
          this.pendingEarlyResolve = null;
          this.resolveNight();
        }, 500 - elapsed);
        return;
      }

      this.resolveNight();
    }

    emitState() {
      const publicState = buildPublicState(this.state, {
        showRolesDebug: this.showRolesDebug,
        port: window.location.port || '',
        localMode: this.localMode,
      });
      const payload = {
        publicState,
        privateState: this.human ? buildPrivateState(this.state, this.human.id) : null,
      };
      this.socket.trigger('state', payload);
      this.state.pendingSounds = [];
      this.state.announcements = [];
      if (window.AIEngine && typeof window.AIEngine.onStateEmitted === 'function') {
        window.AIEngine.onStateEmitted(this);
      }
    }

    pushLog(entry) {
      this.state.logs.push({
        id: randomId(),
        time: Date.now(),
        ...entry,
      });
      if (this.state.logs.length > 200) {
        this.state.logs.splice(0, this.state.logs.length - 200);
      }
    }

    pushAnnouncement(text) {
      this.state.announcements.push({
        id: randomId(),
        text,
        time: Date.now(),
      });
      if (this.state.announcements.length > 10) {
        this.state.announcements.shift();
      }
    }

    pushPrivateLog(playerId, text) {
      const player = this.getPlayerById(playerId);
      if (!player) {
        return;
      }
      player.privateLog.push({
        id: randomId(),
        text,
        time: Date.now(),
      });
      if (player.privateLog.length > 100) {
        player.privateLog.splice(0, player.privateLog.length - 100);
      }
    }

    queueSound(fileKey) {
      const file = {
        lobby: 'start.wav',
        nightStart: 'night.wav',
        nightEnd: 'dawn.wav',
        kill: 'eliminate.wav',
        vote: 'vote.wav',
        victory: 'victory.wav',
      }[fileKey];
      if (!file) {
        return;
      }
      this.state.pendingSounds.push({
        id: randomId(),
        file,
      });
    }

    pushToast(message) {
      this.socket.trigger('errorMessage', message);
    }

    getPlayerById(id) {
      return this.state.players.find((p) => p.id === id);
    }

    startPhaseTimer(duration, callback) {
      this.clearPhaseTimer();
      const actual = Math.max(600, Math.round(duration));
      this.phaseStartedAt = Date.now();
      this.state.phaseEndsAt = this.phaseStartedAt + actual;
      this.state.timers.phase = setTimeout(callback, actual);
    }

    clearPhaseTimer() {
      if (this.state.timers.phase) {
        clearTimeout(this.state.timers.phase);
        this.state.timers.phase = null;
      }
      if (this.pendingEarlyResolve) {
        clearTimeout(this.pendingEarlyResolve);
        this.pendingEarlyResolve = null;
      }
      this.state.phaseEndsAt = null;
      this.phaseStartedAt = null;
    }

    clearTimers() {
      this.clearPhaseTimer();
      this.stopAICycle();
      this.aiTimeouts.forEach((timeout) => clearTimeout(timeout));
      this.aiTimeouts.clear();
    }

    startAICycle() {
      this.stopAICycle();
      if (!window.AIEngine || !this.aiPlayers.length) {
        return;
      }
      window.AIEngine.onPhaseChange?.(this);
      const interval = Math.max(1200, Math.round(3200 * this.durationFactor));
      this.aiInterval = setInterval(() => {
        window.AIEngine.runAIStep(this);
      }, interval);
      // run immediately for responsiveness
      window.AIEngine.runAIStep(this);
    }

    stopAICycle() {
      if (this.aiInterval) {
        clearInterval(this.aiInterval);
        this.aiInterval = null;
      }
      this.aiTimeouts.forEach((timeout) => clearTimeout(timeout));
      this.aiTimeouts.clear();
    }

    scheduleAIDelay(fn, delay = 0) {
      const timeout = setTimeout(() => {
        this.aiTimeouts.delete(timeout);
        fn();
      }, Math.max(150, delay * this.durationFactor));
      this.aiTimeouts.add(timeout);
    }
  }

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
      werewolfRange: null,
      actualWolfCount: null,
      gameSummary: null,
      localMode: true,
    };
  }

  function resetTransientState(state) {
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

  function pickAvatar(existingPlayers) {
    const counts = {};
    AVATARS.forEach((file) => {
      counts[file] = 0;
    });
    (existingPlayers || []).forEach((player) => {
      if (counts[player.avatar] !== undefined) {
        counts[player.avatar] += 1;
      }
    });
    const sorted = AVATARS.slice().sort((a, b) => counts[a] - counts[b]);
    return sorted[0];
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

  function buildPublicState(state, options = {}) {
    const aliveWerewolves = state.players.filter(
      (p) => p.alive && ROLE_INFO[p.role]?.team === 'werewolf'
    ).length;
    const debugRoles = {};
    if (options.showRolesDebug) {
      state.players.forEach((player) => {
        debugRoles[player.id] = ROLE_INFO[player.role]?.name || 'Unknown';
      });
    }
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
        revealedRole: player.revealedRole,
      })),
      logs: state.logs.slice(),
      phaseEndsAt: state.phaseEndsAt,
      defenseTarget: state.phase === PHASES.LYNCH ? state.defenseTarget : null,
      trialTargets: state.phase === PHASES.LYNCH ? state.trialTargets.slice() : [],
      currentTrialIndex: state.phase === PHASES.LYNCH ? state.currentTrialIndex : null,
      pendingSounds: state.pendingSounds.slice(),
      announcements: state.announcements.slice(),
      discussionVotes: Array.from(state.discussionEndVotes),
      votesSummary: state.phase === PHASES.LYNCH ? clone(state.lynchVotes) : {},
      werewolfCountHint: state.phase === PHASES.GAME_OVER ? aliveWerewolves : undefined,
      winner: state.winner,
      winningTeam: state.winningTeam,
      werewolfRange: state.werewolfRange,
      lanLinks: [],
      gameSummary: state.phase === PHASES.GAME_OVER ? state.gameSummary : null,
      port: options.port || '',
      debugRoles: options.showRolesDebug ? debugRoles : undefined,
      localMode: options.localMode || false,
      clownWinners: state.clownWinners
        .map((id) => state.players.find((p) => p.id === id))
        .filter(Boolean)
        .map((player) => ({ id: player.id, name: player.name })),
    };
  }

  function buildPrivateState(state, playerId) {
    const player = state.players.find((p) => p.id === playerId);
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
              const trialPlayer = state.players.find((p) => p.id === trialId);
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
        revealedRole: player.revealedRole,
      },
      availableActions,
      privateLog: player.privateLog.slice(),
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
        maxLength: 160,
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
      werewolfRange: state.werewolfRange,
      lanLinks: [],
      gameSummary: state.phase === PHASES.GAME_OVER ? state.gameSummary : null,
      mode: state.mode,
      port: window.location.port || '',
      clownWinners: state.clownWinners
        .map((id) => state.players.find((p) => p.id === id))
        .filter(Boolean)
        .map((player) => ({ id: player.id, name: player.name })),
    };
  }

  function buildGameSummary(state, finalMessage) {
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
      .map((id) => state.players.find((p) => p.id === id))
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

  function startSinglePlayer(options = {}) {
    const controller = new LocalGameController(options);
    controller.initialize();
    return {
      controller,
      socket: controller.createSocket(),
    };
  }

  window.LocalGame = {
    startSinglePlayer(options) {
      return startSinglePlayer(options);
    },
  };
})();
