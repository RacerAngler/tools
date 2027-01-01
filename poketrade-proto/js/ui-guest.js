// ==========================================================================
// PokéTrade Board v1.1.0 — Guest Mode & Offline Return QR (Phase H Unified)
// Pinned top controls + Unified Slim Cards (body=detail, check=instant)
// Strictly rendered in Partner's Language. Zero personal info collected/sent.
// ==========================================================================

import { t, getFormLabel, formatLangSwapPill } from './i18n.js';
import { IS_PROTO } from './store.js';
import {
  getSpecialPickerForDex,
  getSpecialFormLabel,
  getArtworkUrl,
  getSpriteUrl,
  normalizeQuery,
  sortPokemonItems
} from './pokedex.js';
import {
  DEFAULT_QR_ECC,
  decodeHostPayload,
  encodeGuestReturn,
  renderQrToCanvas
} from './qr.js';
import { fetchMediaBundle, applyMediaBundleToPayload, submitToHostInbox, decodeBoardRef, fetchCloudBoard } from './media-sync.js';
import { fetchServerShare, submitServerShareInbox, isValidShareId } from './server-sync.js';
import { fetchAndApplyCatalogRefToPayload, applyCatalogBgLabelsOnlyToPayload } from './catalog-sync.js';
import { setGuestRoDisplayOverride } from './store.js';
import { shouldUseSilhouette } from './display-images.js';
import {
  BASE_FORMS,
  escapeHtml,
  renderSlimCard, renderFilterChipLabel,
  renderDetailSheetHtml
} from './ui-cards.js';

export class GuestUI {
  constructor({ store, pokedex, showToast, openFullscreenQr, onOpenPhrases, onDirectDealFromCatalog, onLaunchBoardFromCatalog, onExitPreview, onSimulateHostScan, onScanNextHost, onOpenHostMode, onEnsureFullPokedex, onGuestAssetsSettled, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openFullscreenQr = openFullscreenQr;
    this.onOpenPhrases = typeof onOpenPhrases === 'function' ? onOpenPhrases : (() => {});
    this.onDirectDealFromCatalog = typeof onDirectDealFromCatalog === 'function' ? onDirectDealFromCatalog : null;
    this.onLaunchBoardFromCatalog = typeof onLaunchBoardFromCatalog === 'function' ? onLaunchBoardFromCatalog : null;
    this.onExitPreview = onExitPreview;
    this.flipped = false;
    this.primarySide = 'guest';
    this.isCatalogMode = false;
    this.catalogReuseGuestId = null;
    this.onSimulateHostScan = onSimulateHostScan;
    this.onScanNextHost = onScanNextHost || (() => {});
    this.onOpenHostMode = onOpenHostMode || (() => {});
    this.onEnsureFullPokedex = typeof onEnsureFullPokedex === 'function' ? onEnsureFullPokedex : null;
    this.onGuestAssetsSettled = typeof onGuestAssetsSettled === 'function' ? onGuestAssetsSettled : null;
    this.syncModalLock = syncModalLock || (() => {});

    this.lang = 'en';
    this.activeTab = 'host-offers';
    this.viewMode = window.localStorage.getItem(IS_PROTO ? 'poketrade_proto_guest_view_mode' : 'poketrade_guest_view_mode') === 'list' ? 'list' : 'tile'; // 'host-offers' | 'guest-offers'
    this.isPreview = false;
    this.canReturnToHost = false;
    this.hostPayload = null; // decoded { nickname, hostLang, wants, offers }
    this.activeHostKey = '';
    this.activeToken = '';
    this.activeInboxRef = '';
    this.activeShareId = '';
    this.activeCatalogRef = '';
    this.activeMediaRef = '';
    this.guestImagesLoaded = false;
    this.guestImagesLoading = false;
    this._guestAutoLoadAttemptKey = '';
    this._lastInboxSubmitAt = 0;
    this.boardLoadError = null;
    this._boardRetry = null;
    this.savedHosts = this._loadSavedHosts();
    this.selectedOfferIdx = new Set(); // indices into hostPayload.offers
    this.selectedWantIdx = new Set();  // indices into hostPayload.wants
    this.customOffers = [];            // extra Pokémon proposed by guest
    this.lastReturnPayload = '';
    this.isEditingNick = false;
    this.autoMatch = {
      hasLocalList: false,
      matchedOfferIdx: new Set(),
      matchedWantIdx: new Set()
    };

    // Filter & sort state (aligned with Host & Catalog)
    this.filterQ = '';
    this.filterTags = new Set();
    this.sortBy = {
      'host-offers': 'recent',
      'guest-offers': 'recent'
    };
    this.detailTarget = null; // { kind: 'offer'|'want', idx: number }

    // Custom Add modal state
    this.customDraft = {
      dex: null,
      form: 'normal',
      customForm: '',
      gender: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      note: ''
    };

    this._bindEvents();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  _loadSavedHosts() {
    try {
      const raw = window.localStorage.getItem(IS_PROTO ? 'poketrade_proto_guest_hosts_v1' : 'poketrade_guest_hosts_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
    } catch {
      return [];
    }
  }

  _trimSavedHosts(list, max = 5) {
    const arr = Array.isArray(list) ? [...list] : [];
    while (arr.length > max) {
      let oldestIdx = 0;
      let oldestAt = Number(arr[0]?.updatedAt || 0);
      for (let i = 1; i < arr.length; i++) {
        const at = Number(arr[i]?.updatedAt || 0);
        if (at < oldestAt) {
          oldestAt = at;
          oldestIdx = i;
        }
      }
      arr.splice(oldestIdx, 1);
    }
    return arr;
  }

  _getMostRecentSavedHost() {
    if (!this.savedHosts.length) return null;
    return this.savedHosts.reduce((best, cur) =>
      Number(cur?.updatedAt || 0) >= Number(best?.updatedAt || 0) ? cur : best
    , this.savedHosts[0]);
  }

  _saveSavedHosts() {
    try {
      this.savedHosts = this._trimSavedHosts(this.savedHosts, 5);
      window.localStorage.setItem(IS_PROTO ? 'poketrade_proto_guest_hosts_v1' : 'poketrade_guest_hosts_v1', JSON.stringify(this.savedHosts));
    } catch {}
  }

  _makeHostKey(payload, token) {
    if (payload && payload.hostUid) return `uid:${payload.hostUid}`;
    if (payload && payload.nickname) return `nick:${payload.nickname}`;
    return `tok:${String(token || '').slice(0, 16)}`;
  }

  _persistCurrentHostSession() {
    if (this.isPreview || !this.hostPayload || !this.activeHostKey) return;
    const entry = {
      key: this.activeHostKey,
      hostUid: this.hostPayload.hostUid || 0,
      snapId: this.hostPayload.snapId || 0,
      nickname: this.hostPayload.nickname || '',
      token: this.activeToken || '',
      inboxRef: this.activeInboxRef || '',
      shareId: this.activeShareId || '',
      catalogRef: this.activeCatalogRef || '',
      mediaRef: this.activeMediaRef || '',
      guestImagesLoaded: Boolean(this.guestImagesLoaded),
      hostPayload: this.hostPayload,
      selectedOfferIdx: Array.from(this.selectedOfferIdx),
      selectedWantIdx: Array.from(this.selectedWantIdx),
      customOffers: this.customOffers,
      lastReturnPayload: this.lastReturnPayload || '',
      updatedAt: Date.now()
    };
    const idx = this.savedHosts.findIndex((h) => h.key === this.activeHostKey);
    if (idx >= 0) {
      this.savedHosts[idx] = entry;
    } else {
      this.savedHosts = this._trimSavedHosts([...this.savedHosts, entry], 5);
    }
    this._saveSavedHosts();
  }

  _applyHostSession(entry) {
    if (!entry || !entry.hostPayload) return;
    this.activeHostKey = entry.key;
    this.activeToken = entry.token || '';
    this.activeInboxRef = entry.inboxRef || '';
    this.activeShareId = entry.shareId || '';
    this.activeCatalogRef = entry.catalogRef || '';
    this.activeMediaRef = entry.mediaRef || '';
    this.guestImagesLoaded = Boolean(entry.guestImagesLoaded);
    this.guestImagesLoading = false;
    setGuestRoDisplayOverride(Boolean(this.guestImagesLoaded && this.activeCatalogRef));
    this.hostPayload = entry.hostPayload;
    this.selectedOfferIdx = new Set(Array.isArray(entry.selectedOfferIdx) ? entry.selectedOfferIdx : []);
    this.selectedWantIdx = new Set(Array.isArray(entry.selectedWantIdx) ? entry.selectedWantIdx : []);
    this.customOffers = Array.isArray(entry.customOffers) ? entry.customOffers : [];
    this.lastReturnPayload = entry.lastReturnPayload || '';
    this.filterQ = '';
    this.filterTags.clear();
    this.detailTarget = null;
    const searchEl = this._el('#input-guest-search');
    if (searchEl) searchEl.value = '';
    const detailEl = this._el('#modal-guest-detail');
    if (detailEl) detailEl.hidden = true;
    this._hydrateGuestBgLabelsOnly(this.activeToken);
  }

  _switchHostTab(hostKey) {
    const target = this.savedHosts.find((h) => h.key === hostKey);
    if (!target) return;
    this._persistCurrentHostSession();
    this._applyHostSession(target);
    this.render();
  }

  _removeHostTab(hostKey) {
    const target = this.savedHosts.find((h) => h.key === hostKey);
    if (!target) return;
    const isActive = hostKey === this.activeHostKey;
    const label = target.nickname || t('roleHost', this.lang);
    const selCount =
      (isActive ? this.selectedOfferIdx.size : (target.selectedOfferIdx?.length || 0)) +
      (isActive ? this.selectedWantIdx.size : (target.selectedWantIdx?.length || 0)) +
      (isActive ? this.customOffers.length : (target.customOffers?.length || 0));
    const confirmMsg = selCount > 0
      ? t('guestConfirmRemoveHostWithCount', this.lang, { host: label, count: selCount })
      : t('guestConfirmRemoveHost', this.lang, { host: label });
    if (!window.confirm(confirmMsg)) return;

    this.savedHosts = this.savedHosts.filter((h) => h.key !== hostKey);
    this._saveSavedHosts();
    if (isActive) {
      const fallbackHost = this._getMostRecentSavedHost();
      if (fallbackHost) {
        this._applyHostSession(fallbackHost);
      } else {
        this.activeHostKey = '';
      }
    }
    this.render();
    this.showToast(t('guestToastRemovedHost', this.lang, { host: label }));
  }

  _renderHostTabs(lang) {
    const tabsEl = this._el('#guest-host-tabs');
    if (!tabsEl) return;
    if (this.isPreview || this.savedHosts.length < 2) {
      tabsEl.hidden = true;
      tabsEl.innerHTML = '';
      return;
    }
    tabsEl.hidden = false;
    tabsEl.innerHTML = this.savedHosts
      .map((h) => {
        const isActive = h.key === this.activeHostKey;
        const label = h.nickname || t('roleHost', lang);
        const selCount =
          (isActive ? this.selectedOfferIdx.size : (h.selectedOfferIdx?.length || 0)) +
          (isActive ? this.selectedWantIdx.size : (h.selectedWantIdx?.length || 0)) +
          (isActive ? this.customOffers.length : (h.customOffers?.length || 0));
        return `
          <div class="guest-host-tab-wrap ${isActive ? 'is-active' : ''}">
            <button class="guest-host-tab-btn" data-host-switch="${escapeHtml(h.key)}" type="button" role="tab" aria-selected="${isActive}">
              <span class="guest-host-tab-name">${escapeHtml(label)}</span>
              ${selCount > 0 ? `<span class="guest-host-tab-badge mono">${selCount}</span>` : ''}
            </button>
            <button class="guest-host-tab-del" data-host-remove="${escapeHtml(h.key)}" type="button" aria-label="Remove">×</button>
          </div>
        `;
      })
      .join('');
  }

  _syncHostNicknameToGuest() {
    const st = this.store.getState();
    const gNick = String(st.guestSession?.nickname || '').trim();
    const hNick = String(st.profile?.nickname || '').trim();
    if (!gNick && hNick) {
      this.store.setGuestNickname(hNick);
    }
  }

  // Host and guest screens share one image display setting on this
  // device (proto.21): a guest list follows prefs.pokemonImagesOptIn
  // / roCatalogEnabled as-is. When the catalog is already on, the
  // deferred costume/background images load automatically, once per
  // list; a failure leaves the load bar as the retry button.
  _maybeAutoLoadGuestImages() {
    if (!this.hostPayload || this.guestImagesLoading || this.guestImagesLoaded) return;
    if (!this._hasDeferredGuestImages()) return;
    if (this.store.getState().prefs?.roCatalogEnabled !== true) return;
    const key = `${this.activeToken}|${this.activeCatalogRef}|${this.activeMediaRef}`;
    if (this._guestAutoLoadAttemptKey === key) return;
    this._guestAutoLoadAttemptKey = key;
    Promise.resolve().then(() => this._loadGuestImagesOnDemand({ auto: true }));
  }

  openSavedSession({ lang, canReturnToHost = true } = {}) {
    this.savedHosts = this._loadSavedHosts();
    if (!this.savedHosts.length) return false;
    this.lang = lang || this.store.getState().prefs.hostLang || 'en';
    this._ensureThaiNamesForLang(this.lang);
    this.isPreview = false;
    this.canReturnToHost = Boolean(canReturnToHost);
    this._syncHostNicknameToGuest();
    const current = this.savedHosts.find((h) => h.key === this.activeHostKey) || this._getMostRecentSavedHost();
    this._applyHostSession(current);
    this.render();
    return true;
  }

  _openMatchResultPopup() {
    const modal = this._el('#modal-guest-match-popup');
    if (!modal || !this.hostPayload) return;
    const m = this.autoMatch;
    if (!m || !m.hasLocalList) return;
    const lang = this.lang;
    const hostNick = this.hostPayload.nickname || t('roleHost', lang);
    const wantHit = m.matchedOfferIdx.size;
    const offerHit = m.matchedWantIdx.size;
    const totalHit = wantHit + offerHit;

    this._el('#guest-match-popup-title').textContent = t('guestMatchPopupTitle', lang);
    this._el('#guest-match-popup-host').textContent = `🏪 ${hostNick}`;
    this._el('#guest-match-popup-stats').textContent = totalHit > 0
      ? t('guestAutoMatchSummary', lang, { wantHit, offerHit })
      : t('guestAutoMatchNone', lang);
    this._el('#guest-match-popup-desc').textContent = totalHit > 0
      ? t('guestMatchPopupDescHit', lang)
      : t('guestMatchPopupDescNone', lang);

    const applyBtn = this._el('#btn-guest-match-popup-apply');
    applyBtn.hidden = totalHit === 0;
    if (totalHit > 0) {
      applyBtn.textContent = t('btnGuestMatchPopupApply', lang, { total: totalHit });
    }
    this._el('#btn-guest-match-popup-open').textContent = t('btnGuestMatchPopupOpen', lang);
    modal.hidden = false;
    this.syncModalLock();
  }

  _closeMatchResultPopup() {
    const modal = this._el('#modal-guest-match-popup');
    if (modal) modal.hidden = true;
    this.syncModalLock();
  }

  _showBoardLoadError(reason, lang, retry) {
    this.boardLoadError = reason;
    this._boardRetry = retry;
    const box = this._el('#guest-board-error');
    if (!box) return;
    const title = this._el('#guest-board-error-title');
    const body = this._el('#guest-board-error-body');
    const btn = this._el('#btn-guest-board-retry');
    if (title) title.textContent = t('guestBoardErrorTitle', lang);
    if (body) body.textContent = t(reason === 'expired' ? 'guestBoardErrorBodyExpired' : 'guestBoardErrorBodyFetch', lang);
    if (btn) {
      btn.textContent = t('guestBoardRetryBtn', lang);
      btn.onclick = () => {
        if (this._boardRetry) this._boardRetry();
      };
    }
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  _hideBoardLoadError() {
    this.boardLoadError = null;
    this._boardRetry = null;
    const box = this._el('#guest-board-error');
    if (box) box.hidden = true;
  }

  async loadFromBoardRef(boardRef, { lang, isPreview = false, canReturnToHost = false, showMatchPopup = false, mediaRef = '', catalogRef = '', inboxRef = '' } = {}) {
    const effectiveLang = lang || this.store.getState().prefs.partnerLang || 'en';
    const retry = () => this.loadFromBoardRef(boardRef, { lang, isPreview, canReturnToHost, showMatchPopup, mediaRef, catalogRef, inboxRef });
    const parsed = decodeBoardRef(boardRef);
    if (!parsed) {
      this._showBoardLoadError('fetch', effectiveLang, retry);
      return false;
    }

    this.showToast(t('toastCloudBoardLoading', effectiveLang));
    const res = await fetchCloudBoard(boardRef);
    if (!res.ok || !res.payload) {
      this._showBoardLoadError(res.reason === 'expired' ? 'expired' : 'fetch', effectiveLang, retry);
      return false;
    }
    this._hideBoardLoadError();

    return this.loadFromToken(res.payload, {
      lang: effectiveLang,
      isPreview,
      canReturnToHost,
      showMatchPopup,
      mediaRef,
      catalogRef: res.catalogRef || catalogRef,
      inboxRef
    });
  }

  // Server share QR (?s=<shareId>, proto.15): fetch the frozen snapshot
  // without login, then run the usual guest flow. The share id doubles
  // as the inbox address for the "send to host" submission.
  async loadFromShareId(shareId, { lang, isPreview = false, canReturnToHost = false, showMatchPopup = false, mediaRef = '', catalogRef = '' } = {}) {
    const effectiveLang = lang || this.store.getState().prefs.partnerLang || 'en';
    const retry = () => this.loadFromShareId(shareId, { lang, isPreview, canReturnToHost, showMatchPopup, mediaRef, catalogRef });
    if (!isValidShareId(shareId)) {
      this._showBoardLoadError('fetch', effectiveLang, retry);
      return false;
    }
    this.showToast(t('toastCloudBoardLoading', effectiveLang));
    const res = await fetchServerShare(shareId);
    if (!res.ok || !res.payload) {
      this._showBoardLoadError(res.reason === 'expired' || res.reason === 'not_found' ? 'expired' : 'fetch', effectiveLang, retry);
      return false;
    }
    this._hideBoardLoadError();
    return this.loadFromToken(res.payload, {
      lang: effectiveLang,
      isPreview,
      canReturnToHost,
      showMatchPopup,
      mediaRef,
      catalogRef: res.catalogRef || catalogRef,
      shareId,
      mediaBundle: res.mediaBundle || null
    });
  }

  // Inbox target key for sent-state tracking: server share or KV inbox.
  _inboxTargetKey() {
    if (this.activeShareId) return `share:${this.activeShareId}`;
    return this.activeInboxRef || '';
  }

  openCatalogMode({ partnerLang = null, primarySide = 'guest', resetPicks = true, existingGuestId = null } = {}) {
    const state = this.store.getState();
    const activeOffers = (state.offers || [])
      .filter((o) => !o.paused && Number(o.qty) > 0)
      .map((o, idx) => ({ ...o, idx }));
    const activeWants = (state.wants || [])
      .filter((w) => !w.paused)
      .map((w, idx) => ({ ...w, idx }));

    this.isCatalogMode = true;
    this.catalogReuseGuestId = existingGuestId || null;
    this.isPreview = false;
    this.canReturnToHost = true;
    this.activeInboxRef = '';
    this.activeShareId = '';
    this.activeCatalogRef = '';
    this.activeMediaRef = '';
    this.guestImagesLoaded = false;
    this.guestImagesLoading = false;
    this.activeToken = '';
    this.activeHostKey = '';
    this.lang = partnerLang || state.prefs.partnerLang || 'en';
    this._ensureThaiNamesForLang(this.lang);
    this.primarySide = primarySide === 'host' ? 'host' : 'guest';
    this.flipped = false;
    this.activeTab = 'host-offers';
    this.searchQuery = '';
    this.filterShiny = false;
    this.filterBg = false;
    this.filterGmax = false;
    this.filterMove = false;
    if (resetPicks) {
      this.selectedOfferIdx.clear();
      this.selectedWantIdx.clear();
      this.customOffers = [];
    }
    this.hostPayload = {
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang || 'ja',
      wants: activeWants,
      offers: activeOffers
    };
    this.render();
  }

  _handleCatalogProceed() {
    const offers = this.hostPayload?.offers || [];
    const wants = this.hostPayload?.wants || [];
    const chosenOffers = offers.filter((o) => this.selectedOfferIdx.has(o.idx));
    const chosenWants = wants.filter((w) => this.selectedWantIdx.has(w.idx));
    const chosenCustoms = this.customOffers.filter((c) => c && c.selected !== false);
    const allGuestChosen = [...chosenWants, ...chosenCustoms];
    const pLang = this.lang || this.store.getState().prefs.partnerLang || 'en';
    const reuseId = this.catalogReuseGuestId;

    this.isCatalogMode = false;
    this.catalogReuseGuestId = null;
    if (typeof this.onExitPreview === 'function') this.onExitPreview();

    if (this.onDirectDealFromCatalog && chosenOffers.length === 1 && allGuestChosen.length === 1) {
      this.onDirectDealFromCatalog({
        hostOfferItem: chosenOffers[0],
        guestOfferItem: allGuestChosen[0],
        partnerLang: pLang,
        existingGuestId: reuseId
      });
      return;
    }
    if (this.onLaunchBoardFromCatalog) {
      this.onLaunchBoardFromCatalog({
        requestedOfferIds: chosenOffers.map((o) => o.id).filter(Boolean),
        matchedWantIds: chosenWants.map((w) => w.id).filter(Boolean),
        customOffers: chosenCustoms,
        partnerLang: pLang,
        existingGuestId: reuseId
      });
    }
  }

  async loadFromToken(token, { lang, isPreview = false, canReturnToHost = false, showMatchPopup = false, mediaRef = '', catalogRef = '', inboxRef = '', shareId = '', mediaBundle = null } = {}) {
    this.isCatalogMode = false;
    this.catalogReuseGuestId = null;
    this.activeInboxRef = String(inboxRef || '');
    this.activeShareId = String(shareId || '');
    this.lang = lang || this.store.getState().prefs.partnerLang || 'en';
    this._ensureThaiNamesForLang(this.lang);
    this.activeTab = 'host-offers';
    this.flipped = false;
    this.primarySide = 'guest';
    this.isPreview = isPreview;
    this.canReturnToHost = Boolean(canReturnToHost);
    if (!isPreview) {
      this._syncHostNicknameToGuest();
    }
    this.selectedOfferIdx.clear();
    this.selectedWantIdx.clear();
    this.customOffers = [];
    this.lastReturnPayload = '';
    this.filterQ = '';
    this.filterTags.clear();
    this.detailTarget = null;
    this._el('#input-guest-search').value = '';
    this._el('#modal-guest-detail').hidden = true;

    try {
      const payload = await decodeHostPayload(token);
      // proto.19: host custom/background images embedded in the server
      // share. Inline images follow silhouette mode (store resolvers),
      // so they stay hidden while the shared image setting is off.
      if (mediaBundle) applyMediaBundleToPayload(payload, mediaBundle);
      this.hostPayload = payload;
      this.activeToken = token;
      this.activeCatalogRef = String(catalogRef || '');
      this.activeMediaRef = String(mediaRef || '');
      this.guestImagesLoaded = false;
      this.guestImagesLoading = false;

      if (!isPreview) {
        this.savedHosts = this._loadSavedHosts();
        const key = this._makeHostKey(payload, token);
        this.activeHostKey = key;
        const existing = this.savedHosts.find((h) => h.key === key);
        if (existing) {
          if (existing.snapId === (payload.snapId || 0)) {
            this.selectedOfferIdx = new Set(Array.isArray(existing.selectedOfferIdx) ? existing.selectedOfferIdx : []);
            this.selectedWantIdx = new Set(Array.isArray(existing.selectedWantIdx) ? existing.selectedWantIdx : []);
            this.lastReturnPayload = existing.lastReturnPayload || '';
            if (
              existing.guestImagesLoaded &&
              (existing.catalogRef || '') === this.activeCatalogRef &&
              (existing.mediaRef || '') === this.activeMediaRef &&
              existing.hostPayload
            ) {
              const copyImgs = (srcList, dstList) => {
                if (!Array.isArray(srcList) || !Array.isArray(dstList)) return;
                for (let i = 0; i < dstList.length && i < srcList.length; i++) {
                  if (srcList[i]?.customImage) dstList[i].customImage = srcList[i].customImage;
                  if (srcList[i]?.bgImage) dstList[i].bgImage = srcList[i].bgImage;
                  if (srcList[i]?.roBgLabel) dstList[i].roBgLabel = srcList[i].roBgLabel;
                }
              };
              copyImgs(existing.hostPayload.wants, this.hostPayload.wants);
              copyImgs(existing.hostPayload.offers, this.hostPayload.offers);
              this.guestImagesLoaded = true;
            }
          }
          this.customOffers = Array.isArray(existing.customOffers) ? existing.customOffers : [];
        }
        this._persistCurrentHostSession();
      } else {
        this.activeHostKey = '';
      }

      setGuestRoDisplayOverride(Boolean(this.guestImagesLoaded && this.activeCatalogRef));
      this.render();
      this._hydrateGuestBgLabelsOnly(token);
      if (showMatchPopup && !isPreview && this.autoMatch?.hasLocalList) {
        this._openMatchResultPopup();
      }
      if (this.onGuestAssetsSettled) {
        const currentToken = token;
        Promise.resolve().then(() => {
          if (this.activeToken === currentToken && this.onGuestAssetsSettled) {
            this.onGuestAssetsSettled();
          }
        });
      }
      return true;
    } catch (err) {
      console.error('Guest decode failed:', err);
      this.hostPayload = null;
      this.showToast(t(err?.code === 'QR_VERSION_MISMATCH' ? 'toastQrVersionMismatch' : 'guestDecodeError', this.lang), { duration: 4200 });
      return false;
    }
  }

  _ensureThaiNamesForLang(lang) {
    if (lang !== 'th' || !this.pokedex?.loadThaiNames) return;
    this.pokedex.loadThaiNames().then((changed) => {
      if (changed) this.render();
    }).catch(() => {});
  }

  _hydrateGuestBgLabelsOnly(expectedToken = this.activeToken) {
    if (this.isCatalogMode || !this.hostPayload || !this.activeCatalogRef) return;
    const targetToken = expectedToken;
    const catRef = this.activeCatalogRef;
    applyCatalogBgLabelsOnlyToPayload(this.hostPayload, catRef)
      .then((res) => {
        if (this.activeToken !== targetToken || !this.hostPayload) return;
        if (res && res.ok && res.changed > 0) {
          if (!this.isPreview) this._persistCurrentHostSession();
          this.render();
        }
      })
      .catch(() => {});
  }

  _hasDeferredGuestImages() {
    return Boolean(!this.isCatalogMode && (this.activeCatalogRef || this.activeMediaRef));
  }

  _renderGuestImageLoadBar(lang) {
    const bar = this._el('#guest-ro-load-bar');
    if (!bar) return;
    // Silhouette mode (proto.18): show the bar as the one-tap switch
    // to Pokémon + costume/background images. Hiding it left pure
    // guests (opened from a QR, no access to host Settings) with no
    // way to ever see images. Shown whenever a guest list is loaded,
    // even without a catalog/media ref (sprites alone still switch).
    if (shouldUseSilhouette()) {
      if (!this.hostPayload) { bar.hidden = true; return; }
      bar.hidden = false;
      const lblEl = this._el('#guest-ro-load-label');
      const noteEl = this._el('#guest-ro-load-note');
      const btnEl = this._el('#btn-guest-load-images');
      if (lblEl) lblEl.textContent = '';
      if (noteEl) noteEl.textContent = '';
      if (btnEl) {
        btnEl.disabled = Boolean(this.guestImagesLoading);
        btnEl.textContent = t(this.guestImagesLoading ? 'catalogLoadLoading' : 'btnPreviewShowImages', lang);
      }
      return;
    }
    // Images are on (shared host/guest setting) but deferred
    // costume/background images are not loaded yet: if the catalog
    // setting is on they auto-load; until then / after a failure the
    // bar stays as the load/retry button.
    this._maybeAutoLoadGuestImages();
    const show = Boolean(this._hasDeferredGuestImages() && !this.guestImagesLoaded);
    bar.hidden = !show;
    if (!show) return;
    const lblEl = this._el('#guest-ro-load-label');
    const noteEl = this._el('#guest-ro-load-note');
    const btnEl = this._el('#btn-guest-load-images');
    if (lblEl) lblEl.textContent = t('catalogLoadLabel', lang);
    if (noteEl) noteEl.textContent = t('catalogLoadNote', lang);
    if (btnEl) {
      btnEl.disabled = Boolean(this.guestImagesLoading);
      btnEl.textContent = t(this.guestImagesLoading ? 'catalogLoadLoading' : 'catalogLoadBtn', lang);
    }
  }

  // One explicit press on the guest screen (proto.18, restored in
  // proto.21): turn the shared Pokémon-image setting on, then load
  // costume/background via the deferred catalog/media load; success
  // also turns the catalog setting on. With nothing deferred to
  // load, both settings turn on directly. If the deferred load
  // fails, images stay on and the bar becomes the catalog retry
  // button.
  async _showGuestImages() {
    this.store.setPokemonImagesOptIn(true);
    setGuestRoDisplayOverride(true);
    if (this._hasDeferredGuestImages() && !this.guestImagesLoaded) {
      this.render();
      await this._loadGuestImagesOnDemand();
      return;
    }
    this.store.setRoCatalogEnabled(true);
    this.render();
  }

  async _loadGuestImagesOnDemand({ auto = false } = {}) {
    if (this.guestImagesLoading || this.guestImagesLoaded || !this.hostPayload) return;
    if (!this._hasDeferredGuestImages()) return;

    const currentToken = this.activeToken;
    const catalogRef = this.activeCatalogRef;
    const mediaRef = this.activeMediaRef;

    this.guestImagesLoading = true;
    this._renderGuestImageLoadBar(this._getDisplayLangs().primaryLang);

    let anySuccess = false;
    let anyFailed = false;
    let partialFailed = false;

    try {
      setGuestRoDisplayOverride(Boolean(catalogRef));
      const tasks = [];

      if (catalogRef) {
        tasks.push(
          fetchAndApplyCatalogRefToPayload(this.hostPayload, catalogRef)
            .then((res) => {
              if (this.activeToken !== currentToken || !this.hostPayload) return;
              if (res && res.ok) {
                if ((Number(res.applied) || 0) > 0 || (Number(res.failedCount) || 0) === 0) {
                  anySuccess = true;
                }
                if ((Number(res.failedCount) || 0) > 0) {
                  partialFailed = true;
                }
              } else {
                anyFailed = true;
              }
            })
            .catch(() => {
              anyFailed = true;
            })
        );
      }

      if (mediaRef) {
        tasks.push(
          fetchMediaBundle(mediaRef)
            .then((res) => {
              if (this.activeToken !== currentToken || !this.hostPayload) return;
              if (res && res.ok && res.bundle) {
                applyMediaBundleToPayload(this.hostPayload, res.bundle);
                anySuccess = true;
              } else {
                anyFailed = true;
              }
            })
            .catch(() => {
              anyFailed = true;
            })
        );
      }

      await Promise.allSettled(tasks);
      if (this.activeToken !== currentToken || !this.hostPayload) return;

      if (anySuccess) {
        this.guestImagesLoaded = true;
        // Shared setting (proto.21): a successful guest-screen load
        // turns the catalog (and with it Pokémon images) on for the
        // whole device, host screens included.
        this.store.setRoCatalogEnabled(true);
        setGuestRoDisplayOverride(true);
        if (partialFailed || anyFailed) {
          this.showToast(t('toastCatalogMediaPartialError', this.lang), { duration: 3800 });
        } else if (!auto) {
          this.showToast(t('toastRoCatalogEnabled', this.lang), { duration: 3200 });
        }
      } else {
        this.showToast(t('catalogLoadFail', this.lang), { duration: 3800 });
      }
    } finally {
      if (this.activeToken === currentToken) {
        this.guestImagesLoading = false;
        if (!this.isPreview) this._persistCurrentHostSession();
        this.render();
      }
    }
  }

  setLanguage(lang) {
    this.lang = lang;
    this._ensureThaiNamesForLang(lang);
    this.render();
  }

  _filterAndSort(items, kind) {
    const qNorm = normalizeQuery(this.filterQ);
    const tags = this.filterTags;
    const filtered = items.filter((item) => {
      if (tags.has('shiny') && !item.shiny) return false;
      if (tags.has('bg') && item.bg === 'none') return false;
      if (tags.has('gmax') && !item.gmax) return false;
      if (tags.has('legendary') && !this.pokedex.isLegendary(item.dex)) return false;
      if (tags.has('ub') && !this.pokedex.isUltraBeast(item.dex)) return false;
      if (qNorm) {
        const names = this.pokedex.getNames(item.dex);
        const hay = [
          String(item.dex),
          ...Object.values(names),
          item.form || '',
          item.formLabel || '',
          item.note || ''
        ].map(normalizeQuery);
        if (!hay.some((h) => h.includes(qNorm))) return false;
      }
      return true;
    });

    const sortKey = this.sortBy[kind === 'offer' ? 'host-offers' : 'guest-offers'] || 'recent';
    const sortDir =
      (kind === 'offer' ? this.store.getState().prefs.sortDirGuestHost : this.store.getState().prefs.sortDirGuestYou) === 'desc'
        ? 'desc'
        : 'asc';
    return sortPokemonItems(filtered, {
      sortKey,
      sortDir,
      lang: this.lang,
      pokedex: this.pokedex,
      type: kind
    });
  }

  _normMatchForm(item) {
    const f = String(item?.form || 'normal').trim().toLowerCase();
    if (!f || f === 'normal' || f === 'default' || f === 'none') return 'normal';
    return f;
  }

  _computeLocalAutoMatch(state, hostOffers, hostWants) {
    const myWants = (state?.wants || []).filter((w) => !w.paused && Number(w.dex) > 0);
    const myOffers = (state?.offers || []).filter((o) => !o.paused && (Number(o.qty) || 0) >= 1 && Number(o.dex) > 0);
    const hasLocalList = myWants.length > 0 || myOffers.length > 0;
    const matchedOfferIdx = new Set();
    const matchedWantIdx = new Set();

    if (hasLocalList && this.hostPayload) {
      const myWantKeys = new Set(myWants.map((w) => `${Number(w.dex)}|${this._normMatchForm(w)}`));
      const myOfferKeys = new Set(myOffers.map((o) => `${Number(o.dex)}|${this._normMatchForm(o)}`));

      for (const ho of hostOffers || []) {
        const key = `${Number(ho.dex)}|${this._normMatchForm(ho)}`;
        if (myWantKeys.has(key)) matchedOfferIdx.add(ho.idx);
      }
      for (const hw of hostWants || []) {
        const key = `${Number(hw.dex)}|${this._normMatchForm(hw)}`;
        if (myOfferKeys.has(key)) matchedWantIdx.add(hw.idx);
      }
    }

    this.autoMatch = { hasLocalList, matchedOfferIdx, matchedWantIdx };
    return this.autoMatch;
  }

  _getDisplayLangs() {
    const gLang = this.lang || 'en';
    const hLang = this.hostPayload?.hostLang || this.store.getState().prefs.hostLang || 'ja';
    const primaryLang = this.primarySide === 'host' ? hLang : gLang;
    const subLang = this.primarySide === 'host' ? gLang : hLang;
    return { gLang, hLang, primaryLang, subLang };
  }

  _scrollAndFlashCard(containerSel, attrSel) {
    requestAnimationFrame(() => {
      const box = this._el(containerSel);
      const btn = box?.querySelector(attrSel);
      const card = btn ? btn.closest('article') || btn : null;
      if (card) {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        card.classList.add('is-just-toggled');
        setTimeout(() => card.classList.remove('is-just-toggled'), 550);
      }
    });
  }

  render() {
    const { gLang, hLang: hostLang, primaryLang: lang, subLang } = this._getDisplayLangs();
    const state = this.store.getState();
    const hostNick = this.hostPayload?.nickname || t('roleHost', lang);
    const wants = this.hostPayload?.wants || [];
    const offers = this.hostPayload?.offers || [];

    document.documentElement.lang = lang;

    // Header: Row 1 = Guest ID + Nickname Chip (when set) + Host Badge (single-host only)
    this._el('#select-guest-lang').value = gLang;
    const guestLangToggle = this._el('#btn-guest-lang-toggle');
    if (guestLangToggle) {
      guestLangToggle.hidden = gLang === hostLang;
      guestLangToggle.textContent = formatLangSwapPill(lang, subLang);
    }
    this._el('#guest-id-code').textContent = state.guestSession.id;

    const hasMultiHostTabs = !this.isPreview && this.savedHosts.length >= 2;
    const hostBadge = this._el('#guest-host-badge');
    if (hostBadge) {
      const hName = (this.hostPayload?.nickname || '').trim();
      if (hName && !hasMultiHostTabs) {
        hostBadge.textContent = `🏪 ${hName}`;
        hostBadge.hidden = false;
      } else {
        hostBadge.hidden = true;
      }
    }

    const savedNick = String(state.guestSession.nickname || '').trim();
    const showNickChip = Boolean(!this.isCatalogMode && savedNick && !this.isEditingNick);
    const showAddNickChip = Boolean(!this.isCatalogMode && !savedNick && !this.isEditingNick && !this._inboxTargetKey());
    const nickChipBtn = this._el('#btn-guest-nick-chip');
    if (nickChipBtn) {
      nickChipBtn.hidden = !(showNickChip || showAddNickChip);
      if (showNickChip) {
        nickChipBtn.innerHTML = `<span class="guest-nick-chip-ico" aria-hidden="true">🏷️</span><span class="guest-nick-chip-text">${escapeHtml(savedNick)}</span><span class="guest-nick-chip-edit" aria-hidden="true">✎</span>`;
        nickChipBtn.setAttribute('aria-label', `${t('btnEdit', lang)}: ${savedNick}`);
      } else if (showAddNickChip) {
        nickChipBtn.innerHTML = `<span class="guest-nick-chip-ico" aria-hidden="true">🏷️</span><span class="guest-nick-chip-text">+</span>`;
        nickChipBtn.setAttribute('aria-label', t('guestNickLabel', lang));
      }
    }

    const useFooterNick = Boolean(this._inboxTargetKey() && !this.isPreview && !showNickChip && !this.isEditingNick);
    const nickBar = this._el('#guest-nick-bar');
    if (nickBar) nickBar.hidden = !this.isEditingNick;

    const footerNickRow = this._el('#guest-footer-nick-row');
    const footerNickInput = this._el('#input-guest-footer-nick');
    if (footerNickRow) footerNickRow.hidden = !useFooterNick;
    if (footerNickInput) {
      if (footerNickInput.value !== state.guestSession.nickname) {
        footerNickInput.value = state.guestSession.nickname;
      }
      footerNickInput.placeholder = t('guestFooterNickPlaceholder', lang, { id: state.guestSession.id || 'A1' });
    }

    this._el('#lbl-guest-nickname').textContent = t('guestNickLabel', lang);
    const nickInput = this._el('#input-guest-nickname');
    if (nickInput.value !== state.guestSession.nickname) {
      nickInput.value = state.guestSession.nickname;
    }
    nickInput.placeholder = t('guestNickPlaceholder', lang);

    const nickDoneBtn = this._el('#btn-guest-nick-done');
    if (nickDoneBtn) {
      nickDoneBtn.hidden = !savedNick;
      nickDoneBtn.setAttribute('aria-label', t('btnSave', lang));
    }

    const scanHostBtn = this._el('#btn-guest-scan-host');
    if (scanHostBtn) {
      scanHostBtn.textContent = '📷';
      scanHostBtn.setAttribute('aria-label', t('btnGuestScanNextHost', lang));
      scanHostBtn.title = t('btnGuestScanNextHost', lang);
      scanHostBtn.hidden = Boolean(this.isPreview || this.isCatalogMode);
    }
    const guestShell = this._el('#guest-shell');
    if (guestShell) guestShell.classList.toggle('is-flipped', Boolean(this.flipped));
    const flipBtn = this._el('#btn-guest-flip');
    if (flipBtn) {
      flipBtn.classList.toggle('is-rotated', Boolean(this.flipped));
      flipBtn.setAttribute('aria-pressed', String(Boolean(this.flipped)));
    }

    const exitBtn = this._el('#btn-exit-guest-preview');
    exitBtn.hidden = !(this.isPreview || this.canReturnToHost);
    exitBtn.textContent = '✕';
    exitBtn.setAttribute('aria-label', t('btnBackToHost', lang));
    exitBtn.title = t('btnBackToHost', lang);

    const matchInfo = this._computeLocalAutoMatch(state, offers, wants);
    const quickMatchBtn = this._el('#btn-guest-quick-match');
    if (quickMatchBtn) {
      const totalHit = matchInfo.matchedOfferIdx.size + matchInfo.matchedWantIdx.size;
      const showQuick = Boolean(!this.isPreview && this.hostPayload && matchInfo.hasLocalList && totalHit > 0);
      quickMatchBtn.hidden = !showQuick;
      if (showQuick) {
        quickMatchBtn.textContent = t('btnGuestQuickMatch', lang, { total: totalHit });
      }
    }
    const matchCard = this._el('#guest-auto-match-card');
    if (matchCard) {
      const showMatch = Boolean(!this.isPreview && this.hostPayload && matchInfo.hasLocalList);
      matchCard.hidden = !showMatch;
      if (showMatch) {
        const wantHit = matchInfo.matchedOfferIdx.size;
        const offerHit = matchInfo.matchedWantIdx.size;
        const totalHit = wantHit + offerHit;
        const badgeEl = this._el('#guest-auto-match-badge');
        const sumEl = this._el('#guest-auto-match-summary');
        const actWrap = this._el('#guest-auto-match-actions');
        const applyBtn = this._el('#btn-guest-apply-matches');
        if (badgeEl) badgeEl.textContent = t('guestAutoMatchBadge', lang);
        if (sumEl) {
          sumEl.textContent = totalHit > 0
            ? t('guestAutoMatchSummary', lang, { wantHit, offerHit })
            : t('guestAutoMatchNone', lang);
        }
        if (actWrap) actWrap.hidden = totalHit === 0;
        if (applyBtn && totalHit > 0) {
          applyBtn.textContent = t('btnGuestApplyMatches', lang, { total: totalHit });
        }
      }
    }

    const becomeHostCard = this._el('#guest-become-host-card');
    if (becomeHostCard) {
      becomeHostCard.hidden = true;
      const tEl = this._el('#guest-become-host-title');
      const dEl = this._el('#guest-become-host-desc');
      const bEl = this._el('#btn-guest-become-host');
      if (tEl) tEl.textContent = t('guestBecomeHostTitle', lang);
      if (dEl) dEl.textContent = t('guestBecomeHostDesc', lang);
      if (bEl) bEl.textContent = t('btnGuestBecomeHost', lang);
    }

    // Pinned Tabs
    const checkedCustomCount = this.customOffers.filter((c) => c && c.selected !== false).length;
    const offerCountLabel = this.selectedOfferIdx.size ? ` ✓${this.selectedOfferIdx.size}` : '';
    const youOfferTotal = this.selectedWantIdx.size + checkedCustomCount;
    const youOfferCountLabel = youOfferTotal ? ` ✓${youOfferTotal}` : '';

    this._el('#tab-guest-host-offers').textContent =
      `${t('guestTabHostOffers', lang, { host: hostNick })} (${offers.length})${offerCountLabel}`;
    this._el('#tab-guest-you-offer').textContent =
      `${t('guestTabYouOffer', lang)} (${wants.length + this.customOffers.length})${youOfferCountLabel}`;
    const isHostTab = this.activeTab === 'host-offers';
    this._el('#tab-guest-host-offers').classList.toggle('is-active', isHostTab);
    this._el('#tab-guest-host-offers').setAttribute('aria-selected', String(isHostTab));
    this._el('#tab-guest-you-offer').classList.toggle('is-active', !isHostTab);
    this._el('#tab-guest-you-offer').setAttribute('aria-selected', String(!isHostTab));

    this._el('#guest-panel-host-offers').classList.toggle('is-active', this.activeTab === 'host-offers');
    this._el('#guest-panel-you-offer').classList.toggle('is-active', this.activeTab === 'guest-offers');
    this._el('#guest-you-offer-toolbar').hidden = this.activeTab !== 'guest-offers';

    // Pinned Search + Sort + AND Filter Chips (Unified Order)
    this._el('#input-guest-search').placeholder = t('searchPlaceholder', lang);
    this._el('#btn-guest-clear-search').hidden = !this.filterQ;

    const sortSel = this._el('#select-guest-sort');
    const sortOpts = [
      { val: 'recent', label: t('sortRecent', lang) },
      { val: 'dex', label: t('sortDex', lang) },
      { val: 'name', label: t('sortName', lang) },
      { val: 'rare', label: t('sortRare', lang) },
      ...(this.activeTab === 'host-offers' ? [{ val: 'qty', label: t('sortQty', lang) }] : [])
    ];
    const currentSort = this.sortBy[this.activeTab] || 'recent';
    sortSel.innerHTML = sortOpts
      .map((o) => `<option value="${o.val}">⇅ ${escapeHtml(o.label)}</option>`)
      .join('');
    sortSel.value = sortOpts.some((o) => o.val === currentSort) ? currentSort : 'recent';
    const dirBtn = this._el('#sort-dir-guest');
    if (dirBtn) {
      const dir = (this.activeTab === 'host-offers' ? this.store.getState().prefs.sortDirGuestHost : this.store.getState().prefs.sortDirGuestYou) === 'desc' ? 'desc' : 'asc';
      dirBtn.textContent = dir === 'desc' ? '↓' : '↑';
      dirBtn.setAttribute('aria-pressed', String(dir === 'desc'));
      dirBtn.setAttribute('aria-label', t('sortDirToggle', lang, { dir: t(dir === 'desc' ? 'sortDirDesc' : 'sortDirAsc', lang) }));
      dirBtn.title = t(dir === 'desc' ? 'sortDirDesc' : 'sortDirAsc', lang);
    }

    const chips = [
      { key: 'all', label: t('filterAll', lang) },
      { key: 'shiny', label: t('filterShiny', lang) },
      { key: 'bg', label: t('filterBg', lang) },
      { key: 'legendary', label: t('filterLegendary', lang) },
      { key: 'ub', label: t('filterUb', lang) },
      { key: 'gmax', label: t('filterGmax', lang) }
    ];
    this._el('#guest-view-toggle')?.querySelectorAll('.btn-view-toggle').forEach((btn) => {
      const on = btn.dataset.viewMode === this.viewMode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    this._el('#guest-filter-chips').innerHTML = chips
      .map((c) => {
        const isActive = c.key === 'all' ? this.filterTags.size === 0 : this.filterTags.has(c.key);
        return `<button class="chip chip-compact ${isActive ? 'is-active' : ''}" data-guest-filter="${c.key}" type="button" aria-pressed="${isActive}">${renderFilterChipLabel(c.key, c.label)}</button>`;
      })
      .join('');

    this._el('#guide-guest-host-offers').textContent =
      t('guideGuestHostOffers', lang, { host: hostNick });
    this._el('#guide-guest-you-offer').textContent = t('guideGuestYouOffer', lang);
    const introEl = this._el('#guest-first-intro');
    if (introEl) {
      let introSeen = false;
      try { introSeen = window.localStorage.getItem(IS_PROTO ? 'poketrade_proto_guest_intro_seen_v1' : 'poketrade_guest_intro_seen_v1') === '1'; } catch {}
      introEl.hidden = introSeen || this.isPreview || this.isCatalogMode;
      const introText = this._el('#guest-first-intro-text');
      if (introText) introText.textContent = t('guestFirstIntro', lang);
    }

    this._el('#btn-guest-add-custom').textContent = t('btnAdd', lang);
    const selAllBtn = this._el('#btn-guest-select-all');
    const clrAllBtn = this._el('#btn-guest-clear-all');
    if (selAllBtn) selAllBtn.hidden = true;
    if (clrAllBtn) clrAllBtn.hidden = true;
    this._el('#guest-custom-section-title').textContent = t('guestCustomSection', lang);

    // Filter + sort both lists
    const filteredOffers = this._filterAndSort(offers, 'offer');
    const filteredWants = this._filterAndSort(wants, 'want');

    const activeTotal = this.activeTab === 'host-offers' ? offers.length : wants.length;
    const activeShown = this.activeTab === 'host-offers' ? filteredOffers.length : filteredWants.length;
    const countEl = this._el('#guest-filter-count');
    countEl.textContent = `${activeShown}/${activeTotal}`;
    countEl.classList.toggle('is-filtered', activeShown !== activeTotal);

    // Render Tab 1: [Host] Can Offer (Checked items sorted to top)
    const orderedOffers = [
      ...filteredOffers.filter((it) => this.selectedOfferIdx.has(it.idx)),
      ...filteredOffers.filter((it) => !this.selectedOfferIdx.has(it.idx))
    ];
    const guestHostOffersEl = this._el('#list-guest-host-offers');
    guestHostOffersEl.classList.toggle('is-tile-grid', this.viewMode === 'tile' && orderedOffers.length > 0);
    guestHostOffersEl.innerHTML = orderedOffers.length
      ? orderedOffers.map((item) => this._renderSelectableSlimCard(item, 'offer', lang, subLang)).join('')
      : `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;

    // Render Tab 2: You Can Offer (Host Wants + Custom Proposals unified, checked sorted to top)
    const customEntries = this.customOffers.map((c, idx) => ({ item: c, cIdx: idx, checked: c?.selected !== false }));
    const checkedCustomHtml = customEntries
      .filter((e) => e.checked)
      .map((e) => this._renderCustomSelectableCard(e.item, e.cIdx, lang, subLang));
    const checkedWantsHtml = filteredWants
      .filter((it) => this.selectedWantIdx.has(it.idx))
      .map((it) => this._renderSelectableSlimCard(it, 'want', lang, subLang));
    const uncheckedCustomHtml = customEntries
      .filter((e) => !e.checked)
      .map((e) => this._renderCustomSelectableCard(e.item, e.cIdx, lang, subLang));
    const uncheckedWantsHtml = filteredWants
      .filter((it) => !this.selectedWantIdx.has(it.idx))
      .map((it) => this._renderSelectableSlimCard(it, 'want', lang, subLang));
    const tab2Cards = [...checkedCustomHtml, ...checkedWantsHtml, ...uncheckedCustomHtml, ...uncheckedWantsHtml];

    const guestYouOfferEl = this._el('#list-guest-you-offer');
    guestYouOfferEl.classList.toggle('is-tile-grid', this.viewMode === 'tile' && tab2Cards.length > 0);
    guestYouOfferEl.innerHTML = tab2Cards.length
      ? tab2Cards.join('')
      : `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;

    const legacyCustomSec = this._el('.guest-custom-section');
    if (legacyCustomSec) legacyCustomSec.hidden = true;

    this._renderGuestImageLoadBar(lang);
    this._persistCurrentHostSession();
    this._renderHostTabs(lang);

    // Footer CTA with live counts & duplicate-submit state
    this._syncGuestFooterCta();
  }

  _getSentInboxStorageKey() {
    return IS_PROTO ? 'poketrade_proto_guest_sent_v1' : 'poketrade_guest_sent_v1';
  }

  _loadSentInboxMap() {
    try {
      const raw = window.localStorage.getItem(this._getSentInboxStorageKey());
      const obj = raw ? JSON.parse(raw) : {};
      return obj && typeof obj === 'object' ? obj : {};
    } catch {
      return {};
    }
  }

  _saveSentInboxEntry(inboxRef, sig) {
    if (!inboxRef || !sig) return;
    try {
      const now = Date.now();
      const cutoff = now - 24 * 60 * 60 * 1000;
      const map = this._loadSentInboxMap();
      map[inboxRef] = { sig, at: now };
      const entries = Object.entries(map)
        .filter(([, v]) => v && v.sig && (Number(v.at) || 0) >= cutoff)
        .sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0))
        .slice(0, 20);
      window.localStorage.setItem(this._getSentInboxStorageKey(), JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  }

  _getSortedSelectedIndices() {
    return {
      wantOfferIndices: Array.from(this.selectedOfferIdx).map(Number).sort((a, b) => a - b),
      haveWantIndices: Array.from(this.selectedWantIdx).map(Number).sort((a, b) => a - b)
    };
  }

  _computeGuestSubmissionSig() {
    const state = this.store.getState();
    const { wantOfferIndices, haveWantIndices } = this._getSortedSelectedIndices();
    const customs = this.customOffers
      .filter((c) => c && c.selected !== false)
      .map((c) => [
        Number(c.dex) || 0,
        String(c.form || 'normal'),
        String(c.formLabel || ''),
        String(c.gender || ''),
        c.shiny ? 1 : 0,
        String(c.bg || 'none'),
        c.gmax ? 1 : 0,
        c.move ? 1 : 0,
        String(c.note || '')
      ]);
    return JSON.stringify([
      Number(this.hostPayload?.hostUid) || 0,
      Number(this.hostPayload?.snapId) || 0,
      String(state.guestSession?.id || 'A1'),
      String(state.guestSession?.nickname || '').trim().slice(0, 20),
      String(this.lang || 'en'),
      wantOfferIndices,
      haveWantIndices,
      customs
    ]);
  }

  _getInboxSentState() {
    if (!this._inboxTargetKey() || this.isPreview) {
      return { isInbox: false, hasSentBefore: false, isAlreadySent: false, sig: '' };
    }
    const sig = this._computeGuestSubmissionSig();
    const rec = this._loadSentInboxMap()[this._inboxTargetKey()];
    const notExpired = Boolean(rec && rec.sig && (!rec.at || (Date.now() - Number(rec.at)) < 24 * 60 * 60 * 1000));
    const hasSentBefore = notExpired;
    const isAlreadySent = Boolean(hasSentBefore && rec.sig === sig);
    return { isInbox: true, hasSentBefore, isAlreadySent, sig };
  }

  _syncGuestFooterCta() {
    const lang = this.lang;
    const genBtn = this._el('#btn-generate-return-qr');
    if (!genBtn) return;
    const qrAltBtn = this._el('#btn-guest-show-qr-alt');
    const checkedCustomCount = this.customOffers.filter((c) => c && c.selected !== false).length;
    const wCount = this.selectedOfferIdx.size;
    const oCount = this.selectedWantIdx.size + checkedCustomCount;
    const pillHtml = (wCount > 0 || oCount > 0)
      ? `<span class="req-mutual-pill mono">★${wCount} ⇄${oCount}</span>`
      : '';

    const ctaNote = this._el('#guest-cta-note');
    if (this.isCatalogMode) {
      if (ctaNote) ctaNote.hidden = true;
      const isDirectPair = Boolean(this.onDirectDealFromCatalog && wCount === 1 && oCount === 1);
      const ctaKey = isDirectPair ? 'btnDirectDealPair' : 'catalogBtnToBoard';
      genBtn.disabled = (wCount === 0 && oCount === 0);
      genBtn.classList.remove('is-sent-done');
      genBtn.innerHTML = `<span>${escapeHtml(t(ctaKey, lang))}</span>${pillHtml}`;
      if (qrAltBtn) qrAltBtn.hidden = true;
      return;
    }

    const sentState = this._getInboxSentState();
    if (ctaNote) {
      ctaNote.hidden = false;
      ctaNote.textContent = t(sentState.isAlreadySent ? 'guestSentNote' : sentState.isInbox ? 'guestCtaNoteSend' : 'guestCtaNoteQr', lang);
    }
    genBtn.disabled = false;
    genBtn.classList.toggle('is-sent-done', sentState.isAlreadySent);
    if (sentState.isInbox) {
      const ctaKey = sentState.isAlreadySent
        ? 'btnInboxSentDone'
        : sentState.hasSentBefore
          ? 'btnResendToHostInbox'
          : 'btnSendToHostInbox';
      genBtn.innerHTML = `<span>${escapeHtml(t(ctaKey, lang))}</span>${pillHtml}`;
      if (qrAltBtn) {
        qrAltBtn.hidden = !sentState.isAlreadySent;
        qrAltBtn.title = t('btnGenerateReturnQr', lang);
        qrAltBtn.setAttribute('aria-label', t('btnGenerateReturnQr', lang));
      }
    } else {
      genBtn.innerHTML = `<span>${escapeHtml(t('btnGenerateReturnQr', lang))}</span>${pillHtml}`;
      if (qrAltBtn) qrAltBtn.hidden = true;
    }
  }

  _renderSelectableSlimCard(item, kind, lang, hostLang) {
    const isSelected =
      kind === 'offer'
        ? this.selectedOfferIdx.has(item.idx)
        : this.selectedWantIdx.has(item.idx);

    const rightHtml = `
      ${kind === 'offer' && item.qty ? `<span class="mono slim-qty">×${item.qty}</span>` : ''}
      <button class="slim-check-btn ${isSelected ? 'is-on' : ''}"
              data-guest-pick="${kind}" data-idx="${item.idx}" type="button"
              aria-pressed="${isSelected}" aria-label="Toggle">
        <span class="select-check ${isSelected ? 'is-on' : ''}">${isSelected ? '✓' : ''}</span>
      </button>
    `;

    const isLocalMatch = !this.isPreview && (
      kind === 'offer'
        ? this.autoMatch.matchedOfferIdx.has(item.idx)
        : this.autoMatch.matchedWantIdx.has(item.idx)
    );
    return renderSlimCard(item, {
      pokedex: this.pokedex,
      primaryLang: lang,
      subLang: hostLang,
      showSubName: false, // Guest's own phone stays purely in Guest's language
      showNoteIcon: true,
      viewMode: this.viewMode,
      isSelected,
      extraClasses: isLocalMatch ? 'is-local-match' : '',
      bodyAttrs: `data-guest-detail="${kind}" data-idx="${item.idx}"`,
      rightHtml
    });
  }

  _renderCustomSelectableCard(item, cIdx, lang, subLang) {
    const isSelected = item?.selected !== false;
    const rightHtml = `
      <button class="slim-check-btn ${isSelected ? 'is-on' : ''}"
              data-guest-pick="custom" data-idx="${cIdx}" type="button"
              aria-pressed="${isSelected}" aria-label="Toggle">
        <span class="select-check ${isSelected ? 'is-on' : ''}">${isSelected ? '✓' : ''}</span>
      </button>
    `;
    return renderSlimCard(item, {
      pokedex: this.pokedex,
      primaryLang: lang,
      subLang,
      showSubName: lang !== subLang,
      showNoteIcon: true,
      viewMode: this.viewMode,
      isSelected,
      bodyAttrs: `data-guest-detail="custom" data-idx="${cIdx}"`,
      extraBottomHtml: `<span class="tag tag-custom">${escapeHtml(t('detailTagCustom', lang))}</span>`,
      rightHtml
    });
  }

  _renderCustomOffersList(lang, hostLang) {
    const container = this._el('#list-guest-custom-offers');
    container.classList.toggle('is-tile-grid', this.viewMode === 'tile');
    if (!this.customOffers.length) {
      container.innerHTML = `<div class="empty-card">${escapeHtml(t('guestCustomEmpty', lang))}</div>`;
      return;
    }

    container.innerHTML = this.customOffers
      .map((item, idx) =>
        renderSlimCard(item, {
          pokedex: this.pokedex,
          primaryLang: lang,
          subLang: hostLang,
          showSubName: false,
          showNoteIcon: true,
          viewMode: this.viewMode,
          isSelected: true,
          rightHtml: `<button class="btn btn-icon btn-slim-remove" data-remove-custom="${idx}" type="button" aria-label="Remove">✕</button>`
        })
      )
      .join('');
  }

  // -------------------- Guest Slim Card -> Shared Detail Sheet --------------------
  _openGuestDetail(kind, idx) {
    let item = null;
    if (kind === 'custom') {
      item = this.customOffers[idx] || null;
    } else {
      const list = kind === 'offer' ? (this.hostPayload?.offers || []) : (this.hostPayload?.wants || []);
      item = list.find((x) => x.idx === idx) || null;
    }
    if (!item) return;

    this.detailTarget = { kind, idx };
    const { primaryLang: lang, subLang } = this._getDisplayLangs();
    const hostNick = this.hostPayload?.nickname || t('roleHost', lang);
    const isPicked = kind === 'custom'
      ? item.selected !== false
      : kind === 'offer'
        ? this.selectedOfferIdx.has(idx)
        : this.selectedWantIdx.has(idx);

    const view = renderDetailSheetHtml(item, {
      pokedex: this.pokedex,
      primaryLang: lang,
      subLang,
      ownerLabel:
        kind === 'offer'
          ? t('guestTabHostOffers', lang, { host: hostNick })
          : kind === 'custom'
            ? t('detailTagCustom', lang)
            : t('guestTabYouOffer', lang),
      showQty: kind === 'offer',
      isPicked
    });

    const dexBadgeEl = this._el('#guest-detail-dex');
    if (dexBadgeEl) {
      dexBadgeEl.textContent = '';
      dexBadgeEl.hidden = true;
    }
    this._el('#guest-detail-owner').textContent = view.ownerText;
    const artWrap = this._el('#guest-detail-art-wrap');
    artWrap.className = view.artWrapClass;
    artWrap.innerHTML = view.artHtml;
    this._el('#guest-detail-name-p').innerHTML = view.namePrimaryHtml || escapeHtml(view.namePrimary);
    this._el('#guest-detail-attrs').innerHTML = view.attrsHtml;
    const metaBox = this._el('#guest-detail-meta');
    metaBox.hidden = !view.hasMeta;
    metaBox.innerHTML = view.metaHtml;

    const toggleBtn = this._el('#btn-guest-detail-toggle');
    toggleBtn.className = view.toggleClass;
    toggleBtn.textContent = view.toggleText;
    const delBtn = this._el('#btn-guest-detail-delete');
    if (delBtn) {
      delBtn.hidden = kind !== 'custom';
      delBtn.textContent = `🗑️ ${t('btnDelete', lang)}`;
    }
    this._el('#btn-guest-detail-close-bottom').textContent = view.closeText;

    const detailModal = this._el('#modal-guest-detail');
    detailModal.classList.toggle('is-flipped', Boolean(this.flipped));
    detailModal.hidden = false;
    this.syncModalLock();
  }

  _closeGuestDetail() {
    this._el('#modal-guest-detail').hidden = true;
    this.detailTarget = null;
    this.syncModalLock();
  }

  // -------------------- Guest Custom Proposal Modal --------------------
  _openCustomAddModal() {
    this.customDraft = {
      dex: null,
      form: 'normal',
      customForm: '',
      gender: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      note: ''
    };
    this._el('#input-guest-add-search').value = '';
    this._renderCustomAddModal();
    this._el('#modal-guest-add').hidden = false;
    this.syncModalLock();
    if (this.onEnsureFullPokedex) this.onEnsureFullPokedex();
  }

  refreshCustomAddModalIfOpen() {
    const modal = this._el('#modal-guest-add');
    if (modal && !modal.hidden && this.customDraft) {
      this._renderCustomAddModal();
    }
  }

  _renderCustomAddModal() {
    const lang = this.lang;
    const d = this.customDraft;

    this._el('#guest-add-modal-title').textContent = t('guestCustomAddTitle', lang);
    this._el('#input-guest-add-search').placeholder = t('searchPlaceholder', lang);
    this._el('#lbl-guest-form').textContent = t('labelForm', lang);
    this._el('#lbl-guest-custom-form').textContent = t('labelCustomForm', lang);
    this._el('#input-guest-custom-form').placeholder = t('placeholderCustomForm', lang);
    this._el('#lbl-guest-attrs').textContent = t('labelAttrs', lang);
    this._el('#lbl-guest-note').textContent = t('labelNote', lang);
    this._el('#input-guest-add-note').placeholder = t('placeholderNote', lang);
    this._el('#btn-save-guest-add').textContent = t('btnAdd', lang);

    const preview = this._el('#guest-add-selected-preview');
    if (d.dex) {
      const names = this.pokedex.getNames(d.dex);
      preview.hidden = false;
      preview.innerHTML = `
        <img class="poke-sprite-sm" src="${escapeHtml(getSpriteUrl(d.dex, d.shiny, { form: d.form, gmax: d.gmax }))}" alt="" onerror="window.__pokeImgFallback(this, ${Number(d.dex) || 0});" decoding="async">
        <div>
          <div class="mono poke-dex">#${String(d.dex).padStart(4, '0')}</div>
          <div class="poke-name">${escapeHtml(names[lang] || names.en)}</div>
        </div>
      `;
    } else {
      preview.hidden = true;
    }

    this._renderGuestSearchResults();

    const picker = d.dex ? getSpecialPickerForDex(d.dex) : null;
    const baseWrap = this._el('#guest-add-base-forms');
    const spWrap = this._el('#guest-add-special-wrap');
    const customWrap = this._el('#guest-add-custom-form-wrap');

    if (picker) {
      baseWrap.hidden = true;
      spWrap.hidden = false;
      const grid = this._el('#guest-add-special-grid');
      grid.className = picker.multi ? 'unown-grid' : 'visual-picker-grid';
      const itemsHtml = picker.items
        .map((it) => {
          const active = d.form === it.code || (it.code === 'incarnate' && d.form === 'normal') || (it.code === 'pal_combat' && d.form === 'paldea');
          const lbl = picker.multi ? it.code : getSpecialFormLabel(d.dex, it.code, lang);
          const iconHtml = picker.multi
            ? ''
            : it.hasArt
              ? `<img class="picker-chip-thumb" src="${escapeHtml(getArtworkUrl(d.dex, d.shiny, { form: it.code }))}" alt="" loading="lazy" onerror="window.__pokeImgFallback(this, ${Number(d.dex) || 0});" decoding="async">`
              : `<span class="swatch-dot" style="background:${it.swatch}"></span>`;
          return `
          <button class="picker-chip ${active ? 'is-active' : ''}${it.hasArt ? ' has-thumb' : ''}" data-gsp-code="${escapeHtml(it.code)}" type="button">
            ${iconHtml}
            <span class="picker-chip-label">${escapeHtml(lbl)}</span>
          </button>`;
        })
        .join('');
      const costumeHtml = (!picker.multi && picker.allowCostume !== false)
        ? `
          <button class="picker-chip ${d.form === 'costume' ? 'is-active' : ''}" data-gsp-code="costume" type="button">
            <span class="picker-chip-ico" aria-hidden="true">🎀</span>
            <span class="picker-chip-label">${escapeHtml(getFormLabel('costume', lang))}</span>
          </button>`
        : '';
      grid.innerHTML = itemsHtml + costumeHtml;
    } else {
      baseWrap.hidden = false;
      spWrap.hidden = true;
      baseWrap.innerHTML = BASE_FORMS.filter((f) => f === 'normal' || f === 'costume' || d.form === f).map(
        (f) =>
          `<button class="chip ${d.form === f ? 'is-active' : ''}" data-gbase-form="${f}" type="button">${escapeHtml(getFormLabel(f, lang))}</button>`
      ).join('');
    }
    customWrap.hidden = !(d.form === 'costume' && !(picker && picker.multi));
    this._el('#input-guest-custom-form').value = d.customForm;

    this._el('#g-toggle-shiny').textContent = t('attrShiny', lang);
    this._el('#g-toggle-shiny').classList.toggle('is-active', d.shiny);
    this._el('#g-toggle-gmax').textContent = t('attrGmax', lang);
    this._el('#g-toggle-gmax').classList.toggle('is-active', d.gmax);
    this._el('#g-toggle-move').textContent = t('attrMove', lang);
    this._el('#g-toggle-move').classList.toggle('is-active', d.move);

    this._el('#g-bg-none').textContent = t('attrBgNone', lang);
    this._el('#g-bg-location').textContent = t('attrBgLoc', lang);
    this._el('#g-bg-special').textContent = t('attrBgSp', lang);
    ['none', 'location', 'special'].forEach((k) => {
      this._el(`#g-bg-${k}`).classList.toggle('is-active', d.bg === k);
    });
    const ggNone = this._el('#g-gender-none');
    const ggM = this._el('#g-gender-m');
    const ggF = this._el('#g-gender-f');
    if (ggNone) { ggNone.textContent = t('genderAny', lang); ggNone.classList.toggle('is-active', !d.gender); }
    if (ggM) { ggM.textContent = t('genderMale', lang); ggM.classList.toggle('is-active', d.gender === 'm'); }
    if (ggF) { ggF.textContent = t('genderFemale', lang); ggF.classList.toggle('is-active', d.gender === 'f'); }
    this._el('#input-guest-add-note').value = d.note;
  }

  _renderGuestSearchResults() {
    const lang = this.lang;
    const q = this._el('#input-guest-add-search').value;
    const hits = this.pokedex.search(q, lang, 16);
    this._el('#guest-add-search-results').innerHTML = hits
      .map((entry) => {
        const untradable = this.pokedex.isUntradableMythical(entry.dex);
        const active = !untradable && this.customDraft.dex === entry.dex;
        return `
        <button class="search-hit ${active ? 'is-active' : ''} ${untradable ? 'is-disabled' : ''}"
                data-gpick-dex="${entry.dex}" type="button" aria-disabled="${untradable}">
          <img class="poke-sprite-xs" src="${escapeHtml(getSpriteUrl(entry.dex, false))}" alt="" loading="lazy" onerror="window.__pokeImgFallback(this, ${Number(entry.dex) || 0});" decoding="async">
          <span class="search-hit-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
          ${untradable
            ? `<span class="tag tag-out">🚫 ${escapeHtml(t('badgeUntradable', lang))}</span>`
            : `<span class="mono search-hit-dex">#${entry.dex}</span>`}
        </button>`;
      })
      .join('');
  }

  // -------------------- One-Way KV Submit or Return QR Fallback --------------------
  async _handleGuestSubmitOrQr() {
    if (!this._inboxTargetKey() || this.isPreview) {
      return this._openReturnQrModal();
    }
    const lang = this.lang;
    const sentState = this._getInboxSentState();
    // proto.18: ctaNote was never declared in this scope, so every
    // inbox submit threw ReferenceError before any network call and
    // failed silently (no toast, no fallback QR).
    const ctaNote = this._el('#guest-cta-note');
    if (ctaNote) {
      ctaNote.hidden = false;
      ctaNote.textContent = t(sentState.isInbox ? 'guestCtaNoteSend' : 'guestCtaNoteQr', lang);
    }
    if (sentState.isAlreadySent) {
      // Zero-network duplicate guard: identical payload already delivered for this inbox
      this.showToast(t('toastInboxAlreadySent', lang), { duration: 3200 });
      return;
    }
    const now = Date.now();
    if (now - this._lastInboxSubmitAt < 3000) return;
    this._lastInboxSubmitAt = now;

    const state = this.store.getState();
    const { wantOfferIndices, haveWantIndices } = this._getSortedSelectedIndices();
    const btn = this._el('#btn-generate-return-qr');
    if (btn) btn.disabled = true;
    try {
      const res = await encodeGuestReturn({
        hostUid: this.hostPayload?.hostUid || 0,
        snapId: this.hostPayload?.snapId || 0,
        guestId: state.guestSession.id,
        guestNickname: state.guestSession.nickname,
        guestLang: lang,
        wantOfferIndices,
        haveWantIndices,
        customOffers: this.customOffers.filter((c) => c && c.selected !== false)
      });
      this.lastReturnPayload = res.payload;
      const sub = this.activeShareId
        ? await submitServerShareInbox(this.activeShareId, res.payload)
        : await submitToHostInbox({ inboxRef: this.activeInboxRef, returnPayload: res.payload });
      if (sub.ok) {
        this._saveSentInboxEntry(this._inboxTargetKey(), sentState.sig);
        this._persistCurrentHostSession();
        this._syncGuestFooterCta();
        this.showToast(t(sub.duplicate ? 'toastInboxAlreadySent' : 'toastInboxSent', lang));
        return;
      }
      this.showToast(t('toastInboxSendFallback', lang));
      await this._openReturnQrModal();
    } catch {
      // Never fail silently: fall back to the return QR.
      this.showToast(t('toastInboxSendFallback', lang));
      try { await this._openReturnQrModal(); } catch {}
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // -------------------- Generate Return QR Modal --------------------
  async _openReturnQrModal() {
    const lang = this.lang;
    const state = this.store.getState();
    const hostNick = this.hostPayload?.nickname || t('roleHost', lang);

    const { wantOfferIndices, haveWantIndices } = this._getSortedSelectedIndices();
    const res = await encodeGuestReturn({
      hostUid: this.hostPayload?.hostUid || 0,
      snapId: this.hostPayload?.snapId || 0,
      guestId: state.guestSession.id,
      guestNickname: state.guestSession.nickname,
      guestLang: lang,
      wantOfferIndices,
      haveWantIndices,
      customOffers: this.customOffers.filter((c) => c && c.selected !== false)
    });

    this.lastReturnPayload = res.payload;

    this._persistCurrentHostSession();

    this._el('#guest-return-modal-title').textContent = t('guestReturnModalTitle', lang);
    this._el('#guest-return-guide').textContent = t('guestReturnGuide', lang, { host: hostNick });
    this._el('#guest-return-id-badge').textContent =
      `[${state.guestSession.id}] ${state.guestSession.nickname || t('guestNoNick', lang)}`;
    this._el('#guest-return-zoom-hint').textContent = t('btnZoomQr', lang);
    const nextTitle = this._el('#guest-return-next-title');
    const nextS1 = this._el('#guest-return-next-step1');
    const nextS2 = this._el('#guest-return-next-step2');
    if (nextTitle) nextTitle.textContent = t('guestReturnNextTitle', lang);
    if (nextS1) nextS1.textContent = t('guestReturnNextStep1', lang, { host: hostNick });
    if (nextS2) nextS2.textContent = t('guestReturnNextStep2', lang);
    const copyReturnBtn = this._el('#btn-copy-return-code');
    copyReturnBtn.textContent = t('btnCopyReturnCode', lang);
    copyReturnBtn.hidden = !(IS_PROTO || this.isPreview);

    const simBtn = this._el('#btn-simulate-host-scan');
    simBtn.hidden = !this.isPreview;
    simBtn.textContent = t('btnSimulateHostScan', lang);

    const canvas = this._el('#guest-return-qr-canvas');
    renderQrToCanvas(canvas, res.payload, { ecc: DEFAULT_QR_ECC, targetSize: 270 });

    this._el('#modal-guest-return').hidden = false;
    this.syncModalLock();
  }

  // -------------------- Event Wiring --------------------
  _bindEvents() {
    this._el('#select-guest-lang').addEventListener('change', (e) => {
      this.setLanguage(e.target.value);
    });

    this._el('#btn-guest-load-images')?.addEventListener('click', () => {
      if (shouldUseSilhouette()) {
        this._showGuestImages();
      } else {
        this._loadGuestImagesOnDemand();
      }
    });

    this._el('#btn-guest-first-intro-close')?.addEventListener('click', () => {
      try { window.localStorage.setItem(IS_PROTO ? 'poketrade_proto_guest_intro_seen_v1' : 'poketrade_guest_intro_seen_v1', '1'); } catch {}
      const introEl = this._el('#guest-first-intro');
      if (introEl) introEl.hidden = true;
    });
    this._el('#btn-guest-scan-host')?.addEventListener('click', () => {
      this.onScanNextHost(this.lang);
    });
    this._el('#btn-guest-lang-toggle')?.addEventListener('click', () => {
      this.primarySide = this.primarySide === 'host' ? 'guest' : 'host';
      this.render();
    });
    this._el('#btn-guest-flip')?.addEventListener('click', () => {
      this.flipped = !this.flipped;
      this.primarySide = this.flipped ? 'host' : 'guest';
      this.render();
    });
    this._el('#btn-guest-phrases')?.addEventListener('click', () => {
      const { primaryLang, subLang } = this._getDisplayLangs();
      this.onOpenPhrases({ primaryLang, subLang, flipped: this.flipped });
    });

    this._el('#btn-close-guest-match-popup')?.addEventListener('click', () => this._closeMatchResultPopup());
    this._el('#btn-guest-match-popup-open')?.addEventListener('click', () => this._closeMatchResultPopup());
    const applyAutoMatchesWithUndo = () => {
      const mOffers = this.autoMatch?.matchedOfferIdx || new Set();
      const mWants = this.autoMatch?.matchedWantIdx || new Set();
      const total = mOffers.size + mWants.size;
      if (total > 0) {
        const prevOffers = new Set(this.selectedOfferIdx);
        const prevWants = new Set(this.selectedWantIdx);
        mOffers.forEach((idx) => this.selectedOfferIdx.add(idx));
        mWants.forEach((idx) => this.selectedWantIdx.add(idx));
        this.render();
        this.showToast(t('toastGuestMatchesApplied', this.lang, { total }), {
          actionLabel: t('btnUndo', this.lang),
          duration: 4500,
          onAction: () => {
            this.selectedOfferIdx = prevOffers;
            this.selectedWantIdx = prevWants;
            this.render();
            this.showToast(t('toastUndone', this.lang));
          }
        });
      }
    };
    this._el('#btn-guest-quick-match')?.addEventListener('click', applyAutoMatchesWithUndo);
    this._el('#btn-guest-match-popup-apply')?.addEventListener('click', () => {
      applyAutoMatchesWithUndo();
      this._closeMatchResultPopup();
    });

    this._el('#btn-guest-apply-matches')?.addEventListener('click', () => {
      const mOffers = this.autoMatch?.matchedOfferIdx || new Set();
      const mWants = this.autoMatch?.matchedWantIdx || new Set();
      const total = mOffers.size + mWants.size;
      if (total === 0) return;
      const prevOffers = new Set(this.selectedOfferIdx);
      const prevWants = new Set(this.selectedWantIdx);
      mOffers.forEach((idx) => this.selectedOfferIdx.add(idx));
      mWants.forEach((idx) => this.selectedWantIdx.add(idx));
      this.render();
      this.showToast(t('toastGuestMatchesApplied', this.lang, { total }), {
        actionLabel: t('btnUndo', this.lang),
        duration: 4500,
        onAction: () => {
          this.selectedOfferIdx = prevOffers;
          this.selectedWantIdx = prevWants;
          this.render();
          this.showToast(t('toastUndone', this.lang));
        }
      });
    });

    this._el('#btn-guest-become-host')?.addEventListener('click', () => {
      this.onOpenHostMode();
    });

    this._el('#btn-exit-guest-preview').addEventListener('click', () => {
      this.onExitPreview();
    });

    this._el('#btn-guest-nick-chip')?.addEventListener('click', () => {
      this.isEditingNick = true;
      this.render();
      const inp = this._el('#input-guest-nickname');
      if (inp) {
        inp.focus();
        inp.select();
      }
    });

    const finishNickEdit = () => {
      const val = String(this.store.getState().guestSession.nickname || '').trim();
      if (val) {
        this.isEditingNick = false;
        this.render();
      }
    };

    this._el('#btn-guest-nick-done')?.addEventListener('click', () => finishNickEdit());

    this._el('#input-guest-footer-nick')?.addEventListener('input', (e) => {
      const val = e.target.value;
      this.store.setGuestNickname(val);
      const topNick = this._el('#input-guest-nickname');
      if (topNick && topNick.value !== val) topNick.value = val;
      this._syncGuestFooterCta();
    });

    const nickInputEl = this._el('#input-guest-nickname');
    nickInputEl.addEventListener('input', (e) => {
      this.store.setGuestNickname(e.target.value);
      const doneBtn = this._el('#btn-guest-nick-done');
      if (doneBtn) doneBtn.hidden = !String(e.target.value || '').trim();
      this._syncGuestFooterCta();
    });
    nickInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        nickInputEl.blur();
        finishNickEdit();
      }
    });
    nickInputEl.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== this._el('#btn-guest-nick-done')) {
          finishNickEdit();
        }
      }, 120);
    });

    // Tab switching (reset scroll top cleanly)
    const switchGuestTab = (tab) => {
      this.activeTab = tab;
      this.render();
      const scroller = this._el('#guest-scroll-body');
      if (scroller) scroller.scrollTop = 0;
    };
    this._el('#tab-guest-host-offers').addEventListener('click', () => switchGuestTab('host-offers'));
    this._el('#tab-guest-you-offer').addEventListener('click', () => switchGuestTab('guest-offers'));

    // Search, sort & AND filter chips
    this._el('#input-guest-search').addEventListener('input', (e) => {
      this.filterQ = e.target.value;
      this.render();
    });
    this._el('#btn-guest-clear-search').addEventListener('click', () => {
      this.filterQ = '';
      this._el('#input-guest-search').value = '';
      this.render();
    });
    this._el('#guest-view-toggle')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-view-toggle');
      if (!btn) return;
      this.viewMode = btn.dataset.viewMode === 'list' ? 'list' : 'tile';
      try { window.localStorage.setItem(IS_PROTO ? 'poketrade_proto_guest_view_mode' : 'poketrade_guest_view_mode', this.viewMode); } catch {}
      this.render();
    });

    this._el('#guest-host-tabs')?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-host-remove]');
      if (delBtn) {
        e.stopPropagation();
        this._removeHostTab(delBtn.dataset.hostRemove);
        return;
      }
      const swBtn = e.target.closest('[data-host-switch]');
      if (swBtn) {
        this._switchHostTab(swBtn.dataset.hostSwitch);
      }
    });

    this._el('#select-guest-sort').addEventListener('change', (e) => {
      this.sortBy[this.activeTab] = e.target.value;
      this.render();
    });
    this._el('#sort-dir-guest')?.addEventListener('click', () => {
      const isHostTab = this.activeTab === 'host-offers';
      const cur = (isHostTab ? this.store.getState().prefs.sortDirGuestHost : this.store.getState().prefs.sortDirGuestYou) === 'desc' ? 'desc' : 'asc';
      this.store.setSortDir(isHostTab ? 'guest-host' : 'guest-you', cur === 'desc' ? 'asc' : 'desc');
      this.render();
    });
    this._el('#guest-filter-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-guest-filter]');
      if (!chip) return;
      const key = chip.dataset.guestFilter;
      if (key === 'all') {
        this.filterTags.clear();
      } else if (this.filterTags.has(key)) {
        this.filterTags.delete(key);
      } else {
        this.filterTags.add(key);
      }
      this.render();
    });

    // Slim Card clicks: right check button = instant toggle, body = Detail Sheet, custom remove
    this._el('#guest-shell').addEventListener('click', (e) => {
      const pickBtn = e.target.closest('[data-guest-pick]');
      if (pickBtn) {
        const kind = pickBtn.dataset.guestPick;
        const idx = Number(pickBtn.dataset.idx);
        if (kind === 'custom') {
          if (this.customOffers[idx]) {
            this.customOffers[idx].selected = this.customOffers[idx].selected === false;
          }
        } else {
          const set = kind === 'offer' ? this.selectedOfferIdx : this.selectedWantIdx;
          if (set.has(idx)) set.delete(idx);
          else set.add(idx);
        }
        this.render();
        const listSel = kind === 'offer' ? '#list-guest-host-offers' : '#list-guest-you-offer';
        this._scrollAndFlashCard(listSel, `[data-guest-pick="${kind}"][data-idx="${idx}"]`);
        return;
      }
      const detailBtn = e.target.closest('[data-guest-detail]');
      if (detailBtn) {
        this._openGuestDetail(detailBtn.dataset.guestDetail, Number(detailBtn.dataset.idx));
        return;
      }
      const rmBtn = e.target.closest('[data-remove-custom]');
      if (rmBtn) {
        this.customOffers.splice(Number(rmBtn.dataset.removeCustom), 1);
        this.render();
      }
    });

    // Guest Detail Sheet actions
    this._el('#btn-close-guest-detail').addEventListener('click', () => this._closeGuestDetail());
    this._el('#btn-guest-detail-close-bottom').addEventListener('click', () => this._closeGuestDetail());
    this._el('#btn-guest-detail-toggle').addEventListener('click', () => {
      if (!this.detailTarget) return;
      const { kind, idx } = this.detailTarget;
      let checked = false;
      if (kind === 'custom') {
        if (this.customOffers[idx]) {
          checked = this.customOffers[idx].selected === false;
          this.customOffers[idx].selected = checked;
        }
      } else {
        const set = kind === 'offer' ? this.selectedOfferIdx : this.selectedWantIdx;
        if (set.has(idx)) {
          set.delete(idx);
          checked = false;
        } else {
          set.add(idx);
          checked = true;
        }
      }
      this._closeGuestDetail();
      this.render();
      const listSel = kind === 'offer' ? '#list-guest-host-offers' : '#list-guest-you-offer';
      this._scrollAndFlashCard(listSel, `[data-guest-pick="${kind}"][data-idx="${idx}"]`);
      this.showToast(
        checked ? t('catalogToastChecked', this.lang) : t('catalogToastUnchecked', this.lang),
        { duration: 1300 }
      );
    });
    this._el('#btn-guest-detail-delete')?.addEventListener('click', () => {
      if (!this.detailTarget || this.detailTarget.kind !== 'custom') return;
      this.customOffers.splice(this.detailTarget.idx, 1);
      this._closeGuestDetail();
      this.render();
      this.showToast(t('toastDeleted', this.lang));
    });

    // Subtle Select All / Clear All with 1-tap Undo Toast
    this._el('#btn-guest-select-all').addEventListener('click', () => {
      const wants = this.hostPayload?.wants || [];
      if (!wants.length) return;
      const prev = new Set(this.selectedWantIdx);
      wants.forEach((w) => this.selectedWantIdx.add(w.idx));
      this.render();
      this.showToast(t('guestSelectAllToast', this.lang, { count: wants.length }), {
        actionLabel: t('btnUndo', this.lang),
        duration: 4500,
        onAction: () => {
          this.selectedWantIdx = prev;
          this.render();
          this.showToast(t('toastUndone', this.lang));
        }
      });
    });

    this._el('#btn-guest-clear-all').addEventListener('click', () => {
      if (!this.selectedWantIdx.size) return;
      const prev = new Set(this.selectedWantIdx);
      this.selectedWantIdx.clear();
      this.render();
      this.showToast(t('guestClearAllToast', this.lang), {
        actionLabel: t('btnUndo', this.lang),
        duration: 4000,
        onAction: () => {
          this.selectedWantIdx = prev;
          this.render();
          this.showToast(t('toastUndone', this.lang));
        }
      });
    });

    // Guest Custom Add Modal
    this._el('#btn-guest-add-custom').addEventListener('click', () => this._openCustomAddModal());
    this._el('#btn-close-guest-add').addEventListener('click', () => {
      this._el('#modal-guest-add').hidden = true;
      this.syncModalLock();
    });
    this._el('#input-guest-add-search').addEventListener('input', () => this._renderGuestSearchResults());

    this._el('#guest-add-search-results').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gpick-dex]');
      if (!btn) return;
      const dex = Number(btn.dataset.gpickDex);
      if (this.pokedex.isUntradableMythical(dex)) {
        this.showToast(t('toastMythicalExcluded', this.lang));
        return;
      }
      this.customDraft.dex = dex;
      const picker = getSpecialPickerForDex(dex);
      this.customDraft.form = picker ? (picker.defaultCode || picker.items[0].code) : 'normal';
      this._renderCustomAddModal();
    });

    this._el('#guest-add-base-forms').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gbase-form]');
      if (!btn) return;
      this.customDraft.form = btn.dataset.gbaseForm;
      this._renderCustomAddModal();
    });

    this._el('#guest-add-special-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gsp-code]');
      if (!btn) return;
      this.customDraft.form = btn.dataset.gspCode;
      this._renderCustomAddModal();
    });

    this._el('#input-guest-custom-form').addEventListener('input', (e) => {
      this.customDraft.customForm = e.target.value;
    });
    this._el('#input-guest-add-note').addEventListener('input', (e) => {
      this.customDraft.note = e.target.value;
    });

    this._el('#g-toggle-shiny').addEventListener('click', () => {
      this.customDraft.shiny = !this.customDraft.shiny;
      this._renderCustomAddModal();
    });
    this._el('#g-toggle-gmax').addEventListener('click', () => {
      this.customDraft.gmax = !this.customDraft.gmax;
      this._renderCustomAddModal();
    });
    this._el('#g-toggle-move').addEventListener('click', () => {
      this.customDraft.move = !this.customDraft.move;
      this._renderCustomAddModal();
    });
    ['none', 'location', 'special'].forEach((k) => {
      this._el(`#g-bg-${k}`).addEventListener('click', () => {
        this.customDraft.bg = k;
        this._renderCustomAddModal();
      });
    });
    [['none', ''], ['m', 'm'], ['f', 'f']].forEach(([suffix, val]) => {
      this._el(`#g-gender-${suffix}`)?.addEventListener('click', () => {
        this.customDraft.gender = val;
        this._renderCustomAddModal();
      });
    });

    this._el('#btn-save-guest-add').addEventListener('click', () => {
      if (!this.customDraft.dex) {
        this.showToast(t('toastSelectPokemonFirst', this.lang));
        return;
      }
      if (this.pokedex.isUntradableMythical(this.customDraft.dex)) {
        this.showToast(t('toastMythicalExcluded', this.lang));
        return;
      }
      const d = this.customDraft;
      const picker = getSpecialPickerForDex(d.dex);
      const formLabel =
        d.form === 'costume'
          ? d.customForm.trim()
          : picker && !BASE_FORMS.includes(d.form)
            ? getSpecialFormLabel(d.dex, d.form, this.lang)
            : '';
      this.customOffers.push({
        dex: d.dex,
        form: d.form,
        formLabel,
        ...(d.gender ? { gender: d.gender } : {}),
        shiny: d.shiny,
        bg: d.bg,
        gmax: d.gmax,
        move: d.move,
        note: d.note.trim().slice(0, 18),
        selected: true
      });
      this._el('#modal-guest-add').hidden = true;
      this.syncModalLock();
      this.render();
    });

    // Return QR Modal
    this._el('#btn-generate-return-qr').addEventListener('click', () => {
      if (this.isCatalogMode) {
        this._handleCatalogProceed();
      } else {
        this._handleGuestSubmitOrQr();
      }
    });
    this._el('#btn-guest-show-qr-alt')?.addEventListener('click', () => {
      this._openReturnQrModal();
    });
    this._el('#btn-close-guest-return').addEventListener('click', () => {
      this._el('#modal-guest-return').hidden = true;
      this.syncModalLock();
    });
    this._el('#guest-return-qr-canvas').addEventListener('click', () => {
      if (this.lastReturnPayload) this.openFullscreenQr(this.lastReturnPayload, DEFAULT_QR_ECC);
    });
    this._el('#btn-copy-return-code').addEventListener('click', async () => {
      if (!this.lastReturnPayload) return;
      await navigator.clipboard?.writeText(this.lastReturnPayload);
      this.showToast(t('toastReturnCopied', this.lang));
    });
    this._el('#btn-simulate-host-scan').addEventListener('click', () => {
      if (!this.lastReturnPayload) return;
      this._el('#modal-guest-return').hidden = true;
      this.syncModalLock();
      this.onSimulateHostScan(this.lastReturnPayload);
    });
  }
}
