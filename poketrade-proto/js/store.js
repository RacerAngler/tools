// ==========================================================================
// PokéTrade Board — Local-Only State, Guest Sync & Trade History (Phase 4)
// Zero Backend / No GAS. Calibrated from Phase 1.5 real-device tests.
// ==========================================================================

// Auto-detect prototype environment from URL path (e.g., /poketrade-proto/)
export const IS_PROTO = window.location.pathname.toLowerCase().includes('-proto');

// Centralized App & Schema Version Metadata
export const APP_VERSION = '1.0.0';
export const APP_PROTO_TAG = 'proto.N';
export const APP_BUILD_DATE = '2026-12-06';
export const STATE_SCHEMA_VERSION = 1;
export const APP_DISPLAY_VERSION = IS_PROTO
  ? `v${APP_VERSION}-${APP_PROTO_TAG}`
  : `v${APP_VERSION}`;

export const STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_v1_state'
  : 'poketrade_board_v1_state';

// Confirmed in Phase 1.5 real-device 2-phone QR scan test
export const QR_LIMITS = {
  warn: 65,
  max: 80,
  ecc: 'M'
};

function normalizeTextKey(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function makeItemDedupKey(item) {
  return [
    Number(item?.dex) || 0,
    normalizeTextKey(item?.form || 'normal'),
    normalizeTextKey(item?.formLabel || ''),
    item?.shiny ? '1' : '0',
    item?.bg === 'location' || item?.bg === 'special' ? item.bg : 'none',
    item?.gmax ? '1' : '0',
    item?.move ? '1' : '0',
    normalizeTextKey(item?.note || '')
  ].join('|');
}

function generateGuestId() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  return (
    letters[Math.floor(Math.random() * letters.length)] +
    digits[Math.floor(Math.random() * digits.length)]
  );
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createSampleData() {
  return {
    version: STATE_SCHEMA_VERSION,
    prefs: {
      hostLang: 'ja',
      partnerLang: 'en',
      sortWant: 'recent',
      sortOffer: 'recent'
    },
    profile: {
      nickname: 'ShikiTrainer',
      trainerName: '',
      friendCode: ''
    },
    meta: {
      pokedexCount: 0,
      pokedexSource: 'builtin',
      pokedexUpdatedAt: null,
      tutorialSeen: false,
      lastQrSnapshot: {
        wantIds: [],
        offerIds: [],
        generatedAt: null
      }
    },
    wants: [
      {
        id: 'w_unown_g',
        dex: 201,
        name: { ja: 'アンノーン', en: 'Unown', 'zh-TW': '未知圖騰', 'zh-CN': '未知图腾', ko: '안농', th: 'อันโนน', de: 'Icognito' },
        form: 'G',
        formLabel: 'G',
        shiny: true,
        bg: 'none',
        gmax: false,
        move: false,
        note: '',
        paused: false
      },
      {
        id: 'w_zapdos_g',
        dex: 145,
        name: { ja: 'サンダー', en: 'Zapdos', 'zh-TW': '閃電鳥', 'zh-CN': '闪电鸟', ko: '썬더', th: 'ธันเดอร์', de: 'Zapdos' },
        form: 'galar',
        formLabel: '',
        shiny: false,
        bg: 'none',
        gmax: false,
        move: false,
        note: '',
        paused: false
      }
    ],
    offers: [
      {
        id: 'o_rayquaza',
        dex: 384,
        name: { ja: 'レックウザ', en: 'Rayquaza', 'zh-TW': '烈空坐', 'zh-CN': '烈空坐', ko: '레쿠쟈', th: 'เร็คควอซา', de: 'Rayquaza' },
        form: 'normal',
        formLabel: '',
        shiny: true,
        bg: 'location',
        gmax: false,
        move: true,
        qty: 2,
        note: 'Osaka BG',
        paused: false
      },
      {
        id: 'o_lapras_gmax',
        dex: 131,
        name: { ja: 'ラプラス', en: 'Lapras', 'zh-TW': '拉普拉斯', 'zh-CN': '拉普拉斯', ko: '라프라스', th: 'ลาพลาส', de: 'Lapras' },
        form: 'normal',
        formLabel: '',
        shiny: false,
        bg: 'none',
        gmax: true,
        move: false,
        qty: 1,
        note: '',
        paused: false
      },
      {
        id: 'o_pikachu_costume',
        dex: 25,
        name: { ja: 'ピカチュウ', en: 'Pikachu', 'zh-TW': '皮卡丘', 'zh-CN': '皮卡丘', ko: '피카츄', th: 'พิคาชู', de: 'Pikachu' },
        form: 'costume',
        formLabel: 'Safari Hat',
        shiny: true,
        bg: 'none',
        gmax: false,
        move: false,
        qty: 1,
        note: '',
        paused: false
      }
    ],
    guests: [],
    completedTrades: [],
    translationHistory: [],
    guestSession: {
      id: generateGuestId(),
      nickname: ''
    }
  };
}

export class Store {
  constructor() {
    this.state = this._load();
  }

  _load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return createSampleData();
      const parsed = JSON.parse(raw);
      const base = createSampleData();
      return {
        ...base,
        ...parsed,
        prefs: { ...base.prefs, ...(parsed.prefs || {}) },
        profile: { ...base.profile, ...(parsed.profile || {}) },
        meta: {
          ...base.meta,
          ...(parsed.meta || {}),
          lastQrSnapshot: {
            ...base.meta.lastQrSnapshot,
            ...(parsed.meta?.lastQrSnapshot || {})
          }
        },
        guests: Array.isArray(parsed.guests) ? parsed.guests : [],
        completedTrades: Array.isArray(parsed.completedTrades) ? parsed.completedTrades : [],
        translationHistory: Array.isArray(parsed.translationHistory) ? parsed.translationHistory : [],
        guestSession: {
          id: parsed.guestSession?.id || generateGuestId(),
          nickname: parsed.guestSession?.nickname || ''
        }
      };
    } catch {
      return createSampleData();
    }
  }

  _save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch (err) {
      console.error('Failed to persist state to localStorage:', err);
    }
  }

  getState() {
    return this.state;
  }

  setLanguages({ hostLang, partnerLang }) {
    if (hostLang) this.state.prefs.hostLang = hostLang;
    if (partnerLang) this.state.prefs.partnerLang = partnerLang;
    this._save();
  }

  setSort(type, sortKey) {
    if (type === 'want') this.state.prefs.sortWant = sortKey || 'recent';
    else if (type === 'offer') this.state.prefs.sortOffer = sortKey || 'recent';
    this._save();
  }

  updateProfile({ nickname, trainerName, friendCode }) {
    this.state.profile = {
      nickname: nickname ?? this.state.profile.nickname,
      trainerName: trainerName ?? this.state.profile.trainerName,
      friendCode: friendCode ?? this.state.profile.friendCode
    };
    this._save();
  }

  updatePokedexMeta({ count, source, updatedAt }) {
    this.state.meta.pokedexCount = count;
    this.state.meta.pokedexSource = source;
    this.state.meta.pokedexUpdatedAt = updatedAt;
    this._save();
  }

  markTutorialSeen() {
    this.state.meta.tutorialSeen = true;
    this._save();
  }

  saveQrSnapshot() {
    const activeWants = this.state.wants.filter((w) => !w.paused);
    const activeOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    this.state.meta.lastQrSnapshot = {
      wantIds: activeWants.map((w) => w.id),
      offerIds: activeOffers.map((o) => o.id),
      generatedAt: new Date().toISOString()
    };
    this._save();
    return { activeWants, activeOffers };
  }

  setGuestNickname(nickname) {
    this.state.guestSession.nickname = String(nickname || '').slice(0, 20);
    this._save();
  }

  getQrTargetStats() {
    const activeWants = this.state.wants.filter((w) => !w.paused).length;
    const activeOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1).length;
    const total = activeWants + activeOffers;
    return {
      activeWants,
      activeOffers,
      total,
      warn: QR_LIMITS.warn,
      max: QR_LIMITS.max,
      ecc: QR_LIMITS.ecc,
      isWarn: total >= QR_LIMITS.warn && total <= QR_LIMITS.max,
      isOverMax: total > QR_LIMITS.max
    };
  }

  addItem(type, data) {
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const normalized = {
      dex: Number(data.dex),
      name: data.name,
      form: data.form || 'normal',
      formLabel: String(data.formLabel || '').trim().slice(0, 24),
      shiny: Boolean(data.shiny),
      bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
      gmax: Boolean(data.gmax),
      move: Boolean(data.move),
      note: String(data.note || '').trim().slice(0, 24),
      ...(type === 'offer' ? { qty: Math.max(0, Number(data.qty) || 1) } : {})
    };
    const key = makeItemDedupKey(normalized);
    const existing = list.find((x) => makeItemDedupKey(x) === key);

    if (existing) {
      if (type === 'offer') {
        existing.qty = (Number(existing.qty) || 0) + Math.max(0, Number(normalized.qty) || 1);
      }
      this._save();
      return { item: existing, merged: true };
    }

    const item = {
      id: uid(type === 'want' ? 'w' : 'o'),
      ...normalized,
      paused: false
    };
    list.unshift(item);
    this._save();
    return { item, merged: false };
  }

  addItemsBatch(entries, { mode = 'append', replaceTargets = [] } = {}) {
    if (mode === 'replace') {
      const targetSet = new Set(replaceTargets);
      if (targetSet.has('want')) this.state.wants = [];
      if (targetSet.has('offer')) this.state.offers = [];
    }

    const indexByType = {
      want: new Map(this.state.wants.map((x) => [makeItemDedupKey(x), x])),
      offer: new Map(this.state.offers.map((x) => [makeItemDedupKey(x), x]))
    };

    let added = 0;
    let merged = 0;

    for (const { type, data } of entries) {
      const list = type === 'want' ? this.state.wants : this.state.offers;
      const map = indexByType[type];
      const normalized = {
        dex: Number(data.dex),
        name: data.name,
        form: data.form || 'normal',
        formLabel: String(data.formLabel || '').trim().slice(0, 24),
        shiny: Boolean(data.shiny),
        bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
        gmax: Boolean(data.gmax),
        move: Boolean(data.move),
        note: String(data.note || '').trim().slice(0, 24),
        ...(type === 'offer' ? { qty: Math.max(1, Number(data.qty) || 1) } : {})
      };
      const key = makeItemDedupKey(normalized);
      const existing = map.get(key);

      if (existing) {
        if (type === 'offer') {
          existing.qty = (Number(existing.qty) || 0) + normalized.qty;
        }
        merged++;
      } else {
        const item = {
          id: uid(type === 'want' ? 'w' : 'o'),
          ...normalized,
          paused: false
        };
        list.unshift(item);
        map.set(key, item);
        added++;
      }
    }

    this._save();
    return { added, merged, total: added + merged };
  }

  updateItem(type, id, patch) {
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const item = list.find((x) => x.id === id);
    if (!item) return null;
    item.dex = Number(patch.dex ?? item.dex);
    if (patch.name) item.name = patch.name;
    item.form = patch.form ?? item.form;
    item.formLabel = String(patch.formLabel ?? item.formLabel).trim().slice(0, 24);
    item.shiny = Boolean(patch.shiny);
    item.bg = patch.bg === 'location' || patch.bg === 'special' ? patch.bg : 'none';
    item.gmax = Boolean(patch.gmax);
    item.move = Boolean(patch.move);
    item.note = String(patch.note ?? item.note).trim().slice(0, 24);
    if (type === 'offer' && patch.qty !== undefined) {
      item.qty = Math.max(0, Number(patch.qty) || 0);
    }
    this._save();
    return item;
  }

  deleteItem(type, id) {
    const key = type === 'want' ? 'wants' : 'offers';
    const before = this.state[key].length;
    this.state[key] = this.state[key].filter((x) => x.id !== id);
    if (this.state[key].length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  adjustOfferQty(id, delta) {
    const item = this.state.offers.find((o) => o.id === id);
    if (!item) return;
    item.qty = Math.max(0, (Number(item.qty) || 0) + delta);
    this._save();
  }

  toggleItemPaused(type, id) {
    const list = type === 'want' ? this.state.wants : this.state.offers;
    const item = list.find((x) => x.id === id);
    if (!item) return;
    item.paused = !item.paused;
    this._save();
  }

  // -------------------- Guest Requests & Dynamic Live Matching --------------------
  upsertScannedGuest(decodedReturn) {
    const snap = this.state.meta.lastQrSnapshot || {};
    const currentActiveOffers = this.state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    const currentActiveWants = this.state.wants.filter((w) => !w.paused);

    const offerIdList =
      Array.isArray(snap.offerIds) && snap.offerIds.length > 0
        ? snap.offerIds
        : currentActiveOffers.map((o) => o.id);
    const wantIdList =
      Array.isArray(snap.wantIds) && snap.wantIds.length > 0
        ? snap.wantIds
        : currentActiveWants.map((w) => w.id);

    const requestedOfferIds = (decodedReturn.wantOfferIndices || [])
      .map((idx) => offerIdList[idx])
      .filter(Boolean);
    const matchedWantIds = (decodedReturn.haveWantIndices || [])
      .map((idx) => wantIdList[idx])
      .filter(Boolean);

    const record = {
      guestId: String(decodedReturn.guestId || 'A1').trim(),
      nickname: String(decodedReturn.guestNickname || '').trim(),
      lang: decodedReturn.guestLang || 'en',
      source: 'qr',
      scannedAt: new Date().toISOString(),
      requestedOfferIds: Array.from(new Set(requestedOfferIds)),
      matchedWantIds: Array.from(new Set(matchedWantIds)),
      customOffers: (decodedReturn.customOffers || []).map((c, idx) => ({
        id: `gc_${decodedReturn.guestId}_${idx}_${c.dex}`,
        dex: Number(c.dex),
        form: c.form || 'normal',
        formLabel: c.formLabel || '',
        shiny: Boolean(c.shiny),
        bg: c.bg || 'none',
        gmax: Boolean(c.gmax),
        move: Boolean(c.move),
        note: c.note || ''
      }))
    };

    const existingIdx = this.state.guests.findIndex((g) => g.guestId === record.guestId);
    if (existingIdx >= 0) {
      this.state.guests[existingIdx] = record;
    } else {
      this.state.guests.unshift(record);
    }
    this._save();
    return record;
  }

  deleteGuest(guestId) {
    const before = this.state.guests.length;
    this.state.guests = this.state.guests.filter((g) => g.guestId !== guestId);
    if (this.state.guests.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  evaluateGuestMatch(guest) {
    const offerMap = new Map(this.state.offers.map((o) => [o.id, o]));
    const wantMap = new Map(this.state.wants.map((w) => [w.id, w]));
    const activeWantDexSet = new Set(
      this.state.wants.filter((w) => !w.paused).map((w) => Number(w.dex))
    );

    const requestedOffers = (guest.requestedOfferIds || [])
      .map((id) => offerMap.get(id))
      .filter(Boolean)
      .map((offer) => ({
        item: offer,
        available: (Number(offer.qty) || 0) >= 1 && !offer.paused,
        outOfStock: (Number(offer.qty) || 0) === 0,
        paused: Boolean(offer.paused) && (Number(offer.qty) || 0) >= 1
      }));

    requestedOffers.sort((a, b) => Number(b.available) - Number(a.available));

    const matchedWants = (guest.matchedWantIds || [])
      .map((id) => wantMap.get(id))
      .filter(Boolean)
      .map((want) => ({
        item: want,
        isExactWantMatch: true
      }));

    const customOffers = (guest.customOffers || []).map((c) => ({
      item: c,
      isSpeciesMatch: activeWantDexSet.has(Number(c.dex))
    }));

    const availHostOfferCount = requestedOffers.filter((x) => x.available).length;
    const outOfStockCount = requestedOffers.filter((x) => x.outOfStock).length;
    const matchedWantCount = matchedWants.length;
    const customCount = customOffers.length;
    const customSpeciesMatchCount = customOffers.filter((x) => x.isSpeciesMatch).length;

    const mutualCount = Math.min(availHostOfferCount, matchedWantCount);
    const score =
      mutualCount * 100 +
      (availHostOfferCount > 0 ? customSpeciesMatchCount * 35 : 0) +
      (availHostOfferCount > 0 && customCount > 0 ? 20 : 0) +
      availHostOfferCount * 10 +
      matchedWantCount * 8 +
      customCount * 3;

    return {
      guest,
      requestedOffers,
      matchedWants,
      customOffers,
      stats: {
        availHostOfferCount,
        totalRequestedCount: requestedOffers.length,
        outOfStockCount,
        matchedWantCount,
        customCount,
        customSpeciesMatchCount,
        mutualCount,
        score
      }
    };
  }

  getRankedGuests() {
    return this.state.guests
      .map((g) => this.evaluateGuestMatch(g))
      .sort((a, b) => {
        if (b.stats.score !== a.stats.score) return b.stats.score - a.stats.score;
        return String(b.guest.scannedAt).localeCompare(String(a.guest.scannedAt));
      });
  }

  // -------------------- Completed Trade History, Migration & Undo --------------------
  completeTrade({
    guestId,
    guestNickname = '',
    guestLabel,
    guestLang,
    hostNickname,
    hostOfferId,
    hostOfferSnap,
    guestOfferSnap,
    source = 'qr',
    catalogSnapshot = null
  }) {
    let stockDecremented = false;
    let stockBefore = null;
    let stockAfter = null;

    if (hostOfferId && hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === hostOfferId);
      if (offer && offer.qty > 0) {
        stockBefore = offer.qty;
        offer.qty -= 1;
        stockAfter = offer.qty;
        stockDecremented = true;
      }
    }

    // Automatically migrate active guest from state.guests -> completedTrades
    let archivedGuest = null;
    let migratedFromActive = false;
    let resolvedSource = source || 'qr';
    let resolvedNickname = String(guestNickname || '').trim();

    const activeIdx = this.state.guests.findIndex((g) => g.guestId === guestId);
    if (activeIdx >= 0) {
      const [removed] = this.state.guests.splice(activeIdx, 1);
      archivedGuest = JSON.parse(JSON.stringify(removed));
      migratedFromActive = true;
      resolvedSource = removed.source || resolvedSource || 'qr';
      if (!resolvedNickname && removed.nickname) resolvedNickname = removed.nickname;
    } else if (catalogSnapshot) {
      resolvedSource = 'catalog';
      archivedGuest = {
        guestId: guestId || 'CAT',
        nickname: resolvedNickname,
        lang: guestLang || this.state.prefs.partnerLang || 'en',
        source: 'catalog',
        scannedAt: new Date().toISOString(),
        requestedOfferIds: Array.isArray(catalogSnapshot.requestedOfferIds)
          ? [...catalogSnapshot.requestedOfferIds]
          : [],
        matchedWantIds: Array.isArray(catalogSnapshot.matchedWantIds)
          ? [...catalogSnapshot.matchedWantIds]
          : [],
        customOffers: []
      };
    }

    const record = {
      id: uid('tr'),
      completedAt: new Date().toISOString(),
      source: resolvedSource,
      guestId,
      guestNickname: resolvedNickname,
      guestLabel,
      guestLang: guestLang || this.state.prefs.partnerLang || 'en',
      hostNickname: hostNickname || this.state.profile.nickname || 'Host',
      hostOfferId: hostOfferId || '__other__',
      hostOfferSnap: hostOfferSnap || { isOther: true },
      guestOfferSnap: guestOfferSnap || { isOther: true },
      stockDecremented,
      stockBefore,
      stockAfter,
      migratedFromActive,
      archivedGuest
    };

    this.state.completedTrades.unshift(record);
    this._save();
    return record;
  }

  undoCompletedTrade(tradeId) {
    const idx = this.state.completedTrades.findIndex((tr) => tr.id === tradeId);
    if (idx === -1) return { ok: false, restoredGuest: false };

    const [record] = this.state.completedTrades.splice(idx, 1);
    if (record.stockDecremented && record.hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === record.hostOfferId);
      if (offer) offer.qty += 1;
    }

    // Fully reversible: restore migrated guest back into Active Negotiations
    let restoredGuest = false;
    if (record.migratedFromActive && record.archivedGuest) {
      const alreadyExists = this.state.guests.some(
        (g) => g.guestId === record.archivedGuest.guestId
      );
      if (!alreadyExists) {
        this.state.guests.unshift(JSON.parse(JSON.stringify(record.archivedGuest)));
        restoredGuest = true;
      }
    }

    this._save();
    return { ok: true, restoredGuest };
  }

  // Reopen negotiation with the same partner for a 2nd+ trade
  reopenNegotiationFromTrade(tradeId) {
    const record = this.state.completedTrades.find((tr) => tr.id === tradeId);
    if (!record) return null;

    const partnerLang = record.guestLang || this.state.prefs.partnerLang || 'en';
    const source = record.source || (record.guestId === 'CAT' ? 'catalog' : 'qr');

    // Catalog-origin trades: if multiple candidates remain open Board, otherwise launch Trade Catalog
    if (source === 'catalog') {
      if (record.archivedGuest) {
        const evalEntry = this.evaluateGuestMatch(record.archivedGuest);
        const remainingOffers = evalEntry.requestedOffers.filter((r) => r.available);
        const hasMultipleChoices =
          remainingOffers.length >= 2 ||
          (remainingOffers.length >= 1 && evalEntry.matchedWants.length >= 2);
        if (hasMultipleChoices) {
          return { action: 'board', entry: evalEntry, partnerLang };
        }
      }
      return { action: 'catalog', partnerLang };
    }

    // QR-origin trades: restore guest into Active Negotiations (if migrated) & evaluate with live stock
    let guest = this.state.guests.find((g) => g.guestId === record.guestId);
    if (!guest && record.archivedGuest) {
      guest = JSON.parse(JSON.stringify(record.archivedGuest));
      guest.source = guest.source || 'qr';
      this.state.guests.unshift(guest);
      this._save();
    }
    if (guest) {
      return {
        action: 'board',
        entry: this.evaluateGuestMatch(guest),
        partnerLang: guest.lang || partnerLang
      };
    }

    return { action: 'catalog', partnerLang };
  }

  addTranslationHistory(entry) {
    if (!Array.isArray(this.state.translationHistory)) {
      this.state.translationHistory = [];
    }
    this.state.translationHistory.unshift({
      src: String(entry.src || '').slice(0, 160),
      out: String(entry.out || '').slice(0, 200),
      srcLang: entry.srcLang || 'ja',
      outLang: entry.outLang || 'en',
      at: new Date().toISOString()
    });
    if (this.state.translationHistory.length > 5) {
      this.state.translationHistory = this.state.translationHistory.slice(0, 5);
    }
    this._save();
  }

  exportBackupJson() {
    return JSON.stringify(
      {
        app: 'PokeTradeBoard',
        appVersion: APP_DISPLAY_VERSION,
        buildDate: APP_BUILD_DATE,
        schemaVersion: STATE_SCHEMA_VERSION,
        env: IS_PROTO ? 'proto' : 'prod',
        exportedAt: new Date().toISOString(),
        data: this.state
      },
      null,
      2
    );
  }

  importBackupJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    const payload = parsed?.app === 'PokeTradeBoard' && parsed?.data ? parsed.data : parsed;
    if (!payload || !Array.isArray(payload.wants) || !Array.isArray(payload.offers)) {
      throw new Error('Invalid backup structure');
    }
    const base = createSampleData();
    this.state = {
      ...base,
      ...payload,
      prefs: { ...base.prefs, ...(payload.prefs || {}) },
      profile: { ...base.profile, ...(payload.profile || {}) }
    };
    this._save();
  }

  resetToSampleData() {
    this.state = createSampleData();
    this._save();
  }
}
