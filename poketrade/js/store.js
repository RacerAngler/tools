// ==========================================================================
// PokéTrade Board — Local-Only State & Persistence Store (Phase 2)
// Zero Backend / No GAS. Calibrated from Phase 1.5 real-device tests.
// ==========================================================================

const STORAGE_KEY = 'poketrade_board_v1_state';

// Confirmed in Phase 1.5 real-device 2-phone QR scan test
export const QR_LIMITS = {
  warn: 65,
  max: 80,
  ecc: 'M'
};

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
    version: 1,
    prefs: {
      hostLang: 'ja',
      partnerLang: 'en'
    },
    profile: {
      nickname: 'ShikiTrainer',
      trainerName: '',
      friendCode: ''
    },
    meta: {
      pokedexCount: 0,
      pokedexSource: 'builtin',
      pokedexUpdatedAt: null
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
        meta: { ...base.meta, ...(parsed.meta || {}) },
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

  setGuestNickname(nickname) {
    this.state.guestSession.nickname = String(nickname || '').slice(0, 20);
    this._save();
  }

  // Host Want/Offer auto-QR inclusion calculation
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
    const item = {
      id: uid(type === 'want' ? 'w' : 'o'),
      dex: Number(data.dex),
      name: data.name,
      form: data.form || 'normal',
      formLabel: String(data.formLabel || '').trim().slice(0, 24),
      shiny: Boolean(data.shiny),
      bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
      gmax: Boolean(data.gmax),
      move: Boolean(data.move),
      note: String(data.note || '').trim().slice(0, 24),
      paused: false,
      ...(type === 'offer' ? { qty: Math.max(0, Number(data.qty) || 1) } : {})
    };
    list.unshift(item);
    this._save();
    return item;
  }

  addItemsBatch(entries) {
    let added = 0;
    for (const { type, data } of entries) {
      const list = type === 'want' ? this.state.wants : this.state.offers;
      list.unshift({
        id: uid(type === 'want' ? 'w' : 'o'),
        dex: Number(data.dex),
        name: data.name,
        form: data.form || 'normal',
        formLabel: String(data.formLabel || '').trim().slice(0, 24),
        shiny: Boolean(data.shiny),
        bg: data.bg === 'location' || data.bg === 'special' ? data.bg : 'none',
        gmax: Boolean(data.gmax),
        move: Boolean(data.move),
        note: String(data.note || '').trim().slice(0, 24),
        paused: false,
        ...(type === 'offer' ? { qty: Math.max(1, Number(data.qty) || 1) } : {})
      });
      added++;
    }
    this._save();
    return added;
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

  completeTrade({ guestId, guestLabel, hostOfferId, hostOfferLabel, guestOfferLabel }) {
    let stockDecremented = false;
    if (hostOfferId && hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === hostOfferId);
      if (offer && offer.qty > 0) {
        offer.qty -= 1;
        stockDecremented = true;
      }
    }
    const record = {
      id: uid('tr'),
      completedAt: new Date().toISOString(),
      guestId,
      guestLabel,
      hostOfferId: hostOfferId || '__other__',
      hostOfferLabel,
      guestOfferLabel,
      stockDecremented
    };
    this.state.completedTrades.unshift(record);
    this._save();
    return record;
  }

  undoCompletedTrade(tradeId) {
    const idx = this.state.completedTrades.findIndex((tr) => tr.id === tradeId);
    if (idx === -1) return false;
    const [record] = this.state.completedTrades.splice(idx, 1);
    if (record.stockDecremented && record.hostOfferId !== '__other__') {
      const offer = this.state.offers.find((o) => o.id === record.hostOfferId);
      if (offer) offer.qty += 1;
    }
    this._save();
    return true;
  }

  exportBackupJson() {
    return JSON.stringify(
      {
        app: 'PokeTradeBoard',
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
