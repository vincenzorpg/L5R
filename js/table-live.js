/**
 * js/table-live.js
 * La Table Live — Compagnon temps réel des PJs & Fil de Dés partagé Roll & Keep
 * Connecté à Firebase Realtime Database (`/campaign/publicParty`, `/campaign/skirmish/publicView`, `/campaign/diceFeed`).
 * Fonctionne également hors-ligne pour les jets locaux Roll & Keep.
 */
(function (globalScope) {
  'use strict';

  const STANCE_LABELS = {
    attaque: '⚔️ Attaque',
    assaut: '🔥 Assaut',
    defense: '🛡️ Défense',
    esquive: '💨 Défense Totale',
    centre: '☯️ Centre'
  };

  const STATUS_LABELS = {
    prone: 'À terre',
    stunned: 'Étourdi',
    blinded: 'Aveuglé',
    entangled: 'Enchevêtré',
    dazed: 'Hébété',
    grappled: 'En lutte',
    surprised: 'Surpris',
    feared: 'Effrayé'
  };

  const CLAN_BADGE_MAP = {
    crabe: { kanji: '蟹', label: 'Crabe', cls: 'bg-red-950/70 border-red-600/50 text-red-300' },
    crab: { kanji: '蟹', label: 'Crabe', cls: 'bg-red-950/70 border-red-600/50 text-red-300' },
    grue: { kanji: '鶴', label: 'Grue', cls: 'bg-sky-950/70 border-sky-500/50 text-sky-300' },
    crane: { kanji: '鶴', label: 'Grue', cls: 'bg-sky-950/70 border-sky-500/50 text-sky-300' },
    dragon: { kanji: '龍', label: 'Dragon', cls: 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300' },
    lion: { kanji: '獅', label: 'Lion', cls: 'bg-amber-950/70 border-amber-500/50 text-amber-300' },
    mante: { kanji: '螳', label: 'Mante', cls: 'bg-teal-950/70 border-teal-500/50 text-teal-300' },
    mantis: { kanji: '螳', label: 'Mante', cls: 'bg-teal-950/70 border-teal-500/50 text-teal-300' },
    phenix: { kanji: '鳳', label: 'Phénix', cls: 'bg-orange-950/70 border-orange-500/50 text-orange-300' },
    phoenix: { kanji: '鳳', label: 'Phénix', cls: 'bg-orange-950/70 border-orange-500/50 text-orange-300' },
    scorpion: { kanji: '蠍', label: 'Scorpion', cls: 'bg-rose-950/70 border-rose-600/50 text-rose-300' },
    licorne: { kanji: '麒', label: 'Licorne', cls: 'bg-purple-950/70 border-purple-500/50 text-purple-300' },
    unicorn: { kanji: '麒', label: 'Licorne', cls: 'bg-purple-950/70 border-purple-500/50 text-purple-300' }
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getWoundToneClasses(woundLabel) {
    const lbl = String(woundLabel || 'Indemne').toLowerCase();
    if (lbl.includes('indemne')) return 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300';
    if (lbl.includes('érafl') || lbl.includes('erafl')) return 'bg-lime-950/80 border-lime-500/50 text-lime-300';
    if (lbl.includes('gravement') || lbl.includes('critique')) return 'bg-orange-950/85 border-orange-500/60 text-orange-300';
    if (lbl.includes('hors') || lbl.includes('mort')) return 'bg-red-950/90 border-red-500/70 text-red-200';
    return 'bg-amber-950/80 border-amber-500/50 text-amber-300';
  }

  /**
   * Parse et lance une formule Roll & Keep L5R 4e (avec Règle des 10 dés, explosions sur 10 et spécialisation).
   */
  function parseAndRollLiveFormula(formulaStr, options = {}) {
    const str = String(formulaStr || '').trim();
    const match = str.match(/(\d+)\s*[gk]\s*(\d+)(?:\s*([+-])\s*(\d+))?/i);
    if (!match) return null;

    let r = Math.max(1, parseInt(match[1], 10) || 0);
    let k = Math.max(1, parseInt(match[2], 10) || 0);
    let b = 0;
    if (match[4] !== undefined) {
      b = (match[3] === '-' ? -1 : 1) * (parseInt(match[4], 10) || 0);
    }
    const penalty = Math.max(0, parseInt(options.penalty, 10) || 0);
    b -= penalty;

    if (k > r) k = r;
    if (r > 10) {
      let excess = r - 10;
      r = 10;
      if (k < 10) {
        const conv = Math.min(Math.floor(excess / 2), 10 - k);
        k += conv;
        excess -= conv * 2;
      }
      if (k >= 10 && excess > 0) b += excess * 2;
    }
    if (k > 10) {
      b += (k - 10) * 2;
      k = 10;
    }

    const explode = options.explode !== undefined ? Boolean(options.explode) : true;
    const spec = Boolean(options.spec);
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const rollD10 = () => Math.floor(rng() * 10) + 1;

    const dice = [];
    for (let i = 0; i < r; i++) {
      let val = rollD10();
      if (spec && val === 1) val = rollD10();
      let totalDie = val;
      let explodedTimes = 0;
      while (explode && val === 10 && explodedTimes < 5) {
        val = rollD10();
        totalDie += val;
        explodedTimes++;
      }
      dice.push({ value: totalDie, exploded: explodedTimes > 0 });
    }
    dice.sort((a, bItem) => bItem.value - a.value);

    const kept = dice.slice(0, k);
    const dropped = dice.slice(k);
    const total = kept.reduce((acc, d) => acc + d.value, 0) + b;
    const fmt = (d) => `${d.value}${d.exploded ? '*' : ''}`;
    const labelFormula = `${r}g${k}${b ? (b > 0 ? `+${b}` : b) : ''}`;

    return {
      formula: labelFormula,
      rawFormula: str,
      penalty,
      total,
      keptRolls: kept.map(fmt),
      droppedRolls: dropped.map(fmt)
    };
  }

  function formatRollTime(isoStr) {
    if (!isoStr) return '';
    try {
      const d = new Date(isoStr);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  // ===========================================================================
  // CONTRÔLEUR UI NAVIGATEUR (table-live.html)
  // ===========================================================================
  const CLUE_CATEGORY_META = {
    indice: { label: '🔍 Indice', cls: 'bg-amber-950/75 border-amber-500/50 text-amber-200' },
    pnj: { label: '🎭 PNJ', cls: 'bg-sky-950/75 border-sky-500/50 text-sky-200' },
    faveur: { label: '⚖️ Faveur', cls: 'bg-purple-950/75 border-purple-500/50 text-purple-200' },
    rumeur: { label: '💬 Rumeur', cls: 'bg-emerald-950/75 border-emerald-500/50 text-emerald-200' }
  };

  const uiState = {
    party: [],
    skirmish: null,
    diceFeed: [],
    localRolls: [],
    nextSession: null,
    projection: null,
    lastOpenedProjKey: '',
    whispers: [],
    rewards: [],
    clues: [],
    clueFilter: 'all',
    chest: { koku: 0, bu: 0, zeni: 0, items: [] },
    ambience: { track: 'none', volume: 35, sfx: { type: '', id: '' } },
    audioEnabled: false,
    alertsEnabled: true,
    lastSfxId: '',
    lastTurnKey: '',
    whispersInitialized: false,
    lastWhisperCount: 0
  };

  // ===========================================================================
  // MOTEUR AUDIO LIVE & ALERTES (AMBIANCE MJ → PJS + MON TOUR / BILLET SECRET)
  // ===========================================================================
  let liveAudioCtx = null;
  let liveAmbienceGain = null;
  let liveAmbienceNodes = [];
  let liveAmbienceTimer = null;
  let activeLiveTrack = 'none';
  let alertToastTimer = null;

  function ensureLiveAudioCtx() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!liveAudioCtx) liveAudioCtx = new AudioCtx();
    if (liveAudioCtx.state === 'suspended') liveAudioCtx.resume().catch(() => {});
    return liveAudioCtx;
  }

  function stopLiveAmbience() {
    if (liveAmbienceTimer) {
      clearInterval(liveAmbienceTimer);
      liveAmbienceTimer = null;
    }
    liveAmbienceNodes.forEach((n) => {
      try { if (typeof n.stop === 'function') n.stop(); } catch (_) {}
      try { if (typeof n.disconnect === 'function') n.disconnect(); } catch (_) {}
    });
    liveAmbienceNodes = [];
    liveAmbienceGain = null;
    activeLiveTrack = 'none';
  }

  function applyLiveAmbience(amb) {
    uiState.ambience = amb || { track: 'none', volume: 35, sfx: { type: '', id: '' } };
    if (!uiState.audioEnabled) {
      stopLiveAmbience();
      return;
    }
    const track = uiState.ambience.track || 'none';
    const vol = Math.max(0, Math.min(100, Number(uiState.ambience.volume) || 35)) / 100;
    if (track === 'none') {
      stopLiveAmbience();
      return;
    }
    if (activeLiveTrack === track && liveAmbienceGain) {
      liveAmbienceGain.gain.value = Math.max(0.005, vol * 0.35);
      return;
    }
    stopLiveAmbience();
    const ctx = ensureLiveAudioCtx();
    if (!ctx) return;

    liveAmbienceGain = ctx.createGain();
    liveAmbienceGain.gain.value = Math.max(0.01, vol * 0.35);
    liveAmbienceGain.connect(ctx.destination);
    liveAmbienceNodes.push(liveAmbienceGain);

    if (track === 'rain' || track === 'wind' || track === 'fire') {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        lastOut = (lastOut + 0.04 * (Math.random() * 2 - 1)) / 1.04;
        data[i] = lastOut;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = track === 'rain' ? 'bandpass' : 'lowpass';
      filter.frequency.value = track === 'rain' ? 1100 : track === 'wind' ? 420 : 260;
      filter.Q.value = track === 'wind' ? 3.5 : 0.9;
      src.connect(filter);
      filter.connect(liveAmbienceGain);
      src.start();
      liveAmbienceNodes.push(src, filter);
    } else if (track === 'drum') {
      const triggerBeat = () => {
        if (!liveAudioCtx || !liveAmbienceGain) return;
        const osc = liveAudioCtx.createOscillator();
        const g = liveAudioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(110, liveAudioCtx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(42, liveAudioCtx.currentTime + 0.35);
        g.gain.setValueAtTime(0.9, liveAudioCtx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, liveAudioCtx.currentTime + 0.45);
        osc.connect(g);
        g.connect(liveAmbienceGain);
        osc.start();
        osc.stop(liveAudioCtx.currentTime + 0.46);
      };
      triggerBeat();
      liveAmbienceTimer = setInterval(triggerBeat, 950);
    }
    activeLiveTrack = track;
  }

  function playLiveSfx(type) {
    if (!uiState.audioEnabled) return;
    const ctx = ensureLiveAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const vol = Math.max(0.15, ((Number(uiState.ambience?.volume) || 40) / 100) * 0.55);

    if (type === 'gong') {
      [130, 195, 260, 311].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = i % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.94, now + 2.4);
        g.gain.setValueAtTime(vol / (i + 1.2), now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 2.5);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 2.55);
      });
    } else if (type === 'blade') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(2400, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.28);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1800;
      filter.Q.value = 4;
      g.gain.setValueAtTime(vol * 0.6, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(filter);
      filter.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.32);
    } else if (type === 'thunder') {
      const len = Math.floor(ctx.sampleRate * 1.4);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        last = (last + 0.08 * (Math.random() * 2 - 1)) / 1.08;
        data[i] = last * Math.exp(-i / (ctx.sampleRate * 0.55));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 220;
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol * 1.4, now);
      src.connect(filter);
      filter.connect(g);
      g.connect(ctx.destination);
      src.start(now);
    } else if (type === 'bell') {
      [587.33, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.09);
        g.gain.setValueAtTime(vol * 0.4, now + i * 0.09);
        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.55);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + i * 0.09);
        osc.stop(now + i * 0.09 + 0.6);
      });
    }
  }

  function showAlertToast(message, tone = 'amber', playSound = true) {
    if (!uiState.alertsEnabled || !message) return;
    const toast = document.getElementById('tl-alert-toast');
    const body = document.getElementById('tl-alert-toast-body');
    if (toast && body) {
      const toneBorder = tone === 'purple'
        ? 'border-purple-400'
        : (tone === 'emerald' ? 'border-emerald-400' : 'border-amber-400');
      toast.className = `fixed bottom-4 right-4 left-4 sm:left-auto sm:max-w-md z-[85] px-4 py-3 rounded-2xl border-2 ${toneBorder} bg-[#1a110e]/95 shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 text-xs`;
      body.textContent = message;
      toast.classList.remove('hidden');
      clearTimeout(alertToastTimer);
      alertToastTimer = setTimeout(() => toast.classList.add('hidden'), 6500);
    }
    if (playSound) playLiveSfx('bell');
  }

  function getMySamuraiNames() {
    const names = new Set();
    const s = window.L5RFirebase?.getState?.();
    if (s?.invitedProfile?.samuraiName) names.add(String(s.invitedProfile.samuraiName).trim().toLowerCase());
    if (s?.cloudCharacters && typeof s.cloudCharacters === 'object') {
      Object.values(s.cloudCharacters).forEach((c) => {
        if (c?.name) names.add(String(c.name).trim().toLowerCase());
      });
    }
    try {
      const draftRaw = localStorage.getItem('l5r_current_character_draft_v4');
      if (draftRaw) {
        const draft = JSON.parse(draftRaw);
        if (draft?.name) names.add(String(draft.name).trim().toLowerCase());
      }
    } catch (_) {}
    return names;
  }

  function checkMyTurnAlert(sk) {
    if (!sk || !sk.active || !Array.isArray(sk.combatants) || sk.combatants.length === 0) {
      uiState.lastTurnKey = '';
      return;
    }
    const activeIdx = Math.max(0, Math.min(sk.combatants.length - 1, parseInt(sk.activeIndex, 10) || 0));
    const activeComb = sk.combatants[activeIdx];
    if (!activeComb || activeComb.type !== 'pc') return;
    const turnKey = `${sk.round || 1}|${activeIdx}|${activeComb.name}`;
    if (turnKey === uiState.lastTurnKey) return;
    uiState.lastTurnKey = turnKey;

    const myNames = getMySamuraiNames();
    const combName = String(activeComb.name || '').trim().toLowerCase();
    const isMine = Array.from(myNames).some((n) => n && (combName === n || combName.includes(n) || n.includes(combName)));
    if (isMine) {
      showAlertToast(`⚔️ C'EST À VOUS D'AGIR ! (${activeComb.name} — Round ${sk.round || 1})`, 'amber', true);
    }
  }

  function syncAudioAndAlertButtons() {
    const audioBtn = document.getElementById('tl-audio-toggle-btn');
    const alertsBtn = document.getElementById('tl-alerts-toggle-btn');
    if (audioBtn) {
      const trackLabels = { rain: 'Pluie', wind: 'Vent', fire: 'Brasero', drum: 'Tambour' };
      const trackLabel = uiState.ambience?.track && uiState.ambience.track !== 'none'
        ? ` (${trackLabels[uiState.ambience.track] || uiState.ambience.track})`
        : '';
      audioBtn.textContent = uiState.audioEnabled ? `🔊 Audio Live : On${trackLabel}` : '🔇 Audio Live : Off';
      audioBtn.className = uiState.audioEnabled
        ? 'px-3 py-2 rounded-xl bg-emerald-950/75 hover:bg-emerald-900 border border-emerald-400/60 text-emerald-200 font-imperial font-bold text-xs cursor-pointer transition'
        : 'px-3 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-300 font-imperial font-bold text-xs cursor-pointer transition';
    }
    if (alertsBtn) {
      alertsBtn.textContent = uiState.alertsEnabled ? '🔔 Alertes : On' : '🔕 Alertes : Off';
      alertsBtn.className = uiState.alertsEnabled
        ? 'px-3 py-2 rounded-xl bg-amber-950/60 hover:bg-amber-900/70 border border-amber-500/45 text-amber-200 font-imperial font-bold text-xs cursor-pointer transition'
        : 'px-3 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 border border-stone-700 text-stone-400 font-imperial font-bold text-xs cursor-pointer transition';
    }
  }

  let unsubs = [];
  let subscribed = false;

  function isLiveAuthorized() {
    const fb = typeof window !== 'undefined' ? window.L5RFirebase : null;
    const s = fb?.getState?.();
    return Boolean(s && s.user && (s.isApproved || s.isGm));
  }

  function cleanupSubscriptions() {
    unsubs.forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch (_) {} });
    unsubs = [];
    subscribed = false;
  }

  function renderStatusBanner() {
    const banner = document.getElementById('table-live-status-banner');
    const dot = document.getElementById('tl-status-dot');
    const txt = document.getElementById('tl-status-text');
    const actions = document.getElementById('tl-status-actions');
    const gmSecretWrap = document.getElementById('tl-gm-secret-wrap');
    const clearFeedBtn = document.getElementById('tl-clear-feed-btn');
    if (!banner || !dot || !txt || !actions) return;

    const fb = window.L5RFirebase;
    const s = fb?.getState?.();

    if (gmSecretWrap) gmSecretWrap.classList.toggle('hidden', !(s && s.isGm));
    if (clearFeedBtn) clearFeedBtn.classList.toggle('hidden', !(s && s.isGm));

    if (!s || s.offline || !s.user) {
      banner.className = 'card-clean rounded-2xl px-4 py-3 border border-amber-500/35 bg-black/45 flex flex-wrap items-center justify-between gap-3 text-xs';
      dot.className = 'inline-flex w-2.5 h-2.5 rounded-full bg-stone-500 shrink-0';
      txt.innerHTML = '<b>Mode local / aperçu</b> — Connectez-vous pour rejoindre la Table Live (escarmouche en direct, escouade &amp; fil de dés partagé).';
      actions.innerHTML = `
        <button type="button" id="tl-btn-open-account" class="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-black font-imperial font-bold text-[11px] cursor-pointer transition">
          👤 Connexion / Rejoindre la Table
        </button>
      `;
    } else if (!s.isApproved && !s.isGm) {
      banner.className = 'card-clean rounded-2xl px-4 py-3 border border-amber-500/55 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 text-xs';
      dot.className = 'inline-flex w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shrink-0';
      txt.innerHTML = s.memberStatus === 'pending'
        ? '<b>⏳ Demande en attente de validation du MJ</b> — Dès approbation, la Table Live s\'activera automatiquement ici.'
        : '<b>Compte connecté</b> — Demandez l\'accès à la Table dans votre compte pour voir l\'escouade et le fil de dés en direct.';
      actions.innerHTML = `
        <button type="button" id="tl-btn-open-account" class="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-black font-imperial font-bold text-[11px] cursor-pointer transition">
          🏯 Ouvrir mon compte
        </button>
      `;
    } else {
      banner.className = 'card-clean rounded-2xl px-4 py-3 border border-emerald-500/55 bg-emerald-950/20 flex flex-wrap items-center justify-between gap-3 text-xs';
      dot.className = 'inline-flex w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] shrink-0';
      txt.innerHTML = `<b>🟢 Table Live Connectée</b> — ${uiState.party.length} samouraï(s) à la table • ${uiState.diceFeed.length} jet(s) dans le fil.${s.isGm ? ' <span class="text-amber-300 font-bold">(MJ)</span>' : ''}`;
      actions.innerHTML = s.isGm
        ? `<a href="ecran-mj.html" class="px-3 py-1.5 rounded-lg bg-amber-950/70 hover:bg-amber-900 border border-amber-500/45 text-amber-200 font-imperial font-bold text-[11px] transition">幕 Ouvrir l'Écran MJ ↗</a>`
        : `<a href="createcharacter.html" class="px-3 py-1.5 rounded-lg bg-emerald-950/70 hover:bg-emerald-900 border border-emerald-500/45 text-emerald-200 font-imperial font-bold text-[11px] transition">⚔️ Ma Fiche (La Forge) ↗</a>`;
    }

    document.getElementById('tl-btn-open-account')?.addEventListener('click', () => {
      window.L5RFirebase?.openAccountModal?.();
    });
  }

  function renderPublicSkirmish() {
    const container = document.getElementById('table-live-skirmish');
    const roundBadge = document.getElementById('tl-skirmish-round-badge');
    if (!container) return;

    const sk = uiState.skirmish;
    if (!sk || !sk.active || !Array.isArray(sk.combatants) || sk.combatants.length === 0) {
      if (roundBadge) roundBadge.textContent = 'Hors combat';
      container.innerHTML = `
        <div class="p-5 rounded-xl bg-black/40 border border-dashed border-stone-800 text-center space-y-1.5">
          <div class="text-sm font-imperial font-bold text-stone-300">⛩️ Aucune escarmouche en cours</div>
          <p class="text-[11px] text-stone-400">
            Dès que le Maître du Jeu lance un combat sur l'Écran MJ, l'ordre d'initiative, le tour actif et l'état narratif des combattants apparaissent ici automatiquement (sans spoilers).
          </p>
        </div>
      `;
      return;
    }

    if (roundBadge) roundBadge.textContent = `Round ${sk.round || 1} • ${sk.combatants.length} combattant(s)`;
    const activeIdx = Math.max(0, Math.min(sk.combatants.length - 1, parseInt(sk.activeIndex, 10) || 0));
    const activeComb = sk.combatants[activeIdx];

    const spotlightHtml = activeComb ? `
      <div class="p-3.5 rounded-xl bg-gradient-to-r from-amber-950/50 via-red-950/30 to-black/60 border border-amber-500/60 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <span class="px-2 py-0.5 rounded-full bg-amber-500 text-black font-imperial font-black text-[10px] uppercase">Tour Actif</span>
          <span class="font-imperial font-extrabold text-sm sm:text-base text-amber-200">${escapeHtml(activeComb.name)}</span>
          <span class="text-[11px] text-stone-300 font-mono">Init ${escapeHtml(activeComb.initiative)}</span>
        </div>
        <div class="flex items-center gap-2 text-[11px]">
          <span class="px-2 py-0.5 rounded bg-black/60 border border-stone-700 text-stone-200">${escapeHtml(STANCE_LABELS[activeComb.stance] || activeComb.stance || 'Attaque')}</span>
          <span class="px-2 py-0.5 rounded border font-bold ${getWoundToneClasses(activeComb.woundLabel)}">${escapeHtml(activeComb.woundLabel || 'Indemne')}</span>
        </div>
      </div>
    ` : '';

    const rowsHtml = sk.combatants.map((c, idx) => {
      const isCurrent = idx === activeIdx;
      const isPc = c.type === 'pc';
      const statusPills = (Array.isArray(c.statuses) ? c.statuses : []).map((st) =>
        `<span class="px-1.5 py-0.2 rounded bg-purple-950/80 border border-purple-500/50 text-purple-200 text-[9px] font-bold">${escapeHtml(STATUS_LABELS[st] || st)}</span>`
      ).join('');

      return `
        <div class="px-3 py-2.5 rounded-xl border transition flex flex-wrap items-center justify-between gap-2 ${
          isCurrent
            ? 'bg-amber-950/35 border-amber-400/75 shadow-lg'
            : 'bg-black/40 border-stone-800/80'
        }">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-7 h-7 rounded-lg flex items-center justify-center font-mono font-bold text-xs shrink-0 ${
              isCurrent ? 'bg-amber-500 text-black' : 'bg-stone-900 border border-stone-700 text-amber-300'
            }">${escapeHtml(c.initiative)}</span>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-imperial font-bold uppercase shrink-0 ${
              isPc ? 'bg-sky-950/80 border border-sky-500/50 text-sky-200' : 'bg-red-950/80 border border-red-600/50 text-red-300'
            }">${isPc ? 'PJ' : 'PNJ'}</span>
            <span class="font-imperial font-bold text-xs sm:text-sm ${isCurrent ? 'text-amber-200' : 'text-stone-200'} truncate">${escapeHtml(c.name)}</span>
            ${statusPills}
          </div>
          <div class="flex items-center gap-2 text-[10px] shrink-0">
            <span class="px-2 py-0.5 rounded bg-stone-900/90 border border-stone-700/80 text-stone-300">${escapeHtml(STANCE_LABELS[c.stance] || c.stance || 'Attaque')}</span>
            <span class="px-2 py-0.5 rounded border font-bold ${getWoundToneClasses(c.woundLabel)}">${escapeHtml(c.woundLabel || 'Indemne')}</span>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `<div class="space-y-2.5">${spotlightHtml}<div class="space-y-1.5">${rowsHtml}</div></div>`;
  }

  function renderPublicParty() {
    const container = document.getElementById('table-live-party');
    const countBadge = document.getElementById('tl-party-count');
    if (countBadge) countBadge.textContent = `${uiState.party.length} PJ`;
    if (!container) return;

    if (uiState.party.length === 0) {
      container.innerHTML = `
        <div class="p-5 rounded-xl bg-black/40 border border-dashed border-stone-800 text-center space-y-1.5 text-xs text-stone-400">
          <div class="font-imperial font-bold text-stone-300">Aucun samouraï encore synchronisé sur la Table</div>
          <p class="text-[11px]">
            Dans <a href="createcharacter.html" class="text-amber-300 hover:underline font-bold">La Forge → Dojo</a>, cliquez sur <b>« + Table »</b> sur votre personnage pour apparaître ici auprès de vos compagnons.
          </p>
        </div>
      `;
      return;
    }

    container.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${uiState.party.map((p) => {
      const clanKey = String(p.clan || '').toLowerCase();
      const clanMeta = CLAN_BADGE_MAP[clanKey] || { kanji: '侍', label: p.clanLabel || 'Rônin', cls: 'bg-stone-900 border-stone-700 text-stone-300' };
      return `
        <article class="p-3.5 rounded-xl bg-black/50 border border-amber-500/25 hover:border-amber-500/45 transition space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-8 h-8 rounded-lg border flex items-center justify-center font-serif font-bold text-sm shrink-0 ${clanMeta.cls}">${clanMeta.kanji}</span>
              <div class="min-w-0">
                <div class="font-imperial font-bold text-sm text-amber-200 truncate">${escapeHtml(p.name)}</div>
                <div class="text-[10px] text-stone-400 truncate">${escapeHtml(p.school || clanMeta.label)}</div>
              </div>
            </div>
            <span class="px-2 py-0.5 rounded-full bg-amber-950/70 border border-amber-500/40 text-amber-300 font-mono font-bold text-[10px] shrink-0">Rang ${escapeHtml(p.rank || 1)}</span>
          </div>
          <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-stone-800/80 text-[11px]">
            <span class="text-stone-300 font-mono">⚖️ Honneur <b class="text-amber-200">${Number(p.honor ?? 4.5).toFixed(1)}</b></span>
            <span class="px-2 py-0.5 rounded border font-bold text-[10px] ${getWoundToneClasses(p.woundStatus)}">${escapeHtml(p.woundStatus || 'Indemne')}</span>
          </div>
        </article>
      `;
    }).join('')}</div>`;
  }

  function renderDiceFeed() {
    const listEl = document.getElementById('tl-dice-feed-list');
    if (!listEl) return;

    const items = isLiveAuthorized()
      ? [...uiState.localRolls.filter(r => r.isSecretLocal), ...uiState.diceFeed]
          .sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0))
          .slice(0, 35)
      : uiState.localRolls.slice(0, 20);

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="p-4 rounded-xl bg-black/40 border border-dashed border-stone-800 text-center text-[11px] text-stone-500 italic">
          Aucun lancer de dés encore affiché. Utilisez le lanceur ci-dessus ou lancez un jet depuis La Forge / l'Écran MJ !
        </div>
      `;
      return;
    }

    listEl.innerHTML = items.map((item) => {
      const keptHtml = (item.keptRolls || []).map((r) => {
        const exploded = String(r).includes('*');
        return `<span class="px-1.5 py-0.5 rounded font-mono font-bold text-[10px] ${
          exploded
            ? 'bg-amber-500 text-black ring-1 ring-amber-200'
            : 'bg-amber-950/80 border border-amber-500/45 text-amber-200'
        }">${escapeHtml(r)}</span>`;
      }).join('');
      const droppedHtml = (item.droppedRolls || []).map((r) =>
        `<span class="px-1 py-0.5 rounded bg-stone-900/90 border border-stone-800 text-stone-500 font-mono text-[9px] line-through">${escapeHtml(r)}</span>`
      ).join('');
      const authorBadge = item.isSecretLocal
        ? `<span class="px-1.5 py-0.2 rounded bg-purple-950 border border-purple-500/60 text-purple-200 text-[9px] font-bold">🔒 Secret MJ</span>`
        : (item.isGm
          ? `<span class="px-1.5 py-0.2 rounded bg-amber-950 border border-amber-500/60 text-amber-300 text-[9px] font-bold">👑 MJ</span>`
          : '');
      const who = item.characterName ? `${item.characterName} (${item.authorName})` : (item.authorName || 'Samouraï');
      const timeStr = formatRollTime(item.createdAt);

      return `
        <article class="p-2.5 rounded-xl border ${item.isSecretLocal ? 'bg-purple-950/20 border-purple-500/40' : 'bg-black/50 border-stone-800/90'} space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${authorBadge}
                <span class="font-imperial font-bold text-xs text-amber-200 truncate">${escapeHtml(who)}</span>
                ${timeStr ? `<span class="text-[9px] font-mono text-stone-500">${escapeHtml(timeStr)}</span>` : ''}
              </div>
              <div class="text-[11px] text-stone-300 truncate">
                ${escapeHtml(item.label || 'Lancer')}
                <span class="font-mono text-stone-400">(${escapeHtml(item.formula)}${item.penalty ? ` -${item.penalty}` : ''})</span>
              </div>
            </div>
            <div class="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/50 font-mono font-black text-base text-amber-300 shrink-0">
              ${escapeHtml(item.total)}
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1">${keptHtml}${droppedHtml}</div>
        </article>
      `;
    }).join('');
  }

  async function executeLiveTableRoll(overrideFormula = null, overrideLabel = null) {
    const formulaInput = document.getElementById('tl-dice-formula');
    const labelInput = document.getElementById('tl-dice-label');
    const explodeEl = document.getElementById('tl-dice-explode');
    const specEl = document.getElementById('tl-dice-spec');
    const penaltyEl = document.getElementById('tl-dice-penalty');
    const secretEl = document.getElementById('tl-gm-secret-roll');

    const formula = String(overrideFormula || formulaInput?.value || '5g3').trim();
    if (formulaInput && overrideFormula) formulaInput.value = formula;
    const penalty = Math.max(0, parseInt(penaltyEl?.value, 10) || 0);
    const res = parseAndRollLiveFormula(formula, {
      explode: explodeEl ? explodeEl.checked : true,
      spec: specEl ? specEl.checked : false,
      penalty
    });
    if (!res) return null;

    const fb = window.L5RFirebase;
    const s = fb?.getState?.();
    const isSecretGm = Boolean(s?.isGm && secretEl?.checked);
    const label = String(overrideLabel || labelInput?.value || `Jet ${res.rawFormula}`).trim();

    // Trouver le nom du personnage actif (Dojo local ou Espace PJ invité)
    let charName = s?.invitedProfile?.samuraiName || '';
    try {
      const draftRaw = localStorage.getItem('l5r_current_character_draft_v4');
      if (draftRaw) {
        const draft = JSON.parse(draftRaw);
        if (draft?.name && !s?.isGm) charName = draft.name;
      }
    } catch (_) {}

    const payload = {
      label,
      formula: res.formula,
      total: res.total,
      keptRolls: res.keptRolls,
      droppedRolls: res.droppedRolls,
      penalty,
      characterName: charName,
      authorName: s?.user?.displayName || (s?.isGm ? 'Maître du Jeu' : 'Samouraï (Local)'),
      isGm: Boolean(s?.isGm),
      source: 'table-live',
      createdAt: new Date().toISOString()
    };

    if (isLiveAuthorized() && !isSecretGm && typeof fb.publishDiceRollToFeed === 'function') {
      try {
        await fb.publishDiceRollToFeed(payload);
      } catch (err) {
        console.warn('[TableLive] Publication dé impossible :', err?.message);
        uiState.localRolls.unshift({ id: `loc_${Date.now()}`, ...payload });
        renderDiceFeed();
      }
    } else {
      uiState.localRolls.unshift({
        id: `loc_${Date.now()}`,
        ...payload,
        isSecretLocal: isSecretGm
      });
      renderDiceFeed();
    }
    return res;
  }

  function renderNextSessionBanner() {
    const el = document.getElementById('tl-next-session-banner');
    if (!el) return;
    const sess = uiState.nextSession;
    if (!sess || !sess.active) {
      el.classList.add('hidden');
      return;
    }
    const fb = window.L5RFirebase;
    const auth = fb?.getState?.();
    const countdown = typeof fb?.computeSessionCountdownLabel === 'function'
      ? fb.computeSessionCountdownLabel(sess.dateStr)
      : '';
    const rsvps = sess.rsvps && typeof sess.rsvps === 'object' ? Object.values(sess.rsvps) : [];
    const yesNames = rsvps.filter(r => r?.status === 'yes').map(r => r.name);
    const myRsvp = auth?.user ? rsvps.find(r => r && r.uid === auth.user.uid)?.status : null;

    el.classList.remove('hidden');
    el.innerHTML = `
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-2 py-0.5 rounded-full bg-amber-500 text-black font-imperial font-black text-[10px] uppercase">🗓️ Prochaine Session</span>
            ${countdown ? `<span class="px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/50 text-emerald-300 font-mono font-bold text-[10px]">${escapeHtml(countdown)}</span>` : ''}
          </div>
          <div class="font-imperial font-extrabold text-sm text-amber-200">${escapeHtml(sess.fullLabel)}</div>
          <div class="text-[11px] text-stone-300">✅ Confirmés (${yesNames.length}) : <b class="text-emerald-300">${escapeHtml(yesNames.join(', ') || '—')}</b>${sess.note ? ` • 📝 ${escapeHtml(sess.note)}` : ''}</div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 shrink-0">
          <button type="button" data-tl-rsvp="yes" class="px-2.5 py-1.5 rounded-lg border text-[11px] font-imperial font-bold cursor-pointer ${myRsvp === 'yes' ? 'bg-emerald-600 text-black border-emerald-400' : 'bg-emerald-950/60 hover:bg-emerald-900 border-emerald-600/50 text-emerald-200'}">✅ Présent</button>
          <button type="button" data-tl-rsvp="late" class="px-2.5 py-1.5 rounded-lg border text-[11px] font-imperial font-bold cursor-pointer ${myRsvp === 'late' ? 'bg-amber-500 text-black border-amber-300' : 'bg-amber-950/60 hover:bg-amber-900 border-amber-500/50 text-amber-200'}">⏱️ Retard</button>
          <button type="button" data-tl-rsvp="no" class="px-2.5 py-1.5 rounded-lg border text-[11px] font-imperial font-bold cursor-pointer ${myRsvp === 'no' ? 'bg-red-600 text-white border-red-400' : 'bg-red-950/60 hover:bg-red-900 border-red-600/50 text-red-200'}">❌ Absent</button>
        </div>
      </div>
    `;
    el.querySelectorAll('[data-tl-rsvp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        fb?.setSessionRsvp?.(btn.getAttribute('data-tl-rsvp')).catch(() => {});
      });
    });
  }

  function openProjectionModal() {
    const p = uiState.projection;
    const modal = document.getElementById('tl-projection-modal');
    const titleEl = document.getElementById('tl-proj-modal-title');
    const imgEl = document.getElementById('tl-proj-modal-img');
    const capEl = document.getElementById('tl-proj-modal-caption');
    if (!modal || !p || !p.active) return;

    if (titleEl) titleEl.textContent = p.title || 'Projection MJ';
    if (imgEl) {
      if (p.src) {
        imgEl.src = p.src;
        imgEl.alt = p.title || '';
        imgEl.classList.remove('hidden');
      } else {
        imgEl.src = '';
        imgEl.classList.add('hidden');
      }
    }
    if (capEl) {
      if (p.caption) {
        capEl.textContent = p.caption;
        capEl.classList.remove('hidden');
      } else {
        capEl.textContent = '';
        capEl.classList.add('hidden');
      }
    }
    modal.classList.remove('hidden');
  }

  function renderProjection() {
    const banner = document.getElementById('tl-projection-banner');
    const modal = document.getElementById('tl-projection-modal');
    const p = uiState.projection;
    if (!p || !p.active) {
      banner?.classList.add('hidden');
      modal?.classList.add('hidden');
      uiState.lastOpenedProjKey = '';
      return;
    }
    if (banner) {
      banner.classList.remove('hidden');
      banner.innerHTML = `
        <div class="flex items-center gap-2 min-w-0">
          <span class="px-2 py-0.5 rounded-full bg-purple-600 text-white font-imperial font-bold text-[10px] shrink-0">📡 Projection MJ</span>
          <span class="font-imperial font-bold text-amber-200 truncate">${escapeHtml(p.title || 'Illustration de scène')}</span>
        </div>
        <button type="button" id="tl-reopen-proj-btn" class="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-black font-imperial font-extrabold text-[11px] cursor-pointer shrink-0">
          🖼️ Afficher en grand
        </button>
      `;
      document.getElementById('tl-reopen-proj-btn')?.addEventListener('click', openProjectionModal);
    }
    const projKey = `${p.projectedAt || ''}|${p.title || ''}|${p.src || ''}`;
    if (projKey !== uiState.lastOpenedProjKey) {
      uiState.lastOpenedProjKey = projKey;
      openProjectionModal();
    }
  }

  function renderWhispers() {
    const listEl = document.getElementById('tl-whispers-list');
    const badgeEl = document.getElementById('tl-whispers-badge');
    if (!listEl) return;
    const msgs = uiState.whispers || [];
    if (badgeEl) badgeEl.textContent = `${msgs.length} message(s)`;

    if (!isLiveAuthorized()) {
      listEl.innerHTML = '<div class="p-3 rounded-lg bg-black/40 border border-stone-800 text-[11px] text-stone-500 italic">Connectez-vous avec un compte approuvé pour échanger des billets secrets avec le Maître du Jeu.</div>';
      return;
    }
    if (msgs.length === 0) {
      listEl.innerHTML = '<div class="p-3 rounded-lg bg-black/40 border border-dashed border-stone-800 text-[11px] text-stone-400 italic">Aucun billet secret pour le moment. Vos échanges privés avec le MJ apparaîtront ici.</div>';
      return;
    }
    listEl.innerHTML = msgs.map((m) => `
      <div class="p-2.5 rounded-xl border ${m.senderIsGm ? 'bg-purple-950/40 border-purple-400/50 text-purple-100' : 'bg-amber-950/25 border-amber-500/35 text-amber-100'}">
        <div class="flex items-center justify-between gap-2 text-[10px] mb-0.5">
          <span class="font-imperial font-bold ${m.senderIsGm ? 'text-purple-300' : 'text-amber-300'}">${m.senderIsGm ? '👑 Maître du Jeu' : escapeHtml(m.senderName || 'Moi')}</span>
          <span class="font-mono text-stone-500">${escapeHtml(formatRollTime(m.createdAt))}</span>
        </div>
        <div class="leading-snug">${escapeHtml(m.text)}</div>
      </div>
    `).join('');
    listEl.scrollTop = listEl.scrollHeight;
  }

  function renderRewardsLog() {
    const listEl = document.getElementById('tl-rewards-list');
    const countEl = document.getElementById('tl-rewards-count');
    const list = uiState.rewards || [];
    if (countEl) countEl.textContent = `${list.length}`;
    if (!listEl) return;
    if (list.length === 0) {
      listEl.innerHTML = '<div class="text-[11px] text-stone-500 italic">Aucune récompense distribuée pour le moment.</div>';
      return;
    }
    listEl.innerHTML = list.slice(0, 8).map((rw) => {
      const chips = [];
      if (rw.xp) chips.push(`${rw.xp > 0 ? '+' : ''}${rw.xp} XP`);
      if (rw.honor) chips.push(`${rw.honor > 0 ? '+' : ''}${rw.honor} Hon.`);
      if (rw.glory) chips.push(`${rw.glory > 0 ? '+' : ''}${rw.glory} Glo.`);
      if (rw.status) chips.push(`${rw.status > 0 ? '+' : ''}${rw.status} Stat.`);
      return `
        <div class="p-2 rounded-lg bg-emerald-950/20 border border-emerald-700/40 flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="font-bold text-emerald-300">${escapeHtml(chips.join(' • ') || 'Récompense')}</div>
            <div class="text-[10px] text-stone-300 truncate">${escapeHtml(rw.reason || '')}</div>
          </div>
          <span class="text-[9px] text-stone-400 shrink-0">${escapeHtml((rw.targets || []).join(', ').slice(0, 26))}</span>
        </div>
      `;
    }).join('');
  }

  function renderClues() {
    const listEl = document.getElementById('tl-clues-list');
    if (!listEl) return;
    const auth = window.L5RFirebase?.getState?.();
    const filtered = (uiState.clues || []).filter((c) => uiState.clueFilter === 'all' || c.category === uiState.clueFilter);
    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="p-4 rounded-xl bg-black/40 border border-dashed border-stone-800 text-center text-[11px] text-stone-500 italic">Aucun indice ou faveur enregistré dans cette catégorie.</div>';
      return;
    }
    listEl.innerHTML = filtered.map((c) => {
      const meta = CLUE_CATEGORY_META[c.category] || CLUE_CATEGORY_META.indice;
      const canDelete = Boolean(auth?.isGm || (auth?.user && c.authorUid === auth.user.uid) || !isLiveAuthorized());
      return `
        <article class="p-3 rounded-xl bg-black/45 border border-stone-800 space-y-1">
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0 flex-wrap">
              <span class="px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${meta.cls}">${meta.label}</span>
              <span class="font-imperial font-bold text-xs text-amber-200 truncate">${escapeHtml(c.title)}</span>
            </div>
            ${canDelete ? `<button type="button" data-delete-clue="${escapeHtml(c.id)}" class="text-stone-500 hover:text-red-400 text-xs cursor-pointer shrink-0" title="Supprimer">✕</button>` : ''}
          </div>
          ${c.content ? `<p class="text-[11px] text-stone-300 leading-relaxed whitespace-pre-line">${escapeHtml(c.content)}</p>` : ''}
          <div class="text-[9px] text-stone-500">Ajouté par ${escapeHtml(c.authorName || 'Samouraï')}</div>
        </article>
      `;
    }).join('');
  }

  function renderPartyChest() {
    const kokuEl = document.getElementById('tl-chest-koku');
    const buEl = document.getElementById('tl-chest-bu');
    const zeniEl = document.getElementById('tl-chest-zeni');
    const listEl = document.getElementById('tl-chest-items-list');
    const ch = uiState.chest || { koku: 0, bu: 0, zeni: 0, items: [] };
    if (kokuEl) kokuEl.textContent = String(ch.koku || 0);
    if (buEl) buEl.textContent = String(ch.bu || 0);
    if (zeniEl) zeniEl.textContent = String(ch.zeni || 0);
    if (!listEl) return;

    const items = Array.isArray(ch.items) ? ch.items : [];
    if (items.length === 0) {
      listEl.innerHTML = '<div class="p-3 rounded-xl bg-black/40 border border-dashed border-stone-800 text-center text-[11px] text-stone-500 italic">Le coffre d\'escouade est vide. Ajoutez vos Doigts de Jade, lettres de créance ou reliques.</div>';
      return;
    }
    listEl.innerHTML = items.map((it) => `
      <div class="p-2.5 rounded-xl bg-black/45 border border-stone-800 flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-1.5 py-0.2 rounded bg-emerald-950 border border-emerald-600/50 text-emerald-300 font-mono font-bold text-[10px]">×${escapeHtml(it.qty || 1)}</span>
            <span class="font-imperial font-bold text-amber-200 truncate">${escapeHtml(it.name)}</span>
            <span class="text-[10px] text-stone-400">(${escapeHtml(it.holder || 'Coffre')})</span>
          </div>
          ${it.note ? `<div class="text-[10px] text-stone-400 mt-0.5">${escapeHtml(it.note)}</div>` : ''}
        </div>
        <button type="button" data-delete-chest-item="${escapeHtml(it.id)}" class="text-stone-500 hover:text-red-400 text-xs cursor-pointer shrink-0" title="Retirer l'objet">✕</button>
      </div>
    `).join('');
  }

  async function bindLiveSubscriptions() {
    renderStatusBanner();
    const fb = window.L5RFirebase;
    if (!fb || !isLiveAuthorized()) {
      cleanupSubscriptions();
      renderPublicSkirmish();
      renderPublicParty();
      renderDiceFeed();
      renderNextSessionBanner();
      renderProjection();
      renderWhispers();
      renderRewardsLog();
      renderClues();
      renderPartyChest();
      return;
    }
    if (subscribed) return;
    subscribed = true;

    const [uParty, uSkirmish, uDice, uSess, uProj, uWhisp, uRew, uClues, uChest, uAmb] = await Promise.all([
      fb.subscribePublicParty((partyList) => {
        uiState.party = partyList || [];
        renderPublicParty();
        renderStatusBanner();
      }),
      fb.subscribePublicSkirmish((skirmishSnap) => {
        uiState.skirmish = skirmishSnap;
        renderPublicSkirmish();
        checkMyTurnAlert(skirmishSnap);
      }),
      fb.subscribeDiceFeed((feedList) => {
        uiState.diceFeed = feedList || [];
        renderDiceFeed();
        renderStatusBanner();
      }, 30),
      fb.subscribeNextSession ? fb.subscribeNextSession((sess) => {
        uiState.nextSession = sess;
        renderNextSessionBanner();
      }) : Promise.resolve(() => {}),
      fb.subscribeProjection ? fb.subscribeProjection((proj) => {
        const prevKey = uiState.lastOpenedProjKey;
        uiState.projection = proj;
        renderProjection();
        if (proj && proj.active && prevKey && uiState.lastOpenedProjKey !== prevKey) {
          showAlertToast(`📡 Nouvelle projection du MJ : ${proj.title || 'Illustration'}`, 'purple', true);
        }
      }) : Promise.resolve(() => {}),
      fb.subscribeMyWhispers ? fb.subscribeMyWhispers((msgs) => {
        const list = msgs || [];
        if (uiState.whispersInitialized && list.length > uiState.lastWhisperCount) {
          const latest = list[list.length - 1];
          if (latest && latest.senderIsGm) {
            showAlertToast('✉️ Nouveau billet secret reçu du Maître du Jeu !', 'purple', true);
          }
        }
        uiState.whispersInitialized = true;
        uiState.lastWhisperCount = list.length;
        uiState.whispers = list;
        renderWhispers();
      }) : Promise.resolve(() => {}),
      fb.subscribeRewardsLog ? fb.subscribeRewardsLog((list) => {
        uiState.rewards = list || [];
        renderRewardsLog();
      }, 12) : Promise.resolve(() => {}),
      fb.subscribeClues ? fb.subscribeClues((list) => {
        uiState.clues = list || [];
        renderClues();
      }) : Promise.resolve(() => {}),
      fb.subscribePartyChest ? fb.subscribePartyChest((chest) => {
        uiState.chest = chest || { koku: 0, bu: 0, zeni: 0, items: [] };
        renderPartyChest();
      }) : Promise.resolve(() => {}),
      fb.subscribeAmbience ? fb.subscribeAmbience((amb) => {
        applyLiveAmbience(amb);
        syncAudioAndAlertButtons();
        const sfx = amb?.sfx;
        if (sfx && sfx.id && sfx.id !== uiState.lastSfxId) {
          const isRecent = !sfx.triggeredAt || (Date.now() - (Date.parse(sfx.triggeredAt) || 0)) < 15000;
          uiState.lastSfxId = sfx.id;
          if (isRecent) {
            playLiveSfx(sfx.type);
            const sfxLabels = { gong: '🔔 Le gong résonne dans la salle…', blade: '⚔️ Une lame est dégainée !', thunder: '⚡ Le tonnerre gronde sur Rokugan…' };
            if (sfxLabels[sfx.type]) showAlertToast(sfxLabels[sfx.type], 'amber', false);
          }
        }
      }) : Promise.resolve(() => {})
    ]);
    unsubs.push(uParty, uSkirmish, uDice, uSess, uProj, uWhisp, uRew, uClues, uChest, uAmb);
  }

  function initTableLivePage() {
    if (typeof document === 'undefined') return;
    renderStatusBanner();
    renderPublicSkirmish();
    renderPublicParty();
    renderDiceFeed();
    renderNextSessionBanner();
    renderProjection();
    renderWhispers();
    renderRewardsLog();
    renderClues();
    renderPartyChest();
    syncAudioAndAlertButtons();
    bindLiveSubscriptions();

    document.getElementById('tl-audio-toggle-btn')?.addEventListener('click', () => {
      uiState.audioEnabled = !uiState.audioEnabled;
      if (uiState.audioEnabled) {
        ensureLiveAudioCtx();
        applyLiveAmbience(uiState.ambience);
        playLiveSfx('bell');
      } else {
        stopLiveAmbience();
      }
      syncAudioAndAlertButtons();
    });

    document.getElementById('tl-alerts-toggle-btn')?.addEventListener('click', () => {
      uiState.alertsEnabled = !uiState.alertsEnabled;
      syncAudioAndAlertButtons();
    });

    document.getElementById('tl-alert-toast-close')?.addEventListener('click', () => {
      document.getElementById('tl-alert-toast')?.classList.add('hidden');
    });

    document.getElementById('tl-dice-roll-btn')?.addEventListener('click', () => executeLiveTableRoll());
    document.getElementById('tl-dice-formula')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        executeLiveTableRoll();
      }
    });
    document.querySelectorAll('[data-tl-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.getAttribute('data-tl-preset');
        executeLiveTableRoll(f, `Jet rapide ${f}`);
      });
    });
    document.getElementById('tl-clear-feed-btn')?.addEventListener('click', async () => {
      if (!confirm('Vider l\'historique du fil de dés partagé pour toute la table ?')) return;
      try {
        await window.L5RFirebase?.clearDiceFeed?.();
        uiState.localRolls = [];
        renderDiceFeed();
      } catch (err) {
        alert(err?.message || 'Impossible de vider le fil de dés.');
      }
    });

    // Projection modal close
    const projModal = document.getElementById('tl-projection-modal');
    document.getElementById('tl-proj-modal-close')?.addEventListener('click', () => projModal?.classList.add('hidden'));
    projModal?.addEventListener('click', (e) => { if (e.target === projModal) projModal.classList.add('hidden'); });

    // Billets Secrets (PJ → MJ)
    const sendPlayerWhisper = async () => {
      const inp = document.getElementById('tl-whisper-input');
      const txt = String(inp?.value || '').trim();
      if (!txt) return;
      if (!isLiveAuthorized()) {
        window.L5RFirebase?.openAccountModal?.();
        return;
      }
      try {
        await window.L5RFirebase.sendWhisper(null, txt);
        if (inp) inp.value = '';
      } catch (err) {
        alert(err?.message || 'Impossible d\'envoyer le billet secret.');
      }
    };
    document.getElementById('tl-whisper-send-btn')?.addEventListener('click', sendPlayerWhisper);
    document.getElementById('tl-whisper-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendPlayerWhisper(); }
    });

    // Carnet d'Indices
    document.querySelectorAll('[data-clue-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uiState.clueFilter = btn.getAttribute('data-clue-filter') || 'all';
        document.querySelectorAll('[data-clue-filter]').forEach((b) => {
          b.classList.toggle('bg-amber-600', b === btn);
          b.classList.toggle('text-black', b === btn);
          b.classList.toggle('font-bold', b === btn);
        });
        renderClues();
      });
    });

    document.getElementById('tl-clue-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cat = document.getElementById('tl-clue-cat')?.value || 'indice';
      const titleEl = document.getElementById('tl-clue-title');
      const contentEl = document.getElementById('tl-clue-content');
      const title = String(titleEl?.value || '').trim();
      const content = String(contentEl?.value || '').trim();
      if (!title) return;
      if (isLiveAuthorized() && window.L5RFirebase?.saveClue) {
        try {
          await window.L5RFirebase.saveClue({ category: cat, title, content });
          if (titleEl) titleEl.value = '';
          if (contentEl) contentEl.value = '';
        } catch (err) {
          alert(err?.message || 'Erreur ajout indice.');
        }
      } else {
        uiState.clues.unshift({ id: `loc_cl_${Date.now()}`, category: cat, title, content, authorName: 'Local', createdAt: new Date().toISOString() });
        if (titleEl) titleEl.value = '';
        if (contentEl) contentEl.value = '';
        renderClues();
      }
    });

    // Coffre & Bourse d'Escouade
    document.getElementById('tl-chest-item-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameEl = document.getElementById('tl-item-name');
      const qtyEl = document.getElementById('tl-item-qty');
      const holderEl = document.getElementById('tl-item-holder');
      const noteEl = document.getElementById('tl-item-note');
      const name = String(nameEl?.value || '').trim();
      const qty = Math.max(1, parseInt(qtyEl?.value, 10) || 1);
      const holder = String(holderEl?.value || 'Coffre commun').trim();
      const note = String(noteEl?.value || '').trim();
      if (!name) return;
      if (isLiveAuthorized() && window.L5RFirebase?.savePartyChestItem) {
        try {
          await window.L5RFirebase.savePartyChestItem({ name, qty, holder, note });
          if (nameEl) nameEl.value = '';
          if (qtyEl) qtyEl.value = '1';
          if (noteEl) noteEl.value = '';
        } catch (err) {
          alert(err?.message || 'Erreur ajout objet.');
        }
      } else {
        uiState.chest.items.push({ id: `loc_it_${Date.now()}`, name, qty, holder, note });
        if (nameEl) nameEl.value = '';
        if (qtyEl) qtyEl.value = '1';
        if (noteEl) noteEl.value = '';
        renderPartyChest();
      }
    });

    document.addEventListener('click', (e) => {
      const coinBtn = e.target.closest('[data-coin-delta]');
      if (coinBtn) {
        const [coin, deltaStr] = String(coinBtn.getAttribute('data-coin-delta') || '').split(':');
        const delta = parseInt(deltaStr, 10) || 0;
        if (['koku', 'bu', 'zeni'].includes(coin)) {
          const nextVal = Math.max(0, (parseInt(uiState.chest[coin], 10) || 0) + delta);
          uiState.chest[coin] = nextVal;
          renderPartyChest();
          if (isLiveAuthorized() && window.L5RFirebase?.updatePartyChestCoins) {
            window.L5RFirebase.updatePartyChestCoins({ [coin]: nextVal }).catch(() => {});
          }
        }
        return;
      }
      const delClueBtn = e.target.closest('[data-delete-clue]');
      if (delClueBtn) {
        const id = delClueBtn.getAttribute('data-delete-clue');
        if (isLiveAuthorized() && window.L5RFirebase?.deleteClue) {
          window.L5RFirebase.deleteClue(id).catch(() => {});
        } else {
          uiState.clues = uiState.clues.filter(c => c.id !== id);
          renderClues();
        }
        return;
      }
      const delItemBtn = e.target.closest('[data-delete-chest-item]');
      if (delItemBtn) {
        const id = delItemBtn.getAttribute('data-delete-chest-item');
        if (isLiveAuthorized() && window.L5RFirebase?.deletePartyChestItem) {
          window.L5RFirebase.deletePartyChestItem(id).catch(() => {});
        } else {
          uiState.chest.items = uiState.chest.items.filter(it => it.id !== id);
          renderPartyChest();
        }
      }
    });

    window.addEventListener('l5r-auth-changed', bindLiveSubscriptions);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('DOMContentLoaded', initTableLivePage);
  }

  const api = {
    STANCE_LABELS,
    STATUS_LABELS,
    getWoundToneClasses,
    parseAndRollLiveFormula
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.L5RTableLive = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
