// ==========================================================================
// PokéTrade Board [PROTO] — Dark Trade Board, Quick Replies, 3-Cat Phrases,
// Large Mic Interpreter + Recent 5 History, Friend Exchange & Tutorial
// ==========================================================================

import {
  SUPPORTED_LANGS,
  NEGOTIATION_PHRASES,
  PHRASE_CATEGORY_ORDER,
  QUICK_REPLIES,
  t,
  getFormLabel,
  getSpeechLocale
} from './i18n.js';
import { getSpecialFormLabel, getArtworkUrl } from './pokedex.js';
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

const TUTORIAL_SVGS = [
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="22" width="76" height="86" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="38" y="34" width="52" height="52" rx="4" fill="#ECE8DE" stroke="#14171F" stroke-width="1.5"/>
    <rect x="44" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="70" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="44" y="66" width="14" height="14" fill="#14171F"/>
    <rect x="64" y="60" width="8" height="8" fill="#C81E2B"/>
    <rect x="76" y="72" width="8" height="8" fill="#14171F"/>
    <circle cx="64" cy="96" r="4" fill="#C81E2B"/>
    <path d="M114 65 L142 65" stroke="#0F766E" stroke-width="3" stroke-dasharray="5 4"/>
    <polygon points="142,59 152,65 142,71" fill="#0F766E"/>
    <rect x="160" y="28" width="76" height="32" rx="8" fill="#E0F7F4" stroke="#0F766E" stroke-width="2"/>
    <text x="198" y="48" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">CATALOG</text>
    <rect x="160" y="70" width="76" height="32" rx="8" fill="#FFF5D6" stroke="#B47B00" stroke-width="2"/>
    <text x="198" y="90" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">OFFLINE QR</text>
  </svg>`,
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="20" width="74" height="90" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="35" y="31" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0F766E" stroke-width="1.5"/>
    <circle cx="44" cy="40" r="4" fill="#0F766E"/>
    <rect x="52" y="38" width="32" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="55" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0F766E" stroke-width="1.5"/>
    <circle cx="44" cy="64" r="4" fill="#0F766E"/>
    <rect x="52" y="62" width="28" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="81" width="56" height="18" rx="5" fill="#C81E2B"/>
    <text x="63" y="93" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">RETURN QR</text>
    <path d="M112 65 L146 65" stroke="#14171F" stroke-width="3"/>
    <polygon points="146,59 156,65 146,71" fill="#14171F"/>
    <rect x="164" y="22" width="70" height="86" rx="10" fill="#14171F"/>
    <rect x="174" y="34" width="50" height="48" rx="4" fill="#2A3142" stroke="#0F766E" stroke-width="2"/>
    <line x1="176" y1="58" x2="222" y2="58" stroke="#C81E2B" stroke-width="2"/>
    <text x="199" y="98" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">SCAN</text>
  </svg>`,
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#0F172A" stroke="#14171F" stroke-width="2"/>
    <rect x="22" y="26" width="66" height="58" rx="8" fill="#1E293B" stroke="#F87171" stroke-width="2.5"/>
    <circle cx="55" cy="48" r="12" fill="#F87171" opacity="0.25" stroke="#F87171" stroke-width="1.5"/>
    <text x="55" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">HOST</text>
    <text x="108" y="61" text-anchor="middle" font-size="22" font-weight="900" fill="#6EE7B7">⇄</text>
    <rect x="128" y="26" width="66" height="58" rx="8" fill="#1E293B" stroke="#34D399" stroke-width="2.5"/>
    <circle cx="161" cy="48" r="12" fill="#34D399" opacity="0.25" stroke="#34D399" stroke-width="1.5"/>
    <text x="161" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">GUEST</text>
    <rect x="202" y="34" width="40" height="42" rx="8" fill="#FEF3C7" stroke="#FBBF24" stroke-width="2"/>
    <text x="222" y="60" text-anchor="middle" font-size="18">🤝</text>
    <rect x="22" y="93" width="220" height="20" rx="6" fill="#0F766E"/>
    <text x="132" y="106" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">STOCK -1  ·  PRIVATE FRIEND CODE</text>
  </svg>`
];

export function renderGroupedPhrasesHtml(hostLang, partnerLang, attrName) {
  return PHRASE_CATEGORY_ORDER.map((cat) => {
    const items = NEGOTIATION_PHRASES.filter((p) => p.category === cat.id);
    if (!items.length) return '';
    return `
      <div class="phrase-cat-group">
        <div class="phrase-cat-header">${escapeHtml(t(cat.labelKey, hostLang))}</div>
        <div class="phrase-list">
          ${items
            .map(
              (p) => `
              <button class="phrase-item" ${attrName}="${p.id}" type="button">
                <span class="phrase-item-host">${escapeHtml(p.text[hostLang])}</span>
                <span class="phrase-item-partner">${escapeHtml(p.text[partnerLang])}</span>
              </button>`
            )
            .join('')}
        </div>
      </div>
    `;
  }).join('');
}

export class BoardAndToolsUI {
  constructor({ store, pokedex, showToast, openPhraseCard, onStateChanged, onGoSettings, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openPhraseCard = openPhraseCard;
    this.onStateChanged = onStateChanged;
    this.onGoSettings = onGoSettings;
    this.syncModalLock = syncModalLock || (() => {});

    this.board = {
      mode: 'active',
      guestId: null,
      tradeRecordId: null,
      record: null,
      flipped: false,
      darkTheme: true, // Default Dark High-Contrast for outdoor glare
      selectedHostKey: null,
      selectedGuestKey: null,
      hostItems: [],
      guestItems: [],
      hostNick: 'Host',
      guestLabel: '',
      partnerLang: 'en'
    };

    this.friendFlipped = false;
    this.transReverse = false;
    this.lastTranslation = { src: '', out: '', outLang: 'en', srcLang: 'ja' };
    this.activeSpeechRec = null;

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
  // 1. TRADE BOARD (Dark High-Contrast + Quick Replies + Read-Only)
  // ==========================================================================
  openActiveBoard(guestEntry, { autoSelectSingle = false } = {}) {
    const state = this.store.getState();
    const g = guestEntry.guest;
    const hostNick = state.profile.nickname || 'Host';
    const guestLabel = g.nickname ? `[${g.guestId}] ${g.nickname}` : `[${g.guestId}]`;

    const hostItems = (guestEntry.requestedOffers || []).map((r) => ({
      key: r.item.id,
      item: r.item,
      available: r.available,
      outOfStock: r.outOfStock,
      paused: r.paused,
      qty: r.item.qty
    }));

    const guestItems = [
      ...(guestEntry.matchedWants || []).map((w) => ({
        key: `w:${w.item.id}`,
        item: w.item,
        isCustom: false,
        isSpeciesMatch: false
      })),
      ...(guestEntry.customOffers || []).map((c) => ({
        key: `c:${c.item.id}`,
        item: c.item,
        isCustom: true,
        isSpeciesMatch: c.isSpeciesMatch
      }))
    ];

    // If coming from Trade Catalog with exactly 1 item picked on a side, auto-highlight it
    const availHostItems = hostItems.filter((x) => !x.outOfStock);
    const initialHostKey =
      autoSelectSingle && availHostItems.length === 1 ? availHostItems[0].key : null;
    const initialGuestKey =
      autoSelectSingle && guestItems.length === 1 ? guestItems[0].key : null;

    this.board = {
      ...this.board,
      mode: 'active',
      guestId: g.guestId,
      tradeRecordId: null,
      record: null,
      flipped: false,
      selectedHostKey: initialHostKey,
      selectedGuestKey: initialGuestKey,
      hostItems,
      guestItems,
      hostNick,
      guestLabel,
      partnerLang: g.lang || state.prefs.partnerLang || 'en'
    };

    this._renderBoard();
    this._el('#modal-trade-board').hidden = false;
    this.syncModalLock();
  }

  openReadOnlyBoard(record) {
    const hostItems = record.hostOfferSnap?.isOther
      ? []
      : [{ key: record.hostOfferId, item: record.hostOfferSnap, available: true, outOfStock: false, qty: null }];

    const guestItems = record.guestOfferSnap?.isOther
      ? []
      : [{ key: 'ro_guest', item: record.guestOfferSnap, isCustom: false, isSpeciesMatch: false }];

    this.board = {
      ...this.board,
      mode: 'readonly',
      guestId: record.guestId,
      tradeRecordId: record.id,
      record,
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
    this.syncModalLock();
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
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const meta = [isUnown ? '' : formP, item.note].filter(Boolean).join(' · ');
    const artUrl = getArtworkUrl(item.dex, item.shiny);
    const cls = this.pokedex.getClassification(item.dex);

    const badges = [
      item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
      item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
      item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
      item.gmax ? `<span class="tag">👑</span>` : '',
      item.move ? `<span class="tag">⚔️</span>` : '',
      cls.legendary ? `<span class="tag tag-leg">🌟</span>` : '',
      cls.ub ? `<span class="tag tag-ub">👾</span>` : '',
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
        <div class="sprite-wrap sprite-wrap-lg ${item.shiny ? 'is-shiny' : ''}">
          <img class="poke-sprite" src="${artUrl}" alt="${escapeHtml(pName)}" loading="lazy"
               onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
          <span class="sprite-fallback mono" hidden>#${item.dex}</span>
          ${isUnown ? `<span class="unown-badge unown-badge-sm mono">${escapeHtml(item.form)}</span>` : ''}
        </div>
        <div class="board-card-body">
          <div class="board-card-primary">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</div>
          ${hLang !== pLang ? `<div class="board-card-sub">${escapeHtml(hName)}</div>` : ''}
          ${meta ? `<div class="poke-meta">${escapeHtml(meta)}</div>` : ''}
          <div class="tag-row" style="margin-top:4px;">${badges}</div>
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

  // Vivid, 1-screen-fit large detail card for Completed / Read-Only Trade Board (NO gray-out)
  _renderReadOnlyDetailCard(snap, side, ownerP, ownerH, pLang, hLang) {
    const ownerSubHtml =
      ownerH && ownerH !== ownerP
        ? `<span class="board-ro-owner-h">${escapeHtml(ownerH)}</span>`
        : '';
    const confirmedBadge = `<span class="board-ro-confirmed-pill">${escapeHtml(t('boardRoConfirmedTag', pLang))}</span>`;

    if (!snap || snap.isOther) {
      const pText = t('otherAnyLabel', pLang);
      const hText = t('otherAnyLabel', hLang);
      return `
        <article class="board-ro-card board-ro-card-other" data-ro-side="${side}">
          <div class="board-ro-card-top">
            <div class="board-ro-owner-wrap">
              <span class="board-ro-owner-p">${escapeHtml(ownerP)}</span>
              ${ownerSubHtml}
            </div>
            <div class="board-ro-top-right">
              ${confirmedBadge}
            </div>
          </div>
          <div class="board-ro-body-row">
            <div class="board-ro-other-box">＋</div>
            <div class="board-ro-detail-col">
              <div class="board-ro-name-p">${escapeHtml(pText)}</div>
              ${hLang !== pLang ? `<div class="board-ro-name-h">${escapeHtml(hText)}</div>` : ''}
            </div>
          </div>
        </article>
      `;
    }

    const pName = this._formatItemName(snap, pLang);
    const hName = this._formatItemName(snap, hLang);
    const formP = resolveDisplayForm(snap, pLang);
    const formH = resolveDisplayForm(snap, hLang);
    const isUnown = Number(snap.dex) === 201 && snap.form && snap.form !== 'normal';
    const artUrl = getArtworkUrl(snap.dex, snap.shiny);
    const cls = this.pokedex.getClassification(snap.dex);

    const pills = [];
    if (snap.shiny) pills.push(`<span class="board-ro-pill is-shiny">${escapeHtml(t('attrShiny', pLang))}</span>`);
    if (snap.bg === 'location') pills.push(`<span class="board-ro-pill">${escapeHtml(t('attrBgLoc', pLang))}</span>`);
    if (snap.bg === 'special') pills.push(`<span class="board-ro-pill">${escapeHtml(t('attrBgSp', pLang))}</span>`);
    if (snap.gmax) pills.push(`<span class="board-ro-pill">${escapeHtml(t('attrGmax', pLang))}</span>`);
    if (snap.move) pills.push(`<span class="board-ro-pill">${escapeHtml(t('attrMove', pLang))}</span>`);
    if (cls.legendary) pills.push(`<span class="board-ro-pill is-leg">${escapeHtml(t('filterLegendary', pLang))}</span>`);
    if (cls.ub) pills.push(`<span class="board-ro-pill is-ub">${escapeHtml(t('filterUb', pLang))}</span>`);

    const metaChips = [];
    if (formP && !isUnown) {
      const formVal = hLang !== pLang && formH && formH !== formP ? `${formP} / ${formH}` : formP;
      metaChips.push(`
        <div class="board-ro-meta-item">
          <span class="board-ro-meta-lbl">${escapeHtml(t('catalogDetailFormLabel', pLang))}:</span>
          <strong class="board-ro-meta-val">${escapeHtml(formVal)}</strong>
        </div>`);
    }
    if (snap.note) {
      metaChips.push(`
        <div class="board-ro-meta-item">
          <span class="board-ro-meta-lbl">${escapeHtml(t('catalogDetailNoteLabel', pLang))}:</span>
          <strong class="board-ro-meta-val">${escapeHtml(snap.note)}</strong>
        </div>`);
    }

    return `
      <article class="board-ro-card ${snap.shiny ? 'is-shiny-card' : ''}" data-ro-side="${side}">
        <div class="board-ro-card-top">
          <div class="board-ro-owner-wrap">
            <span class="board-ro-owner-p">${escapeHtml(ownerP)}</span>
            ${ownerSubHtml}
          </div>
          <div class="board-ro-top-right">
            <span class="mono board-ro-dex">#${String(snap.dex).padStart(4, '0')}</span>
            ${confirmedBadge}
          </div>
        </div>
        <div class="board-ro-body-row">
          <div class="board-ro-art-wrap ${snap.shiny ? 'is-shiny' : ''}">
            <img class="board-ro-art" src="${artUrl}" alt="${escapeHtml(pName)}"
                 onerror="window.__pokeImgFallback(this, ${Number(snap.dex) || 0});">
            <span class="sprite-fallback mono" hidden>#${snap.dex}</span>
            ${isUnown ? `<span class="unown-badge mono">${escapeHtml(snap.form)}</span>` : ''}
          </div>
          <div class="board-ro-detail-col">
            <div class="board-ro-titles">
              <div class="board-ro-name-p">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(snap.form)})` : ''}</div>
              ${hLang !== pLang ? `<div class="board-ro-name-h">${escapeHtml(hName)}${isUnown ? ` (${escapeHtml(snap.form)})` : ''}</div>` : ''}
            </div>
            <div class="board-ro-pills">
              ${pills.length ? pills.join('') : `<span class="board-ro-no-attrs">${escapeHtml(t('catalogDetailNoAttrs', pLang))}</span>`}
            </div>
            ${metaChips.length ? `<div class="board-ro-meta-inline">${metaChips.join('')}</div>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  _renderBoard() {
    const b = this.board;
    const hLang = this.hostLang;
    const pLang = b.partnerLang;
    const isRO = b.mode === 'readonly';

    const surface = this._el('#trade-board-rotatable');
    surface.classList.toggle('is-flipped', b.flipped);
    surface.classList.toggle('is-dark', b.darkTheme);
    surface.classList.toggle('is-readonly', isRO);

    this._el('#btn-board-theme').textContent = b.darkTheme ? '☀️' : '🌙';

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

    const roMetaBar = this._el('#board-ro-meta-bar');
    roMetaBar.hidden = !isRO;
    if (isRO && b.record) {
      const rec = b.record;
      const dtStr = rec.completedAt
        ? new Date(rec.completedAt).toLocaleString([], {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
          })
        : '';
      const stockBadgeText =
        rec.stockDecremented && rec.stockBefore !== null && rec.stockAfter !== null
          ? t('boardRoStockDelta', hLang, { before: rec.stockBefore, after: rec.stockAfter })
          : t('historyNoStockChange', hLang);
      roMetaBar.innerHTML = `
        <span class="mono">${escapeHtml(t('boardRoCompletedAt', hLang, { time: dtStr }))}</span>
        <span class="board-ro-stock-pill mono">${escapeHtml(stockBadgeText)}</span>
      `;
    } else {
      roMetaBar.innerHTML = '';
    }

    this._el('#board-host-head-p').textContent = t('boardHostOffers', pLang, { name: b.hostNick });
    this._el('#board-host-head-h').textContent =
      pLang === hLang ? '' : t('boardHostOffers', hLang, { name: b.hostNick });

    this._el('#board-guest-head-p').textContent = t('boardGuestOffers', pLang, { name: b.guestLabel });
    this._el('#board-guest-head-h').textContent =
      pLang === hLang ? '' : t('boardGuestOffers', hLang, { name: b.guestLabel });

    const hostOwnerP = t('boardHostOffers', pLang, { name: b.hostNick });
    const hostOwnerH = pLang === hLang ? '' : t('boardHostOffers', hLang, { name: b.hostNick });
    const guestOwnerP = t('boardGuestOffers', pLang, { name: b.guestLabel });
    const guestOwnerH = pLang === hLang ? '' : t('boardGuestOffers', hLang, { name: b.guestLabel });

    if (isRO) {
      // Top & Bottom 1-screen-fit large vivid detail cards (ZERO graying-out)
      this._el('#board-host-list').innerHTML = this._renderReadOnlyDetailCard(
        b.record?.hostOfferSnap,
        'host',
        hostOwnerP,
        hostOwnerH,
        pLang,
        hLang
      );
      this._el('#board-guest-list').innerHTML = this._renderReadOnlyDetailCard(
        b.record?.guestOfferSnap,
        'guest',
        guestOwnerP,
        guestOwnerH,
        pLang,
        hLang
      );
    } else {
      const hostCards = b.hostItems.map((entry) =>
        this._renderBoardCard(
          entry,
          'host',
          b.selectedHostKey === entry.key,
          pLang,
          hLang,
          entry.outOfStock
        )
      );
      hostCards.push(
        this._renderOtherCard('host', b.selectedHostKey === '__other__', pLang, hLang, false)
      );
      this._el('#board-host-list').innerHTML = hostCards.join('');

      const guestCards = b.guestItems.map((entry) =>
        this._renderBoardCard(
          entry,
          'guest',
          b.selectedGuestKey === entry.key,
          pLang,
          hLang,
          false
        )
      );
      guestCards.push(
        this._renderOtherCard('guest', b.selectedGuestKey === '__other__', pLang, hLang, false)
      );
      this._el('#board-guest-list').innerHTML = guestCards.join('');
    }

    // Quick Reply 4 buttons (Partner taps 1-finger response in Partner's Language)
    const qrWrap = this._el('#board-quick-reply-bar');
    qrWrap.hidden = isRO;
    if (!isRO) {
      this._el('#board-quick-reply-title').textContent = t('boardQuickReplyTitle', pLang);
      this._el('#btn-qreply-ok').textContent = t('qrReplyOk', pLang);
      this._el('#btn-qreply-30day').textContent = t('qrReply30Day', pLang);
      this._el('#btn-qreply-other').textContent = t('qrReplyOther', pLang);
      this._el('#btn-qreply-pass').textContent = t('qrReplyPass', pLang);
    }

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

  // -------------------- In-Board Negotiation Drawer (3 Categories) --------------------
  _openNegotiationDrawer() {
    const hLang = this.hostLang;
    const pLang = this.board.partnerLang;
    this._el('#board-drawer-title').textContent = t('boardDrawerTitle', hLang);
    this._el('#board-drawer-list').innerHTML = renderGroupedPhrasesHtml(
      hLang,
      pLang,
      'data-drawer-phrase'
    );
    this._el('#board-drawer-backdrop').hidden = false;
    this.syncModalLock();
  }

  // -------------------- Confirm & Handshake Deal Flow (Rich 1-Screen Cards) --------------------
  _renderDealSummaryCard(item, { ownerPrimary, ownerSub = '', primaryLang, subLang, confirmed = false }) {
    const isOther = !item || item.isOther;
    const ownerSubHtml =
      ownerSub && ownerSub !== ownerPrimary
        ? `<span class="deal-card-owner-sub">${escapeHtml(ownerSub)}</span>`
        : '';
    const statusBadge = confirmed
      ? `<span class="deal-card-agreed-pill">${escapeHtml(t('boardRoConfirmedTag', primaryLang))}</span>`
      : '';

    if (isOther) {
      const pName = t('otherAnyLabel', primaryLang);
      const sName = t('otherAnyLabel', subLang);
      return `
        <article class="deal-poke-card deal-poke-card-other ${confirmed ? 'is-agreed' : ''}">
          <div class="deal-card-top">
            <div class="deal-card-owner-wrap">
              <span class="deal-card-owner">${escapeHtml(ownerPrimary)}</span>
              ${ownerSubHtml}
            </div>
            <div class="deal-card-top-right">${statusBadge}</div>
          </div>
          <div class="deal-card-main">
            <div class="deal-other-box">＋</div>
            <div class="deal-card-info">
              <div class="deal-card-name-row">
                <span class="deal-card-name">${escapeHtml(pName)}</span>
                ${subLang !== primaryLang ? `<span class="deal-card-sub">${escapeHtml(sName)}</span>` : ''}
              </div>
            </div>
          </div>
        </article>
      `;
    }

    const pName = this._formatItemName(item, primaryLang);
    const sName = this._formatItemName(item, subLang);
    const formP = resolveDisplayForm(item, primaryLang);
    const formS = resolveDisplayForm(item, subLang);
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const artUrl = getArtworkUrl(item.dex, item.shiny);
    const cls = this.pokedex.getClassification(item.dex);

    const pills = [];
    if (item.shiny) pills.push(`<span class="deal-pill is-shiny">${escapeHtml(t('attrShiny', primaryLang))}</span>`);
    if (item.bg === 'location') pills.push(`<span class="deal-pill">${escapeHtml(t('attrBgLoc', primaryLang))}</span>`);
    if (item.bg === 'special') pills.push(`<span class="deal-pill">${escapeHtml(t('attrBgSp', primaryLang))}</span>`);
    if (item.gmax) pills.push(`<span class="deal-pill">${escapeHtml(t('attrGmax', primaryLang))}</span>`);
    if (item.move) pills.push(`<span class="deal-pill">${escapeHtml(t('attrMove', primaryLang))}</span>`);
    if (cls.legendary) pills.push(`<span class="deal-pill is-leg">${escapeHtml(t('filterLegendary', primaryLang))}</span>`);
    if (cls.ub) pills.push(`<span class="deal-pill is-ub">${escapeHtml(t('filterUb', primaryLang))}</span>`);

    const metaBits = [];
    if (formP && !isUnown) {
      const formVal = subLang !== primaryLang && formS && formS !== formP ? `${formP} / ${formS}` : formP;
      metaBits.push(`<span class="deal-meta-bit"><strong>${escapeHtml(t('catalogDetailFormLabel', primaryLang))}:</strong> ${escapeHtml(formVal)}</span>`);
    }
    if (item.note) {
      metaBits.push(`<span class="deal-meta-bit"><strong>${escapeHtml(t('catalogDetailNoteLabel', primaryLang))}:</strong> ${escapeHtml(item.note)}</span>`);
    }

    return `
      <article class="deal-poke-card ${item.shiny ? 'is-shiny-card' : ''} ${confirmed ? 'is-agreed' : ''}">
        <div class="deal-card-top">
          <div class="deal-card-owner-wrap">
            <span class="deal-card-owner">${escapeHtml(ownerPrimary)}</span>
            ${ownerSubHtml}
          </div>
          <div class="deal-card-top-right">
            <span class="mono deal-card-dex">#${String(item.dex).padStart(4, '0')}</span>
            ${statusBadge}
          </div>
        </div>
        <div class="deal-card-main">
          <div class="deal-art-wrap ${item.shiny ? 'is-shiny' : ''}">
            <img class="deal-art" src="${artUrl}" alt="${escapeHtml(pName)}"
                 onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
            <span class="sprite-fallback mono" hidden>#${item.dex}</span>
            ${isUnown ? `<span class="unown-badge unown-badge-sm mono">${escapeHtml(item.form)}</span>` : ''}
          </div>
          <div class="deal-card-info">
            <div class="deal-card-name-row">
              <span class="deal-card-name">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>
              ${subLang !== primaryLang ? `<span class="deal-card-sub">${escapeHtml(sName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>` : ''}
            </div>
            <div class="deal-pill-row">
              ${pills.length ? pills.join('') : `<span class="deal-no-attrs">${escapeHtml(t('catalogDetailNoAttrs', primaryLang))}</span>`}
            </div>
            ${metaBits.length ? `<div class="deal-meta-line">${metaBits.join('')}</div>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  _renderDealPairHtml({ hostItem, guestItem, hostNick, guestLabel, primaryLang, subLang, confirmed = false }) {
    const hostCard = this._renderDealSummaryCard(hostItem, {
      ownerPrimary: t('boardHostOffers', primaryLang, { name: hostNick }),
      ownerSub: subLang !== primaryLang ? t('boardHostOffers', subLang, { name: hostNick }) : '',
      primaryLang,
      subLang,
      confirmed
    });
    const guestCard = this._renderDealSummaryCard(guestItem, {
      ownerPrimary: t('boardGuestOffers', primaryLang, { name: guestLabel }),
      ownerSub: subLang !== primaryLang ? t('boardGuestOffers', subLang, { name: guestLabel }) : '',
      primaryLang,
      subLang,
      confirmed
    });
    return `
      ${hostCard}
      <div class="deal-pair-divider" aria-hidden="true">⇄</div>
      ${guestCard}
    `;
  }

  _openAgreeConfirm() {
    const b = this.board;
    const hLang = this.hostLang;
    const pLang = b.partnerLang;
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);

    const hostPokeName = hostEntry ? this._formatItemName(hostEntry.item, hLang) : t('otherAnyLabel', hLang);

    this._el('#confirm-trade-title').textContent = t('boardConfirmTitle', hLang);
    this._el('#confirm-trade-pair').innerHTML = this._renderDealPairHtml({
      hostItem: hostEntry ? hostEntry.item : { isOther: true },
      guestItem: guestEntry ? guestEntry.item : { isOther: true },
      hostNick: b.hostNick,
      guestLabel: b.guestLabel,
      primaryLang: hLang,
      subLang: pLang,
      confirmed: false
    });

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
    this.syncModalLock();
  }

  _executeTradeCompletion() {
    const b = this.board;
    const hLang = this.hostLang;
    const pLang = b.partnerLang;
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
      guestLang: pLang,
      hostNickname: b.hostNick,
      hostOfferId: hostEntry ? hostEntry.item.id : '__other__',
      hostOfferSnap: makeSnap(hostEntry),
      guestOfferSnap: makeSnap(guestEntry)
    });

    this._el('#modal-trade-confirm').hidden = true;
    this.onStateChanged();

    this._el('#handshake-title').textContent = t('boardHandshakeTitle', hLang);
    const stockPillText =
      record.stockDecremented && record.stockBefore !== null && record.stockAfter !== null
        ? t('boardRoStockDelta', hLang, { before: record.stockBefore, after: record.stockAfter })
        : t('historyNoStockChange', hLang);
    this._el('#handshake-stock-pill').textContent = stockPillText;

    this._el('#handshake-pair-cards').innerHTML = this._renderDealPairHtml({
      hostItem: record.hostOfferSnap,
      guestItem: record.guestOfferSnap,
      hostNick: record.hostNickname,
      guestLabel: record.guestLabel,
      primaryLang: hLang,
      subLang: pLang,
      confirmed: true
    });

    this._el('#handshake-sub').textContent = t('boardHandshakeSub', hLang);
    this._el('#btn-handshake-friend').textContent = t('boardHandshakeBtnFriend', hLang);
    this._el('#btn-handshake-close').textContent = t('boardHandshakeBtnClose', hLang);
    this._el('#modal-handshake').hidden = false;
    this.syncModalLock();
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
    this.syncModalLock();
  }

  // ==========================================================================
  // 3. ENHANCED LIVE INTERPRETER (Large Mic + Recent 5 History)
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
    this._el('#btn-voice-trans-big').textContent =
      `${t('transMicTap', hLang)} (${fromObj.flag} ${fromObj.nativeName})`;
    this._el('#input-trans-text').placeholder = t('transPlaceholder', hLang);
    this._el('#btn-run-translate').textContent = t('btnTranslate', hLang);
    this._el('#btn-google-translate').textContent = t('btnOpenGoogleTrans', hLang);
    this._el('#btn-trans-show-large').textContent = t('btnShowLargeCard', hLang);
    this._el('#phrases-section-title').textContent = t('phrasesSectionTitle', hLang);

    this._renderTranslationHistory();
  }

  _renderTranslationHistory() {
    const hLang = this.hostLang;
    const list = this.store.getState().translationHistory || [];
    const wrap = this._el('#trans-history-wrap');
    if (!list.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    this._el('#trans-history-title').textContent = t('transHistoryTitle', hLang);
    this._el('#trans-history-list').innerHTML = list
      .map(
        (h, i) => `
        <div class="trans-hist-row">
          <div class="trans-hist-texts">
            <div class="trans-hist-out">${escapeHtml(h.out)}</div>
            <div class="trans-hist-src">${escapeHtml(h.src)}</div>
          </div>
          <div class="trans-hist-actions">
            <button class="btn btn-accent btn-icon" data-hist-show="${i}" type="button" aria-label="Show Large">⛶</button>
          </div>
        </div>`
      )
      .join('');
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
      this.store.addTranslationHistory(this.lastTranslation);
      outText.textContent = translated;
      largeBtn.hidden = false;
      this._renderTranslationHistory();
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

  _toggleInterpreterVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = this._el('#btn-voice-trans-big');
    if (!SR) {
      this.showToast(t('toastVoiceNotSupported', this.hostLang));
      return;
    }
    if (this.activeSpeechRec) {
      try { this.activeSpeechRec.stop(); } catch {}
      this.activeSpeechRec = null;
      micBtn.classList.remove('is-recording');
      this.renderInterpreter();
      return;
    }

    const fromLang = this.transReverse ? this.partnerLang : this.hostLang;
    const rec = new SR();
    rec.lang = getSpeechLocale(fromLang);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.activeSpeechRec = rec;
    micBtn.classList.add('is-recording');
    micBtn.textContent = t('transMicListening', this.hostLang);

    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      this._el('#input-trans-text').value = transcript;
      if (transcript) this._runTranslation();
    };
    rec.onerror = () => {};
    rec.onend = () => {
      this.activeSpeechRec = null;
      micBtn.classList.remove('is-recording');
      this.renderInterpreter();
    };
    rec.start();
  }

  // ==========================================================================
  // 4. ILLUSTRATED INTERACTIVE TUTORIAL MODAL
  // ==========================================================================
  openTutorial(lang) {
    this.tutLang = lang || this.hostLang;
    this.tutStep = 0;
    this._renderTutorial();
    this._el('#modal-tutorial').hidden = false;
    this.syncModalLock();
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
    this._el('#btn-close-board').addEventListener('click', () => {
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-board-theme').addEventListener('click', () => {
      this.board.darkTheme = !this.board.darkTheme;
      this._renderBoard();
    });
    this._el('#btn-board-flip').addEventListener('click', () => {
      this.board.flipped = !this.board.flipped;
      this._el('#trade-board-rotatable').classList.toggle('is-flipped', this.board.flipped);
    });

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

    // Quick Reply 4 buttons inside Trade Board
    this._el('#board-quick-reply-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-qreply]');
      if (!btn) return;
      const entry = QUICK_REPLIES[btn.dataset.qreply];
      if (!entry) return;
      this.openPhraseCard({
        partnerText: entry[this.board.partnerLang] || entry.en,
        hostSubText: entry[this.hostLang] || entry.en,
        targetLang: this.board.partnerLang
      });
    });

    // In-Board Negotiation Drawer
    this._el('#btn-board-phrases').addEventListener('click', () => this._openNegotiationDrawer());
    this._el('#btn-close-board-drawer').addEventListener('click', () => {
      this._el('#board-drawer-backdrop').hidden = true;
      this.syncModalLock();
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
      this.syncModalLock();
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
      this.syncModalLock();
    });

    // Read-Only Trade Board Footer
    this._el('#btn-board-ro-friend').addEventListener('click', () => {
      this.openFriendExchangeScreen();
    });
    this._el('#btn-board-ro-undo').addEventListener('click', () => {
      if (!this.board.tradeRecordId) return;
      if (!window.confirm(t('boardUndoConfirm', this.hostLang))) return;
      const ok = this.store.undoCompletedTrade(this.board.tradeRecordId);
      if (ok) {
        this._el('#modal-trade-board').hidden = true;
        this.syncModalLock();
        this.onStateChanged();
        this.showToast(t('boardUndoSuccess', this.hostLang));
      }
    });

    // Private Friend Exchange Screen
    this._el('#btn-close-friend').addEventListener('click', () => {
      this._el('#modal-friend-exchange').hidden = true;
      this.syncModalLock();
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
      this.syncModalLock();
      this.onGoSettings();
    });

    // Enhanced Live Interpreter & Recent 5 History
    this._el('#btn-trans-dir').addEventListener('click', () => {
      this.transReverse = !this.transReverse;
      this.renderInterpreter();
    });
    this._el('#btn-voice-trans-big').addEventListener('click', () => this._toggleInterpreterVoice());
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

    this._el('#trans-history-list').addEventListener('click', (e) => {
      const list = this.store.getState().translationHistory || [];
      const sh = e.target.closest('[data-hist-show]');
      if (sh) {
        const item = list[Number(sh.dataset.histShow)];
        if (item) {
          this.openPhraseCard({
            partnerText: item.out,
            hostSubText: item.src,
            targetLang: item.outLang
          });
        }
      }
    });

    // Tutorial Modal
    const closeTutorial = () => {
      this._el('#modal-tutorial').hidden = true;
      this.store.markTutorialSeen();
      this.syncModalLock();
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
