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
    villager: { name: 'Villager', team: 'village' },
    werewolf: { name: 'Werewolf', team: 'werewolf', nightlyAction: 'vote' },
    doctor: { name: 'Doctor', team: 'village', nightlyAction: 'save' },
    investigator: { name: 'Investigator', team: 'village', nightlyAction: 'investigate' },
    clown: { name: 'Clown', team: 'neutral' },
    wolf_cub: { name: 'Wolf Cub', team: 'werewolf', nightlyAction: 'vote' },
    mason: { name: 'Mason', team: 'village' },
  };

  const AI_NAMES = ['Alex', 'Rin', 'Mika', 'Luca', 'Hana', 'Kai', 'Eri', 'Leo', 'Sara', 'Tom', 'Noa', 'Ivy'];
  const DIALOGUE = {
    day: [
      'Hmm… too quiet.',
      "I'm villager, trust me.",
      "Doctor should save me tonight.",
      "I don't trust the crow avatar.",
      "We need to move to accusations.",
      "Someone here smells like a wolf.",
    ],
    night: [
      'Stay sharp tonight.',
      'Whispers feel strange.',
      'I think it’s @@NAME@@.',
      'Cover me, I have a hunch.',
      'Let’s keep this between us.',
    ],
    accusation: [
      "@@TARGET@@ feels off to me.",
      "What if @@TARGET@@ is the wolf?",
      "I heard @@TARGET@@ whispering too much.",
      "@@TARGET@@ is acting strange.",
      "Maybe @@TARGET@@ is hiding something.",
    ],
    defense: [
      "It's not me, I promise.",
      "Focus on the wolves, not me.",
      "If you lynch me, you’ll regret it.",
    ],
  };

  const WHISPER_LINES = [
    "I think it's @@NAME@@.",
    "I'm villager trust me.",
    "Doctor should save me tonight.",
    "We need to watch @@NAME@@.",
    "Stick together, okay?",
    "I don't trust the crow avatar.",
  ];

  const GAME_MEMORY = new WeakMap();

  function ensureGameMemory(game) {
    if (!GAME_MEMORY.has(game)) {
      GAME_MEMORY.set(game, {
        suspicion: {},
        phaseTag: null,
        wolfFocus: null,
      });
    }
    return GAME_MEMORY.get(game);
  }

  function randomId() {
    return Math.random().toString(36).slice(2, 10);
  }

  function randomItem(arr) {
    if (!arr.length) {
      return null;
    }
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function weightedPick(entries, fallback) {
    if (!entries.length) {
      return fallback || null;
    }
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
    if (total <= 0) {
      return fallback || entries[Math.floor(Math.random() * entries.length)].value;
    }
    let roll = Math.random() * total;
    for (let i = 0; i < entries.length; i += 1) {
      roll -= entries[i].weight;
      if (roll <= 0) {
        return entries[i].value;
      }
    }
    return entries[entries.length - 1].value;
  }

  function createProfile() {
    return {
      aggression: Math.random(),
      suspicion: Math.random(),
      riskTaking: Math.random(),
      memory: {
        suspicion: {},
        investigated: new Set(),
        saved: null,
        whispers: 0,
      },
    };
  }

  function assignUniqueNames(count) {
    const pool = shuffleArray(AI_NAMES.slice());
    const names = [];
    for (let i = 0; i < count; i += 1) {
      if (!pool.length) {
        pool.push(...shuffleArray(AI_NAMES.slice()));
      }
      names.push(pool.shift());
    }
    return names;
  }

  function shuffleArray(arr) {
    const clone = arr.slice();
    for (let i = clone.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [clone[i], clone[j]] = [clone[j], clone[i]];
    }
    return clone;
  }

  function generateAIPlayers(count, { AVATARS }) {
    const names = assignUniqueNames(count);
    return Array.from({ length: count }).map((_, index) => ({
      id: `ai_${randomId()}`,
      name: names[index],
      avatar: randomItem(AVATARS),
      aiProfile: createProfile(),
    }));
  }

  function runAIStep(game) {
    if (!game || !game.state) {
      return;
    }
    const memory = ensureGameMemory(game);
    const phase = game.state.phase;
    if (phase === PHASES.LOBBY || phase === PHASES.GAME_OVER) {
      return;
    }
    updateSuspicionFromState(game, memory);
    if (phase === PHASES.NIGHT) {
      handleNight(game, memory);
    } else if (phase === PHASES.DAY) {
      handleDayDiscussion(game, memory);
    } else if (phase === PHASES.DEFENSE) {
      handleDefense(game, memory);
    } else if (phase === PHASES.LYNCH) {
      handleLynch(game, memory);
    }
  }

  function onPhaseChange(game) {
    const memory = ensureGameMemory(game);
    memory.phaseTag = game.state.phase;
    if (game.state.phase === PHASES.NIGHT) {
      memory.wolfFocus = null;
      game.aiPlayers.forEach((player) => {
        if (player.aiProfile?.memory) {
          player.aiProfile.memory.whispers = 0;
        }
      });
      scheduleMasonWhispers(game);
    }
  }

  function onStateEmitted(game) {
    updateSuspicionFromState(game, ensureGameMemory(game));
  }

  function scheduleMasonWhispers(game) {
    const masons = game.state.players.filter((p) => p.alive && p.role === 'mason');
    if (masons.length < 2 || game.state.mode !== 'superSpicy') {
      return;
    }
    const combos = [];
    masons.forEach((mason) => {
      masons.forEach((target) => {
        if (mason.id !== target.id) {
          combos.push([mason, target]);
        }
      });
    });
    combos.forEach(([from, to], idx) => {
      game.scheduleAIDelay(() => {
        const message = idx % 2 === 0 ? 'We trust you.' : 'Stay close, friend.';
        game.sendWhisper(from.id, to.id, message);
      }, 800 + idx * 600);
    });
  }

  function handleNight(game, memory) {
    const mode = game.state.mode || 'simple';
    const players = game.state.players.filter((p) => p.alive);
    const wolves = players.filter((p) => ROLE_INFO[p.role]?.team === 'werewolf');
    const villagers = players.filter((p) => ROLE_INFO[p.role]?.team !== 'werewolf');
    const availableTargets = villagers.map((p) => p.id);

    // Werewolf coordination
    if (!memory.wolfFocus || Math.random() < 0.25) {
      if (availableTargets.length) {
        const weightedTargets = availableTargets.map((targetId) => {
          const suspicion = memory.suspicion[targetId] || 0.5;
          return { value: targetId, weight: 0.5 + suspicion };
        });
        memory.wolfFocus = weightedPick(weightedTargets, randomItem(availableTargets));
      }
    }

    wolves.forEach((wolf) => {
      if (!ROLE_INFO[wolf.role]?.nightlyAction || game.state.nightActions.werewolfVotes[wolf.id]) {
        return;
      }
      const profile = wolf.aiProfile || createProfile();
      const rational = Math.random() < (mode === 'simple' ? 0.7 : mode === 'spicy' ? 0.8 : 0.85);
      let targetId = rational && memory.wolfFocus ? memory.wolfFocus : randomItem(availableTargets);
      if (!targetId || targetId === wolf.id) {
        targetId = randomItem(availableTargets.filter((id) => id !== wolf.id));
      }
      if (!targetId) {
        return;
      }
      game.scheduleAIDelay(() => {
        game.submitWerewolfVote(wolf.id, targetId);
        console.log('[AI]', wolf.name, 'voted to attack', game.getPlayerById(targetId)?.name);
      }, 500 + Math.random() * 1200);
    });

    // Doctor logic
    const doctor = players.find((p) => ROLE_INFO[p.role]?.nightlyAction === 'save');
    if (doctor && !game.state.nightActions.doctor) {
      const profile = doctor.aiProfile || createProfile();
      const rational = Math.random() < (mode === 'simple' ? 0.6 : 0.8);
      let target = null;
      if (rational) {
        const candidates = villagers.filter((v) => v.id !== doctor.id);
        if (mode === 'superSpicy') {
          const suspicionEntries = candidates.map((cand) => ({
            value: cand,
            weight: (memory.suspicion[cand.id] || 0.4) + 0.2,
          }));
          target = weightedPick(suspicionEntries, randomItem(candidates));
        } else if (mode === 'spicy') {
          target = randomItem(candidates.slice(0, Math.max(1, Math.ceil(candidates.length / 2))));
        } else {
          target = randomItem(candidates);
        }
      }
      if (!target) {
        target = Math.random() < 0.3 ? doctor : randomItem(villagers) || doctor;
      }
      game.scheduleAIDelay(() => {
        game.submitDoctorSave(doctor.id, target.id);
        console.log('[AI]', doctor.name, 'plans to protect', target.name);
      }, 600 + Math.random() * 1500);
    }

    // Investigator logic
    const investigator = players.find((p) => ROLE_INFO[p.role]?.nightlyAction === 'investigate');
    if (investigator && !game.state.nightActions.investigator) {
      const profile = investigator.aiProfile || createProfile();
      profile.memory = profile.memory || createProfile().memory;
      const investigated = profile.memory.investigated || new Set();
      const candidates = villagers
        .filter((v) => v.id !== investigator.id && !investigated.has(v.id))
        .concat(wolves.filter((w) => !investigated.has(w.id)));
      let target = weightedPick(
        candidates.map((cand) => ({
          value: cand,
          weight: (memory.suspicion[cand.id] || 0.5) + Math.random() * 0.3,
        })),
        randomItem(candidates)
      );
      if (!target) {
        target = randomItem(players.filter((p) => p.id !== investigator.id));
      }
      if (target) {
        profile.memory.investigated = investigated;
        investigated.add(target.id);
        game.scheduleAIDelay(() => {
          game.submitInvestigation(investigator.id, target.id);
          console.log('[AI]', investigator.name, 'investigates', target.name);
        }, 700 + Math.random() * 1200);
      }
    }

    // Whispers
    players.forEach((player) => {
      const info = ROLE_INFO[player.role];
      const profile = player.aiProfile || createProfile();
      profile.memory = profile.memory || createProfile().memory;
      if (
        !info ||
        profile.memory.whispers > 0 ||
        Math.random() > (mode === 'simple' ? 0.25 : 0.4)
      ) {
        return;
      }
      const targets = players.filter((p) => p.id !== player.id);
      const target = randomItem(targets);
      if (!target) {
        return;
      }
      const template = randomItem(WHISPER_LINES);
      const message = (template || 'Keep watch.').replace('@@NAME@@', target.name);
      profile.memory.whispers += 1;
      game.scheduleAIDelay(() => {
        game.sendWhisper(player.id, target.id, message);
      }, 500 + Math.random() * 1400);
    });
  }

  function handleDayDiscussion(game, memory) {
    const players = game.state.players.filter((p) => p.alive);
    players.forEach((player) => {
      if (!player.aiProfile) {
        return;
      }
      const rational = Math.random() < (game.state.mode === 'simple' ? 0.7 : 0.8);
      if (rational && Math.random() < 0.6) {
        game.scheduleAIDelay(() => {
          game.voteToEndDiscussion(player.id);
        }, 800 + Math.random() * 1200);
      }
      const extraAggressive = player.role === 'clown' ? 0.4 : 0;
      if (Math.random() < 0.3 + extraAggressive) {
        const template = randomItem(DIALOGUE.day);
        if (template) {
          const line = template.replace(
            '@@NAME@@',
            randomItem(players.filter((p) => p.id !== player.id))?.name || 'them'
          );
          game.scheduleAIDelay(() => {
            game.pushLog({ text: `${player.name}: ${line}`, phase: PHASES.DAY });
          }, 600 + Math.random() * 1000);
        }
      }
    });
  }

  function handleDefense(game, memory) {
    const players = game.state.players.filter((p) => p.alive);
    const rationalChance = game.state.mode === 'simple' ? 0.6 : 0.8;
    players.forEach((player) => {
      if (!player.aiProfile) {
        return;
      }
      const rational = Math.random() < rationalChance;
      const candidates = players.filter((p) => p.id !== player.id);
      if (!candidates.length) {
        return;
      }
      let target = null;
      if (rational) {
        const weighted = candidates.map((cand) => ({
          value: cand,
          weight: (memory.suspicion[cand.id] || 0.5) + Math.random() * 0.2,
        }));
        target = weightedPick(weighted, randomItem(candidates));
      } else {
        target = randomItem(candidates);
      }
      if (!target) {
        return;
      }
      game.scheduleAIDelay(
        () => {
          game.submitDefenseVote(player.id, target.id);
          game.pushLog({
            text: `${player.name}: ${
              randomItem(DIALOGUE.accusation)?.replace('@@TARGET@@', target.name) ||
              `I think ${target.name} is sus.`
            }`,
            phase: PHASES.DAY,
          });
        },
        600 + Math.random() * 1200
      );
    });
  }

  function handleLynch(game, memory) {
    const players = game.state.players.filter((p) => p.alive);
    const target = game.getPlayerById(game.state.defenseTarget);
    players.forEach((player) => {
      if (!player.aiProfile || !target) {
        return;
      }
      const team = ROLE_INFO[player.role]?.team;
      let decision = 'spare';
      if (team === 'werewolf') {
        decision = target.role === 'werewolf' ? 'spare' : 'execute';
      } else if (player.role === 'clown') {
        decision = Math.random() < 0.7 ? 'execute' : 'spare';
      } else {
        const suspicion = memory.suspicion[target.id] || 0.5;
        const rational = Math.random() < (game.state.mode === 'simple' ? 0.6 : 0.8);
        if (!rational) {
          decision = Math.random() < 0.5 ? 'execute' : 'spare';
        } else if (suspicion > 0.55) {
          decision = 'execute';
        }
      }
      game.scheduleAIDelay(() => {
        game.submitLynchVote(player.id, decision);
        console.log('[AI]', player.name, 'lynch vote', decision, 'on', target.name);
      }, 500 + Math.random() * 1000);
    });
  }

  function updateSuspicionFromState(game, memory) {
    const state = game.state;
    if (!state) {
      return;
    }
    memory.suspicion = memory.suspicion || {};
    state.players.forEach((player) => {
      if (!memory.suspicion[player.id]) {
        memory.suspicion[player.id] = 0.5;
      }
      // adjust suspicion downward if dead
      if (!player.alive) {
        memory.suspicion[player.id] = 0.1;
      } else {
        memory.suspicion[player.id] = Math.min(
          0.95,
          Math.max(0.05, memory.suspicion[player.id] * (0.95 + Math.random() * 0.05))
        );
        if (player.role === 'wolf_cub') {
          memory.suspicion[player.id] = Math.min(memory.suspicion[player.id], 0.4);
        }
      }
    });
    if (state.phase === PHASES.DEFENSE) {
      Object.values(state.defenseVotes).forEach((targetId) => {
        memory.suspicion[targetId] = Math.min(0.95, (memory.suspicion[targetId] || 0.5) + 0.1);
      });
    }
    if (state.phase === PHASES.LYNCH) {
      Object.entries(state.lynchVotes).forEach(([voterId, decision]) => {
        if (decision === 'execute') {
          memory.suspicion[voterId] = Math.max(0.05, (memory.suspicion[voterId] || 0.5) - 0.02);
        }
      });
    }
  }

  window.AIEngine = {
    generateAIPlayers,
    runAIStep,
    onPhaseChange,
    onStateEmitted,
  };
})();
