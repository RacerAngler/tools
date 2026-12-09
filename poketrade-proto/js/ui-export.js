// ==========================================================================
// PokéTrade Board v1.3.0 — Native Canvas 2D & Pure-JS PDF 1.4 Export Engine
// Zero external CDN dependencies — instant, hang-free rendering on iOS/Android.
// Supports 10–80 auto-scaling, A4 Portrait / Landscape (Dynamic Side Split),
// Multi-Page auto-pagination, Host QR snapshot sync, and 1-Page PNG export.
// ==========================================================================

import { t } from './i18n.js';
import { getArtworkUrl, getNormalArtworkUrl, getSpriteUrl } from './pokedex.js';
import {
  DEFAULT_QR_ECC,
  buildHostShareUrl,
  renderQrToCanvas
} from './qr.js';
import { IS_PROTO } from './store.js';
import {
  resolveDisplayForm,
  stripLeadingEmoji
} from './ui-cards.js';

const FONT_UI = "'Space Grotesk', 'Noto Sans JP', 'Noto Sans TC', 'Noto Sans SC', 'Noto Sans KR', 'Noto Sans Thai', -apple-system, BlinkMacSystemFont, sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

const FORM_COLORS = {
  galar: '#9333EA',
  hisui: '#C2410C',
  alola: '#0284C7',
  paldea: '#D97706',
  origin: '#1E3A5F',
  costume: '#E11D48',
  special: '#0F766E'
};

function getFormPillColor(form) {
  const key = String(form || '').toLowerCase();
  return FORM_COLORS[key] || FORM_COLORS.special;
}

function rrectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function truncateText(ctx, text, maxWidth) {
  const str = String(text || '');
  if (!str || maxWidth <= 8) return '';
  if (ctx.measureText(str).width <= maxWidth) return str;
  const ell = '…';
  const ellW = ctx.measureText(ell).width;
  if (ellW >= maxWidth) return '';
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid)).width + ellW <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, Math.max(1, lo)) + ell;
}

function drawPokeballIcon(ctx, cx, cy, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = '#C81E2B';
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(cx - radius, cy, radius * 2, radius);
  ctx.fillStyle = '#14171F';
  ctx.fillRect(cx - radius, cy - radius * 0.14, radius * 2, radius * 0.28);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.5, radius * 0.18);
  ctx.strokeStyle = '#14171F';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.28, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = Math.max(1.2, radius * 0.14);
  ctx.stroke();
  ctx.restore();
}

function drawAttrBadgeCanvas(ctx, type, x, y, size) {
  const s = size / 24;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  const fillCircle = (cx, cy, r, color) => {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };

  if (type === 'shiny') {
    fillCircle(12, 12, 11, '#1E293B');
    const drawStar = (cx, cy, outer, inner, color) => {
      ctx.beginPath();
      ctx.moveTo(cx, cy - outer);
      ctx.lineTo(cx + inner, cy - inner);
      ctx.lineTo(cx + outer, cy);
      ctx.lineTo(cx + inner, cy + inner);
      ctx.lineTo(cx, cy + outer);
      ctx.lineTo(cx - inner, cy + inner);
      ctx.lineTo(cx - outer, cy);
      ctx.lineTo(cx - inner, cy - inner);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    drawStar(13.5, 10.5, 5.3, 1.4, '#FACC15');
    drawStar(8, 16, 2.5, 0.7, '#FDE047');
    drawStar(8.5, 8, 1.8, 0.5, '#FDE047');
  } else if (type === 'bg-location') {
    fillCircle(12, 12, 11, '#0F766E');
    ctx.beginPath();
    ctx.moveTo(12, 5.5);
    ctx.bezierCurveTo(9.2, 5.5, 7, 7.7, 7, 10.5);
    ctx.bezierCurveTo(7, 14.1, 12, 18.8, 12, 18.8);
    ctx.bezierCurveTo(12, 18.8, 17, 14.1, 17, 10.5);
    ctx.bezierCurveTo(17, 7.7, 14.8, 5.5, 12, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    fillCircle(12, 10.4, 2.0, '#0F766E');
  } else if (type === 'bg-special') {
    fillCircle(12, 12, 11, '#4338CA');
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.7;
    ctx.lineCap = 'round';
    const rays = [
      [12, 5.5, 12, 9], [12, 15, 12, 18.5], [5.5, 12, 9, 12], [15, 12, 18.5, 12],
      [7.4, 7.4, 9.8, 9.8], [14.2, 14.2, 16.6, 16.6], [16.6, 7.4, 14.2, 9.8], [9.8, 14.2, 7.4, 16.6]
    ];
    ctx.beginPath();
    for (const r of rays) {
      ctx.moveTo(r[0], r[1]);
      ctx.lineTo(r[2], r[3]);
    }
    ctx.stroke();
    fillCircle(12, 12, 1.7, '#FFFFFF');
  } else if (type === 'legendary') {
    fillCircle(12, 12, 11, '#E06D3B');
    ctx.beginPath();
    ctx.moveTo(7.2, 6.8);
    ctx.lineTo(9.6, 10.2);
    ctx.lineTo(12, 8.4);
    ctx.lineTo(14.4, 10.2);
    ctx.lineTo(16.8, 6.8);
    ctx.lineTo(16.1, 12.2);
    ctx.lineTo(17.6, 13.2);
    ctx.lineTo(15.1, 15.1);
    ctx.lineTo(12, 18.2);
    ctx.lineTo(8.9, 15.1);
    ctx.lineTo(6.4, 13.2);
    ctx.lineTo(7.9, 12.2);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    fillCircle(10.1, 12.2, 1.05, '#E06D3B');
    fillCircle(13.9, 12.2, 1.05, '#E06D3B');
  } else if (type === 'ub') {
    fillCircle(12, 12, 11, '#6D28D9');
    ctx.save();
    ctx.translate(12, 12);
    ctx.rotate((-18 * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, 6.8, 3.2, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
    fillCircle(12, 12, 2.2, '#FFFFFF');
    fillCircle(16.8, 8.2, 1.1, '#E9D5FF');
  } else if (type === 'gmax') {
    fillCircle(12, 12, 11, '#BE185D');
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(8.4, 13.1, 2.6, 0, Math.PI * 2);
    ctx.arc(15.6, 13.1, 2.6, 0, Math.PI * 2);
    ctx.arc(12, 11.4, 4.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(8.4, 12.6, 7.2, 3.1);
    ctx.beginPath();
    ctx.arc(11.8, 12.6, 1.6, 0.2, Math.PI * 1.45);
    ctx.strokeStyle = '#BE185D';
    ctx.lineWidth = 1.45;
    ctx.lineCap = 'round';
    ctx.stroke();
  } else if (type === 'move') {
    fillCircle(12, 12, 11, '#334155');
    ctx.beginPath();
    ctx.moveTo(16.8, 6.8);
    ctx.lineTo(17.2, 7.2);
    ctx.lineTo(11.4, 14.6);
    ctx.lineTo(13.1, 16.3);
    ctx.lineTo(11.9, 17.5);
    ctx.lineTo(9.9, 15.5);
    ctx.lineTo(8.0, 17.4);
    ctx.lineTo(6.6, 16.0);
    ctx.lineTo(8.5, 14.1);
    ctx.lineTo(6.5, 12.1);
    ctx.lineTo(7.7, 10.9);
    ctx.lineTo(9.4, 12.6);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }

  ctx.restore();
}

function getItemAttrList(item, pokedex) {
  if (!item) return [];
  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  const list = [];
  if (item.shiny) list.push('shiny');
  if (item.bg === 'location') list.push('bg-location');
  if (item.bg === 'special') list.push('bg-special');
  if (cls.legendary) list.push('legendary');
  if (cls.ub) list.push('ub');
  if (item.gmax) list.push('gmax');
  if (item.move) list.push('move');
  return list;
}

function fetchImageElement(url, timeoutMs = 3500) {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null);
      return;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      try { ctrl?.abort(); } catch {}
      resolve(null);
    }, timeoutMs);

    fetch(url, { mode: 'cors', cache: 'force-cache', signal: ctrl?.signal })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then((blob) => {
        const objUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          clearTimeout(timer);
          URL.revokeObjectURL(objUrl);
          resolve(img);
        };
        img.onerror = () => {
          clearTimeout(timer);
          URL.revokeObjectURL(objUrl);
          resolve(null);
        };
        img.src = objUrl;
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

async function canvasToJpegBytes(canvas, quality = 0.92) {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
    if (blob) {
      const ab = await blob.arrayBuffer();
      return new Uint8Array(ab);
    }
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildPdfBlobFromJpegs(pages) {
  const chunks = [];
  let pos = 0;
  const offsets = {};
  const enc = new TextEncoder();

  const pushStr = (s) => {
    const b = enc.encode(s);
    chunks.push(b);
    pos += b.length;
  };
  const pushBytes = (u8) => {
    chunks.push(u8);
    pos += u8.length;
  };

  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const n = pages.length;
  const kids = [];
  for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);

  offsets[1] = pos;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = pos;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const pg = pages[i];
    const pObj = 3 + i * 3;
    const imgObj = 4 + i * 3;
    const contObj = 5 + i * 3;
    const ptW = pg.ptW.toFixed(2);
    const ptH = pg.ptH.toFixed(2);
    const contentStream = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(contentStream);

    offsets[pObj] = pos;
    pushStr(
      `${pObj} 0 obj\n` +
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] ` +
      `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> ` +
      `/Contents ${contObj} 0 R >>\nendobj\n`
    );

    offsets[imgObj] = pos;
    pushStr(
      `${imgObj} 0 obj\n` +
      `<< /Type /XObject /Subtype /Image /Width ${pg.pxW} /Height ${pg.pxH} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
      `/Length ${pg.bytes.length} >>\nstream\n`
    );
    pushBytes(pg.bytes);
    pushStr('\nendstream\nendobj\n');

    offsets[contObj] = pos;
    pushStr(`${contObj} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('endstream\nendobj\n');
  }

  const totalObjs = 2 + n * 3 + 1;
  const xrefPos = pos;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr('0000000000 65535 f \r\n');
  for (let id = 1; id < totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \r\n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}

export class ExportUI {
  constructor({ store, pokedex, showToast, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.syncModalLock = syncModalLock || (() => {});

    this.noteStorageKey = window.location.pathname.toLowerCase().includes('-proto')
      ? 'poketrade_proto_export_note_v1'
      : 'poketrade_export_note_v1';
    const savedNote = this._loadSavedNote();

    this.opts = {
      orientation: 'auto',
      fitMode: 'onepage',
      landscapeLayout: 'side',
      listTarget: 'both',
      scope: 'qr',
      langMode: 'dual',
      includeQr: true,
      freeText: savedNote.text,
      freeTextPos: savedNote.pos
    };
    this.isExporting = false;
    this.imageCache = new Map();
    this.lastResult = null;

    this._bindEvents();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  _els(sel) {
    return Array.from(document.querySelectorAll(sel));
  }

  _loadSavedNote() {
    try {
      const raw = window.localStorage.getItem(this.noteStorageKey);
      if (!raw) return { text: '', pos: 'header' };
      const parsed = JSON.parse(raw);
      return {
        text: typeof parsed?.text === 'string' ? parsed.text.slice(0, 80) : '',
        pos: parsed?.pos === 'footer' ? 'footer' : 'header'
      };
    } catch {
      return { text: '', pos: 'header' };
    }
  }

  _saveNote() {
    try {
      window.localStorage.setItem(
        this.noteStorageKey,
        JSON.stringify({
          text: String(this.opts.freeText || '').slice(0, 80),
          pos: this.opts.freeTextPos === 'footer' ? 'footer' : 'header'
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  _resolveOrientation(totalCount) {
    if (this.opts.orientation === 'portrait' || this.opts.orientation === 'landscape') {
      return this.opts.orientation;
    }
    return totalCount >= 32 ? 'landscape' : 'portrait';
  }

  _clearLastResult() {
    this.lastResult = null;
    const box = this._el('#export-ready-box');
    if (box) box.hidden = true;
  }

  open() {
    this._clearLastResult();
    this._renderModal();
    this._el('#modal-export-pdf').hidden = false;
    this.syncModalLock();
  }

  close() {
    if (this.isExporting) return;
    this._clearLastResult();
    this._el('#modal-export-pdf').hidden = true;
    this.syncModalLock();
  }

  _getDisplayLangs() {
    const prefs = this.store.getState().prefs;
    const hLang = prefs.hostLang || 'ja';
    const pLang = prefs.partnerLang || 'en';
    if (this.opts.langMode === 'host') return { primaryLang: hLang, subLang: hLang, hLang, pLang };
    if (this.opts.langMode === 'partner') return { primaryLang: pLang, subLang: pLang, hLang, pLang };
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

  _pickTier(cardW, cardH) {
    if (cardW >= 120 && cardH >= 124) return 'tier-lg';
    if (cardW >= 88 && cardH >= 88) return 'tier-md';
    if (cardW >= 70 && cardH >= 68) return 'tier-sm';
    return 'tier-xs';
  }

  _computeAutoFitLayout(wantsCount, offersCount, { orientation, landscapeLayout, includeQr, freeText, freeTextPos }) {
    const totalCount = wantsCount + offersCount;
    const effOrient =
      orientation === 'portrait' || orientation === 'landscape'
        ? orientation
        : totalCount >= 32
        ? 'landscape'
        : 'portrait';
    const isLand = effOrient === 'landscape';
    const hasNote = Boolean(String(freeText || '').trim());
    const noteInHeader = hasNote && freeTextPos !== 'footer';
    const noteInFooter = hasNote && freeTextPos === 'footer';

    const pageW = isLand ? 1123 : 794;
    const pageH = isLand ? 794 : 1123;
    const padX = isLand ? 20 : 22;
    const padY = isLand ? 18 : 20;

    // Hybrid 5cm QR (189px at 96dpi):
    // - A4 Landscape + QR: Left Sidebar (224px wide), no top header
    // - A4 Portrait + QR: Large Top Header (218px tall)
    const useSidebar = isLand && includeQr;
    const sidebarW = useSidebar ? 224 : 0;
    const sidebarGap = useSidebar ? 14 : 0;
    const headerH = useSidebar
      ? 0
      : includeQr
      ? 218
      : (isLand ? 52 : 58) + (noteInHeader ? 24 : 0);
    const footerH = noteInFooter ? 28 : 18;

    const contentX = padX + sidebarW + sidebarGap;
    const innerW = pageW - padX * 2 - sidebarW - sidebarGap;
    const bodyTop = padY + (headerH > 0 ? headerH + 10 : 0);
    const availH = pageH - bodyTop - padY - footerH - 6;

    const useSide = isLand && landscapeLayout === 'side' && wantsCount > 0 && offersCount > 0;

    if (useSide) {
      const paneGap = 14;
      const secHeadH = 26;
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
          const effH = Math.min(rawCardH, cardW * 1.28);
          const aspect = cardW / Math.max(1, effH);
          const aspectPenalty = aspect > 1.5 ? (aspect - 1.5) * 4000 : 0;
          const ratioPenalty = Math.abs(wCols / totalCols - wantsCount / (wantsCount + offersCount));
          const feasible = rawCardH >= 58 && cardW >= 60;
          const score = (feasible ? 1000000 : 0) + cardW * Math.max(20, effH) - ratioPenalty * 800 - aspectPenalty;

          if (!best || score > best.score) {
            best = {
              mode: 'side',
              effOrient,
              isLand,
              useSidebar,
              sidebarW,
              sidebarGap,
              contentX,
              innerW,
              bodyTop,
              pageW,
              pageH,
              padX,
              padY,
              headerH,
              footerH,
              totalCols,
              wCols,
              oCols,
              rows,
              cardGap,
              paneGap,
              cardW: Math.floor(cardW),
              cardH: Math.floor(Math.max(50, Math.min(rawCardH, cardW * 1.28))),
              score
            };
          }
        }
      }
      best.tier = this._pickTier(best.cardW, best.cardH);
      return best;
    }

    const secCount = (wantsCount > 0 ? 1 : 0) + (offersCount > 0 ? 1 : 0);
    const secHeadTotal = secCount * 26 + (secCount > 1 ? 10 : 0);
    const bodyH = availH - secHeadTotal;
    const minCols = isLand ? 4 : 3;
    const maxCols = isLand ? 11 : 9;
    let best = null;

    for (let cols = minCols; cols <= maxCols; cols++) {
      const cardGap = cols >= 8 ? 4 : cols >= 6 ? 6 : 8;
      const wRows = wantsCount > 0 ? Math.ceil(wantsCount / cols) : 0;
      const oRows = offersCount > 0 ? Math.ceil(offersCount / cols) : 0;
      const rows = Math.max(1, wRows + oRows);
      const cardW = (innerW - (cols - 1) * cardGap) / cols;
      const rawCardH = (bodyH - Math.max(0, rows - 1) * cardGap) / rows;
      const effH = Math.min(rawCardH, cardW * 1.3);
      const aspect = cardW / Math.max(1, effH);
      const aspectPenalty = aspect > 1.45 ? (aspect - 1.45) * 4500 : 0;
      const feasible = rawCardH >= 58 && cardW >= 60;
      const score = (feasible ? 1000000 : 0) + cardW * Math.max(20, effH) - aspectPenalty;

      if (!best || score > best.score) {
        best = {
          mode: 'stack',
          effOrient,
          isLand,
          useSidebar,
          sidebarW,
          sidebarGap,
          contentX,
          innerW,
          bodyTop,
          pageW,
          pageH,
          padX,
          padY,
          headerH,
          footerH,
          cols,
          rows,
          cardGap,
          cardW: Math.floor(cardW),
          cardH: Math.floor(Math.max(50, Math.min(rawCardH, cardW * 1.3))),
          score
        };
      }
    }
    best.tier = this._pickTier(best.cardW, best.cardH);
    return best;
  }

  _computeMultiPagePlan(wants, offers, { orientation, includeQr, freeText, freeTextPos }) {
    const totalCount = wants.length + offers.length;
    const effOrient =
      orientation === 'portrait' || orientation === 'landscape'
        ? orientation
        : totalCount >= 32
        ? 'landscape'
        : 'portrait';
    const isLand = effOrient === 'landscape';
    const hasNote = Boolean(String(freeText || '').trim());
    const noteInHeader = hasNote && freeTextPos !== 'footer';
    const noteInFooter = hasNote && freeTextPos === 'footer';

    const pageW = isLand ? 1123 : 794;
    const pageH = isLand ? 794 : 1123;
    const padX = isLand ? 20 : 22;
    const padY = isLand ? 18 : 20;

    const useSidebar1 = isLand && includeQr;
    const sidebarW = useSidebar1 ? 224 : 0;
    const sidebarGap = useSidebar1 ? 14 : 0;
    const headerH1 = useSidebar1
      ? 0
      : includeQr
      ? 218
      : (isLand ? 52 : 58) + (noteInHeader ? 24 : 0);
    const headerHNext = 34;
    const footerH = noteInFooter ? 28 : 18;
    const cardGap = 8;
    const secHeadH = 26;
    const secGap = 10;

    const fullInnerW = pageW - padX * 2;
    const p1InnerW = fullInnerW - sidebarW - sidebarGap;
    const cols1 = useSidebar1 ? 5 : isLand ? 6 : 4;
    const colsNext = isLand ? 6 : 4;
    const cardW1 = Math.floor((p1InnerW - (cols1 - 1) * cardGap) / cols1);
    const cardWNext = Math.floor((fullInnerW - (colsNext - 1) * cardGap) / colsNext);
    const cardH = isLand ? 152 : 164;

    const pages = [];
    let curPage = {
      isFirst: true,
      useSidebar: useSidebar1,
      contentX: padX + sidebarW + sidebarGap,
      innerW: p1InnerW,
      cols: cols1,
      cardW: cardW1,
      blocks: []
    };
    const p1Top = padY + (headerH1 > 0 ? headerH1 + 10 : 14);
    let remH = pageH - p1Top - padY - footerH - 6;

    const startNextPage = () => {
      if (curPage.blocks.length > 0) pages.push(curPage);
      curPage = {
        isFirst: false,
        useSidebar: false,
        contentX: padX,
        innerW: fullInnerW,
        cols: colsNext,
        cardW: cardWNext,
        blocks: []
      };
      remH = pageH - padY - headerHNext - 10 - padY - footerH - 6;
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
        const takeCount = Math.min(items.length - offset, maxRows * curPage.cols);
        const slice = items.slice(offset, offset + takeCount);
        const usedRows = Math.ceil(slice.length / curPage.cols);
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
      effOrient,
      isLand,
      pageW,
      pageH,
      padX,
      padY,
      sidebarW,
      sidebarGap,
      headerH1,
      headerHNext,
      footerH,
      cols: colsNext,
      cardGap,
      cardH,
      tier: 'tier-lg',
      pages
    };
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
    const noteLbl = this._el('#lbl-export-note');
    if (noteLbl) noteLbl.textContent = t('exportNoteLabel', hLang);
    const noteInput = this._el('#input-export-freeword');
    if (noteInput) {
      noteInput.placeholder = t('exportNotePlaceholder', hLang);
      if (noteInput.value !== (this.opts.freeText || '')) {
        noteInput.value = this.opts.freeText || '';
      }
    }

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
    syncGroup('data-exp-note-pos', this.opts.freeTextPos || 'header');

    const setTxt = (sel, key) => {
      const el = this._el(sel);
      if (el) el.textContent = t(key, hLang);
    };
    setTxt('[data-exp-orient="auto"]', 'exportOrientAuto');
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
    setTxt('[data-exp-note-pos="header"]', 'exportNoteHeader');
    setTxt('[data-exp-note-pos="footer"]', 'exportNoteFooter');

    const effOrient = this._resolveOrientation(total);
    const showLandLayout =
      effOrient === 'landscape' &&
      this.opts.fitMode === 'onepage' &&
      this.opts.listTarget === 'both' &&
      wants.length > 0 &&
      offers.length > 0;
    this._el('#export-land-layout-wrap').hidden = !showLandLayout;

    const summaryEl = this._el('#export-layout-summary');
    if (total === 0) {
      summaryEl.textContent = t('exportEmptyWarn', hLang);
      summaryEl.classList.add('is-warn');
    } else {
      summaryEl.classList.remove('is-warn');
      const orientText = t(
        effOrient === 'landscape' ? 'exportOrientLandscape' : 'exportOrientPortrait',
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

    const readyShareBtn = this._el('#btn-export-ready-share');
    if (readyShareBtn) readyShareBtn.textContent = t('exportReadyShareBtn', hLang);
  }

  _setStatus(msg, show = true) {
    const el = this._el('#export-status-bar');
    if (!el) return;
    el.hidden = !show;
    el.textContent = msg || '';
  }

  async _preloadImages(items, onProgress) {
    const uniqueTargets = [];
    const seen = new Set();
    for (const it of items) {
      const url = getArtworkUrl(it.dex, it.shiny);
      if (!url || seen.has(url) || this.imageCache.has(url)) continue;
      seen.add(url);
      uniqueTargets.push({ dex: it.dex, shiny: Boolean(it.shiny), url });
    }
    if (!uniqueTargets.length) return;

    let done = 0;
    const total = uniqueTargets.length;
    const concurrency = 8;
    let cursor = 0;

    const worker = async () => {
      while (cursor < uniqueTargets.length) {
        const idx = cursor++;
        const target = uniqueTargets[idx];
        let img = await fetchImageElement(target.url, 5500);
        if (!img && target.shiny) {
          const fallbackUrl = getNormalArtworkUrl(target.dex);
          if (fallbackUrl && fallbackUrl !== target.url) {
            img = await fetchImageElement(fallbackUrl, 4500);
          }
        }
        if (!img) {
          const spriteUrl = getSpriteUrl(target.dex, target.shiny) || getSpriteUrl(target.dex, false);
          if (spriteUrl && spriteUrl !== target.url) {
            img = await fetchImageElement(spriteUrl, 4500);
          }
        }
        this.imageCache.set(target.url, img);
        done++;
        if (onProgress) onProgress(done, total);
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, uniqueTargets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
  }

  async _generateHostQrCanvas() {
    if (!this.opts.includeQr) return null;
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
    const qrCanvas = document.createElement('canvas');
    renderQrToCanvas(qrCanvas, res.url, { ecc: DEFAULT_QR_ECC, targetSize: 420, quietModules: 4 });
    // Enforce high-contrast pure black (#000000) on pure white (#FFFFFF) for reliable camera scanning
    const qCtx = qrCanvas.getContext('2d');
    if (qCtx) {
      const imgData = qCtx.getImageData(0, 0, qrCanvas.width, qrCanvas.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
        const val = lum < 140 ? 0 : 255;
        d[i] = val;
        d[i + 1] = val;
        d[i + 2] = val;
        d[i + 3] = 255;
      }
      qCtx.putImageData(imgData, 0, 0);
    }
    return qrCanvas;
  }

  _drawTopPageNumber(ctx, { pageW, padX, y, pageNum, totalPages }) {
    if (totalPages <= 1) return;
    ctx.save();
    ctx.font = `700 10px ${FONT_MONO}`;
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`${pageNum}/${totalPages}`, pageW - padX, y);
    ctx.restore();
  }

  _drawCenteredMessageBox(ctx, { x, y, w, h, text }) {
    const msg = String(text || '').trim();
    if (!msg) return;
    ctx.save();
    rrectPath(ctx, x, y, w, h, 8);
    ctx.fillStyle = '#FFFBEB';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#FCD34D';
    ctx.stroke();

    ctx.font = `700 11px ${FONT_UI}`;
    ctx.fillStyle = '#78350F';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, msg, w - 16), x + w / 2, y + h / 2);
    ctx.restore();
  }

  _drawLeftSidebar(ctx, { x, y, w, h, wantsCount, offersCount, qrCanvas, primaryLang, subLang, freeText, freeTextPos }) {
    const state = this.store.getState();
    const nick = String(state.profile.nickname || '').trim();
    const dateStr = new Date().toISOString().slice(0, 10);
    const wantLabel = t('tabWant', primaryLang);
    const offerLabel = t('tabOffer', primaryLang);

    rrectPath(ctx, x, y + 3, w, h, 12);
    ctx.fillStyle = '#14171F';
    ctx.fill();

    rrectPath(ctx, x, y, w, h, 12);
    ctx.fillStyle = '#F6F4EE';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#14171F';
    ctx.stroke();

    const cx = x + w / 2;
    let curY = y + 20;

    drawPokeballIcon(ctx, cx, curY, 10);
    curY += 20;

    ctx.font = `900 17px ${FONT_UI}`;
    ctx.fillStyle = '#14171F';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PokéTrade Board', cx, curY);
    curY += 22;

    if (nick) {
      ctx.font = `800 12px ${FONT_UI}`;
      const label = truncateText(ctx, nick, w - 34);
      const pw = Math.min(w - 20, ctx.measureText(label).width + 20);
      rrectPath(ctx, cx - pw / 2, curY - 11, pw, 22, 11);
      ctx.fillStyle = '#E0F7F4';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#0F766E';
      ctx.stroke();
      ctx.fillStyle = '#064E3B';
      ctx.fillText(label, cx, curY);
      curY += 22;
    }

    ctx.font = `700 11px ${FONT_MONO}`;
    ctx.fillStyle = '#434A59';
    ctx.fillText(dateStr, cx, curY);
    curY += 16;

    // 5cm x 5cm HOST QR (189px at 96dpi)
    if (qrCanvas) {
      const qrImgSize = 189;
      const padQr = 5;
      const lblH = 12;
      const boxW = qrImgSize + padQr * 2;
      const boxH = qrImgSize + lblH + padQr + 2;
      const bx = cx - boxW / 2;
      const by = curY;

      rrectPath(ctx, bx, by, boxW, boxH, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#14171F';
      ctx.stroke();

      ctx.font = `900 9px ${FONT_MONO}`;
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('HOST QR', cx, by + 2.5);

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bx + padQr, by + lblH + 1, qrImgSize, qrImgSize);
      ctx.drawImage(qrCanvas, bx + padQr, by + lblH + 1, qrImgSize, qrImgSize);
      ctx.restore();

      curY += boxH + 12;
    }

    const msg = freeTextPos !== 'footer' ? String(freeText || '').trim() : '';
    if (msg) {
      this._drawCenteredMessageBox(ctx, { x: x + 10, y: curY, w: w - 20, h: 30, text: msg });
      curY += 40;
    }

    if (qrCanvas) {
      const qrHintLang = subLang !== primaryLang ? subLang : primaryLang;
      const qrHint = t('pdfQrScanHint', qrHintLang);
      const qrHintSub = subLang !== primaryLang ? t('pdfQrScanHint', primaryLang) : '';
      const boxH = qrHintSub && qrHintSub !== qrHint ? 52 : 34;
      rrectPath(ctx, x + 10, curY, w - 20, boxH, 8);
      ctx.fillStyle = '#EFF6FF';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#93C5FD';
      ctx.stroke();

      ctx.font = `700 10.5px ${FONT_UI}`;
      ctx.fillStyle = '#1E40AF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (qrHintSub && qrHintSub !== qrHint) {
        ctx.fillText(truncateText(ctx, qrHint, w - 30), cx, curY + 17);
        ctx.font = `700 9.5px ${FONT_UI}`;
        ctx.fillStyle = '#3B82F6';
        ctx.fillText(truncateText(ctx, qrHintSub, w - 30), cx, curY + 35);
      } else {
        ctx.fillText(truncateText(ctx, qrHint, w - 30), cx, curY + boxH / 2);
      }
    }

    // Counts at bottom of sidebar
    ctx.font = `800 11.5px ${FONT_MONO}`;
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${wantLabel}: ${wantsCount}  /  ${offerLabel}: ${offersCount}`, cx, y + h - 14);
    ctx.textAlign = 'left';
  }

  _drawPageHeader(ctx, { x, y, w, h, isFirst, pageNum, totalPages, wantsCount, offersCount, qrCanvas, isLand, primaryLang, subLang, freeText, freeTextPos }) {
    const state = this.store.getState();
    const nick = String(state.profile.nickname || '').trim();
    const dateStr = new Date().toISOString().slice(0, 10);
    const wantLabel = t('tabWant', primaryLang);
    const offerLabel = t('tabOffer', primaryLang);

    if (!isFirst) {
      rrectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = '#F6F4EE';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#14171F';
      ctx.stroke();

      drawPokeballIcon(ctx, x + 16, y + h / 2, 7.5);
      ctx.font = `900 13px ${FONT_UI}`;
      ctx.fillStyle = '#14171F';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('PokéTrade Board', x + 28, y + h / 2);

      if (nick) {
        const titleW = ctx.measureText('PokéTrade Board').width;
        const px = x + 36 + titleW;
        ctx.font = `800 10px ${FONT_UI}`;
        const nw = Math.min(180, ctx.measureText(nick).width + 16);
        rrectPath(ctx, px, y + h / 2 - 9, nw, 18, 9);
        ctx.fillStyle = '#E0F7F4';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#0F766E';
        ctx.stroke();
        ctx.fillStyle = '#064E3B';
        ctx.fillText(truncateText(ctx, nick, nw - 12), px + 8, y + h / 2);
      }

      if (totalPages > 1) {
        ctx.font = `700 10px ${FONT_MONO}`;
        ctx.fillStyle = '#475569';
        ctx.textAlign = 'right';
        ctx.fillText(`${pageNum}/${totalPages}`, x + w - 12, y + h / 2);
        ctx.textAlign = 'left';
      }
      return;
    }

    rrectPath(ctx, x, y + 3, w, h, 12);
    ctx.fillStyle = '#14171F';
    ctx.fill();

    rrectPath(ctx, x, y, w, h, 12);
    ctx.fillStyle = '#F6F4EE';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#14171F';
    ctx.stroke();

    let rightLimit = x + w - 14;
    if (qrCanvas) {
      // 5cm x 5cm HOST QR (189px at 96dpi)
      const qrImgSize = 189;
      const padQr = 5;
      const lblH = 12;
      const boxW = qrImgSize + padQr * 2;
      const boxH = qrImgSize + lblH + padQr + 2;
      const bx = x + w - boxW - 10;
      const by = y + (h - boxH) / 2;

      rrectPath(ctx, bx, by, boxW, boxH, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#14171F';
      ctx.stroke();

      ctx.font = `900 9px ${FONT_MONO}`;
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('HOST QR', bx + boxW / 2, by + 2.5);
      ctx.textAlign = 'left';

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bx + padQr, by + lblH + 1, qrImgSize, qrImgSize);
      ctx.drawImage(qrCanvas, bx + padQr, by + lblH + 1, qrImgSize, qrImgSize);
      ctx.restore();

      rightLimit = bx - 14;
    }

    const lx = x + 16;
    const textMaxW = Math.max(120, rightLimit - lx);
    const titleY = y + (qrCanvas ? 30 : 22);

    drawPokeballIcon(ctx, lx + 10, titleY, 10.5);

    ctx.font = `900 21px ${FONT_UI}`;
    ctx.fillStyle = '#14171F';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const brandText = 'PokéTrade Board';
    ctx.fillText(brandText, lx + 27, titleY);

    if (nick) {
      const bw = ctx.measureText(brandText).width;
      const pillX = lx + 37 + bw;
      const maxPillW = Math.max(0, rightLimit - pillX);
      if (maxPillW > 46) {
        ctx.font = `800 12px ${FONT_UI}`;
        const label = truncateText(ctx, nick, maxPillW - 20);
        const pw = ctx.measureText(label).width + 18;
        rrectPath(ctx, pillX, titleY - 11, pw, 22, 11);
        ctx.fillStyle = '#E0F7F4';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0F766E';
        ctx.stroke();
        ctx.fillStyle = '#064E3B';
        ctx.fillText(label, pillX + 9, titleY);
      }
    }

    const metaY = titleY + (qrCanvas ? 28 : 22);
    ctx.font = `700 12px ${FONT_MONO}`;
    ctx.fillStyle = '#434A59';
    const metaStr = `${dateStr} · ${wantLabel} ${wantsCount} / ${offerLabel} ${offersCount}`;
    ctx.fillText(truncateText(ctx, metaStr, textMaxW), lx, metaY);

    const msg = freeTextPos !== 'footer' ? String(freeText || '').trim() : '';
    if (msg) {
      const msgY = qrCanvas ? metaY + 22 : metaY + 14;
      this._drawCenteredMessageBox(ctx, { x: lx, y: msgY, w: textMaxW, h: qrCanvas ? 32 : 24, text: msg });
    }

    if (qrCanvas) {
      const qrHintLang = subLang !== primaryLang ? subLang : primaryLang;
      const qrHint = t('pdfQrScanHint', qrHintLang);
      const qrHintSub = subLang !== primaryLang ? t('pdfQrScanHint', primaryLang) : '';
      const hintBoxY = y + h - 54;
      rrectPath(ctx, lx, hintBoxY, textMaxW, 42, 8);
      ctx.fillStyle = '#EFF6FF';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#93C5FD';
      ctx.stroke();

      ctx.font = `700 11px ${FONT_UI}`;
      ctx.fillStyle = '#1E40AF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (qrHintSub && qrHintSub !== qrHint) {
        ctx.fillText(truncateText(ctx, qrHint, textMaxW - 16), lx + 10, hintBoxY + 14);
        ctx.font = `700 10px ${FONT_UI}`;
        ctx.fillStyle = '#3B82F6';
        ctx.fillText(truncateText(ctx, qrHintSub, textMaxW - 16), lx + 10, hintBoxY + 29);
      } else {
        ctx.fillText(truncateText(ctx, qrHint, textMaxW - 16), lx + 10, hintBoxY + 21);
      }
    }

    // Small page number at top right when multi-page
    if (totalPages > 1) {
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(`${pageNum}/${totalPages}`, rightLimit, y + 8);
      ctx.textAlign = 'left';
    }
  }

  _drawSectionHeading(ctx, { x, y, w, kind, count, primaryLang, subLang, isCont = false }) {
    const key = kind === 'want' ? 'tabWant' : 'tabOffer';
    const pText = t(key, primaryLang);
    const sText = subLang && subLang !== primaryLang ? t(key, subLang) : '';
    const title = sText && sText !== pText ? `${pText} / ${sText}` : pText;
    const contText = isCont ? ` (${t('pdfContinued', primaryLang)})` : '';
    const full = `${title} (${count})${contText}`;

    rrectPath(ctx, x, y + 3, 4, 16, 2);
    ctx.fillStyle = kind === 'want' ? '#C81E2B' : '#0F766E';
    ctx.fill();

    ctx.font = `900 14px ${FONT_UI}`;
    ctx.fillStyle = '#14171F';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, full, w - 14), x + 11, y + 11);
  }

  _drawCard(ctx, item, { x, y, w, h, kind, primaryLang, subLang, tier }) {
    const isShiny = Boolean(item.shiny);
    const isMuted = Boolean(item.paused || (kind === 'offer' && (Number(item.qty) || 0) <= 0));

    const cfg =
      tier === 'tier-lg'
        ? { r: 10, pad: 6, bw: 1.5, sh: 2.5, ico: 16, nameP: 12, nameS: 9.5, pill: 9, chip: 8.5, qty: 11 }
        : tier === 'tier-md'
          ? { r: 8, pad: 5, bw: 1.5, sh: 2, ico: 14, nameP: 10.5, nameS: 8.5, pill: 8, chip: 7.5, qty: 10 }
          : tier === 'tier-sm'
            ? { r: 7, pad: 4, bw: 1.25, sh: 1.5, ico: 12, nameP: 9.5, nameS: 7.5, pill: 7.5, chip: 7, qty: 9 }
            : { r: 6, pad: 3, bw: 1.0, sh: 1, ico: 10.5, nameP: 8.5, nameS: 0, pill: 7, chip: 0, qty: 8.5 };

    ctx.save();
    if (isMuted) ctx.globalAlpha = 0.65;

    rrectPath(ctx, x, y + cfg.sh, w, h - cfg.sh, cfg.r);
    ctx.fillStyle = isShiny ? '#B47B00' : '#14171F';
    ctx.fill();

    const cardH = h - cfg.sh;
    rrectPath(ctx, x, y, w, cardH, cfg.r);
    if (isShiny) {
      const grad = ctx.createLinearGradient(x, y, x, y + cardH);
      grad.addColorStop(0, '#FFFBEB');
      grad.addColorStop(1, '#FEF6DA');
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = '#FFFFFF';
    }
    ctx.fill();

    ctx.lineWidth = cfg.bw;
    ctx.strokeStyle = isShiny ? '#B47B00' : '#14171F';
    if (isMuted) ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    const ix = x + cfg.pad;
    const iw = w - cfg.pad * 2;
    const topY = y + cfg.pad;

    let rightEdge = x + w - cfg.pad;
    if (kind === 'offer') {
      const qty = Number(item.qty) || 0;
      const qtyTxt = `×${qty}`;
      ctx.font = `900 ${cfg.qty}px ${FONT_MONO}`;
      ctx.fillStyle = qty <= 0 ? '#C81E2B' : '#14171F';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(qtyTxt, rightEdge, topY + cfg.ico / 2);
      rightEdge -= ctx.measureText(qtyTxt).width + 4;
      ctx.textAlign = 'left';
    } else if (item.paused) {
      const pTxt = t('badgePaused', primaryLang);
      ctx.font = `800 8px ${FONT_UI}`;
      const pw = Math.min(44, ctx.measureText(pTxt).width + 8);
      rrectPath(ctx, rightEdge - pw, topY + 1, pw, 12, 4);
      ctx.fillStyle = '#E2E8F0';
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(ctx, pTxt, pw - 4), rightEdge - pw / 2, topY + 7);
      rightEdge -= pw + 3;
      ctx.textAlign = 'left';
    }

    const attrs = getItemAttrList(item, this.pokedex);
    let ax = ix;
    for (const attr of attrs) {
      if (ax + cfg.ico > rightEdge) break;
      drawAttrBadgeCanvas(ctx, attr, ax, topY, cfg.ico);
      ax += cfg.ico + 2;
    }

    const names = item.name || (this.pokedex ? this.pokedex.getNames(item.dex) : null) || {};
    const pNameBase = names[primaryLang] || names.en || `#${item.dex}`;
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const pName = isUnown ? `${pNameBase} (${item.form})` : pNameBase;
    const sName = names[subLang] || names.en || '';
    const showSub = Boolean(cfg.nameS > 0 && subLang && subLang !== primaryLang && sName && sName !== pNameBase);

    const formP = resolveDisplayForm(item, primaryLang);
    const showFormPill = Boolean(formP && !isUnown);

    const noteText = String(item.note || '').trim();
    const moveLabel = stripLeadingEmoji(t('attrMove', primaryLang)) || t('attrMove', primaryLang);
    let chipText = '';
    if (cfg.chip > 0) {
      if (noteText) chipText = noteText;
      else if (item.move) chipText = moveLabel;
    }

    // Reserve slightly taller name line so katakana/CJK/Latin never clips at descenders
    const namePHeight = Math.ceil(cfg.nameP * 1.26);
    const nameSHeight = showSub ? Math.ceil(cfg.nameS * 1.2) : 0;
    const pillH = showFormPill ? Math.ceil(cfg.pill + 4.5) : 0;
    const footH = namePHeight + nameSHeight + (showFormPill ? pillH + 2 : 0);
    const footTop = y + cardH - cfg.pad - footH;

    const artTop = topY + cfg.ico + 2;
    const artBottom = footTop - 2;
    const artH = artBottom - artTop;
    const artUrl = getArtworkUrl(item.dex, item.shiny);
    const img = this.imageCache.get(artUrl) || null;

    if (artH >= 14) {
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const maxW = iw * 0.94;
        const maxH = artH;
        const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        const dx = x + (w - dw) / 2;
        const dy = artTop + (artH - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
      } else {
        const fbTxt = `#${String(item.dex).padStart(4, '0')}`;
        ctx.font = `800 ${Math.max(8.5, cfg.nameP - 1)}px ${FONT_MONO}`;
        const fbw = Math.min(iw - 4, ctx.measureText(fbTxt).width + 10);
        const fbh = Math.min(artH, 20);
        const fbx = x + (w - fbw) / 2;
        const fby = artTop + (artH - fbh) / 2;
        rrectPath(ctx, fbx, fby, fbw, fbh, 5);
        ctx.fillStyle = '#F1F5F9';
        ctx.fill();
        ctx.fillStyle = '#64748B';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fbTxt, x + w / 2, fby + fbh / 2);
        ctx.textAlign = 'left';
      }

      if (isUnown) {
        ctx.font = `900 8.5px ${FONT_MONO}`;
        const uw = Math.max(14, ctx.measureText(item.form).width + 6);
        rrectPath(ctx, x + w - cfg.pad - uw, artBottom - 13, uw, 13, 3.5);
        ctx.fillStyle = '#14171F';
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.form, x + w - cfg.pad - uw / 2, artBottom - 6.5);
        ctx.textAlign = 'left';
      }
    }

    let curY = footTop;
    if (showFormPill) {
      ctx.font = `800 ${cfg.pill}px ${FONT_UI}`;
      const pillLabel = truncateText(ctx, formP, iw - 10);
      const pw = Math.min(iw, ctx.measureText(pillLabel).width + 10);
      rrectPath(ctx, ix, curY, pw, pillH, pillH / 2);
      ctx.fillStyle = getFormPillColor(item.form);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(pillLabel, ix + 5, curY + pillH / 2 + 0.3);
      curY += pillH + 2;
    }

    // Give primary Pokémon name at least 64% of card width (or full width on narrow/xs cards)
    let chipW = 0;
    let chipLabel = '';
    if (chipText && iw >= 78) {
      ctx.font = `700 ${cfg.chip}px ${FONT_UI}`;
      const maxChipW = iw * 0.34;
      chipLabel = truncateText(ctx, chipText, maxChipW - 6);
      if (chipLabel) {
        chipW = Math.min(maxChipW, ctx.measureText(chipLabel).width + 7);
      }
    }

    const nameMaxW = chipW > 0 ? Math.max(iw * 0.64, iw - chipW - 3) : iw;

    ctx.font = `900 ${cfg.nameP}px ${FONT_UI}`;
    ctx.fillStyle = '#14171F';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(truncateText(ctx, pName, nameMaxW), ix, curY);

    if (showSub) {
      ctx.font = `700 ${cfg.nameS}px ${FONT_UI}`;
      ctx.fillStyle = '#0F766E';
      ctx.fillText(truncateText(ctx, sName, nameMaxW), ix, curY + namePHeight);
    }

    if (chipW > 0 && chipLabel) {
      const chH = Math.ceil(cfg.chip + 4.5);
      const cx = x + w - cfg.pad - chipW;
      const cy = y + cardH - cfg.pad - chH;
      rrectPath(ctx, cx, cy, chipW, chH, 4);
      ctx.fillStyle = 'rgba(100, 116, 139, 0.16)';
      ctx.fill();
      ctx.font = `700 ${cfg.chip}px ${FONT_UI}`;
      ctx.fillStyle = '#334155';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(chipLabel, cx + chipW / 2, cy + chH / 2 + 0.2);
      ctx.textAlign = 'left';
    }

    ctx.restore();
  }

  _drawPageFooter(ctx, { pageW, pageH, padX, padY, freeText, freeTextPos }) {
    const msg = freeTextPos === 'footer' ? String(freeText || '').trim() : '';
    const fy = pageH - padY - (msg ? 22 : 12);
    ctx.beginPath();
    ctx.moveTo(padX, fy);
    ctx.lineTo(pageW - padX, fy);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    if (msg) {
      ctx.font = `700 11px ${FONT_UI}`;
      ctx.fillStyle = '#334155';
      ctx.fillText(truncateText(ctx, msg, pageW - padX * 2 - 16), pageW / 2, fy + 5);
    } else {
      ctx.font = `700 9px ${FONT_MONO}`;
      ctx.fillStyle = '#94A3B8';
      ctx.fillText('PokéTrade Board', pageW / 2, fy + 3);
    }
    ctx.textAlign = 'left';
  }

  _createPageCanvas(pageW, pageH, scale = 2) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(pageW * scale);
    canvas.height = Math.round(pageH * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);
    return { canvas, ctx };
  }

  _renderAllCanvases({ wants, offers, qrCanvas, forceOnePage = false }) {
    const { primaryLang, subLang } = this._getDisplayLangs();
    const effectiveFit = forceOnePage ? 'onepage' : this.opts.fitMode;
    const scale = 2;
    const freeText = this.opts.freeText || '';
    const freeTextPos = this.opts.freeTextPos || 'header';

    if (effectiveFit === 'multipage') {
      const plan = this._computeMultiPagePlan(wants, offers, this.opts);
      const totalPages = plan.pages.length;
      const canvases = [];

      plan.pages.forEach((pg, idx) => {
        const { canvas, ctx } = this._createPageCanvas(plan.pageW, plan.pageH, scale);
        const fullInnerW = plan.pageW - plan.padX * 2;
        const pageNum = idx + 1;

        if (pg.isFirst && pg.useSidebar) {
          this._drawLeftSidebar(ctx, {
            x: plan.padX,
            y: plan.padY,
            w: plan.sidebarW,
            h: plan.pageH - plan.padY * 2 - plan.footerH - 6,
            wantsCount: wants.length,
            offersCount: offers.length,
            qrCanvas,
            primaryLang,
            subLang,
            freeText,
            freeTextPos
          });
          this._drawTopPageNumber(ctx, {
            pageW: plan.pageW,
            padX: plan.padX,
            y: plan.padY - 2,
            pageNum,
            totalPages
          });
        } else {
          const hH = pg.isFirst ? plan.headerH1 : plan.headerHNext;
          this._drawPageHeader(ctx, {
            x: plan.padX,
            y: plan.padY,
            w: fullInnerW,
            h: hH,
            isFirst: pg.isFirst,
            pageNum,
            totalPages,
            wantsCount: wants.length,
            offersCount: offers.length,
            qrCanvas: pg.isFirst ? qrCanvas : null,
            isLand: plan.isLand,
            primaryLang,
            subLang,
            freeText,
            freeTextPos
          });
        }

        let curY = pg.isFirst
          ? (pg.useSidebar ? plan.padY + (totalPages > 1 ? 14 : 0) : plan.padY + plan.headerH1 + 10)
          : plan.padY + plan.headerHNext + 10;

        pg.blocks.forEach((blk, bIdx) => {
          if (bIdx > 0) curY += 10;
          this._drawSectionHeading(ctx, {
            x: pg.contentX,
            y: curY,
            w: pg.innerW,
            kind: blk.kind,
            count: blk.totalInKind,
            primaryLang,
            subLang,
            isCont: blk.isCont
          });
          curY += 26;

          blk.items.forEach((it, i) => {
            const col = i % pg.cols;
            const row = Math.floor(i / pg.cols);
            const cx = pg.contentX + col * (pg.cardW + plan.cardGap);
            const cy = curY + row * (plan.cardH + plan.cardGap);
            this._drawCard(ctx, it, {
              x: cx,
              y: cy,
              w: pg.cardW,
              h: plan.cardH,
              kind: blk.kind,
              primaryLang,
              subLang,
              tier: plan.tier
            });
          });

          const usedRows = Math.ceil(blk.items.length / pg.cols);
          curY += usedRows * plan.cardH + Math.max(0, usedRows - 1) * plan.cardGap;
        });

        this._drawPageFooter(ctx, {
          pageW: plan.pageW,
          pageH: plan.pageH,
          padX: plan.padX,
          padY: plan.padY,
          freeText,
          freeTextPos
        });
        canvases.push(canvas);
      });

      return { canvases, isLand: plan.isLand };
    }

    const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
    const { canvas, ctx } = this._createPageCanvas(layout.pageW, layout.pageH, scale);

    if (layout.useSidebar) {
      this._drawLeftSidebar(ctx, {
        x: layout.padX,
        y: layout.padY,
        w: layout.sidebarW,
        h: layout.pageH - layout.padY * 2 - layout.footerH - 6,
        wantsCount: wants.length,
        offersCount: offers.length,
        qrCanvas,
        primaryLang,
        subLang,
        freeText,
        freeTextPos
      });
    } else {
      this._drawPageHeader(ctx, {
        x: layout.padX,
        y: layout.padY,
        w: layout.pageW - layout.padX * 2,
        h: layout.headerH,
        isFirst: true,
        pageNum: 1,
        totalPages: 1,
        wantsCount: wants.length,
        offersCount: offers.length,
        qrCanvas,
        isLand: layout.isLand,
        primaryLang,
        subLang,
        freeText,
        freeTextPos
      });
    }

    const bodyTop = layout.bodyTop;

    if (layout.mode === 'side') {
      const leftW = layout.wCols * layout.cardW + Math.max(0, layout.wCols - 1) * layout.cardGap;
      const rightX = layout.contentX + leftW + layout.paneGap;
      const rightW = layout.innerW - leftW - layout.paneGap;

      const divX = layout.contentX + leftW + layout.paneGap / 2;
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(divX, bodyTop);
      ctx.lineTo(divX, layout.pageH - layout.padY - layout.footerH - 4);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#CBD5E1';
      ctx.stroke();
      ctx.restore();

      this._drawSectionHeading(ctx, {
        x: layout.contentX,
        y: bodyTop,
        w: leftW,
        kind: 'want',
        count: wants.length,
        primaryLang,
        subLang
      });
      wants.forEach((it, i) => {
        const col = i % layout.wCols;
        const row = Math.floor(i / layout.wCols);
        this._drawCard(ctx, it, {
          x: layout.contentX + col * (layout.cardW + layout.cardGap),
          y: bodyTop + 26 + row * (layout.cardH + layout.cardGap),
          w: layout.cardW,
          h: layout.cardH,
          kind: 'want',
          primaryLang,
          subLang,
          tier: layout.tier
        });
      });

      this._drawSectionHeading(ctx, {
        x: rightX,
        y: bodyTop,
        w: rightW,
        kind: 'offer',
        count: offers.length,
        primaryLang,
        subLang
      });
      offers.forEach((it, i) => {
        const col = i % layout.oCols;
        const row = Math.floor(i / layout.oCols);
        this._drawCard(ctx, it, {
          x: rightX + col * (layout.cardW + layout.cardGap),
          y: bodyTop + 26 + row * (layout.cardH + layout.cardGap),
          w: layout.cardW,
          h: layout.cardH,
          kind: 'offer',
          primaryLang,
          subLang,
          tier: layout.tier
        });
      });
    } else {
      let curY = bodyTop;
      const drawSec = (kind, items) => {
        if (!items.length) return;
        this._drawSectionHeading(ctx, {
          x: layout.contentX,
          y: curY,
          w: layout.innerW,
          kind,
          count: items.length,
          primaryLang,
          subLang
        });
        curY += 26;
        items.forEach((it, i) => {
          const col = i % layout.cols;
          const row = Math.floor(i / layout.cols);
          this._drawCard(ctx, it, {
            x: layout.contentX + col * (layout.cardW + layout.cardGap),
            y: curY + row * (layout.cardH + layout.cardGap),
            w: layout.cardW,
            h: layout.cardH,
            kind,
            primaryLang,
            subLang,
            tier: layout.tier
          });
        });
        const rows = Math.ceil(items.length / layout.cols);
        curY += rows * layout.cardH + Math.max(0, rows - 1) * layout.cardGap + 10;
      };
      drawSec('want', wants);
      drawSec('offer', offers);
    }

    this._drawPageFooter(ctx, {
      pageW: layout.pageW,
      pageH: layout.pageH,
      padX: layout.padX,
      padY: layout.padY,
      freeText,
      freeTextPos
    });

    return { canvases: [canvas], isLand: layout.isLand };
  }

  async _deliverFile(blob, filename, mimeType, { fromFreshTap = false } = {}) {
    const file = typeof File !== 'undefined' ? new File([blob], filename, { type: mimeType }) : null;
    const isTouchDevice = (navigator.maxTouchPoints || 0) > 0;

    if (isTouchDevice && file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file]
        });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
        if (!fromFreshTap) return 'needs-tap';
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6000);
    return 'downloaded';
  }

  _showReadyBox(result, previewCanvas, hLang) {
    this._clearLastResult();
    const previewUrl = previewCanvas.toDataURL('image/jpeg', 0.72);
    this.lastResult = { ...result, previewUrl };

    const box = this._el('#export-ready-box');
    const thumb = this._el('#export-ready-thumb');
    const info = this._el('#export-ready-info');
    const btn = this._el('#btn-export-ready-share');
    if (thumb) thumb.src = previewUrl;
    if (info) {
      const kb = Math.max(1, Math.round(result.blob.size / 1024));
      info.textContent = `${result.filename} (${kb} KB)`;
    }
    if (btn) btn.textContent = t('exportReadyShareBtn', hLang);
    if (box) box.hidden = false;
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

    this._clearLastResult();
    this.isExporting = true;
    this._renderModal();

    try {
      this._setStatus(t('exportStatusImgs', hLang, { done: 0, total: allItems.length }), true);
      await this._preloadImages(allItems, (done, total) => {
        this._setStatus(t('exportStatusImgs', hLang, { done, total }), true);
      });

      this._setStatus(t('exportStatusRender', hLang), true);
      await new Promise((r) => requestAnimationFrame(r));

      const qrCanvas = await this._generateHostQrCanvas();
      const { canvases, isLand } = this._renderAllCanvases({
        wants,
        offers,
        qrCanvas,
        forceOnePage: format === 'png'
      });

      const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const prefix = IS_PROTO ? 'poketrade-proto-list' : 'poketrade-list';

      let blob;
      let filename;
      let mimeType;

      if (format === 'png') {
        blob = await new Promise((res) => canvases[0].toBlob(res, 'image/png'));
        filename = `${prefix}-${dateTag}.png`;
        mimeType = 'image/png';
      } else {
        const ptW = isLand ? 841.89 : 595.28;
        const ptH = isLand ? 595.28 : 841.89;
        const jpegPages = [];
        for (let i = 0; i < canvases.length; i++) {
          if (canvases.length > 1) {
            this._setStatus(t('exportStatusPage', hLang, { cur: i + 1, total: canvases.length }), true);
          }
          const bytes = await canvasToJpegBytes(canvases[i], 0.92);
          jpegPages.push({ bytes, pxW: canvases[i].width, pxH: canvases[i].height, ptW, ptH });
        }
        blob = buildPdfBlobFromJpegs(jpegPages);
        filename = `${prefix}-${dateTag}.pdf`;
        mimeType = 'application/pdf';
      }

      this._showReadyBox({ blob, filename, mimeType }, canvases[0], hLang);
      const outcome = await this._deliverFile(blob, filename, mimeType, { fromFreshTap: false });
      if (outcome === 'needs-tap') {
        this.showToast(t('exportReadyTapHint', hLang));
      } else if (outcome !== 'cancelled') {
        this.showToast(t(format === 'png' ? 'exportSuccessPng' : 'exportSuccessPdf', hLang));
      }
    } catch (err) {
      console.error('Export failed:', err);
      this.showToast(t('exportError', hLang));
    } finally {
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
      let changed = false;
      if (btn.dataset.expOrient) {
        this.opts.orientation = btn.dataset.expOrient;
        changed = true;
      } else if (btn.dataset.expFit) {
        this.opts.fitMode = btn.dataset.expFit;
        changed = true;
      } else if (btn.dataset.expLandLayout) {
        this.opts.landscapeLayout = btn.dataset.expLandLayout;
        changed = true;
      } else if (btn.dataset.expList) {
        this.opts.listTarget = btn.dataset.expList;
        changed = true;
      } else if (btn.dataset.expScope) {
        this.opts.scope = btn.dataset.expScope;
        changed = true;
      } else if (btn.dataset.expLang) {
        this.opts.langMode = btn.dataset.expLang;
        changed = true;
      } else if (btn.dataset.expQr) {
        this.opts.includeQr = btn.dataset.expQr === 'on';
        changed = true;
      } else if (btn.dataset.expNotePos) {
        this.opts.freeTextPos = btn.dataset.expNotePos === 'footer' ? 'footer' : 'header';
        this._saveNote();
        changed = true;
      }
      if (changed) {
        this._clearLastResult();
        this._renderModal();
      }
    });

    this._el('#input-export-freeword')?.addEventListener('input', (e) => {
      this.opts.freeText = String(e.target.value || '').slice(0, 80);
      this._saveNote();
      this._clearLastResult();
    });

    this._el('#btn-run-export-pdf')?.addEventListener('click', () => this.runExport('pdf'));
    this._el('#btn-run-export-png')?.addEventListener('click', () => this.runExport('png'));

    this._el('#btn-export-ready-share')?.addEventListener('click', async () => {
      if (!this.lastResult) return;
      const hLang = this.store.getState().prefs.hostLang || 'ja';
      const { blob, filename, mimeType } = this.lastResult;
      const outcome = await this._deliverFile(blob, filename, mimeType, { fromFreshTap: true });
      if (outcome !== 'cancelled') {
        this.showToast(t(mimeType === 'image/png' ? 'exportSuccessPng' : 'exportSuccessPdf', hLang));
      }
    });
  }
}
