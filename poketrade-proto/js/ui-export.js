// ==========================================================================
// PokéTrade Board v1.3.0 — Host QR PDF & 1-Page PNG Export Engine
// On-demand CDN libs (html2canvas + jsPDF), 10-80 auto-scaling,
// A4 Portrait / Landscape (Dynamic Side-by-Side Col Split) & Auto-Paginate.
// Strictly renders on crisp white paper regardless of app Dark Mode.
// ==========================================================================

import { t } from './i18n.js';
import { getArtworkUrl } from './pokedex.js';
import {
  DEFAULT_QR_ECC,
  buildHostShareUrl,
  renderQrToCanvas
} from './qr.js';
import { IS_PROTO } from './store.js';
import {
  escapeHtml,
  resolveDisplayForm,
  renderAttrIcons,
  stripLeadingEmoji
} from './ui-cards.js';

const HTML2CANVAS_CDN = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
const JSPDF_CDN = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js';

function loadScriptOnce(src, checkGlobal) {
  if (checkGlobal()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-export-lib="${src}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.dataset.exportLib = src;
    const timer = setTimeout(() => reject(new Error(`Timeout loading ${src}`)), 15000);
    s.onload = () => {
      clearTimeout(timer);
      if (checkGlobal()) resolve();
      else reject(new Error(`Library loaded but global missing: ${src}`));
    };
    s.onerror = () => {
      clearTimeout(timer);
      s.remove();
      reject(new Error(`Network error loading ${src}`));
    };
    document.head.appendChild(s);
  });
}

function getFormPillClass(form) {
  switch (String(form || '').toLowerCase()) {
    case 'galar': return 'is-form-galar';
    case 'hisui': return 'is-form-hisui';
    case 'alola': return 'is-form-alola';
    case 'paldea': return 'is-form-paldea';
    case 'origin': return 'is-form-origin';
    case 'costume': return 'is-form-costume';
    default: return 'is-form-special';
  }
}

function fetchImageAsDataUrl(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!url) {
      resolve('');
      return;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      try { ctrl?.abort(); } catch {}
      resolve('');
    }, timeoutMs);

    fetch(url, { mode: 'cors', cache: 'force-cache', signal: ctrl?.signal })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then((blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          clearTimeout(timer);
          resolve(typeof reader.result === 'string' ? reader.result : '');
        };
        reader.onerror = () => {
          clearTimeout(timer);
          resolve('');
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve('');
      });
  });
}

export class ExportUI {
  constructor({ store, pokedex, showToast, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.syncModalLock = syncModalLock || (() => {});

    this.opts = {
      orientation: 'portrait', // 'portrait' | 'landscape'
      fitMode: 'onepage',      // 'onepage' | 'multipage'
      landscapeLayout: 'side', // 'side' | 'stack'
      listTarget: 'both',      // 'both' | 'want' | 'offer'
      scope: 'qr',             // 'qr' | 'all'
      langMode: 'dual',        // 'dual' | 'host' | 'partner'
      includeQr: true
    };
    this.isExporting = false;
    this.imageCache = new Map();

    this._bindEvents();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  _els(sel) {
    return Array.from(document.querySelectorAll(sel));
  }

  open() {
    this._renderModal();
    this._el('#modal-export-pdf').hidden = false;
    this.syncModalLock();
  }

  close() {
    if (this.isExporting) return;
    this._el('#modal-export-pdf').hidden = true;
    this.syncModalLock();
  }

  _getDisplayLangs() {
    const prefs = this.store.getState().prefs;
    const hLang = prefs.hostLang || 'ja';
    const pLang = prefs.partnerLang || 'en';
    if (this.opts.langMode === 'host') {
      return { primaryLang: hLang, subLang: hLang, hLang, pLang };
    }
    if (this.opts.langMode === 'partner') {
      return { primaryLang: pLang, subLang: pLang, hLang, pLang };
    }
    return { primaryLang: hLang, subLang: pLang, hLang, pLang };
  }

  _getTargetItems() {
    const state = this.store.getState();
    const onlyQr = this.opts.scope === 'qr';
    let wants = (state.wants || []).filter((x) => !onlyQr || !x.paused);
    let offers = (state.offers || []).filter(
      (x) => !onlyQr || (!x.paused && (Number(x.qty) || 0) >= 1)
    );
    if (this.opts.listTarget === 'want') offers = [];
    if (this.opts.listTarget === 'offer') wants = [];
    return { wants, offers };
  }

  _computeAutoFitLayout(wantsCount, offersCount, { orientation, landscapeLayout, includeQr }) {
    const isLand = orientation === 'landscape';
    const pageW = isLand ? 1123 : 794;
    const pageH = isLand ? 794 : 1123;
    const padX = isLand ? 22 : 24;
    const padY = isLand ? 18 : 22;
    const headerH = includeQr ? (isLand ? 80 : 94) : (isLand ? 54 : 62);
    const footerH = 20;
    const innerW = pageW - padX * 2;
    const availH = pageH - padY * 2 - headerH - footerH - 12;

    const useSide = isLand && landscapeLayout === 'side' && wantsCount > 0 && offersCount > 0;

    if (useSide) {
      const paneGap = 14;
      const secHeadH = 24;
      const bodyH = availH - secHeadH - 4;
      let best = null;

      for (let totalCols = 4; totalCols <= 12; totalCols++) {
        const cardGap = totalCols >= 10 ? 4 : totalCols >= 8 ? 5 : 7;
        for (let wCols = 1; wCols < totalCols; wCols++) {
          const oCols = totalCols - wCols;
          const wRows = Math.ceil(wantsCount / wCols);
          const oRows = Math.ceil(offersCount / oCols);
          const rows = Math.max(1, wRows, oRows);
          const cardW = (innerW - paneGap - (totalCols - 2) * cardGap) / totalCols;
          const rawCardH = (bodyH - (rows - 1) * cardGap) / rows;
          const ratioPenalty = Math.abs(wCols / totalCols - wantsCount / (wantsCount + offersCount));
          const feasible = rawCardH >= 64 && cardW >= 66;
          const effH = Math.min(rawCardH, cardW * 1.32);
          const area = cardW * Math.max(20, effH);
          const score = (feasible ? 1000000 : 0) + area - ratioPenalty * 800;

          if (!best || score > best.score) {
            best = {
              mode: 'side',
              pageW,
              pageH,
              padX,
              padY,
              headerH,
              totalCols,
              wCols,
              oCols,
              rows,
              cardGap,
              paneGap,
              cardW: Math.floor(cardW),
              cardH: Math.floor(Math.max(54, Math.min(rawCardH, cardW * 1.28))),
              score
            };
          }
        }
      }
      best.tier = this._pickTier(best.cardW, best.cardH);
      return best;
    }

    // Stacked (Portrait or Landscape Stacked or Single List)
    const secCount = (wantsCount > 0 ? 1 : 0) + (offersCount > 0 ? 1 : 0);
    const secHeadTotal = secCount * 26 + (secCount > 1 ? 10 : 0);
    const bodyH = availH - secHeadTotal;
    const minCols = isLand ? 4 : 3;
    const maxCols = isLand ? 12 : 9;
    let best = null;

    for (let cols = minCols; cols <= maxCols; cols++) {
      const cardGap = cols >= 8 ? 4 : cols >= 6 ? 6 : 8;
      const wRows = wantsCount > 0 ? Math.ceil(wantsCount / cols) : 0;
      const oRows = offersCount > 0 ? Math.ceil(offersCount / cols) : 0;
      const rows = Math.max(1, wRows + oRows);
      const cardW = (innerW - (cols - 1) * cardGap) / cols;
      const rawCardH = (bodyH - Math.max(0, rows - 1) * cardGap) / rows;
      const feasible = rawCardH >= 64 && cardW >= 66;
      const effH = Math.min(rawCardH, cardW * 1.32);
      const score = (feasible ? 1000000 : 0) + cardW * Math.max(20, effH);

      if (!best || score > best.score) {
        best = {
          mode: 'stack',
          pageW,
          pageH,
          padX,
          padY,
          headerH,
          cols,
          rows,
          cardGap,
          cardW: Math.floor(cardW),
          cardH: Math.floor(Math.max(54, Math.min(rawCardH, cardW * 1.3))),
          score
        };
      }
    }
    best.tier = this._pickTier(best.cardW, best.cardH);
    return best;
  }

  _computeMultiPagePlan(wants, offers, { orientation, includeQr }) {
    const isLand = orientation === 'landscape';
    const pageW = isLand ? 1123 : 794;
    const pageH = isLand ? 794 : 1123;
    const padX = isLand ? 22 : 24;
    const padY = isLand ? 18 : 22;
    const headerH1 = includeQr ? (isLand ? 80 : 94) : (isLand ? 54 : 62);
    const headerHNext = 34;
    const footerH = 20;
    const cols = isLand ? 6 : 4;
    const cardGap = 8;
    const innerW = pageW - padX * 2;
    const cardW = Math.floor((innerW - (cols - 1) * cardGap) / cols);
    const cardH = isLand ? 156 : 168;
    const secHeadH = 28;
    const secGap = 10;

    const pages = [];
    let curPage = { isFirst: true, blocks: [] };
    let remH = pageH - padY * 2 - headerH1 - footerH - 12;

    const startNextPage = () => {
      if (curPage.blocks.length > 0) pages.push(curPage);
      curPage = { isFirst: false, blocks: [] };
      remH = pageH - padY * 2 - headerHNext - footerH - 12;
    };

    const appendSection = (kind, items) => {
      if (!items.length) return;
      let offset = 0;
      let isCont = false;
      while (offset < items.length) {
        const extraGap = curPage.blocks.length > 0 ? secGap : 0;
        const neededMin = extraGap + secHeadH + cardH;
        if (remH < neededMin && curPage.blocks.length > 0) {
          startNextPage();
        }
        const availForRows = remH - (curPage.blocks.length > 0 ? secGap : 0) - secHeadH;
        const maxRows = Math.max(1, Math.floor((availForRows + cardGap) / (cardH + cardGap)));
        const takeCount = Math.min(items.length - offset, maxRows * cols);
        const slice = items.slice(offset, offset + takeCount);
        const usedRows = Math.ceil(slice.length / cols);
        const usedH = (curPage.blocks.length > 0 ? secGap : 0) + secHeadH + usedRows * cardH + Math.max(0, usedRows - 1) * cardGap;

        curPage.blocks.push({ kind, items: slice, totalInKind: items.length, isCont });
        remH -= usedH;
        offset += takeCount;
        isCont = true;
        if (offset < items.length) {
          startNextPage();
        }
      }
    };

    appendSection('want', wants);
    appendSection('offer', offers);
    if (curPage.blocks.length > 0 || pages.length === 0) pages.push(curPage);

    return {
      mode: 'multipage',
      pageW,
      pageH,
      padX,
      padY,
      headerH1,
      headerHNext,
      cols,
      cardGap,
      cardW,
      cardH,
      tier: 'tier-lg',
      pages
    };
  }

  _pickTier(cardW, cardH) {
    if (cardW >= 124 && cardH >= 132) return 'tier-lg';
    if (cardW >= 92 && cardH >= 98) return 'tier-md';
    if (cardW >= 74 && cardH >= 74) return 'tier-sm';
    return 'tier-xs';
  }

  _renderModal() {
    const hLang = this.store.getState().prefs.hostLang || 'ja';
    const { wants, offers } = this._getTargetItems();
    const total = wants.length + offers.length;

    this._el('#export-modal-title').textContent = t('exportModalTitle', hLang);
    this._el('#lbl-export-orient').textContent = t('exportOrientLabel', hLang);
    this._el('#lbl-export-fit').textContent = t('exportFitLabel', hLang);
    this._el('#lbl-export-land-layout').textContent = t('exportLandLayoutLabel', hLang);
    this._el('#lbl-export-list').textContent = t('exportListLabel', hLang);
    this._el('#lbl-export-scope').textContent = t('exportScopeLabel', hLang);
    this._el('#lbl-export-lang').textContent = t('exportLangLabel', hLang);
    this._el('#lbl-export-qr').textContent = t('exportQrLabel', hLang);

    // Sync option buttons
    const syncGroup = (attr, val) => {
      this._els(`[${attr}]`).forEach((btn) => {
        const active = btn.getAttribute(attr) === String(val);
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    };
    syncGroup('data-exp-orient', this.opts.orientation);
    syncGroup('data-exp-fit', this.opts.fitMode);
    syncGroup('data-exp-land-layout', this.opts.landscapeLayout);
    syncGroup('data-exp-list', this.opts.listTarget);
    syncGroup('data-exp-scope', this.opts.scope);
    syncGroup('data-exp-lang', this.opts.langMode);
    syncGroup('data-exp-qr', this.opts.includeQr ? 'on' : 'off');

    // Labels for each button
    const setTxt = (sel, key) => {
      const el = this._el(sel);
      if (el) el.textContent = t(key, hLang);
    };
    setTxt('[data-exp-orient="portrait"]', 'exportOrientPortrait');
    setTxt('[data-exp-orient="landscape"]', 'exportOrientLandscape');
    setTxt('[data-exp-fit="onepage"]', 'exportFitOnePage');
    setTxt('[data-exp-fit="multipage"]', 'exportFitMultiPage');
    setTxt('[data-exp-land-layout="side"]', 'exportLandSide');
    setTxt('[data-exp-land-layout="stack"]', 'exportLandStack');
    setTxt('[data-exp-list="both"]', 'exportListBoth');
    setTxt('[data-exp-list="want"]', 'exportListWant');
    setTxt('[data-exp-list="offer"]', 'exportListOffer');
    setTxt('[data-exp-scope="qr"]', 'exportScopeQr');
    setTxt('[data-exp-scope="all"]', 'exportScopeAll');
    setTxt('[data-exp-lang="dual"]', 'exportLangDual');
    setTxt('[data-exp-lang="host"]', 'exportLangHost');
    setTxt('[data-exp-lang="partner"]', 'exportLangPartner');
    setTxt('[data-exp-qr="on"]', 'exportQrOn');
    setTxt('[data-exp-qr="off"]', 'exportQrOff');

    // Show Landscape Side/Stack toggle only when Landscape + OnePage + Both + both have items
    const showLandLayout =
      this.opts.orientation === 'landscape' &&
      this.opts.fitMode === 'onepage' &&
      this.opts.listTarget === 'both' &&
      wants.length > 0 &&
      offers.length > 0;
    this._el('#export-land-layout-wrap').hidden = !showLandLayout;

    // Live Layout Summary Preview
    const summaryEl = this._el('#export-layout-summary');
    if (total === 0) {
      summaryEl.textContent = t('exportEmptyWarn', hLang);
      summaryEl.classList.add('is-warn');
    } else {
      summaryEl.classList.remove('is-warn');
      const orientText = t(
        this.opts.orientation === 'landscape' ? 'exportOrientLandscape' : 'exportOrientPortrait',
        hLang
      );
      let detail = '';
      if (this.opts.fitMode === 'multipage') {
        const plan = this._computeMultiPagePlan(wants, offers, this.opts);
        detail = t('exportSummaryMulti', hLang, {
          total,
          w: wants.length,
          o: offers.length,
          orient: orientText,
          cols: plan.cols,
          pages: plan.pages.length
        });
      } else {
        const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
        if (layout.mode === 'side') {
          detail = t('exportSummarySide', hLang, {
            total,
            w: wants.length,
            o: offers.length,
            orient: orientText,
            wCols: layout.wCols,
            oCols: layout.oCols
          });
        } else {
          detail = t('exportSummaryOnePage', hLang, {
            total,
            w: wants.length,
            o: offers.length,
            orient: orientText,
            cols: layout.cols
          });
        }
      }
      summaryEl.textContent = detail;
    }

    const btnPdf = this._el('#btn-run-export-pdf');
    const btnPng = this._el('#btn-run-export-png');
    btnPdf.textContent = t('exportBtnPdf', hLang);
    btnPng.textContent = t('exportBtnPng', hLang);
    btnPdf.disabled = this.isExporting || total === 0;
    btnPng.disabled = this.isExporting || total === 0;
    this._el('#export-modal-tip').textContent = t('exportModalTip', hLang);
  }

  _setStatus(msg, show = true) {
    const el = this._el('#export-status-bar');
    if (!el) return;
    el.hidden = !show;
    el.textContent = msg || '';
  }

  async _preloadImages(items, onProgress) {
    const urls = Array.from(
      new Set(
        items
          .map((it) => getArtworkUrl(it.dex, it.shiny))
          .filter((u) => u && !this.imageCache.has(u))
      )
    );
    if (!urls.length) return;

    let done = 0;
    const total = urls.length;
    const concurrency = 8;
    let cursor = 0;

    const worker = async () => {
      while (cursor < urls.length) {
        const idx = cursor++;
        const url = urls[idx];
        const dataUrl = await fetchImageAsDataUrl(url, 4000);
        this.imageCache.set(url, dataUrl);
        done++;
        if (onProgress) onProgress(done, total);
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, urls.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  }

  async _generateHostQrDataUrl() {
    if (!this.opts.includeQr) return '';
    const state = this.store.getState();
    const { hostUid, snapId, activeWants, activeOffers } = this.store.saveQrSnapshot();
    const baseUrl = window.location.origin + window.location.pathname;
    const res = await buildHostShareUrl({
      baseUrl,
      hostUid,
      snapId,
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang,
      partnerLang: state.prefs.partnerLang,
      wants: activeWants,
      offers: activeOffers
    });
    const canvas = document.createElement('canvas');
    renderQrToCanvas(canvas, res.url, { ecc: DEFAULT_QR_ECC, targetSize: 240 });
    return canvas.toDataURL('image/png');
  }

  _renderPdfCard(item, { kind, primaryLang, subLang, tier, cardH }) {
    const names = item.name || (this.pokedex ? this.pokedex.getNames(item.dex) : null) || {};
    const pName = names[primaryLang] || names.en || `#${item.dex}`;
    const sName = names[subLang] || names.en || '';
    const showSub = subLang && subLang !== primaryLang && sName && sName !== pName && tier !== 'tier-xs';

    const formP = resolveDisplayForm(item, primaryLang);
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const formPillHtml =
      formP && !isUnown
        ? `<span class="pdf-form-pill ${getFormPillClass(item.form)}">${escapeHtml(formP)}</span>`
        : '';

    const artUrl = getArtworkUrl(item.dex, item.shiny);
    const cachedSrc = this.imageCache.get(artUrl) || '';
    const artHtml = cachedSrc
      ? `<img class="pdf-card-art" src="${cachedSrc}" alt="${escapeHtml(pName)}">`
      : `<span class="pdf-art-fallback mono">#${String(item.dex).padStart(4, '0')}</span>`;

    const svgSize = tier === 'tier-xs' ? 'pdf-svg-xs' : tier === 'tier-sm' ? 'pdf-svg-sm' : 'pdf-svg-md';
    const iconsHtml = renderAttrIcons(item, this.pokedex, { showNoteIcon: false, sizeClass: svgSize });

    let topRightHtml = '';
    if (kind === 'offer') {
      const qty = Number(item.qty) || 0;
      topRightHtml = `<span class="pdf-qty-tag mono ${qty <= 0 ? 'is-zero' : ''}">×${qty}</span>`;
    } else if (item.paused) {
      topRightHtml = `<span class="pdf-paused-tag">${escapeHtml(t('badgePaused', primaryLang))}</span>`;
    }

    const noteText = String(item.note || '').trim();
    const moveLabel = stripLeadingEmoji(t('attrMove', primaryLang)) || t('attrMove', primaryLang);
    let chipText = '';
    if (tier !== 'tier-xs') {
      if (noteText) chipText = noteText;
      else if (item.move) chipText = moveLabel;
    }

    const cardClasses = [
      'pdf-card',
      tier,
      item.shiny ? 'is-shiny' : '',
      item.paused || (kind === 'offer' && (Number(item.qty) || 0) <= 0) ? 'is-muted' : ''
    ]
      .filter(Boolean)
      .join(' ');

    return `
      <div class="${cardClasses}" style="height:${cardH}px;">
        <div class="pdf-card-top">
          <div class="pdf-card-icons">${iconsHtml}</div>
          ${topRightHtml}
        </div>
        <div class="pdf-card-art-wrap">
          ${artHtml}
          ${isUnown ? `<span class="pdf-unown-badge mono">${escapeHtml(item.form)}</span>` : ''}
        </div>
        <div class="pdf-card-foot">
          ${formPillHtml}
          <div class="pdf-card-name-row">
            <div class="pdf-card-names">
              <div class="pdf-card-name-p">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</div>
              ${showSub ? `<div class="pdf-card-name-s">${escapeHtml(sName)}</div>` : ''}
            </div>
            ${chipText ? `<span class="pdf-memo-chip">${escapeHtml(chipText)}</span>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  _renderPageHeader({ isFirst, pageNum, totalPages, wantsCount, offersCount, qrDataUrl, isLand, primaryLang, subLang }) {
    const state = this.store.getState();
    const nick = String(state.profile.nickname || '').trim();
    const dateStr = new Date().toISOString().slice(0, 10);
    const wantLabel = t('pdfWantShort', primaryLang);
    const offerLabel = t('pdfOfferShort', primaryLang);

    if (!isFirst) {
      return `
        <div class="pdf-header-mini">
          <div class="pdf-header-mini-left">
            <span class="pdf-pokeball-mini"></span>
            <strong>PokéTrade Board</strong>
            ${nick ? `<span class="pdf-nick-pill pdf-nick-pill-sm">${escapeHtml(nick)}</span>` : ''}
          </div>
          <div class="pdf-header-mini-right mono">${dateStr} · ${pageNum} / ${totalPages}</div>
        </div>
      `;
    }

    const qrHintLang = subLang !== primaryLang ? subLang : primaryLang;
    const qrHint = qrDataUrl ? t('pdfQrScanHint', qrHintLang) : '';
    const qrHintSub = qrDataUrl && subLang !== primaryLang ? t('pdfQrScanHint', primaryLang) : '';

    return `
      <div class="pdf-header ${isLand ? 'is-land' : ''} ${qrDataUrl ? 'has-qr' : ''}">
        <div class="pdf-header-left">
          <div class="pdf-brand-row">
            <span class="pdf-pokeball"></span>
            <span class="pdf-brand-title">PokéTrade Board</span>
            ${nick ? `<span class="pdf-nick-pill">${escapeHtml(nick)}</span>` : ''}
          </div>
          <div class="pdf-meta-line mono">
            ${dateStr} · ${escapeHtml(wantLabel)} ${wantsCount} / ${escapeHtml(offerLabel)} ${offersCount}
          </div>
          ${qrHint ? `<div class="pdf-qr-hint">${escapeHtml(qrHint)}${qrHintSub && qrHintSub !== qrHint ? ` / ${escapeHtml(qrHintSub)}` : ''}</div>` : ''}
        </div>
        ${
          qrDataUrl
            ? `
          <div class="pdf-qr-box">
            <div class="pdf-qr-label mono">HOST QR</div>
            <img class="pdf-qr-img" src="${qrDataUrl}" alt="HOST QR">
          </div>
        `
            : ''
        }
      </div>
    `;
  }

  _renderSectionHeading(kind, count, primaryLang, subLang, isCont = false) {
    const key = kind === 'want' ? 'tabWant' : 'tabOffer';
    const pText = t(key, primaryLang);
    const sText = subLang && subLang !== primaryLang ? t(key, subLang) : '';
    const title = sText && sText !== pText ? `${pText} / ${sText}` : pText;
    const contText = isCont ? ` (${t('pdfContinued', primaryLang)})` : '';
    return `
      <div class="pdf-sec-head ${kind === 'want' ? 'is-want' : 'is-offer'}">
        <span class="pdf-sec-bar"></span>
        <span class="pdf-sec-title">${escapeHtml(title)} (${count})${escapeHtml(contText)}</span>
      </div>
    `;
  }

  _buildPagesDom({ wants, offers, qrDataUrl, forceOnePage = false }) {
    const { primaryLang, subLang } = this._getDisplayLangs();
    const effectiveFit = forceOnePage ? 'onepage' : this.opts.fitMode;
    const isLand = this.opts.orientation === 'landscape';

    const sandbox = this._el('#pdf-render-sandbox');
    sandbox.innerHTML = '';

    if (effectiveFit === 'multipage') {
      const plan = this._computeMultiPagePlan(wants, offers, this.opts);
      const totalPages = plan.pages.length;

      plan.pages.forEach((pg, idx) => {
        const pageEl = document.createElement('div');
        pageEl.className = `pdf-page ${isLand ? 'is-landscape' : 'is-portrait'}`;
        pageEl.style.width = `${plan.pageW}px`;
        pageEl.style.height = `${plan.pageH}px`;
        pageEl.style.padding = `${plan.padY}px ${plan.padX}px`;

        const blocksHtml = pg.blocks
          .map((blk) => {
            const cardsHtml = blk.items
              .map((it) =>
                this._renderPdfCard(it, {
                  kind: blk.kind,
                  primaryLang,
                  subLang,
                  tier: plan.tier,
                  cardH: plan.cardH
                })
              )
              .join('');
            return `
              <div class="pdf-sec-block">
                ${this._renderSectionHeading(blk.kind, blk.totalInKind, primaryLang, subLang, blk.isCont)}
                <div class="pdf-grid" style="grid-template-columns:repeat(${plan.cols}, minmax(0, 1fr));gap:${plan.cardGap}px;">
                  ${cardsHtml}
                </div>
              </div>
            `;
          })
          .join('');

        pageEl.innerHTML = `
          ${this._renderPageHeader({
            isFirst: pg.isFirst,
            pageNum: idx + 1,
            totalPages,
            wantsCount: wants.length,
            offersCount: offers.length,
            qrDataUrl: pg.isFirst ? qrDataUrl : '',
            isLand,
            primaryLang,
            subLang
          })}
          <div class="pdf-body">${blocksHtml}</div>
          <div class="pdf-footer mono">PokéTrade Board · Page ${idx + 1} / ${totalPages}</div>
        `;
        sandbox.appendChild(pageEl);
      });

      return { pageEls: Array.from(sandbox.children), pageW: plan.pageW, pageH: plan.pageH, isLand };
    }

    // 1-Page Auto-Fit (Portrait or Landscape Side-by-Side / Stacked)
    const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
    const pageEl = document.createElement('div');
    pageEl.className = `pdf-page ${isLand ? 'is-landscape' : 'is-portrait'}`;
    pageEl.style.width = `${layout.pageW}px`;
    pageEl.style.height = `${layout.pageH}px`;
    pageEl.style.padding = `${layout.padY}px ${layout.padX}px`;

    let bodyHtml = '';
    if (layout.mode === 'side') {
      const wantCards = wants
        .map((it) =>
          this._renderPdfCard(it, {
            kind: 'want',
            primaryLang,
            subLang,
            tier: layout.tier,
            cardH: layout.cardH
          })
        )
        .join('');
      const offerCards = offers
        .map((it) =>
          this._renderPdfCard(it, {
            kind: 'offer',
            primaryLang,
            subLang,
            tier: layout.tier,
            cardH: layout.cardH
          })
        )
        .join('');
      bodyHtml = `
        <div class="pdf-side-split" style="grid-template-columns:minmax(0, ${layout.wCols}fr) minmax(0, ${layout.oCols}fr);gap:${layout.paneGap}px;">
          <div class="pdf-side-pane is-want-pane">
            ${this._renderSectionHeading('want', wants.length, primaryLang, subLang, false)}
            <div class="pdf-grid" style="grid-template-columns:repeat(${layout.wCols}, minmax(0, 1fr));gap:${layout.cardGap}px;">
              ${wantCards}
            </div>
          </div>
          <div class="pdf-side-pane is-offer-pane">
            ${this._renderSectionHeading('offer', offers.length, primaryLang, subLang, false)}
            <div class="pdf-grid" style="grid-template-columns:repeat(${layout.oCols}, minmax(0, 1fr));gap:${layout.cardGap}px;">
              ${offerCards}
            </div>
          </div>
        </div>
      `;
    } else {
      const blocks = [];
      if (wants.length > 0) {
        const wantCards = wants
          .map((it) =>
            this._renderPdfCard(it, {
              kind: 'want',
              primaryLang,
              subLang,
              tier: layout.tier,
              cardH: layout.cardH
            })
          )
          .join('');
        blocks.push(`
          <div class="pdf-sec-block">
            ${this._renderSectionHeading('want', wants.length, primaryLang, subLang, false)}
            <div class="pdf-grid" style="grid-template-columns:repeat(${layout.cols}, minmax(0, 1fr));gap:${layout.cardGap}px;">
              ${wantCards}
            </div>
          </div>
        `);
      }
      if (offers.length > 0) {
        const offerCards = offers
          .map((it) =>
            this._renderPdfCard(it, {
              kind: 'offer',
              primaryLang,
              subLang,
              tier: layout.tier,
              cardH: layout.cardH
            })
          )
          .join('');
        blocks.push(`
          <div class="pdf-sec-block">
            ${this._renderSectionHeading('offer', offers.length, primaryLang, subLang, false)}
            <div class="pdf-grid" style="grid-template-columns:repeat(${layout.cols}, minmax(0, 1fr));gap:${layout.cardGap}px;">
              ${offerCards}
            </div>
          </div>
        `);
      }
      bodyHtml = blocks.join('');
    }

    pageEl.innerHTML = `
      ${this._renderPageHeader({
        isFirst: true,
        pageNum: 1,
        totalPages: 1,
        wantsCount: wants.length,
        offersCount: offers.length,
        qrDataUrl,
        isLand,
        primaryLang,
        subLang
      })}
      <div class="pdf-body">${bodyHtml}</div>
      <div class="pdf-footer mono">PokéTrade Board · Page 1 / 1</div>
    `;
    sandbox.appendChild(pageEl);

    return { pageEls: [pageEl], pageW: layout.pageW, pageH: layout.pageH, isLand };
  }

  async _deliverFile(blob, filename, mimeType) {
    const file = typeof File !== 'undefined' ? new File([blob], filename, { type: mimeType }) : null;
    const isTouchDevice = (navigator.maxTouchPoints || 0) > 0;
    if (isTouchDevice && file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'PokéTrade Board'
        });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'downloaded';
  }

  async runExport(format = 'pdf') {
    if (this.isExporting) return;
    const hLang = this.store.getState().prefs.hostLang || 'ja';
    const { wants, offers } = this._getTargetItems();
    const allItems = [...wants, ...offers];
    if (!allItems.length) {
      this.showToast(t('exportEmptyWarn', hLang));
      return;
    }

    this.isExporting = true;
    this._renderModal();

    try {
      this._setStatus(t('exportStatusLibs', hLang), true);
      await loadScriptOnce(HTML2CANVAS_CDN, () => typeof window.html2canvas === 'function');
      if (format === 'pdf') {
        await loadScriptOnce(JSPDF_CDN, () => Boolean(window.jspdf && window.jspdf.jsPDF));
      }

      this._setStatus(t('exportStatusImgs', hLang, { done: 0, total: allItems.length }), true);
      await this._preloadImages(allItems, (done, total) => {
        this._setStatus(t('exportStatusImgs', hLang, { done, total }), true);
      });

      this._setStatus(t('exportStatusRender', hLang), true);
      const qrDataUrl = await this._generateHostQrDataUrl();
      const { pageEls, pageW, pageH, isLand } = this._buildPagesDom({
        wants,
        offers,
        qrDataUrl,
        forceOnePage: format === 'png'
      });

      // Allow DOM layout & dataURL images to settle
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const canvases = [];
      for (let i = 0; i < pageEls.length; i++) {
        if (pageEls.length > 1) {
          this._setStatus(t('exportStatusPage', hLang, { cur: i + 1, total: pageEls.length }), true);
        }
        const canvas = await window.html2canvas(pageEls[i], {
          scale: 2,
          backgroundColor: '#FFFFFF',
          useCORS: true,
          allowTaint: false,
          logging: false,
          width: pageW,
          height: pageH,
          windowWidth: pageW,
          windowHeight: pageH,
          scrollX: 0,
          scrollY: 0
        });
        canvases.push(canvas);
      }

      const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const prefix = IS_PROTO ? 'poketrade-proto-list' : 'poketrade-list';

      if (format === 'png') {
        const blob = await new Promise((res) => canvases[0].toBlob(res, 'image/png'));
        const outcome = await this._deliverFile(blob, `${prefix}-${dateTag}.png`, 'image/png');
        if (outcome !== 'cancelled') {
          this.showToast(t('exportSuccessPng', hLang));
        }
      } else {
        const JsPdfCtor = window.jspdf.jsPDF;
        const doc = new JsPdfCtor({
          orientation: isLand ? 'landscape' : 'portrait',
          unit: 'mm',
          format: 'a4',
          compress: true
        });
        const mmW = isLand ? 297 : 210;
        const mmH = isLand ? 210 : 297;
        canvases.forEach((cv, idx) => {
          if (idx > 0) doc.addPage('a4', isLand ? 'landscape' : 'portrait');
          const imgData = cv.toDataURL('image/jpeg', 0.94);
          doc.addImage(imgData, 'JPEG', 0, 0, mmW, mmH, undefined, 'FAST');
        });
        const pdfBlob = doc.output('blob');
        const outcome = await this._deliverFile(pdfBlob, `${prefix}-${dateTag}.pdf`, 'application/pdf');
        if (outcome !== 'cancelled') {
          this.showToast(t('exportSuccessPdf', hLang));
        }
      }
    } catch (err) {
      console.error('Export failed:', err);
      this.showToast(t('exportError', hLang));
    } finally {
      const sandbox = this._el('#pdf-render-sandbox');
      if (sandbox) sandbox.innerHTML = '';
      this.isExporting = false;
      this._setStatus('', false);
      this._renderModal();
    }
  }

  _bindEvents() {
    this._el('#btn-close-export-pdf')?.addEventListener('click', () => this.close());

    this._el('#modal-export-pdf')?.addEventListener('click', (e) => {
      if (this.isExporting) return;
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.expOrient) {
        this.opts.orientation = btn.dataset.expOrient;
        this._renderModal();
      } else if (btn.dataset.expFit) {
        this.opts.fitMode = btn.dataset.expFit;
        this._renderModal();
      } else if (btn.dataset.expLandLayout) {
        this.opts.landscapeLayout = btn.dataset.expLandLayout;
        this._renderModal();
      } else if (btn.dataset.expList) {
        this.opts.listTarget = btn.dataset.expList;
        this._renderModal();
      } else if (btn.dataset.expScope) {
        this.opts.scope = btn.dataset.expScope;
        this._renderModal();
      } else if (btn.dataset.expLang) {
        this.opts.langMode = btn.dataset.expLang;
        this._renderModal();
      } else if (btn.dataset.expQr) {
        this.opts.includeQr = btn.dataset.expQr === 'on';
        this._renderModal();
      }
    });

    this._el('#btn-run-export-pdf')?.addEventListener('click', () => this.runExport('pdf'));
    this._el('#btn-run-export-png')?.addEventListener('click', () => this.runExport('png'));
  }
}
