/* eslint-disable no-use-before-define */
/**
 * Client-side logic for the LAN Werewolf game.
 * Connects to the Socket.io server, renders UI, and relays player actions.
 */

(function () {
  const ROLE_DATA = {
    villager: {
      name: 'Villager',
      team: 'village',
      description: 'An ordinary resident with no special powers.',
    },
    werewolf: {
      name: 'Werewolf',
      team: 'werewolf',
      description: 'Collaborates with the pack to eliminate townsfolk each night.',
      nightlyAction: 'vote',
    },
    doctor: {
      name: 'Doctor',
      team: 'village',
      description: 'Chooses one player to protect from attacks each night.',
      nightlyAction: 'save',
    },
    investigator: {
      name: 'Investigator',
      team: 'village',
      description: "Investigates one player’s true role each night.",
      nightlyAction: 'investigate',
    },
    clown: {
      name: 'Clown',
      team: 'neutral',
      description:
        'If executed you win alone, the town loses its next trial, wolves lose a hunt if they kill you, and investigators read you as a Werewolf.',
    },
    wolf_cub: {
      name: 'Wolf Cub',
      team: 'werewolf',
      description: 'Counts as a werewolf; if lynched, the pack gains a double kill next night.',
      nightlyAction: 'vote',
    },
    mason: {
      name: 'Mason',
      team: 'village',
      description: 'Trusts their fellow Mason from the start of the game.',
    },
  };

  const MODE_DATA = {
    simple: {
      label: 'Simple',
      detail: 'Werewolves, Doctor, Investigator.',
    },
    spicy: {
      label: 'Spicy',
      detail: 'Simple roles plus one random special (Clown / Wolf Cub / Masons).',
    },
    superSpicy: {
      label: 'Super Spicy',
      detail: 'Includes Clown, Wolf Cub, and both Masons.',
    },
  };

  const PHASE_LABELS = {
    lobby: 'Lobby',
    night: 'Night',
    day: 'Day Discussion',
    defense: 'Choose Suspect',
    lynch: 'Execution Trial',
    transition: 'Transition',
    game_over: 'Game Over',
  };

  const PHASE_DURATIONS = {
    night: 60 * 1000,
    day: 2 * 60 * 1000,
    defense: 30 * 1000,
    lynch: 45 * 1000,
    transition: 6 * 1000,
  };

  let socket = null;
  let publicState = null;
  let privateState = null;
  let playerId = window.localStorage.getItem('werewolf:playerId') || null;
  let previousPhase = null;
  const clientSelections = {
    night: null,
    defense: null,
    lynch: null,
    whisperTarget: null,
    whisperMessage: '',
    lastLynchTarget: null,
  };
  const playedSoundIds = new Set();
  let timerInterval = null;
  let toastTimeout = null;
  let localController = null;
  let isLocalMode = false;
  let debugShowRoles = false;
  let overlayTimeout = null;
  let eventOverlayTimeout = null;

  const els = {
    joinPanel: document.getElementById('join-panel'),
    joinForm: document.getElementById('join-form'),
    nameInput: document.getElementById('name-input'),
    claimHost: document.getElementById('claim-host'),
    hostControls: document.getElementById('host-controls'),
    modeSelect: document.getElementById('mode-select'),
    startGame: document.getElementById('start-game'),
    resetGame: document.getElementById('reset-game'),
    playerList: document.getElementById('player-list'),
    readyToggle: document.getElementById('ready-toggle'),
    actionsCard: document.getElementById('actions'),
    actionContent: document.getElementById('action-content'),
    logList: document.getElementById('log-list'),
    privateSection: document.getElementById('private'),
    roleInfo: document.getElementById('role-info'),
    privateLog: document.getElementById('private-log'),
    phaseLabel: document.getElementById('phase-label'),
    timerBar: document.getElementById('timer-bar'),
    timerText: document.getElementById('timer-text'),
    wolfRange: document.getElementById('wolf-range'),
    toast: document.getElementById('toast'),
    rolesGuide: document.getElementById('roles-guide'),
    lanLinks: document.getElementById('lan-links'),
    lanLinksList: document.getElementById('lan-links-list'),
    reconnectButton: document.getElementById('reconnect-button'),
    singlePlayerButton: document.getElementById('single-player'),
    singlePlayerMode: document.getElementById('single-player-mode'),
    singlePlayerFast: document.getElementById('single-player-fast'),
    showRolesToggle: document.getElementById('show-roles'),
    phaseOverlay: document.getElementById('phase-overlay'),
    phaseOverlayTitle: document.getElementById('phase-overlay-title'),
    phaseOverlaySubtitle: document.getElementById('phase-overlay-subtitle'),
    eventOverlay: document.getElementById('event-overlay'),
    eventOverlayTitle: document.getElementById('event-overlay-title'),
    eventOverlayMessage: document.getElementById('event-overlay-message'),
  };

  const socketListeners = [];

  function replaceSocket(newSocket, { disconnectPrevious = true, triggerConnect = false } = {}) {
    if (socket && socket !== newSocket) {
      if (typeof socket.off === 'function') {
        socketListeners.forEach(({ event, handler }) => {
          socket.off(event, handler);
        });
      }
      if (disconnectPrevious && typeof socket.disconnect === 'function') {
        socket.disconnect();
      }
    }
    socket = newSocket;
    if (!socket) {
      return;
    }
    if (typeof socket.on === 'function') {
      socketListeners.forEach(({ event, handler }) => {
        socket.on(event, handler);
      });
    }
    if (triggerConnect && typeof socket.triggerConnect === 'function') {
      socket.triggerConnect();
    }
  }

  function registerSocketListener(event, handler) {
    socketListeners.push({ event, handler });
    if (socket && typeof socket.on === 'function') {
      socket.on(event, handler);
    }
  }

  function showPhaseOverlay(title, subtitle, duration = 2400) {
    if (!els.phaseOverlay) {
      return;
    }
    if (overlayTimeout) {
      window.clearTimeout(overlayTimeout);
    }
    els.phaseOverlayTitle.textContent = title || '';
    els.phaseOverlaySubtitle.textContent = subtitle || '';
    els.phaseOverlay.classList.remove('hidden');
    window.requestAnimationFrame(() => {
      els.phaseOverlay.classList.add('visible');
    });
    overlayTimeout = window.setTimeout(() => {
      hidePhaseOverlay();
    }, duration);
  }

  function hidePhaseOverlay() {
    if (!els.phaseOverlay) {
      return;
    }
    if (overlayTimeout) {
      window.clearTimeout(overlayTimeout);
      overlayTimeout = null;
    }
    els.phaseOverlay.classList.remove('visible');
    window.setTimeout(() => {
      if (!els.phaseOverlay.classList.contains('visible')) {
        els.phaseOverlay.classList.add('hidden');
      }
    }, 320);
  }

  function showEventOverlay({ title, subtitle, tone, duration = 3800 } = {}) {
    if (!els.eventOverlay) {
      return;
    }
    const overlay = els.eventOverlay;
    const titleEl = els.eventOverlayTitle;
    const messageEl = els.eventOverlayMessage;
    if (eventOverlayTimeout) {
      window.clearTimeout(eventOverlayTimeout);
      eventOverlayTimeout = null;
    }
    const toneMap = {
      danger: 'event-overlay--danger',
      success: 'event-overlay--success',
      neutral: 'event-overlay--neutral',
    };
    Object.values(toneMap).forEach((cls) => overlay.classList.remove(cls));
    if (tone && toneMap[tone]) {
      overlay.classList.add(toneMap[tone]);
    }
    if (titleEl) {
      titleEl.textContent = title || '';
    }
    if (messageEl) {
      messageEl.textContent = subtitle || '';
      if (subtitle) {
        messageEl.classList.remove('hidden');
      } else {
        messageEl.classList.add('hidden');
      }
    }
    overlay.classList.remove('visible');
    overlay.classList.remove('hidden');
    overlay.getBoundingClientRect();
    overlay.classList.add('visible');
    eventOverlayTimeout = window.setTimeout(() => {
      hideEventOverlay();
    }, duration);
  }

  function hideEventOverlay() {
    if (!els.eventOverlay) {
      return;
    }
    if (eventOverlayTimeout) {
      window.clearTimeout(eventOverlayTimeout);
      eventOverlayTimeout = null;
    }
    const overlay = els.eventOverlay;
    overlay.classList.remove('visible');
    window.setTimeout(() => {
      if (!overlay.classList.contains('visible')) {
        overlay.classList.add('hidden');
        overlay.classList.remove('event-overlay--danger', 'event-overlay--success', 'event-overlay--neutral');
      }
    }, 360);
  }

  function handleHighlightEvent(event) {
    const copy = getHighlightOverlayCopy(event);
    if (!copy) {
      return;
    }
    showEventOverlay(copy);
  }

  function maybeShowPhaseOverlay(phase) {
    if (!publicState) {
      return;
    }
    if (phase === 'lobby') {
      hidePhaseOverlay();
      return;
    }
    const copy = getPhaseOverlayCopy(phase);
    if (!copy) {
      hidePhaseOverlay();
      return;
    }
    showPhaseOverlay(copy.title, copy.subtitle, copy.duration);
  }

  function getPhaseOverlayCopy(phase) {
    const night = Math.max(1, publicState.nightCount || 1);
    const day = Math.max(1, publicState.dayCount || 1);
    switch (phase) {
      case 'night':
        return {
          title: `Night ${night} Begins`,
          subtitle: 'What will you do?',
          duration: 2600,
        };
      case 'day':
        return {
          title: `Day ${day} Begins`,
          subtitle: 'Discuss your suspicions.',
          duration: 2600,
        };
      case 'defense':
        return {
          title: 'Choose Suspect',
          subtitle: 'Select who faces the trial.',
          duration: 2200,
        };
      case 'lynch':
        return {
          title: 'Execution Trial',
          subtitle: 'Decide their fate.',
          duration: 2300,
        };
      case 'transition':
        return {
          title: 'Dusk Falls',
          subtitle: 'Brace for what comes next.',
          duration: 2000,
        };
      case 'game_over':
        return {
          title: 'Game Over',
          subtitle: publicState.winningTeam || 'Review the outcome below.',
          duration: 3200,
        };
      default:
        return null;
    }
  }

  function getHighlightOverlayCopy(event) {
    if (!event || !event.type) {
      return null;
    }
    const victims = Array.isArray(event.victims) ? event.victims.map((entry) => entry?.name).filter(Boolean) : [];
    const saved = Array.isArray(event.saved) ? event.saved.map((entry) => entry?.name).filter(Boolean) : [];
    switch (event.type) {
      case 'kill': {
        const victimLabel = victims.length > 0 ? formatNameList(victims) : 'Someone';
        const victimVerb = victims.length === 1 ? 'was' : 'were';
        const title = `${victimLabel} ${victimVerb} killed last night.`;
        const subtitle =
          saved.length > 0
            ? `${formatNameList(saved)} ${saved.length === 1 ? 'was' : 'were'} attacked but saved.`
            : '';
        return {
          tone: 'danger',
          title,
          subtitle,
          duration: 4300,
        };
      }
      case 'saved': {
        if (saved.length === 0) {
          return null;
        }
        const label = formatNameList(saved);
        const verb = saved.length === 1 ? 'was' : 'were';
        return {
          tone: 'success',
          title: `${label} ${verb} attacked but saved.`,
          subtitle: 'The village breathes a sigh of relief.',
          duration: 4000,
        };
      }
      case 'none':
        return {
          tone: 'neutral',
          title: 'No one died last night.',
          subtitle: 'The village rests—for now.',
          duration: 3600,
        };
      case 'execution': {
        if (victims.length === 0) {
          return null;
        }
        const label = formatNameList(victims);
        const verb = victims.length === 1 ? 'was' : 'were';
        return {
          tone: 'danger',
          title: `${label} ${verb} executed.`,
          subtitle: 'The town awaits the fallout.',
          duration: 4200,
        };
      }
      default:
        return null;
    }
  }

  const audioMap = {
    'start.wav': document.getElementById('sound-start'),
    'night.wav': document.getElementById('sound-night'),
    'dawn.wav': document.getElementById('sound-dawn'),
    'eliminate.wav': document.getElementById('sound-eliminate'),
    'vote.wav': document.getElementById('sound-vote'),
    'victory.wav': document.getElementById('sound-victory'),
  };

  function init() {
    replaceSocket(window.io());
    populateModeSelect();
    populateRolesGuide();
    bindEvents();
    if (els.showRolesToggle) {
      debugShowRoles = Boolean(els.showRolesToggle.checked);
    }
    if (playerId) {
      socket.emit('hello', { playerId });
    } else {
      socket.emit('hello', {});
    }
    timerInterval = window.setInterval(updateTimer, 200);
  }

  function populateModeSelect() {
    Object.entries(MODE_DATA).forEach(([value, info]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = `${info.label} — ${info.detail}`;
      els.modeSelect.appendChild(option);
    });
  }

  function populateRolesGuide() {
    const fragment = document.createDocumentFragment();
    Object.entries(ROLE_DATA).forEach(([key, role]) => {
      const card = document.createElement('div');
      card.className = 'role-card';
      card.innerHTML = `
        <h3>${role.name}</h3>
        <p class="team">${formatAlignmentLabel(role.team)}</p>
        <p>${role.description}</p>
      `;
      fragment.appendChild(card);
    });
    els.rolesGuide.appendChild(fragment);
  }

  function bindEvents() {
    els.joinForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = els.nameInput.value.trim();
      if (!name) {
        showToast('Enter a name to join.');
        return;
      }
      socket.emit('joinLobby', { name });
    });

    els.claimHost.addEventListener('click', () => {
      const name = els.nameInput.value.trim();
      socket.emit('declareHost', { name });
    });

    if (els.reconnectButton) {
      els.reconnectButton.addEventListener('click', () => {
        const storedId = window.localStorage.getItem('werewolf:playerId');
        if (storedId) {
          socket.emit('hello', { playerId: storedId });
          showToast('Attempting to reconnect…');
        }
      });
    }

    els.startGame.addEventListener('click', () => {
      const mode = els.modeSelect.value;
      socket.emit('startGame', { mode });
    });

    els.resetGame.addEventListener('click', () => {
      socket.emit('resetGame');
    });

    els.readyToggle.addEventListener('click', () => {
      const current = getCurrentPlayer();
      const ready = !(current && current.ready);
      socket.emit('setReady', { ready });
    });

    if (els.singlePlayerButton) {
      els.singlePlayerButton.addEventListener('click', startSinglePlayerMode);
    }

    if (els.showRolesToggle) {
      els.showRolesToggle.addEventListener('change', () => {
        debugShowRoles = Boolean(els.showRolesToggle.checked);
        if (localController && typeof localController.setShowRoles === 'function') {
          localController.setShowRoles(debugShowRoles);
        }
        render();
      });
    }

    registerSocketListener('state', (payload) => {
      publicState = payload.publicState;
      privateState = payload.privateState || null;
      if (privateState?.you?.id) {
        if (playerId !== privateState.you.id) {
          playerId = privateState.you.id;
          window.localStorage.setItem('werewolf:playerId', playerId);
        }
        window.localStorage.setItem(`werewolf:log:${playerId}`, JSON.stringify(privateState.privateLog || []));
      }
      if (!previousPhase) {
        maybeShowPhaseOverlay(publicState.phase);
      } else if (publicState.phase !== previousPhase) {
        handlePhaseChange(publicState.phase);
      }
      previousPhase = publicState.phase;
      render();
      handleHighlightEvent(publicState.highlightEvent);
      handleSounds(publicState.pendingSounds || []);
    });

    registerSocketListener('errorMessage', (message) => {
      showToast(message);
    });

    registerSocketListener('connect', () => {
      if (playerId) {
        socket.emit('hello', { playerId });
      }
    });
  }

  function handlePhaseChange(nextPhase) {
    if (nextPhase === 'night') {
      clientSelections.night = null;
      clientSelections.whisperTarget = null;
      clientSelections.whisperMessage = '';
    }
    if (nextPhase === 'defense') {
      clientSelections.defense = null;
    }
    if (nextPhase === 'lynch') {
      clientSelections.lynch = null;
      clientSelections.lastLynchTarget = null;
    }
    maybeShowPhaseOverlay(nextPhase);
  }

  function render() {
    if (!publicState) {
      return;
    }
    if (publicState.phase === 'lobby') {
      hidePhaseOverlay();
    }
    const isPlayer = Boolean(privateState?.you);
    els.joinPanel.classList.toggle('hidden', isPlayer || publicState.phase !== 'lobby');
    els.readyToggle.classList.toggle('hidden', !isPlayer || publicState.phase !== 'lobby');
    els.privateSection.classList.toggle('hidden', !isPlayer);
    if (els.reconnectButton) {
      const canReconnect = !isPlayer && Boolean(playerId);
      els.reconnectButton.classList.toggle('hidden', !canReconnect);
    }

    const currentPlayer = getCurrentPlayer();
    const isHost = Boolean(currentPlayer && currentPlayer.isHost);
    els.hostControls.classList.toggle('hidden', !isHost);
    els.startGame.disabled = publicState.phase !== 'lobby';
    els.resetGame.disabled = publicState.phase === 'lobby' ? false : !isHost;
    els.readyToggle.textContent = currentPlayer?.ready ? 'Unready' : 'Ready Up';

    renderPhase();
    renderPlayers();
    renderLogs();
    renderPrivateInfo();
    renderActions();
    renderLanLinks();
  }

  function renderPhase() {
    const phaseName = PHASE_LABELS[publicState.phase] || publicState.phase;
    els.phaseLabel.textContent = phaseName;
    updateWolfRange();
  }

  function updateWolfRange() {
    if (!els.wolfRange) {
      return;
    }
    const range = publicState.werewolfRange;
    const hasRange = range && publicState.mode && publicState.phase !== 'lobby';
    if (!hasRange) {
      els.wolfRange.textContent = '';
      els.wolfRange.classList.add('hidden');
      return;
    }
    const { min, max } = range;
    const label = min === max ? `Werewolves: ${min}` : `Werewolves: ${min}–${max}`;
    els.wolfRange.textContent = label;
    els.wolfRange.classList.remove('hidden');
  }

  function renderPlayers() {
    els.playerList.textContent = '';
    if (!publicState?.players) {
      return;
    }
    const fragment = document.createDocumentFragment();
    publicState.players.forEach((player) => {
      const li = document.createElement('li');
      li.className = 'player-row';
      if (!player.alive) {
        li.classList.add('dead');
      }
      if (!player.connected && player.alive) {
        li.classList.add('away');
      }
      const badge = player.isHost ? '<span class="badge">HOST</span>' : '';
      const readyBadge = publicState.phase === 'lobby' && player.ready ? '<span class="badge ready">READY</span>' : '';
      const statusParts = [];
      if (!player.alive) {
        statusParts.push('Eliminated');
      }
      if (!player.connected) {
        statusParts.push('(offline)');
      }
      const statusText = statusParts.length > 0 ? statusParts.join(' ') : 'Alive';
      const debugRole =
        debugShowRoles && publicState.debugRoles ? publicState.debugRoles[player.id] : null;
      const roleName = debugRole || player.revealedRole || '';
      const roleReveal = roleName ? `<span class="role-reveal">${roleName}</span>` : '';
      li.innerHTML = `
        <img src="avatars/${player.avatar}" alt="${player.name}" class="avatar" />
        <div class="player-meta">
          <span class="name">${player.name}</span>
          <span class="status">${statusText}</span>
          ${roleReveal}
        </div>
        <div class="badges">${badge} ${readyBadge}</div>
      `;
      fragment.appendChild(li);
    });
    els.playerList.appendChild(fragment);
  }

  function renderLanLinks() {
    if (!els.lanLinks || !els.lanLinksList) {
      return;
    }
    const links = publicState.lanLinks || [];
    const isHost = Boolean(getCurrentPlayer()?.isHost);
    const shouldShow = links.length > 0 && isHost;
    els.lanLinks.classList.toggle('hidden', !shouldShow);
    els.lanLinksList.textContent = '';
    if (!shouldShow) {
      return;
    }
    const port = publicState.port || window.location.port || '';
    const fragment = document.createDocumentFragment();
    links.forEach((link) => {
      const li = document.createElement('li');
      li.className = 'lan-link-item';
      const span = document.createElement('span');
      span.className = 'lan-link-text';
      const url = port ? `http://${link}:${port}` : `http://${link}`;
      span.textContent = url;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-btn';
      button.textContent = 'Copy';
      button.addEventListener('click', () => {
        copyToClipboard(url);
      });
      li.append(span, button);
      fragment.appendChild(li);
    });
    els.lanLinksList.appendChild(fragment);
  }

  function renderLogs() {
    els.logList.textContent = '';
    if (!publicState?.logs) {
      return;
    }
    const latest = publicState.logs.slice(-25);
    const fragment = document.createDocumentFragment();
    latest.forEach((entry) => {
      const item = document.createElement('div');
      item.className = 'log-entry';
      item.textContent = entry.text;
      fragment.appendChild(item);
    });
    els.logList.appendChild(fragment);
  }

  function renderPrivateInfo() {
    if (!privateState?.you) {
      els.roleInfo.innerHTML = '<p class="hint">Join the lobby to receive a secret role.</p>';
      els.privateLog.textContent = '';
      return;
    }
    const { roleName, alignment, description, alive } = privateState.you;
    const alignmentLabel = formatAlignmentLabel(alignment);
    const roleLabel = roleName || 'Role will be decided soon';
    els.roleInfo.textContent = '';

    const sheet = document.createElement('div');
    sheet.className = 'role-sheet';

    const banner = document.createElement('div');
    banner.className = `role-banner${alignment ? '' : ' role-banner--unknown'}`;
    const alignmentSpan = document.createElement('span');
    alignmentSpan.className = 'role-alignment';
    alignmentSpan.textContent = alignment ? alignmentLabel : 'Role pending';
    const roleSpan = document.createElement('span');
    roleSpan.className = 'role-name';
    roleSpan.textContent = roleLabel;
    banner.append(alignmentSpan, roleSpan);

    const descriptionEl = document.createElement('p');
    descriptionEl.className = 'role-description';
    descriptionEl.textContent = description || 'Role will be decided soon.';

    const statusEl = document.createElement('p');
    statusEl.className = 'status';
    statusEl.textContent = `Status: ${alive ? 'Alive' : 'Eliminated'}`;

    sheet.append(banner, descriptionEl, statusEl);
    sheet.appendChild(buildIntelSection(privateState.intel));
    els.roleInfo.appendChild(sheet);

    els.privateLog.textContent = '';
    const fragment = document.createDocumentFragment();
    (privateState.privateLog || []).slice(-30).forEach((entry) => {
      const item = document.createElement('div');
      item.className = 'log-entry';
      item.textContent = entry.text;
      fragment.appendChild(item);
    });
    els.privateLog.appendChild(fragment);
  }

  function renderActions() {
    els.actionContent.textContent = '';
    const phase = publicState.phase;
    const you = privateState?.you;
    const alive = you?.alive;
    if (!you) {
      if (publicState.phase === 'game_over') {
        els.actionsCard.classList.remove('hidden');
        renderGameOverActions();
      } else {
        els.actionsCard.classList.add('hidden');
        els.actionContent.textContent = '';
      }
      return;
    }
    if (!alive && phase !== 'game_over') {
      els.actionsCard.classList.remove('hidden');
      els.actionContent.innerHTML = '<p class="hint">You are out of the game. Observe the chaos!</p>';
      return;
    }
    els.actionsCard.classList.remove('hidden');

    if (phase === 'night') {
      renderNightActions();
    } else if (phase === 'day') {
      renderDayActions();
    } else if (phase === 'defense') {
      renderDefenseActions();
    } else if (phase === 'lynch') {
      renderLynchActions();
    } else if (phase === 'transition') {
      els.actionContent.innerHTML = '<p class="hint">Preparing the next phase…</p>';
    } else if (phase === 'game_over') {
      renderGameOverActions();
    } else {
      els.actionsCard.classList.add('hidden');
    }
  }

  function renderNightActions() {
    const stack = document.createElement('div');
    stack.className = 'night-action-stack';

    const primary = buildPrimaryNightAction();
    if (primary) {
      stack.appendChild(primary);
    } else {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = privateState.you.role
        ? 'No night action available.'
        : 'Your role will be revealed soon.';
      stack.appendChild(hint);
    }

    const whisperPanel = buildWhisperPanel();
    if (whisperPanel) {
      stack.appendChild(whisperPanel);
    }

    els.actionContent.textContent = '';
    els.actionContent.appendChild(stack);
  }

  function buildPrimaryNightAction() {
    const roleKey = privateState?.you?.role;
    const actionType = roleKey ? ROLE_DATA[roleKey]?.nightlyAction : null;
    const targets = privateState?.availableActions || [];
    if (!actionType || targets.length === 0) {
      return null;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'night-action primary';

    const title = document.createElement('p');
    title.className = 'night-action-title';
    title.textContent =
      actionType === 'vote'
        ? 'Choose a target to attack.'
        : actionType === 'save'
        ? 'Choose one player to protect.'
        : 'Choose a player to investigate.';
    wrapper.appendChild(title);

    const list = document.createElement('div');
    list.className = 'action-list';
    targets.forEach((target) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'action-button';
      button.textContent = target.name;
      if (clientSelections.night === target.id) {
        button.classList.add('selected');
      }
      button.addEventListener('click', () => {
        clientSelections.night = target.id;
        if (actionType === 'vote') {
          socket.emit('submitWerewolfVote', { targetId: target.id });
        } else if (actionType === 'save') {
          socket.emit('submitDoctorSave', { targetId: target.id });
        } else if (actionType === 'investigate') {
          socket.emit('submitInvestigation', { targetId: target.id });
        }
        renderNightActions();
      });
      list.appendChild(button);
    });

    wrapper.appendChild(list);
    return wrapper;
  }

  function buildWhisperPanel() {
    const whisperState = privateState?.whisper;
    if (!whisperState) {
      return null;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'night-action whisper';

    const heading = document.createElement('h3');
    heading.textContent = 'Night Whisper';
    wrapper.appendChild(heading);

    if (!whisperState.available) {
      clientSelections.whisperTarget = null;
      clientSelections.whisperMessage = '';
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = 'You already whispered this night.';
      wrapper.appendChild(note);
      return wrapper;
    }

    if (!whisperState.targets || whisperState.targets.length === 0) {
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = 'No one is available to whisper to right now.';
      wrapper.appendChild(note);
      return wrapper;
    }

    const intro = document.createElement('p');
    intro.className = 'hint';
    intro.textContent = 'Send one secret message this night. Any player can be your recipient.';
    wrapper.appendChild(intro);

    const select = document.createElement('select');
    select.className = 'whisper-target';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a player';
    select.appendChild(placeholder);
    whisperState.targets.forEach((target) => {
      const option = document.createElement('option');
      option.value = target.id;
      option.textContent = target.name;
      select.appendChild(option);
    });
    if (clientSelections.whisperTarget) {
      select.value = clientSelections.whisperTarget;
    }
    wrapper.appendChild(select);

    const textarea = document.createElement('textarea');
    textarea.className = 'whisper-message';
    textarea.placeholder = 'Compose your whisper…';
    const maxLength = whisperState.maxLength || 160;
    textarea.maxLength = maxLength;
    const currentMessage = clientSelections.whisperMessage || '';
    textarea.value = currentMessage;
    wrapper.appendChild(textarea);

    const footer = document.createElement('div');
    footer.className = 'whisper-footer';

    const charCount = document.createElement('span');
    charCount.className = 'char-count';
    charCount.textContent = `${currentMessage.length}/${maxLength}`;
    footer.appendChild(charCount);

    const sendButton = document.createElement('button');
    sendButton.type = 'button';
    sendButton.className = 'action-button primary whisper-send';
    sendButton.textContent = 'Send Whisper';
    footer.appendChild(sendButton);

    wrapper.appendChild(footer);

    const updateSendState = () => {
      const trimmed = (clientSelections.whisperMessage || '').trim();
      sendButton.disabled = !clientSelections.whisperTarget || !trimmed;
    };
    updateSendState();

    select.addEventListener('change', () => {
      clientSelections.whisperTarget = select.value || null;
      updateSendState();
    });

    textarea.addEventListener('input', () => {
      clientSelections.whisperMessage = textarea.value.slice(0, maxLength);
      if (textarea.value !== clientSelections.whisperMessage) {
        textarea.value = clientSelections.whisperMessage;
      }
      charCount.textContent = `${clientSelections.whisperMessage.length}/${maxLength}`;
      updateSendState();
    });

    sendButton.addEventListener('click', () => {
      const message = (clientSelections.whisperMessage || '').trim();
      if (!message || !clientSelections.whisperTarget) {
        return;
      }
      socket.emit('sendWhisper', {
        targetId: clientSelections.whisperTarget,
        message,
      });
      clientSelections.whisperMessage = '';
      clientSelections.whisperTarget = null;
      textarea.value = '';
      select.value = '';
      charCount.textContent = `0/${maxLength}`;
      updateSendState();
      sendButton.blur();
    });

    return wrapper;
  }

  function renderGameOverActions() {
    els.actionContent.textContent = '';
    const summary = publicState.gameSummary || null;
    const wrap = document.createElement('div');
    wrap.className = 'summary-wrap';

    const title = document.createElement('p');
    title.className = 'summary-title';
    title.textContent = summary?.winningTeam || 'Game Over';
    wrap.appendChild(title);

    const message = document.createElement('p');
    message.className = 'summary-message';
    message.textContent = summary?.message || 'Ask the host to reset for another round.';
    wrap.appendChild(message);

    if (summary) {
      const meta = document.createElement('div');
      meta.className = 'summary-meta';
      if (summary.werewolfRange) {
        const rangeLine = document.createElement('span');
        const { min, max } = summary.werewolfRange;
        const actual = summary.actualWerewolves != null ? summary.actualWerewolves : '?';
        rangeLine.textContent = `Werewolves in play: ${min === max ? min : `${min}–${max}`} (actual ${actual}).`;
        meta.appendChild(rangeLine);
      }
      const countLine = document.createElement('span');
      countLine.textContent = `Survivors: ${summary.survivors.length} of ${summary.roles.length} players.`;
      meta.appendChild(countLine);
      if (summary.clownWinners && summary.clownWinners.length > 0) {
        const clownLine = document.createElement('span');
        const names = summary.clownWinners.map((winner) => winner.name).join(', ');
        clownLine.className = 'summary-note';
        clownLine.textContent = `Clown solo victory: ${names}.`;
        meta.appendChild(clownLine);
      }
      wrap.appendChild(meta);

      const columns = document.createElement('div');
      columns.className = 'summary-columns';
      columns.appendChild(createSummarySection('Survivors', summary.survivors));
      columns.appendChild(createSummarySection('Fallen', summary.fallen));
      wrap.appendChild(columns);

      const footer = document.createElement('p');
      footer.className = 'summary-footer';
      footer.textContent = 'Host can reset the lobby for another round.';
      wrap.appendChild(footer);
      if (publicState.localMode) {
        const replayButton = document.createElement('button');
        replayButton.type = 'button';
        replayButton.className = 'action-button primary';
        replayButton.textContent = 'Play Again (Single Player)';
        replayButton.addEventListener('click', () => {
          if (localController && typeof localController.playAgain === 'function') {
            localController.playAgain();
          }
        });
        wrap.appendChild(replayButton);
      }
    } else {
      const footer = document.createElement('p');
      footer.className = 'summary-footer';
      footer.textContent = 'Host can reset the lobby for another round.';
      wrap.appendChild(footer);
    }

    els.actionContent.appendChild(wrap);
  }

  function createSummarySection(title, entries) {
    const section = document.createElement('div');
    section.className = 'summary-section';
    if (!entries || entries.length === 0) {
      section.classList.add('empty');
    }
    const heading = document.createElement('h4');
    heading.textContent = title;
    section.appendChild(heading);
    if (!entries || entries.length === 0) {
      const note = document.createElement('p');
      note.textContent = 'None';
      section.appendChild(note);
      return section;
    }
    const list = document.createElement('ul');
    entries.forEach((entry) => {
      const item = document.createElement('li');
      const nameEl = document.createElement('strong');
      nameEl.textContent = entry.name;
      const roleEl = document.createElement('span');
      roleEl.className = 'role';
      roleEl.textContent = entry.role;
      const teamEl = document.createElement('span');
      teamEl.className = 'team';
      teamEl.textContent = formatAlignmentLabel(entry.team);
      item.append(
        nameEl,
        document.createTextNode(' — '),
        roleEl,
        document.createTextNode(' ('),
        teamEl,
        document.createTextNode(')')
      );
      list.appendChild(item);
    });
    section.appendChild(list);
    return section;
  }

  function startSinglePlayerMode() {
    if (!window.LocalGame || !window.AIEngine) {
      showToast('Single player mode is unavailable.');
      return;
    }
    const name = els.nameInput.value.trim() || 'Tester';
    const mode = els.singlePlayerMode ? els.singlePlayerMode.value : 'simple';
    const fastMode = Boolean(els.singlePlayerFast?.checked);
    debugShowRoles = Boolean(els.showRolesToggle?.checked);
    const result = window.LocalGame.startSinglePlayer({
      playerName: name,
      mode,
      fastMode,
      showRoles: debugShowRoles,
    });
    if (!result) {
      showToast('Unable to start single player mode.');
      return;
    }
    isLocalMode = true;
    localController = result.controller;
    replaceSocket(result.socket, { disconnectPrevious: true, triggerConnect: true });
    if (debugShowRoles && localController && typeof localController.setShowRoles === 'function') {
      localController.setShowRoles(true);
    }
    if (localController && typeof localController.emitState === 'function') {
      localController.emitState();
    }
    showToast('Single player test mode started.');
  }

  function renderDayActions() {
    const alreadyVoted = publicState.discussionVotes?.includes(privateState.you.id);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-button';
    button.textContent = alreadyVoted ? 'Waiting for others…' : 'Vote to move to accusations';
    button.disabled = alreadyVoted;
    button.addEventListener('click', () => {
      socket.emit('voteToEndDiscussion');
    });
    els.actionContent.innerHTML = '<p>Discuss with the table. Vote when you are ready to accuse.</p>';
    els.actionContent.appendChild(button);
  }

  function renderDefenseActions() {
    const players = (publicState.players || []).filter((p) => p.alive && p.id !== privateState.you.id);
    if (players.length === 0) {
      els.actionContent.innerHTML = '<p>No one is left to accuse.</p>';
      return;
    }
    const list = document.createElement('div');
    list.className = 'action-list';
    players.forEach((player) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'action-button';
      button.textContent = player.name;
      if (clientSelections.defense === player.id) {
        button.classList.add('selected');
      }
      button.addEventListener('click', () => {
        clientSelections.defense = player.id;
        socket.emit('submitDefenseVote', { targetId: player.id });
        renderDefenseActions();
      });
      list.appendChild(button);
    });
    els.actionContent.innerHTML = '<p>Select someone to put on trial.</p>';
    els.actionContent.appendChild(list);
  }

  function renderLynchActions() {
    const defenseTarget = privateState.defenseTarget;
    const trialQueue = privateState.trialQueue || {};
    const trialList = Array.isArray(trialQueue.list) ? trialQueue.list : [];
    const currentIndex =
      typeof trialQueue.currentIndex === 'number' ? trialQueue.currentIndex : defenseTarget ? 0 : null;
    if (!defenseTarget) {
      els.actionContent.innerHTML = '<p class="hint">No one is currently on trial.</p>';
      clientSelections.lastLynchTarget = null;
      return;
    }

    if (defenseTarget.id !== clientSelections.lastLynchTarget) {
      clientSelections.lynch = null;
      clientSelections.lastLynchTarget = defenseTarget.id;
    }

    const executeBtn = document.createElement('button');
    executeBtn.type = 'button';
    executeBtn.className = 'action-button danger';
    executeBtn.textContent = `Execute ${defenseTarget.name}`;
    const spareBtn = document.createElement('button');
    spareBtn.type = 'button';
    spareBtn.className = 'action-button';
    spareBtn.textContent = 'Spare them';

    executeBtn.addEventListener('click', () => {
      clientSelections.lynch = 'execute';
      socket.emit('submitLynchVote', { decision: 'execute' });
      renderLynchActions();
    });
    spareBtn.addEventListener('click', () => {
      clientSelections.lynch = 'spare';
      socket.emit('submitLynchVote', { decision: 'spare' });
      renderLynchActions();
    });

    if (clientSelections.lynch === 'execute') {
      executeBtn.classList.add('selected');
    } else if (clientSelections.lynch === 'spare') {
      spareBtn.classList.add('selected');
    }

    els.actionContent.textContent = '';
    const intro = document.createElement('p');
    intro.textContent = `${defenseTarget.name} has 1 minute to defend. Cast your vote.`;
    els.actionContent.appendChild(intro);

    if (trialList.length > 1 && currentIndex !== null) {
      const orderHint = document.createElement('p');
      orderHint.className = 'hint';
      orderHint.textContent = `Trial ${currentIndex + 1} of ${trialList.length}.`;
      els.actionContent.appendChild(orderHint);

      const remaining = trialList
        .filter((entry) => entry.order > currentIndex)
        .map((entry) => entry.name);
      if (remaining.length > 0) {
        const upcoming = document.createElement('p');
        upcoming.className = 'hint';
        upcoming.textContent = `Next up: ${remaining.join(', ')}`;
        els.actionContent.appendChild(upcoming);
      }
    }

    const container = document.createElement('div');
    container.className = 'action-list';
    container.appendChild(executeBtn);
    container.appendChild(spareBtn);
    els.actionContent.appendChild(container);
  }

  function updateTimer() {
    if (!publicState || !publicState.phaseEndsAt) {
      els.timerBar.style.width = '0%';
      els.timerText.textContent = '';
      return;
    }
    const now = Date.now();
    const remaining = Math.max(0, publicState.phaseEndsAt - now);
    const duration = PHASE_DURATIONS[publicState.phase] || PHASE_DURATIONS.transition;
    const percent = Math.max(0, Math.min(100, (remaining / duration) * 100));
    els.timerBar.style.width = `${percent}%`;
    els.timerText.textContent = formatDuration(remaining);
  }

  function formatDuration(ms) {
    const totalSeconds = Math.ceil(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  function formatNameList(names = []) {
    if (!Array.isArray(names) || names.length === 0) {
      return '';
    }
    if (names.length === 1) {
      return names[0];
    }
    if (names.length === 2) {
      return `${names[0]} and ${names[1]}`;
    }
    const rest = names.slice(0, -1).join(', ');
    const last = names[names.length - 1];
    return `${rest}, and ${last}`;
  }

  function formatAlignmentLabel(alignment) {
    if (!alignment) {
      return 'Unknown';
    }
    if (alignment === 'village') {
      return 'Villager';
    }
    if (alignment === 'werewolf') {
      return 'Werewolf';
    }
    if (alignment === 'neutral') {
      return 'Neutral';
    }
    return alignment.charAt(0).toUpperCase() + alignment.slice(1);
  }

  function formatLifeState(alive) {
    return alive ? 'Alive' : 'Eliminated';
  }

  function buildIntelSection(intel = {}) {
    const section = document.createElement('section');
    section.className = 'intel-section';
    const heading = document.createElement('h3');
    heading.textContent = 'Known Intel';
    section.appendChild(heading);

    const container = document.createElement('div');
    container.className = 'intel-groups';
    let hasIntel = false;

    if (Array.isArray(intel.packmates) && intel.packmates.length > 0) {
      hasIntel = true;
      const lines = intel.packmates.map(
        (mate) => `${mate.name} — ${mate.role || 'Unknown'} (${formatLifeState(mate.alive)})`
      );
      container.appendChild(createIntelGroup('Packmates', lines));
    }

    if (Array.isArray(intel.fellowMasons) && intel.fellowMasons.length > 0) {
      hasIntel = true;
      const lines = intel.fellowMasons.map(
        (ally) => `${ally.name} — ${formatLifeState(ally.alive)}`
      );
      container.appendChild(createIntelGroup('Mason Circle', lines));
    }

    if (Array.isArray(intel.investigationResults) && intel.investigationResults.length > 0) {
      hasIntel = true;
      const investigations = intel.investigationResults
        .slice()
        .reverse()
        .map((result) => {
          const alignmentLabel = result.alignment ? formatAlignmentLabel(result.alignment) : 'Unknown';
          return `${result.name} — ${result.role} (${alignmentLabel})`;
        });
      container.appendChild(createIntelGroup('Investigations', investigations));
    }

    if (!hasIntel) {
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = 'No secret intel yet.';
      container.appendChild(note);
    }

    section.appendChild(container);
    return section;
  }

  function createIntelGroup(title, entries) {
    const group = document.createElement('div');
    group.className = 'intel-group';
    const groupTitle = document.createElement('h4');
    groupTitle.textContent = title;
    group.appendChild(groupTitle);

    const list = document.createElement('ul');
    list.className = 'intel-list';
    entries.forEach((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    });
    group.appendChild(list);
    return group;
  }

  function copyToClipboard(text) {
    if (!text) {
      return;
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => {
          showToast('Link copied to clipboard.');
        })
        .catch(() => {
          fallbackCopyToClipboard(text);
        });
      return;
    }
    fallbackCopyToClipboard(text);
  }

  function fallbackCopyToClipboard(text) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      showToast('Link copied to clipboard.');
    } catch (err) {
      console.error('Clipboard copy failed', err);
      showToast('Copy failed. Copy manually from the list.');
    }
  }

  function getCurrentPlayer() {
    if (!publicState?.players || !privateState?.you) {
      return null;
    }
    return publicState.players.find((p) => p.id === privateState.you.id) || null;
  }

  function handleSounds(sounds) {
    sounds.forEach((sound) => {
      if (!sound || playedSoundIds.has(sound.id)) {
        return;
      }
      playedSoundIds.add(sound.id);
      const audio = audioMap[sound.file];
      if (audio) {
        audio.currentTime = 0;
        audio.play().catch(() => {
          /* Ignore autoplay errors; user interaction required */
        });
      }
    });
    // prune cache to avoid unbounded growth
    if (playedSoundIds.size > 50) {
      playedSoundIds.clear();
    }
  }

  function showToast(message) {
    if (!message) {
      return;
    }
    els.toast.textContent = message;
    els.toast.classList.remove('hidden');
    els.toast.classList.add('visible');
    if (toastTimeout) {
      window.clearTimeout(toastTimeout);
    }
    toastTimeout = window.setTimeout(() => {
      els.toast.classList.remove('visible');
      els.toast.classList.add('hidden');
    }, 3200);
  }

  init();
})();
