/**
 * js/firebase-service.js
 * Socle Firebase Auth (Google + Email/Mot de passe), Rôle MJ, Membres de la Table & Dojo Cloud
 * pour Les Chroniques de Rokugan (L5R 4e Édition).
 * 100 % Vanilla JS (SDK Firebase v11 ESM chargé à la demande via CDN officiel).
 * Mode Invité / Hors-Ligne (localStorage) intégralement préservé.
 */
(function (globalScope) {
  'use strict';

  const FIREBASE_SDK_VERSION = '11.6.1';
  const DOJO_STORAGE_KEY = 'l5r_dojo_characters_v4';
  const LEGACY_DOJO_KEY = 'l5r_saved_characters';

  // ===========================================================================
  // 1. FONCTIONS PURES & TESTABLES (NODE.JS + NAVIGATEUR)
  // ===========================================================================
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeFirebaseKey(raw) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/[.#$\[\]\/\s]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return cleaned || `samurai_${Date.now()}`;
  }

  function stripUndefinedDeep(value) {
    if (value === undefined) return undefined;
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value
        .map((item) => stripUndefinedDeep(item))
        .filter((item) => item !== undefined);
    }
    const out = {};
    Object.keys(value).forEach((key) => {
      const cleaned = stripUndefinedDeep(value[key]);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    });
    return out;
  }

  function isGmUser(user, gmEmail, gmUid = null) {
    if (!user || typeof user !== 'object') return false;
    if (gmUid && user.uid && String(user.uid) === String(gmUid)) return true;
    const expected = String(gmEmail || '').trim().toLowerCase();
    const actual = String(user.email || '').trim().toLowerCase();
    if (!expected || !actual) return false;
    return actual === expected && user.emailVerified !== false;
  }

  function computeNarrativeWoundLabel(wounds = 0, earthRing = 2) {
    const w = Math.max(0, parseInt(wounds, 10) || 0);
    const e = Math.max(1, parseInt(earthRing, 10) || 2);
    if (w === 0) return 'Indemne';
    if (w <= e * 5) return 'Éraflé';
    if (w <= e * 9) return 'Blessé';
    if (w <= e * 13) return 'Gravement blessé';
    if (w <= e * 17) return 'Critique';
    return 'Hors de combat';
  }

  /**
   * Construit une carte résumé publique (sans spoilers : pas de Désavantages, Souillure, XP ni Notes secrètes)
   * visible par les autres PJs approuvés de la table.
   */
  function buildPublicPartySummary(charData, ownerUid) {
    const c = charData || {};
    const traits = c.traits || {};
    const sta = parseInt(traits.stamina ?? traits.sta, 10) || 2;
    const wil = parseInt(traits.willpower ?? traits.wil, 10) || 2;
    const earthRing = Math.min(sta, wil);
    const wounds = parseInt(c.sessionState?.wounds ?? c.wounds, 10) || 0;

    return stripUndefinedDeep({
      id: sanitizeFirebaseKey(c.id || c.name),
      ownerUid: String(ownerUid || ''),
      name: String(c.name || 'Samouraï').trim(),
      clan: String(c.clan || ''),
      clanLabel: String(c.clanLabel || c.clan || ''),
      family: String(c.family || ''),
      school: String(c.schoolLabel || c.school || ''),
      rank: parseInt(c.insightRank ?? c.rank, 10) || 1,
      honor: Number(c.honor ?? 4.5) || 4.5,
      woundStatus: computeNarrativeWoundLabel(wounds, earthRing),
      updatedAt: c.updatedAt || new Date().toISOString()
    });
  }

  /**
   * Construit l'entrée complète du Roster Campagne accessible par le MJ (et le PJ propriétaire).
   */
  function buildCampaignRosterEntry(charData, ownerUid, ownerName = '') {
    const c = stripUndefinedDeep(charData || {});
    const safeId = sanitizeFirebaseKey(c.id || c.name);
    const voidMax = parseInt(c.voidRing ?? c.voidMax ?? c.traits?.voi, 10) || 2;
    const voidSpent = parseInt(c.sessionState?.voidSpent, 10) || 0;

    return stripUndefinedDeep({
      ...c,
      id: safeId,
      ownerUid: String(ownerUid || ''),
      ownerName: String(ownerName || ''),
      isCampaignActive: true,
      liveState: {
        wounds: Math.max(0, parseInt(c.sessionState?.wounds ?? c.wounds, 10) || 0),
        voidCurrent: Math.max(0, voidMax - voidSpent),
        voidMax,
        honor: Number(c.honor ?? 4.5) || 4.5,
        glory: Number(c.glory ?? 1.0) || 1.0,
        status: Number(c.status ?? 1.0) || 1.0,
        taint: Number(c.sessionState?.taint ?? c.taint ?? 0) || 0,
        spellsSpent: c.sessionState?.spellsSpent || { air: 0, terre: 0, feu: 0, eau: 0, vide: 0 }
      },
      updatedAt: c.updatedAt || new Date().toISOString()
    });
  }

  /**
   * Fusionne le Dojo local (tableau) et le Dojo Cloud (objet map ou tableau) sans jamais perdre de fiche.
   * Pour un même id, conserve la version avec le timestamp `updatedAt` le plus récent.
   */
  function mergeLocalAndCloudCharacters(localList, cloudMapOrList) {
    const byId = new Map();

    const addEntry = (item, source) => {
      if (!item || typeof item !== 'object' || !item.name) return;
      const key = sanitizeFirebaseKey(item.id || item.name);
      const normalized = {
        ...item,
        id: item.id || key,
        cloudSynced: source === 'cloud' ? true : Boolean(item.cloudSynced)
      };
      const prev = byId.get(key);
      if (!prev) {
        byId.set(key, normalized);
        return;
      }
      const prevTs = Date.parse(prev.updatedAt || '') || 0;
      const nextTs = Date.parse(normalized.updatedAt || '') || 0;
      if (nextTs >= prevTs) {
        byId.set(key, {
          ...normalized,
          cloudSynced: Boolean(prev.cloudSynced || normalized.cloudSynced)
        });
      } else {
        byId.set(key, {
          ...prev,
          cloudSynced: Boolean(prev.cloudSynced || normalized.cloudSynced)
        });
      }
    };

    (Array.isArray(localList) ? localList : []).forEach((c) => addEntry(c, 'local'));
    const cloudEntries = Array.isArray(cloudMapOrList)
      ? cloudMapOrList
      : (cloudMapOrList && typeof cloudMapOrList === 'object' ? Object.values(cloudMapOrList) : []);
    cloudEntries.forEach((c) => addEntry(c, 'cloud'));

    return Array.from(byId.values()).sort((a, b) => {
      const ta = Date.parse(a.updatedAt || '') || 0;
      const tb = Date.parse(b.updatedAt || '') || 0;
      return tb - ta;
    });
  }

  function computeCloudSyncBadgeState(authState) {
    const s = authState || {};
    if (!s.user) {
      return {
        label: 'Connexion',
        shortLabel: 'Connexion',
        icon: '👤',
        tone: 'guest',
        isGm: false,
        isApproved: false,
        isPending: false
      };
    }
    const firstName = String(s.user.displayName || s.user.email || 'Samouraï')
      .split(/[\s@]/)[0]
      .slice(0, 14);
    if (s.isGm) {
      return {
        label: `MJ • ${firstName}`,
        shortLabel: 'MJ',
        icon: '👑',
        tone: 'gm',
        isGm: true,
        isApproved: true,
        isPending: false
      };
    }
    if (s.memberStatus === 'approved') {
      return {
        label: `${firstName} • Table`,
        shortLabel: firstName,
        icon: '☁️',
        tone: 'approved',
        isGm: false,
        isApproved: true,
        isPending: false
      };
    }
    if (s.memberStatus === 'pending') {
      return {
        label: `${firstName} (En attente)`,
        shortLabel: firstName,
        icon: '⏳',
        tone: 'pending',
        isGm: false,
        isApproved: false,
        isPending: true
      };
    }
    return {
      label: `${firstName} • Dojo`,
      shortLabel: firstName,
      icon: '☁️',
      tone: 'private',
      isGm: false,
      isApproved: false,
      isPending: false
    };
  }

  function formatFirebaseAuthError(err) {
    const code = String(err?.code || '');
    const map = {
      'auth/popup-closed-by-user': 'Fenêtre de connexion fermée avant validation.',
      'auth/popup-blocked': 'Popup bloquée par le navigateur : autorisez les popups pour ce site.',
      'auth/unauthorized-domain': 'Domaine non autorisé dans Firebase Auth (ajoutez ce domaine dans Console Firebase → Authentication → Domaines autorisés).',
      'auth/invalid-email': 'Adresse e-mail invalide.',
      'auth/invalid-credential': 'Identifiants incorrects (e-mail ou mot de passe).',
      'auth/wrong-password': 'Mot de passe incorrect.',
      'auth/user-not-found': 'Aucun compte trouvé avec cette adresse e-mail.',
      'auth/email-already-in-use': 'Cette adresse e-mail possède déjà un compte.',
      'auth/weak-password': 'Le mot de passe doit contenir au moins 6 caractères.',
      'auth/operation-not-allowed': 'Ce fournisseur de connexion n\'est pas encore activé dans votre Console Firebase (Authentication → Sign-in method).'
    };
    return map[code] || (err?.message || 'Erreur de connexion Firebase.');
  }

  /**
   * Convertit la map RTDB `/campaign/doodle2027` en liste normalisée de participations.
   */
  function normalizeDoodleCloudEntries(cloudMap) {
    if (!cloudMap || typeof cloudMap !== 'object') return [];
    const out = [];
    Object.keys(cloudMap).forEach((key) => {
      const item = cloudMap[key];
      if (!item || typeof item !== 'object') return;
      const name = String(item.name || '').trim();
      if (!name) return;
      const rawVotes = (item.votes && typeof item.votes === 'object') ? item.votes : {};
      const cleanVotes = {};
      Object.keys(rawVotes).forEach((slotId) => {
        const v = String(rawVotes[slotId] || '');
        if (v === 'yes' || v === 'maybe' || v === 'no') cleanVotes[slotId] = v;
      });
      out.push({
        id: String(item.id || key),
        cloudKey: key,
        uid: String(item.uid || key),
        name,
        clan: String(item.clan || 'crabe'),
        note: String(item.note || '').trim().slice(0, 200),
        votes: cleanVotes,
        updatedAt: item.updatedAt || new Date().toISOString(),
        fromCloud: true
      });
    });
    return out.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  /**
   * Fusionne les réponses locales du Doodle avec les entrées temps réel Firebase.
   * Les entrées Cloud font foi pour un même joueur (nom normalisé), sans perdre les fiches uniquement locales.
   */
  function mergeDoodleResponses(localList, cloudMap) {
    const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const byNorm = new Map();

    (Array.isArray(localList) ? localList : []).forEach((r) => {
      if (!r || !String(r.name || '').trim()) return;
      const k = fold(r.name);
      byNorm.set(k, { ...r, fromCloud: Boolean(r.fromCloud) });
    });

    normalizeDoodleCloudEntries(cloudMap).forEach((cloudItem) => {
      const k = fold(cloudItem.name);
      byNorm.set(k, cloudItem);
    });

    return Array.from(byNorm.values()).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  /**
   * Applique un patch `liveState` (issu de l'Écran MJ ou d'un autre appareil) sur une fiche Forge sans perte.
   */
  function applyLiveStateToCharacter(charData, liveState) {
    const c = charData && typeof charData === 'object' ? { ...charData } : {};
    const ls = liveState && typeof liveState === 'object' ? liveState : {};
    const prevSession = (c.sessionState && typeof c.sessionState === 'object') ? { ...c.sessionState } : {};
    const voidMax = Math.max(1, parseInt(ls.voidMax ?? c.voidRing ?? c.traits?.voi, 10) || 2);

    const nextSession = {
      ...prevSession,
      wounds: ls.wounds !== undefined ? Math.max(0, parseInt(ls.wounds, 10) || 0) : (parseInt(prevSession.wounds, 10) || 0),
      voidSpent: ls.voidCurrent !== undefined
        ? Math.max(0, Math.min(voidMax, voidMax - (parseInt(ls.voidCurrent, 10) || 0)))
        : (parseInt(prevSession.voidSpent, 10) || 0),
      taint: ls.taint !== undefined
        ? Math.max(0, Math.min(10, Math.round((Number(ls.taint) || 0) * 10) / 10))
        : (Number(prevSession.taint) || 0),
      spellsSpent: (ls.spellsSpent && typeof ls.spellsSpent === 'object')
        ? {
            air: Math.max(0, parseInt(ls.spellsSpent.air, 10) || 0),
            terre: Math.max(0, parseInt(ls.spellsSpent.terre, 10) || 0),
            feu: Math.max(0, parseInt(ls.spellsSpent.feu, 10) || 0),
            eau: Math.max(0, parseInt(ls.spellsSpent.eau, 10) || 0),
            vide: Math.max(0, parseInt(ls.spellsSpent.vide, 10) || 0)
          }
        : (prevSession.spellsSpent || { air: 0, terre: 0, feu: 0, eau: 0, vide: 0 })
    };

    const next = {
      ...c,
      sessionState: nextSession
    };
    if (ls.honor !== undefined) next.honor = Math.max(0, Math.min(10, Math.round((Number(ls.honor) || 0) * 10) / 10));
    if (ls.glory !== undefined) next.glory = Math.max(0, Math.min(10, Math.round((Number(ls.glory) || 0) * 10) / 10));
    if (ls.status !== undefined) next.status = Math.max(0, Math.min(10, Math.round((Number(ls.status) || 0) * 10) / 10));
    if (ls.taint !== undefined) next.taint = nextSession.taint;
    return next;
  }

  /**
   * Construit une vue publique sans spoilers d'une escarmouche pour les PJs (ordre d'initiative + état narratif).
   * Masque les PV exacts ennemis, les ND/stats cachés et les notes privées du MJ.
   */
  function buildSkirmishPublicSnapshot(combatState) {
    const cs = combatState && typeof combatState === 'object' ? combatState : {};
    const list = Array.isArray(cs.combatants) ? cs.combatants : [];
    return stripUndefinedDeep({
      round: Math.max(1, parseInt(cs.round, 10) || 1),
      activeIndex: Math.max(0, parseInt(cs.activeIndex, 10) || 0),
      active: list.length > 0,
      updatedAt: new Date().toISOString(),
      combatants: list.map((c) => ({
        id: String(c.id || ''),
        pcId: c.pcId ? String(c.pcId) : null,
        type: c.type === 'pc' ? 'pc' : 'enemy',
        name: String(c.name || 'Combattant'),
        initiative: Number(c.initiative) || 0,
        stance: String(c.stance || 'attaque'),
        statuses: Array.isArray(c.statuses) ? [...c.statuses] : [],
        woundLabel: computeNarrativeWoundLabel(c.wounds || 0, c.earth || 2)
      }))
    });
  }

  /**
   * Fusionne le Roster Cloud `/campaign/roster` dans la liste des PJs de l'Écran MJ
   * tout en préservant les réglages locaux de séance (initiative, participation escarmouche, notes privées MJ).
   */
  function mergeCloudRosterIntoGmPcs(existingPcs, cloudRosterMap, normalizerFn) {
    const base = Array.isArray(existingPcs) ? existingPcs.map((p) => ({ ...p })) : [];
    if (!cloudRosterMap || typeof cloudRosterMap !== 'object' || typeof normalizerFn !== 'function') {
      return base;
    }

    const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const entries = Object.keys(cloudRosterMap).map((key) => ({
      cloudRosterId: key,
      raw: cloudRosterMap[key]
    })).filter((e) => e.raw && typeof e.raw === 'object' && e.raw.name);

    entries.forEach(({ cloudRosterId, raw }) => {
      const ls = raw.liveState && typeof raw.liveState === 'object' ? raw.liveState : {};
      const hydratedRaw = {
        ...raw,
        wounds: ls.wounds !== undefined ? ls.wounds : (raw.sessionState?.wounds ?? raw.wounds ?? 0),
        voidPoints: ls.voidCurrent !== undefined ? ls.voidCurrent : raw.voidPoints,
        honor: ls.honor !== undefined ? ls.honor : raw.honor,
        glory: ls.glory !== undefined ? ls.glory : raw.glory,
        status: ls.status !== undefined ? ls.status : raw.status,
        taint: ls.taint !== undefined ? ls.taint : (raw.sessionState?.taint ?? raw.taint ?? 0)
      };
      const normalized = normalizerFn(hydratedRaw);
      normalized.cloudRosterId = cloudRosterId;
      normalized.ownerUid = String(raw.ownerUid || '');
      normalized.ownerName = String(raw.ownerName || '');
      normalized.isCloudSynced = true;
      normalized.liveSpellsSpent = ls.spellsSpent || raw.sessionState?.spellsSpent || null;

      const idx = base.findIndex((p) =>
        (p.cloudRosterId && p.cloudRosterId === cloudRosterId)
        || fold(p.name) === fold(normalized.name)
      );

      if (idx >= 0) {
        const prev = base[idx];
        base[idx] = {
          ...normalized,
          id: prev.id,
          lastInit: prev.lastInit,
          includedInSkirmish: prev.includedInSkirmish !== undefined ? prev.includedInSkirmish : true,
          gmNotes: prev.gmNotes || normalized.gmNotes || ''
        };
      } else {
        base.push(normalized);
      }
    });

    return base;
  }

  /**
   * Normalise un jet Roll & Keep pour le fil partagé `/campaign/diceFeed`.
   */
  function buildDiceFeedEntry(rollInput, userContext = {}) {
    const r = rollInput && typeof rollInput === 'object' ? rollInput : {};
    const u = userContext && typeof userContext === 'object' ? userContext : {};
    const kept = Array.isArray(r.keptRolls)
      ? r.keptRolls.map(String)
      : (Array.isArray(r.kept) ? r.kept.map(d => (d && typeof d === 'object' ? `${d.value}${d.exploded ? '*' : ''}` : String(d))) : []);
    const dropped = Array.isArray(r.droppedRolls)
      ? r.droppedRolls.map(String)
      : (Array.isArray(r.dropped) ? r.dropped.map(d => (d && typeof d === 'object' ? `${d.value}${d.exploded ? '*' : ''}` : String(d))) : []);

    const authorName = String(r.authorName || u.displayName || (u.isGm ? 'Maître du Jeu' : 'Samouraï')).trim().slice(0, 48);
    return stripUndefinedDeep({
      uid: String(r.uid || u.uid || ''),
      authorName,
      characterName: String(r.characterName || '').trim().slice(0, 60) || undefined,
      isGm: Boolean(r.isGm !== undefined ? r.isGm : u.isGm),
      label: String(r.label || `Jet ${r.formula || ''}`).trim().slice(0, 90),
      formula: String(r.formula || '').trim().slice(0, 24),
      total: Number(r.total) || 0,
      keptRolls: kept,
      droppedRolls: dropped,
      penalty: Math.max(0, parseInt(r.penalty, 10) || 0),
      aug: Math.max(0, parseInt(r.aug, 10) || 0),
      source: String(r.source || 'table-live'),
      createdAt: r.createdAt || new Date().toISOString()
    });
  }

  /**
   * Convertit la map RTDB `/campaign/diceFeed` en liste triée du plus récent au plus ancien.
   */
  function formatDiceFeedList(feedMap, limit = 30) {
    if (!feedMap || typeof feedMap !== 'object') return [];
    const maxItems = Math.max(1, parseInt(limit, 10) || 30);
    return Object.keys(feedMap)
      .map((id) => {
        const item = feedMap[id];
        if (!item || typeof item !== 'object') return null;
        return {
          id,
          ...item,
          keptRolls: Array.isArray(item.keptRolls) ? item.keptRolls : [],
          droppedRolls: Array.isArray(item.droppedRolls) ? item.droppedRolls : []
        };
      })
      .filter(Boolean)
      .sort((a, b) => {
        const ta = Date.parse(a.createdAt || '') || 0;
        const tb = Date.parse(b.createdAt || '') || 0;
        if (tb !== ta) return tb - ta;
        return String(b.id).localeCompare(String(a.id));
      })
      .slice(0, maxItems);
  }

  /**
   * Convertit `/campaign/publicParty` en liste triée de cartes compagnons sans spoilers.
   */
  function formatPublicPartyList(partyMap) {
    if (!partyMap || typeof partyMap !== 'object') return [];
    return Object.keys(partyMap)
      .map((id) => {
        const item = partyMap[id];
        if (!item || typeof item !== 'object' || !item.name) return null;
        return { id, ...item };
      })
      .filter(Boolean)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr'));
  }

  // ===========================================================================
  // 1B. FONCTIONS PURES PACK IMMERSION LIVE (PROJECTION, WHISPERS, SESSION, XP, INDICES & COFFRE)
  // ===========================================================================
  function buildProjectionPayload(input, gmUser = {}) {
    const p = input && typeof input === 'object' ? input : {};
    return stripUndefinedDeep({
      active: p.active !== undefined ? Boolean(p.active) : true,
      title: String(p.title || 'Illustration de Scène').trim().slice(0, 120),
      src: String(p.src || '').trim().slice(0, 600),
      caption: String(p.caption || '').trim().slice(0, 500),
      projectedBy: String(gmUser.displayName || gmUser.email || 'Maître du Jeu').trim().slice(0, 60),
      projectedAt: p.projectedAt || new Date().toISOString()
    });
  }

  function buildWhisperMessage(text, senderContext = {}, targetUid = '') {
    const cleanText = String(text || '').trim().slice(0, 600);
    const s = senderContext && typeof senderContext === 'object' ? senderContext : {};
    return stripUndefinedDeep({
      senderUid: String(s.uid || ''),
      senderName: String(s.displayName || (s.isGm ? 'Maître du Jeu' : 'Samouraï')).trim().slice(0, 48),
      senderIsGm: Boolean(s.isGm),
      targetUid: String(targetUid || s.uid || ''),
      text: cleanText,
      createdAt: new Date().toISOString()
    });
  }

  function formatWhisperThread(threadMap, limit = 40) {
    if (!threadMap || typeof threadMap !== 'object') return [];
    const maxItems = Math.max(1, parseInt(limit, 10) || 40);
    return Object.keys(threadMap)
      .map((id) => {
        const m = threadMap[id];
        if (!m || typeof m !== 'object' || !m.text) return null;
        return { id, ...m };
      })
      .filter(Boolean)
      .sort((a, b) => (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0))
      .slice(-maxItems);
  }

  function buildNextSessionPayload(slotInfo, gmUser = {}, note = '') {
    const s = slotInfo && typeof slotInfo === 'object' ? slotInfo : {};
    return stripUndefinedDeep({
      active: true,
      slotId: String(s.id || s.slotId || ''),
      dateStr: String(s.dateStr || ''),
      period: String(s.period || 'soir'),
      fullLabel: String(s.fullLabel || s.label || s.dateStr || 'Session à confirmer').trim(),
      note: String(note || '').trim().slice(0, 240),
      confirmedBy: String(gmUser.displayName || gmUser.email || 'Maître du Jeu').trim().slice(0, 60),
      confirmedAt: new Date().toISOString()
    });
  }

  function computeSessionCountdownLabel(dateStr, nowDate = new Date()) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return '';
    const targetUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    const nowUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
    const diffDays = Math.round((targetUtc - nowUtc) / 86400000);
    if (diffDays === 0) return "Aujourd'hui !";
    if (diffDays === 1) return 'Demain !';
    if (diffDays > 1) return `Dans ${diffDays} jours (J-${diffDays})`;
    return `Passée (${Math.abs(diffDays)} j)`;
  }

  function buildRewardLogEntry(rewardInput, gmUser = {}) {
    const r = rewardInput && typeof rewardInput === 'object' ? rewardInput : {};
    return stripUndefinedDeep({
      reason: String(r.reason || 'Récompense de séance').trim().slice(0, 120),
      xp: parseInt(r.xp, 10) || 0,
      honor: Math.round((Number(r.honor) || 0) * 10) / 10,
      glory: Math.round((Number(r.glory) || 0) * 10) / 10,
      status: Math.round((Number(r.status) || 0) * 10) / 10,
      targets: Array.isArray(r.targets) ? r.targets.map(String) : ['Escouade'],
      grantedBy: String(gmUser.displayName || 'Maître du Jeu').trim().slice(0, 60),
      createdAt: r.createdAt || new Date().toISOString()
    });
  }

  function applyXpRewardToCharacter(charData, rewardInput) {
    const c = charData && typeof charData === 'object' ? { ...charData } : {};
    const r = rewardInput && typeof rewardInput === 'object' ? rewardInput : {};
    const clamp10 = (v) => Math.max(0, Math.min(10, Math.round((Number(v) || 0) * 10) / 10));
    const xpDelta = parseInt(r.xp, 10) || 0;
    const prevBase = parseInt(c.baseXp ?? c.xpBase ?? 40, 10) || 40;
    const next = {
      ...c,
      baseXp: Math.max(0, prevBase + xpDelta)
    };
    if (r.honor) next.honor = clamp10((Number(c.honor ?? 4.5) || 4.5) + Number(r.honor));
    if (r.glory) next.glory = clamp10((Number(c.glory ?? 1.0) || 1.0) + Number(r.glory));
    if (r.status) next.status = clamp10((Number(c.status ?? 1.0) || 1.0) + Number(r.status));
    return next;
  }

  function formatCluesList(cluesMap) {
    if (!cluesMap || typeof cluesMap !== 'object') return [];
    const validCats = new Set(['indice', 'pnj', 'faveur', 'rumeur']);
    return Object.keys(cluesMap)
      .map((id) => {
        const item = cluesMap[id];
        if (!item || typeof item !== 'object' || !String(item.title || '').trim()) return null;
        return {
          id,
          title: String(item.title).trim(),
          category: validCats.has(item.category) ? item.category : 'indice',
          content: String(item.content || '').trim(),
          authorUid: String(item.authorUid || ''),
          authorName: String(item.authorName || 'Samouraï'),
          createdAt: item.createdAt || ''
        };
      })
      .filter(Boolean)
      .sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
  }

  function normalizePartyChest(rawChest) {
    const c = rawChest && typeof rawChest === 'object' ? rawChest : {};
    const rawItems = c.items && typeof c.items === 'object' ? c.items : {};
    const items = Object.keys(rawItems)
      .map((id) => {
        const it = rawItems[id];
        if (!it || typeof it !== 'object' || !String(it.name || '').trim()) return null;
        return {
          id,
          name: String(it.name).trim(),
          qty: Math.max(1, parseInt(it.qty, 10) || 1),
          holder: String(it.holder || 'Coffre commun').trim(),
          note: String(it.note || '').trim(),
          updatedAt: it.updatedAt || ''
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

    return {
      koku: Math.max(0, parseInt(c.koku, 10) || 0),
      bu: Math.max(0, parseInt(c.bu, 10) || 0),
      zeni: Math.max(0, parseInt(c.zeni, 10) || 0),
      items
    };
  }

  /**
   * Convertit une adresse e-mail en clé Firebase RTDB (compatible avec `.toLowerCase().replace('.', ',')`).
   */
  function emailToFirebaseKey(email) {
    return String(email || '').trim().toLowerCase().replace(/\./g, ',');
  }

  function buildInvitedPlayerEntry(input) {
    const p = input && typeof input === 'object' ? input : {};
    const email = String(p.email || '').trim().toLowerCase();
    const emailKey = emailToFirebaseKey(email);
    return stripUndefinedDeep({
      email,
      emailKey,
      samuraiName: String(p.samuraiName || p.name || 'Samouraï').trim().slice(0, 60),
      clan: String(p.clan || 'crabe').trim().toLowerCase(),
      school: String(p.school || '').trim().slice(0, 80),
      welcomeNote: String(p.welcomeNote || '').trim().slice(0, 240),
      invitedAt: p.invitedAt || new Date().toISOString()
    });
  }

  function normalizeAmbienceState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const allowedTracks = ['none', 'court', 'battle', 'rain', 'hearth', 'shadowlands', 'forest', 'custom', 'wind', 'fire', 'drum'];
    const track = allowedTracks.includes(String(r.track)) ? String(r.track) : 'none';
    const rawYt = String(r.youtubeId || '').trim();
    const youtubeId = /^[a-zA-Z0-9_-]{11}$/.test(rawYt) ? rawYt : '';
    const title = String(r.title || '').trim().slice(0, 100);
    const playing = r.playing !== undefined ? Boolean(r.playing) : (track !== 'none' && Boolean(youtubeId));
    const volNum = Number(r.volume);
    const volume = Number.isFinite(volNum) ? Math.max(0, Math.min(100, Math.round(volNum))) : 45;
    const rawSfx = r.sfx && typeof r.sfx === 'object' ? r.sfx : null;
    const allowedSfx = ['gong', 'blade', 'thunder', 'taiko', 'bell'];
    const sfx = rawSfx && allowedSfx.includes(String(rawSfx.type))
      ? {
          type: String(rawSfx.type),
          id: String(rawSfx.id || ''),
          triggeredAt: String(rawSfx.triggeredAt || '')
        }
      : { type: '', id: '', triggeredAt: '' };
    return {
      track,
      youtubeId,
      title,
      playing,
      volume,
      sfx,
      updatedAt: String(r.updatedAt || '')
    };
  }

  function normalizeLiveMapState(raw, isGm = false) {
    const r = raw && typeof raw === 'object' ? raw : {};
    let partyPos = null;
    if (r.partyPos && typeof r.partyPos === 'object') {
      const x = Number(r.partyPos.x);
      const y = Number(r.partyPos.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        partyPos = {
          x: Math.max(1, Math.min(99, Math.round(x * 100) / 100)),
          y: Math.max(1, Math.min(99, Math.round(y * 100) / 100)),
          label: String(r.partyPos.label || 'Escouade des PJs').trim().slice(0, 60),
          updatedAt: String(r.partyPos.updatedAt || '')
        };
      }
    }
    const allowedTypes = ['lieu', 'rumeur', 'danger', 'camp'];
    const markersRaw = r.markers && typeof r.markers === 'object' ? Object.entries(r.markers) : [];
    const markers = markersRaw
      .map(([key, val]) => {
        if (!val || typeof val !== 'object') return null;
        const x = Number(val.x);
        const y = Number(val.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        const revealed = Boolean(val.revealed);
        if (!isGm && !revealed) return null;
        return {
          id: String(val.id || key),
          x: Math.max(1, Math.min(99, Math.round(x * 100) / 100)),
          y: Math.max(1, Math.min(99, Math.round(y * 100) / 100)),
          type: allowedTypes.includes(String(val.type)) ? String(val.type) : 'lieu',
          label: String(val.label || 'Marqueur').trim().slice(0, 80),
          note: String(val.note || '').trim().slice(0, 300),
          revealed,
          updatedAt: String(val.updatedAt || '')
        };
      })
      .filter(Boolean)
      .sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));

    return { partyPos, markers };
  }

  function normalizeCustomNpcPreset(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    if (!name) return null;
    const id = sanitizeFirebaseKey(raw.id || `npc_${name}_${Date.now()}`);
    return stripUndefinedDeep({
      id,
      name: name.slice(0, 70),
      initFormula: String(raw.initFormula || '4g2').trim().slice(0, 20),
      armorTN: Math.max(5, Math.min(60, parseInt(raw.armorTN, 10) || 15)),
      reduction: Math.max(0, Math.min(20, parseInt(raw.reduction, 10) || 0)),
      earth: Math.max(1, Math.min(10, parseInt(raw.earth, 10) || 2)),
      attack: String(raw.attack || '4g2').trim().slice(0, 20),
      damage: String(raw.damage || '4g2').trim().slice(0, 20),
      notes: String(raw.notes || '').trim().slice(0, 240),
      updatedAt: String(raw.updatedAt || new Date().toISOString())
    });
  }

  // ===========================================================================
  // 2. SERVICE CLIENT FIREBASE (NAVIGATEUR UNIQUEMENT)
  // ===========================================================================
  let sdk = null;
  let initPromise = null;
  let activeUnsubs = [];
  const listeners = new Set();

  const runtimeState = {
    ready: false,
    offline: false,
    error: null,
    user: null,
    gmUid: null,
    isGm: false,
    memberStatus: null, // null | 'pending' | 'approved' | 'revoked'
    isApproved: false,
    invitedProfile: null,
    invitedPlayers: {},
    cloudCharacters: {},
    campaignMembers: {}
  };

  function getConfig() {
    return globalScope.L5R_FIREBASE_CONFIG || null;
  }

  function getGmEmail() {
    return globalScope.L5R_GM_EMAIL || 'vincent.david.perso@gmail.com';
  }

  function emitStateChange(eventName = 'l5r-auth-changed') {
    const snapshot = getState();
    listeners.forEach((fn) => {
      try { fn(snapshot); } catch (_) {}
    });
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent(eventName, { detail: snapshot }));
      } catch (_) {}
    }
    syncNavbarAccountButtons();
    if (document.getElementById('l5r-account-modal') && !document.getElementById('l5r-account-modal').classList.contains('hidden')) {
      renderAccountModalContent();
    }
  }

  function getState() {
    return {
      ready: runtimeState.ready,
      offline: runtimeState.offline,
      error: runtimeState.error,
      user: runtimeState.user ? {
        uid: runtimeState.user.uid,
        email: runtimeState.user.email || '',
        displayName: runtimeState.user.displayName || '',
        photoURL: runtimeState.user.photoURL || '',
        emailVerified: Boolean(runtimeState.user.emailVerified)
      } : null,
      gmUid: runtimeState.gmUid,
      isGm: runtimeState.isGm,
      memberStatus: runtimeState.memberStatus,
      isApproved: runtimeState.isApproved,
      invitedProfile: runtimeState.invitedProfile ? { ...runtimeState.invitedProfile } : null,
      invitedPlayers: { ...runtimeState.invitedPlayers },
      cloudCharacters: { ...runtimeState.cloudCharacters },
      campaignMembers: { ...runtimeState.campaignMembers }
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function cleanupRealtimeListeners() {
    activeUnsubs.forEach((unsub) => {
      try { if (typeof unsub === 'function') unsub(); } catch (_) {}
    });
    activeUnsubs = [];
  }

  function applyGmSecretsUnlock(shouldUnlock) {
    try {
      if (shouldUnlock) {
        sessionStorage.setItem('l5r_maho_unlocked', 'true');
        localStorage.setItem('l5r_gm_secrets_unlocked', '1');
      }
    } catch (_) {}
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('l5r-gm-role-changed', { detail: { isGm: Boolean(shouldUnlock) } }));
      } catch (_) {}
    }
  }

  function syncCloudCharactersToLocalDojo() {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(DOJO_STORAGE_KEY) || localStorage.getItem(LEGACY_DOJO_KEY);
      const localList = raw ? JSON.parse(raw) : [];
      const merged = mergeLocalAndCloudCharacters(localList, runtimeState.cloudCharacters);
      const serialized = JSON.stringify(merged);
      localStorage.setItem(DOJO_STORAGE_KEY, serialized);
      localStorage.setItem(LEGACY_DOJO_KEY, serialized);
      if (typeof window.renderDojoList === 'function') window.renderDojoList();
      if (typeof window.renderDojoRoster === 'function') window.renderDojoRoster();
      if (typeof window.renderHomeSections === 'function') window.renderHomeSections();
      window.dispatchEvent(new CustomEvent('l5r-cloud-dojo-updated', { detail: { characters: merged } }));
    } catch (e) {
      console.warn('[L5RFirebase] Erreur synchro Dojo local/cloud :', e);
    }
  }

  async function loadFirebaseSdk() {
    if (sdk) return sdk;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const cfg = getConfig();
      if (!cfg || !cfg.apiKey || !cfg.databaseURL) {
        runtimeState.offline = true;
        runtimeState.ready = true;
        emitStateChange();
        return null;
      }
      if (typeof window === 'undefined' || window.location.protocol === 'file:') {
        runtimeState.offline = true;
        runtimeState.ready = true;
        emitStateChange();
        return null;
      }

      try {
        const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
        const [appMod, authMod, dbMod] = await Promise.all([
          import(`${base}/firebase-app.js`),
          import(`${base}/firebase-auth.js`),
          import(`${base}/firebase-database.js`)
        ]);

        const app = appMod.getApps().length > 0 ? appMod.getApps()[0] : appMod.initializeApp(cfg);
        const auth = authMod.getAuth(app);
        if (typeof authMod.setPersistence === 'function' && authMod.browserLocalPersistence) {
          try {
            await authMod.setPersistence(auth, authMod.browserLocalPersistence);
          } catch (_) {}
        }
        const db = dbMod.getDatabase(app);

        sdk = { app, auth, db, authMod, dbMod };
        bindAuthObserver();
        return sdk;
      } catch (err) {
        console.warn('[L5RFirebase] Mode hors-ligne actif (SDK indisponible) :', err);
        runtimeState.offline = true;
        runtimeState.ready = true;
        runtimeState.error = err?.message || 'Hors-ligne';
        emitStateChange();
        return null;
      }
    })();

    return initPromise;
  }

  function bindAuthObserver() {
    if (!sdk) return;
    const { auth, db, authMod, dbMod } = sdk;

    authMod.onAuthStateChanged(auth, async (user) => {
      cleanupRealtimeListeners();
      runtimeState.user = user || null;
      runtimeState.cloudCharacters = {};
      runtimeState.campaignMembers = {};
      runtimeState.invitedProfile = null;
      runtimeState.invitedPlayers = {};
      runtimeState.memberStatus = null;
      runtimeState.isGm = false;
      runtimeState.isApproved = false;
      runtimeState.ready = true;

      if (!user) {
        emitStateChange();
        return;
      }

      // 1. Lire config/gmUid pour vérifier le rôle MJ
      try {
        const gmSnap = await dbMod.get(dbMod.ref(db, 'config/gmUid'));
        runtimeState.gmUid = gmSnap.exists() ? gmSnap.val() : null;
      } catch (_) {
        runtimeState.gmUid = null;
      }

      runtimeState.isGm = isGmUser(user, getGmEmail(), runtimeState.gmUid);
      if (runtimeState.isGm) {
        runtimeState.isApproved = true;
        runtimeState.memberStatus = 'approved';
        applyGmSecretsUnlock(true);
        // Enregistrer gmUid si pas encore posé
        if (!runtimeState.gmUid && user.emailVerified) {
          dbMod.set(dbMod.ref(db, 'config/gmUid'), user.uid).catch(() => {});
        }
      }

      // 2. Sauvegarder le profil utilisateur
      const profileData = stripUndefinedDeep({
        uid: user.uid,
        displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'Samouraï'),
        email: user.email || '',
        photoURL: user.photoURL || '',
        updatedAt: new Date().toISOString()
      });
      dbMod.set(dbMod.ref(db, `users/${user.uid}/profile`), profileData).catch(() => {});

      // 3. Écouter les personnages du Dojo Cloud en temps réel
      const charsRef = dbMod.ref(db, `users/${user.uid}/characters`);
      const unsubChars = dbMod.onValue(charsRef, (snap) => {
        runtimeState.cloudCharacters = snap.exists() ? (snap.val() || {}) : {};
        syncCloudCharactersToLocalDojo();
        emitStateChange('l5r-auth-changed');
      }, (err) => {
        console.warn('[L5RFirebase] Lecture Dojo Cloud refusée ou indisponible :', err?.message);
      });
      activeUnsubs.push(unsubChars);

      // 4. Écouter le statut membre de la table & auto-approuver les Espaces PJ invités
      if (!runtimeState.isGm) {
        let invited = null;
        if (user.email) {
          try {
            const invSnap = await dbMod.get(dbMod.ref(db, `config/invitedPlayers/${emailToFirebaseKey(user.email)}`));
            if (invSnap.exists()) {
              invited = invSnap.val();
              runtimeState.invitedProfile = invited;
            }
          } catch (_) {}
        }

        const memRef = dbMod.ref(db, `campaign/members/${user.uid}`);
        let autoApproveTried = false;
        const unsubMem = dbMod.onValue(memRef, (snap) => {
          const val = snap.exists() ? snap.val() : null;
          runtimeState.memberStatus = val?.status || null;
          runtimeState.isApproved = runtimeState.memberStatus === 'approved';
          if (invited && !autoApproveTried && runtimeState.memberStatus !== 'approved' && runtimeState.memberStatus !== 'revoked') {
            autoApproveTried = true;
            dbMod.set(memRef, stripUndefinedDeep({
              uid: user.uid,
              displayName: invited.samuraiName || user.displayName || user.email?.split('@')[0] || 'Samouraï',
              samuraiName: invited.samuraiName || '',
              clan: invited.clan || '',
              school: invited.school || '',
              email: user.email || '',
              photoURL: user.photoURL || '',
              status: 'approved',
              autoApprovedAt: new Date().toISOString()
            })).catch(() => {});
          }
          emitStateChange();
        }, () => {});
        activeUnsubs.push(unsubMem);
      } else {
        // Le MJ écoute toute la liste des membres + les Espaces PJ pré-approuvés
        const allMemRef = dbMod.ref(db, 'campaign/members');
        const unsubAllMem = dbMod.onValue(allMemRef, (snap) => {
          runtimeState.campaignMembers = snap.exists() ? (snap.val() || {}) : {};
          emitStateChange();
        }, () => {});
        activeUnsubs.push(unsubAllMem);

        const invListRef = dbMod.ref(db, 'config/invitedPlayers');
        const unsubInvList = dbMod.onValue(invListRef, (snap) => {
          runtimeState.invitedPlayers = snap.exists() ? (snap.val() || {}) : {};
          emitStateChange();
        }, () => {});
        activeUnsubs.push(unsubInvList);
      }

      emitStateChange();
    });
  }

  async function ensureReadySdk() {
    const loaded = await loadFirebaseSdk();
    if (!loaded) {
      throw new Error('Connexion Firebase indisponible (mode hors-ligne ou fichier local).');
    }
    return loaded;
  }

  async function signInWithGoogle() {
    const { auth, authMod } = await ensureReadySdk();
    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return authMod.signInWithPopup(auth, provider);
  }

  async function signInWithEmail(email, password) {
    const { auth, authMod } = await ensureReadySdk();
    return authMod.signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
  }

  async function registerWithEmail(email, password, displayName = '') {
    const { auth, authMod } = await ensureReadySdk();
    const cred = await authMod.createUserWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
    if (displayName && cred?.user) {
      await authMod.updateProfile(cred.user, { displayName: String(displayName).trim() });
    }
    return cred;
  }

  async function signOut() {
    const { auth, authMod } = await ensureReadySdk();
    try {
      sessionStorage.removeItem('l5r_maho_unlocked');
      localStorage.removeItem('l5r_gm_secrets_unlocked');
    } catch (_) {}
    applyGmSecretsUnlock(false);
    return authMod.signOut(auth);
  }

  async function requestCampaignAccess(customName = '') {
    const { db, dbMod } = await ensureReadySdk();
    const user = runtimeState.user;
    if (!user) throw new Error('Vous devez être connecté pour demander l\'accès à la table.');
    const displayName = String(customName || user.displayName || user.email?.split('@')[0] || 'Samouraï').trim();
    const payload = stripUndefinedDeep({
      uid: user.uid,
      displayName,
      email: user.email || '',
      photoURL: user.photoURL || '',
      status: runtimeState.memberStatus || 'pending',
      requestedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/members/${user.uid}`), payload);
    return payload;
  }

  async function approveCampaignMember(targetUid, status = 'approved') {
    const { db, dbMod } = await ensureReadySdk();
    if (!runtimeState.isGm) throw new Error('Action réservée au Maître du Jeu.');
    const safeStatus = ['approved', 'pending', 'revoked'].includes(status) ? status : 'approved';
    await dbMod.update(dbMod.ref(db, `campaign/members/${targetUid}`), {
      status: safeStatus,
      reviewedAt: new Date().toISOString(),
      reviewedBy: runtimeState.user.uid
    });
  }

  async function saveInvitedPlayerSpace(input) {
    const { db, dbMod } = await ensureReadySdk();
    if (!runtimeState.isGm) throw new Error('Action réservée au Maître du Jeu.');
    const entry = buildInvitedPlayerEntry(input);
    if (!entry.email || !entry.email.includes('@')) throw new Error('Adresse e-mail invalide.');
    await dbMod.set(dbMod.ref(db, `config/invitedPlayers/${entry.emailKey}`), entry);
    return entry;
  }

  async function removeInvitedPlayerSpace(emailOrKey) {
    const { db, dbMod } = await ensureReadySdk();
    if (!runtimeState.isGm) throw new Error('Action réservée au Maître du Jeu.');
    const key = emailToFirebaseKey(emailOrKey);
    if (!key) return false;
    await dbMod.remove(dbMod.ref(db, `config/invitedPlayers/${key}`));
    return true;
  }

  async function saveCharacterToCloud(charData) {
    if (!runtimeState.user || !sdk) return false;
    const { db, dbMod } = sdk;
    const uid = runtimeState.user.uid;
    const safeId = sanitizeFirebaseKey(charData?.id || charData?.name);
    const enriched = stripUndefinedDeep({
      ...charData,
      id: charData?.id || safeId,
      ownerUid: uid,
      cloudSynced: true,
      updatedAt: charData?.updatedAt || new Date().toISOString()
    });

    await dbMod.set(dbMod.ref(db, `users/${uid}/characters/${safeId}`), enriched);

    // Si le personnage est marqué actif pour la Campagne et que le joueur est membre approuvé (ou MJ)
    if (enriched.isCampaignActive && (runtimeState.isApproved || runtimeState.isGm)) {
      const ownerName = runtimeState.user.displayName || runtimeState.user.email || '';
      const rosterEntry = buildCampaignRosterEntry(enriched, uid, ownerName);
      const publicEntry = buildPublicPartySummary(enriched, uid);
      await Promise.all([
        dbMod.set(dbMod.ref(db, `campaign/roster/${safeId}`), rosterEntry),
        dbMod.set(dbMod.ref(db, `campaign/publicParty/${safeId}`), publicEntry)
      ]);
    }
    return true;
  }

  async function deleteCharacterFromCloud(charId) {
    if (!runtimeState.user || !sdk) return false;
    const { db, dbMod } = sdk;
    const uid = runtimeState.user.uid;
    const safeId = sanitizeFirebaseKey(charId);
    await dbMod.remove(dbMod.ref(db, `users/${uid}/characters/${safeId}`));
    if (runtimeState.isApproved || runtimeState.isGm) {
      await Promise.allSettled([
        dbMod.remove(dbMod.ref(db, `campaign/roster/${safeId}`)),
        dbMod.remove(dbMod.ref(db, `campaign/publicParty/${safeId}`))
      ]);
    }
    return true;
  }

  async function setCharacterCampaignActive(charData, isActive) {
    if (!runtimeState.user || !sdk) {
      throw new Error('Connectez-vous d\'abord pour synchroniser un personnage avec la Table de Campagne.');
    }
    if (!runtimeState.isApproved && !runtimeState.isGm) {
      throw new Error('Votre compte doit être approuvé par le MJ pour apparaître sur la Table de Campagne.');
    }
    const { db, dbMod } = sdk;
    const uid = runtimeState.user.uid;
    const safeId = sanitizeFirebaseKey(charData?.id || charData?.name);
    const updated = {
      ...charData,
      id: charData?.id || safeId,
      isCampaignActive: Boolean(isActive),
      updatedAt: new Date().toISOString()
    };

    await dbMod.set(dbMod.ref(db, `users/${uid}/characters/${safeId}`), stripUndefinedDeep(updated));

    if (isActive) {
      const ownerName = runtimeState.user.displayName || runtimeState.user.email || '';
      await Promise.all([
        dbMod.set(dbMod.ref(db, `campaign/roster/${safeId}`), buildCampaignRosterEntry(updated, uid, ownerName)),
        dbMod.set(dbMod.ref(db, `campaign/publicParty/${safeId}`), buildPublicPartySummary(updated, uid))
      ]);
    } else {
      await Promise.allSettled([
        dbMod.remove(dbMod.ref(db, `campaign/roster/${safeId}`)),
        dbMod.remove(dbMod.ref(db, `campaign/publicParty/${safeId}`))
      ]);
    }
    return updated;
  }

  async function migrateLocalDojoToCloud() {
    if (!runtimeState.user || !sdk) throw new Error('Veuillez vous connecter pour envoyer votre Dojo dans le Cloud.');
    const raw = localStorage.getItem(DOJO_STORAGE_KEY) || localStorage.getItem(LEGACY_DOJO_KEY);
    const localList = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(localList) || localList.length === 0) return 0;

    let count = 0;
    for (const c of localList) {
      if (!c || !c.name) continue;
      await saveCharacterToCloud(c);
      count++;
    }
    return count;
  }

  // ===========================================================================
  // 2B. SYNCHRONISATION TEMPS RÉEL JALON 2 (DOODLE 2027, ROSTER LIVE, NOTES MJ & BACKUP)
  // ===========================================================================
  async function subscribeDoodle2027(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) {
      return () => {};
    }
    const { db, dbMod } = loaded;
    const doodleRef = dbMod.ref(db, 'campaign/doodle2027');
    return dbMod.onValue(doodleRef, (snap) => {
      const val = snap.exists() ? (snap.val() || {}) : {};
      callback(val, normalizeDoodleCloudEntries(val));
    }, (err) => {
      console.warn('[L5RFirebase] Lecture Doodle 2027 Cloud indisponible :', err?.message);
    });
  }

  async function saveDoodleEntryToCloud(entry, targetKey = null) {
    if (!runtimeState.user || !sdk) return false;
    if (!runtimeState.isApproved && !runtimeState.isGm) {
      throw new Error('Votre compte doit être approuvé par le MJ pour synchroniser le Doodle en direct.');
    }
    const { db, dbMod } = sdk;
    const uid = runtimeState.user.uid;
    const key = runtimeState.isGm && targetKey
      ? sanitizeFirebaseKey(targetKey)
      : uid;
    const payload = stripUndefinedDeep({
      id: key,
      uid: runtimeState.isGm && targetKey ? (entry?.uid || key) : uid,
      name: String(entry?.name || runtimeState.user.displayName || 'Samouraï').trim(),
      clan: String(entry?.clan || 'crabe'),
      note: String(entry?.note || '').trim().slice(0, 200),
      votes: entry?.votes && typeof entry.votes === 'object' ? entry.votes : {},
      updatedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/doodle2027/${key}`), payload);
    return payload;
  }

  async function deleteDoodleEntryFromCloud(entryKey) {
    if (!runtimeState.user || !sdk) return false;
    if (!runtimeState.isApproved && !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const key = runtimeState.isGm && entryKey ? sanitizeFirebaseKey(entryKey) : runtimeState.user.uid;
    await dbMod.remove(dbMod.ref(db, `campaign/doodle2027/${key}`));
    return true;
  }

  async function subscribeCampaignRoster(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || !runtimeState.isGm) return () => {};
    const { db, dbMod } = loaded;
    const rosterRef = dbMod.ref(db, 'campaign/roster');
    return dbMod.onValue(rosterRef, (snap) => {
      callback(snap.exists() ? (snap.val() || {}) : {});
    }, (err) => {
      console.warn('[L5RFirebase] Lecture Roster Campagne indisponible :', err?.message);
    });
  }

  async function subscribeCharacterLiveState(charId, callback) {
    if (!charId || typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    const safeId = sanitizeFirebaseKey(charId);
    const liveRef = dbMod.ref(db, `campaign/roster/${safeId}/liveState`);
    return dbMod.onValue(liveRef, (snap) => {
      if (snap.exists()) callback(snap.val());
    }, () => {});
  }

  async function updateRosterLiveState(charId, livePatch, meta = {}) {
    if (!charId || !runtimeState.user || !sdk) return false;
    if (!runtimeState.isApproved && !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const safeId = sanitizeFirebaseKey(charId);
    const nowIso = new Date().toISOString();
    const cleanPatch = stripUndefinedDeep(livePatch || {});

    const tasks = [
      dbMod.update(dbMod.ref(db, `campaign/roster/${safeId}/liveState`), cleanPatch),
      dbMod.update(dbMod.ref(db, `campaign/roster/${safeId}`), { updatedAt: nowIso })
    ];

    const publicPatch = { updatedAt: nowIso };
    if (cleanPatch.wounds !== undefined) {
      publicPatch.woundStatus = computeNarrativeWoundLabel(cleanPatch.wounds, meta.earthRing || 2);
    }
    if (cleanPatch.honor !== undefined) {
      publicPatch.honor = Number(cleanPatch.honor) || 4.5;
    }
    if (Object.keys(publicPatch).length > 1) {
      tasks.push(dbMod.update(dbMod.ref(db, `campaign/publicParty/${safeId}`), stripUndefinedDeep(publicPatch)));
    }

    await Promise.allSettled(tasks);
    return true;
  }

  async function syncGmSkirmishToCloud(combatState) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const publicSnap = buildSkirmishPublicSnapshot(combatState);
    const fullSnap = stripUndefinedDeep({
      round: Math.max(1, parseInt(combatState?.round, 10) || 1),
      activeIndex: Math.max(0, parseInt(combatState?.activeIndex, 10) || 0),
      combatants: Array.isArray(combatState?.combatants) ? combatState.combatants : [],
      updatedAt: new Date().toISOString()
    });
    await Promise.all([
      dbMod.set(dbMod.ref(db, 'campaign/skirmish/publicView'), publicSnap),
      dbMod.set(dbMod.ref(db, 'campaign/skirmish/gmFullState'), fullSnap)
    ]);
    return true;
  }

  async function subscribeGmPrivateData(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || !runtimeState.isGm) return () => {};
    const { db, dbMod } = loaded;
    const privRef = dbMod.ref(db, `gmPrivate/${runtimeState.user.uid}`);
    return dbMod.onValue(privRef, (snap) => {
      if (snap.exists()) callback(snap.val() || {});
    }, () => {});
  }

  async function saveGmPrivateData(patch) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const clean = stripUndefinedDeep({
      ...(patch || {}),
      updatedAt: new Date().toISOString()
    });
    await dbMod.update(dbMod.ref(db, `gmPrivate/${runtimeState.user.uid}`), clean);
    return true;
  }

  async function exportFullFirebaseBackup() {
    const { db, dbMod } = await ensureReadySdk();
    if (!runtimeState.user || !runtimeState.isGm) {
      throw new Error('Sauvegarde complète réservée au Maître du Jeu.');
    }
    const uid = runtimeState.user.uid;
    const [cfgSnap, campSnap, privSnap, myUserSnap] = await Promise.all([
      dbMod.get(dbMod.ref(db, 'config')),
      dbMod.get(dbMod.ref(db, 'campaign')),
      dbMod.get(dbMod.ref(db, `gmPrivate/${uid}`)),
      dbMod.get(dbMod.ref(db, `users/${uid}`))
    ]);
    const backup = {
      format: 'l5r-rokugan-firebase-backup',
      version: 1,
      projectId: getConfig()?.projectId || 'vincenzorpg-l5r',
      exportedAt: new Date().toISOString(),
      exportedBy: runtimeState.user.email || uid,
      data: {
        config: cfgSnap.exists() ? cfgSnap.val() : null,
        campaign: campSnap.exists() ? campSnap.val() : null,
        gmPrivate: privSnap.exists() ? { [uid]: privSnap.val() } : null,
        gmDojo: myUserSnap.exists() ? myUserSnap.val() : null
      }
    };
    if (typeof document !== 'undefined') {
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rokugan-firebase-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return backup;
  }

  // ===========================================================================
  // 2C. SYNCHRONISATION TEMPS RÉEL JALON 3 (TABLE LIVE & FIL DE DÉS PARTAGÉ)
  // ===========================================================================
  async function subscribePublicParty(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) {
      return () => {};
    }
    const { db, dbMod } = loaded;
    const partyRef = dbMod.ref(db, 'campaign/publicParty');
    return dbMod.onValue(partyRef, (snap) => {
      const raw = snap.exists() ? (snap.val() || {}) : {};
      callback(formatPublicPartyList(raw), raw);
    }, (err) => {
      console.warn('[L5RFirebase] Lecture publicParty indisponible :', err?.message);
    });
  }

  async function subscribePublicSkirmish(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) {
      return () => {};
    }
    const { db, dbMod } = loaded;
    const skRef = dbMod.ref(db, 'campaign/skirmish/publicView');
    return dbMod.onValue(skRef, (snap) => {
      callback(snap.exists() ? snap.val() : null);
    }, (err) => {
      console.warn('[L5RFirebase] Lecture skirmish publicView indisponible :', err?.message);
    });
  }

  async function subscribeDiceFeed(callback, limit = 30) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) {
      return () => {};
    }
    const { db, dbMod } = loaded;
    const feedRef = dbMod.query(dbMod.ref(db, 'campaign/diceFeed'), dbMod.limitToLast(Math.max(1, parseInt(limit, 10) || 30)));
    return dbMod.onValue(feedRef, (snap) => {
      const raw = snap.exists() ? (snap.val() || {}) : {};
      callback(formatDiceFeedList(raw, limit), raw);
    }, (err) => {
      console.warn('[L5RFirebase] Lecture diceFeed indisponible :', err?.message);
    });
  }

  async function publishDiceRollToFeed(rollInput) {
    if (!runtimeState.user || !sdk) return null;
    if (!runtimeState.isApproved && !runtimeState.isGm) return null;
    const { db, dbMod } = sdk;
    const rollId = `r_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const entry = buildDiceFeedEntry(rollInput, {
      uid: runtimeState.user.uid,
      displayName: runtimeState.user.displayName || runtimeState.user.email?.split('@')[0] || 'Samouraï',
      isGm: runtimeState.isGm
    });
    await dbMod.set(dbMod.ref(db, `campaign/diceFeed/${rollId}`), entry);
    return { id: rollId, ...entry };
  }

  async function clearDiceFeed() {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Action réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    await dbMod.remove(dbMod.ref(db, 'campaign/diceFeed'));
    return true;
  }

  // ===========================================================================
  // 2D. PACK IMMERSION LIVE (PROJECTION, WHISPERS, SESSION VALIDÉE, XP, INDICES & COFFRE)
  // ===========================================================================
  async function subscribeProjection(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/projection'), (snap) => {
      callback(snap.exists() ? snap.val() : null);
    }, () => {});
  }

  async function publishProjection(payload) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Projection réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    const clean = buildProjectionPayload({ ...(payload || {}), active: true }, runtimeState.user);
    await dbMod.set(dbMod.ref(db, 'campaign/projection'), clean);
    return clean;
  }

  async function clearProjection() {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Action réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    await dbMod.set(dbMod.ref(db, 'campaign/projection'), { active: false, projectedAt: new Date().toISOString() });
    return true;
  }

  async function subscribeMyWhispers(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    const uid = runtimeState.user.uid;
    return dbMod.onValue(dbMod.ref(db, `campaign/whispers/${uid}`), (snap) => {
      callback(formatWhisperThread(snap.exists() ? snap.val() : {}));
    }, () => {});
  }

  async function subscribeAllWhispers(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || !runtimeState.isGm) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/whispers'), (snap) => {
      const raw = snap.exists() ? (snap.val() || {}) : {};
      const formatted = {};
      Object.keys(raw).forEach((uid) => {
        formatted[uid] = formatWhisperThread(raw[uid]);
      });
      callback(formatted, raw);
    }, () => {});
  }

  async function sendWhisper(targetUid, text) {
    if (!runtimeState.user || !sdk) throw new Error('Connexion requise.');
    if (!runtimeState.isApproved && !runtimeState.isGm) throw new Error('Accès Table requis.');
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('Message vide.');
    const { db, dbMod } = sdk;
    const channelUid = runtimeState.isGm && targetUid ? String(targetUid) : runtimeState.user.uid;
    const msgId = `w_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const msg = buildWhisperMessage(cleanText, {
      uid: runtimeState.user.uid,
      displayName: runtimeState.user.displayName || (runtimeState.isGm ? 'Maître du Jeu' : runtimeState.user.email?.split('@')[0]),
      isGm: runtimeState.isGm
    }, channelUid);
    await dbMod.set(dbMod.ref(db, `campaign/whispers/${channelUid}/${msgId}`), msg);
    return { id: msgId, ...msg };
  }

  async function subscribeNextSession(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/nextSession'), (snap) => {
      callback(snap.exists() ? snap.val() : null);
    }, () => {});
  }

  async function confirmNextSession(slotInfo, note = '') {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Validation de date réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    const payload = buildNextSessionPayload(slotInfo, runtimeState.user, note);
    await dbMod.set(dbMod.ref(db, 'campaign/nextSession'), payload);
    return payload;
  }

  async function clearNextSession() {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Action réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    await dbMod.remove(dbMod.ref(db, 'campaign/nextSession'));
    return true;
  }

  async function setSessionRsvp(status = 'yes') {
    if (!runtimeState.user || !sdk) throw new Error('Connexion requise.');
    if (!runtimeState.isApproved && !runtimeState.isGm) throw new Error('Accès Table requis.');
    const safeStatus = ['yes', 'late', 'no'].includes(status) ? status : 'yes';
    const { db, dbMod } = sdk;
    const uid = runtimeState.user.uid;
    const entry = stripUndefinedDeep({
      uid,
      name: runtimeState.user.displayName || (runtimeState.isGm ? 'Maître du Jeu' : runtimeState.user.email?.split('@')[0] || 'Samouraï'),
      status: safeStatus,
      updatedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/nextSession/rsvps/${uid}`), entry);
    return entry;
  }

  async function subscribeRewardsLog(callback, limit = 20) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    const q = dbMod.query(dbMod.ref(db, 'campaign/rewardsLog'), dbMod.limitToLast(Math.max(1, parseInt(limit, 10) || 20)));
    return dbMod.onValue(q, (snap) => {
      const raw = snap.exists() ? (snap.val() || {}) : {};
      const list = Object.keys(raw)
        .map((id) => ({ id, ...raw[id] }))
        .sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
      callback(list);
    }, () => {});
  }

  async function distributeCampaignReward(rewardInput, targetCloudPcs = []) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Distribution de récompenses réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    const r = rewardInput || {};
    const xpDelta = parseInt(r.xp, 10) || 0;
    const honorDelta = Number(r.honor) || 0;
    const gloryDelta = Number(r.glory) || 0;
    const statusDelta = Number(r.status) || 0;
    const clamp10 = (v) => Math.max(0, Math.min(10, Math.round((Number(v) || 0) * 10) / 10));

    const entryId = `rw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const logEntry = buildRewardLogEntry({
      ...r,
      targets: targetCloudPcs.length > 0 ? targetCloudPcs.map((p) => p.name) : ['Escouade']
    }, runtimeState.user);

    const tasks = [
      dbMod.set(dbMod.ref(db, `campaign/rewardsLog/${entryId}`), logEntry)
    ];

    for (const pc of targetCloudPcs) {
      if (!pc || !pc.cloudRosterId) continue;
      const safeId = sanitizeFirebaseKey(pc.cloudRosterId);
      const nextHonor = clamp10((Number(pc.honor ?? 4.5) || 4.5) + honorDelta);
      const nextGlory = clamp10((Number(pc.glory ?? 1.0) || 1.0) + gloryDelta);
      const nextStatus = clamp10((Number(pc.status ?? 1.0) || 1.0) + statusDelta);
      const prevXpGranted = parseInt(pc.xpBonusGranted, 10) || 0;
      const livePatch = stripUndefinedDeep({
        honor: nextHonor,
        glory: nextGlory,
        status: nextStatus,
        xpBonusDelta: xpDelta !== 0 ? (prevXpGranted + xpDelta) : undefined,
        lastRewardId: entryId,
        lastRewardReason: logEntry.reason,
        lastRewardXp: xpDelta
      });
      tasks.push(updateRosterLiveState(safeId, livePatch, { earthRing: (pc.rings && pc.rings.earth) || 2 }));
    }

    await Promise.allSettled(tasks);
    return { id: entryId, ...logEntry };
  }

  async function subscribeClues(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/clues'), (snap) => {
      callback(formatCluesList(snap.exists() ? snap.val() : {}));
    }, () => {});
  }

  async function saveClue(clueInput) {
    if (!runtimeState.user || !sdk) throw new Error('Connexion requise.');
    if (!runtimeState.isApproved && !runtimeState.isGm) throw new Error('Accès Table requis.');
    const c = clueInput || {};
    const title = String(c.title || '').trim();
    if (!title) throw new Error('Indiquez un titre pour cet indice.');
    const { db, dbMod } = sdk;
    const clueId = c.id ? sanitizeFirebaseKey(c.id) : `cl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = stripUndefinedDeep({
      id: clueId,
      title: title.slice(0, 120),
      category: ['indice', 'pnj', 'faveur', 'rumeur'].includes(c.category) ? c.category : 'indice',
      content: String(c.content || '').trim().slice(0, 800),
      authorUid: runtimeState.user.uid,
      authorName: runtimeState.user.displayName || (runtimeState.isGm ? 'Maître du Jeu' : runtimeState.user.email?.split('@')[0] || 'Samouraï'),
      createdAt: c.createdAt || new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/clues/${clueId}`), payload);
    return payload;
  }

  async function deleteClue(clueId) {
    if (!runtimeState.user || !sdk || !clueId) return false;
    if (!runtimeState.isApproved && !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    await dbMod.remove(dbMod.ref(db, `campaign/clues/${sanitizeFirebaseKey(clueId)}`));
    return true;
  }

  async function subscribePartyChest(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/partyChest'), (snap) => {
      callback(normalizePartyChest(snap.exists() ? snap.val() : {}));
    }, () => {});
  }

  async function updatePartyChestCoins(coins = {}) {
    if (!runtimeState.user || !sdk) throw new Error('Connexion requise.');
    if (!runtimeState.isApproved && !runtimeState.isGm) throw new Error('Accès Table requis.');
    const { db, dbMod } = sdk;
    const patch = stripUndefinedDeep({
      koku: coins.koku !== undefined ? Math.max(0, parseInt(coins.koku, 10) || 0) : undefined,
      bu: coins.bu !== undefined ? Math.max(0, parseInt(coins.bu, 10) || 0) : undefined,
      zeni: coins.zeni !== undefined ? Math.max(0, parseInt(coins.zeni, 10) || 0) : undefined,
      updatedAt: new Date().toISOString()
    });
    await dbMod.update(dbMod.ref(db, 'campaign/partyChest'), patch);
    return patch;
  }

  async function savePartyChestItem(itemInput) {
    if (!runtimeState.user || !sdk) throw new Error('Connexion requise.');
    if (!runtimeState.isApproved && !runtimeState.isGm) throw new Error('Accès Table requis.');
    const it = itemInput || {};
    const name = String(it.name || '').trim();
    if (!name) throw new Error('Indiquez le nom de l\'objet.');
    const { db, dbMod } = sdk;
    const itemId = it.id ? sanitizeFirebaseKey(it.id) : `it_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = stripUndefinedDeep({
      id: itemId,
      name: name.slice(0, 100),
      qty: Math.max(1, parseInt(it.qty, 10) || 1),
      holder: String(it.holder || 'Coffre commun').trim().slice(0, 60),
      note: String(it.note || '').trim().slice(0, 240),
      updatedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/partyChest/items/${itemId}`), payload);
    return payload;
  }

  async function deletePartyChestItem(itemId) {
    if (!runtimeState.user || !sdk || !itemId) return false;
    if (!runtimeState.isApproved && !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    await dbMod.remove(dbMod.ref(db, `campaign/partyChest/items/${sanitizeFirebaseKey(itemId)}`));
    return true;
  }

  // ===========================================================================
  // 2D. AMBIANCE SONORE LIVE, CARTE VIVANTE & BESTIAIRE MJ CLOUD (v1.44.0)
  // ===========================================================================
  async function subscribeAmbience(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/ambience'), (snap) => {
      callback(normalizeAmbienceState(snap.exists() ? snap.val() : null));
    }, () => {});
  }

  async function publishAmbience(payloadOrTrack = 'none', volume = 45) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const input = payloadOrTrack && typeof payloadOrTrack === 'object'
      ? payloadOrTrack
      : { track: payloadOrTrack, volume };
    const norm = normalizeAmbienceState(input);
    await dbMod.update(dbMod.ref(db, 'campaign/ambience'), {
      track: norm.track,
      youtubeId: norm.youtubeId,
      title: norm.title,
      playing: norm.playing,
      volume: norm.volume,
      updatedAt: new Date().toISOString()
    });
    return true;
  }

  async function triggerLiveSfx(type) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) return false;
    const allowedSfx = ['gong', 'blade', 'thunder', 'taiko', 'bell'];
    if (!allowedSfx.includes(String(type))) return false;
    const { db, dbMod } = sdk;
    const now = new Date().toISOString();
    await dbMod.update(dbMod.ref(db, 'campaign/ambience'), {
      sfx: {
        type: String(type),
        id: `sfx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        triggeredAt: now
      },
      updatedAt: now
    });
    return true;
  }

  async function subscribeLiveMap(callback) {
    if (typeof callback !== 'function') return () => {};
    const loaded = await loadFirebaseSdk();
    if (!loaded || !runtimeState.user || (!runtimeState.isApproved && !runtimeState.isGm)) return () => {};
    const { db, dbMod } = loaded;
    return dbMod.onValue(dbMod.ref(db, 'campaign/liveMap'), (snap) => {
      const raw = snap.exists() ? snap.val() : null;
      callback(normalizeLiveMapState(raw, Boolean(runtimeState.isGm)), raw);
    }, () => {});
  }

  async function updatePartyMapPosition(x, y, label = 'Escouade des PJs') {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Action réservée au Maître du Jeu.');
    }
    const { db, dbMod } = sdk;
    const nx = Math.max(1, Math.min(99, Number(x) || 50));
    const ny = Math.max(1, Math.min(99, Number(y) || 50));
    const payload = stripUndefinedDeep({
      x: Math.round(nx * 100) / 100,
      y: Math.round(ny * 100) / 100,
      label: String(label || 'Escouade des PJs').trim().slice(0, 60),
      updatedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, 'campaign/liveMap/partyPos'), payload);
    return payload;
  }

  async function saveLiveMapMarker(marker) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) {
      throw new Error('Action réservée au Maître du Jeu.');
    }
    const m = marker && typeof marker === 'object' ? marker : {};
    const label = String(m.label || '').trim();
    if (!label) throw new Error('Indiquez un nom pour le marqueur.');
    const { db, dbMod } = sdk;
    const id = m.id ? sanitizeFirebaseKey(m.id) : `mk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const allowedTypes = ['lieu', 'rumeur', 'danger', 'camp'];
    const payload = stripUndefinedDeep({
      id,
      x: Math.round(Math.max(1, Math.min(99, Number(m.x) || 50)) * 100) / 100,
      y: Math.round(Math.max(1, Math.min(99, Number(m.y) || 50)) * 100) / 100,
      type: allowedTypes.includes(String(m.type)) ? String(m.type) : 'lieu',
      label: label.slice(0, 80),
      note: String(m.note || '').trim().slice(0, 300),
      revealed: Boolean(m.revealed),
      updatedAt: new Date().toISOString()
    });
    await dbMod.set(dbMod.ref(db, `campaign/liveMap/markers/${id}`), payload);
    return payload;
  }

  async function deleteLiveMapMarker(markerId) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm || !markerId) return false;
    const { db, dbMod } = sdk;
    await dbMod.remove(dbMod.ref(db, `campaign/liveMap/markers/${sanitizeFirebaseKey(markerId)}`));
    return true;
  }

  async function saveGmCustomNpcs(npcsList) {
    if (!runtimeState.user || !sdk || !runtimeState.isGm) return false;
    const { db, dbMod } = sdk;
    const arr = Array.isArray(npcsList) ? npcsList : Object.values(npcsList || {});
    const map = {};
    arr.forEach((raw) => {
      const n = normalizeCustomNpcPreset(raw);
      if (n) map[n.id] = n;
    });
    await dbMod.set(dbMod.ref(db, `gmPrivate/${runtimeState.user.uid}/customNpcs`), stripUndefinedDeep(map));
    return map;
  }

  // ===========================================================================
  // 3. UI GLOBALE : BOUTON NAVBAR + MODALE COMPTE & APPROBATION MJ
  // ===========================================================================
  function syncNavbarAccountButtons() {
    if (typeof document === 'undefined') return;
    const badge = computeCloudSyncBadgeState(runtimeState);
    document.querySelectorAll('[data-action="open-account-modal"]').forEach((btn) => {
      const iconEl = btn.querySelector('.account-btn-icon');
      const labelEl = btn.querySelector('.account-btn-label');
      if (iconEl) iconEl.textContent = badge.icon;
      if (labelEl) labelEl.textContent = badge.shortLabel;
      btn.title = badge.label;

      btn.classList.remove('border-amber-500/40', 'border-emerald-500/60', 'border-purple-500/60', 'bg-emerald-950/50', 'bg-amber-950/60');
      if (badge.tone === 'gm') {
        btn.classList.add('border-amber-500/40', 'bg-amber-950/60');
      } else if (badge.tone === 'approved') {
        btn.classList.add('border-emerald-500/60', 'bg-emerald-950/50');
      } else {
        btn.classList.add('border-amber-500/40');
      }
    });
  }

  function ensureAccountModalDom() {
    if (typeof document === 'undefined') return null;
    let modal = document.getElementById('l5r-account-modal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'l5r-account-modal';
    modal.className = 'hidden fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5';
    modal.innerHTML = `
      <div class="card-clean rounded-2xl border border-amber-500/45 max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl">
        <div class="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-amber-500/20 bg-black/50">
          <div class="flex items-center gap-2">
            <span class="text-lg">🏯</span>
            <h2 class="font-imperial font-bold text-sm sm:text-base text-amber-300">Compte &amp; Dojo Cloud</h2>
          </div>
          <button type="button" id="l5r-account-modal-close" class="px-2.5 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 border border-stone-700 text-xs text-stone-300 cursor-pointer">✕</button>
        </div>
        <div id="l5r-account-modal-body" class="p-5 space-y-4 text-xs"></div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeAccountModal();
    });
    modal.querySelector('#l5r-account-modal-close')?.addEventListener('click', closeAccountModal);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeAccountModal();
    });
    return modal;
  }

  let authFormMode = 'login'; // 'login' | 'register'

  function setModalMessage(msg, isError = false) {
    const box = document.getElementById('l5r-account-feedback');
    if (!box) return;
    box.textContent = msg;
    box.className = `p-2.5 rounded-lg border text-[11px] leading-snug ${
      isError
        ? 'bg-red-950/80 border-red-500/50 text-red-200'
        : 'bg-emerald-950/80 border-emerald-500/50 text-emerald-200'
    }`;
    box.classList.remove('hidden');
  }

  function renderAccountModalContent() {
    const body = document.getElementById('l5r-account-modal-body');
    if (!body) return;

    if (runtimeState.offline) {
      body.innerHTML = `
        <div class="p-4 rounded-xl bg-amber-950/30 border border-amber-500/40 text-amber-200 space-y-2">
          <div class="font-imperial font-bold">Mode Hors-Ligne / Local actif</div>
          <p class="text-stone-300 leading-relaxed">
            La connexion Firebase nécessite un accès HTTP/HTTPS (GitHub Pages ou serveur local). Vos personnages restent sauvegardés localement dans votre navigateur sans aucune perte.
          </p>
        </div>
      `;
      return;
    }

    if (!runtimeState.user) {
      const isReg = authFormMode === 'register';
      body.innerHTML = `
        <p class="text-stone-300 leading-relaxed">
          Connectez-vous pour retrouver vos samouraïs sur tous vos appareils (<b>Dojo Cloud</b>) et rejoindre les outils temps réel de la campagne. Sans compte, le <b>mode invité local</b> reste 100 % fonctionnel.
        </p>

        <div id="l5r-account-feedback" class="hidden"></div>

        <button type="button" id="l5r-btn-google-signin" class="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-stone-100 text-stone-900 font-bold text-xs flex items-center justify-center gap-2.5 shadow-lg cursor-pointer transition">
          <svg class="w-4 h-4" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.7-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1C3.3 21.3 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.3 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3V6.6H1.3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C18 1.2 15.2 0 12 0 7.3 0 3.3 2.7 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/></svg>
          <span>Continuer avec Google</span>
        </button>

        <div class="flex items-center gap-2 text-[10px] text-stone-500 uppercase tracking-wider">
          <div class="flex-1 border-t border-stone-800"></div>
          <span>ou par e-mail</span>
          <div class="flex-1 border-t border-stone-800"></div>
        </div>

        <div class="flex gap-1.5 bg-black/50 p-1 rounded-lg border border-stone-800">
          <button type="button" id="l5r-tab-login" class="flex-1 py-1.5 rounded-md font-imperial font-bold text-[11px] cursor-pointer transition ${!isReg ? 'bg-amber-600 text-black' : 'text-stone-400 hover:text-stone-200'}">Connexion</button>
          <button type="button" id="l5r-tab-register" class="flex-1 py-1.5 rounded-md font-imperial font-bold text-[11px] cursor-pointer transition ${isReg ? 'bg-amber-600 text-black' : 'text-stone-400 hover:text-stone-200'}">Créer un compte</button>
        </div>

        <form id="l5r-email-auth-form" class="space-y-2.5">
          ${isReg ? `
            <div>
              <label class="block text-amber-300 font-bold mb-1" for="l5r-auth-name">Nom / Pseudo de joueur</label>
              <input id="l5r-auth-name" type="text" required placeholder="Ex: Tsuruchi Akira" class="w-full p-2.5 rounded-lg bg-black/70 border border-stone-700 text-stone-100 focus:outline-none focus:border-amber-400" />
            </div>
          ` : ''}
          <div>
            <label class="block text-amber-300 font-bold mb-1" for="l5r-auth-email">Adresse e-mail</label>
            <input id="l5r-auth-email" type="email" required placeholder="samourai@exemple.fr" class="w-full p-2.5 rounded-lg bg-black/70 border border-stone-700 text-stone-100 focus:outline-none focus:border-amber-400" />
          </div>
          <div>
            <label class="block text-amber-300 font-bold mb-1" for="l5r-auth-password">Mot de passe</label>
            <input id="l5r-auth-password" type="password" required minlength="6" placeholder="6 caractères minimum" class="w-full p-2.5 rounded-lg bg-black/70 border border-stone-700 text-stone-100 focus:outline-none focus:border-amber-400" />
          </div>
          <button type="submit" class="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-black font-imperial font-extrabold text-xs cursor-pointer transition shadow">
            ${isReg ? '✨ Créer mon compte' : '🔑 Se connecter'}
          </button>
        </form>
      `;

      body.querySelector('#l5r-btn-google-signin')?.addEventListener('click', async () => {
        try {
          await signInWithGoogle();
        } catch (err) {
          setModalMessage(formatFirebaseAuthError(err), true);
        }
      });

      body.querySelector('#l5r-tab-login')?.addEventListener('click', () => {
        authFormMode = 'login';
        renderAccountModalContent();
      });
      body.querySelector('#l5r-tab-register')?.addEventListener('click', () => {
        authFormMode = 'register';
        renderAccountModalContent();
      });

      body.querySelector('#l5r-email-auth-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = body.querySelector('#l5r-auth-email')?.value || '';
        const pwd = body.querySelector('#l5r-auth-password')?.value || '';
        const name = body.querySelector('#l5r-auth-name')?.value || '';
        try {
          if (authFormMode === 'register') {
            await registerWithEmail(email, pwd, name);
          } else {
            await signInWithEmail(email, pwd);
          }
        } catch (err) {
          setModalMessage(formatFirebaseAuthError(err), true);
        }
      });
      return;
    }

    // UTILISATEUR CONNECTÉ
    const u = runtimeState.user;
    const cloudCount = Object.keys(runtimeState.cloudCharacters || {}).length;
    const rawLocal = localStorage.getItem(DOJO_STORAGE_KEY) || localStorage.getItem(LEGACY_DOJO_KEY);
    const localCount = rawLocal ? (JSON.parse(rawLocal) || []).length : 0;

    let roleBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-sky-950/80 border border-sky-500/50 text-sky-300 text-[10px] font-bold">☁️ Dojo Cloud Privé</span>`;
    if (runtimeState.isGm) {
      roleBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-amber-950/90 border border-amber-400 text-amber-300 text-[10px] font-bold">👑 Maître du Jeu (Secrets déverrouillés)</span>`;
    } else if (runtimeState.memberStatus === 'approved') {
      roleBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-emerald-950/90 border border-emerald-500/60 text-emerald-300 text-[10px] font-bold">✅ Membre approuvé de la Table</span>`;
    } else if (runtimeState.memberStatus === 'pending') {
      roleBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-amber-950/80 border border-amber-500/50 text-amber-200 text-[10px] font-bold">⏳ Demande en attente du MJ</span>`;
    } else if (runtimeState.memberStatus === 'revoked') {
      roleBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-red-950/80 border border-red-500/50 text-red-300 text-[10px] font-bold">🚫 Accès Table révoqué</span>`;
    }

    const membersList = Object.values(runtimeState.campaignMembers || {});
    const pendingCount = membersList.filter(m => m?.status === 'pending').length;
    const invitedList = Object.values(runtimeState.invitedPlayers || {});
    const rootPfx = /\/(aides|clans|campagne|admin)\//.test(window.location.pathname) ? '../' : './';

    const pjSpaceHtml = (!runtimeState.isGm && (runtimeState.isApproved || runtimeState.invitedProfile)) ? `
      <div class="p-3.5 rounded-xl bg-gradient-to-br from-emerald-950/35 via-black/60 to-amber-950/25 border border-emerald-500/45 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="font-imperial font-bold text-xs text-emerald-300">
            🏯 Mon Espace PJ${runtimeState.invitedProfile?.samuraiName ? ` — ${escapeHtml(runtimeState.invitedProfile.samuraiName)}` : ''}
          </div>
          ${runtimeState.invitedProfile?.clan ? `<span class="px-2 py-0.5 rounded bg-black/60 border border-amber-500/40 text-amber-200 text-[10px] uppercase font-imperial">${escapeHtml(runtimeState.invitedProfile.clan)}</span>` : ''}
        </div>
        <p class="text-[11px] text-stone-300">
          ${runtimeState.invitedProfile?.school ? `<b>${escapeHtml(runtimeState.invitedProfile.school)}</b> • ` : ''}Accès direct activé pour toute la campagne temps réel :
        </p>
        <div class="grid grid-cols-3 gap-1.5 text-[11px] font-imperial font-bold">
          <a href="${rootPfx}createcharacter.html" class="px-2 py-2 rounded-lg bg-red-950/70 hover:bg-red-900 border border-red-500/45 text-red-100 text-center transition">⚔️ Ma Fiche</a>
          <a href="${rootPfx}table-live.html" class="px-2 py-2 rounded-lg bg-purple-950/70 hover:bg-purple-900 border border-purple-500/45 text-purple-100 text-center transition">卓 Table Live</a>
          <a href="${rootPfx}sessions.html" class="px-2 py-2 rounded-lg bg-emerald-950/70 hover:bg-emerald-900 border border-emerald-500/45 text-emerald-100 text-center transition">暦 Doodle</a>
        </div>
      </div>
    ` : '';

    const gmPanelHtml = runtimeState.isGm ? `
      <div class="p-3.5 rounded-xl bg-amber-950/20 border border-amber-500/40 space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <h3 class="font-imperial font-bold text-xs text-amber-300">👥 Membres de la Table (${membersList.length})</h3>
          <div class="flex items-center gap-1.5">
            ${pendingCount > 0 ? `<span class="px-2 py-0.5 rounded-full bg-amber-500 text-black font-bold text-[10px]">${pendingCount} demande(s)</span>` : ''}
            <button type="button" id="l5r-btn-gm-backup" class="px-2.5 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 border border-amber-500/45 text-amber-200 font-imperial font-bold text-[10px] cursor-pointer transition" title="Télécharger une sauvegarde JSON complète de la campagne Firebase">
              💾 Backup Base (.json)
            </button>
          </div>
        </div>
        ${membersList.length === 0
          ? `<div class="text-[11px] text-stone-400 italic">Aucun joueur ne s'est encore connecté à la table.</div>`
          : `<div class="space-y-1.5 max-h-40 overflow-y-auto">
              ${membersList.map((m) => `
                <div class="p-2 rounded-lg bg-black/55 border border-stone-800 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="font-bold text-stone-200 truncate">${escapeHtml(m.samuraiName || m.displayName || m.email || m.uid)}</div>
                    <div class="text-[10px] text-stone-400 truncate">${escapeHtml(m.email || '')} • <b>${m.status === 'approved' ? '✅ Approuvé' : (m.status === 'pending' ? '⏳ En attente' : '🚫 Révoqué')}</b></div>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    ${m.status !== 'approved'
                      ? `<button type="button" data-gm-member-uid="${escapeHtml(m.uid)}" data-gm-member-status="approved" class="px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-[10px] cursor-pointer">✅ Approuver</button>`
                      : `<button type="button" data-gm-member-uid="${escapeHtml(m.uid)}" data-gm-member-status="revoked" class="px-2 py-1 rounded bg-red-950 hover:bg-red-900 border border-red-600/50 text-red-200 font-bold text-[10px] cursor-pointer">Révoquer</button>`
                    }
                  </div>
                </div>
              `).join('')}
            </div>`
        }

        <div class="pt-2.5 border-t border-amber-500/25 space-y-2">
          <div class="font-imperial font-bold text-[11px] text-emerald-300">🏯 Espaces PJ Pré-Approuvés (${invitedList.length})</div>
          ${invitedList.length > 0 ? `
            <div class="space-y-1 max-h-32 overflow-y-auto">
              ${invitedList.map((inv) => `
                <div class="px-2 py-1.5 rounded bg-black/50 border border-stone-800 flex items-center justify-between gap-2 text-[10px]">
                  <div class="min-w-0">
                    <b class="text-amber-200">${escapeHtml(inv.samuraiName)}</b> <span class="text-stone-400">(${escapeHtml(inv.clan || '')})</span>
                    <div class="text-stone-500 truncate">${escapeHtml(inv.email)}</div>
                  </div>
                  <button type="button" data-gm-remove-invite="${escapeHtml(inv.emailKey || inv.email)}" class="text-stone-500 hover:text-red-400 cursor-pointer shrink-0" title="Retirer l'invitation">✕</button>
                </div>
              `).join('')}
            </div>
          ` : `<div class="text-[10px] text-stone-400 italic">Ajoutez les e-mails de vos joueurs ci-dessous pour pré-créer leur espace PJ (accès auto dès la 1re connexion).</div>`}
          <form id="l5r-gm-invite-form" class="grid grid-cols-12 gap-1.5 text-[11px]">
            <input id="l5r-inv-email" type="email" required placeholder="E-mail du joueur" class="col-span-6 rounded bg-black/70 border border-stone-700 px-2 py-1 text-stone-200" />
            <input id="l5r-inv-name" type="text" required placeholder="Nom PJ (ex: Akira)" class="col-span-4 rounded bg-black/70 border border-stone-700 px-2 py-1 text-amber-200" />
            <select id="l5r-inv-clan" class="col-span-2 rounded bg-black/70 border border-stone-700 px-1 py-1 text-stone-200">
              <option value="crabe">蟹</option>
              <option value="dragon">龍</option>
              <option value="mante">螳</option>
              <option value="grue">鶴</option>
              <option value="lion">獅</option>
              <option value="phenix">鳳</option>
              <option value="scorpion">蠍</option>
              <option value="licorne">麒</option>
            </select>
            <button type="submit" class="col-span-12 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-imperial font-bold text-[10px] cursor-pointer transition">
              + Pré-créer / Mettre à jour cet Espace PJ
            </button>
          </form>
        </div>
      </div>
    ` : '';

    const joinCampaignHtml = (!runtimeState.isGm && runtimeState.memberStatus !== 'approved') ? `
      <div class="p-3.5 rounded-xl bg-black/45 border border-stone-800 space-y-2">
        <div class="font-imperial font-bold text-xs text-amber-200">🏯 Rejoindre la Table des Chroniques</div>
        <p class="text-[11px] text-stone-400">
          ${runtimeState.memberStatus === 'pending'
            ? 'Votre demande a bien été transmise au Maître du Jeu. Dès qu\'il clique sur Approuver, vos outils de campagne temps réel s\'activeront automatiquement.'
            : 'Demandez l\'accès au MJ pour participer au Doodle 2027 en direct, synchroniser votre PJ avec l\'Écran MJ et rejoindre la Table Live.'}
        </p>
        ${runtimeState.memberStatus !== 'pending' ? `
          <button type="button" id="l5r-btn-request-access" class="px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-imperial font-bold text-xs cursor-pointer transition">
            📨 Demander l'accès à la Table de Campagne
          </button>
        ` : ''}
      </div>
    ` : '';

    body.innerHTML = `
      <div id="l5r-account-feedback" class="hidden"></div>

      <div class="p-3.5 rounded-xl bg-black/50 border border-amber-500/30 flex items-center gap-3">
        ${u.photoURL
          ? `<img src="${escapeHtml(u.photoURL)}" alt="" class="w-11 h-11 rounded-full border border-amber-500/60 object-cover shrink-0" />`
          : `<div class="w-11 h-11 rounded-full bg-amber-950 border border-amber-500/60 flex items-center justify-center font-imperial font-bold text-amber-300 text-base shrink-0">${escapeHtml((u.displayName || u.email || 'S')[0].toUpperCase())}</div>`
        }
        <div class="min-w-0 flex-1 space-y-1">
          <div class="font-imperial font-bold text-sm text-amber-200 truncate">${escapeHtml(u.displayName || u.email)}</div>
          <div class="text-[10px] text-stone-400 truncate">${escapeHtml(u.email)}</div>
          <div>${roleBadgeHtml}</div>
        </div>
      </div>

      ${pjSpaceHtml}

      ${joinCampaignHtml}

      <div class="p-3.5 rounded-xl bg-black/45 border border-stone-800 space-y-2.5">
        <div class="flex items-center justify-between">
          <span class="font-imperial font-bold text-xs text-emerald-300">☁️ Mon Dojo Cloud</span>
          <span class="font-mono text-[11px] text-stone-300">${cloudCount} dans le Cloud • ${localCount} sur cet appareil</span>
        </div>
        <p class="text-[11px] text-stone-400">
          Chaque enregistrement dans <b>La Forge</b> est automatiquement synchronisé sur votre compte Firebase et accessible depuis tous vos appareils.
        </p>
        <div class="flex flex-wrap gap-2">
          <button type="button" id="l5r-btn-migrate-dojo" class="px-3 py-1.5 rounded-lg bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/50 text-emerald-200 font-imperial font-bold text-[11px] cursor-pointer transition">
            ☁️ Envoyer mon Dojo local vers le Cloud
          </button>
        </div>
      </div>

      ${gmPanelHtml}

      <div class="pt-2 border-t border-stone-800 flex items-center justify-between">
        <span class="text-[10px] text-stone-500 font-mono">Firebase RTDB • europe-west1</span>
        <button type="button" id="l5r-btn-signout" class="px-3.5 py-1.5 rounded-lg bg-red-950/60 hover:bg-red-900/80 border border-red-700/50 text-red-200 font-imperial font-bold text-xs cursor-pointer transition">
          Se déconnecter
        </button>
      </div>
    `;

    body.querySelector('#l5r-btn-request-access')?.addEventListener('click', async () => {
      try {
        await requestCampaignAccess();
        setModalMessage('Demande envoyée au Maître du Jeu !');
      } catch (err) {
        setModalMessage(err?.message || 'Erreur lors de la demande.', true);
      }
    });

    body.querySelector('#l5r-btn-migrate-dojo')?.addEventListener('click', async () => {
      try {
        const count = await migrateLocalDojoToCloud();
        if (count === 0) {
          setModalMessage('Aucun personnage local à envoyer pour le moment.');
        } else {
          setModalMessage(`${count} samouraï(s) synchronisé(s) dans votre Dojo Cloud !`);
        }
      } catch (err) {
        setModalMessage(err?.message || 'Erreur de synchronisation.', true);
      }
    });

    body.querySelectorAll('[data-gm-member-uid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-gm-member-uid');
        const nextStatus = btn.getAttribute('data-gm-member-status');
        try {
          await approveCampaignMember(uid, nextStatus);
          setModalMessage(nextStatus === 'approved' ? 'Joueur approuvé pour la Table de Campagne !' : 'Accès du joueur révoqué.');
        } catch (err) {
          setModalMessage(err?.message || 'Erreur de mise à jour du membre.', true);
        }
      });
    });

    body.querySelector('#l5r-gm-invite-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = body.querySelector('#l5r-inv-email')?.value || '';
      const samuraiName = body.querySelector('#l5r-inv-name')?.value || '';
      const clan = body.querySelector('#l5r-inv-clan')?.value || 'crabe';
      try {
        await saveInvitedPlayerSpace({ email, samuraiName, clan });
        setModalMessage(`Espace PJ « ${samuraiName} » pré-approuvé dans Firebase !`);
      } catch (err) {
        setModalMessage(err?.message || 'Erreur lors de la création de l\'espace PJ.', true);
      }
    });

    body.querySelectorAll('[data-gm-remove-invite]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await removeInvitedPlayerSpace(btn.getAttribute('data-gm-remove-invite'));
          setModalMessage('Invitation retirée.');
        } catch (err) {
          setModalMessage(err?.message || 'Erreur suppression invitation.', true);
        }
      });
    });

    body.querySelector('#l5r-btn-gm-backup')?.addEventListener('click', async () => {
      try {
        await exportFullFirebaseBackup();
        setModalMessage('Sauvegarde complète JSON de la base Firebase téléchargée !');
      } catch (err) {
        setModalMessage(err?.message || 'Erreur lors de la sauvegarde Firebase.', true);
      }
    });

    body.querySelector('#l5r-btn-signout')?.addEventListener('click', async () => {
      try {
        await signOut();
        closeAccountModal();
      } catch (err) {
        setModalMessage(err?.message || 'Erreur de déconnexion.', true);
      }
    });
  }

  function openAccountModal() {
    ensureAccountModalDom();
    const modal = document.getElementById('l5r-account-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    loadFirebaseSdk().then(() => renderAccountModalContent());
    renderAccountModalContent();
  }

  function closeAccountModal() {
    document.getElementById('l5r-account-modal')?.classList.add('hidden');
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const bootFirebase = () => {
      if (!getConfig()) {
        let tries = 0;
        const timer = setInterval(() => {
          tries++;
          if (getConfig() || tries >= 40) {
            clearInterval(timer);
            loadFirebaseSdk();
          }
        }, 50);
        return;
      }
      loadFirebaseSdk();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootFirebase);
    } else {
      bootFirebase();
    }
  }

  const api = {
    FIREBASE_SDK_VERSION,
    sanitizeFirebaseKey,
    stripUndefinedDeep,
    isGmUser,
    computeNarrativeWoundLabel,
    buildPublicPartySummary,
    buildCampaignRosterEntry,
    mergeLocalAndCloudCharacters,
    computeCloudSyncBadgeState,
    formatFirebaseAuthError,
    normalizeDoodleCloudEntries,
    mergeDoodleResponses,
    applyLiveStateToCharacter,
    buildSkirmishPublicSnapshot,
    mergeCloudRosterIntoGmPcs,
    buildDiceFeedEntry,
    formatDiceFeedList,
    formatPublicPartyList,
    buildProjectionPayload,
    buildWhisperMessage,
    formatWhisperThread,
    buildNextSessionPayload,
    computeSessionCountdownLabel,
    buildRewardLogEntry,
    applyXpRewardToCharacter,
    formatCluesList,
    normalizePartyChest,
    emailToFirebaseKey,
    buildInvitedPlayerEntry,
    normalizeAmbienceState,
    normalizeLiveMapState,
    normalizeCustomNpcPreset,
    init: loadFirebaseSdk,
    getState,
    subscribe,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    signOut,
    requestCampaignAccess,
    approveCampaignMember,
    saveInvitedPlayerSpace,
    removeInvitedPlayerSpace,
    saveCharacterToCloud,
    deleteCharacterFromCloud,
    setCharacterCampaignActive,
    migrateLocalDojoToCloud,
    subscribeDoodle2027,
    saveDoodleEntryToCloud,
    deleteDoodleEntryFromCloud,
    subscribeCampaignRoster,
    subscribeCharacterLiveState,
    updateRosterLiveState,
    syncGmSkirmishToCloud,
    subscribeGmPrivateData,
    saveGmPrivateData,
    exportFullFirebaseBackup,
    subscribePublicParty,
    subscribePublicSkirmish,
    subscribeDiceFeed,
    publishDiceRollToFeed,
    clearDiceFeed,
    subscribeProjection,
    publishProjection,
    clearProjection,
    subscribeMyWhispers,
    subscribeAllWhispers,
    sendWhisper,
    subscribeNextSession,
    confirmNextSession,
    clearNextSession,
    setSessionRsvp,
    subscribeRewardsLog,
    distributeCampaignReward,
    subscribeClues,
    saveClue,
    deleteClue,
    subscribePartyChest,
    updatePartyChestCoins,
    savePartyChestItem,
    deletePartyChestItem,
    subscribeAmbience,
    publishAmbience,
    triggerLiveSfx,
    subscribeLiveMap,
    updatePartyMapPosition,
    saveLiveMapMarker,
    deleteLiveMapMarker,
    saveGmCustomNpcs,
    openAccountModal,
    closeAccountModal
  };

  if (typeof globalScope !== 'undefined') {
    globalScope.L5RFirebase = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
