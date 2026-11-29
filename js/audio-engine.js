/**
 * js/audio-engine.js
 * Moteur Audio Partagé — Les Chroniques de Rokugan (L5R 4e Édition)
 * 1. Lecteur YouTube IFrame API (presets d'ambiances japonaises L5R + lien personnalisé)
 * 2. Bruitages Cinéma Haute Fidélité (Web Audio + Réverbération à convolution réelle)
 * Utilisé par l'Écran du MJ (diffusion) et La Table Live (réception synchronisée).
 */
(function (globalScope) {
  'use strict';

  const YOUTUBE_PRESETS = [
    {
      id: 'court',
      videoId: 't0EGh-GcuWE',
      icon: '🏯',
      label: 'Cour Impériale',
      subtitle: 'Koto & Shakuhachi (1h)',
      tone: 'amber'
    },
    {
      id: 'battle',
      videoId: 'K8rqwQ6EFgQ',
      icon: '⚔️',
      label: 'Bataille Taiko',
      subtitle: 'Tambours de guerre samouraï',
      tone: 'red'
    },
    {
      id: 'rain',
      videoId: 'YJ1A1KPZNx8',
      icon: '🌧️',
      label: 'Pluie sur le Temple',
      subtitle: 'Jardin zen & pluie douce (1h)',
      tone: 'sky'
    },
    {
      id: 'hearth',
      videoId: 'UAmV474Ku04',
      icon: '🔥',
      label: 'Auberge & Brasero',
      subtitle: 'Pluie nocturne & feu de bois (1h)',
      tone: 'orange'
    },
    {
      id: 'shadowlands',
      videoId: 'lH-8U217eu0',
      icon: '👹',
      label: 'Outremonde / Maho',
      subtitle: 'Horreur japonaise & Gashadokuro',
      tone: 'purple'
    },
    {
      id: 'forest',
      videoId: 'qtaabw7-5jY',
      icon: '🎋',
      label: 'Forêt Hantée',
      subtitle: 'Brume, bambous & Yôkai',
      tone: 'emerald'
    }
  ];

  const SFX_CATALOG = [
    { id: 'gong', icon: '🔔', label: 'Gong', toast: '🔔 Le grand gong impérial résonne…', cls: 'bg-amber-950/55 hover:bg-amber-900/75 border-amber-500/45 text-amber-200' },
    { id: 'blade', icon: '⚔️', label: 'Katana', toast: '⚔️ Une lame d\'acier est dégainée !', cls: 'bg-sky-950/55 hover:bg-sky-900/75 border-sky-500/45 text-sky-200' },
    { id: 'thunder', icon: '⚡', label: 'Orage', toast: '⚡ La foudre déchire le ciel de Rokugan…', cls: 'bg-purple-950/55 hover:bg-purple-900/75 border-purple-500/45 text-purple-200' },
    { id: 'taiko', icon: '🥁', label: 'Taiko', toast: '🥁 Un coup d\'Odaiko ébranle le champ de bataille !', cls: 'bg-red-950/55 hover:bg-red-900/75 border-red-500/45 text-red-200' }
  ];

  /**
   * Extrait un identifiant vidéo YouTube (11 caractères) depuis n'importe quel format d'URL ou ID brut.
   */
  function extractYouTubeVideoId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;

    const patterns = [
      /[?&]v=([a-zA-Z0-9_-]{11})/,
      /youtu\.be\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/(?:embed|live|shorts|v)\/([a-zA-Z0-9_-]{11})/
    ];
    for (const rx of patterns) {
      const m = raw.match(rx);
      if (m && m[1]) return m[1];
    }
    return '';
  }

  function findPresetByIdOrVideo(idOrVideo) {
    const key = String(idOrVideo || '').trim();
    if (!key) return null;
    return YOUTUBE_PRESETS.find((p) => p.id === key || p.videoId === key) || null;
  }

  // ===========================================================================
  // 1. MOTEUR SFX CINÉMA HAUTE FIDÉLITÉ (WEB AUDIO + RÉVERB CONVOLUTION)
  // ===========================================================================
  let sfxCtx = null;
  let reverbNode = null;

  function ensureAudioContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sfxCtx) {
      sfxCtx = new AudioCtx();
    }
    if (sfxCtx.state === 'suspended') {
      sfxCtx.resume().catch(() => {});
    }
    return sfxCtx;
  }

  function getReverbConvolver(ctx) {
    if (reverbNode) return reverbNode;
    const rate = ctx.sampleRate;
    const duration = 2.6;
    const length = Math.floor(rate * duration);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const decay = Math.pow(1 - t, 2.8);
        const white = (Math.random() * 2 - 1) * decay;
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp;
      }
    }
    reverbNode = ctx.createConvolver();
    reverbNode.buffer = impulse;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.55;
    reverbNode.connect(wetGain);
    wetGain.connect(ctx.destination);
    return reverbNode;
  }

  function connectDryWet(ctx, node, masterGain, wetAmount = 0.5) {
    node.connect(masterGain);
    if (wetAmount > 0) {
      const send = ctx.createGain();
      send.gain.value = wetAmount;
      node.connect(send);
      send.connect(getReverbConvolver(ctx));
    }
  }

  function playSfx(type, volumePct = 65) {
    const ctx = ensureAudioContext();
    if (!ctx) return false;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    const vol = Math.max(0.08, Math.min(1, (Number(volumePct) || 65) / 100)) * 0.75;
    master.gain.value = vol;
    master.connect(ctx.destination);

    if (type === 'gong') {
      // Frappe de maillet feutré
      const strikeLen = Math.floor(ctx.sampleRate * 0.12);
      const strikeBuf = ctx.createBuffer(1, strikeLen, ctx.sampleRate);
      const sd = strikeBuf.getChannelData(0);
      for (let i = 0; i < strikeLen; i++) {
        sd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.025));
      }
      const strikeSrc = ctx.createBufferSource();
      strikeSrc.buffer = strikeBuf;
      const strikeFilter = ctx.createBiquadFilter();
      strikeFilter.type = 'lowpass';
      strikeFilter.frequency.value = 220;
      const strikeGain = ctx.createGain();
      strikeGain.gain.setValueAtTime(1.1, now);
      strikeSrc.connect(strikeFilter);
      strikeFilter.connect(strikeGain);
      connectDryWet(ctx, strikeGain, master, 0.4);
      strikeSrc.start(now);

      // Partiels inharmoniques de bronze (vrai gong de temple)
      const baseFreq = 92;
      const partials = [
        { r: 1.0, amp: 0.55, dur: 4.4 },
        { r: 1.503, amp: 0.38, dur: 3.8 },
        { r: 2.012, amp: 0.28, dur: 3.2 },
        { r: 2.418, amp: 0.22, dur: 2.7 },
        { r: 2.985, amp: 0.16, dur: 2.3 },
        { r: 3.64, amp: 0.11, dur: 1.9 },
        { r: 4.21, amp: 0.07, dur: 1.5 },
        { r: 5.14, amp: 0.04, dur: 1.1 }
      ];
      partials.forEach((p, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = idx < 2 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(baseFreq * p.r, now);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * p.r * 0.985, now + p.dur);
        // Légère montée en résonance typique du gong
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(p.amp, now + 0.03 + idx * 0.015);
        g.gain.exponentialRampToValueAtTime(0.0008, now + p.dur);
        osc.connect(g);
        connectDryWet(ctx, g, master, 0.65);
        osc.start(now);
        osc.stop(now + p.dur + 0.05);
      });
      return true;
    }

    if (type === 'blade') {
      // 1. Frottement métallique dans le fourreau (Saya)
      const len = Math.floor(ctx.sampleRate * 0.34);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.sin((i / len) * Math.PI);
        d[i] = (Math.random() * 2 - 1) * env;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 6.5;
      bp.frequency.setValueAtTime(1100, now);
      bp.frequency.exponentialRampToValueAtTime(4800, now + 0.22);
      bp.frequency.exponentialRampToValueAtTime(2400, now + 0.34);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.45, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      noise.connect(bp);
      bp.connect(ng);
      connectDryWet(ctx, ng, master, 0.35);
      noise.start(now);

      // 2. Résonance cristalline d'acier forgé ("shing")
      const steelFreqs = [2480, 3920, 5210, 6840];
      steelFreqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f * 0.96, now + 0.04);
        osc.frequency.exponentialRampToValueAtTime(f * 1.02, now + 0.14);
        osc.frequency.exponentialRampToValueAtTime(f * 0.99, now + 0.65);
        g.gain.setValueAtTime(0.001, now + 0.04);
        g.gain.linearRampToValueAtTime(0.16 / (idx + 1), now + 0.09);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.72 - idx * 0.08);
        osc.connect(g);
        connectDryWet(ctx, g, master, 0.55);
        osc.start(now + 0.04);
        osc.stop(now + 0.75);
      });
      return true;
    }

    if (type === 'thunder') {
      // 1. Craquement sec de l'éclair
      const crackLen = Math.floor(ctx.sampleRate * 0.16);
      const crackBuf = ctx.createBuffer(1, crackLen, ctx.sampleRate);
      const cd = crackBuf.getChannelData(0);
      for (let i = 0; i < crackLen; i++) {
        cd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.032));
      }
      const crack = ctx.createBufferSource();
      crack.buffer = crackBuf;
      const crackHp = ctx.createBiquadFilter();
      crackHp.type = 'bandpass';
      crackHp.frequency.value = 1400;
      crackHp.Q.value = 0.7;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.75, now);
      crack.connect(crackHp);
      crackHp.connect(cg);
      connectDryWet(ctx, cg, master, 0.5);
      crack.start(now);

      // 2. Grondement profond avec double écho de montagne
      const rumLen = Math.floor(ctx.sampleRate * 3.4);
      const rumBuf = ctx.createBuffer(1, rumLen, ctx.sampleRate);
      const rd = rumBuf.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      for (let i = 0; i < rumLen; i++) {
        const t = i / ctx.sampleRate;
        const w = Math.random() * 2 - 1;
        b0 = 0.96 * b0 + 0.04 * w;
        b1 = 0.92 * b1 + 0.08 * b0;
        const wave1 = Math.exp(-t / 1.05);
        const wave2 = 0.55 * Math.exp(-Math.pow((t - 0.85) / 0.55, 2));
        const wave3 = 0.35 * Math.exp(-Math.pow((t - 1.65) / 0.65, 2));
        rd[i] = b1 * 7.5 * (wave1 + wave2 + wave3);
      }
      const rumble = ctx.createBufferSource();
      rumble.buffer = rumBuf;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(260, now);
      lp.frequency.exponentialRampToValueAtTime(85, now + 3.2);
      const rg = ctx.createGain();
      rg.gain.setValueAtTime(1.15, now);
      rg.gain.exponentialRampToValueAtTime(0.001, now + 3.4);
      rumble.connect(lp);
      lp.connect(rg);
      connectDryWet(ctx, rg, master, 0.75);
      rumble.start(now + 0.02);
      return true;
    }

    if (type === 'taiko') {
      // Frappe de grand Odaiko (peau + résonance de fût + clic de bachi)
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, now);
      osc.frequency.exponentialRampToValueAtTime(56, now + 0.09);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.85);
      g.gain.setValueAtTime(1.0, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.92);
      osc.connect(g);
      connectDryWet(ctx, g, master, 0.55);
      osc.start(now);
      osc.stop(now + 0.95);

      // Harmonique de peau tendue
      const over = ctx.createOscillator();
      const og = ctx.createGain();
      over.type = 'triangle';
      over.frequency.setValueAtTime(240, now);
      over.frequency.exponentialRampToValueAtTime(108, now + 0.16);
      og.gain.setValueAtTime(0.35, now);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      over.connect(og);
      connectDryWet(ctx, og, master, 0.45);
      over.start(now);
      over.stop(now + 0.3);

      // Impact de baguette en bois (Bachi)
      const clickLen = Math.floor(ctx.sampleRate * 0.03);
      const clickBuf = ctx.createBuffer(1, clickLen, ctx.sampleRate);
      const cld = clickBuf.getChannelData(0);
      for (let i = 0; i < clickLen; i++) {
        cld[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.006));
      }
      const click = ctx.createBufferSource();
      click.buffer = clickBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 950;
      bp.Q.value = 1.8;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.7, now);
      click.connect(bp);
      bp.connect(cg);
      connectDryWet(ctx, cg, master, 0.25);
      click.start(now);
      return true;
    }

    if (type === 'bell') {
      // Clochette de temple / Furin (2 notes pentatoniques Mi5 -> Si5 + harmonique cristalline)
      const notes = [
        { f: 659.25, t: 0, dur: 1.4 },
        { f: 987.77, t: 0.11, dur: 1.7 }
      ];
      notes.forEach((n) => {
        [1, 2.756].forEach((ratio, idx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.f * ratio, now + n.t);
          g.gain.setValueAtTime(idx === 0 ? 0.28 : 0.07, now + n.t);
          g.gain.exponentialRampToValueAtTime(0.0008, now + n.t + (idx === 0 ? n.dur : n.dur * 0.45));
          osc.connect(g);
          connectDryWet(ctx, g, master, 0.6);
          osc.start(now + n.t);
          osc.stop(now + n.t + n.dur + 0.05);
        });
      });
      return true;
    }

    return false;
  }

  // ===========================================================================
  // 2. CONTRÔLEUR YOUTUBE IFRAME API (SYNCHRONISABLE MJ ↔ TABLE LIVE)
  // ===========================================================================
  let ytApiPromise = null;

  function loadYouTubeIframeApi() {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    if (window.YT && typeof window.YT.Player === 'function') {
      return Promise.resolve(window.YT);
    }
    if (ytApiPromise) return ytApiPromise;

    ytApiPromise = new Promise((resolve) => {
      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === 'function') {
          try { prevReady(); } catch (_) {}
        }
        resolve(window.YT);
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.async = true;
        tag.onerror = () => resolve(null);
        document.head.appendChild(tag);
      }
      setTimeout(() => {
        if (window.YT && typeof window.YT.Player === 'function') resolve(window.YT);
      }, 6000);
    });
    return ytApiPromise;
  }

  function createYouTubeController(containerId, options = {}) {
    let player = null;
    let ready = false;
    let currentVideoId = '';
    let currentVolume = Math.max(0, Math.min(100, Number(options.volume) || 45));
    let wantPlaying = false;
    let pendingAction = null;

    async function ensurePlayer(initialVideoId) {
      if (player) return player;
      const YT = await loadYouTubeIframeApi();
      const hostEl = document.getElementById(containerId);
      if (!YT || !hostEl) return null;

      return new Promise((resolve) => {
        try {
          player = new YT.Player(containerId, {
            height: options.height || '135',
            width: options.width || '100%',
            videoId: initialVideoId || YOUTUBE_PRESETS[0].videoId,
            playerVars: {
              autoplay: 0,
              controls: options.controls === false ? 0 : 1,
              rel: 0,
              modestbranding: 1,
              playsinline: 1,
              loop: 1,
              playlist: initialVideoId || YOUTUBE_PRESETS[0].videoId
            },
            events: {
              onReady: (ev) => {
                ready = true;
                try { ev.target.setVolume(currentVolume); } catch (_) {}
                if (typeof pendingAction === 'function') {
                  const fn = pendingAction;
                  pendingAction = null;
                  fn();
                }
                resolve(player);
              },
              onStateChange: (ev) => {
                // Boucle automatique si la vidéo se termine
                if (window.YT && ev.data === window.YT.PlayerState.ENDED && wantPlaying && currentVideoId) {
                  try {
                    ev.target.seekTo(0, true);
                    ev.target.playVideo();
                  } catch (_) {}
                }
                if (typeof options.onStateChange === 'function') {
                  options.onStateChange(ev.data);
                }
              },
              onError: (ev) => {
                if (typeof options.onError === 'function') {
                  options.onError(ev.data);
                }
              }
            }
          });
        } catch (_) {
          resolve(null);
        }
      });
    }

    async function play(videoId, volume = currentVolume) {
      const vid = extractYouTubeVideoId(videoId);
      if (!vid) return false;
      currentVolume = Math.max(0, Math.min(100, Number(volume) || 0));
      wantPlaying = true;

      const exec = () => {
        if (!player || !ready) return;
        try {
          player.setVolume(currentVolume);
          if (currentVideoId !== vid) {
            currentVideoId = vid;
            player.loadVideoById({ videoId: vid });
          } else {
            player.playVideo();
          }
        } catch (_) {}
      };

      if (!player) {
        pendingAction = exec;
        currentVideoId = vid;
        await ensurePlayer(vid);
        if (ready && pendingAction) {
          const fn = pendingAction;
          pendingAction = null;
          fn();
        }
      } else if (!ready) {
        pendingAction = exec;
      } else {
        exec();
      }
      return true;
    }

    function pause() {
      wantPlaying = false;
      if (player && ready) {
        try { player.pauseVideo(); } catch (_) {}
      }
    }

    function stop() {
      wantPlaying = false;
      currentVideoId = '';
      if (player && ready) {
        try { player.stopVideo(); } catch (_) {}
      }
    }

    function setVolume(vol) {
      currentVolume = Math.max(0, Math.min(100, Number(vol) || 0));
      if (player && ready) {
        try { player.setVolume(currentVolume); } catch (_) {}
      }
    }

    return {
      play,
      pause,
      stop,
      setVolume,
      getVideoId: () => currentVideoId,
      isPlaying: () => wantPlaying
    };
  }

  const api = {
    YOUTUBE_PRESETS,
    SFX_CATALOG,
    extractYouTubeVideoId,
    findPresetByIdOrVideo,
    playSfx,
    createYouTubeController
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.L5RAudioEngine = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
