// ==========================================================================
// PokéTrade Board — Approach QR, Camera Scanner & 2-Level Matching (Phase 3)
// Real-time cross-guest stock conflict synchronization.
// ==========================================================================

import { SUPPORTED_LANGS, t } from './i18n.js';
import { IS_PROTO, CLOUD_BOARD_HISTORY_LIMIT } from './store.js';
import { getArtworkUrl } from './pokedex.js';
import { escapeHtml, renderDexPillHtml, resolveDisplayForm, renderSlimCard } from './ui-cards.js';
import {
  DEFAULT_QR_ECC,
  RETURN_QR_PREFIX,
  encodeHostPayload,
  buildHostShareUrl,
  parseHostShareUrl,
  decodeGuestReturn,
  renderQrToCanvas
} from './qr.js';
import { uploadMediaBundle, normalizeWorkerBaseUrl, createHostInbox, fetchHostInbox, encodeInboxRef, publishCloudBoard, loadBoardInboxes, pruneBoardInboxById, getSharedKvOwnerId, inboxOwnerMatches } from './media-sync.js';
import { resolveCatalogManifestBaseUrl, buildCatalogQrRef } from './catalog-sync.js';
import { isServerLoggedIn, ensureServerShare, listServerInbox, markServerInboxRead } from './server-sync.js';



function renderSourceBadge(source, lang) {
  const isCat = source === 'catalog';
  const cls = isCat ? 'tag-src-catalog' : 'tag-src-qr';
  const ico = isCat ? '📖' : '📷';
  const lbl = t(isCat ? 'badgeSourceCatalog' : 'badgeSourceQr', lang);
  return `<span class="tag ${cls}">${ico} ${escapeHtml(lbl)}</span>`;
}

function cleanGuestName(tr, lang) {
  if (tr.guestNickname) return tr.guestNickname;
  const raw = String(tr.guestLabel || '').replace(/^\[[^\]]+\]\s*/, '').trim();
  return raw || t('guestNoNick', lang);
}

function langFlag(code) {
  return SUPPORTED_LANGS.find((l) => l.code === code)?.flag || '🌐';
}

const APPROACH_QR_TTL_PRESETS = [21600, 86400, 259200, 604800];
const DEFAULT_APPROACH_QR_TTL_SEC = 86400; // 24 hours
const SCREEN_INBOX_MAX_STORED = 4;

function formatApproachExpiryDateTime(expiresAtMs) {
  const ts = Number(expiresAtMs) || 0;
  if (ts <= 0) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

export class RequestsUI {
  constructor({ store, pokedex, showToast, openFullscreenQr, openExportCardZoom, onLaunchGuestPreview, onLaunchGuestFromHost, onResumeSavedGuest, onOpenTradeBoard, onDirectDealFromRequest, onOpenCompletedTrade, onOpenCatalog, onOpenExport, onGoMediaSettings, onStateChanged, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openFullscreenQr = openFullscreenQr;
    this.openExportCardZoom = typeof openExportCardZoom === 'function' ? openExportCardZoom : (() => {});
    this._detailZoomContext = null;
    this.onLaunchGuestPreview = onLaunchGuestPreview;
    this.onLaunchGuestFromHost = onLaunchGuestFromHost || (() => {});
    this.onResumeSavedGuest = onResumeSavedGuest || (() => {});
    this.onOpenTradeBoard = onOpenTradeBoard;
    this.onDirectDealFromRequest = typeof onDirectDealFromRequest === 'function' ? onDirectDealFromRequest : null;
    this.onOpenCompletedTrade = onOpenCompletedTrade;
    this.onOpenCatalog = onOpenCatalog || (() => {});
    this.onOpenExport = onOpenExport || (() => {});
    this.onGoMediaSettings = onGoMediaSettings || (() => {});
    this.onStateChanged = onStateChanged;
    this.syncModalLock = syncModalLock || (() => {});

    this.selectedGuestId = null;
    this.newRequestGuestIds = new Set();
    this.activeSubTab = 'pending'; // 'pending' | 'completed' // null = Parent Guest List, string = Child Guest Detail
    this.lastApproachUrl = '';
    this.lastApproachToken = '';
    this.lastApproachExpiresAt = 0;
    this.activeStream = null;
    this.scanRaf = null;
    this.lastScanErrorAt = 0;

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

  // -------------------- Approach / Greeting Modal (Host QR Share) --------------------
  async openApproachModal() {
    await this._renderApproachModal();
    this._el('#modal-approach').hidden = false;
    this.syncModalLock();
  }

  async _buildCurrentHostQr() {
    const state = this.store.getState();
    const { hostUid, snapId, activeWants, activeOffers } = this.store.saveQrSnapshot();
    const baseUrl = window.location.origin + window.location.pathname;
    const prefApproachTtl = Number(state.prefs?.approachQrTtlSeconds);
    const selectedTtlSec = APPROACH_QR_TTL_PRESETS.includes(prefApproachTtl)
      ? prefApproachTtl
      : DEFAULT_APPROACH_QR_TTL_SEC;
    const minRemainingMs = Math.max(60000, Math.round(selectedTtlSec * 0.7 * 1000));
    const expiryCandidates = [];

    let mediaRef = '';
    if (state.prefs.cloudSyncEnabled && state.prefs.mediaWorkerUrl) {
      const cachedQr = typeof this.store.getMediaCache === 'function' ? this.store.getMediaCache('qr') : null;
      const up = await uploadMediaBundle({
        workerUrl: state.prefs.mediaWorkerUrl,
        apiKey: state.prefs.mediaApiKey || '',
        wants: activeWants,
        offers: activeOffers,
        customImages: state.customImages || {},
        bgImages: state.bgImages || {},
        ttlSeconds: selectedTtlSec,
        cachedEntry: cachedQr,
        minRemainingMs
      });
      if (up.ok && up.mediaRef) {
        mediaRef = up.mediaRef;
        if (Number(up.expiresAt) > 0) expiryCandidates.push(Number(up.expiresAt));
        if (!up.reused && up.id && typeof this.store.setMediaCache === 'function') {
          this.store.setMediaCache('qr', {
            id: up.id,
            hash: up.hash,
            baseUrl: up.baseUrl,
            createdAt: up.createdAt,
            expiresAt: up.expiresAt,
            ttlSeconds: up.ttlSeconds || selectedTtlSec
          });
        }
      } else if (!up.skipped) {
        const msgKey =
          up.reason === 'no_key' ? 'toastMediaNoKey' :
          up.reason === 'shared_owner_required' ? 'toastSharedKvOwnerRequired' :
          up.reason === 'auth' ? 'toastMediaAuthError' :
          up.reason === 'too_large' ? 'toastMediaTooLarge' :
          'toastMediaUploadFallback';
        this.showToast(t(msgKey, state.prefs.hostLang));
      }
    }

    const catalogBaseUrl = resolveCatalogManifestBaseUrl(state.prefs);
    const catalogRef = catalogBaseUrl
      ? buildCatalogQrRef({ catalogBaseUrl, wants: activeWants, offers: activeOffers })
      : '';
    const encoded = await encodeHostPayload({
      hostUid,
      snapId,
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang,
      wants: activeWants,
      offers: activeOffers
    });

    const stats = this.store.getQrTargetStats();
    const needsCloudBoard = stats.isOverMax || Boolean(state.prefs.useCloudBoardQr);
    const loggedIn = isServerLoggedIn();
    let boardRef = '';
    let shareId = '';
    let serverShareError = '';
    if (loggedIn) {
      // Logged in: QR issuance is the server share_id form (proto.15) at
      // any list size, so 81+ no longer needs the personal KV Worker and
      // the guest inbox comes with the same id.
      const share = await ensureServerShare({
        payloadToken: encoded.token,
        catalogRef,
        ttlSeconds: selectedTtlSec,
        minRemainingMs,
        label: state.profile.nickname || null
      });
      if (share.ok && share.shareId) {
        shareId = share.shareId;
        if (Number(share.expiresAt) > 0) expiryCandidates.push(Number(share.expiresAt));
      } else if (needsCloudBoard && !this._hasKvConfigured()) {
        // No offline/KV fallback can carry this list: surface the error.
        return { serverShareError: share.reason || 'error', stats: encoded.stats };
      } else {
        // Fall back to the previous route (offline token, or KV cloud
        // board below when the list needs it) instead of no QR at all.
        serverShareError = share.reason || 'error';
        const errKey = serverShareError === 'too_many' ? 'toastServerShareTooMany' : 'toastServerShareFallback';
        this.showToast(t(errKey, state.prefs.hostLang), { duration: 4200 });
      }
    }
    if (!shareId && needsCloudBoard) {
      if (!this._hasKvConfigured()) {
        return { blockedNoKv: true, stats: encoded.stats };
      }
      const pub = await publishCloudBoard({
        workerUrl: state.prefs.mediaWorkerUrl,
        apiKey: state.prefs.mediaApiKey,
        payloadToken: encoded.token,
        catalogRef,
        history: this.store.getCloudBoardHistory(),
        maxHistory: CLOUD_BOARD_HISTORY_LIMIT,
        ttlSeconds: selectedTtlSec,
        minRemainingMs
      });
      if (!pub.ok || !pub.boardRef) {
        const errKey =
          pub.reason === 'shared_owner_required' ? 'toastSharedKvOwnerRequired' :
          pub.reason === 'auth' ? 'toastCloudBoardAuthError' :
          pub.reason === 'too_large' ? 'toastCloudBoardTooLarge' :
          pub.reason === 'unsupported' ? 'toastCloudBoardUnsupported' :
          'toastCloudBoardPublishError';
        this.showToast(t(errKey, state.prefs.hostLang));
        return { cloudBoardError: pub.reason || 'error', stats: encoded.stats };
      }
      boardRef = pub.boardRef;
      if (Number(pub.expiresAt) > 0) expiryCandidates.push(Number(pub.expiresAt));
      if (!pub.reused) {
        this.store.recordCloudBoardPublish({
          boardId: pub.boardId,
          hash: pub.hash,
          baseUrl: pub.baseUrl,
          createdAt: pub.createdAt,
          expiresAt: pub.expiresAt,
          ttlSeconds: pub.ttlSeconds || selectedTtlSec
        }, CLOUD_BOARD_HISTORY_LIMIT);
      }
    }

    // KV inbox only when the QR is not a server share (the share id is
    // already the inbox address).
    const inboxObj = !shareId && this._hasKvConfigured() ? await this._ensureHostInbox(selectedTtlSec) : null;
    if (!shareId && this._hasKvConfigured() && !inboxObj?.inboxRef) {
      const reason = inboxObj?.errorReason || '';
      const key = reason === 'shared_owner_required' ? 'toastSharedKvOwnerRequired'
        : reason === 'shared_registry_unavailable' ? 'toastSharedKvRegistryUnavailable'
        : 'toastApproachInboxFailed';
      this.showToast(t(key, state.prefs.hostLang), { duration: key === 'toastApproachInboxFailed' ? 3600 : 6200 });
    }
    const inboxRef = inboxObj?.inboxRef || '';
    if (Number(inboxObj?.expiresAt) > 0) expiryCandidates.push(Number(inboxObj.expiresAt));

    const expiresAt = expiryCandidates.length ? Math.min(...expiryCandidates) : 0;
    const res = await buildHostShareUrl({
      baseUrl,
      hostUid,
      snapId,
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang,
      partnerLang: state.prefs.partnerLang,
      wants: activeWants,
      offers: activeOffers,
      mediaRef,
      catalogRef: boardRef || shareId ? '' : catalogRef,
      inboxRef,
      boardRef,
      shareId,
      preEncoded: encoded
    });
    this.lastApproachUrl = res.url;
    this.lastApproachToken = res.token;
    this.lastApproachBoardRef = boardRef;
    this.lastApproachShareId = shareId;
    this.lastApproachMediaRef = mediaRef;
    this.lastApproachCatalogRef = catalogRef;
    this.lastApproachExpiresAt = expiresAt;
    return { ...res, mediaRef, catalogRef, boardRef, shareId, serverShareError, expiresAt, ttlSeconds: selectedTtlSec };
  }

  async _renderApproachModal() {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;

    this._el('#approach-modal-title').textContent = t('approachTitle', hLang);
    const appHelpBtn = this._el('#btn-help-approach');
    if (appHelpBtn) appHelpBtn.textContent = `? ${t('btnHelpMore', hLang)}`;

    // Partner-only language selector (host primary language lives in Settings)
    const appPartnerLbl = this._el('#approach-partner-lang-label');
    if (appPartnerLbl) appPartnerLbl.textContent = t('labelPartnerLang', hLang);
    this._el('#select-approach-partner-lang').value = pLang;

    // Greeting & guidance shown in Partner's Language (+ Host sub on privacy if different)
    this._el('#approach-greeting').textContent = t('approachGreeting', pLang);
    this._el('#approach-sub').textContent = t('approachSub', pLang);
    const privP = t('approachPrivacyNote', pLang);
    const privH = t('approachPrivacyNote', hLang);
    this._el('#approach-privacy').textContent = pLang === hLang ? privP : `${privP} / ${privH}`;
    this._el('#approach-zoom-hint').textContent = t('btnZoomQr', pLang);
    const showTest = Boolean(this.store.getState().prefs.showTestButtons);
    const appPrevBtn = this._el('#btn-approach-preview');
    appPrevBtn.textContent = t('btnPreviewGuest', hLang);
    appPrevBtn.hidden = !showTest;
    this._el('#approach-btn-row')?.classList.toggle('is-single-col', !showTest);
    this._el('#btn-approach-copy').textContent = t('btnCopyUrl', hLang);
    const catBtn = this._el('#btn-approach-open-catalog');
    if (catBtn) catBtn.textContent = t('btnApproachToCatalog', hLang);
    const expBtn = this._el('#btn-approach-export-pdf');
    if (expBtn) expBtn.textContent = t('btnApproachExportPdf', hLang);

    // Inline quick-nickname setup when nickname is blank (for distributed multi-host usage)
    const nickNow = String(this.store.getState().profile.nickname || '').trim();
    const nickWrap = this._el('#approach-nick-wrap');
    nickWrap.hidden = Boolean(nickNow);
    if (!nickNow) {
      this._el('#approach-nick-hint').textContent = t('approachNickHint', hLang);
      this._el('#input-approach-nick').placeholder = t('placeholderNickname', hLang);
      this._el('#btn-approach-nick-apply').textContent = t('approachNickApply', hLang);
    }

    const stats = this.store.getQrTargetStats();
    const prefs = this.store.getState().prefs || {};
    const needsCloudBoard = stats.isOverMax || Boolean(prefs.useCloudBoardQr);
    const kvGuard = this._el('#approach-kv-guard');
    const qrStage = this._el('#approach-qr-stage');
    const copyBtn = this._el('#btn-approach-copy');
    const emptyWarn = this._el('#approach-empty-warn');

    const expiryBadgeEl = this._el('#approach-expiry-badge');
    if (expiryBadgeEl) expiryBadgeEl.hidden = true;

    if (needsCloudBoard && !this._hasKvConfigured() && !isServerLoggedIn()) {
      this.lastApproachUrl = '';
      this.lastApproachToken = '';
      this.lastApproachBoardRef = '';
      this.lastApproachShareId = '';
      if (kvGuard) {
        kvGuard.hidden = false;
        this._el('#approach-kv-guard-title').textContent = t('approachKvGuardTitle', hLang);
        this._el('#approach-kv-guard-desc').textContent = t('approachKvGuardDesc', hLang, { total: stats.total, max: stats.max });
        this._el('#btn-approach-go-settings').textContent = t('btnOpenKvSettings', hLang);
      }
      if (qrStage) qrStage.hidden = true;
      if (emptyWarn) emptyWarn.hidden = true;
      if (copyBtn) copyBtn.disabled = true;
      if (appPrevBtn) appPrevBtn.disabled = true;
      return;
    }

    if (kvGuard) kvGuard.hidden = true;
    if (qrStage) qrStage.hidden = false;
    if (copyBtn) copyBtn.disabled = false;
    if (appPrevBtn) appPrevBtn.disabled = false;

    const res = await this._buildCurrentHostQr();
    if (res.blockedNoKv || res.cloudBoardError || !res.url) {
      this.lastApproachUrl = '';
      if (qrStage) qrStage.hidden = true;
      if (kvGuard) {
        kvGuard.hidden = false;
        const serverErr = Boolean(res.serverShareError);
        this._el('#approach-kv-guard-title').textContent = t(serverErr ? 'approachServerErrTitle' : 'approachCloudErrTitle', hLang);
        this._el('#approach-kv-guard-desc').textContent = t(serverErr ? 'approachServerErrDesc' : 'approachCloudErrDesc', hLang);
        this._el('#btn-approach-go-settings').textContent = t('btnOpenKvSettings', hLang);
      }
      if (copyBtn) copyBtn.disabled = true;
      if (appPrevBtn) appPrevBtn.disabled = true;
      return;
    }

    this._el('#approach-stats').textContent = res.isServerShare
      ? t('approachStatsServer', hLang, {
          wants: res.stats.wantsCount,
          offers: res.stats.offersCount,
          total: res.stats.totalItems,
          ecc: DEFAULT_QR_ECC
        })
      : res.isCloudBoard
      ? t('approachStatsCloud', hLang, {
          wants: res.stats.wantsCount,
          offers: res.stats.offersCount,
          total: res.stats.totalItems,
          ecc: DEFAULT_QR_ECC
        })
      : t('approachStats', hLang, {
          wants: res.stats.wantsCount,
          offers: res.stats.offersCount,
          total: res.stats.totalItems,
          max: stats.max,
          ecc: DEFAULT_QR_ECC
        });

    if (expiryBadgeEl) {
      const dt = formatApproachExpiryDateTime(res.expiresAt);
      if (dt) {
        expiryBadgeEl.textContent = t('approachExpiryBadge', hLang, { dt });
        expiryBadgeEl.hidden = false;
      } else {
        expiryBadgeEl.hidden = true;
      }
    }

    emptyWarn.hidden = res.stats.totalItems > 0;
    if (res.stats.totalItems === 0) {
      emptyWarn.textContent = t('approachEmptyWarn', hLang);
    }

    try {
      renderQrToCanvas(this._el('#approach-qr-canvas'), res.url, {
        ecc: DEFAULT_QR_ECC,
        targetSize: 270
      });
    } catch (err) {
      console.error('QR render error:', err);
      this.lastApproachUrl = '';
      if (qrStage) qrStage.hidden = true;
      if (kvGuard) {
        kvGuard.hidden = false;
        this._el('#approach-kv-guard-title').textContent = t('approachCloudErrTitle', hLang);
        this._el('#approach-kv-guard-desc').textContent = t('approachCloudErrDesc', hLang);
        this._el('#btn-approach-go-settings').textContent = t('btnOpenKvSettings', hLang);
      }
      if (copyBtn) copyBtn.disabled = true;
      if (appPrevBtn) appPrevBtn.disabled = true;
    }
  }

  // -------------------- Camera Scanner Modal (Guest Return QR) --------------------
  openScanModal({ mode = 'guest-return', lang: overrideLang = null, onHostQrScanned = null, fromHost = false } = {}) {
    this.scanMode = mode;
    this.scanLang = overrideLang || this.hostLang;
    this.onHostQrScanned = typeof onHostQrScanned === 'function' ? onHostQrScanned : null;
    const lang = this.scanLang;
    const isHostQr = mode === 'host-qr';
    const titleKey = isHostQr ? (fromHost ? 'scanOtherHostTitle' : 'scanHostQrTitle') : 'scanModalTitle';
    const guideKey = isHostQr ? (fromHost ? 'scanOtherHostGuide' : 'scanHostQrGuide') : 'scanGuide';
    this._el('#scan-modal-title').textContent = t(titleKey, lang);
    const scanHelpBtn = this._el('#btn-help-scan');
    if (scanHelpBtn) {
      scanHelpBtn.hidden = isHostQr;
      scanHelpBtn.textContent = `? ${t('btnHelpMore', lang)}`;
    }
    this._el('#scan-guide').textContent = t(guideKey, lang);
    this._el('#btn-start-host-cam').textContent = t('btnStartCamera', lang);
    this._el('#btn-stop-host-cam').textContent = t('btnStopCamera', lang);
    const showTest = Boolean(this.store.getState().prefs.showTestButtons);
    const pasteWrap = this._el('#scan-paste-wrap');
    if (pasteWrap) pasteWrap.hidden = !showTest;
    const pasteInput = this._el('#input-return-paste');
    if (pasteInput) {
      pasteInput.value = '';
      pasteInput.placeholder = isHostQr ? 'https://...?mode=guest&d=...' : 'PTB1:...';
    }
    this._el('#lbl-scan-paste').textContent = t(isHostQr ? 'scanHostPasteLabel' : 'scanPasteLabel', lang);
    this._el('#btn-import-return-paste').textContent = t('btnImportPaste', lang);
    this._el('#modal-scan').hidden = false;
    this.syncModalLock();
    if (isHostQr) {
      this._startCamera();
    }
  }

  closeScanModal() {
    this._stopCamera();
    this._el('#modal-scan').hidden = true;
    this.syncModalLock();
  }

  _stopCamera() {
    if (this.scanRaf) cancelAnimationFrame(this.scanRaf);
    this.scanRaf = null;
    if (this.activeStream) {
      this.activeStream.getTracks().forEach((tr) => tr.stop());
      this.activeStream = null;
    }
    this._el('#host-cam-box').hidden = true;
    this._el('#btn-start-host-cam').disabled = false;
    this._el('#btn-stop-host-cam').disabled = true;
  }

  async _startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.showToast(t('toastCameraError', this.hostLang));
      return;
    }
    try {
      this.activeStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      const video = this._el('#host-scan-video');
      video.srcObject = this.activeStream;
      await video.play();

      this._el('#host-cam-box').hidden = false;
      this._el('#btn-start-host-cam').disabled = true;
      this._el('#btn-stop-host-cam').disabled = false;
      this._el('#host-scan-status').textContent = t('scanCameraReady', this.hostLang);

      const useNative = 'BarcodeDetector' in window;
      const detector = useNative ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
      const offCanvas = document.createElement('canvas');
      const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });

      const tick = async () => {
        if (!this.activeStream) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          try {
            let rawValue = null;
            if (detector) {
              const codes = await detector.detect(video);
              if (codes.length && codes[0].rawValue) rawValue = codes[0].rawValue;
            } else if (typeof window.jsQR === 'function') {
              offCanvas.width = video.videoWidth;
              offCanvas.height = video.videoHeight;
              offCtx.drawImage(video, 0, 0, offCanvas.width, offCanvas.height);
              const imgData = offCtx.getImageData(0, 0, offCanvas.width, offCanvas.height);
              const code = window.jsQR(imgData.data, imgData.width, imgData.height, {
                inversionAttempts: 'dontInvert'
              });
              if (code?.data) rawValue = code.data;
            }
            if (rawValue) {
              const ok = this.scanMode === 'host-qr'
                ? await this._handleScannedHostQr(rawValue, { fromCamera: true })
                : await this.importReturnPayload(rawValue, { fromCamera: true });
              if (ok) return;
            }
          } catch {
            // Ignore single frame errors
          }
        }
        this.scanRaf = requestAnimationFrame(tick);
      };
      this.scanRaf = requestAnimationFrame(tick);
    } catch {
      this.showToast(t('toastCameraError', this.hostLang));
    }
  }

  async _handleScannedHostQr(rawText, { fromCamera = false } = {}) {
    const lang = this.scanLang || this.hostLang;
    const parts = parseHostShareUrl(rawText);
    if (!parts) {
      const now = Date.now();
      if (!fromCamera || now - this.lastScanErrorAt > 1800) {
        this.lastScanErrorAt = now;
        this.showToast(t('toastScanHostQrInvalid', lang));
      }
      return false;
    }
    this.closeScanModal();
    if (this.onHostQrScanned) {
      await this.onHostQrScanned(parts);
    }
    return true;
  }

  async importReturnPayload(rawText, { fromCamera = false } = {}) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed.toUpperCase().startsWith(RETURN_QR_PREFIX)) {
      const now = Date.now();
      if (!fromCamera || now - this.lastScanErrorAt > 1800) {
        this.lastScanErrorAt = now;
        this.showToast(t('toastScanInvalid', this.hostLang));
      }
      return false;
    }

    try {
      const decoded = await decodeGuestReturn(trimmed);
      const res = this.store.upsertScannedGuest(decoded);
      if (!res || !res.ok) {
        const now = Date.now();
        if (!fromCamera || now - this.lastScanErrorAt > 2400) {
          this.lastScanErrorAt = now;
          const errKey =
            res?.reason === 'snapshot_expired'
              ? 'toastScanSnapshotExpired'
              : 'toastScanHostMismatch';
          const gLang = decoded?.guestLang;
          const hostMsg = t(errKey, this.hostLang);
          const msg =
            errKey === 'toastScanHostMismatch' && gLang && gLang !== this.hostLang
              ? `${hostMsg} / ${t(errKey, gLang)}`
              : hostMsg;
          this.showToast(msg, { duration: 5200 });
        }
        return false;
      }
      const { guest, restoredFromHistory, unavailableCount = 0 } = res;
      if (guest?.lang === 'th' && this.pokedex?.loadThaiNames) {
        this.pokedex.loadThaiNames().then((changed) => {
          if (changed) this.render();
        }).catch(() => {});
      }
      this.closeScanModal();
      this.selectedGuestId = guest.guestId;
      let toastMsg;
      if (unavailableCount > 0) {
        toastMsg = t('toastScanSuccessUnavailable', this.hostLang, {
          id: guest.guestId,
          count: unavailableCount
        });
      } else {
        toastMsg = t(restoredFromHistory ? 'toastScanSuccessHistory' : 'toastScanSuccess', this.hostLang, {
          id: guest.guestId
        });
      }
      this.showToast(toastMsg, { duration: unavailableCount > 0 || restoredFromHistory ? 4200 : 2600 });
      this.render();
      return true;
    } catch (err) {
      const now = Date.now();
      if (!fromCamera || now - this.lastScanErrorAt > 1800) {
        this.lastScanErrorAt = now;
        const msgKey = err?.code === 'QR_VERSION_MISMATCH' ? 'toastQrVersionMismatch' : 'toastScanInvalid';
        this.showToast(t(msgKey, this.hostLang), { duration: err?.code === 'QR_VERSION_MISMATCH' ? 4200 : 2600 });
      }
      return false;
    }
  }

  // -------------------- 2-Level Per-Guest Hierarchy Rendering --------------------
  _getInboxStorageKey() {
    return IS_PROTO ? 'poketrade_proto_host_inbox_v1' : 'poketrade_host_inbox_v1';
  }

  _hasKvConfigured() {
    const prefs = this.store.getState().prefs || {};
    return Boolean(prefs.cloudSyncEnabled && normalizeWorkerBaseUrl(prefs.mediaWorkerUrl) && String(prefs.mediaApiKey || '').trim());
  }

  _loadCachedInboxes() {
    try {
      const raw = window.localStorage.getItem(this._getInboxStorageKey());
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : []);
      const now = Date.now();
      const seen = new Set();
      const valid = [];
      for (const obj of arr) {
        if (!obj?.inboxId || !obj?.writeToken || !obj?.baseUrl) continue;
        const exp = Number(obj.expiresAt) || 0;
        if (exp && now > exp - 60000) continue;
        const id = String(obj.inboxId);
        if (seen.has(id)) continue;
        seen.add(id);
        valid.push({
          baseUrl: normalizeWorkerBaseUrl(obj.baseUrl),
          inboxId: id,
          writeToken: String(obj.writeToken),
          createdAt: Number(obj.createdAt || 0),
          expiresAt: exp,
          ttlSeconds: Number(obj.ttlSeconds || 86400),
          ownerId: String(obj.ownerId || '')
        });
        if (valid.length >= SCREEN_INBOX_MAX_STORED) break;
      }
      return valid;
    } catch {
      return [];
    }
  }

  _saveCachedInboxes(list) {
    try {
      const now = Date.now();
      const seen = new Set();
      const clean = [];
      for (const obj of Array.isArray(list) ? list : []) {
        if (!obj?.inboxId || !obj?.writeToken || !obj?.baseUrl) continue;
        const exp = Number(obj.expiresAt) || 0;
        if (exp && now > exp - 60000) continue;
        const id = String(obj.inboxId);
        if (seen.has(id)) continue;
        seen.add(id);
        clean.push({
          baseUrl: normalizeWorkerBaseUrl(obj.baseUrl),
          inboxId: id,
          writeToken: String(obj.writeToken),
          createdAt: Number(obj.createdAt || now),
          expiresAt: exp,
          ttlSeconds: Number(obj.ttlSeconds || 86400),
          ownerId: String(obj.ownerId || '')
        });
        if (clean.length >= SCREEN_INBOX_MAX_STORED) break;
      }
      const storageKey = this._getInboxStorageKey();
      const serialized = JSON.stringify(clean);
      window.localStorage.setItem(storageKey, serialized);
      return window.localStorage.getItem(storageKey) === serialized;
    } catch {
      return false;
    }
  }

  _pruneCachedInboxById(inboxId) {
    const target = String(inboxId || '').trim();
    if (!target) return;
    const cur = this._loadCachedInboxes();
    const next = cur.filter((x) => x.inboxId !== target);
    if (next.length !== cur.length) {
      this._saveCachedInboxes(next);
    }
  }

  async _ensureHostInbox(ttlSeconds = DEFAULT_APPROACH_QR_TTL_SEC) {
    const prefs = this.store.getState().prefs || {};
    const base = normalizeWorkerBaseUrl(prefs.mediaWorkerUrl);
    const key = String(prefs.mediaApiKey || '').trim();
    if (!base || !key) return { errorReason: 'not_configured' };

    const reqTtl = Math.max(60, Math.min(2592000, Math.round(Number(ttlSeconds) || DEFAULT_APPROACH_QR_TTL_SEC)));
    const minRem = Math.max(60000, Math.round(reqTtl * 0.7 * 1000));
    const now = Date.now();
    const list = this._loadCachedInboxes();
    const currentOwnerId = getSharedKvOwnerId();
    const isLegacyOwner = Boolean(prefs.sharedKvEnabled && prefs.sharedKvLegacyOwner);
    const reusable = list.find(
      (ent) =>
        inboxOwnerMatches(ent.ownerId, currentOwnerId, isLegacyOwner) &&
        ent.baseUrl === base &&
        Number(ent.ttlSeconds || 86400) === reqTtl &&
        (Number(ent.expiresAt) || 0) - now >= minRem
    );
    if (reusable) {
      return {
        inboxRef: encodeInboxRef(base, reusable.inboxId, reusable.writeToken),
        expiresAt: Number(reusable.expiresAt) || 0,
        ttlSeconds: Number(reusable.ttlSeconds || reqTtl)
      };
    }

    const created = await createHostInbox({ workerUrl: base, apiKey: key, ttlSeconds: reqTtl });
    if (created.ok) {
      const entry = {
        baseUrl: base,
        inboxId: created.inboxId,
        writeToken: created.writeToken,
        createdAt: now,
        expiresAt: created.expiresAt,
        ttlSeconds: Number(created.ttlSeconds || reqTtl),
        ownerId: currentOwnerId
      };
      const saved = this._saveCachedInboxes([entry, ...list.filter((x) => x.inboxId !== entry.inboxId)]);
      if (!saved) return { errorReason: 'storage_failed' };
      return {
        inboxRef: created.inboxRef,
        expiresAt: Number(created.expiresAt) || 0,
        ttlSeconds: entry.ttlSeconds
      };
    }
    return { errorReason: created.reason || 'http' };
  }

  _getInboxSeenKey() {
    return IS_PROTO ? 'poketrade_proto_inbox_seen_v1' : 'poketrade_inbox_seen_v1';
  }

  _loadSeenInboxIds() {
    try {
      const raw = window.localStorage.getItem(this._getInboxSeenKey());
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  _saveSeenInboxIds(arr) {
    try {
      window.localStorage.setItem(this._getInboxSeenKey(), JSON.stringify(arr.slice(-200)));
    } catch {
      // ignore
    }
  }

  _hashInboxPayload(raw) {
    const str = String(raw || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + ((i & 0xff) << 1);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `h:${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${str.length}`;
  }

  async checkHostInbox({ silentIfEmpty = false, bypassThrottle = false } = {}) {
    if (!this._hasKvConfigured() && !isServerLoggedIn()) return 0;
    if (this._inboxCheckInFlight) return this._inboxCheckInFlight;
    const now = Date.now();
    if (!bypassThrottle && this._lastInboxCheckAt && now - this._lastInboxCheckAt < 3000) return 0;
    this._lastInboxCheckAt = now;
    const run = this._runCheckHostInbox({ silentIfEmpty });
    this._inboxCheckInFlight = run;
    try {
      return await run;
    } finally {
      if (this._inboxCheckInFlight === run) this._inboxCheckInFlight = null;
    }
  }

  async _runCheckHostInbox({ silentIfEmpty = false } = {}) {
    const lang = this.hostLang;
    const prefs = this.store.getState().prefs || {};
    const kvOn = this._hasKvConfigured();
    const base = kvOn ? normalizeWorkerBaseUrl(prefs.mediaWorkerUrl) : '';
    const key = kvOn ? String(prefs.mediaApiKey || '').trim() : '';
    const serverOn = isServerLoggedIn();
    if (!kvOn && !serverOn) {
      if (!silentIfEmpty) this.showToast(t('toastInboxEmpty', lang));
      return 0;
    }

    // Gather all active inbox targets for this Worker: active screen inboxes (up to 4) + printed board inboxes (up to 8)
    const targets = [];
    const seenInboxIds = new Set();
    const currentOwnerId = getSharedKvOwnerId();
    const isLegacyOwner = Boolean(prefs.sharedKvEnabled && prefs.sharedKvLegacyOwner);
    const screenInboxes = this._loadCachedInboxes();
    for (const si of screenInboxes) {
      if (!inboxOwnerMatches(si.ownerId, currentOwnerId, isLegacyOwner)) continue;
      if (si.baseUrl !== base || !si.inboxId || seenInboxIds.has(si.inboxId)) continue;
      seenInboxIds.add(si.inboxId);
      targets.push({ inboxId: si.inboxId, kind: 'screen' });
    }
    const boardInboxes = loadBoardInboxes(IS_PROTO);
    for (const bi of boardInboxes) {
      if (!inboxOwnerMatches(bi.ownerId, currentOwnerId, isLegacyOwner)) continue;
      if (bi.baseUrl !== base || !bi.inboxId || seenInboxIds.has(bi.inboxId)) continue;
      seenInboxIds.add(bi.inboxId);
      targets.push({ inboxId: bi.inboxId, kind: 'board' });
    }

    if (!targets.length && !serverOn) {
      if (!silentIfEmpty) this.showToast(t('toastInboxEmpty', lang));
      return 0;
    }

    const btn = this._el('#btn-check-inbox');
    if (btn) btn.disabled = true;
    try {
      const [results, serverRes] = await Promise.all([
        Promise.all(
          targets.map(async (target) => ({
            target,
            res: await fetchHostInbox({ workerUrl: base, apiKey: key, inboxId: target.inboxId })
          }))
        ),
        serverOn ? listServerInbox({ limit: 200 }) : Promise.resolve(null)
      ]);

      let anyOk = false;
      let anyErr = false;
      let anySharedOff = false;
      const mergedItems = [];
      // Server inbox items: payload is the PTB1 return token (string).
      // Imported (or already-seen / undecodable) items are marked read
      // below so the unread count reflects what still needs attention;
      // deletion stays a manual action in Settings.
      const serverItems = [];
      if (serverRes) {
        if (serverRes.ok) {
          anyOk = true;
          for (const it of serverRes.items || []) {
            const raw = typeof it?.payload === 'string' ? it.payload : '';
            if (raw) serverItems.push({ id: String(it.id || ''), raw, at: Number(it.createdAt) || 0, server: true, readAt: it.readAt || null });
          }
          mergedItems.push(...serverItems);
        } else {
          anyErr = true;
        }
      }
      for (const { target, res } of results) {
        if (!res.ok) {
          anyErr = true;
          if (res.reason === 'shared_owner_required') anySharedOff = true;
          continue;
        }
        anyOk = true;
        if (res.expired) {
          if (target.kind === 'board') {
            pruneBoardInboxById(IS_PROTO, target.inboxId);
          } else if (target.kind === 'screen') {
            this._pruneCachedInboxById(target.inboxId);
          }
          continue;
        }
        for (const it of res.items || []) {
          if (it && it.raw) mergedItems.push(it);
        }
      }

      if (!anyOk) {
        if (!silentIfEmpty) this.showToast(t(anySharedOff ? 'toastSharedKvOwnerRequired' : 'toastInboxError', lang), { duration: anySharedOff ? 6000 : 2600 });
        return 0;
      }
      if (!mergedItems.length) {
        if (!silentIfEmpty) this.showToast(t(anySharedOff ? 'toastSharedKvOwnerRequired' : anyErr ? 'toastInboxError' : 'toastInboxEmpty', lang), { duration: anySharedOff ? 6000 : 2600 });
        return 0;
      }
      // Sort chronologically so newer updates from the same guest apply last
      const items = mergedItems.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
      const seenList = this._loadSeenInboxIds();
      const seenSet = new Set(seenList);
      let imported = 0;
      let seenChanged = false;
      for (const it of items) {
        if (!it?.raw) continue;
        const rawStr = String(it.raw);
        const itemId = String(it.id || '');
        const rawHash = this._hashInboxPayload(rawStr);
        if ((itemId && seenSet.has(itemId)) || seenSet.has(rawHash)) continue;
        try {
          const decoded = await decodeGuestReturn(rawStr);
          const up = this.store.upsertScannedGuest(decoded);
          if (up?.ok) {
            imported += 1;
            if (up.guest?.guestId) this.newRequestGuestIds.add(String(up.guest.guestId));
            if (itemId && !seenSet.has(itemId)) {
              seenSet.add(itemId);
              seenList.push(itemId);
              seenChanged = true;
            }
            if (!seenSet.has(rawHash)) {
              seenSet.add(rawHash);
              seenList.push(rawHash);
              seenChanged = true;
            }
          }
        } catch {
          // Undecodable entry: remember it so it is not retried (and a
          // server item is marked read) on every check.
          if (itemId && !seenSet.has(itemId)) {
            seenSet.add(itemId); seenList.push(itemId); seenChanged = true;
          }
          if (!seenSet.has(rawHash)) {
            seenSet.add(rawHash); seenList.push(rawHash); seenChanged = true;
          }
        }
      }
      if (seenChanged) this._saveSeenInboxIds(seenList);
      // Mark server items read once handled here (imported, duplicate of
      // an earlier import, or undecodable): re-checking must not recount
      // them as unread forever. Items whose upsert was rejected (wrong
      // host / expired snapshot) stay unread for manual review/delete.
      const handledServerIds = serverItems
        .filter((it) => it.id && !it.readAt && (seenSet.has(it.id) || seenSet.has(this._hashInboxPayload(it.raw))))
        .map((it) => it.id);
      if (handledServerIds.length) {
        await Promise.all(handledServerIds.map((id) => markServerInboxRead(id).catch(() => null)));
      }
      if (this.store.getState().guests.some((g) => g?.lang === 'th') && this.pokedex?.loadThaiNames) {
        this.pokedex.loadThaiNames().then((changed) => {
          if (changed) this.render();
        }).catch(() => {});
      }
      this.render();
      if (imported > 0) {
        const newCard = this._el('#list-requests .guest-rank-card.is-new-request');
        if (newCard && newCard.offsetParent !== null) newCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        this.showToast(t('toastInboxImported', lang, { count: imported }));
      } else if (!silentIfEmpty) {
        this.showToast(t('toastInboxEmpty', lang));
      }
      return imported;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  render() {
    const kvOn = this._hasKvConfigured() || isServerLoggedIn();
    const scanBtn = this._el('#btn-scan-guest');
    const inboxBtn = this._el('#btn-check-inbox');
    const fallbackScanBtn = this._el('#btn-scan-guest-fallback');
    if (scanBtn) scanBtn.hidden = kvOn;
    if (inboxBtn) inboxBtn.hidden = !kvOn;
    const pushBellBtn = this._el('#btn-toggle-inbox-push');
    if (pushBellBtn) pushBellBtn.hidden = !this._hasKvConfigured();
    if (fallbackScanBtn) {
      fallbackScanBtn.hidden = !kvOn;
      fallbackScanBtn.title = t('btnScanGuest', this.hostLang);
      fallbackScanBtn.setAttribute('aria-label', t('btnScanGuest', this.hostLang));
    }
    const container = this._el('#list-requests');
    if (!container) return;

    const ranked = this.store.getRankedGuests();

    // If selected guest was deleted, return to parent list
    if (this.selectedGuestId) {
      const match = ranked.find((r) => r.guest.guestId === this.selectedGuestId);
      if (match) {
        this._renderGuestDetail(container, match);
        return;
      }
      this.selectedGuestId = null;
    }

    this._renderGuestList(container, ranked);
  }

  _formatCandidatePreviewHtml(items, lang) {
    if (!Array.isArray(items) || items.length === 0) return '';
    const firstItem = items[0];
    const dexPill = renderDexPillHtml(firstItem, 'preview-dex-pill');
    const first = escapeHtml(this._formatSnapLabel(firstItem, lang));
    const extra = items.length - 1;
    return `${dexPill}<strong>${first}${extra > 0 ? ` +${extra}` : ''}</strong>`;
  }

  _renderGuestList(container, ranked) {
    const listControls = this._el('#req-list-controls');
    const listGuide = this._el('#req-list-guide');
    const detailHeader = this._el('#req-detail-header');
    const detailFooter = this._el('#req-detail-footer');
    if (listControls) listControls.hidden = false;
    if (listGuide) listGuide.hidden = false;
    const resumeBtn = this._el('#btn-resume-guest');
    if (resumeBtn) {
      let savedCount = 0;
      try {
        const raw = window.localStorage.getItem(IS_PROTO ? 'poketrade_proto_guest_hosts_v1' : 'poketrade_guest_hosts_v1');
        const arr = raw ? JSON.parse(raw) : [];
        if (Array.isArray(arr)) savedCount = arr.length;
      } catch {}
      resumeBtn.hidden = savedCount === 0;
      if (savedCount > 0) {
        resumeBtn.textContent = t('btnResumeSavedGuest', this.hostLang, { count: savedCount });
      }
    }
    if (detailHeader) { detailHeader.hidden = true; detailHeader.innerHTML = ''; }
    if (detailFooter) { detailFooter.hidden = true; detailFooter.innerHTML = ''; }
    const lang = this.hostLang;
    const trades = this.store.getState().completedTrades || [];
    const pendingCount = ranked.length;
    const completedCount = trades.length;
    const tab = this.activeSubTab === 'completed' ? 'completed' : 'pending';

    const subTabHtml = `
      <div class="req-subtabs" role="tablist">
        <button class="req-subtab ${tab === 'pending' ? 'is-active' : ''}" data-req-subtab="pending" type="button" role="tab" aria-selected="${tab === 'pending'}">
          <span>${escapeHtml(t('requestsTabPending', lang))}</span>
          <span class="req-subtab-badge">${pendingCount}</span>
        </button>
        <button class="req-subtab ${tab === 'completed' ? 'is-active' : ''}" data-req-subtab="completed" type="button" role="tab" aria-selected="${tab === 'completed'}">
          <span>${escapeHtml(t('requestsTabCompleted', lang))}</span>
          <span class="req-subtab-badge is-done">${completedCount}</span>
        </button>
      </div>
    `;

    const pinnedSlot = this._el('#req-pinned-subtabs');
    if (pinnedSlot) {
      pinnedSlot.innerHTML = subTabHtml;
    }

    if (tab === 'completed') {
      container.innerHTML = this._renderHistorySection(lang);
      return;
    }

    if (!ranked.length) {
      container.innerHTML = `
        <div class="panel-card empty-requests">
          <div class="section-title">${escapeHtml(t('requestsEmptyTitle', lang))}</div>
          <p class="field-help" style="margin:0;">${escapeHtml(t('requestsEmptySub', lang))}</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="guest-rank-list">
        ${ranked
          .map((entry, idx) => {
            const { guest, requestedOffers, matchedWants, customOffers, stats } = entry;
            const isCatalog = guest.source === 'catalog';
            const seqBadge = isCatalog
              ? `<span class="inperson-seq-badge mono">${escapeHtml(t('catalogSeqBadge', lang, { n: guest.inPersonSeq || (idx + 1) }))}</span>`
              : `<span class="mono rank-num">#${String(idx + 1).padStart(2, '0')}</span>`;
            const memoStr = String(guest.memo || '').trim();
            const partnerTitle = isCatalog
              ? (memoStr || guest.nickname || t('catalogDirectPartner', lang))
              : (guest.nickname || t('guestNoNick', lang));
            const timeStr = guest.scannedAt ? new Date(guest.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

            const hostWantPreviewHtml = this._formatCandidatePreviewHtml(
              requestedOffers.map((r) => r.item),
              lang
            );
            const guestOfferItems = [
              ...matchedWants.map((w) => w.item),
              ...customOffers.map((c) => c.item)
            ];
            const guestOfferPreviewHtml = this._formatCandidatePreviewHtml(guestOfferItems, lang);

            const previewRows = [];
            if (hostWantPreviewHtml) {
              previewRows.push(`<div class="inperson-preview-line"><span class="inperson-preview-lbl">${escapeHtml(t('catalogPreviewHostWant', lang))}:</span> <span class="inperson-preview-val">${hostWantPreviewHtml}</span></div>`);
            }
            if (guestOfferPreviewHtml) {
              previewRows.push(`<div class="inperson-preview-line"><span class="inperson-preview-lbl">${escapeHtml(t('catalogPreviewGuestOffer', lang))}:</span> <span class="inperson-preview-val">${guestOfferPreviewHtml}</span></div>`);
            }
            if (!isCatalog && memoStr) {
              previewRows.push(`<div class="inperson-preview-line"><span class="inperson-preview-lbl">${escapeHtml(t('guestMemoLabel', lang))}:</span> ${escapeHtml(memoStr)}</div>`);
            }

            return `
              <button class="guest-rank-card is-pending-card ${isCatalog ? 'is-inperson-card' : ''} ${stats.mutualCount > 0 ? 'has-mutual' : ''} ${this.newRequestGuestIds.has(String(guest.guestId)) ? 'is-new-request' : ''}"
                      data-open-guest="${escapeHtml(guest.guestId)}" type="button">
                <div class="guest-rank-top">
                  <div class="guest-rank-ident">
                    ${seqBadge}
                    ${renderSourceBadge(guest.source || 'qr', lang)}
                    ${!isCatalog ? `<span class="guest-id-chip mono">${escapeHtml(guest.guestId)}</span>` : ''}
                    <span class="guest-rank-name">${escapeHtml(partnerTitle)}</span>
                    ${this.newRequestGuestIds.has(String(guest.guestId)) ? `<span class="tag tag-new-request">🆕 ${escapeHtml(t('badgeNewRequest', lang))}</span>` : ''}
                    <span>${langFlag(guest.lang)}</span>
                  </div>
                  <span class="mono guest-time">${timeStr}</span>
                </div>
                ${previewRows.length ? `<div class="inperson-preview-box">${previewRows.join('')}</div>` : ''}
                <div class="tag-row">
                  <span class="tag ${stats.mutualCount > 0 ? 'tag-mutual' : ''}">
                    🤝 ${escapeHtml(t('badgeMutual', lang, { count: stats.mutualCount }))}
                  </span>
                  <span class="tag">
                    ${escapeHtml(t('badgeAvail', lang, { avail: stats.availHostOfferCount, total: stats.totalRequestedCount }))}
                  </span>
                  ${stats.outOfStockCount > 0 ? `<span class="tag tag-out">${escapeHtml(t('badgeOutOfStock', lang))}</span>` : ''}
                  ${stats.deletedCount > 0 ? `<span class="tag tag-deleted">${escapeHtml(t('badgeDeleted', lang))}: ${stats.deletedCount}</span>` : ''}
                  ${stats.customCount > 0 ? `<span class="tag tag-custom">${escapeHtml(t('badgeCustom', lang, { count: stats.customCount }))}</span>` : ''}
                </div>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }
  _formatSnapLabel(snap, lang) {
    if (!snap || snap.isOther) {
      const baseOther = t('otherAnyLabel', lang);
      const n = String(snap?.note || '').trim();
      return n ? `${baseOther} (${n})` : baseOther;
    }
    const names = snap.name || this.pokedex.getNames(snap.dex);
    const base = names[lang] || names.en || `#${snap.dex}`;
    const shinyMark = snap.shiny ? '✨' : '';
    const formText = resolveDisplayForm(snap, lang);
    const gMark = snap.gender === 'm' ? ' ♂' : snap.gender === 'f' ? ' ♀' : '';
    return `${shinyMark}${base}${gMark}${formText ? ` (${formText})` : ''}`;
  }

  _renderHistoryPokeThumb(snap) {
    const dex = Number(snap?.dex) || 0;
    if (!snap || snap.isOther || dex <= 0) {
      return `<span class="history-poke-thumb is-other" aria-hidden="true">🤝</span>`;
    }
    return `
      <span class="history-poke-thumb ${snap.shiny ? 'is-shiny' : ''}">
        <img class="history-poke-img" src="${getArtworkUrl(dex, Boolean(snap.shiny), { form: snap.form, gmax: snap.gmax, gender: snap.gender })}" alt="" loading="lazy"
             onerror="window.__pokeImgFallback(this, ${dex});" decoding="async">
        <span class="sprite-fallback mono" hidden>#${dex}</span>
      </span>
    `;
  }

  _renderHistorySection(lang) {
    const trades = this.store.getState().completedTrades || [];
    if (!trades.length) {
      return `
        <div class="history-section">
          <div class="field-label" style="margin-bottom:6px;">${escapeHtml(t('historySectionTitle', lang))}</div>
          <div class="empty-card">${escapeHtml(t('historyEmpty', lang))}</div>
        </div>
      `;
    }

    return `
      <div class="history-section">
        <div class="field-label" style="margin-bottom:6px;">${escapeHtml(t('historySectionTitle', lang))}</div>
        <div class="history-list">
          ${trades
            .map((tr) => {
              const hostSide = this._formatSnapLabel(tr.hostOfferSnap, lang);
              const guestSide = this._formatSnapLabel(tr.guestOfferSnap, lang);
              const gLang = tr.guestLang || this.partnerLang;
              const hostSideSub = gLang !== lang ? this._formatSnapLabel(tr.hostOfferSnap, gLang) : '';
              const guestSideSub = gLang !== lang ? this._formatSnapLabel(tr.guestOfferSnap, gLang) : '';
              const hostDexPill = renderDexPillHtml(tr.hostOfferSnap, 'history-dex-pill');
              const guestDexPill = renderDexPillHtml(tr.guestOfferSnap, 'history-dex-pill');
              const timeStr = tr.completedAt
                ? new Date(tr.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '';
              return `
                <button class="history-card" data-open-trade="${escapeHtml(tr.id)}" type="button">
                  <div class="history-card-top">
                    <div class="guest-rank-ident">
                      ${renderSourceBadge(tr.source || (tr.guestId === 'CAT' ? 'catalog' : 'qr'), lang)}
                      ${(tr.source || (tr.guestId === 'CAT' ? 'catalog' : 'qr')) !== 'catalog'
                        ? `<span class="guest-id-chip mono">${escapeHtml(tr.guestId || '??')}</span>`
                        : ''}
                      <strong>${escapeHtml(cleanGuestName(tr, lang))}</strong>
                      <span>${langFlag(tr.guestLang)}</span>
                    </div>
                    <span class="mono guest-time">${timeStr}</span>
                  </div>
                  <div class="history-pair">
                    <span class="history-poke-unit">
                      ${this._renderHistoryPokeThumb(tr.hostOfferSnap)}
                      <span class="history-poke${hostDexPill ? ' has-dex-pill' : ''}">
                        ${hostDexPill}
                        <span class="history-poke-main">${escapeHtml(hostSide)}</span>
                        ${hostSideSub && hostSideSub !== hostSide ? `<span class="history-poke-sub">${escapeHtml(hostSideSub)}</span>` : ''}
                      </span>
                    </span>
                    <span class="history-arrow">⇄</span>
                    <span class="history-poke-unit">
                      ${this._renderHistoryPokeThumb(tr.guestOfferSnap)}
                      <span class="history-poke${guestDexPill ? ' has-dex-pill' : ''}">
                        ${guestDexPill}
                        <span class="history-poke-main">${escapeHtml(guestSide)}</span>
                        ${guestSideSub && guestSideSub !== guestSide ? `<span class="history-poke-sub">${escapeHtml(guestSideSub)}</span>` : ''}
                      </span>
                    </span>
                  </div>
                  <div class="tag-row">
                    <span class="tag ${tr.stockDecremented ? 'tag-mutual' : ''}">
                      ${escapeHtml(tr.stockDecremented ? t('historyStockMinus', lang) : t('historyNoStockChange', lang))}
                    </span>
                  </div>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }


  _renderGuestDetail(container, entry) {
    const lang = this.hostLang;
    const state = this.store.getState();
    const hostNick = state.profile.nickname || t('roleHost', lang);
    const { guest, requestedOffers, matchedWants, customOffers, stats } = entry;
    const isCatalogDetail = guest.source === 'catalog';
    const guestDisplay = isCatalogDetail
      ? (guest.memo || guest.nickname || t('catalogSeqBadge', lang, { n: guest.inPersonSeq || 1 }))
      : `[${guest.guestId}] ${guest.nickname || t('guestNoNick', lang)}`;

    const guestLang = guest.lang || this.partnerLang;
    const hostSectionTitle = t('detailSectionHostOffers', lang, { host: hostNick });
    const guestSectionTitle = t('detailSectionGuestOffers', lang, { guest: guestDisplay });
    const hostZoomItems = requestedOffers.map((r) => r.item);
    const guestZoomItems = [
      ...matchedWants.map((w) => w.item),
      ...customOffers.map((c) => c.item)
    ];
    this._detailZoomContext = {
      primaryLang: lang,
      subLang: guestLang,
      hostTitle: hostSectionTitle,
      guestTitle: guestSectionTitle,
      hostItems: hostZoomItems,
      guestItems: guestZoomItems
    };

    const renderMiniItem = (item, { outOfStock = false, paused = false, deleted = false, qty = null, extraTag = '', zoomSide = '', zoomIdx = -1 } = {}) => {
      const rightParts = [];
      if (deleted) rightParts.push(`<span class="tag tag-deleted">${escapeHtml(t('badgeDeleted', lang))}</span>`);
      else if (outOfStock) rightParts.push(`<span class="tag tag-out">${escapeHtml(t('badgeOutOfStock', lang))}</span>`);
      else if (paused) rightParts.push(`<span class="tag">${escapeHtml(t('badgePaused', lang))}</span>`);
      if (qty !== null && !outOfStock && !deleted) rightParts.push(`<span class="mono slim-qty">×${qty}</span>`);

      return renderSlimCard(item, {
        pokedex: this.pokedex,
        primaryLang: lang,
        subLang: guestLang,
        showSubName: true,
        showNoteIcon: true,
        isZero: outOfStock || deleted,
        isPaused: paused,
        extraClasses: zoomSide ? 'is-zoomable-card' : '',
        bodyAttrs: zoomSide ? `data-req-zoom-side="${zoomSide}" data-req-zoom-idx="${zoomIdx}"` : '',
        extraBottomHtml: extraTag,
        rightHtml: rightParts.join('')
      });
    };

    const hostOffersHtml = requestedOffers.length
      ? requestedOffers
          .map((r, idx) =>
            renderMiniItem(r.item, {
              outOfStock: r.outOfStock,
              paused: r.paused,
              deleted: r.deleted,
              qty: r.deleted ? null : r.item.qty,
              zoomSide: 'host',
              zoomIdx: idx
            })
          )
          .join('')
      : `<div class="empty-card">${escapeHtml(t('detailNoItems', lang))}</div>`;

    const allRequestedUnavailable = stats.totalRequestedCount > 0 && stats.availHostOfferCount === 0;
    const detailUnavailHtml =
      stats.unavailableCount > 0
        ? `
          <div class="detail-unavail-box ${allRequestedUnavailable ? 'is-all' : ''}">
            <div class="detail-unavail-text">
              ⚠️ ${escapeHtml(
                allRequestedUnavailable
                  ? t('unavailableBannerAll', lang)
                  : t('unavailableBannerPartial', lang, { count: stats.unavailableCount })
              )}
            </div>
            <button class="btn btn-accent btn-sm btn-block" id="btn-detail-open-catalog" type="button">
              ${escapeHtml(t('btnBrowseCatalogOther', lang))}
            </button>
          </div>
        `
        : '';

    const guestOffersParts = [
      ...matchedWants.map((w, idx) => renderMiniItem(w.item, { paused: w.paused, deleted: w.deleted, zoomSide: 'guest', zoomIdx: idx })),
      ...customOffers.map((c, idx) =>
        renderMiniItem(c.item, {
          zoomSide: 'guest',
          zoomIdx: matchedWants.length + idx,
          extraTag:
            `<span class="tag tag-custom">${escapeHtml(t('detailTagCustom', lang))}</span>` +
            (c.isSpeciesMatch
              ? `<span class="tag tag-mutual">${escapeHtml(t('detailTagSpeciesMatch', lang))}</span>`
              : '')
        })
      )
    ];

    const guestOffersHtml = guestOffersParts.length
      ? guestOffersParts.join('')
      : `<div class="empty-card">${escapeHtml(t('detailNoItems', lang))}</div>`;

    const listControls = this._el('#req-list-controls');
    const listGuide = this._el('#req-list-guide');
    const detailHeader = this._el('#req-detail-header');
    const detailFooter = this._el('#req-detail-footer');
    if (listControls) listControls.hidden = true;
    if (listGuide) listGuide.hidden = true;

    const seqText = t('catalogSeqBadge', lang, { n: guest.inPersonSeq || 1 });
    const showSeqBadge = isCatalogDetail && guestDisplay !== seqText;

    if (detailHeader) {
      detailHeader.hidden = false;
      detailHeader.innerHTML = `
        <div class="detail-header-bar detail-header-pinned">
          <button class="btn btn-secondary btn-sm" id="btn-back-guest-list" type="button">
            ${escapeHtml(t('btnBackToList', lang))}
          </button>
          <div class="guest-rank-ident">
            ${isCatalogDetail
              ? (showSeqBadge ? `<span class="inperson-seq-badge mono">${escapeHtml(seqText)}</span>` : '')
              : `<span class="guest-id-chip mono">${escapeHtml(guest.guestId)}</span>`}
            ${renderSourceBadge(guest.source || 'qr', lang)}
            <strong>${escapeHtml(guestDisplay)}</strong>
            <span>${langFlag(guest.lang)}</span>
          </div>
        </div>
      `;
    }

    const mutualBadgeHtml = stats.mutualCount > 0
      ? `<span class="req-mutual-pill">${escapeHtml(t('detailMutualShort', lang, { count: stats.mutualCount }))}</span>`
      : '';

    const availHostList = requestedOffers.filter((r) => r.available);
    const availGuestList = [
      ...matchedWants.filter((w) => !w.paused && !w.deleted),
      ...customOffers
    ];
    const totalHostCandidates = requestedOffers.length;
    const totalGuestCandidates = matchedWants.length + customOffers.length;
    const canDirectDeal = Boolean(
      this.onDirectDealFromRequest &&
      totalHostCandidates === 1 &&
      availHostList.length === 1 &&
      totalGuestCandidates === 1 &&
      availGuestList.length === 1
    );
    if (detailFooter) {
      detailFooter.hidden = false;
      detailFooter.innerHTML = canDirectDeal
        ? `
          <div class="req-detail-footer-split">
            <button class="btn btn-secondary btn-sm" id="btn-open-trade-board" type="button" title="${escapeHtml(t('btnOpenTradeBoard', lang))}">📋</button>
            <button class="btn btn-primary btn-block req-board-cta" id="btn-direct-deal-pair" type="button">
              <span>${escapeHtml(t('btnDirectDealPair', lang))}</span>
              ${mutualBadgeHtml}
            </button>
          </div>
        `
        : `
          <button class="btn btn-primary btn-block req-board-cta" id="btn-open-trade-board" type="button">
            <span>${escapeHtml(t('btnOpenTradeBoard', lang))}</span>
            ${mutualBadgeHtml}
          </button>
        `;
    }

    container.innerHTML = `
      ${detailUnavailHtml}

      <article class="panel-card">
        <h3 class="section-title">${escapeHtml(t('detailSectionHostOffers', lang, { host: hostNick }))}</h3>
        <div class="match-stack">${hostOffersHtml}</div>
        <p class="field-help" style="margin:8px 0 0;">${escapeHtml(t('detailStockConflictHint', lang))}</p>
      </article>

      <article class="panel-card">
        <h3 class="section-title">${escapeHtml(t('detailSectionGuestOffers', lang, { guest: guestDisplay }))}</h3>
        <div class="match-stack">${guestOffersHtml}</div>
      </article>

      <article class="panel-card guest-memo-card">
        <label class="field-label" for="input-guest-memo">${escapeHtml(t('guestMemoLabel', lang))}</label>
        <div class="guest-memo-row">
          <input id="input-guest-memo" class="text-input" type="text" maxlength="60" autocomplete="off"
                 value="${escapeHtml(guest.memo || '')}"
                 placeholder="${escapeHtml(t('guestMemoPlaceholder', lang))}">
          <button class="btn btn-secondary btn-sm" id="btn-save-guest-memo" type="button">
            ${escapeHtml(t('btnSaveProfile', lang))}
          </button>
        </div>
      </article>

      <button class="btn btn-danger-outline btn-sm btn-block" id="btn-delete-guest" type="button">
        ${escapeHtml(t('btnDeleteGuest', lang))}
      </button>
    `;
  }

  // -------------------- Event Wiring --------------------
  _bindEvents() {
    // Approach Modal
    this._el('#btn-approach').addEventListener('click', () => this.openApproachModal());
    const appCatBtn = this._el('#btn-approach-open-catalog');
    if (appCatBtn) {
      appCatBtn.addEventListener('click', () => {
        this._el('#modal-approach').hidden = true;
        this.syncModalLock();
        if (typeof this.onOpenCatalog === 'function') {
          this.onOpenCatalog(this.partnerLang);
        }
      });
    }
    const appExpBtn = this._el('#btn-approach-export-pdf');
    if (appExpBtn) {
      appExpBtn.addEventListener('click', () => {
        this._el('#modal-approach').hidden = true;
        this.syncModalLock();
        if (typeof this.onOpenExport === 'function') {
          this.onOpenExport();
        }
      });
    }
    this._el('#btn-close-approach').addEventListener('click', () => {
      this._el('#modal-approach').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-approach-go-settings')?.addEventListener('click', () => {
      this._el('#modal-approach').hidden = true;
      this.syncModalLock();
      this.onGoMediaSettings();
    });

    this._el('#select-approach-partner-lang').addEventListener('change', async (e) => {
      const nextLang = e.target.value;
      this.store.setLanguages({ partnerLang: nextLang });
      if (nextLang === 'th' && this.pokedex?.loadThaiNames) {
        this.pokedex.loadThaiNames().then((changed) => {
          if (changed) this.onStateChanged();
        }).catch(() => {});
      }
      this.onStateChanged();
      await this._renderApproachModal();
    });

    this._el('#approach-qr-canvas').addEventListener('click', () => {
      if (this.lastApproachUrl) this.openFullscreenQr(this.lastApproachUrl, DEFAULT_QR_ECC);
    });

    const applyApproachNick = async () => {
      const val = this._el('#input-approach-nick').value.trim();
      if (!val) return;
      this.store.updateProfile({ nickname: val });
      this._el('#input-approach-nick').value = '';
      this.onStateChanged();
      await this._renderApproachModal();
      this.showToast(t('toastSaved', this.hostLang));
    };
    this._el('#btn-approach-nick-apply').addEventListener('click', applyApproachNick);
    this._el('#input-approach-nick').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyApproachNick();
      }
    });

    this._el('#btn-approach-copy').addEventListener('click', async () => {
      if (!this.lastApproachUrl) return;
      await navigator.clipboard?.writeText(this.lastApproachUrl);
      this.showToast(t('toastUrlCopied', this.hostLang));
    });

    this._el('#btn-approach-preview').addEventListener('click', async () => {
      const res = await this._buildCurrentHostQr();
      if (res.blockedNoKv || res.cloudBoardError || !res.url) return;
      this._el('#modal-approach').hidden = true;
      this.onLaunchGuestPreview(res.token, this.partnerLang, res.mediaRef || '', res.catalogRef || '', res.boardRef || '', res.shareId || '');
    });

    // Requests tab top actions
    this._el('#btn-scan-guest').addEventListener('click', () => this.openScanModal());
    this._el('#btn-check-inbox')?.addEventListener('click', () => this.checkHostInbox());
    this._el('#btn-scan-guest-fallback')?.addEventListener('click', () => this.openScanModal());
    this._el('#btn-resume-guest')?.addEventListener('click', () => {
      this.onResumeSavedGuest();
    });
    this._el('#btn-scan-other-host')?.addEventListener('click', () => {
      this.openScanModal({
        mode: 'host-qr',
        lang: this.hostLang,
        fromHost: true,
        onHostQrScanned: async (res) => {
          await this.onLaunchGuestFromHost(res);
        }
      });
    });
    this._el('#btn-preview-guest').addEventListener('click', async () => {
      const res = await this._buildCurrentHostQr();
      if (res.blockedNoKv) {
        this.showToast(t('approachKvGuardDesc', this.hostLang, { total: res.stats?.totalItems || 0, max: this.store.getQrTargetStats().max }));
        return;
      }
      if (res.cloudBoardError || !res.url) {
        if (res.serverShareError) this.showToast(t('approachServerErrDesc', this.hostLang), { duration: 4200 });
        return;
      }
      this.onLaunchGuestPreview(res.token, this.partnerLang, res.mediaRef || '', res.catalogRef || '', res.boardRef || '', res.shareId || '');
    });

    // Scan Modal Controls
    this._el('#btn-close-scan').addEventListener('click', () => this.closeScanModal());
    this._el('#btn-start-host-cam').addEventListener('click', () => this._startCamera());
    this._el('#btn-stop-host-cam').addEventListener('click', () => this._stopCamera());
    this._el('#btn-import-return-paste').addEventListener('click', () => {
      const val = this._el('#input-return-paste').value;
      if (this.scanMode === 'host-qr') {
        this._handleScannedHostQr(val, { fromCamera: false });
      } else {
        this.importReturnPayload(val, { fromCamera: false });
      }
    });

    // Delegated clicks on pinned subtabs
    this._el('#req-detail-header')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-back-guest-list')) {
        this.selectedGuestId = null;
        this.render();
      }
    });

    this._el('#req-detail-footer')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-direct-deal-pair') && this.onDirectDealFromRequest) {
        const ranked = this.store.getRankedGuests();
        const entry = ranked.find((r) => r.guest.guestId === this.selectedGuestId);
        if (!entry) return;
        const availH = (entry.requestedOffers || []).filter((r) => r.available);
        const availG = [
          ...(entry.matchedWants || []).filter((w) => !w.paused && !w.deleted),
          ...(entry.customOffers || [])
        ];
        if (availH.length === 1 && availG.length === 1) {
          this.onDirectDealFromRequest(entry, availH[0].item, availG[0].item);
          this.selectedGuestId = null;
          this.render();
        }
        return;
      }
      if (e.target.closest('#btn-open-trade-board')) {
        const ranked = this.store.getRankedGuests();
        const entry = ranked.find((r) => r.guest.guestId === this.selectedGuestId);
        if (entry) this.onOpenTradeBoard(entry);
      }
    });

    this._el('#req-pinned-subtabs')?.addEventListener('click', (e) => {
      const subTabBtn = e.target.closest('[data-req-subtab]');
      if (!subTabBtn) return;
      this.activeSubTab = subTabBtn.dataset.reqSubtab === 'completed' ? 'completed' : 'pending';
      this.selectedGuestId = null;
      this.render();
    });

    // Delegated clicks inside #list-requests (Parent List <-> Child Detail)
    this._el('#list-requests').addEventListener('click', (e) => {
      const zoomEl = e.target.closest('[data-req-zoom-side]');
      if (zoomEl && this._detailZoomContext) {
        const side = zoomEl.dataset.reqZoomSide;
        const idx = Number(zoomEl.dataset.reqZoomIdx);
        const ctx = this._detailZoomContext;
        const list = side === 'host' ? ctx.hostItems : ctx.guestItems;
        const item = list[idx];
        if (item && !item.isOther) {
          this.openExportCardZoom(item, {
            primaryLang: ctx.primaryLang,
            subLang: ctx.subLang,
            flipped: false,
            title: side === 'host' ? ctx.hostTitle : ctx.guestTitle
          });
        }
        return;
      }
      const tradeBtn = e.target.closest('[data-open-trade]');
      if (tradeBtn) {
        const record = (this.store.getState().completedTrades || []).find(
          (tr) => tr.id === tradeBtn.dataset.openTrade
        );
        if (record && this.onOpenCompletedTrade) this.onOpenCompletedTrade(record);
        return;
      }
      const subTabBtn = e.target.closest('[data-req-subtab]');
      if (subTabBtn) {
        this.activeSubTab = subTabBtn.dataset.reqSubtab === 'completed' ? 'completed' : 'pending';
        this.selectedGuestId = null;
        this.render();
        return;
      }

      const openBtn = e.target.closest('[data-open-guest]');
      if (openBtn) {
        this.newRequestGuestIds.delete(String(openBtn.dataset.openGuest));
        this.selectedGuestId = openBtn.dataset.openGuest;
        this.render();
        return;
      }
      if (e.target.closest('#btn-back-guest-list')) {
        this.selectedGuestId = null;
        this.render();
        return;
      }
      if (e.target.closest('#btn-detail-open-catalog')) {
        const ranked = this.store.getRankedGuests();
        const entry = ranked.find((r) => r.guest.guestId === this.selectedGuestId);
        const reuseId = entry?.guest?.source === 'catalog' ? entry.guest.guestId : null;
        this.onOpenCatalog(entry?.guest?.lang || this.partnerLang, reuseId);
        return;
      }
      if (e.target.closest('#btn-open-trade-board')) {
        const ranked = this.store.getRankedGuests();
        const entry = ranked.find((r) => r.guest.guestId === this.selectedGuestId);
        if (entry) this.onOpenTradeBoard(entry);
        return;
      }
      if (e.target.closest('#btn-save-guest-memo')) {
        const memoEl = this._el('#input-guest-memo');
        if (memoEl && this.selectedGuestId) {
          this.store.updateGuestMemo(this.selectedGuestId, memoEl.value);
          this.showToast(t('toastSaved', this.hostLang));
          this.render();
        }
        return;
      }
      if (e.target.closest('#btn-delete-guest')) {
        if (window.confirm(t('confirmDeleteGuest', this.hostLang))) {
          this.store.deleteGuest(this.selectedGuestId);
          this.selectedGuestId = null;
          this.render();
        }
      }
    });
  }
}
