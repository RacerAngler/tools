// ==========================================================================
// PokéTrade Board — Trade Board, Negotiation Drawer, Friend Exchange,
// Live Interpreter & Illustrated Tutorial (Phase 4)
// ==========================================================================

import {
  SUPPORTED_LANGS,
  NEGOTIATION_PHRASES,
  t,
  getFormLabel,
  getSpeechLocale
} from './i18n.js';
import { getSpecialFormLabel, getSpriteUrl } from './pokedex.js';
import { renderQrToCanvas } from './qr.js';

const BASE_FORMS = ['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume'];

const MYMEMORY_LANG_MAP = {
  ja: 'ja-JP',
  en: 'en-US',
  'zh-TW': 'zh-TW',
  'zh-CN': 'zh-CN',
  ko: 'ko-KR',
  th: 'th-TH',
  de: 'de-DE'
};

const GOOGLE_TRANSLATE_LANG_MAP = {
  ja: 'ja',
  en: 'en',
  'zh-TW': 'zh-TW',
  'zh-CN': 'zh-CN',
  ko: 'ko',
  th: 'th',
  de: 'de'
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveDisplayForm(item, lang) {
  if (!item || !item.form || item.form === 'normal') return '';
  if (BASE_FORMS.includes(item.form)) {
    if (item.form === 'costume' && item.formLabel) return item.formLabel;
    return getFormLabel(item.form, lang);
  }
  const sp = getSpecialFormLabel(item.dex, item.form);
  if (sp) return sp;
  return item.formLabel || item.form;
}

function formatFriendCode(raw) {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 12);
  if (!digits) return '';
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

// Inline SVG illustrations for the 3-step offline QR tutorial
const TUTORIAL_SVGS = [
  // Step 1: Offline Host QR
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="22" width="76" height="86" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="38" y="34" width="52" height="52" rx="4" fill="#ECE8DE" stroke="#14171F" stroke-width="1.5"/>
    <rect x="44" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="70" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="44" y="66" width="14" height="14" fill="#14171F"/>
    <rect x="64" y="60" width="8" height="8" fill="#E63946"/>
    <rect x="76" y="72" width="8" height="8" fill="#14171F"/>
    <circle cx="64" cy="96" r="4" fill="#E63946"/>
    <path d="M114 65 L142 65" stroke="#0D9488" stroke-width="3" stroke-dasharray="5 4"/>
    <polygon points="142,59 152,65 142,71" fill="#0D9488"/>
    <rect x="160" y="28" width="76" height="32" rx="8" fill="#E0F7F4" stroke="#0D9488" stroke-width="2"/>
    <text x="198" y="48" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">7 LANGS</text>
    <rect x="160" y="70" width="76" height="32" rx="8" fill="#FFF5D6" stroke="#D99B00" stroke-width="2"/>
    <text x="198" y="90" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">OFFLINE QR</text>
  </svg>`,
  // Step 2: Partner picks & returns QR
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="20" width="74" height="90" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="35" y="31" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0D9488" stroke-width="1.5"/>
    <circle cx="44" cy="40" r="4" fill="#0D9488"/>
    <rect x="52" y="38" width="32" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="55" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0D9488" stroke-width="1.5"/>
    <circle cx="44" cy="64" r="4" fill="#0D9488"/>
    <rect x="52" y="62" width="28" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="81" width="56" height="18" rx="5" fill="#E63946"/>
    <text x="63" y="93" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">RETURN QR</text>
    <path d="M112 65 L146 65" stroke="#14171F" stroke-width="3"/>
    <polygon points="146,59 156,65 146,71" fill="#14171F"/>
    <rect x="164" y="22" width="70" height="86" rx="10" fill="#14171F"/>
    <rect x="174" y="34" width="50" height="48" rx="4" fill="#2A3142" stroke="#0D9488" stroke-width="2"/>
    <line x1="176" y1="58" x2="222" y2="58" stroke="#E63946" stroke-width="2"/>
    <text x="199" y="98" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">SCAN</text>
  </svg>`,
  // Step 3: Trade Board -> Handshake -> Private Friend Code
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="22" y="26" width="66" height="58" rx="8" fill="#FFF1F2" stroke="#E63946" stroke-width="2.5"/>
    <circle cx="55" cy="48" r="12" fill="#E63946" opacity="0.2" stroke="#E63946" stroke-width="1.5"/>
    <text x="55" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#14171F">HOST</text>
    <text x="108" y="61" text-anchor="middle" font-size="22" font-weight="900" fill="#14171F">⇄</text>
    <rect x="128" y="26" width="66" height="58" rx="8" fill="#E0F7F4" stroke="#0D9488" stroke-width="2.5"/>
    <circle cx="161" cy="48" r="12" fill="#0D9488" opacity="0.2" stroke="#0D9488" stroke-width="1.5"/>
    <text x="161" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#14171F">GUEST</text>
    <rect x="202" y="34" width="40" height="42" rx="8" fill="#FFF5D6" stroke="#D99B00" stroke-width="2"/>
    <text x="222" y="60" text-anchor="middle" font-size="18">🤝</text>
    <rect x="22" y="93" width="220" height="20" rx="6" fill="#14171F"/>
    <text x="132" y="106" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">STOCK -1  ·  PRIVATE FRIEND CODE</text>
  </svg>`
];

export class BoardAndToolsUI {
  constructor({ store, pokedex, showToast, openPhraseCard, onStateChanged, onGoSettings }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openPhraseCard = openPhraseCard;
    this.onStateChanged = onStateChanged;
    this.onGoSettings = onGoSettings;

    // Trade Board state
    this.board = {
      mode: 'active', // 'active' | 'readonly'
      guestId: null,
      tradeRecordId: null,
      flipped: false,
      selectedHostKey: null,  // offer.id or '__other__'
      selectedGuestKey: null, // itemKey or '__other__'
      hostItems: [],
      guestItems: [],
      hostNick: 'Host',
      guestLabel: '',
      partnerLang: 'en'
    };

    // Friend modal flip
    this.friendFlipped = false;

    // Interpreter state
    this.transReverse = false; // false: hostLang -> partnerLang, true: partnerLang -> hostLang
    this.lastTranslation = { src: '', out: '', outLang: 'en', srcLang: 'ja' };

    // Tutorial state
    this.tutStep = 0;
    this.tutLang = 'ja';

    this._bindEvents();
  }

  get hostLang() {
    return this.store.getState().prefs.hostLang;
  }

  get partnerLang() {
    return this.store.getState().prefs.partnerLang;
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  // ==========================================================================
  // 1. TRADE BOARD (Active & Read-Only)
  // ==========================================================================
  openActiveBoard(guestEntry) {
    const state = this.store.getState();
    const g = guestEntry.guest;
    const hostNick = state.profile.nickname || 'Host';
    const guestLabel = g.nickname ? `[${g.guestId}] ${g.nickname}` : `[${g.guestId}]`;

    // Build Host Offers side (requested by guest)
    const hostItems = guestEntry.requestedOffers.map((r) => ({
      key: r.item.id,
      item: r.item,
      available: r.available,
      outOfStock: r.outOfStock,
      paused: r.paused,
      qty: r.item.qty
    }));

    // Build Guest Offers side (matched host wants + guest custom offers)
    const guestItems = [
      ...guestEntry.matchedWants.map((w) => ({
        key: `w:${w.item.id}`,
        item: w.item,
        isCustom: false,
        isSpeciesMatch: false
      })),
      ...guestEntry.customOffers.map((c) => ({
        key: `c:${c.item.id}`,
        item: c.item,
        isCustom: true,
        isSpeciesMatch: c.isSpeciesMatch
      }))
    ];

    this.board = {
      mode: 'active',
      guestId: g.guestId,
      tradeRecordId: null,
      flipped: false,
      selectedHostKey: null,
      selectedGuestKey: null,
      hostItems,
      guestItems,
      hostNick,
      guestLabel,
      partnerLang: g.lang || state.prefs.partnerLang || 'en'
    };

    this._renderBoard();
    this._el('#modal-trade-board').hidden = false;
  }

  openReadOnlyBoard(record) {
    const hostItems = record.hostOfferSnap?.isOther
      ? []
      : [{ key: record.hostOfferId, item: record.hostOfferSnap, available: true, outOfStock: false, qty: null }];

    const guestItems = record.guestOfferSnap?.isOther
      ? []
      : [{ key: 'ro_guest', item: record.guestOfferSnap, isCustom: false, isSpeciesMatch: false }];

    this.board = {
      mode: 'readonly',
      guestId: record.guestId,
      tradeRecordId: record.id,
      flipped: false,
      selectedHostKey: record.hostOfferSnap?.isOther ? '__other__' : record.hostOfferId,
      selectedGuestKey: record.guestOfferSnap?.isOther ? '__other__' : 'ro_guest',
      hostItems,
      guestItems,
      hostNick: record.hostNickname || this.store.getState().profile.nickname || 'Host',
      guestLabel: record.guestLabel || `[${record.guestId}]`,
      partnerLang: record.guestLang || this.partnerLang
    };

    this._renderBoard();
    this._el('#modal-trade-board').hidden = false;
  }

  _formatItemName(item, lang) {
    if (!item || item.isOther) return t('otherAnyLabel', lang);
    const names = item.name || this.pokedex.getNames(item.dex);
    return names[lang] || names.en || `#${item.dex}`;
  }

  _renderBoardCard(entry, side, isSelected, pLang, hLang, disabled) {
    const item = entry.item;
    const pName = this._formatItemName(item, pLang);
    const hName = this._formatItemName(item, hLang);
    const formP = resolveDisplayForm(item, pLang);
    const meta = [formP, item.note].filter(Boolean).join(' · ');
    const sprite = getSpriteUrl(item.dex, item.shiny);

    const badges = [
      item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
      item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
      item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
      item.gmax ? `<span class="tag">👑</span>` : '',
      item.move ? `<span class="tag">⚔️</span>` : '',
      entry.isCustom ? `<span class="tag tag-custom">${escapeHtml(t('detailTagCustom', pLang))}</span>` : '',
      entry.outOfStock ? `<span class="tag tag-out">${escapeHtml(t('badgeOutOfStock', pLang))}</span>` : '',
      entry.qty !== null && entry.qty !== undefined && !entry.outOfStock
        ? `<span class="mono stock-pill">×${entry.qty}</span>`
        : ''
    ].join('');

    return `
      <button class="board-card ${isSelected ? 'is-highlighted' : ''} ${disabled ? 'is-disabled' : ''}"
              data-board-side="${side}" data-board-key="${escapeHtml(entry.key)}"
              type="button" ${disabled ? 'disabled' : ''}>
        <div class="sprite-wrap ${item.shiny ? 'is-shiny' : ''}">
          <img class="poke-sprite" src="${sprite}" alt="" loading="lazy"
               onerror="this.style.display='none';this.nextElementSibling.hidden=false;">
          <span class="sprite-fallback mono" hidden>#${item.dex}</span>
        </div>
        <div class="board-card-body">
          <div class="board-card-primary">${escapeHtml(pName)}</div>
          ${hLang !== pLang ? `<div class="board-card-sub">${escapeHtml(hName)}</div>` : ''}
          ${meta ? `<div class="poke-meta">${escapeHtml(meta)}</div>` : ''}
          <div class="tag-row" style="margin-top:3px;">${badges}</div>
        </div>
        <span class="board-pick-indicator">${isSelected ? '★' : ''}</span>
      </button>
    `;
  }

  _renderOtherCard(side, isSelected, pLang, hLang, isReadOnly) {
    const pText = t('otherAnyLabel', pLang);
    const hText = t('otherAnyLabel', hLang);
    return `
      <button class="board-card board-card-other ${isSelected ? 'is-highlighted' : ''}"
              data-board-side="${side}" data-board-key="__other__"
              type="button" ${isReadOnly ? 'disabled' : ''}>
        <div class="board-other-icon">＋</div>
        <div class="board-card-body">
          <div class="board-card-primary">${escapeHtml(pText)}</div>
          ${hLang !== pLang ? `<div class="board-card-sub">${escapeHtml(hText)}</div>` : ''}
        </div>
        <span class="board-pick-indicator">${isSelected ? '★' : ''}</span>
      </button>
    `;
  }

  _renderBoard() {
    const b = this.board;
    const hLang = this.hostLang;
    const pLang = b.partnerLang;
    const isRO = b.mode === 'readonly';

    const surface = this._el('#trade-board-rotatable');
    surface.classList.toggle('is-flipped', b.flipped);

    // Header: Trade Board / 交換ボード
    const pTitle = t('tradeBoardTitle', pLang);
    const hTitle = t('tradeBoardTitle', hLang);
    this._el('#board-title-primary').textContent =
      pLang === hLang ? pTitle : `${pTitle} / ${hTitle}`;

    const roBadge = this._el('#board-readonly-badge');
    roBadge.hidden = !isRO;
    roBadge.textContent = t('boardReadOnlyBadge', hLang);

    const hintEl = this._el('#board-hint');
    hintEl.hidden = isRO;
    hintEl.textContent = t('boardHintSelect', hLang);

    // Explicit Named Ownership Headers (Partner's Language primary + My Language subtitle)
    this._el('#board-host-head-p').textContent = t('boardHostOffers', pLang, { name: b.hostNick });
    this._el('#board-host-head-h').textContent =
      pLang === hLang ? '' : t('boardHostOffers', hLang, { name: b.hostNick });

    this._el('#board-guest-head-p').textContent = t('boardGuestOffers', pLang, { name: b.guestLabel });
    this._el('#board-guest-head-h').textContent =
      pLang === hLang ? '' : t('boardGuestOffers', hLang, { name: b.guestLabel });

    // Host Offers panel
    const hostCards = b.hostItems.map((entry) =>
      this._renderBoardCard(
        entry,
        'host',
        b.selectedHostKey === entry.key,
        pLang,
        hLang,
        isRO || entry.outOfStock
      )
    );
    if (!isRO || b.selectedHostKey === '__other__') {
      hostCards.push(
        this._renderOtherCard('host', b.selectedHostKey === '__other__', pLang, hLang, isRO)
      );
    }
    this._el('#board-host-list').innerHTML = hostCards.join('');

    // Guest Offers panel
    const guestCards = b.guestItems.map((entry) =>
      this._renderBoardCard(
        entry,
        'guest',
        b.selectedGuestKey === entry.key,
        pLang,
        hLang,
        isRO
      )
    );
    if (!isRO || b.selectedGuestKey === '__other__') {
      guestCards.push(
        this._renderOtherCard('guest', b.selectedGuestKey === '__other__', pLang, hLang, isRO)
      );
    }
    this._el('#board-guest-list').innerHTML = guestCards.join('');

    // Footer buttons (Active vs Read-Only)
    this._el('#board-footer-active').hidden = isRO;
    this._el('#board-footer-readonly').hidden = !isRO;

    if (!isRO) {
      this._el('#btn-board-phrases').textContent = t('boardBtnPhrases', hLang);
      const agreeBtn = this._el('#btn-board-agree');
      agreeBtn.textContent = t('boardBtnAgree', hLang);
      agreeBtn.disabled = !(b.selectedHostKey && b.selectedGuestKey);
    } else {
      this._el('#btn-board-ro-friend').textContent = t('boardBtnFriendScreen', hLang);
      this._el('#btn-board-ro-undo').textContent = t('boardBtnUndoTrade', hLang);
    }
  }

  _speakHighlightedPair() {
    const b = this.board;
    if (!('speechSynthesis' in window)) return;
    if (!b.selectedHostKey || !b.selectedGuestKey) {
      this.showToast(t('boardSpeakNeedPick', this.hostLang));
      return;
    }
    const pLang = b.partnerLang;
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);
    const hostPoke = hostEntry ? this._formatItemName(hostEntry.item, pLang) : t('otherAnyLabel', pLang);
    const guestPoke = guestEntry ? this._formatItemName(guestEntry.item, pLang) : t('otherAnyLabel', pLang);

    const sentence = t('boardSpeakPair', pLang, {
      host: b.hostNick,
      hostPoke,
      guest: b.guestLabel,
      guestPoke
    });
    const u = new SpeechSynthesisUtterance(sentence);
    u.lang = getSpeechLocale(pLang);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  // -------------------- In-Board Negotiation Drawer --------------------
  _openNegotiationDrawer() {
    const hLang = this.hostLang;
    const pLang = this.board.partnerLang;
    this._el('#board-drawer-title').textContent = t('boardDrawerTitle', hLang);
    this._el('#board-drawer-list').innerHTML = NEGOTIATION_PHRASES.map((p) => `
      <button class="phrase-item" data-drawer-phrase="${p.id}" type="button">
        <span class="phrase-item-host">${escapeHtml(p.text[hLang])}</span>
        <span class="phrase-item-partner">${escapeHtml(p.text[pLang])}</span>
      </button>
    `).join('');
    this._el('#board-drawer-backdrop').hidden = false;
  }

  // -------------------- Confirm & Handshake Deal Flow --------------------
  _openAgreeConfirm() {
    const b = this.board;
    const hLang = this.hostLang;
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);

    const hostPokeName = hostEntry ? this._formatItemName(hostEntry.item, hLang) : t('otherAnyLabel', hLang);
    const guestPokeName = guestEntry ? this._formatItemName(guestEntry.item, hLang) : t('otherAnyLabel', hLang);

    this._el('#confirm-trade-title').textContent = t('boardConfirmTitle', hLang);
    this._el('#confirm-trade-pair').innerHTML = `
      <div class="confirm-side">
        <span class="field-label">${escapeHtml(t('boardHostOffers', hLang, { name: b.hostNick }))}</span>
        <strong>${escapeHtml(hostPokeName)}</strong>
      </div>
      <div class="confirm-arrow">⇄</div>
      <div class="confirm-side">
        <span class="field-label">${escapeHtml(t('boardGuestOffers', hLang, { name: b.guestLabel }))}</span>
        <strong>${escapeHtml(guestPokeName)}</strong>
      </div>
    `;

    const stockEl = this._el('#confirm-trade-stock');
    if (hostEntry && typeof hostEntry.item.qty === 'number') {
      const before = hostEntry.item.qty;
      const after = Math.max(0, before - 1);
      stockEl.textContent = t('boardConfirmStockChange', hLang, {
        name: hostPokeName,
        before,
        after
      });
    } else {
      stockEl.textContent = t('boardConfirmNoStockChange', hLang);
    }

    this._el('#btn-confirm-trade-cancel').textContent = t('btnCancel', hLang);
    this._el('#btn-confirm-trade-go').textContent = t('boardConfirmProceed', hLang);
    this._el('#modal-trade-confirm').hidden = false;
  }

  _executeTradeCompletion() {
    const b = this.board;
    const hLang = this.hostLang;
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);

    const makeSnap = (entry) => {
      if (!entry) return { isOther: true };
      const it = entry.item;
      return {
        isOther: false,
        dex: it.dex,
        name: it.name || this.pokedex.getNames(it.dex),
        form: it.form || 'normal',
        formLabel: it.formLabel || '',
        shiny: Boolean(it.shiny),
        bg: it.bg || 'none',
        gmax: Boolean(it.gmax),
        move: Boolean(it.move),
        note: it.note || ''
      };
    };

    const record = this.store.completeTrade({
      guestId: b.guestId,
      guestLabel: b.guestLabel,
      guestLang: b.partnerLang,
      hostNickname: b.hostNick,
      hostOfferId: hostEntry ? hostEntry.item.id : '__other__',
      hostOfferSnap: makeSnap(hostEntry),
      guestOfferSnap: makeSnap(guestEntry)
    });

    this._el('#modal-trade-confirm').hidden = true;
    this.onStateChanged();

    // Show celebratory Handshake Overlay
    this._el('#handshake-title').textContent = t('boardHandshakeTitle', hLang);
    this._el('#handshake-sub').textContent = t('boardHandshakeSub', hLang);
    this._el('#handshake-pair-badge').textContent =
      `${this._formatItemName(record.hostOfferSnap, hLang)} ⇄ ${this._formatItemName(record.guestOfferSnap, hLang)}`;
    this._el('#btn-handshake-friend').textContent = t('boardHandshakeBtnFriend', hLang);
    this._el('#btn-handshake-close').textContent = t('boardHandshakeBtnClose', hLang);
    this._el('#modal-handshake').hidden = false;
  }

  // ==========================================================================
  // 2. HOST PRIVATE FRIEND EXCHANGE SCREEN
  // ==========================================================================
  openFriendExchangeScreen() {
    const lang = this.hostLang;
    const profile = this.store.getState().profile;
    const digits = String(profile.friendCode || '').replace(/\D/g, '');
    const formatted = formatFriendCode(digits);

    this.friendFlipped = false;
    this._el('#friend-card-rotatable').classList.remove('is-flipped');

    this._el('#friend-modal-title').textContent = t('friendModalTitle', lang);
    this._el('#friend-privacy-banner').textContent = t('friendPrivacyBanner', lang);
    this._el('#lbl-friend-trainer').textContent = t('friendTrainerLabel', lang);
    this._el('#lbl-friend-code').textContent = t('friendCodeLabel', lang);

    this._el('#val-friend-trainer').textContent = profile.trainerName || t('friendNotSet', lang);
    this._el('#val-friend-code').textContent = formatted || t('friendNotSet', lang);

    const qrStage = this._el('#friend-qr-stage');
    const copyBtn = this._el('#btn-copy-friend-code');
    const settingsBtn = this._el('#btn-friend-open-settings');

    if (digits.length === 12) {
      qrStage.hidden = false;
      copyBtn.hidden = false;
      settingsBtn.hidden = true;
      copyBtn.textContent = t('btnCopyFriendCode', lang);
      this._el('#friend-qr-hint').textContent = t('friendQrHint', lang);
      renderQrToCanvas(this._el('#friend-code-qr-canvas'), digits, { ecc: 'M', targetSize: 220 });
    } else {
      qrStage.hidden = true;
      copyBtn.hidden = digits.length === 0;
      copyBtn.textContent = t('btnCopyFriendCode', lang);
      settingsBtn.hidden = false;
      settingsBtn.textContent = t('friendOpenSettingsBtn', lang);
    }

    this._el('#modal-friend-exchange').hidden = false;
  }

  // ==========================================================================
  // 3. LIVE TEXT & VOICE INTERPRETER (Negotiate Tab)
  // ==========================================================================
  renderInterpreter() {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const fromLang = this.transReverse ? pLang : hLang;
    const toLang = this.transReverse ? hLang : pLang;

    const fromObj = SUPPORTED_LANGS.find((l) => l.code === fromLang);
    const toObj = SUPPORTED_LANGS.find((l) => l.code === toLang);

    this._el('#trans-section-title').textContent = t('transSectionTitle', hLang);
    this._el('#trans-privacy-tip').textContent = t('transPrivacyTip', hLang);
    this._el('#btn-trans-dir').textContent = `${fromObj.flag} ${fromObj.nativeName} → ${toObj.flag} ${toObj.nativeName}`;
    this._el('#input-trans-text').placeholder = t('transPlaceholder', hLang);
    this._el('#btn-run-translate').textContent = t('btnTranslate', hLang);
    this._el('#btn-google-translate').textContent = t('btnOpenGoogleTrans', hLang);
    this._el('#btn-trans-show-large').textContent = t('btnShowLargeCard', hLang);
    this._el('#phrases-section-title').textContent = t('phrasesSectionTitle', hLang);
  }

  async _runTranslation() {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const fromLang = this.transReverse ? pLang : hLang;
    const toLang = this.transReverse ? hLang : pLang;
    const text = this._el('#input-trans-text').value.trim();

    if (!text) {
      this.showToast(t('transEmptyError', hLang));
      return;
    }

    const outBox = this._el('#trans-result-box');
    const outText = this._el('#trans-result-text');
    const largeBtn = this._el('#btn-trans-show-large');

    outBox.hidden = false;
    outText.textContent = t('transLoading', hLang);
    largeBtn.hidden = true;

    try {
      const sl = MYMEMORY_LANG_MAP[fromLang] || 'en-US';
      const tl = MYMEMORY_LANG_MAP[toLang] || 'en-US';
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(`${sl}|${tl}`)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const translated = json?.responseData?.translatedText;
      if (!translated) throw new Error('Empty translation');

      this.lastTranslation = { src: text, out: translated, srcLang: fromLang, outLang: toLang };
      outText.textContent = translated;
      largeBtn.hidden = false;
    } catch {
      outText.textContent = t('transError', hLang);
      largeBtn.hidden = true;
    }
  }

  _openGoogleTranslate() {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const fromLang = this.transReverse ? pLang : hLang;
    const toLang = this.transReverse ? hLang : pLang;
    const text = this._el('#input-trans-text').value.trim();
    const sl = GOOGLE_TRANSLATE_LANG_MAP[fromLang] || 'auto';
    const tl = GOOGLE_TRANSLATE_LANG_MAP[toLang] || 'en';
    const url = `https://translate.google.com/?sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&text=${encodeURIComponent(text)}&op=translate`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  _startInterpreterVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.showToast(t('toastVoiceNotSupported', this.hostLang));
      return;
    }
    const fromLang = this.transReverse ? this.partnerLang : this.hostLang;
    const rec = new SR();
    rec.lang = getSpeechLocale(fromLang);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.showToast(t('toastVoiceListening', this.hostLang));
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      this._el('#input-trans-text').value = transcript;
      if (transcript) this._runTranslation();
    };
    rec.onerror = () => {};
    rec.start();
  }

  // ==========================================================================
  // 4. ILLUSTRATED INTERACTIVE TUTORIAL MODAL (Host = My Lang / Guest = Partner Lang)
  // ==========================================================================
  openTutorial(lang) {
    this.tutLang = lang || this.hostLang;
    this.tutStep = 0;
    this._renderTutorial();
    this._el('#modal-tutorial').hidden = false;
  }

  _renderTutorial() {
    const lang = this.tutLang;
    const step = this.tutStep;
    const steps = [
      { title: t('tutStep1Title', lang), body: t('tutStep1Body', lang), svg: TUTORIAL_SVGS[0] },
      { title: t('tutStep2Title', lang), body: t('tutStep2Body', lang), svg: TUTORIAL_SVGS[1] },
      { title: t('tutStep3Title', lang), body: t('tutStep3Body', lang), svg: TUTORIAL_SVGS[2] }
    ];
    const cur = steps[step];

    this._el('#tutorial-modal-title').textContent = t('tutorialTitle', lang);
    this._el('#tutorial-svg-wrap').innerHTML = cur.svg;
    this._el('#tutorial-step-title').textContent = cur.title;
    this._el('#tutorial-step-body').textContent = cur.body;

    this._el('#tutorial-dots').innerHTML = steps
      .map((_, i) => `<span class="tut-dot ${i === step ? 'is-active' : ''}"></span>`)
      .join('');

    this._el('#btn-tut-skip').textContent = t('btnSkip', lang);
    const prevBtn = this._el('#btn-tut-prev');
    prevBtn.textContent = t('btnPrev', lang);
    prevBtn.hidden = step === 0;

    const nextBtn = this._el('#btn-tut-next');
    nextBtn.textContent = step === steps.length - 1 ? t('btnDone', lang) : t('btnNext', lang);
  }

  // ==========================================================================
  // EVENT WIRING
  // ==========================================================================
  _bindEvents() {
    // Trade Board controls
    this._el('#btn-close-board').addEventListener('click', () => {
      this._el('#modal-trade-board').hidden = true;
    });
    this._el('#btn-board-flip').addEventListener('click', () => {
      this.board.flipped = !this.board.flipped;
      this._el('#trade-board-rotatable').classList.toggle('is-flipped', this.board.flipped);
    });
    this._el('#btn-board-speak').addEventListener('click', () => this._speakHighlightedPair());

    // Single-item highlight + Other/Any toggling inside Trade Board
    this._el('#trade-board-rotatable').addEventListener('click', (e) => {
      if (this.board.mode === 'readonly') return;
      const card = e.target.closest('[data-board-side]');
      if (!card || card.disabled) return;
      const side = card.dataset.boardSide;
      const key = card.dataset.boardKey;

      if (side === 'host') {
        this.board.selectedHostKey = this.board.selectedHostKey === key ? null : key;
      } else {
        this.board.selectedGuestKey = this.board.selectedGuestKey === key ? null : key;
      }
      this._renderBoard();
    });

    // In-Board Negotiation Drawer
    this._el('#btn-board-phrases').addEventListener('click', () => this._openNegotiationDrawer());
    this._el('#btn-close-board-drawer').addEventListener('click', () => {
      this._el('#board-drawer-backdrop').hidden = true;
    });
    this._el('#board-drawer-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-drawer-phrase]');
      if (!btn) return;
      const phrase = NEGOTIATION_PHRASES.find((p) => p.id === btn.dataset.drawerPhrase);
      if (!phrase) return;
      this._el('#board-drawer-backdrop').hidden = true;
      this.openPhraseCard({
        partnerText: phrase.text[this.board.partnerLang],
        hostSubText: phrase.text[this.hostLang],
        targetLang: this.board.partnerLang
      });
    });

    // Agree -> Confirm -> Handshake
    this._el('#btn-board-agree').addEventListener('click', () => this._openAgreeConfirm());
    this._el('#btn-confirm-trade-cancel').addEventListener('click', () => {
      this._el('#modal-trade-confirm').hidden = true;
    });
    this._el('#btn-confirm-trade-go').addEventListener('click', () => this._executeTradeCompletion());

    this._el('#btn-handshake-friend').addEventListener('click', () => {
      this._el('#modal-handshake').hidden = true;
      this._el('#modal-trade-board').hidden = true;
      this.openFriendExchangeScreen();
    });
    this._el('#btn-handshake-close').addEventListener('click', () => {
      this._el('#modal-handshake').hidden = true;
      this._el('#modal-trade-board').hidden = true;
    });

    // Read-Only Trade Board Footer Buttons
    this._el('#btn-board-ro-friend').addEventListener('click', () => {
      this.openFriendExchangeScreen();
    });
    this._el('#btn-board-ro-undo').addEventListener('click', () => {
      if (!this.board.tradeRecordId) return;
      if (!window.confirm(t('boardUndoConfirm', this.hostLang))) return;
      const ok = this.store.undoCompletedTrade(this.board.tradeRecordId);
      if (ok) {
        this._el('#modal-trade-board').hidden = true;
        this.onStateChanged();
        this.showToast(t('boardUndoSuccess', this.hostLang));
      }
    });

    // Private Friend Exchange Screen
    this._el('#btn-close-friend').addEventListener('click', () => {
      this._el('#modal-friend-exchange').hidden = true;
    });
    this._el('#btn-flip-friend').addEventListener('click', () => {
      this.friendFlipped = !this.friendFlipped;
      this._el('#friend-card-rotatable').classList.toggle('is-flipped', this.friendFlipped);
    });
    this._el('#btn-copy-friend-code').addEventListener('click', async () => {
      const digits = String(this.store.getState().profile.friendCode || '').replace(/\D/g, '');
      if (!digits) return;
      await navigator.clipboard?.writeText(digits);
      this.showToast(t('toastFriendCodeCopied', this.hostLang));
    });
    this._el('#btn-friend-open-settings').addEventListener('click', () => {
      this._el('#modal-friend-exchange').hidden = true;
      this.onGoSettings();
    });

    // Live Interpreter
    this._el('#btn-trans-dir').addEventListener('click', () => {
      this.transReverse = !this.transReverse;
      this.renderInterpreter();
    });
    this._el('#btn-voice-trans').addEventListener('click', () => this._startInterpreterVoice());
    this._el('#btn-run-translate').addEventListener('click', () => this._runTranslation());
    this._el('#btn-google-translate').addEventListener('click', () => this._openGoogleTranslate());
    this._el('#btn-trans-show-large').addEventListener('click', () => {
      if (!this.lastTranslation.out) return;
      this.openPhraseCard({
        partnerText: this.lastTranslation.out,
        hostSubText: this.lastTranslation.src,
        targetLang: this.lastTranslation.outLang
      });
    });

    // Tutorial Modal
    const closeTutorial = () => {
      this._el('#modal-tutorial').hidden = true;
      this.store.markTutorialSeen();
    };
    this._el('#btn-close-tutorial').addEventListener('click', closeTutorial);
    this._el('#btn-tut-skip').addEventListener('click', closeTutorial);
    this._el('#btn-tut-prev').addEventListener('click', () => {
      if (this.tutStep > 0) {
        this.tutStep--;
        this._renderTutorial();
      }
    });
    this._el('#btn-tut-next').addEventListener('click', () => {
      if (this.tutStep < 2) {
        this.tutStep++;
        this._renderTutorial();
      } else {
        closeTutorial();
      }
    });
  }
}
