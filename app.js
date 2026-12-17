(function () {
  'use strict';

  var STORAGE_KEY = 'tomato_meter_state_v1';
  var VALID_PRESETS = [25, 45, 60, 90];
  var VALID_PHASES = ['focus', 'break'];
  var VALID_TRACKS = ['Websites', 'Chrome Extensions', 'AI Agents', 'Content Creation'];
  var RING_RADIUS = 106;
  var RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  var DEFAULT_TITLE = 'Tomato Meter — Deep-Work Focus Timer';

  function getLocalDateKey() {
    var now = new Date();
    var y = now.getFullYear();
    var m = String(now.getMonth() + 1).padStart(2, '0');
    var d = String(now.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function getBreakMinutes(preset, breakOverrides) {
    if (preset === 25) return 5;
    if (preset === 45) return 15;
    if (preset === 60) return breakOverrides && breakOverrides[60] === 10 ? 10 : 15;
    if (preset === 90) return breakOverrides && breakOverrides[90] === 30 ? 30 : 20;
    return 5;
  }

  function getDurationMs(preset, phase, breakOverrides) {
    if (phase === 'break') {
      return getBreakMinutes(preset, breakOverrides) * 60 * 1000;
    }
    return preset * 60 * 1000;
  }

  function createDefaultState() {
    var today = getLocalDateKey();
    return {
      presetMinutes: 25,
      breakOverrides: { 60: 15, 90: 20 },
      phase: 'focus',
      status: 'idle',
      totalDurationMs: 25 * 60 * 1000,
      remainingMs: 25 * 60 * 1000,
      endTimeMs: null,
      autoStartNext: false,
      completedFocusCount: 0,
      completedFocusMinutes: 0,
      cyclePosition: 0,
      statsDate: today,
      lastCompletedPhase: '',
      completionBanner: '',
      track: 'Websites',
      intention: '',
      distractions: [],
      muted: false
    };
  }

  function sanitizeDistractions(rawList) {
    if (!Array.isArray(rawList)) return [];
    var clean = [];
    for (var i = 0; i < rawList.length && clean.length < 50; i++) {
      var item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      if (typeof item.text !== 'string') continue;
      var text = item.text.trim().slice(0, 140);
      if (!text) continue;
      var track = VALID_TRACKS.indexOf(item.track) !== -1 ? item.track : 'Websites';
      var phase = VALID_PHASES.indexOf(item.phase) !== -1 ? item.phase : 'focus';
      clean.push({
        id: typeof item.id === 'string' && item.id ? item.id.slice(0, 40) : 'd_' + i + '_' + Date.now(),
        text: text,
        track: track,
        phase: phase,
        done: Boolean(item.done),
        createdAt: typeof item.createdAt === 'number' && isFinite(item.createdAt) ? item.createdAt : Date.now()
      });
    }
    return clean;
  }

  function loadState() {
    var defaults = createDefaultState();
    try {
      if (!window.localStorage) return defaults;
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaults;

      if (VALID_PRESETS.indexOf(parsed.presetMinutes) !== -1) {
        defaults.presetMinutes = parsed.presetMinutes;
      }
      if (parsed.breakOverrides && typeof parsed.breakOverrides === 'object') {
        if (parsed.breakOverrides[60] === 10 || parsed.breakOverrides[60] === 15) {
          defaults.breakOverrides[60] = parsed.breakOverrides[60];
        }
        if (parsed.breakOverrides[90] === 20 || parsed.breakOverrides[90] === 30) {
          defaults.breakOverrides[90] = parsed.breakOverrides[90];
        }
      }
      if (VALID_PHASES.indexOf(parsed.phase) !== -1) {
        defaults.phase = parsed.phase;
      }
      if (VALID_TRACKS.indexOf(parsed.track) !== -1) {
        defaults.track = parsed.track;
      }
      if (typeof parsed.intention === 'string') {
        defaults.intention = parsed.intention.slice(0, 120);
      }
      defaults.autoStartNext = Boolean(parsed.autoStartNext);
      defaults.muted = Boolean(parsed.muted);
      defaults.distractions = sanitizeDistractions(parsed.distractions);

      var today = getLocalDateKey();
      if (parsed.statsDate === today) {
        defaults.statsDate = today;
        if (typeof parsed.completedFocusCount === 'number' && isFinite(parsed.completedFocusCount) && parsed.completedFocusCount >= 0) {
          defaults.completedFocusCount = Math.floor(parsed.completedFocusCount);
        }
        if (typeof parsed.completedFocusMinutes === 'number' && isFinite(parsed.completedFocusMinutes) && parsed.completedFocusMinutes >= 0) {
          defaults.completedFocusMinutes = Math.floor(parsed.completedFocusMinutes);
        }
        if (typeof parsed.cyclePosition === 'number' && isFinite(parsed.cyclePosition) && parsed.cyclePosition >= 0) {
          var savedCyclePos = Math.floor(parsed.cyclePosition);
          if (savedCyclePos <= 4) {
            defaults.cyclePosition = savedCyclePos;
          }
        }
      }

      defaults.totalDurationMs = getDurationMs(defaults.presetMinutes, defaults.phase, defaults.breakOverrides);
      defaults.remainingMs = defaults.totalDurationMs;
      return defaults;
    } catch (_) {
      return createDefaultState();
    }
  }

  var state = loadState();
  var intervalId = null;
  var isCompleting = false;
  var audioCtx = null;
  var lastFocusedBeforeModal = null;

  function saveState() {
    try {
      if (!window.localStorage) return;
      var payload = {
        presetMinutes: state.presetMinutes,
        breakOverrides: state.breakOverrides,
        phase: state.phase,
        autoStartNext: state.autoStartNext,
        completedFocusCount: state.completedFocusCount,
        completedFocusMinutes: state.completedFocusMinutes,
        cyclePosition: state.cyclePosition,
        statsDate: state.statsDate,
        track: state.track,
        intention: state.intention,
        distractions: state.distractions,
        muted: state.muted
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {
      // Ignore storage errors (private mode / quota)
    }
  }

  function ensureCurrentStatsDate() {
    var today = getLocalDateKey();
    if (state.statsDate !== today) {
      state.statsDate = today;
      state.completedFocusCount = 0;
      state.completedFocusMinutes = 0;
      state.cyclePosition = 0;
    }
  }

  // DOM References
  var dom = {
    root: document.documentElement,
    phaseTabs: document.querySelectorAll('[data-phase]'),
    presetBtns: document.querySelectorAll('[data-preset]'),
    cadenceLabel: document.querySelector('[data-cadence-label]'),
    breakOptions: document.querySelector('[data-break-options]'),
    breakOptionBtns: document.querySelectorAll('[data-break-minutes]'),
    timerDisplay: document.querySelector('[data-timer-display]'),
    timerStatus: document.querySelector('[data-timer-status]'),
    phaseKicker: document.querySelector('[data-phase-kicker]'),
    progressRing: document.querySelector('[data-progress-ring]'),
    activeTrackBadge: document.querySelector('[data-active-track-badge]'),
    intentionPreview: document.querySelector('[data-intention-preview]'),
    startPauseBtn: document.querySelector('[data-action="start-pause"]'),
    resetBtn: document.querySelector('[data-action="reset"]'),
    switchPhaseBtn: document.querySelector('[data-action="switch-phase"]'),
    cycleDots: document.querySelectorAll('.cycle-dot'),
    autoStartToggle: document.querySelector('[data-setting="autoStart"]'),
    completionBanner: document.querySelector('[data-completion-banner]'),
    completionMessage: document.querySelector('[data-completion-message]'),
    dismissBannerBtn: document.querySelector('[data-action="dismiss-banner"]'),
    liveRegion: document.querySelector('[data-live-region]'),
    lastCompletedPhase: document.querySelector('[data-last-completed-phase]'),
    completedCount: document.querySelector('[data-completed-count]'),
    completedMinutes: document.querySelector('[data-completed-minutes]'),
    resetStatsBtn: document.querySelector('[data-action="reset-stats"]'),
    trackBtns: document.querySelectorAll('[data-track]'),
    intentionInput: document.querySelector('[data-intention-input]'),
    distractionForm: document.querySelector('[data-distraction-form]'),
    distractionInput: document.querySelector('[data-distraction-input]'),
    distractionList: document.querySelector('[data-distraction-list]'),
    distractionCount: document.querySelector('[data-distraction-count]'),
    distractionActions: document.querySelector('[data-distraction-actions]'),
    clearDoneBtn: document.querySelector('[data-action="clear-done-distractions"]'),
    clearAllBtn: document.querySelector('[data-action="clear-all-distractions"]'),
    muteBtn: document.querySelector('[data-action="toggle-mute"]'),
    muteLabel: document.querySelector('[data-mute-label]'),
    soundOnIcon: document.querySelector('.icon-sound-on'),
    soundOffIcon: document.querySelector('.icon-sound-off'),
    testChimeBtn: document.querySelector('[data-action="test-chime"]'),
    notifyBtn: document.querySelector('[data-action="enable-notifications"]'),
    notifyLabel: document.querySelector('[data-notify-label]'),
    shortcutsBtn: document.querySelector('[data-action="toggle-shortcuts"]'),
    shortcutsPanel: document.querySelector('[data-shortcuts-panel]'),
    closeShortcutsBtn: document.querySelector('[data-action="close-shortcuts"]')
  };

  // Web Audio Chime (lazy, headless-safe)
  function unlockAudio() {
    try {
      var AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;
      if (!audioCtx) {
        audioCtx = new AudioCtor();
      }
      if (audioCtx && audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        Promise.resolve(audioCtx.resume()).catch(function () {});
      }
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function playChime(force) {
    if (state.muted && !force) return;
    try {
      var ctx = unlockAudio();
      if (!ctx) return;
      var now = ctx.currentTime;
      var notes = [523.25, 659.25, 783.99];
      for (var i = 0; i < notes.length; i++) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        var startAt = now + i * 0.14;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(notes[i], startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.14, startAt + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startAt);
        osc.stop(startAt + 0.6);
      }
    } catch (_) {
      // Safe no-op in headless or restricted audio environments
    }
  }

  function sendNotification(finishedPhase) {
    try {
      if (!('Notification' in window)) return;
      if (window.Notification.permission !== 'granted') return;
      var title = finishedPhase === 'focus'
        ? 'Focus complete — Time for a break'
        : 'Break complete — Ready to focus';
      var body = finishedPhase === 'focus'
        ? state.presetMinutes + 'm focus block finished.'
        : 'Start your next ' + state.presetMinutes + 'm focus block.';
      new window.Notification(title, { body: body });
    } catch (_) {
      // Ignore notification failures
    }
  }

  function updateNotificationButton() {
    if (!dom.notifyBtn) return;
    try {
      if (!('Notification' in window)) {
        dom.notifyBtn.hidden = true;
        return;
      }
      dom.notifyBtn.hidden = false;
      var perm = window.Notification.permission;
      if (perm === 'granted') {
        dom.notifyBtn.setAttribute('aria-pressed', 'true');
        if (dom.notifyLabel) dom.notifyLabel.textContent = 'Alerts On';
      } else if (perm === 'denied') {
        dom.notifyBtn.setAttribute('aria-pressed', 'false');
        if (dom.notifyLabel) dom.notifyLabel.textContent = 'Blocked';
      } else {
        dom.notifyBtn.setAttribute('aria-pressed', 'false');
        if (dom.notifyLabel) dom.notifyLabel.textContent = 'Alerts';
      }
    } catch (_) {
      dom.notifyBtn.hidden = true;
    }
  }

  function formatTime(ms) {
    var totalSeconds = ms <= 0 ? 0 : Math.ceil(ms / 1000);
    var mins = Math.floor(totalSeconds / 60);
    var secs = totalSeconds % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function announce(text) {
    if (!dom.liveRegion) return;
    dom.liveRegion.textContent = '';
    window.setTimeout(function () {
      if (dom.liveRegion) {
        dom.liveRegion.textContent = text;
      }
    }, 20);
  }

  // Timer Engine
  function stopInterval() {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  }

  function startTimer() {
    unlockAudio();
    if (state.status === 'running') return;
    stopInterval();
    if (state.status === 'idle' && state.phase === 'focus' && state.cyclePosition >= 4) {
      state.cyclePosition = 0;
      saveState();
    }
    if (state.remainingMs <= 0) {
      state.totalDurationMs = getDurationMs(state.presetMinutes, state.phase, state.breakOverrides);
      state.remainingMs = state.totalDurationMs;
    }
    state.endTimeMs = Date.now() + state.remainingMs;
    state.status = 'running';
    state.completionBanner = '';
    intervalId = window.setInterval(tick, 250);
    render();
  }

  function pauseTimer() {
    if (state.status !== 'running' || isCompleting) return;
    var rawRemaining = state.endTimeMs !== null ? Math.max(0, state.endTimeMs - Date.now()) : state.remainingMs;
    state.remainingMs = Math.min(state.remainingMs, rawRemaining);
    if (rawRemaining <= 0 || state.remainingMs <= 0) {
      completePhase();
      return;
    }
    state.endTimeMs = null;
    state.status = 'paused';
    stopInterval();
    render();
  }

  function toggleStartPause() {
    if (state.status === 'running') {
      pauseTimer();
    } else {
      startTimer();
    }
  }

  function resetTimer() {
    stopInterval();
    state.status = 'idle';
    state.endTimeMs = null;
    state.totalDurationMs = getDurationMs(state.presetMinutes, state.phase, state.breakOverrides);
    state.remainingMs = state.totalDurationMs;
    state.completionBanner = '';
    render();
  }

  function selectPreset(newPreset) {
    if (VALID_PRESETS.indexOf(newPreset) === -1) return;
    stopInterval();
    state.presetMinutes = newPreset;
    state.phase = 'focus';
    state.status = 'idle';
    state.endTimeMs = null;
    state.totalDurationMs = getDurationMs(newPreset, 'focus', state.breakOverrides);
    state.remainingMs = state.totalDurationMs;
    state.completionBanner = '';
    saveState();
    render();
  }

  function switchPhase(targetPhase) {
    if (VALID_PHASES.indexOf(targetPhase) === -1) return;
    stopInterval();
    state.phase = targetPhase;
    state.status = 'idle';
    state.endTimeMs = null;
    state.totalDurationMs = getDurationMs(state.presetMinutes, targetPhase, state.breakOverrides);
    state.remainingMs = state.totalDurationMs;
    state.completionBanner = '';
    saveState();
    render();
  }

  function setBreakOverride(minutes) {
    if (state.presetMinutes === 60 && (minutes === 10 || minutes === 15)) {
      state.breakOverrides[60] = minutes;
    } else if (state.presetMinutes === 90 && (minutes === 20 || minutes === 30)) {
      state.breakOverrides[90] = minutes;
    } else {
      return;
    }

    if (state.phase === 'break') {
      stopInterval();
      state.status = 'idle';
      state.endTimeMs = null;
      state.totalDurationMs = getDurationMs(state.presetMinutes, 'break', state.breakOverrides);
      state.remainingMs = state.totalDurationMs;
    }
    saveState();
    render();
  }

  function completePhase() {
    if (isCompleting) return;
    isCompleting = true;
    try {
      stopInterval();
      ensureCurrentStatsDate();
      var finishedPhase = state.phase;
      state.lastCompletedPhase = finishedPhase;

      if (finishedPhase === 'focus') {
        state.completedFocusCount += 1;
        state.completedFocusMinutes += state.presetMinutes;
        state.cyclePosition = state.cyclePosition >= 4 ? 1 : state.cyclePosition + 1;
      }

      playChime(false);
      sendNotification(finishedPhase);

      var nextPhase = finishedPhase === 'focus' ? 'break' : 'focus';
      var nextBreakMins = getBreakMinutes(state.presetMinutes, state.breakOverrides);
      state.completionBanner = finishedPhase === 'focus'
        ? 'Focus complete (' + state.presetMinutes + 'm) — ' + nextBreakMins + 'm Break ready.'
        : 'Break complete — ' + state.presetMinutes + 'm Focus ready.';
      announce(state.completionBanner);

      state.phase = nextPhase;
      state.totalDurationMs = getDurationMs(state.presetMinutes, nextPhase, state.breakOverrides);
      state.remainingMs = state.totalDurationMs;
      state.endTimeMs = null;
      state.status = 'idle';
      saveState();

      if (state.autoStartNext) {
        startTimer();
      } else {
        render();
      }
    } finally {
      isCompleting = false;
    }
  }

  function tick() {
    if (state.status !== 'running' || state.endTimeMs === null) return;
    var rawRemaining = Math.max(0, state.endTimeMs - Date.now());
    state.remainingMs = Math.min(state.remainingMs, rawRemaining);
    if (state.remainingMs <= 0) {
      completePhase();
      return;
    }
    renderTimerOnly();
  }

  // Rendering
  function renderTimerOnly() {
    var formatted = formatTime(state.remainingMs);
    if (dom.timerDisplay) {
      dom.timerDisplay.textContent = formatted;
    }

    if (dom.progressRing) {
      var ratio = state.totalDurationMs > 0
        ? Math.min(1, Math.max(0, (state.totalDurationMs - state.remainingMs) / state.totalDurationMs))
        : 0;
      dom.progressRing.style.strokeDasharray = String(RING_CIRCUMFERENCE.toFixed(2));
      dom.progressRing.style.strokeDashoffset = String((RING_CIRCUMFERENCE * (1 - ratio)).toFixed(2));
    }

    if (state.status === 'running' || state.status === 'paused') {
      var phaseWord = state.phase === 'focus' ? 'Focus' : 'Break';
      var prefix = state.status === 'paused' ? 'Paused ' : '';
      document.title = prefix + formatted + ' • ' + phaseWord + ' — Tomato Meter';
    } else {
      document.title = DEFAULT_TITLE;
    }
  }

  function renderDistractions() {
    if (!dom.distractionList) return;
    var list = state.distractions;
    if (dom.distractionCount) {
      dom.distractionCount.textContent = String(list.length);
    }
    if (dom.distractionActions) {
      dom.distractionActions.hidden = list.length === 0;
    }

    var fragment = document.createDocumentFragment();
    if (list.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'distraction-empty';
      empty.textContent = 'No parked interruptions. Stay locked into your block.';
      fragment.appendChild(empty);
      dom.distractionList.replaceChildren(fragment);
      return;
    }

    for (var i = 0; i < list.length; i++) {
      (function (item) {
        var li = document.createElement('li');
        li.className = 'distraction-item' + (item.done ? ' is-done' : '');

        var main = document.createElement('label');
        main.className = 'distraction-item-main';

        var check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'distraction-check';
        check.checked = item.done;
        check.setAttribute('aria-label', 'Mark distraction resolved');
        check.addEventListener('change', function () {
          item.done = check.checked;
          saveState();
          renderDistractions();
        });

        var copy = document.createElement('span');
        copy.className = 'distraction-copy';

        var textSpan = document.createElement('span');
        textSpan.className = 'distraction-text';
        textSpan.textContent = item.text;

        var metaSpan = document.createElement('span');
        metaSpan.className = 'distraction-meta';
        metaSpan.textContent = item.track + ' · ' + (item.phase === 'focus' ? 'Focus' : 'Break');

        copy.appendChild(textSpan);
        copy.appendChild(metaSpan);
        main.appendChild(check);
        main.appendChild(copy);

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'distraction-del';
        del.setAttribute('aria-label', 'Remove parked item');
        del.textContent = '×';
        del.addEventListener('click', function () {
          state.distractions = state.distractions.filter(function (entry) {
            return entry.id !== item.id;
          });
          saveState();
          renderDistractions();
        });

        li.appendChild(main);
        li.appendChild(del);
        fragment.appendChild(li);
      })(list[i]);
    }
    dom.distractionList.replaceChildren(fragment);
  }

  function render() {
    ensureCurrentStatsDate();

    dom.root.setAttribute('data-active-phase', state.phase);

    // Phase tabs
    for (var i = 0; i < dom.phaseTabs.length; i++) {
      var tab = dom.phaseTabs[i];
      var isTabActive = tab.getAttribute('data-phase') === state.phase;
      tab.classList.toggle('is-active', isTabActive);
      tab.setAttribute('aria-selected', isTabActive ? 'true' : 'false');
    }

    // Status pill
    if (dom.timerStatus) {
      dom.timerStatus.setAttribute('data-timer-status', state.status);
      dom.timerStatus.textContent = state.status.charAt(0).toUpperCase() + state.status.slice(1);
    }

    if (dom.phaseKicker) {
      dom.phaseKicker.textContent = state.phase === 'focus' ? 'FOCUS BLOCK' : 'RECOVERY BREAK';
    }

    // Presets
    for (var j = 0; j < dom.presetBtns.length; j++) {
      var pBtn = dom.presetBtns[j];
      var pVal = Number(pBtn.getAttribute('data-preset'));
      var pActive = pVal === state.presetMinutes;
      pBtn.classList.toggle('is-active', pActive);
      pBtn.setAttribute('aria-pressed', pActive ? 'true' : 'false');
    }

    var breakMins = getBreakMinutes(state.presetMinutes, state.breakOverrides);
    if (dom.cadenceLabel) {
      dom.cadenceLabel.textContent = state.presetMinutes + 'm Focus · ' + breakMins + 'm Break';
    }

    // Break overrides (for 60m and 90m)
    if (dom.breakOptions) {
      var showBreakOpts = state.presetMinutes === 60 || state.presetMinutes === 90;
      dom.breakOptions.hidden = !showBreakOpts;
      if (showBreakOpts) {
        var allowed = state.presetMinutes === 60 ? [10, 15] : [20, 30];
        for (var k = 0; k < dom.breakOptionBtns.length; k++) {
          var bBtn = dom.breakOptionBtns[k];
          var bVal = Number(bBtn.getAttribute('data-break-minutes'));
          var isAllowed = allowed.indexOf(bVal) !== -1;
          bBtn.hidden = !isAllowed;
          bBtn.classList.toggle('is-active', isAllowed && bVal === breakMins);
        }
      }
    }

    // Completion banner
    if (dom.completionBanner && dom.completionMessage) {
      if (state.completionBanner) {
        dom.completionMessage.textContent = state.completionBanner;
        dom.completionBanner.hidden = false;
      } else {
        dom.completionBanner.hidden = true;
      }
    }

    if (dom.lastCompletedPhase) {
      dom.lastCompletedPhase.setAttribute('data-last-completed-phase', state.lastCompletedPhase);
      dom.lastCompletedPhase.textContent = state.lastCompletedPhase;
    }

    // Primary controls
    if (dom.startPauseBtn) {
      var label = state.status === 'running' ? 'Pause' : (state.status === 'paused' ? 'Resume' : 'Start');
      dom.startPauseBtn.textContent = label;
      dom.startPauseBtn.setAttribute('aria-pressed', state.status === 'running' ? 'true' : 'false');
    }

    if (dom.switchPhaseBtn) {
      dom.switchPhaseBtn.textContent = state.phase === 'focus' ? 'Switch to Break' : 'Switch to Focus';
    }

    // Cycle dots
    for (var d = 0; d < dom.cycleDots.length; d++) {
      var filled = d < state.cyclePosition;
      dom.cycleDots[d].classList.toggle('is-complete', filled);
    }

    // Auto-start checkbox
    if (dom.autoStartToggle) {
      dom.autoStartToggle.checked = state.autoStartNext;
    }

    // Stats
    if (dom.completedCount) {
      dom.completedCount.textContent = String(state.completedFocusCount);
    }
    if (dom.completedMinutes) {
      dom.completedMinutes.textContent = String(state.completedFocusMinutes);
    }

    // Track
    for (var t = 0; t < dom.trackBtns.length; t++) {
      var tBtn = dom.trackBtns[t];
      var tActive = tBtn.getAttribute('data-track') === state.track;
      tBtn.classList.toggle('is-active', tActive);
      tBtn.setAttribute('aria-pressed', tActive ? 'true' : 'false');
    }
    if (dom.activeTrackBadge) {
      dom.activeTrackBadge.textContent = state.track;
    }

    // Intention
    if (dom.intentionInput && dom.intentionInput.value !== state.intention) {
      dom.intentionInput.value = state.intention;
    }
    if (dom.intentionPreview) {
      var trimmed = state.intention.trim();
      dom.intentionPreview.textContent = trimmed ? trimmed : 'Set a concrete deliverable';
    }

    // Mute button
    if (dom.muteBtn) {
      dom.muteBtn.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
      if (dom.muteLabel) dom.muteLabel.textContent = state.muted ? 'Muted' : 'Sound On';
      if (dom.soundOnIcon) dom.soundOnIcon.hidden = state.muted;
      if (dom.soundOffIcon) dom.soundOffIcon.hidden = !state.muted;
    }

    updateNotificationButton();
    renderTimerOnly();
    renderDistractions();
  }

  function getModalFocusableElements() {
    if (!dom.shortcutsPanel) return [];
    var candidates = dom.shortcutsPanel.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    var visible = [];
    for (var i = 0; i < candidates.length; i++) {
      if (!candidates[i].hidden && candidates[i].getClientRects().length > 0) {
        visible.push(candidates[i]);
      }
    }
    return visible;
  }

  function setShortcutsModal(open) {
    if (!dom.shortcutsPanel || !dom.shortcutsBtn) return;
    var wasOpen = !dom.shortcutsPanel.hidden;

    if (open) {
      if (!wasOpen) {
        var active = document.activeElement;
        lastFocusedBeforeModal = (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          !dom.shortcutsPanel.contains(active) &&
          typeof active.focus === 'function'
        ) ? active : dom.shortcutsBtn;
      }
      dom.shortcutsPanel.hidden = false;
      dom.shortcutsBtn.setAttribute('aria-expanded', 'true');
      if (dom.closeShortcutsBtn) {
        dom.closeShortcutsBtn.focus();
      }
      return;
    }

    dom.shortcutsPanel.hidden = true;
    dom.shortcutsBtn.setAttribute('aria-expanded', 'false');
    if (wasOpen) {
      var returnTarget = (lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal))
        ? lastFocusedBeforeModal
        : dom.shortcutsBtn;
      lastFocusedBeforeModal = null;
      if (returnTarget && typeof returnTarget.focus === 'function') {
        returnTarget.focus();
      }
    }
  }

  // Event Wiring
  for (var i = 0; i < dom.phaseTabs.length; i++) {
    dom.phaseTabs[i].addEventListener('click', function () {
      switchPhase(this.getAttribute('data-phase'));
    });
  }

  for (var j = 0; j < dom.presetBtns.length; j++) {
    dom.presetBtns[j].addEventListener('click', function () {
      selectPreset(Number(this.getAttribute('data-preset')));
    });
  }

  for (var k = 0; k < dom.breakOptionBtns.length; k++) {
    dom.breakOptionBtns[k].addEventListener('click', function () {
      setBreakOverride(Number(this.getAttribute('data-break-minutes')));
    });
  }

  if (dom.startPauseBtn) {
    dom.startPauseBtn.addEventListener('click', toggleStartPause);
  }
  if (dom.resetBtn) {
    dom.resetBtn.addEventListener('click', resetTimer);
  }
  if (dom.switchPhaseBtn) {
    dom.switchPhaseBtn.addEventListener('click', function () {
      switchPhase(state.phase === 'focus' ? 'break' : 'focus');
    });
  }

  if (dom.autoStartToggle) {
    dom.autoStartToggle.addEventListener('change', function () {
      state.autoStartNext = Boolean(this.checked);
      saveState();
    });
  }

  if (dom.dismissBannerBtn) {
    dom.dismissBannerBtn.addEventListener('click', function () {
      state.completionBanner = '';
      render();
    });
  }

  if (dom.resetStatsBtn) {
    dom.resetStatsBtn.addEventListener('click', function () {
      state.completedFocusCount = 0;
      state.completedFocusMinutes = 0;
      state.cyclePosition = 0;
      state.lastCompletedPhase = '';
      saveState();
      render();
    });
  }

  for (var t = 0; t < dom.trackBtns.length; t++) {
    dom.trackBtns[t].addEventListener('click', function () {
      var track = this.getAttribute('data-track');
      if (VALID_TRACKS.indexOf(track) === -1) return;
      state.track = track;
      saveState();
      render();
    });
  }

  if (dom.intentionInput) {
    dom.intentionInput.addEventListener('input', function () {
      state.intention = this.value.slice(0, 120);
      if (dom.intentionPreview) {
        var trimmed = state.intention.trim();
        dom.intentionPreview.textContent = trimmed ? trimmed : 'Set a concrete deliverable';
      }
      saveState();
    });
  }

  if (dom.distractionForm && dom.distractionInput) {
    dom.distractionForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = dom.distractionInput.value.trim().slice(0, 140);
      if (!text) return;
      state.distractions.unshift({
        id: 'd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        text: text,
        track: state.track,
        phase: state.phase,
        done: false,
        createdAt: Date.now()
      });
      if (state.distractions.length > 50) {
        state.distractions.length = 50;
      }
      dom.distractionInput.value = '';
      saveState();
      renderDistractions();
    });
  }

  if (dom.clearDoneBtn) {
    dom.clearDoneBtn.addEventListener('click', function () {
      state.distractions = state.distractions.filter(function (item) {
        return !item.done;
      });
      saveState();
      renderDistractions();
    });
  }

  if (dom.clearAllBtn) {
    dom.clearAllBtn.addEventListener('click', function () {
      state.distractions = [];
      saveState();
      renderDistractions();
    });
  }

  if (dom.muteBtn) {
    dom.muteBtn.addEventListener('click', function () {
      state.muted = !state.muted;
      saveState();
      render();
    });
  }

  if (dom.testChimeBtn) {
    dom.testChimeBtn.addEventListener('click', function () {
      playChime(true);
    });
  }

  if (dom.notifyBtn) {
    dom.notifyBtn.addEventListener('click', function () {
      try {
        if (!('Notification' in window)) return;
        Promise.resolve(window.Notification.requestPermission()).then(function () {
          updateNotificationButton();
        }).catch(function () {});
      } catch (_) {}
    });
  }

  if (dom.shortcutsBtn) {
    dom.shortcutsBtn.addEventListener('click', function () {
      var isOpen = dom.shortcutsPanel && !dom.shortcutsPanel.hidden;
      setShortcutsModal(!isOpen);
    });
  }

  if (dom.closeShortcutsBtn) {
    dom.closeShortcutsBtn.addEventListener('click', function () {
      setShortcutsModal(false);
    });
  }

  if (dom.shortcutsPanel) {
    dom.shortcutsPanel.addEventListener('click', function (e) {
      if (e.target === dom.shortcutsPanel) {
        setShortcutsModal(false);
      }
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.status === 'running') {
      tick();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

    var target = e.target;
    if (target) {
      if (target.isContentEditable) return;
      if (typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
        return;
      }
    }

    if (dom.shortcutsPanel && !dom.shortcutsPanel.hidden) {
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault();
        setShortcutsModal(false);
        return;
      }
      if (e.key === 'Tab') {
        var focusables = getModalFocusableElements();
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        var current = document.activeElement;
        if (e.shiftKey) {
          if (current === first || !dom.shortcutsPanel.contains(current)) {
            e.preventDefault();
            last.focus();
          }
        } else if (current === last || !dom.shortcutsPanel.contains(current)) {
          e.preventDefault();
          first.focus();
        }
      }
      return;
    }

    if (e.code === 'Space' || e.key === ' ') {
      if (target && typeof target.closest === 'function' && target.closest('button, a[href], summary, [role="button"], [role="tab"]')) {
        return;
      }
      e.preventDefault();
      toggleStartPause();
      return;
    }

    var key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    if (key === 'r') {
      resetTimer();
    } else if (key === 'p') {
      switchPhase(state.phase === 'focus' ? 'break' : 'focus');
    } else if (key === '1') {
      selectPreset(25);
    } else if (key === '2') {
      selectPreset(45);
    } else if (key === '3') {
      selectPreset(60);
    } else if (key === '4') {
      selectPreset(90);
    } else if (key === 'm') {
      state.muted = !state.muted;
      saveState();
      render();
    } else if (e.key === '?') {
      var isOpen = dom.shortcutsPanel && !dom.shortcutsPanel.hidden;
      setShortcutsModal(!isOpen);
    }
  });

  render();
})();
