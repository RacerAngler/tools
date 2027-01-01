// ==========================================================================
// PokéTrade Board v1.1.0 — Dark Trade Board, Quick Replies, 3-Cat Phrases,
// Large Mic Interpreter + Recent 5 History, Friend Exchange & Tutorial
// ==========================================================================

import {
  SUPPORTED_LANGS,
  NEGOTIATION_PHRASES,
  PHRASE_CATEGORY_ORDER,
  QUICK_REPLIES,
  t,
  getSpeechLocale,
  formatLangSwapPill
} from './i18n.js';
import { getArtworkUrl } from './pokedex.js';
import { resolveCustomImage, resolveBgImage } from './store.js';
import { renderQrToCanvas, buildDealShareUrl, DEFAULT_QR_ECC } from './qr.js';
import {
  escapeHtml,
  renderDexPillHtml,
  renderGenderBadgeHtml,
  resolveDisplayForm,
  formatPokeDisplayName,
  renderConfirmedCard,
  renderConfirmedPairHtml,
  buildGoSearchString
} from './ui-cards.js';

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

function formatFriendCode(raw) {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 12);
  if (!digits) return '';
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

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
  constructor({
    store,
    pokedex,
    showToast,
    openPhraseCard,
    openFullscreenQr,
    openExportCardZoom,
    onPreviewDealSheet,
    onStateChanged,
    onGoSettings,
    onContinueTrade,
    onOpenCatalog,
    syncModalLock
  }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openPhraseCard = openPhraseCard;
    this.openFullscreenQr = openFullscreenQr || (() => {});
    this.openExportCardZoom = typeof openExportCardZoom === 'function' ? openExportCardZoom : (() => {});
    this.onPreviewDealSheet = onPreviewDealSheet || (() => {});
    this.onStateChanged = onStateChanged;
    this.onGoSettings = onGoSettings;
    this.onContinueTrade = onContinueTrade || (() => {});
    this.onOpenCatalog = onOpenCatalog || (() => {});
    this.syncModalLock = syncModalLock || (() => {});

    this.board = {
      mode: 'active',
      activeTab: 'host',
      guestId: null,
      tradeRecordId: null,
      record: null,
      flipped: false,
      selectedHostKey: null,
      selectedGuestKey: null,
      hostItems: [],
      guestItems: [],
      hostNick: 'Host',
      guestNickname: '',
      guestLabel: '',
      source: 'qr',
      catalogSnapshot: null,
      partnerLang: 'en',
      primarySide: 'host' // 0° = Host primary, 180° = Guest primary
    };

    this.lastHandshakeRecord = null;
    this.handshakeFlipped = false;
    this.handshakePrimarySide = 'host';
    this.currentDealQrUrl = '';
    this.currentDealToken = '';
    this.friendFlipped = false;
    this.confirmFlipped = false;
    this.friendPrimarySide = 'partner';
    this.friendPartnerLang = 'en';
    this.transReverse = false;
    this.lastTranslation = { src: '', out: '', outLang: 'en', srcLang: 'ja' };
    this.activeSpeechRec = null;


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
  openActiveBoard(guestEntry, { autoSelectSingle = false, primarySide = 'host' } = {}) {
    const state = this.store.getState();
    const g = guestEntry.guest;
    const hostNick = state.profile.nickname || '';
    const source = g.source || (String(g.guestId || '').startsWith('C') ? 'catalog' : 'qr');
    const seqNum = Number(g.inPersonSeq) || 0;
    const catDefaultTitle = seqNum > 0
      ? t('catalogSeqBadge', this.hostLang, { n: seqNum })
      : t('catalogDirectPartner', this.hostLang);
    const guestLabel =
      source === 'catalog'
        ? (g.nickname || catDefaultTitle)
        : g.nickname
          ? `[${g.guestId}] ${g.nickname}`
          : `[${g.guestId}]`;

    const hostItems = (guestEntry.requestedOffers || []).map((r) => ({
      key: r.item.id,
      item: r.item,
      available: Boolean(r.available),
      outOfStock: Boolean(r.outOfStock),
      paused: Boolean(r.paused),
      deleted: Boolean(r.deleted),
      qty: r.deleted ? null : r.item.qty
    }));

    const guestItems = [
      ...(guestEntry.matchedWants || []).map((w) => ({
        key: `w:${w.item.id}`,
        item: w.item,
        isCustom: false,
        isSpeciesMatch: false,
        paused: Boolean(w.paused),
        deleted: Boolean(w.deleted)
      })),
      ...(guestEntry.customOffers || []).map((c) => ({
        key: `c:${c.item.id}`,
        item: c.item,
        isCustom: true,
        isSpeciesMatch: c.isSpeciesMatch,
        paused: false,
        deleted: false
      }))
    ];

    // If coming from Trade Catalog: 1 item -> auto-highlight it; 0 items -> auto-highlight Other/Any
    const availHostItems = hostItems.filter((x) => x.available);
    const initialHostKey = autoSelectSingle
      ? (availHostItems.length === 1 ? availHostItems[0].key : availHostItems.length === 0 ? '__other__' : null)
      : null;
    const availGuestItems = guestItems.filter((x) => !x.paused && !x.deleted);
    const initialGuestKey = autoSelectSingle
      ? (availGuestItems.length === 1 ? availGuestItems[0].key : availGuestItems.length === 0 ? '__other__' : null)
      : null;

    this.board = {
      ...this.board,
      mode: 'active',
      activeTab: 'host',
      guestId: g.guestId,
      tradeRecordId: null,
      record: null,
      flipped: false,
      selectedHostKey: initialHostKey,
      selectedGuestKey: initialGuestKey,
      hostItems,
      guestItems,
      hostNick,
      guestNickname: g.nickname || '',
      guestLabel,
      source,
      catalogSnapshot:
        source === 'catalog'
          ? {
              requestedOfferIds: g.requestedOfferIds || hostItems.map((h) => h.item.id),
              matchedWantIds: g.matchedWantIds || guestItems.map((gi) => gi.item.id)
            }
          : null,
      partnerLang: g.lang || state.prefs.partnerLang || 'en',
      primarySide
    };

    if ((this.hostLang === 'th' || this.board.partnerLang === 'th') && this.pokedex?.loadThaiNames) {
      this.pokedex.loadThaiNames().then((changed) => {
        if (changed && !this._el('#modal-trade-board').hidden) this._renderBoard();
      }).catch(() => {});
    }
    this._hideBoardLockNotice();
    this._renderBoard();
    const boardOtherInp = this._el('#input-board-other-note');
    if (boardOtherInp) boardOtherInp.value = '';
    this._el('#modal-trade-board').hidden = false;
    this.syncModalLock();
  }

  openReadOnlyBoard(record) {
    this.openDealSheet(record, { celebrate: false });
  }

  completeDirectDeal({
    guestId = 'CAT',
    guestNickname = '',
    guestLabel = '',
    guestLang = null,
    hostOfferItem = null,
    guestOfferItem = null,
    source = 'catalog',
    catalogSnapshot = null
  } = {}) {
    this._playHandshakeFeedback();
    const state = this.store.getState();
    const hNick = state.profile.nickname || '';
    const pLang = guestLang || this.partnerLang || 'en';
    const makeSnap = (it) => {
      if (!it || it.isOther) return { isOther: true };
      return {
        isOther: false,
        dex: it.dex,
        name: it.name || this.pokedex.getNames(it.dex),
        form: it.form || 'normal',
        formLabel: it.formLabel || '',
        ...(it.gender === 'm' || it.gender === 'f' ? { gender: it.gender } : {}),
        shiny: Boolean(it.shiny),
        bg: it.bg || 'none',
        gmax: Boolean(it.gmax),
        move: Boolean(it.move),
        note: it.note || '',
        ...(it.customImageId ? { customImageId: it.customImageId } : {}),
        ...(it.customImage ? { customImage: it.customImage } : {}),
        ...(it.bgImageId ? { bgImageId: it.bgImageId } : {}),
        ...(it.bgImage ? { bgImage: it.bgImage } : {}),
        ...(it.roCostumeId ? { roCostumeId: it.roCostumeId, roCostumeThumbKey: it.roCostumeThumbKey, roCostumeStdKey: it.roCostumeStdKey, roCostumeVer: it.roCostumeVer } : {}),
        ...(it.roBgId ? { roBgId: it.roBgId, roBgThumbKey: it.roBgThumbKey, roBgStdKey: it.roBgStdKey, roBgVer: it.roBgVer } : {})
      };
    };
    const record = this.store.completeTrade({
      guestId,
      guestNickname,
      guestLabel: guestLabel || t('catalogDirectPartner', this.hostLang),
      guestLang: pLang,
      hostNickname: hNick,
      hostOfferId: hostOfferItem?.id || '__other__',
      hostOfferSnap: makeSnap(hostOfferItem),
      guestOfferSnap: makeSnap(guestOfferItem),
      source,
      catalogSnapshot
    });
    this.onStateChanged();
    this.openDealSheet(record, { celebrate: true });
    return record;
  }

  openDealSheet(record, { celebrate = false } = {}) {
    if (!record) return;
    this.lastHandshakeRecord = record;
    this.handshakeFlipped = false;
    this.handshakePrimarySide = 'host';
    this.board.partnerLang = record.guestLang || this.partnerLang;
    this.board.primarySide = 'host';

    this._el('#modal-trade-confirm').hidden = true;
    this._el('#modal-trade-board').hidden = true;

    if ((this.hostLang === 'th' || this.board.partnerLang === 'th') && this.pokedex?.loadThaiNames) {
      this.pokedex.loadThaiNames().then((changed) => {
        if (changed && !this._el('#modal-handshake').hidden) this._renderHandshakeModal({ celebrate: false });
      }).catch(() => {});
    }
    this._renderHandshakeModal({ celebrate });
    const modalEl = this._el('#modal-handshake');
    const cardEl = this._el('#handshake-rotatable');
    cardEl.classList.remove('is-celebrating');
    modalEl.hidden = false;

    if (celebrate) {
      void cardEl.offsetWidth;
      cardEl.classList.add('is-celebrating');
      clearTimeout(this._celebrateTimer);
      this._celebrateTimer = setTimeout(() => {
        cardEl.classList.remove('is-celebrating');
      }, 950);
    }
    this.syncModalLock();
  }

  _formatItemName(item, lang) {
    return formatPokeDisplayName(item, this.pokedex, lang);
  }

  _renderBoardCard(entry, side, isSelected, pLang, hLang, disabled, guestLocked = false) {
    const item = entry.item;
    const pName = this._formatItemName(item, pLang);
    const hName = this._formatItemName(item, hLang);
    const formP = resolveDisplayForm(item, pLang);
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const meta = [isUnown ? '' : formP, item.note].filter(Boolean).join(' · ');
    const artUrl = resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender });
    const bgUrl = resolveBgImage(item);
    const cls = this.pokedex.getClassification(item.dex);

    const badges = [
      item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
      item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
      item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
      cls.legendary ? `<span class="tag tag-leg">🌟</span>` : '',
      cls.ub ? `<span class="tag tag-ub">👾</span>` : '',
      item.gmax ? `<span class="tag">👑</span>` : '',
      item.move ? `<span class="tag">⚔️</span>` : '',
      entry.isCustom ? `<span class="tag tag-custom">${escapeHtml(t('detailTagCustom', pLang))}</span>` : '',
      entry.deleted ? `<span class="tag tag-deleted">${escapeHtml(t('badgeDeleted', pLang))}</span>` : '',
      !entry.deleted && entry.outOfStock ? `<span class="tag tag-out">${escapeHtml(t('badgeOutOfStock', pLang))}</span>` : '',
      !entry.deleted && !entry.outOfStock && entry.paused ? `<span class="tag">${escapeHtml(t('badgePaused', pLang))}</span>` : '',
      entry.qty !== null && entry.qty !== undefined && !entry.outOfStock && !entry.deleted
        ? `<span class="mono stock-pill">×${entry.qty}</span>`
        : ''
    ].join('');

    const boardDexPill = renderDexPillHtml(item, 'board-dex-pill');
    return `
      <button class="board-card ${bgUrl ? 'has-card-bg' : ''} ${isSelected ? 'is-highlighted' : ''} ${disabled ? 'is-disabled' : ''} ${guestLocked ? 'is-guest-locked' : ''}"
              data-board-side="${side}" data-board-key="${escapeHtml(entry.key)}"
              type="button" ${disabled ? 'disabled' : ''} ${guestLocked ? 'aria-disabled="true"' : ''}>
        ${bgUrl ? `<img class="card-bg-img" src="${escapeHtml(bgUrl)}" alt="" aria-hidden="true" decoding="async">` : ''}
        <div class="sprite-wrap sprite-wrap-lg ${item.shiny ? 'is-shiny' : ''} ${bgUrl ? 'has-bg-img' : ''}">
          ${bgUrl ? `<img class="art-bg-img" src="${escapeHtml(bgUrl)}" alt="" aria-hidden="true" decoding="async">` : ''}
          <img class="poke-sprite" src="${escapeHtml(artUrl)}" alt="${escapeHtml(pName)}" loading="lazy"
               onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async">
          <span class="sprite-fallback mono" hidden>#${item.dex}</span>
          ${isUnown ? `<span class="unown-badge unown-badge-sm mono">${escapeHtml(item.form)}</span>` : ''}
        </div>
        <div class="board-card-body">
          <div class="board-card-titles${boardDexPill ? ' has-dex-pill' : ''}">
            ${boardDexPill}
            <div class="board-card-primary"><span class="board-card-name">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>${renderGenderBadgeHtml(item)}</div>
            ${hLang !== pLang ? `<div class="board-card-sub">${escapeHtml(hName)}</div>` : ''}
          </div>
          ${meta ? `<div class="poke-meta">${escapeHtml(meta)}</div>` : ''}
          <div class="tag-row" style="margin-top:4px;">${badges}</div>
        </div>
        <span class="board-pick-indicator">${isSelected ? '★' : ''}</span>
      </button>
    `;
  }

  _renderOtherCard(side, isSelected, pLang, hLang, isReadOnly, guestLocked = false) {
    const pText = t('otherAnyLabel', pLang);
    const hText = t('otherAnyLabel', hLang);
    return `
      <button class="board-card board-card-other ${isSelected ? 'is-highlighted' : ''} ${guestLocked ? 'is-guest-locked' : ''}"
              data-board-side="${side}" data-board-key="__other__"
              type="button" ${isReadOnly ? 'disabled' : ''} ${guestLocked ? 'aria-disabled="true"' : ''}>
        <div class="board-other-icon">＋</div>
        <div class="board-card-body">
          <div class="board-card-primary">${escapeHtml(pText)}</div>
          ${hLang !== pLang ? `<div class="board-card-sub">${escapeHtml(hText)}</div>` : ''}
        </div>
        <span class="board-pick-indicator">${isSelected ? '★' : ''}</span>
      </button>
    `;
  }

  _getBoardLangs() {
    const hLang = this.hostLang;
    const pLang = this.board.partnerLang || this.partnerLang || 'en';
    const primaryLang = this.board.primarySide === 'host' ? hLang : pLang;
    const subLang = this.board.primarySide === 'host' ? pLang : hLang;
    return { hLang, pLang, primaryLang, subLang };
  }

  _formatToggleBadge(primarySide, hLang, pLang) {
    const primary = primarySide === 'host' ? hLang : pLang;
    const sub = primarySide === 'host' ? pLang : hLang;
    return formatLangSwapPill(primary, sub);
  }

  _showBoardLockNotice(message) {
    const el = this._el('#board-lock-notice');
    if (!el) return;
    el.textContent = `🔒 ${message}`;
    el.hidden = false;
    el.classList.remove('is-pop');
    void el.offsetWidth;
    el.classList.add('is-pop');
    clearTimeout(this._boardLockTimer);
    this._boardLockTimer = setTimeout(() => {
      el.hidden = true;
    }, 3400);
  }

  _hideBoardLockNotice() {
    clearTimeout(this._boardLockTimer);
    const el = this._el('#board-lock-notice');
    if (el) el.hidden = true;
  }

  _renderBoard() {
    const b = this.board;
    const { hLang, pLang, primaryLang, subLang } = this._getBoardLangs();
    const isRO = b.mode === 'readonly';

    const surface = this._el('#trade-board-rotatable');
    surface.classList.toggle('is-flipped', b.flipped);
    const boardFlipBtn = this._el('#btn-board-flip');
    if (boardFlipBtn) {
      boardFlipBtn.classList.toggle('is-rotated', b.flipped);
      boardFlipBtn.setAttribute('aria-pressed', String(b.flipped));
    }
    surface.classList.toggle('is-dark', document.documentElement.dataset.theme === 'dark');
    surface.classList.toggle('is-readonly', isRO);

    // Unified top-right HOST⇄GUEST / EN⇄JP pill toggle (Always visible on Trade Board so JP⇄JP can unlock Guest mode!)
    const boardLangBtn = this._el('#btn-board-lang-toggle');
    boardLangBtn.hidden = false;
    if (hLang === pLang) {
      boardLangBtn.textContent = b.primarySide === 'partner' ? 'GUEST ⇄ HOST' : 'HOST ⇄ GUEST';
    } else {
      boardLangBtn.textContent = formatLangSwapPill(primaryLang, subLang);
    }

    // Single-language title only (selected display language)
    this._el('#board-title-primary').textContent = t('tradeBoardTitle', primaryLang);

    // Guest operation mode = partner language primary (auto-linked with 180° flip)
    const isGuestOp = b.primarySide === 'partner';
    this._el('#board-guest-badge').hidden = !isGuestOp;

    const roBadge = this._el('#board-readonly-badge');
    roBadge.hidden = !isRO;
    roBadge.textContent = t('boardReadOnlyBadge', primaryLang);

    this._el('#board-badge-row').hidden = !(isGuestOp || isRO);

    const hintEl = this._el('#board-hint');
    hintEl.hidden = isRO;
    hintEl.textContent = t('boardHintSelect', primaryLang);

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
          ? t('boardRoStockDelta', primaryLang, { before: rec.stockBefore, after: rec.stockAfter })
          : t('historyNoStockChange', primaryLang);
      roMetaBar.innerHTML = `
        <span class="mono">${escapeHtml(t('boardRoCompletedAt', primaryLang, { time: dtStr }))}</span>
        <span class="board-ro-stock-pill mono">${escapeHtml(stockBadgeText)}</span>
      `;
    } else {
      roMetaBar.innerHTML = '';
    }

    const hostNameP = b.hostNick || t('roleHost', primaryLang);
    const hostNameS = b.hostNick || t('roleHost', subLang);
    const hostOwnerP = t('boardHostOffers', primaryLang, { name: hostNameP });
    const hostOwnerS = primaryLang === subLang ? '' : t('boardHostOffers', subLang, { name: hostNameS });
    const guestOwnerP = t('boardGuestOffers', primaryLang, { name: b.guestLabel });
    const guestOwnerS = primaryLang === subLang ? '' : t('boardGuestOffers', subLang, { name: b.guestLabel });

    this._el('#board-host-head-p').textContent = hostOwnerP;
    this._el('#board-host-head-h').textContent = hostOwnerS;
    this._el('#board-guest-head-p').textContent = guestOwnerP;
    this._el('#board-guest-head-h').textContent = guestOwnerS;

    const hostPanelEl = this._el('#board-host-panel');
    const hostLockBadge = this._el('#board-host-lock-badge');
    const lockHostSelection = !isRO && isGuestOp;
    hostPanelEl.classList.toggle('is-host-locked', lockHostSelection);
    hostLockBadge.hidden = !lockHostSelection;
    if (lockHostSelection) {
      hostLockBadge.textContent = t('boardHostLockedBadge', primaryLang);
    }

    const unavailBanner = this._el('#board-unavailable-banner');
    const unavailHostCount = b.hostItems.filter((x) => x.outOfStock || x.paused || x.deleted).length;
    const availHostCount = b.hostItems.filter((x) => !(x.outOfStock || x.paused || x.deleted)).length;
    const showUnavailBanner = !isRO && unavailHostCount > 0;
    unavailBanner.hidden = !showUnavailBanner;
    if (showUnavailBanner) {
      const isAllUnavail = b.hostItems.length > 0 && availHostCount === 0;
      unavailBanner.classList.toggle('is-all', isAllUnavail);
      this._el('#board-unavail-text').textContent = `⚠️ ${
        isAllUnavail
          ? t('unavailableBannerAll', primaryLang)
          : t('unavailableBannerPartial', primaryLang, { count: unavailHostCount })
      }`;
      this._el('#btn-board-open-catalog').textContent = t('btnBrowseCatalogOther', primaryLang);
      this._el('#btn-board-sorry-phrase').textContent = t('btnShowAlreadyTradedCard', primaryLang);
    }

    const tabsBar = this._el('#board-tabs-bar');
    const guestPanelEl = this._el('#board-guest-panel');
    const dividerEl = this._el('#trade-board-rotatable .board-divider');
    const pairBar = this._el('#board-pair-summary');

    if (isRO) {
      if (tabsBar) tabsBar.hidden = true;
      if (hostPanelEl) hostPanelEl.hidden = false;
      if (guestPanelEl) guestPanelEl.hidden = false;
      if (dividerEl) dividerEl.hidden = false;
      if (pairBar) pairBar.hidden = true;
      // Top & Bottom 1-screen-fit unified confirmed cards (ZERO graying-out)
      this._el('#board-host-list').innerHTML = renderConfirmedCard(b.record?.hostOfferSnap, {
        pokedex: this.pokedex,
        variant: 'board',
        side: 'host',
        ownerPrimary: hostOwnerP,
        ownerSub: hostOwnerS,
        primaryLang,
        subLang,
        confirmed: true
      });
      this._el('#board-guest-list').innerHTML = renderConfirmedCard(b.record?.guestOfferSnap, {
        pokedex: this.pokedex,
        variant: 'board',
        side: 'guest',
        ownerPrimary: guestOwnerP,
        ownerSub: guestOwnerS,
        primaryLang,
        subLang,
        confirmed: true
      });
    } else {
      const isHostTab = b.activeTab !== 'guest';
      if (tabsBar) tabsBar.hidden = false;
      const tabHostBtn = this._el('#tab-board-host');
      const tabGuestBtn = this._el('#tab-board-guest');
      if (tabHostBtn) {
        tabHostBtn.textContent = `${hostOwnerP} (${b.hostItems.length})${b.selectedHostKey ? ' ✓' : ''}`;
        tabHostBtn.classList.toggle('is-active', isHostTab);
        tabHostBtn.setAttribute('aria-selected', String(isHostTab));
      }
      if (tabGuestBtn) {
        tabGuestBtn.textContent = `${guestOwnerP} (${b.guestItems.length})${b.selectedGuestKey ? ' ✓' : ''}`;
        tabGuestBtn.classList.toggle('is-active', !isHostTab);
        tabGuestBtn.setAttribute('aria-selected', String(!isHostTab));
      }
      if (hostPanelEl) hostPanelEl.hidden = !isHostTab;
      if (guestPanelEl) guestPanelEl.hidden = isHostTab;
      if (dividerEl) dividerEl.hidden = true;

      // Sort selected item to top
      const sortedHost = [...b.hostItems].sort((a, x) => Number(b.selectedHostKey === x.key) - Number(b.selectedHostKey === a.key));
      const hostCards = sortedHost.map((entry) =>
        this._renderBoardCard(
          entry,
          'host',
          b.selectedHostKey === entry.key,
          primaryLang,
          subLang,
          Boolean(entry.outOfStock || entry.paused || entry.deleted),
          lockHostSelection
        )
      );
      const hostOtherHtml = this._renderOtherCard('host', b.selectedHostKey === '__other__', primaryLang, subLang, false, lockHostSelection);
      if (b.selectedHostKey === '__other__') hostCards.unshift(hostOtherHtml);
      else hostCards.push(hostOtherHtml);
      this._el('#board-host-list').innerHTML = hostCards.join('');

      const sortedGuest = [...b.guestItems].sort((a, x) => Number(b.selectedGuestKey === x.key) - Number(b.selectedGuestKey === a.key));
      const guestCards = sortedGuest.map((entry) =>
        this._renderBoardCard(
          entry,
          'guest',
          b.selectedGuestKey === entry.key,
          primaryLang,
          subLang,
          Boolean(entry.paused || entry.deleted)
        )
      );
      const guestOtherHtml = this._renderOtherCard('guest', b.selectedGuestKey === '__other__', primaryLang, subLang, false);
      if (b.selectedGuestKey === '__other__') guestCards.unshift(guestOtherHtml);
      else guestCards.push(guestOtherHtml);
      this._el('#board-guest-list').innerHTML = guestCards.join('');

      // 1-line pair summary bar above footer
      if (pairBar) {
        const hEnt = b.hostItems.find((x) => x.key === b.selectedHostKey);
        const gEnt = b.guestItems.find((x) => x.key === b.selectedGuestKey);
        const hLbl = b.selectedHostKey === '__other__'
          ? t('otherAnyLabel', primaryLang)
          : hEnt ? `${hEnt.item.shiny ? '✨' : ''}${this._formatItemName(hEnt.item, primaryLang)}` : '—';
        const gLbl = b.selectedGuestKey === '__other__'
          ? t('otherAnyLabel', primaryLang)
          : gEnt ? `${gEnt.item.shiny ? '✨' : ''}${this._formatItemName(gEnt.item, primaryLang)}` : '—';
        pairBar.hidden = !(b.selectedHostKey || b.selectedGuestKey);
        pairBar.innerHTML = `<span class="board-pair-item">${escapeHtml(hLbl)}</span><span class="board-pair-arrow">⇄</span><span class="board-pair-item">${escapeHtml(gLbl)}</span>`;
      }
    }

    const otherNoteWrap = this._el('#board-other-note-wrap');
    if (otherNoteWrap) {
      const hasOtherSel = b.selectedHostKey === '__other__' || b.selectedGuestKey === '__other__';
      const showOtherNote = !isRO && !isGuestOp && !b.flipped && hasOtherSel;
      otherNoteWrap.hidden = !showOtherNote;
      if (showOtherNote) {
        const lbl = this._el('#lbl-board-other-note');
        const inp = this._el('#input-board-other-note');
        if (lbl) lbl.textContent = t('boardConfirmOtherNoteLabel', primaryLang);
        if (inp) inp.placeholder = t('boardConfirmOtherNotePlaceholder', primaryLang);
      }
    }

    this._el('#board-footer-active').hidden = isRO;
    this._el('#board-footer-readonly').hidden = !isRO;

    if (!isRO) {
      this._el('#btn-board-phrases').textContent = t('boardBtnPhrases', primaryLang);
      const agreeBtn = this._el('#btn-board-agree');
      if (isGuestOp) {
        agreeBtn.textContent = `🔒 ${t('boardBtnAgree', primaryLang)}`;
        agreeBtn.disabled = false;
        agreeBtn.classList.add('is-guest-locked');
        agreeBtn.setAttribute('aria-disabled', 'true');
      } else {
        agreeBtn.textContent = t('boardBtnAgree', primaryLang);
        agreeBtn.classList.remove('is-guest-locked');
        agreeBtn.removeAttribute('aria-disabled');
        agreeBtn.disabled = !(b.selectedHostKey && b.selectedGuestKey);
      }
    } else {
      this._el('#btn-board-ro-undo').textContent = t('boardBtnUndoShort', primaryLang);
      this._el('#btn-board-ro-continue').textContent = t('btnContinueTradeShort', primaryLang);
      const roFriendBtn = this._el('#btn-board-ro-friend');
      roFriendBtn.hidden = !this._hasFriendCode();
      roFriendBtn.textContent = t('boardBtnFriendShort', primaryLang);
    }
  }

  // -------------------- In-Board Negotiation Drawer (3 Categories · Syncs 180° & Lang) --------------------
  _openNegotiationDrawer() {
    this._externalDrawerCtx = null;
    const { primaryLang, subLang } = this._getBoardLangs();
    const isFlipped = Boolean(this.board.flipped);
    this._renderAndShowPhraseDrawer({ primaryLang, subLang, flipped: isFlipped });
  }

  openExternalPhraseDrawer({ primaryLang = 'en', subLang = 'ja', flipped = false } = {}) {
    this._externalDrawerCtx = { primaryLang, subLang, flipped: Boolean(flipped) };
    this._renderAndShowPhraseDrawer(this._externalDrawerCtx);
  }

  _renderAndShowPhraseDrawer({ primaryLang, subLang, flipped = false }) {
    const backdrop = this._el('#board-drawer-backdrop');
    backdrop.classList.toggle('is-flipped', Boolean(flipped));

    this._el('#board-drawer-title').textContent = t('boardDrawerTitle', primaryLang);
    const qrWrap = this._el('#board-quick-reply-bar');
    if (qrWrap) {
      qrWrap.hidden = false;
      this._el('#board-quick-reply-title').textContent = t('boardQuickReplyTitle', primaryLang);
      this._el('#btn-qreply-ok').textContent = t('qrReplyOk', primaryLang);
      this._el('#btn-qreply-30day').textContent = t('qrReply30Day', primaryLang);
      this._el('#btn-qreply-other').textContent = t('qrReplyOther', primaryLang);
      this._el('#btn-qreply-pass').textContent = t('qrReplyPass', primaryLang);
    }
    this._el('#board-drawer-list').innerHTML = renderGroupedPhrasesHtml(
      primaryLang,
      subLang,
      'data-drawer-phrase'
    );
    backdrop.hidden = false;
    const sheet = backdrop.querySelector('.drawer-sheet');
    if (sheet) sheet.scrollTop = 0;
    this.syncModalLock();
  }

  // -------------------- Confirm & Handshake Deal Flow (Unified Confirmed Cards + Celebration) --------------------
  _openAgreeConfirm() {
    this.confirmFlipped = false;
    const noteInput = this._el('#input-confirm-other-note');
    if (noteInput) noteInput.value = '';
    this._renderAgreeConfirm();
    this._el('#modal-trade-confirm').hidden = false;
    this.syncModalLock();
  }

  _renderAgreeConfirm() {
    const b = this.board;
    const { hLang, pLang, primaryLang, subLang } = this._getBoardLangs();
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);

    const hostPokeName = hostEntry
      ? this._formatItemName(hostEntry.item, primaryLang)
      : t('otherAnyLabel', primaryLang);

    this._el('#confirm-trade-title').textContent = t('boardConfirmTitle', primaryLang);
    const subTitleEl = this._el('#confirm-trade-title-sub');
    subTitleEl.hidden = true;
    subTitleEl.textContent = '';

    const confLangBtn = this._el('#btn-confirm-lang-toggle');
    confLangBtn.hidden = hLang === pLang;
    confLangBtn.textContent = this._formatToggleBadge(b.primarySide, hLang, pLang);

    this._el('#confirm-trade-pair').innerHTML = renderConfirmedPairHtml({
      pokedex: this.pokedex,
      hostItem: hostEntry ? hostEntry.item : { isOther: true },
      guestItem: guestEntry ? guestEntry.item : { isOther: true },
      hostNick: b.hostNick,
      guestLabel: b.guestLabel,
      primaryLang,
      subLang,
      confirmed: false,
      celebrate: false
    });

    const hasOtherSide = !hostEntry || !guestEntry;
    const otherNoteWrap = this._el('#confirm-other-note-wrap');
    if (otherNoteWrap) {
      otherNoteWrap.hidden = !hasOtherSide;
      if (hasOtherSide) {
        this._el('#lbl-confirm-other-note').textContent = t('boardConfirmOtherNoteLabel', primaryLang);
        this._el('#input-confirm-other-note').placeholder = t('boardConfirmOtherNotePlaceholder', primaryLang);
      }
    }

    const stockEl = this._el('#confirm-trade-stock');
    if (hostEntry && typeof hostEntry.item.qty === 'number') {
      const before = hostEntry.item.qty;
      const after = Math.max(0, before - 1);
      stockEl.textContent = t('boardConfirmStockChange', primaryLang, {
        name: hostPokeName,
        before,
        after
      });
    } else {
      stockEl.textContent = t('boardConfirmNoStockChange', primaryLang);
    }

    const confirmSurf = this._el('#confirm-trade-rotatable');
    if (confirmSurf) confirmSurf.classList.toggle('is-flipped', this.confirmFlipped);
    const confirmFlipBtn = this._el('#btn-confirm-flip');
    if (confirmFlipBtn) {
      confirmFlipBtn.classList.toggle('is-rotated', this.confirmFlipped);
      confirmFlipBtn.setAttribute('aria-pressed', String(this.confirmFlipped));
    }

    this._el('#btn-confirm-trade-cancel').textContent = t('btnCancel', primaryLang);
    const goBtn = this._el('#btn-confirm-trade-go');
    goBtn.textContent = t('boardConfirmProceed', primaryLang);
    goBtn.disabled = Boolean(this.confirmFlipped);
  }

  _playHandshakeFeedback() {
    // Tactile vibration (Android Chrome; silently ignored on unsupported iOS)
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([40, 35, 90]);
      }
    } catch {
      // Ignore
    }

    // Crisp offline Web Audio chime (C5 -> E5 -> G5; respects device silent/mute switch)
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.065);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.065);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.065 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.065 + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.065);
        osc.stop(now + idx * 0.065 + 0.26);
      });
      setTimeout(() => {
        try { ctx.close(); } catch { /* ignore */ }
      }, 650);
    } catch {
      // Ignore audio errors
    }
  }

  _executeTradeCompletion() {
    this._playHandshakeFeedback();
    const b = this.board;
    const pLang = b.partnerLang;
    const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
    const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);

    const otherNote = String(this._el('#input-board-other-note')?.value || this._el('#input-confirm-other-note')?.value || '').trim().slice(0, 32);
    const makeSnap = (entry) => {
      if (!entry) return otherNote ? { isOther: true, note: otherNote } : { isOther: true };
      const it = entry.item;
      return {
        isOther: false,
        dex: it.dex,
        name: it.name || this.pokedex.getNames(it.dex),
        form: it.form || 'normal',
        formLabel: it.formLabel || '',
        ...(it.gender === 'm' || it.gender === 'f' ? { gender: it.gender } : {}),
        shiny: Boolean(it.shiny),
        bg: it.bg || 'none',
        gmax: Boolean(it.gmax),
        move: Boolean(it.move),
        note: it.note || '',
        ...(it.customImageId ? { customImageId: it.customImageId } : {}),
        ...(it.customImage ? { customImage: it.customImage } : {}),
        ...(it.bgImageId ? { bgImageId: it.bgImageId } : {}),
        ...(it.bgImage ? { bgImage: it.bgImage } : {}),
        ...(it.roCostumeId ? { roCostumeId: it.roCostumeId, roCostumeThumbKey: it.roCostumeThumbKey, roCostumeStdKey: it.roCostumeStdKey, roCostumeVer: it.roCostumeVer } : {}),
        ...(it.roBgId ? { roBgId: it.roBgId, roBgThumbKey: it.roBgThumbKey, roBgStdKey: it.roBgStdKey, roBgVer: it.roBgVer } : {})
      };
    };

    const record = this.store.completeTrade({
      guestId: b.guestId,
      guestNickname: b.guestNickname,
      guestLabel: b.guestLabel,
      guestLang: pLang,
      hostNickname: b.hostNick,
      hostOfferId: hostEntry ? hostEntry.item.id : '__other__',
      hostOfferSnap: makeSnap(hostEntry),
      guestOfferSnap: makeSnap(guestEntry),
      source: b.source,
      catalogSnapshot: b.catalogSnapshot
    });

    this.onStateChanged();
    this.openDealSheet(record, { celebrate: true });
  }

  async _renderGuestDealQr(record, hLang, pLang) {
    const canvas = this._el('#handshake-guest-qr-canvas');
    if (!canvas || !record) return;
    const baseUrl = window.location.origin + window.location.pathname;
    try {
      const { url, token } = await buildDealShareUrl({
        baseUrl,
        hostNickname: record.hostNickname || this.store.getState().profile.nickname || '',
        guestLabel: record.guestLabel || '',
        hostLang: hLang,
        partnerLang: pLang,
        hostItem: record.hostOfferSnap,
        guestItem: record.guestOfferSnap
      });
      if (this.lastHandshakeRecord?.id !== record.id) return;
      this.currentDealQrUrl = url;
      this.currentDealToken = token;
      renderQrToCanvas(canvas, url, { ecc: DEFAULT_QR_ECC, targetSize: 72 });
    } catch (err) {
      console.error('Deal QR generation failed:', err);
    }
  }

  _renderHandshakeModal({ celebrate = false } = {}) {
    const record = this.lastHandshakeRecord;
    if (!record) return;
    const hLang = this.hostLang;
    const pLang = record.guestLang || this.board.partnerLang || this.partnerLang;
    const primarySide = this.handshakePrimarySide || 'host';
    const primaryLang = primarySide === 'partner' ? pLang : hLang;
    const subLang = primarySide === 'partner' ? hLang : pLang;

    const hsSurf = this._el('#handshake-rotatable');
    if (hsSurf) hsSurf.classList.toggle('is-flipped', this.handshakeFlipped);
    const hsFlipBtn = this._el('#btn-handshake-flip');
    if (hsFlipBtn) {
      hsFlipBtn.classList.toggle('is-rotated', this.handshakeFlipped);
      hsFlipBtn.setAttribute('aria-pressed', String(this.handshakeFlipped));
    }

    this._el('#handshake-title').textContent = t('boardHandshakeTitle', primaryLang);
    const hsLangBtn = this._el('#btn-handshake-lang-toggle');
    hsLangBtn.hidden = hLang === pLang;
    hsLangBtn.textContent = this._formatToggleBadge(primarySide, hLang, pLang);

    const timeEl = this._el('#handshake-time-pill');
    if (timeEl) {
      if (record.completedAt) {
        const dtStr = new Date(record.completedAt).toLocaleString([], {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit'
        });
        timeEl.textContent = dtStr;
        timeEl.hidden = false;
      } else {
        timeEl.hidden = true;
      }
    }

    const stockPillText =
      record.stockDecremented && record.stockBefore !== null && record.stockAfter !== null
        ? t('boardRoStockDelta', primaryLang, { before: record.stockBefore, after: record.stockAfter })
        : t('historyNoStockChange', primaryLang);
    this._el('#handshake-stock-pill').textContent = stockPillText;

    // Host GO Search Copy bar (strictly formatted in Host's own language hLang!)
    const hostSearchStr = buildGoSearchString(record.hostOfferSnap, hLang, {
      includeNotTraded: true,
      includeMove: true
    });
    const hostFooterHtml = hostSearchStr
      ? `
        <div class="cc-go-search-bar">
          <code class="cc-go-search-code mono" title="${escapeHtml(hostSearchStr)}">${escapeHtml(hostSearchStr)}</code>
          <button class="btn btn-secondary btn-xs cc-go-copy-btn" data-copy-host-go="1" type="button">${escapeHtml(t('goSearchCopyBtn', hLang))}</button>
        </div>
      `
      : '';

    // Guest Inline Deal QR bar (formatted in Partner's language pLang!)
    const guestSearchStr = buildGoSearchString(record.guestOfferSnap, pLang, {
      includeNotTraded: true,
      includeMove: true
    });
    this.currentDealQrUrl = '';
    this.currentDealToken = '';
    const guestFooterHtml = guestSearchStr
      ? `
        <div class="cc-guest-qr-bar">
          <button class="cc-guest-qr-trigger" data-zoom-deal-qr="1" type="button" aria-label="${escapeHtml(t('goSearchGuestQrTitle', primaryLang))}">
            <canvas id="handshake-guest-qr-canvas" class="cc-guest-qr-canvas"></canvas>
            <div class="cc-guest-qr-info">
              <div class="cc-guest-qr-title">${escapeHtml(t('goSearchGuestQrTitle', primaryLang))}</div>
              <code class="cc-guest-qr-code mono">${escapeHtml(guestSearchStr)}</code>
              <div class="cc-guest-qr-hint">${escapeHtml(t('goSearchGuestQrHint', primaryLang))}</div>
            </div>
          </button>
          ${this.store.getState().prefs.showTestButtons ? `<button class="btn btn-ghost btn-xs cc-guest-preview-btn" data-preview-deal-sheet="1" type="button">${escapeHtml(t('goSearchGuestPreviewBtn', primaryLang))}</button>` : ''}
        </div>
      `
      : '';

    this._el('#handshake-pair-cards').innerHTML = renderConfirmedPairHtml({
      pokedex: this.pokedex,
      hostItem: record.hostOfferSnap,
      guestItem: record.guestOfferSnap,
      hostNick: record.hostNickname || this.store.getState().profile.nickname || t('roleHost', primaryLang),
      guestLabel: record.guestLabel,
      primaryLang,
      subLang,
      confirmed: true,
      celebrate,
      hostFooterHtml,
      guestFooterHtml
    });

    if (guestSearchStr) {
      this._renderGuestDealQr(record, hLang, pLang);
    }

    const hasFriend = this._hasFriendCode();
    this._el('#handshake-sub').textContent = t(
      hasFriend ? 'boardHandshakeSub' : 'boardHandshakeSubNoFriend',
      primaryLang
    );
    const hsFriendBtn = this._el('#btn-handshake-friend');
    hsFriendBtn.hidden = !hasFriend;
    hsFriendBtn.textContent = t('boardHandshakeBtnFriend', primaryLang);
    this._el('#btn-handshake-continue').textContent = t('btnContinueTradeShort', primaryLang);
    this._el('#btn-handshake-undo').textContent = t('boardBtnUndoShort', primaryLang);
    this._el('#btn-handshake-close').setAttribute('aria-label', t('boardHandshakeBtnClose', primaryLang));
  }

  // ==========================================================================
  // 2. HOST PRIVATE FRIEND EXCHANGE SCREEN
  // ==========================================================================
  _hasFriendCode() {
    const code = this.store.getState().profile?.friendCode || '';
    return Boolean(String(code).replace(/\D/g, ''));
  }

  openFriendExchangeScreen({ primarySide = 'partner', partnerLang = null } = {}) {
    if (!this._hasFriendCode()) return;
    this.friendFlipped = false;
    this.friendPrimarySide = primarySide;
    this.friendPartnerLang = partnerLang || this.board.partnerLang || this.partnerLang || 'en';
    this._el('#friend-card-rotatable').classList.remove('is-flipped');
    const frFlipBtn = this._el('#btn-flip-friend');
    if (frFlipBtn) {
      frFlipBtn.classList.remove('is-rotated');
      frFlipBtn.setAttribute('aria-pressed', 'false');
    }
    this._renderFriendExchangeScreen();
    this._el('#modal-friend-exchange').hidden = false;
    this.syncModalLock();
  }

  _renderFriendExchangeScreen() {
    const hLang = this.hostLang;
    const pLang = this.friendPartnerLang || this.partnerLang || 'en';
    const primaryLang = this.friendPrimarySide === 'host' ? hLang : pLang;
    const subLang = this.friendPrimarySide === 'host' ? pLang : hLang;

    // Unified top-right EN⇄JP pill toggle inside Friend Exchange Modal
    const friendLangBtn = this._el('#btn-friend-lang-toggle');
    friendLangBtn.hidden = hLang === pLang;
    friendLangBtn.textContent = formatLangSwapPill(primaryLang, subLang);

    const profile = this.store.getState().profile;
    const digits = String(profile.friendCode || '').replace(/\D/g, '');
    const formatted = formatFriendCode(digits);

    this._el('#friend-modal-title').textContent = t('friendModalTitle', primaryLang);
    this._el('#friend-privacy-banner').textContent = t('friendPrivacyBanner', primaryLang);
    this._el('#lbl-friend-trainer').textContent = t('friendTrainerLabel', primaryLang);
    this._el('#lbl-friend-code').textContent = t('friendCodeLabel', primaryLang);

    this._el('#val-friend-trainer').textContent = profile.trainerName || t('friendNotSet', primaryLang);
    this._el('#val-friend-code').textContent = formatted || t('friendNotSet', primaryLang);

    const qrStage = this._el('#friend-qr-stage');
    const copyBtn = this._el('#btn-copy-friend-code');
    const settingsBtn = this._el('#btn-friend-open-settings');

    if (digits.length === 12) {
      qrStage.hidden = false;
      copyBtn.hidden = false;
      settingsBtn.hidden = true;
      copyBtn.textContent = t('btnCopyFriendCode', primaryLang);
      this._el('#friend-qr-hint').textContent = t('friendQrHint', primaryLang);
      renderQrToCanvas(this._el('#friend-code-qr-canvas'), digits, { ecc: 'M', targetSize: 210 });
    } else {
      qrStage.hidden = true;
      copyBtn.hidden = digits.length === 0;
      copyBtn.textContent = t('btnCopyFriendCode', primaryLang);
      settingsBtn.hidden = false;
      settingsBtn.textContent = t('friendOpenSettingsBtn', primaryLang);
    }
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

    if (fromLang === toLang) {
      this.lastTranslation = { src: text, out: text, srcLang: fromLang, outLang: toLang };
      outBox.hidden = false;
      outText.textContent = text;
      largeBtn.hidden = false;
      this.showToast(t('transSameLang', hLang));
      return;
    }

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
      const status = Number(json?.responseStatus || 200);
      const translated = String(json?.responseData?.translatedText || '').trim();
      if (
        status !== 200 ||
        !translated ||
        translated.toUpperCase().includes('PLEASE SELECT TWO DISTINCT LANGUAGES') ||
        translated.toUpperCase().includes('MYMEMORY WARNING')
      ) {
        throw new Error(`API error (${status})`);
      }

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
    rec.onerror = (ev) => {
      this.activeSpeechRec = null;
      micBtn.classList.remove('is-recording');
      this.renderInterpreter();
      if (ev?.error !== 'aborted') {
        this.showToast(t('toastVoiceError', this.hostLang));
      }
    };
    rec.onend = () => {
      this.activeSpeechRec = null;
      micBtn.classList.remove('is-recording');
      this.renderInterpreter();
    };
    try {
      rec.start();
    } catch {
      this.activeSpeechRec = null;
      micBtn.classList.remove('is-recording');
      this.renderInterpreter();
      this.showToast(t('toastVoiceError', this.hostLang));
    }
  }

  // ==========================================================================
  // 4. ILLUSTRATED INTERACTIVE TUTORIAL MODAL
  // ==========================================================================
  // ==========================================================================
  // EVENT WIRING
  // ==========================================================================
  _bindEvents() {
    this._el('#btn-close-board').addEventListener('click', () => {
      this._hideBoardLockNotice();
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-board-flip').addEventListener('click', () => {
      this.board.flipped = !this.board.flipped;
      this.board.primarySide = this.board.flipped ? 'partner' : 'host';
      this._hideBoardLockNotice();
      this._renderBoard();
    });

    // Unified top-right EN⇄JP toggle inside Trade Board (Active & Read-Only)
    this._el('#btn-board-lang-toggle').addEventListener('click', () => {
      this.board.primarySide = this.board.primarySide === 'partner' ? 'host' : 'partner';
      this._hideBoardLockNotice();
      this._renderBoard();
    });

    // 1-tap Host / Guest primary toggle inside Confirm & Handshake modals
    this._el('#btn-confirm-lang-toggle').addEventListener('click', () => {
      this.board.primarySide = this.board.primarySide === 'partner' ? 'host' : 'partner';
      this._renderBoard();
      this._renderAgreeConfirm();
    });
    this._el('#btn-confirm-flip')?.addEventListener('click', () => {
      this.confirmFlipped = !this.confirmFlipped;
      this.board.primarySide = this.confirmFlipped ? 'partner' : 'host';
      this._renderBoard();
      this._renderAgreeConfirm();
    });
    this._el('#confirm-trade-pair')?.addEventListener('click', (e) => {
      const artWrap = e.target.closest('[data-zoom-card-side]');
      const cardEl = !artWrap && !e.target.closest('button, a, input, code') ? e.target.closest('.confirmed-card[data-confirmed-side]') : null;
      const zoomTarget = artWrap || cardEl;
      if (!zoomTarget) return;
      e.stopPropagation();
      const side = artWrap ? artWrap.dataset.zoomCardSide : cardEl.dataset.confirmedSide;
      const b = this.board;
      const hostEntry = b.hostItems.find((x) => x.key === b.selectedHostKey);
      const guestEntry = b.guestItems.find((x) => x.key === b.selectedGuestKey);
      const item = side === 'host' ? hostEntry?.item : guestEntry?.item;
      if (item && !item.isOther) {
        const { primaryLang, subLang } = this._getBoardLangs();
        const hostNick = b.hostNick || this.store.getState().profile.nickname || t('roleHost', primaryLang);
        const guestLbl = b.guestLabel || t('roleGuest', primaryLang);
        const zTitle = side === 'host'
          ? t('detailSectionHostOffers', primaryLang, { host: hostNick })
          : t('detailSectionGuestOffers', primaryLang, { guest: guestLbl });
        this.openExportCardZoom(item, {
          primaryLang,
          subLang,
          flipped: Boolean(this.confirmFlipped),
          title: zTitle
        });
      }
    });
    this._el('#btn-handshake-lang-toggle').addEventListener('click', () => {
      this.handshakePrimarySide = this.handshakePrimarySide === 'partner' ? 'host' : 'partner';
      this._renderHandshakeModal();
    });
    this._el('#btn-handshake-flip')?.addEventListener('click', () => {
      this.handshakeFlipped = !this.handshakeFlipped;
      this.handshakePrimarySide = this.handshakeFlipped ? 'partner' : 'host';
      this._renderHandshakeModal();
    });
    this._el('#handshake-pair-cards')?.addEventListener('click', async (e) => {
      const artWrap = e.target.closest('[data-zoom-card-side]');
      const cardEl = !artWrap && !e.target.closest('button, a, input, code') ? e.target.closest('.confirmed-card[data-confirmed-side]') : null;
      const zoomTarget = artWrap || cardEl;
      if (zoomTarget && this.lastHandshakeRecord) {
        e.stopPropagation();
        const side = artWrap ? artWrap.dataset.zoomCardSide : cardEl.dataset.confirmedSide;
        const rec = this.lastHandshakeRecord;
        const item = side === 'host' ? rec.hostOfferSnap : rec.guestOfferSnap;
        if (item && !item.isOther) {
          const hLang = this.hostLang;
          const pLang = rec.guestLang || this.board.partnerLang || this.partnerLang;
          const primarySide = this.handshakePrimarySide || 'host';
          const primaryLang = primarySide === 'partner' ? pLang : hLang;
          const subLang = primarySide === 'partner' ? hLang : pLang;
          const hostNick = rec.hostNickname || this.store.getState().profile.nickname || t('roleHost', primaryLang);
          const guestLbl = rec.guestLabel || t('roleGuest', primaryLang);
          const zTitle = side === 'host'
            ? t('detailSectionHostOffers', primaryLang, { host: hostNick })
            : t('detailSectionGuestOffers', primaryLang, { guest: guestLbl });
          this.openExportCardZoom(item, {
            primaryLang,
            subLang,
            flipped: this.handshakeFlipped,
            title: zTitle
          });
        }
        return;
      }
      const copyBtn = e.target.closest('[data-copy-host-go]');
      if (copyBtn && this.lastHandshakeRecord) {
        const hLang = this.hostLang;
        const q = buildGoSearchString(this.lastHandshakeRecord.hostOfferSnap, hLang, {
          includeNotTraded: true,
          includeMove: true
        });
        if (!q) return;
        try {
          await navigator.clipboard?.writeText(q);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = q;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        copyBtn.textContent = `✓ ${t('goSearchCopyDone', hLang)}`;
        setTimeout(() => {
          copyBtn.textContent = t('goSearchCopyBtn', hLang);
        }, 1400);
        this.showToast(t('goSearchCopiedToast', hLang, { q }));
        return;
      }

      const prevBtn = e.target.closest('[data-preview-deal-sheet]');
      if (prevBtn && this.currentDealToken) {
        const pLang = this.lastHandshakeRecord?.guestLang || this.board.partnerLang || this.partnerLang;
        this.onPreviewDealSheet(this.currentDealToken, pLang);
        return;
      }

      const zoomBtn = e.target.closest('[data-zoom-deal-qr]');
      if (zoomBtn && this.currentDealQrUrl) {
        this.openFullscreenQr(this.currentDealQrUrl, DEFAULT_QR_ECC);
      }
    });

    this._el('#trade-board-rotatable').addEventListener('click', (e) => {
      if (this.board.mode === 'readonly') return;
      const card = e.target.closest('[data-board-side]');
      if (!card || card.disabled) return;
      const side = card.dataset.boardSide;
      const key = card.dataset.boardKey;

      if (side === 'host') {
        if (this.board.primarySide === 'partner') {
          const { primaryLang } = this._getBoardLangs();
          this._showBoardLockNotice(t('boardGuestLockHostOffer', primaryLang));
          return;
        }
        this.board.selectedHostKey = this.board.selectedHostKey === key ? null : key;
      } else {
        this.board.selectedGuestKey = this.board.selectedGuestKey === key ? null : key;
      }
      this._renderBoard();
      requestAnimationFrame(() => {
        const listEl = this._el(side === 'host' ? '#board-host-list' : '#board-guest-list');
        const target = listEl?.querySelector(`[data-board-key="${CSS.escape(key)}"]`);
        if (target) {
          target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          target.classList.add('is-just-toggled');
          setTimeout(() => target.classList.remove('is-just-toggled'), 550);
        }
      });
    });

    this._el('#board-tabs-bar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-board-tab]');
      if (!btn) return;
      this.board.activeTab = btn.dataset.boardTab === 'guest' ? 'guest' : 'host';
      this._renderBoard();
      const body = this._el('#trade-board-rotatable .board-body');
      if (body) body.scrollTop = 0;
    });

    // Quick Reply 4 buttons inside Phrase Drawer (supports both Trade Board & Guest Screen)
    this._el('#board-quick-reply-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-qreply]');
      if (!btn) return;
      const entry = QUICK_REPLIES[btn.dataset.qreply];
      if (!entry) return;
      this._el('#board-drawer-backdrop').hidden = true;
      if (this._externalDrawerCtx) {
        const ctx = this._externalDrawerCtx;
        this.openPhraseCard({
          partnerText: entry[ctx.subLang] || entry.en,
          hostSubText: entry[ctx.primaryLang] || entry.en,
          targetLang: ctx.subLang,
          flipped: ctx.flipped
        });
        return;
      }
      this.openPhraseCard({
        partnerText: entry[this.board.partnerLang] || entry.en,
        hostSubText: entry[this.hostLang] || entry.en,
        targetLang: this.board.partnerLang,
        flipped: this.board.flipped
      });
    });

    // Unavailable recovery actions inside Trade Board
    this._el('#btn-board-open-catalog').addEventListener('click', () => {
      const pLang = this.board.partnerLang || this.partnerLang;
      const reuseId = this.board.source === 'catalog' ? this.board.guestId : null;
      this._hideBoardLockNotice();
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
      this.onOpenCatalog(pLang, reuseId);
    });
    this._el('#btn-board-sorry-phrase').addEventListener('click', () => {
      const phrase = NEGOTIATION_PHRASES.find((p) => p.id === 'already_traded');
      if (!phrase) return;
      this.openPhraseCard({
        partnerText: phrase.text[this.board.partnerLang] || phrase.text.en,
        hostSubText: phrase.text[this.hostLang] || phrase.text.en,
        targetLang: this.board.partnerLang,
        flipped: this.board.flipped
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
      if (this._externalDrawerCtx) {
        const ctx = this._externalDrawerCtx;
        this.openPhraseCard({
          partnerText: phrase.text[ctx.subLang] || phrase.text.en,
          hostSubText: phrase.text[ctx.primaryLang] || phrase.text.en,
          targetLang: ctx.subLang,
          flipped: ctx.flipped
        });
        return;
      }
      this.openPhraseCard({
        partnerText: phrase.text[this.board.partnerLang],
        hostSubText: phrase.text[this.hostLang],
        targetLang: this.board.partnerLang,
        flipped: this.board.flipped
      });
    });

    // Agree -> Confirm -> Handshake
    this._el('#btn-board-agree').addEventListener('click', () => {
      if (this.board.primarySide === 'partner') {
        const { primaryLang } = this._getBoardLangs();
        this._showBoardLockNotice(t('boardGuestLockAgree', primaryLang));
        return;
      }
      if (!(this.board.selectedHostKey && this.board.selectedGuestKey)) return;
      this._executeTradeCompletion();
    });
    this._el('#btn-confirm-trade-cancel').addEventListener('click', () => {
      this._el('#modal-trade-confirm').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-confirm-trade-go').addEventListener('click', () => this._executeTradeCompletion());

    this._el('#btn-handshake-friend').addEventListener('click', () => {
      // Keep Unified Deal Sheet open underneath so closing Friend Screen returns directly here!
      const pLang = this.lastHandshakeRecord?.guestLang || this.board.partnerLang || this.partnerLang;
      this.openFriendExchangeScreen({
        primarySide: 'partner',
        partnerLang: pLang
      });
    });
    this._el('#btn-handshake-continue').addEventListener('click', () => {
      const rec = this.lastHandshakeRecord;
      const side = this.handshakePrimarySide || 'host';
      this._el('#modal-handshake').hidden = true;
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
      if (rec) this.onContinueTrade(rec, { primarySide: side });
    });
    this._el('#btn-handshake-undo')?.addEventListener('click', () => {
      const rec = this.lastHandshakeRecord;
      if (!rec || !rec.id) return;
      if (!window.confirm(t('boardUndoConfirm', this.hostLang))) return;
      const res = this.store.undoCompletedTrade(rec.id);
      if (res && res.ok) {
        this._el('#modal-handshake').hidden = true;
        this._el('#modal-trade-board').hidden = true;
        this.lastHandshakeRecord = null;
        this.syncModalLock();
        this.onStateChanged();
        this.showToast(
          t(res.restoredGuest ? 'boardUndoSuccessRestored' : 'boardUndoSuccess', this.hostLang)
        );
      }
    });
    this._el('#btn-handshake-close').addEventListener('click', () => {
      this._el('#modal-handshake').hidden = true;
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
    });

    // Read-Only Trade Board Footer
    this._el('#btn-board-ro-continue').addEventListener('click', () => {
      const rec = this.board.record;
      const side = this.board.primarySide;
      this._el('#modal-trade-board').hidden = true;
      this.syncModalLock();
      if (rec) this.onContinueTrade(rec, { primarySide: side });
    });
    this._el('#btn-board-ro-friend').addEventListener('click', () => {
      this.openFriendExchangeScreen({
        primarySide: 'partner',
        partnerLang: this.board.partnerLang
      });
    });
    this._el('#btn-board-ro-undo').addEventListener('click', () => {
      if (!this.board.tradeRecordId) return;
      if (!window.confirm(t('boardUndoConfirm', this.hostLang))) return;
      const res = this.store.undoCompletedTrade(this.board.tradeRecordId);
      if (res && res.ok) {
        this._el('#modal-trade-board').hidden = true;
        this.syncModalLock();
        this.onStateChanged();
        this.showToast(
          t(res.restoredGuest ? 'boardUndoSuccessRestored' : 'boardUndoSuccess', this.hostLang)
        );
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
      const frFlipBtn = this._el('#btn-flip-friend');
      if (frFlipBtn) {
        frFlipBtn.classList.toggle('is-rotated', this.friendFlipped);
        frFlipBtn.setAttribute('aria-pressed', String(this.friendFlipped));
      }
    });
    this._el('#btn-friend-lang-toggle').addEventListener('click', () => {
      this.friendPrimarySide = this.friendPrimarySide === 'partner' ? 'host' : 'partner';
      this._renderFriendExchangeScreen();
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
    this._el('#input-trans-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._runTranslation();
      }
    });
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
  }
}
