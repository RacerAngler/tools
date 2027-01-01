// ==========================================================================
// PokéTrade Board v1.3.0 — Native Canvas 2D & Pure-JS PDF 1.4 Export Engine
// Zero external CDN dependencies — instant, hang-free rendering on iOS/Android.
// Supports 10–80 auto-scaling, A4 Portrait / Landscape (Dynamic Side Split),
// Multi-Page auto-pagination, Host QR snapshot sync, and 1-Page PNG export.
// ==========================================================================

import { SUPPORTED_LANGS, t } from './i18n.js';
import { getArtworkUrl, getNormalArtworkUrl, getSpriteUrl, sortPokemonItems } from './pokedex.js';
import { shouldUseSilhouette } from './display-images.js';
import { resolveCustomImage, resolveBgImage, resolveBgLabel } from './store.js';
import {
  DEFAULT_QR_ECC,
  encodeHostPayload,
  buildHostShareUrl,
  renderQrToCanvas
} from './qr.js';
import { uploadMediaBundle, buildCompressedMediaBundle, normalizeWorkerBaseUrl, publishCloudBoard, ensureBoardInbox } from './media-sync.js';
import { isServerLoggedIn, ensureServerShare } from './server-sync.js';
import { resolveCatalogManifestBaseUrl, buildCatalogQrRef, hydrateStoreRoAssets } from './catalog-sync.js';
import { IS_PROTO, CLOUD_BOARD_HISTORY_LIMIT } from './store.js';
import {
  formatDexNumber,
  resolveDisplayForm,
  stripLeadingEmoji
} from './ui-cards.js';

const FONT_UI = "'Space Grotesk', 'Noto Sans JP', 'Noto Sans TC', 'Noto Sans SC', 'Noto Sans KR', 'Noto Sans Thai', -apple-system, BlinkMacSystemFont, sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

// Paper size presets:
// - a4:     210 x 297 mm  (595.28 x 841.89 pt), canvas 794 x 1123 px @ 96dpi
// - b5:     182 x 257 mm  (515.91 x 728.50 pt, JIS B5), shares exact A4 layout scaled smoothly to B5 PDF
// - letter: 215.9 x 279.4 mm (612.00 x 792.00 pt), native 816 x 1056 px canvas @ 96dpi (zero distortion / zero extra margins)
const EXPORT_PAPER_SPECS = {
  a4: { key: 'a4', label: 'A4', canvasW: 794, canvasH: 1123, ptW: 595.28, ptH: 841.89 },
  b5: { key: 'b5', label: 'B5', canvasW: 794, canvasH: 1123, ptW: 515.91, ptH: 728.50 },
  letter: { key: 'letter', label: 'Letter', canvasW: 816, canvasH: 1056, ptW: 612.0, ptH: 792.0 }
};

const FORM_COLORS = {
  galar: '#9333EA',
  hisui: '#C2410C',
  alola: '#0284C7',
  paldea: '#D97706',
  origin: '#1E3A5F',
  costume: '#E11D48',
  special: '#0F766E'
};

function shortenExportBgLabel(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/\s*\((?:Male|Female|オス|メス)\)\s*/gi, '');
  // Collapse parenthetical event details containing a year to short year (e.g. "Tokyo LBG (GO Fest 2026)" -> "Tokyo LBG '26")
  s = s.replace(/\s*[(（][^()（）]*?(?:20|')(\d{2})[^()（）]*?[)）]\s*/g, (full, yy, offset, orig) => {
    const outside = `${orig.slice(0, offset)} ${orig.slice(offset + full.length)}`.trim();
    if (!outside) return full;
    if (new RegExp(`(?:20|')${yy}\\b`).test(outside)) return ' ';
    return ` '${yy} `;
  });
  // Drop redundant generic parentheticals without a year
  s = s.replace(/\s*[(（]\s*(?:Location|Special|LBG|SBG|BG|Background|ロケ背景|スペシャル背景)\s*[)）]\s*/gi, ' ');
  s = s
    .replace(/ロケーション背景/g, 'ロケBG')
    .replace(/スペシャル背景/g, 'SP背景')
    .replace(/シティサファリ/g, 'サファリ')
    .replace(/サファリゾーン/g, 'サファリ')
    .replace(/ポケモン\s*GO\s*/gi, 'GO ')
    .replace(/\b(?:Pok[eé]mon\s+)?GO\s+Fest(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `GOFest'${yy}` : 'GOFest'))
    .replace(/\b(?:Pok[eé]mon\s+)?(?:GO\s+)?Wild\s+Area(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `WildArea'${yy}` : 'WildArea'))
    .replace(/\b(?:Pok[eé]mon\s+)?GO\s+Tour(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `GOTour'${yy}` : 'GOTour'))
    .replace(/\b(?:Pok[eé]mon\s+GO\s+)?City\s+Safari(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `Safari'${yy}` : 'Safari'))
    .replace(/\bSafari\s+Zone(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `Safari'${yy}` : 'Safari'))
    .replace(/\b(?:Pok[eé]mon\s+)?World\s+Championships?(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `WCS'${yy}` : 'WCS'))
    .replace(/\bPok[eé]mon\s+Air\s+Adventures?\b/gi, 'AirAdv')
    .replace(/\bCommunity\s+Day(?:\s+20(\d{2}))?\b/gi, (_, yy) => (yy ? `CD'${yy}` : 'CD'))
    .replace(/\bSpecial\s+Research\b/gi, 'SpRes')
    .replace(/\bTimed\s+Research\b/gi, 'Timed')
    .replace(/\bLocation\s+Background\b/gi, 'LBG')
    .replace(/\bSpecial\s+Background\b/gi, 'SBG')
    .replace(/\bBackground\b/gi, 'BG')
    .replace(/\bLos\s+Angeles\b/gi, 'LA')
    .replace(/\bNew\s+York\s+City\b/gi, 'NYC')
    .replace(/\bNew\s+York\b/gi, 'NY')
    .replace(/\bGlobal\b/gi, 'Glb')
    .replace(/\b20(\d{2})\b/g, "'$1")
    .replace(/\s*[:：]\s*/g, ' ')
    .replace(/\s+[-–—]\s+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s;
}

function shortenExportLabel(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s
    .replace(/\s*\((?:Male|Female|オス|メス)\)\s*/gi, '')
    .replace(/\b(?:Location Background|Special Background|Background)\b/gi, (m) => (m.toLowerCase().startsWith('l') ? 'LBG' : m.toLowerCase().startsWith('s') ? 'SBG' : 'BG'))
    .replace(/\b(?:Flying|Party|Festival|Anniversary|Championship|Safari|Detective|Sunglasses|Glasses|Costume|Cap|Hat|Shirt|Crown|Scarf|Starry|Lights)\b/gi, (m) => {
      const map = {
        flying: 'Fly',
        party: 'Pty',
        festival: 'Fest',
        anniversary: 'Anniv',
        championship: 'Champ',
        safari: 'Saf',
        detective: 'Det',
        sunglasses: 'Shade',
        glasses: 'Glass',
        costume: 'Cost',
        cap: 'Cap',
        hat: 'Hat',
        shirt: 'Sh',
        crown: 'Crn',
        scarf: 'Scf',
        starry: 'Star',
        lights: 'Lts'
      };
      return map[m.toLowerCase()] || m;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s;
}

function getFormPillColor(form) {
  const key = String(form || '').toLowerCase();
  if (FORM_COLORS[key]) return FORM_COLORS[key];
  if (key.startsWith('pal_')) return FORM_COLORS.paldea;
  if (key === 'therian' || key === 'incarnate') return FORM_COLORS.origin;
  return FORM_COLORS.special;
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

function wrapCanvasTextLines(ctx, text, maxWidth, maxLines = 2) {
  const raw = String(text || '').trim();
  if (!raw || maxWidth <= 8 || maxLines <= 0) return [];
  if (ctx.measureText(raw).width <= maxWidth) return [raw];

  const lines = [];
  const words = raw.split(/\s+/).filter(Boolean);
  let cur = '';

  const pushWrappedLongToken = (token) => {
    let chunk = '';
    for (const ch of Array.from(token)) {
      if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
        lines.push(chunk);
        chunk = ch;
        if (lines.length >= maxLines) return '';
      } else {
        chunk += ch;
      }
    }
    return chunk;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const candidate = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(candidate).width <= maxWidth) {
      cur = candidate;
    } else if (!cur) {
      cur = pushWrappedLongToken(w);
      if (lines.length >= maxLines) {
        cur = '';
        break;
      }
    } else {
      lines.push(cur);
      if (lines.length >= maxLines) {
        // Put remaining words into last line with ellipsis
        const rem = words.slice(i).join(' ');
        lines[maxLines - 1] = truncateText(ctx, `${lines[maxLines - 1]} ${rem}`, maxWidth);
        cur = '';
        break;
      }
      if (ctx.measureText(w).width <= maxWidth) {
        cur = w;
      } else {
        cur = pushWrappedLongToken(w);
        if (lines.length >= maxLines) {
          cur = '';
          break;
        }
      }
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  } else if (cur && lines.length === maxLines) {
    lines[maxLines - 1] = truncateText(ctx, `${lines[maxLines - 1]} ${cur}`, maxWidth);
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
  }
  return lines.map((l) => truncateText(ctx, l, maxWidth)).filter(Boolean);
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

function splitGraphemeClustersSimple(str) {
  const arr = [];
  for (const ch of Array.from(String(str || ''))) {
    // Keep combining marks (e.g. Thai vowel/tone marks, diacritics) attached to base char
    if (arr.length > 0 && /[\u0300-\u036F\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\uFE00-\uFE0F]/.test(ch)) {
      arr[arr.length - 1] += ch;
    } else {
      arr.push(ch);
    }
  }
  return arr;
}

function wrapBalancedLinesNoEllipsis(ctx, text, maxWidth) {
  const raw = String(text || '').trim();
  if (!raw || maxWidth <= 8) return [];
  if (ctx.measureText(raw).width <= maxWidth) return [raw];

  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.every((w) => ctx.measureText(w).width <= maxWidth)) {
    const greedy = [];
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(cand).width <= maxWidth) {
        cur = cand;
      } else {
        if (cur) greedy.push(cur);
        cur = w;
      }
    }
    if (cur) greedy.push(cur);

    if (greedy.length === 2) {
      let best = null;
      for (let k = 1; k < words.length; k++) {
        const l1 = words.slice(0, k).join(' ');
        const l2 = words.slice(k).join(' ');
        const w1 = ctx.measureText(l1).width;
        const w2 = ctx.measureText(l2).width;
        if (w1 <= maxWidth && w2 <= maxWidth) {
          const diff = Math.abs(w1 - w2);
          if (!best || diff < best.diff) best = { diff, lines: [l1, l2] };
        }
      }
      if (best) return best.lines;
    }
    return greedy;
  }

  const units = splitGraphemeClustersSimple(raw);
  const greedy = [];
  let cur = '';
  for (const u of units) {
    const cand = cur + u;
    if (cur && ctx.measureText(cand).width > maxWidth) {
      greedy.push(cur);
      cur = u;
    } else {
      cur = cand;
    }
  }
  if (cur) greedy.push(cur);

  if (greedy.length === 2 && units.length >= 4) {
    let best = null;
    for (let k = 2; k <= units.length - 2; k++) {
      const l1 = units.slice(0, k).join('');
      const l2 = units.slice(k).join('');
      const w1 = ctx.measureText(l1).width;
      const w2 = ctx.measureText(l2).width;
      if (w1 <= maxWidth && w2 <= maxWidth) {
        const diff = Math.abs(w1 - w2);
        if (!best || diff < best.diff) best = { diff, lines: [l1, l2] };
      }
    }
    if (best) return best.lines;
  }
  return greedy;
}

function fitQrHintBlock(ctx, text, { maxWidth, maxLines, startFont, minFont, weight = 700 }) {
  const raw = String(text || '').trim();
  if (!raw) return { font: startFont, lines: [] };
  for (let f = startFont; f >= minFont - 0.01; f -= 0.4) {
    const rf = Math.round(f * 10) / 10;
    ctx.font = `${weight} ${rf}px ${FONT_UI}`;
    const lines = wrapBalancedLinesNoEllipsis(ctx, raw, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxWidth + 0.5)) {
      return { font: rf, lines };
    }
  }
  ctx.font = `${weight} ${minFont}px ${FONT_UI}`;
  const fallback = wrapCanvasTextLines(ctx, raw, maxWidth, maxLines);
  return { font: minFont, lines: fallback.length ? fallback : [truncateText(ctx, raw, maxWidth)] };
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

function fetchImageElementOnce(url, timeoutMs = 7000, cacheMode = 'default') {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null);
      return;
    }
    if (String(url).startsWith('data:image/')) {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
      return;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      try { ctrl?.abort(); } catch {}
      resolve(null);
    }, timeoutMs);

    fetch(url, { mode: 'cors', credentials: 'omit', cache: cacheMode, signal: ctrl?.signal })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then((blob) => {
        if (!blob || blob.size === 0) throw new Error('Empty blob');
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

async function fetchImageElement(url, timeoutMs = 7500) {
  let img = await fetchImageElementOnce(url, timeoutMs, 'default');
  if (img) return img;
  // Retry once bypassing stale/opaque cache if online
  if (typeof navigator === 'undefined' || navigator.onLine) {
    img = await fetchImageElementOnce(url, timeoutMs + 2500, 'reload');
  }
  return img;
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

const EXPORT_QR_TTL_PRESETS = [21600, 86400, 259200, 604800, 1209600, 2592000];
const DEFAULT_BOARD_QR_TTL_SEC = 604800; // 7 days

function formatExpiryDateIso(expiresAtMs, { includeTime = false } = {}) {
  const ts = Number(expiresAtMs) || 0;
  if (ts <= 0) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  if (includeTime) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:${mi}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

export class ExportUI {
  constructor({ store, pokedex, showToast, syncModalLock, onGoMediaSettings }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.syncModalLock = syncModalLock || (() => {});
    this.onGoMediaSettings = onGoMediaSettings || null;
    this.qrNoQrAcknowledged = false;

    this.noteStorageKey = window.location.pathname.toLowerCase().includes('-proto')
      ? 'poketrade_proto_export_note_v1'
      : 'poketrade_export_note_v1';
    const savedNote = this._loadSavedNote();

    this.opts = {
      paperSize: 'a4',
      orientation: 'auto',
      fitMode: 'onepage',
      targetPages: 1,
      landscapeLayout: 'side',
      listTarget: 'both',
      scope: 'qr',
      primaryLang: null,
      subLang: null,
      qrLangChoice: 'primary',
      includeQr: true,
      includeBoardInbox: true,
      qrTtlSeconds: DEFAULT_BOARD_QR_TTL_SEC,
      customTitle: savedNote.title,
      freeText: savedNote.text
    };
    this._syncedHostLang = null;
    this._syncedPartnerLang = null;
    this.isExporting = false;
    this.groupUnownLetters = false;
    this.heroPokemonPop = true;
    this.compactLabelMode = false;
    this.imageCache = new Map();
    this.lastResult = null;
    this.resultSaved = false;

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
      if (!raw) return { title: '', text: '', pos: 'header' };
      const parsed = JSON.parse(raw);
      return {
        title: typeof parsed?.title === 'string' ? parsed.title.slice(0, 40) : '',
        text: typeof parsed?.text === 'string' ? parsed.text.slice(0, 80) : '',
        pos: parsed?.pos === 'footer' ? 'footer' : 'header'
      };
    } catch {
      return { title: '', text: '', pos: 'header' };
    }
  }

  _saveNote() {
    try {
      window.localStorage.setItem(
        this.noteStorageKey,
        JSON.stringify({
          title: String(this.opts.customTitle || '').slice(0, 40),
          text: String(this.opts.freeText || '').slice(0, 80)
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  _clampTargetPages(val) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n < 1) return 1;
    return Math.min(20, n);
  }

  _getTargetPages() {
    return this._clampTargetPages(this.opts.targetPages);
  }

  _resolveOrientation(totalCount) {
    if (this.opts.orientation === 'portrait' || this.opts.orientation === 'landscape') {
      return this.opts.orientation;
    }
    return totalCount >= 32 ? 'landscape' : 'portrait';
  }

  _clearLastResult(notifyChanged = false) {
    const hadUnsaved = Boolean(this.lastResult && !this.resultSaved);
    this.lastResult = null;
    this.resultSaved = false;
    if (notifyChanged && hadUnsaved) {
      const hLang = this.store.getState().prefs.hostLang || 'ja';
      this.showToast(t('exportResultCleared', hLang), { duration: 4200 });
    }
    const box = this._el('#export-ready-box');
    if (box) box.hidden = true;
    const warnEl = this._el('#export-ready-warn');
    if (warnEl) {
      warnEl.hidden = true;
      warnEl.textContent = '';
    }
  }

  _syncDefaultLangs(force = false) {
    const prefs = this.store.getState().prefs;
    const hLang = prefs.hostLang || 'ja';
    const pLang = prefs.partnerLang || 'en';
    if (
      force ||
      !this.opts.primaryLang ||
      this._syncedHostLang !== hLang ||
      this._syncedPartnerLang !== pLang
    ) {
      this.opts.primaryLang = hLang;
      this.opts.subLang = pLang && pLang !== hLang ? pLang : 'none';
      this.opts.qrLangChoice = 'primary';
      this._syncedHostLang = hLang;
      this._syncedPartnerLang = pLang;
    }
    if (this.opts.subLang === this.opts.primaryLang) {
      this.opts.subLang = 'none';
    }
  }

  _ensureThaiNamesIfNeeded() {
    const { primaryLang, subLang, hLang } = this._getDisplayLangs();
    if ((primaryLang === 'th' || subLang === 'th' || hLang === 'th') && this.pokedex?.loadThaiNames) {
      return this.pokedex.loadThaiNames().catch(() => false);
    }
    return Promise.resolve(false);
  }

  open() {
    this.qrNoQrAcknowledged = false;
    this.opts.includeBoardInbox = true;
    this._clearLastResult();
    const details = this._el('#export-details');
    if (details) details.open = false;
    this._syncDefaultLangs(false);
    this._ensureThaiNamesIfNeeded();
    this._renderModal();
    this._el('#modal-export-pdf').hidden = false;
    this.syncModalLock();
  }

  close() {
    if (this.isExporting) return;
    if (this.lastResult && !this.resultSaved) {
      const hLang = this.store.getState().prefs.hostLang || 'ja';
      if (!window.confirm(t('exportCloseConfirm', hLang))) return;
    }
    this._clearLastResult();
    this._el('#modal-export-pdf').hidden = true;
    this.syncModalLock();
  }

  _getDisplayLangs() {
    this._syncDefaultLangs(false);
    const prefs = this.store.getState().prefs;
    const hLang = prefs.hostLang || 'ja';
    const pLang = prefs.partnerLang || 'en';
    const primaryLang = this.opts.primaryLang || hLang;
    const rawSub = this.opts.subLang || 'none';
    const hasSub = rawSub !== 'none' && rawSub !== primaryLang;
    const subLang = hasSub ? rawSub : primaryLang;
    const showQrLangChoice = false;
    if (!showQrLangChoice && this.opts.qrLangChoice !== 'primary') {
      this.opts.qrLangChoice = 'primary';
    }
    const qrLang = showQrLangChoice && this.opts.qrLangChoice === 'sub' ? subLang : primaryLang;
    return { primaryLang, subLang, qrLang, showQrLangChoice, hasSub, hLang, pLang };
  }

  _aggregateUnownList(items, lang) {
    if (!Array.isArray(items) || items.length < 2) return items;
    const groups = new Map();
    const out = [];
    const extractLetter = (it) => {
      const raw = String(it.form || it.formLabel || '').trim();
      const m = raw.match(/([A-Z?!])$/i);
      if (m) return m[1].toUpperCase();
      return raw ? raw.toUpperCase() : '?';
    };
    const sortKey = (ch) => {
      if (/^[A-Z]$/.test(ch)) return '0_' + ch;
      if (ch === '!') return '1_!';
      if (ch === '?') return '2_?';
      return '3_' + ch;
    };
    for (const it of items) {
      if (Number(it.dex) !== 201) {
        out.push(it);
        continue;
      }
      const qtyVal = Math.max(1, Number(it.qty) || 1);
      const key = `${it.shiny ? 's' : 'n'}|${it.bg || 'none'}|${it.paused ? 'p' : 'a'}|q${qtyVal}`;
      if (!groups.has(key)) {
        const g = { ...it, _unownLetters: [], _unownGrouped: true, _unownQty: qtyVal };
        groups.set(key, g);
        out.push(g);
      }
      const g = groups.get(key);
      const ch = extractLetter(it);
      if (!g._unownLetters.includes(ch)) g._unownLetters.push(ch);
    }
    for (const g of groups.values()) {
      g._unownLetters.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
      const letters = g._unownLetters;
      const cols = letters.length > 12 ? 5 : letters.length > 6 ? 4 : 3;
      const rows = [];
      for (let i = 0; i < letters.length; i += cols) {
        rows.push(letters.slice(i, i + cols).join(' '));
      }
      const baseName =
        (typeof g.name === 'object' && g.name ? (g.name[lang] || g.name.ja || g.name.en) : g.name) ||
        (lang === 'ja' ? 'アンノーン' : 'Unown');
      const cleanBaseName = String(baseName).replace(/\s*\([^)]*\)\s*$/, '').trim() || baseName;
      g.form = letters.join('');
      g.formLabel = rows.join(' / ');
      g._unownRows = rows;
      g._unownPlusBadge = '';
      g.qty = g._unownQty;
      g.note = '';
      g.name = typeof g.name === 'object' && g.name
        ? { ...g.name, [lang]: cleanBaseName }
        : cleanBaseName;
    }
    return out;
  }

  _getTargetItems() {
    const state = this.store.getState();
    const onlyQr = this.opts.scope === 'qr';
    const lang = state.prefs?.hostLang || 'ja';
    const sortWant = state.prefs?.sortWant || 'recent';
    const sortOffer = state.prefs?.sortOffer || 'recent';

    let wants = (state.wants || []).filter((x) => !onlyQr || !x.paused);
    let offers = (state.offers || []).filter(
      (x) => !onlyQr || (!x.paused && (Number(x.qty) || 0) >= 1)
    );
    if (wants.length > 1) {
      wants = sortPokemonItems(wants, { sortKey: sortWant, sortDir: state.prefs?.sortDirWant === 'desc' ? 'desc' : 'asc', lang, pokedex: this.pokedex, type: 'want' });
    }
    if (offers.length > 1) {
      offers = sortPokemonItems(offers, { sortKey: sortOffer, sortDir: state.prefs?.sortDirOffer === 'desc' ? 'desc' : 'asc', lang, pokedex: this.pokedex, type: 'offer' });
    }
    if (this.opts.listTarget === 'want') offers = [];
    if (this.opts.listTarget === 'offer') wants = [];
    if (this.groupUnownLetters) {
      wants = this._aggregateUnownList(wants, lang);
      offers = this._aggregateUnownList(offers, lang);
    }
    return { wants, offers };
  }

  _pickTier(cardW, cardH) {
    if (cardW >= 120 && cardH >= 124) return 'tier-lg';
    if (cardW >= 88 && cardH >= 88) return 'tier-md';
    if (cardW >= 70 && cardH >= 68) return 'tier-sm';
    return 'tier-xs';
  }

  _getPaperSpec(paperSize = this.opts?.paperSize) {
    return EXPORT_PAPER_SPECS[paperSize] || EXPORT_PAPER_SPECS.a4;
  }

  _getLShapeMetrics({ paperSize, orientation, totalCount, includeQr, freeText }) {
    const paper = this._getPaperSpec(paperSize);
    const effOrient =
      orientation === 'portrait' || orientation === 'landscape'
        ? orientation
        : totalCount >= 32
        ? 'landscape'
        : 'portrait';
    const isLand = effOrient === 'landscape';
    const hasNote = Boolean(String(freeText || '').trim());

    const pageW = isLand ? paper.canvasH : paper.canvasW;
    const pageH = isLand ? paper.canvasW : paper.canvasH;
    const pdfPtW = isLand ? paper.ptH : paper.ptW;
    const pdfPtH = isLand ? paper.ptW : paper.ptH;
    const padX = isLand ? 20 : 22;
    const padY = isLand ? 18 : 20;
    const fullInnerW = pageW - padX * 2;

    const qrStats = this.store?.getQrTargetStats?.();
    const hasServerBoardQr = Boolean(
      this.store?.getState?.()?.prefs?.useCloudBoardQr ||
      qrStats?.isOverMax
    );
    const hasSubLang = Boolean(this._getDisplayLangs?.()?.hasSub);
    // 3.0cm x 3.0cm (113px) only when server/KV board QR is active; 5cm x 5cm (189px) for offline QR
    const qrImgSize = hasServerBoardQr ? 113 : 189;
    const qrBoxW = includeQr ? (hasServerBoardQr ? 123 : 199) : 0;
    const qrBoxH = includeQr
      ? (hasServerBoardQr ? (hasSubLang ? 190 : 176) : (hasSubLang ? 250 : 242))
      : 0;
    const qrGap = includeQr ? 12 : 0;
    const qrBoxX = pageW - padX - qrBoxW;
    const qrBoxY = padY;
    const qrClearY = includeQr ? qrBoxY + qrBoxH + 8 : 0;

    // Slim left header beside QR (or full-width if QR is off)
    const headerW = includeQr ? fullInnerW - qrBoxW - qrGap : fullInnerW;
    const headerH = isLand
      ? (hasNote ? 68 : 54)
      : (hasNote ? 92 : 60);
    const footerH = 16;
    const bodyTop = padY + headerH + 8;
    const maxBottom = pageH - padY - footerH - 4;

    return {
      paperSize: paper.key,
      effOrient,
      isLand,
      hasNote,
      includeQr: Boolean(includeQr),
      pageW,
      pageH,
      pdfPtW,
      pdfPtH,
      padX,
      padY,
      fullInnerW,
      qrImgSize,
      qrBoxW,
      qrBoxH,
      qrGap,
      qrBoxX,
      qrBoxY,
      qrClearY,
      headerW,
      headerH,
      footerH,
      bodyTop,
      maxBottom
    };
  }

  _computeAutoFitLayout(wantsCount, offersCount, { paperSize, orientation, landscapeLayout, includeQr, freeText }) {
    const totalCount = wantsCount + offersCount;
    const m = this._getLShapeMetrics({ paperSize, orientation, totalCount, includeQr, freeText });
    const secHeadH = 26;
    const secGap = 8;

    const useSide = m.isLand && landscapeLayout === 'side' && wantsCount > 0 && offersCount > 0;

    if (useSide) {
      const paneGap = 14;
      let best = null;

      for (let totalCols = 4; totalCols <= 12; totalCols++) {
        const cardGap = totalCols >= 10 ? 4 : totalCols >= 8 ? 5 : 7;
        for (let wCols = 1; wCols < totalCols; wCols++) {
          const oCols = totalCols - wCols;
          const cardW = (m.fullInnerW - paneGap - (totalCols - 2) * cardGap) / totalCols;
          const leftW = wCols * cardW + Math.max(0, wCols - 1) * cardGap;
          const rightX = m.padX + leftW + paneGap;

          let oNarrowCols = oCols;
          let rightStartY = m.bodyTop;
          if (m.includeQr) {
            const availBesideQr = (m.qrBoxX - m.qrGap) - rightX;
            const fitCols = Math.floor((availBesideQr + cardGap) / (cardW + cardGap));
            if (fitCols >= 1) {
              oNarrowCols = Math.min(oCols, fitCols);
            } else {
              oNarrowCols = 0;
              rightStartY = m.qrClearY;
            }
          }

          const fitsSide = (ch) => {
            let ly = m.bodyTop + secHeadH;
            let lRem = wantsCount;
            let lNarrowCols = wCols;
            if (m.includeQr && m.padX + leftW > m.qrBoxX - m.qrGap) {
              const lAvail = (m.qrBoxX - m.qrGap) - m.padX;
              lNarrowCols = Math.max(1, Math.min(wCols, Math.floor((lAvail + cardGap) / (cardW + cardGap))));
            }
            while (lRem > 0) {
              const rc = m.includeQr && ly < m.qrClearY ? lNarrowCols : wCols;
              lRem -= rc;
              ly += ch + (lRem > 0 ? cardGap : 0);
            }
            if (ly > m.maxBottom) return false;

            let ry = rightStartY + secHeadH;
            let rRem = offersCount;
            while (rRem > 0) {
              const rc = m.includeQr && ry < m.qrClearY && oNarrowCols > 0 ? oNarrowCols : oCols;
              rRem -= rc;
              ry += ch + (rRem > 0 ? cardGap : 0);
            }
            return ry <= m.maxBottom;
          };

          let lo = 44;
          let hi = cardW * 1.28;
          let ch = lo;
          let feasible = false;
          if (fitsSide(lo)) {
            for (let it = 0; it < 22; it++) {
              const mid = (lo + hi) / 2;
              if (fitsSide(mid)) lo = mid;
              else hi = mid;
            }
            ch = lo;
            feasible = ch >= 56 && cardW >= 58;
          }

          const aspect = cardW / Math.max(1, ch);
          const aspectPenalty = aspect > 1.5 ? (aspect - 1.5) * 4000 : 0;
          const ratioPenalty = Math.abs(wCols / totalCols - wantsCount / totalCount);
          const score = (feasible ? 1000000 : 0) + cardW * Math.max(20, ch) - ratioPenalty * 800 - aspectPenalty;

          if (!best || score > best.score) {
            best = {
              mode: 'side',
              ...m,
              totalCols,
              wCols,
              oCols,
              oNarrowCols,
              rightStartY,
              cardGap,
              paneGap,
              cardW: Math.floor(cardW),
              cardH: Math.floor(Math.max(46, ch)),
              score
            };
          }
        }
      }
      best.tier = this._pickTier(best.cardW, best.cardH);
      return best;
    }

    const minCols = m.isLand ? 4 : 3;
    const maxCols = m.isLand ? 11 : 8;
    let best = null;

    for (let cols = minCols; cols <= maxCols; cols++) {
      const cardGap = cols >= 8 ? 4 : cols >= 6 ? 6 : 8;
      const cardW = (m.fullInnerW - (cols - 1) * cardGap) / cols;
      const narrowCols = m.includeQr
        ? Math.max(1, Math.min(cols, Math.floor((m.headerW + cardGap) / (cardW + cardGap))))
        : cols;

      const fitsStack = (ch) => {
        let y = m.bodyTop;
        const groups = [wantsCount, offersCount];
        let drawnAny = false;
        for (const cnt of groups) {
          if (cnt <= 0) continue;
          if (drawnAny) y += secGap;
          drawnAny = true;
          y += secHeadH;
          let rem = cnt;
          while (rem > 0) {
            const rc = m.includeQr && y < m.qrClearY ? narrowCols : cols;
            rem -= rc;
            y += ch + (rem > 0 ? cardGap : 0);
          }
        }
        return y <= m.maxBottom;
      };

      let lo = 44;
      let hi = cardW * 1.3;
      let ch = lo;
      let feasible = false;
      if (fitsStack(lo)) {
        for (let it = 0; it < 22; it++) {
          const mid = (lo + hi) / 2;
          if (fitsStack(mid)) lo = mid;
          else hi = mid;
        }
        ch = lo;
        feasible = ch >= 56 && cardW >= 58;
      }

      const aspect = cardW / Math.max(1, ch);
      const aspectPenalty = aspect > 1.45 ? (aspect - 1.45) * 4500 : 0;
      const score = (feasible ? 1000000 : 0) + cardW * Math.max(20, ch) - aspectPenalty;

      if (!best || score > best.score) {
        best = {
          mode: 'stack',
          ...m,
          cols,
          narrowCols,
          cardGap,
          cardW: Math.floor(cardW),
          cardH: Math.floor(Math.max(46, ch)),
          score
        };
      }
    }
    best.tier = this._pickTier(best.cardW, best.cardH);
    return best;
  }

  _buildPaginatedBlocks(wants, offers, m, { cols, narrowCols, cardGap, cardH, headerHNext = 34, secHeadH = 26, secGap = 10 }) {
    const pages = [];
    let curPage = { isFirst: true, blocks: [] };
    let curY = m.bodyTop;

    const startNextPage = () => {
      if (curPage.blocks.length > 0) pages.push(curPage);
      curPage = { isFirst: false, blocks: [] };
      curY = m.padY + headerHNext + 10;
    };

    const appendSection = (kind, items) => {
      if (!items.length) return;
      let offset = 0;
      let isCont = false;
      while (offset < items.length) {
        const extraGap = curPage.blocks.length > 0 ? secGap : 0;
        if (curY + extraGap + secHeadH + cardH > m.maxBottom && curPage.blocks.length > 0) {
          startNextPage();
        }
        const blockGap = curPage.blocks.length > 0 ? secGap : 0;
        const headY = curY + blockGap;
        const headNarrow = curPage.isFirst && m.includeQr && headY < m.qrClearY;
        let rowY = headY + secHeadH;

        const rows = [];
        while (offset < items.length && rowY + cardH <= m.maxBottom) {
          const rc = curPage.isFirst && m.includeQr && rowY < m.qrClearY ? narrowCols : cols;
          const slice = items.slice(offset, offset + rc);
          rows.push({ y: rowY, items: slice, cols: rc });
          offset += slice.length;
          rowY += cardH + cardGap;
        }
        if (rows.length === 0) {
          const rc = curPage.isFirst && m.includeQr && rowY < m.qrClearY ? narrowCols : cols;
          const slice = items.slice(offset, offset + rc);
          rows.push({ y: rowY, items: slice, cols: rc });
          offset += slice.length;
          rowY += cardH + cardGap;
        }

        curPage.blocks.push({
          kind,
          headY,
          headW: headNarrow ? m.headerW : m.fullInnerW,
          totalInKind: items.length,
          isCont,
          rows
        });
        curY = rowY - cardGap;
        isCont = true;
        if (offset < items.length) {
          startNextPage();
        }
      }
    };

    appendSection('want', wants);
    appendSection('offer', offers);
    if (curPage.blocks.length > 0 || pages.length === 0) pages.push(curPage);
    return pages;
  }

  _countPaginatedPages(wantsCount, offersCount, m, { cols, narrowCols, cardGap, cardH, headerHNext = 34, secHeadH = 26, secGap = 10 }) {
    let pageCount = 0;
    let curBlocks = 0;
    let isFirst = true;
    let curY = m.bodyTop;

    const startNext = () => {
      if (curBlocks > 0) pageCount += 1;
      curBlocks = 0;
      isFirst = false;
      curY = m.padY + headerHNext + 10;
    };

    const counts = [wantsCount, offersCount];
    for (let g = 0; g < counts.length; g++) {
      const cnt = counts[g];
      if (cnt <= 0) continue;
      let offset = 0;
      while (offset < cnt) {
        const extraGap = curBlocks > 0 ? secGap : 0;
        if (curY + extraGap + secHeadH + cardH > m.maxBottom && curBlocks > 0) {
          startNext();
        }
        const blockGap = curBlocks > 0 ? secGap : 0;
        let rowY = curY + blockGap + secHeadH;
        let rows = 0;
        while (offset < cnt && rowY + cardH <= m.maxBottom) {
          const rc = isFirst && m.includeQr && rowY < m.qrClearY ? narrowCols : cols;
          offset += Math.min(rc, cnt - offset);
          rows += 1;
          rowY += cardH + cardGap;
        }
        if (rows === 0) {
          const rc = isFirst && m.includeQr && rowY < m.qrClearY ? narrowCols : cols;
          offset += Math.min(rc, cnt - offset);
          rows += 1;
          rowY += cardH + cardGap;
        }
        curBlocks += 1;
        curY = rowY - cardGap;
        if (offset < cnt) {
          startNext();
        }
      }
    }
    if (curBlocks > 0 || pageCount === 0) pageCount += 1;
    return pageCount;
  }

  _computeMultiPagePlan(wants, offers, { paperSize, orientation, includeQr, freeText }) {
    const totalCount = wants.length + offers.length;
    const m = this._getLShapeMetrics({ paperSize, orientation, totalCount, includeQr, freeText });
    const headerHNext = 34;
    const cardGap = 8;
    const secHeadH = 26;
    const secGap = 10;

    const cols = m.isLand ? 6 : 4;
    const cardW = Math.floor((m.fullInnerW - (cols - 1) * cardGap) / cols);
    const cardH = m.isLand ? 152 : 164;
    const narrowCols = m.includeQr
      ? Math.max(1, Math.min(cols, Math.floor((m.headerW + cardGap) / (cardW + cardGap))))
      : cols;

    const pages = this._buildPaginatedBlocks(wants, offers, m, {
      cols,
      narrowCols,
      cardGap,
      cardH,
      headerHNext,
      secHeadH,
      secGap
    });

    return {
      mode: 'multipage',
      ...m,
      headerHNext,
      cols,
      narrowCols,
      cardGap,
      cardW,
      cardH,
      tier: 'tier-lg',
      pages
    };
  }

  _computeTargetPagePlan(wants, offers, { paperSize, orientation, includeQr, freeText, targetPages }) {
    const wantsCount = wants.length;
    const offersCount = offers.length;
    const totalCount = wantsCount + offersCount;
    const requestedPages = Math.max(2, this._clampTargetPages(targetPages));
    const m = this._getLShapeMetrics({ paperSize, orientation, totalCount, includeQr, freeText });
    const headerHNext = 34;
    const secHeadH = 26;
    const minCols = m.isLand ? 4 : 3;
    const maxCols = m.isLand ? 11 : 8;
    const maxCardHCap = m.isLand ? 230 : 250;

    const searchForGoal = (goalPages) => {
      let best = null;
      let minAchievable = Infinity;

      for (let cols = minCols; cols <= maxCols; cols++) {
        const cardGap = cols >= 8 ? 4 : cols >= 6 ? 6 : 8;
        const secGap = cardGap >= 6 ? 10 : 8;
        const rawCardW = (m.fullInnerW - (cols - 1) * cardGap) / cols;
        const cardW = Math.floor(rawCardW);
        const narrowCols = m.includeQr
          ? Math.max(1, Math.min(cols, Math.floor((m.headerW + cardGap) / (cardW + cardGap))))
          : cols;

        const lo = 46;
        const hi = Math.max(lo, Math.min(rawCardW * 1.25, maxCardHCap));
        const pagesAtLo = this._countPaginatedPages(wantsCount, offersCount, m, {
          cols, narrowCols, cardGap, cardH: lo, headerHNext, secHeadH, secGap
        });
        if (pagesAtLo < minAchievable) minAchievable = pagesAtLo;

        let cardH = lo;
        let actualPages = pagesAtLo;
        let feasible = false;

        if (pagesAtLo <= goalPages) {
          let l = lo;
          let r = hi;
          for (let it = 0; it < 20; it++) {
            const mid = (l + r) / 2;
            const p = this._countPaginatedPages(wantsCount, offersCount, m, {
              cols, narrowCols, cardGap, cardH: Math.floor(mid), headerHNext, secHeadH, secGap
            });
            if (p <= goalPages) l = mid;
            else r = mid;
          }
          cardH = Math.floor(l);
          actualPages = this._countPaginatedPages(wantsCount, offersCount, m, {
            cols, narrowCols, cardGap, cardH, headerHNext, secHeadH, secGap
          });
          while (actualPages > goalPages && cardH > lo) {
            cardH -= 1;
            actualPages = this._countPaginatedPages(wantsCount, offersCount, m, {
              cols, narrowCols, cardGap, cardH, headerHNext, secHeadH, secGap
            });
          }
          feasible = actualPages <= goalPages && cardH >= 56 && cardW >= 58;
        }

        const area = cardW * Math.max(20, cardH);
        const aspect = cardW / Math.max(1, cardH);
        let aspectMult = 1;
        if (aspect > 1.28) {
          aspectMult = Math.max(0.35, 1 - (aspect - 1.28) * 0.85);
        } else if (aspect < 0.72) {
          aspectMult = Math.max(0.5, 1 - (0.72 - aspect) * 0.8);
        }
        const effArea = area * aspectMult;

        const score =
          actualPages <= goalPages
            ? (feasible ? 1000000 : 500000) + effArea
            : -actualPages * 100000 + effArea;

        if (!best || score > best.score) {
          best = {
            cols,
            narrowCols,
            cardGap,
            secGap,
            cardW,
            cardH,
            actualPages,
            score
          };
        }
      }
      return { best, minAchievable };
    };

    let { best, minAchievable } = searchForGoal(requestedPages);
    let overflow = false;
    if (best.actualPages > requestedPages && Number.isFinite(minAchievable) && minAchievable > requestedPages) {
      overflow = true;
      ({ best } = searchForGoal(minAchievable));
    }

    const pages = this._buildPaginatedBlocks(wants, offers, m, {
      cols: best.cols,
      narrowCols: best.narrowCols,
      cardGap: best.cardGap,
      cardH: best.cardH,
      headerHNext,
      secHeadH,
      secGap: best.secGap
    });

    return {
      mode: 'targetpages',
      ...m,
      headerHNext,
      cols: best.cols,
      narrowCols: best.narrowCols,
      cardGap: best.cardGap,
      cardW: best.cardW,
      cardH: best.cardH,
      tier: this._pickTier(best.cardW, best.cardH),
      targetPages: requestedPages,
      overflow: overflow || pages.length > requestedPages,
      pages
    };
  }

  _renderModal() {
    const hLang = this.store.getState().prefs.hostLang || 'ja';
    const { wants, offers } = this._getTargetItems();
    const total = wants.length + offers.length;

    this._el('#export-modal-title').textContent = t('exportModalTitle', hLang);
    const introEl = this._el('#export-intro');
    if (introEl) introEl.textContent = t('exportIntro', hLang);
    const detailsSummary = this._el('#export-details-summary');
    if (detailsSummary) detailsSummary.textContent = t('exportDetailsSummary', hLang);
    const usageTip = this._el('#export-usage-tip');
    if (usageTip) usageTip.textContent = t('exportUsageTip', hLang);
    const helpLbl = this._el('#lbl-export-help');
    if (helpLbl) helpLbl.textContent = t('btnHelpMore', hLang);
    const closeLbl = this._el('#lbl-export-close');
    if (closeLbl) closeLbl.textContent = t('btnClose', hLang);
    const ttlNote = this._el('#export-qr-ttl-note');
    if (ttlNote) ttlNote.textContent = t('exportQrTtlNote', hLang);
    const paperLbl = this._el('#lbl-export-paper');
    if (paperLbl) paperLbl.textContent = t('exportPaperLabel', hLang);
    this._el('#lbl-export-orient').textContent = t('exportOrientLabel', hLang);
    this._el('#lbl-export-fit').textContent = t('exportFitLabel', hLang);
    this._el('#lbl-export-land-layout').textContent = t('exportLandLayoutLabel', hLang);
    this._el('#lbl-export-list').textContent = t('exportListLabel', hLang);
    this._el('#lbl-export-scope').textContent = t('exportScopeLabel', hLang);
    const { primaryLang, subLang, showQrLangChoice } = this._getDisplayLangs();
    this._el('#lbl-export-primary-lang').textContent = t('exportPrimaryLangLabel', hLang);
    this._el('#lbl-export-sub-lang').textContent = t('exportSubLangLabel', hLang);
    this._el('#lbl-export-qr').textContent = t('exportQrLabel', hLang);

    const priSel = this._el('#select-export-primary-lang');
    if (priSel) {
      priSel.innerHTML = SUPPORTED_LANGS.map(
        (l) => `<option value="${l.code}">${l.flag} ${l.nativeName}</option>`
      ).join('');
      priSel.value = primaryLang;
    }

    const subSel = this._el('#select-export-sub-lang');
    if (subSel) {
      const subOptions = [
        `<option value="none">${t('exportSubLangNone', hLang)}</option>`,
        ...SUPPORTED_LANGS.filter((l) => l.code !== primaryLang).map(
          (l) => `<option value="${l.code}">${l.flag} ${l.nativeName}</option>`
        )
      ];
      subSel.innerHTML = subOptions.join('');
      subSel.value = this.opts.subLang && this.opts.subLang !== primaryLang ? this.opts.subLang : 'none';
    }

    const qrLangWrap = this._el('#export-qr-lang-wrap');
    if (qrLangWrap) {
      qrLangWrap.hidden = !showQrLangChoice;
      if (showQrLangChoice) {
        const qrLangLbl = this._el('#lbl-export-qr-lang');
        if (qrLangLbl) qrLangLbl.textContent = t('exportQrLangLabel', hLang);
        const priMeta = SUPPORTED_LANGS.find((l) => l.code === primaryLang);
        const subMeta = SUPPORTED_LANGS.find((l) => l.code === subLang);
        const btnPri = this._el('[data-exp-qr-lang="primary"]');
        const btnSub = this._el('[data-exp-qr-lang="sub"]');
        if (btnPri && priMeta) btnPri.textContent = `${priMeta.flag} ${priMeta.nativeName}`;
        if (btnSub && subMeta) btnSub.textContent = `${subMeta.flag} ${subMeta.nativeName}`;
      }
    }
    const titleLbl = this._el('#lbl-export-title');
    if (titleLbl) titleLbl.textContent = t('exportTitleLabel', hLang);
    const titleInput = this._el('#input-export-title');
    if (titleInput) {
      titleInput.placeholder = t('exportTitlePlaceholder', hLang);
      if (titleInput.value !== (this.opts.customTitle || '')) {
        titleInput.value = this.opts.customTitle || '';
      }
    }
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
    const targetPages = this._getTargetPages();
    this.opts.targetPages = targetPages;
    syncGroup('data-exp-paper', this._getPaperSpec().key);
    syncGroup('data-exp-orient', this.opts.orientation);
    syncGroup('data-exp-fit', this.opts.fitMode);
    syncGroup('data-exp-pages', targetPages);
    syncGroup('data-exp-land-layout', this.opts.landscapeLayout);

    const pageCountWrap = this._el('#export-page-count-wrap');
    if (pageCountWrap) {
      pageCountWrap.hidden = this.opts.fitMode !== 'onepage';
      this._els('[data-exp-pages]').forEach((btn) => {
        const n = Number(btn.dataset.expPages);
        if (Number.isFinite(n)) {
          btn.textContent = t('exportPageUnit', hLang, { n });
        }
      });
      const pageInput = this._el('#input-export-pages');
      if (pageInput) {
        if (document.activeElement !== pageInput && pageInput.value !== String(targetPages)) {
          pageInput.value = String(targetPages);
        }
        pageInput.classList.toggle('is-custom-active', targetPages > 4);
      }
      const btnDec = this._el('#btn-export-pages-dec');
      const btnInc = this._el('#btn-export-pages-inc');
      if (btnDec) btnDec.disabled = this.isExporting || targetPages <= 1;
      if (btnInc) btnInc.disabled = this.isExporting || targetPages >= 20;
    }
    syncGroup('data-exp-list', this.opts.listTarget);
    syncGroup('data-exp-scope', this.opts.scope);
    const qrStats = this.store.getQrTargetStats();
    const prefs = this.store.getState().prefs || {};
    const kvReady = false; // proto.16: personal-KV issuance abolished
    const needsCloudQr = qrStats.isOverMax || Boolean(prefs.useCloudBoardQr);
    const qrBlockedNoKv = needsCloudQr && !kvReady && !isServerLoggedIn();
    if (qrBlockedNoKv && this.opts.includeQr) {
      this.opts.includeQr = false;
    }
    const btnQrOn = this._el('[data-exp-qr="on"]');
    if (btnQrOn) btnQrOn.disabled = qrBlockedNoKv;
    const qrKvNote = this._el('#export-qr-kv-note');
    if (qrKvNote) {
      qrKvNote.hidden = !qrBlockedNoKv;
      if (qrBlockedNoKv) {
        qrKvNote.textContent = t('exportQrNeedKvNote', hLang, { total: qrStats.total, max: qrStats.max });
      }
    }
    if (!qrBlockedNoKv) this.qrNoQrAcknowledged = false;
    const qrBlockedBox = this._el('#export-qr-blocked-box');
    if (qrBlockedBox) {
      const showChoice = qrBlockedNoKv && !this.qrNoQrAcknowledged;
      qrBlockedBox.hidden = !showChoice;
      if (showChoice) {
        const txt = this._el('#export-qr-blocked-text');
        if (txt) txt.textContent = t('exportQrBlockedChoice', hLang, { total: qrStats.total, max: qrStats.max });
        const btnWithout = this._el('#btn-export-qr-without');
        if (btnWithout) btnWithout.textContent = t('exportQrPrintWithoutBtn', hLang);
        const btnSettings = this._el('#btn-export-qr-settings');
        if (btnSettings) btnSettings.textContent = t('exportQrGoSettingsBtn', hLang);
      }
    }
    syncGroup('data-exp-qr-lang', this.opts.qrLangChoice || 'primary');
    const activeTtl = EXPORT_QR_TTL_PRESETS.includes(Number(this.opts.qrTtlSeconds))
      ? Number(this.opts.qrTtlSeconds)
      : DEFAULT_BOARD_QR_TTL_SEC;
    this.opts.qrTtlSeconds = activeTtl;
    syncGroup('data-exp-qr', this.opts.includeQr ? 'on' : 'off');
    syncGroup('data-exp-ttl', String(activeTtl));

    const canBoardInbox = Boolean(this.opts.includeQr && (kvReady || isServerLoggedIn()));
    if (!canBoardInbox && this.opts.includeBoardInbox) {
      this.opts.includeBoardInbox = false;
    }
    const inboxWrap = this._el('#export-qr-inbox-wrap');
    if (inboxWrap) {
      inboxWrap.hidden = !canBoardInbox;
      const chk = this._el('#chk-export-qr-inbox');
      const lbl = this._el('#lbl-export-qr-inbox');
      const warn = this._el('#export-qr-inbox-warn');
      if (chk) chk.checked = Boolean(this.opts.includeBoardInbox);
      if (lbl) lbl.textContent = t('exportQrInboxLabel', hLang);
      if (warn) {
        warn.hidden = !this.opts.includeBoardInbox;
        warn.textContent = t('exportQrInboxWarn', hLang);
      }
    }

    const hasPersonalMedia = [...wants, ...offers].some((it) => Boolean(it?.customImageId || it?.bgImageId));
    const showQrTtl = Boolean(this.opts.includeQr && (kvReady || isServerLoggedIn()) && (needsCloudQr || this.opts.includeBoardInbox || hasPersonalMedia));
    const ttlWrap = this._el('#export-qr-ttl-wrap');
    if (ttlWrap) {
      ttlWrap.hidden = !showQrTtl;
      const ttlLbl = this._el('#lbl-export-qr-ttl');
      if (ttlLbl) ttlLbl.textContent = t('qrTtlLabel', hLang);
    }

    const setTxt = (sel, key) => {
      const el = this._el(sel);
      if (el) el.textContent = t(key, hLang);
    };
    setTxt('[data-exp-paper="a4"]', 'exportPaperA4');
    setTxt('[data-exp-paper="b5"]', 'exportPaperB5');
    setTxt('[data-exp-paper="letter"]', 'exportPaperLetter');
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
    setTxt('[data-exp-qr="on"]', 'exportQrOn');
    setTxt('[data-exp-qr="off"]', 'exportQrOff');
    setTxt('[data-exp-ttl="21600"]', 'qrTtl6h');
    setTxt('[data-exp-ttl="86400"]', 'qrTtl1d');
    setTxt('[data-exp-ttl="259200"]', 'qrTtl3d');
    setTxt('[data-exp-ttl="604800"]', 'qrTtl7d');
    setTxt('[data-exp-ttl="1209600"]', 'qrTtl14d');
    setTxt('[data-exp-ttl="2592000"]', 'qrTtl30d');

    const effOrient = this._resolveOrientation(total);
    const showLandLayout =
      effOrient === 'landscape' &&
      this.opts.fitMode === 'onepage' &&
      targetPages === 1 &&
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
      const paperLabel = this._getPaperSpec().label;
      const orientText = `${paperLabel} ${t(
        effOrient === 'landscape' ? 'exportOrientLandscape' : 'exportOrientPortrait',
        hLang
      )}`;
      let detail = '';
      let isTinyCard = false;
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
      } else if (targetPages > 1) {
        const plan = this._computeTargetPagePlan(wants, offers, this.opts);
        const actualPages = plan.pages.length;
        const sumKey =
          actualPages > targetPages
            ? 'exportSummaryTargetOver'
            : actualPages < targetPages
              ? 'exportSummaryTargetUnder'
              : 'exportSummaryTargetPages';
        if (actualPages > targetPages) {
          summaryEl.classList.add('is-warn');
        }
        if (plan.cardH < 56) {
          isTinyCard = true;
        }
        detail = t(sumKey, hLang, {
          total,
          w: wants.length,
          o: offers.length,
          orient: orientText,
          cols: plan.cols,
          pages: actualPages,
          target: targetPages
        });
      } else {
        const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
        if (layout.cardH < 56) {
          isTinyCard = true;
        }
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
      if (isTinyCard) {
        summaryEl.classList.add('is-warn');
        detail = `${detail} ${t('exportSummaryTinyWarn', hLang)}`;
      }
      if (this.opts.includeQr) {
        const m = this._getLShapeMetrics({
          paperSize: this.opts.paperSize,
          orientation: this.opts.orientation,
          totalCount: total,
          includeQr: true,
          freeText: this.opts.freeText
        });
        const qrCm = (m.qrImgSize / m.pageW) * (m.pdfPtW / 72) * 2.54;
        detail = `${detail}\n${t('exportQrSizeNote', hLang, { cm: qrCm.toFixed(1) })}`;
        if (this._getPaperSpec().key === 'b5') {
          detail = `${detail}\n⚠️ ${t('exportB5QrWarn', hLang)}`;
        }
      }
      if (qrStats.isOverMax) {
        if (kvReady && this.opts.includeQr) {
          detail = `${detail}\n${t('exportQrCloudReadyNote', hLang, { total: qrStats.total, max: qrStats.max })}`;
        } else if (qrBlockedNoKv && this.qrNoQrAcknowledged) {
          detail = `${detail}\n${t('exportQrWithoutNote', hLang)}`;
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
    const lblCompact = this._el('#lbl-export-compact-labels');
    if (lblCompact) lblCompact.textContent = t('exportOptCompactLabels', hLang);
    const lblHeroPop = this._el('#lbl-export-hero-pop');
    if (lblHeroPop) lblHeroPop.textContent = t('exportOptHeroPop', hLang);
    const lblUnownGrp = this._el('#lbl-export-unown-group');
    if (lblUnownGrp) lblUnownGrp.textContent = t('exportOptUnownGroup', hLang);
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
      const opts = { form: it.form, gmax: it.gmax, gender: it.gender };
      const url = resolveCustomImage(it) || getArtworkUrl(it.dex, it.shiny, opts);
      if (url && !seen.has(url) && !this.imageCache.get(url)) {
        seen.add(url);
        uniqueTargets.push({ dex: it.dex, shiny: Boolean(it.shiny), form: it.form, gmax: Boolean(it.gmax), gender: it.gender || '', url });
      }
      const bgUrl = resolveBgImage(it);
      if (bgUrl && !seen.has(bgUrl) && !this.imageCache.get(bgUrl)) {
        seen.add(bgUrl);
        uniqueTargets.push({ dex: 0, shiny: false, form: 'normal', gmax: false, url: bgUrl });
      }
    }
    if (!uniqueTargets.length) return;

    let done = 0;
    const total = uniqueTargets.length;
    const concurrency = 6;
    let cursor = 0;

    const resolveTarget = async (target, timeoutBase) => {
      const opts = { form: target.form, gmax: target.gmax, gender: target.gender };
      let img = await fetchImageElement(target.url, timeoutBase);
      if (!img && target.shiny) {
        const fallbackUrl = getNormalArtworkUrl(target.dex, opts);
        if (fallbackUrl && fallbackUrl !== target.url) {
          img = await fetchImageElement(fallbackUrl, timeoutBase);
        }
      }
      if (!img && (target.form || target.gmax)) {
        const baseArtUrl = getNormalArtworkUrl(target.dex);
        if (baseArtUrl && baseArtUrl !== target.url) {
          img = await fetchImageElement(baseArtUrl, timeoutBase);
        }
      }
      if (!img) {
        const spriteUrl = getSpriteUrl(target.dex, target.shiny, opts) || getSpriteUrl(target.dex, false);
        if (spriteUrl && spriteUrl !== target.url) {
          img = await fetchImageElement(spriteUrl, timeoutBase);
        }
      }
      if (!img && target.dex && !shouldUseSilhouette()) {
        // Conventional artwork fallback only when images are opted in.
        // In silhouette mode a failed silhouette stays blank/badge so
        // exports never silently contain real artwork.
        const conventionalUrl = getNormalArtworkUrl(target.dex, { ...opts, conventional: true });
        if (conventionalUrl && conventionalUrl !== target.url) {
          img = await fetchImageElement(conventionalUrl, timeoutBase);
        }
      }
      return img;
    };

    const missed = [];
    const worker = async () => {
      while (cursor < uniqueTargets.length) {
        const idx = cursor++;
        const target = uniqueTargets[idx];
        const img = await resolveTarget(target, 7500);
        if (img) {
          this.imageCache.set(target.url, img);
        } else {
          missed.push(target);
        }
        done++;
        if (onProgress) onProgress(done, total);
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, uniqueTargets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    // Second pass with lower concurrency for any temporarily failed images
    if (missed.length && (typeof navigator === 'undefined' || navigator.onLine)) {
      for (const target of missed) {
        const img = await resolveTarget(target, 10000);
        if (img) {
          this.imageCache.set(target.url, img);
        }
      }
    }
  }

  async _generateHostQrCanvas() {
    if (!this.opts.includeQr) return null;
    const state = this.store.getState();
    const { qrLang } = this._getDisplayLangs();
    // Pin printed-board snapshot so trip-time list edits don't evict it from history
    const { hostUid, snapId, activeWants, activeOffers } = this.store.saveQrSnapshot({ pinned: true });
    const baseUrl = window.location.origin + window.location.pathname;

    const qrStats = this.store.getQrTargetStats();
    const prefs = state.prefs || {};
    const kvReady = false; // proto.16: personal-KV issuance abolished
    const needsCloudQr = qrStats.isOverMax || Boolean(prefs.useCloudBoardQr);
    const loggedIn = isServerLoggedIn();
    // Printed QR: a server share replaces the KV cloud board / board
    // inbox when logged in and the QR needs the cloud (81+ / link mode),
    // the host opted into receiving guest wishes, or the lists use
    // custom/background images the guest should see (proto.19: embedded
    // in the share payload). Otherwise the printed QR stays the
    // never-expiring offline form.
    const hasPersonalMedia = [...activeWants, ...activeOffers].some((it) => Boolean(it?.customImageId || it?.bgImageId || it?.customImage || it?.bgImage));
    const useServerShare = loggedIn && (needsCloudQr || Boolean(this.opts.includeBoardInbox) || hasPersonalMedia);
    if (needsCloudQr && !kvReady && !loggedIn) return null;

    const encoded = await encodeHostPayload({
      hostUid,
      snapId,
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang,
      wants: activeWants,
      offers: activeOffers
    });

    const catalogBaseUrl = resolveCatalogManifestBaseUrl(state.prefs);
    const catalogRef = catalogBaseUrl
      ? buildCatalogQrRef({ catalogBaseUrl, wants: activeWants, offers: activeOffers })
      : '';

    const BOARD_TTL_SEC = EXPORT_QR_TTL_PRESETS.includes(Number(this.opts.qrTtlSeconds))
      ? Number(this.opts.qrTtlSeconds)
      : DEFAULT_BOARD_QR_TTL_SEC;
    const BOARD_MIN_REMAINING_MS = Math.max(60000, Math.round(BOARD_TTL_SEC * 0.7 * 1000));
    const expiryCandidates = [];
    const warnings = [];
    const hLang = state.prefs.hostLang || 'ja';

    let boardRef = '';
    let shareId = '';
    if (useServerShare) {
      const shareMedia = await buildCompressedMediaBundle({
        wants: activeWants, offers: activeOffers,
        customImages: state.customImages || {}, bgImages: state.bgImages || {}
      });
      const share = await ensureServerShare({
        payloadToken: encoded.token,
        catalogRef,
        mediaBundle: shareMedia,
        ttlSeconds: BOARD_TTL_SEC,
        minRemainingMs: BOARD_MIN_REMAINING_MS,
        label: state.profile.nickname || null
      });
      if (share.ok && share.shareId) {
        shareId = share.shareId;
        if (Number(share.mediaDropped) > 0) {
          warnings.push(t('toastShareMediaTrimmed', hLang, { n: share.mediaDropped }));
        }
        if (Number(share.expiresAt) > 0) expiryCandidates.push(Number(share.expiresAt));
      } else if (needsCloudQr && !kvReady) {
        warnings.push(t(share.reason === 'too_many' ? 'toastServerShareTooMany' : 'toastServerShareFailed', hLang));
        return { canvas: null, expiresAt: 0, hasInbox: false, warnings };
      } else {
        // Fall through to KV / offline below.
        warnings.push(t('toastServerShareFallback', hLang));
      }
    }
    if (!shareId && needsCloudQr) {
      const pub = await publishCloudBoard({
        workerUrl: prefs.mediaWorkerUrl,
        apiKey: prefs.mediaApiKey || '',
        payloadToken: encoded.token,
        catalogRef,
        history: this.store.getCloudBoardHistory(),
        maxHistory: CLOUD_BOARD_HISTORY_LIMIT,
        ttlSeconds: BOARD_TTL_SEC,
        minRemainingMs: BOARD_MIN_REMAINING_MS
      });
      if (!pub.ok || !pub.boardRef) {
        const errKey =
          pub.reason === 'shared_owner_required' ? 'toastSharedKvOwnerRequired' :
          pub.reason === 'auth' ? 'toastCloudBoardAuthError' :
          pub.reason === 'too_large' ? 'toastCloudBoardTooLarge' :
          pub.reason === 'unsupported' ? 'toastCloudBoardUnsupported' :
          'toastCloudBoardPublishError';
        warnings.push(t(errKey, hLang));
        return { canvas: null, expiresAt: 0, hasInbox: false, warnings };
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
          ttlSeconds: pub.ttlSeconds || BOARD_TTL_SEC
        }, CLOUD_BOARD_HISTORY_LIMIT);
      }
    }
    let mediaRef = '';
    if (false) { // proto.16: personal-KV media upload abolished (guest m= reading remains)
      const cachedBoard = typeof this.store.getMediaCache === 'function' ? this.store.getMediaCache('board') : null;
      const up = await uploadMediaBundle({
        workerUrl: state.prefs.mediaWorkerUrl,
        apiKey: state.prefs.mediaApiKey || '',
        wants: activeWants,
        offers: activeOffers,
        customImages: state.customImages || {},
        bgImages: state.bgImages || {},
        ttlSeconds: BOARD_TTL_SEC,
        cachedEntry: cachedBoard,
        reuseWindowMs: 0,
        minRemainingMs: BOARD_MIN_REMAINING_MS
      });
      if (up.ok && up.mediaRef) {
        mediaRef = up.mediaRef;
        if (Number(up.expiresAt) > 0) expiryCandidates.push(Number(up.expiresAt));
        if (!up.reused && up.id) {
          if (typeof this.store.setLastBoardMediaId === 'function') {
            this.store.setLastBoardMediaId(up.id);
          }
          if (typeof this.store.setMediaCache === 'function') {
            this.store.setMediaCache('board', {
              id: up.id,
              hash: up.hash,
              baseUrl: up.baseUrl,
              createdAt: up.createdAt,
              expiresAt: up.expiresAt,
              ttlSeconds: up.ttlSeconds || BOARD_TTL_SEC
            });
          }
        }
      } else if (!up.skipped) {
        const msgKey =
          up.reason === 'no_key' ? 'toastMediaNoKey' :
          up.reason === 'shared_owner_required' ? 'toastSharedKvOwnerRequired' :
          up.reason === 'auth' ? 'toastMediaAuthError' :
          up.reason === 'too_large' ? 'toastMediaTooLarge' :
          'toastMediaUploadFallback';
        warnings.push(t(msgKey, hLang));
      }
    }

    let inboxRef = '';
    if (!shareId && this.opts.includeBoardInbox && kvReady) {
      const ibx = await ensureBoardInbox({
        isProto: IS_PROTO,
        workerUrl: prefs.mediaWorkerUrl,
        apiKey: prefs.mediaApiKey || '',
        ttlSeconds: BOARD_TTL_SEC,
        minRemainingMs: BOARD_MIN_REMAINING_MS,
        legacyOwner: Boolean(prefs.sharedKvEnabled && prefs.sharedKvLegacyOwner)
      });
      if (ibx.ok && ibx.inboxRef) {
        inboxRef = ibx.inboxRef;
        if (Number(ibx.expiresAt) > 0) expiryCandidates.push(Number(ibx.expiresAt));
      } else {
        const ibxWarnKey = ibx.reason === 'shared_owner_required'
          ? 'toastSharedKvOwnerRequired'
          : ibx.reason === 'shared_registry_unavailable'
            ? 'toastSharedKvRegistryUnavailable'
            : ibx.reason === 'storage_failed'
              ? 'toastExportInboxStorageFailed'
              : 'toastExportInboxFailed';
        warnings.push(t(ibxWarnKey, hLang));
      }
    }

    const res = await buildHostShareUrl({
      baseUrl,
      hostUid,
      snapId,
      nickname: state.profile.nickname || '',
      hostLang: state.prefs.hostLang,
      partnerLang: qrLang,
      wants: activeWants,
      offers: activeOffers,
      mediaRef,
      catalogRef: boardRef || shareId ? '' : catalogRef,
      inboxRef,
      boardRef,
      shareId,
      preEncoded: encoded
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
    const expiresAt = expiryCandidates.length ? Math.min(...expiryCandidates) : 0;
    return {
      canvas: qrCanvas,
      expiresAt,
      ttlSeconds: BOARD_TTL_SEC,
      hasInbox: Boolean(inboxRef || shareId),
      warnings
    };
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

  _drawQrBlock(ctx, { x, y, w, h, qrImgSize, qrCanvas, qrExpiresAt = 0, qrTtlSeconds = 0, qrHasInbox = false, primaryLang, subLang, qrLang }) {
    if (!qrCanvas) return;
    const cx = x + w / 2;
    const expIso = formatExpiryDateIso(qrExpiresAt, { includeTime: Number(qrTtlSeconds) > 0 && Number(qrTtlSeconds) < 86400 });
    const expText = expIso ? `EXP ${expIso}` : '';
    const isCompactQr = w < 140;

    rrectPath(ctx, x, y + 3, w, h, 10);
    ctx.fillStyle = '#14171F';
    ctx.fill();

    rrectPath(ctx, x, y, w, h, 10);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#14171F';
    ctx.stroke();

    ctx.textBaseline = 'top';
    let qy = y + 15;
    if (expText && isCompactQr) {
      // Compact Cloud Board QR (w=123, h=176/190): 2 crisp centered header lines above 113x113 QR
      ctx.font = `900 8.5px ${FONT_MONO}`;
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'center';
      ctx.fillText('HOST QR', cx, y + 3);

      ctx.font = `700 7.6px ${FONT_MONO}`;
      ctx.fillStyle = qrHasInbox ? '#0F766E' : '#475569';
      ctx.fillText(expText, cx, y + 12.5);
      qy = y + 23;
    } else if (expText) {
      // Wide QR (w=199, h=242/250): HOST QR left + EXP YYYY-MM-DD right on single header row
      ctx.font = `900 9.2px ${FONT_MONO}`;
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'left';
      ctx.fillText('HOST QR', x + 7, y + 3.5);

      ctx.font = `700 8.2px ${FONT_MONO}`;
      ctx.fillStyle = qrHasInbox ? '#0F766E' : '#475569';
      ctx.textAlign = 'right';
      ctx.fillText(expText, x + w - 7, y + 4);
      ctx.textAlign = 'left';
    } else {
      // Pure offline QR (no cloud expiry): centered HOST QR only
      ctx.font = `900 9.5px ${FONT_MONO}`;
      ctx.fillStyle = '#0F172A';
      ctx.textAlign = 'center';
      ctx.fillText('HOST QR', cx, y + 3.5);
    }

    const padQr = Math.round((w - qrImgSize) / 2);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x + padQr, qy, qrImgSize, qrImgSize);
    ctx.drawImage(qrCanvas, x + padQr, qy, qrImgSize, qrImgSize);
    ctx.restore();

    const hasSub = subLang && subLang !== primaryLang;
    const qrHintLang = qrLang || (hasSub ? subLang : primaryLang);
    const otherLang = hasSub ? (qrHintLang === primaryLang ? subLang : primaryLang) : '';
    const qrHint = t('pdfQrScanHint', qrHintLang);
    const qrHintSub = otherLang ? t('pdfQrScanHint', otherLang) : '';
    const hy = qy + qrImgSize + 4;
    const hh = Math.max(24, y + h - hy - 4);
    const boxPadX = isCompactQr ? 4 : 5;
    rrectPath(ctx, x + boxPadX, hy, w - boxPadX * 2, hh, 6);
    ctx.fillStyle = '#EFF6FF';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#93C5FD';
    ctx.stroke();

    const textMaxW = Math.max(40, w - boxPadX * 2 - 6);
    const innerH = Math.max(14, hh - 4);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (qrHintSub && qrHintSub !== qrHint && hh >= 26) {
      const startPri = isCompactQr ? 7.4 : 8.4;
      const minPri = isCompactQr ? 5.2 : 6.0;
      const startSub = isCompactQr ? 6.8 : 7.8;
      const minSub = isCompactQr ? 5.0 : 5.8;
      const maxLinesEach = 2;

      let priFit = fitQrHintBlock(ctx, qrHint, { maxWidth: textMaxW, maxLines: maxLinesEach, startFont: startPri, minFont: minPri });
      let subFit = fitQrHintBlock(ctx, qrHintSub, { maxWidth: textMaxW, maxLines: maxLinesEach, startFont: startSub, minFont: minSub });

      // Shrink proportionally if combined line height exceeds box height
      const lineFactor = 1.2;
      const langGap = 1.5;
      let totalH = priFit.lines.length * (priFit.font * lineFactor) + subFit.lines.length * (subFit.font * lineFactor) + langGap;
      if (totalH > innerH) {
        const scaleDown = innerH / totalH;
        const nextPri = Math.max(4.8, Math.floor(priFit.font * scaleDown * 10) / 10);
        const nextSub = Math.max(4.6, Math.floor(subFit.font * scaleDown * 10) / 10);
        priFit = fitQrHintBlock(ctx, qrHint, { maxWidth: textMaxW, maxLines: maxLinesEach, startFont: nextPri, minFont: 4.8 });
        subFit = fitQrHintBlock(ctx, qrHintSub, { maxWidth: textMaxW, maxLines: maxLinesEach, startFont: nextSub, minFont: 4.6 });
        totalH = priFit.lines.length * (priFit.font * lineFactor) + subFit.lines.length * (subFit.font * lineFactor) + langGap;
      }

      const priLH = priFit.font * lineFactor;
      const subLH = subFit.font * lineFactor;
      let curY = hy + (hh - totalH) / 2;

      ctx.font = `700 ${priFit.font}px ${FONT_UI}`;
      ctx.fillStyle = '#1E40AF';
      for (const line of priFit.lines) {
        ctx.fillText(line, cx, curY + priLH / 2);
        curY += priLH;
      }
      curY += langGap;
      ctx.font = `700 ${subFit.font}px ${FONT_UI}`;
      ctx.fillStyle = '#3B82F6';
      for (const line of subFit.lines) {
        ctx.fillText(line, cx, curY + subLH / 2);
        curY += subLH;
      }
    } else {
      const startFont = isCompactQr ? 8.2 : 9.0;
      const minFont = isCompactQr ? 5.6 : 6.6;
      const maxLines = isCompactQr ? 3 : 2;
      let fit = fitQrHintBlock(ctx, qrHint, { maxWidth: textMaxW, maxLines, startFont, minFont });
      const lineFactor = 1.24;
      let totalH = fit.lines.length * (fit.font * lineFactor);
      if (totalH > innerH) {
        const nextFont = Math.max(5.2, Math.floor(fit.font * (innerH / totalH) * 10) / 10);
        fit = fitQrHintBlock(ctx, qrHint, { maxWidth: textMaxW, maxLines, startFont: nextFont, minFont: 5.2 });
        totalH = fit.lines.length * (fit.font * lineFactor);
      }
      const lh = fit.font * lineFactor;
      let curY = hy + (hh - totalH) / 2;
      ctx.font = `700 ${fit.font}px ${FONT_UI}`;
      ctx.fillStyle = '#1E40AF';
      for (const line of fit.lines) {
        ctx.fillText(line, cx, curY + lh / 2);
        curY += lh;
      }
    }
    ctx.textAlign = 'left';
  }

  _drawPageHeader(ctx, { x, y, w, h, isFirst, pageNum, totalPages, wantsCount, offersCount, isLand, primaryLang, freeText, customTitle }) {
    const state = this.store.getState();
    const nick = String(state.profile.nickname || '').trim();
    const dateStr = new Date().toISOString().slice(0, 10);
    const wantLabel = t('tabWant', primaryLang);
    const offerLabel = t('tabOffer', primaryLang);
    const titleText = String(customTitle || '').trim() || 'PokéTrade Board';

    if (!isFirst) {
      rrectPath(ctx, x, y, w, h, 8);
      ctx.fillStyle = '#F6F4EE';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#14171F';
      ctx.stroke();

      const pageReserve = totalPages > 1 ? 52 : 12;
      const nickReserve = nick ? 136 : 0;
      drawPokeballIcon(ctx, x + 16, y + h / 2, 7.5);
      ctx.font = `900 13px ${FONT_UI}`;
      ctx.fillStyle = '#14171F';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const maxTitleW = Math.max(120, w - 34 - pageReserve - nickReserve);
      const drawnTitle = truncateText(ctx, titleText, maxTitleW);
      ctx.fillText(drawnTitle, x + 28, y + h / 2);

      if (nick) {
        const titleW = ctx.measureText(drawnTitle).width;
        const px = x + 36 + titleW;
        const availNickW = Math.max(0, (x + w - pageReserve) - px - 6);
        if (availNickW >= 44) {
          ctx.font = `800 10px ${FONT_UI}`;
          const nw = Math.min(180, availNickW, ctx.measureText(nick).width + 16);
          rrectPath(ctx, px, y + h / 2 - 9, nw, 18, 9);
          ctx.fillStyle = '#E0F7F4';
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = '#0F766E';
          ctx.stroke();
          ctx.fillStyle = '#064E3B';
          ctx.fillText(truncateText(ctx, nick, nw - 12), px + 8, y + h / 2);
        }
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

    rrectPath(ctx, x, y + 3, w, h, 10);
    ctx.fillStyle = '#14171F';
    ctx.fill();

    rrectPath(ctx, x, y, w, h, 10);
    ctx.fillStyle = '#F6F4EE';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#14171F';
    ctx.stroke();

    const msg = String(freeText || '').trim();
    const lx = x + 14;
    const rx = x + w - 14;

    if (isLand) {
      const countLine = `${wantLabel} ${wantsCount} / ${offerLabel} ${offersCount}`;
      ctx.font = `800 11.5px ${FONT_MONO}`;
      const countW = Math.max(130, ctx.measureText(countLine).width + 18);

      const titleY = y + 20;
      drawPokeballIcon(ctx, lx + 9, titleY, 9);
      ctx.font = `900 18px ${FONT_UI}`;
      ctx.fillStyle = '#14171F';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const maxLandTitleW = msg
        ? Math.max(150, Math.min(270, (rx - countW) - (lx + 24) - 180))
        : Math.max(180, (rx - countW) - (lx + 24) - 12);
      const drawnLandTitle = truncateText(ctx, titleText, maxLandTitleW);
      ctx.fillText(drawnLandTitle, lx + 24, titleY);
      const landTitleEnd = lx + 24 + ctx.measureText(drawnLandTitle).width + 14;

      const subY = y + h - 15;
      ctx.font = `700 11px ${FONT_MONO}`;
      ctx.fillStyle = '#0F766E';
      const hostInfo = nick ? `${nick} · ${dateStr}` : dateStr;
      ctx.fillText(truncateText(ctx, hostInfo, Math.max(200, landTitleEnd - lx)), lx, subY);

      ctx.font = `800 11.5px ${FONT_MONO}`;
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'right';
      ctx.fillText(countLine, rx, totalPages > 1 ? y + h - 15 : y + h / 2);
      if (totalPages > 1) {
        ctx.font = `700 10px ${FONT_MONO}`;
        ctx.fillStyle = '#64748B';
        ctx.fillText(`${pageNum}/${totalPages}`, rx, y + 16);
      }
      ctx.textAlign = 'left';

      if (msg) {
        const leftEnd = Math.max(lx + 220, landTitleEnd);
        const msgW = (rx - countW) - leftEnd - 12;
        if (msgW >= 140) {
          this._drawCenteredMessageBox(ctx, {
            x: leftEnd,
            y: y + (h - 36) / 2,
            w: msgW,
            h: 36,
            text: msg
          });
        }
      }
      return;
    }

    const titleY = y + 21;
    const pageBadgeW = totalPages > 1 ? 38 : 0;
    const rightLimit = rx - pageBadgeW;

    drawPokeballIcon(ctx, lx + 9, titleY, 9.5);
    ctx.font = `900 19px ${FONT_UI}`;
    ctx.fillStyle = '#14171F';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const maxPortraitTitleW = Math.max(140, rightLimit - (lx + 25) - (nick ? 96 : 4));
    const brandText = truncateText(ctx, titleText, maxPortraitTitleW);
    ctx.fillText(brandText, lx + 25, titleY);

    if (nick) {
      const bw = ctx.measureText(brandText).width;
      const pillX = lx + 34 + bw;
      const maxPillW = Math.max(0, rightLimit - pillX);
      if (maxPillW > 44) {
        ctx.font = `800 11px ${FONT_UI}`;
        const label = truncateText(ctx, nick, maxPillW - 18);
        const pw = ctx.measureText(label).width + 16;
        rrectPath(ctx, pillX, titleY - 10, pw, 20, 10);
        ctx.fillStyle = '#E0F7F4';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#0F766E';
        ctx.stroke();
        ctx.fillStyle = '#064E3B';
        ctx.fillText(label, pillX + 8, titleY);
      }
    }

    if (totalPages > 1) {
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'right';
      ctx.fillText(`${pageNum}/${totalPages}`, rx, titleY);
      ctx.textAlign = 'left';
    }

    const metaY = titleY + 23;
    ctx.font = `700 11.5px ${FONT_MONO}`;
    ctx.fillStyle = '#434A59';
    const metaStr = `${dateStr} · ${wantLabel} ${wantsCount} / ${offerLabel} ${offersCount}`;
    ctx.fillText(truncateText(ctx, metaStr, w - 28), lx, metaY);

    if (msg) {
      this._drawCenteredMessageBox(ctx, {
        x: lx,
        y: metaY + 13,
        w: w - 28,
        h: 26,
        text: msg
      });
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
        ? { r: 10, pad: 6, bw: 1.5, sh: 2.5, ico: 16, nameP: 12, nameS: 9.5, pill: 9, chip: 8.5, qty: 11, bgFont: 8.2, bgMaxLines: 3 }
        : tier === 'tier-md'
          ? { r: 8, pad: 5, bw: 1.5, sh: 2, ico: 14, nameP: 10.5, nameS: 8.5, pill: 8, chip: 7.5, qty: 10, bgFont: 7.4, bgMaxLines: 3 }
          : tier === 'tier-sm'
            ? { r: 7, pad: 4, bw: 1.25, sh: 1.5, ico: 12, nameP: 9.5, nameS: 7.5, pill: 7.5, chip: 7, qty: 9, bgFont: 6.7, bgMaxLines: 2 }
            : { r: 6, pad: 3, bw: 1.0, sh: 1, ico: 10.5, nameP: 8.5, nameS: 0, pill: 7, chip: 6.5, qty: 8.5, bgFont: 6.0, bgMaxLines: 2 };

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

    const ix = x + cfg.pad;
    const iw = w - cfg.pad * 2;
    const topY = y + cfg.pad;
    const rightEdge = x + w - cfg.pad;

    const names = item.name || (this.pokedex ? this.pokedex.getNames(item.dex) : null) || {};
    const pNameBase = names[primaryLang] || names.en || `#${item.dex}`;
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const pName = (isUnown && !item._unownGrouped) ? `${pNameBase} (${item.form})` : pNameBase;
    const sName = names[subLang] || names.en || '';
    const showSub = Boolean(cfg.nameS > 0 && subLang && subLang !== primaryLang && sName && sName !== pNameBase);

    const formP = resolveDisplayForm(item, primaryLang);
    const showFormPill = Boolean(formP && !isUnown);
    const badgeBaseH = Math.max(11, Math.min(cfg.ico, Math.ceil(cfg.pill + 3.5)));
    const formPillH = showFormPill ? badgeBaseH : 0;

    const rawBgLabel = resolveBgLabel(item);
    const bgLabelText = this.compactLabelMode ? shortenExportBgLabel(rawBgLabel) : rawBgLabel;
    const noteText = String(item.note || '').trim();
    const moveLabel = stripLeadingEmoji(t('attrMove', primaryLang)) || t('attrMove', primaryLang);
    let chipText = '';
    if (cfg.chip > 0) {
      if (noteText) chipText = noteText;
      else if (item.move) chipText = moveLabel;
    }

    const namePHeight = Math.ceil(cfg.nameP * 1.26);
    const nameSHeight = showSub ? Math.ceil(cfg.nameS * 1.2) : 0;
    const footH = namePHeight + nameSHeight;
    const footTop = y + cardH - cfg.pad - footH;

    // Plan B adaptive dex pill metrics:
    // Keep 0025 pill inline before name if name fits with <=10% shrink; otherwise move pill right above name
    const dexNum = item.isOther ? '' : formatDexNumber(item.dex);
    const gSym = item.gender === 'm' ? '♂' : item.gender === 'f' ? '♀' : '';
    const dexFont = Math.max(6.2, Math.round(cfg.nameP * 0.72 * 10) / 10);
    const dexPadX = tier === 'tier-xs' ? 2.2 : tier === 'tier-sm' ? 2.6 : 3.2;
    const dexGap = tier === 'tier-xs' ? 2.5 : 3.5;
    const dexH = Math.max(9.2, Math.min(namePHeight - 1, Math.ceil(cfg.nameP * 0.94)));
    let dexW = 0;
    if (dexNum) {
      ctx.font = `700 ${dexFont}px ${FONT_MONO}`;
      dexW = Math.ceil(ctx.measureText(dexNum).width + dexPadX * 2);
    }
    ctx.font = `900 ${cfg.nameP}px ${FONT_UI}`;
    const pNameFullW = ctx.measureText(pName).width;
    const baseGReserve = gSym ? Math.ceil(cfg.nameP * 1.05) + 2 : 0;
    const inlineSubAvailW = Math.max(14, iw - (dexNum ? dexW + dexGap : 0));
    const inlineAvailW = Math.max(14, inlineSubAvailW - baseGReserve);
    let sNameFullW = 0;
    if (showSub) {
      ctx.font = `700 ${cfg.nameS}px ${FONT_UI}`;
      sNameFullW = ctx.measureText(sName).width;
    }
    const dexMovesAbove = Boolean(
      dexNum && (pNameFullW * 0.90 > inlineAvailW || (showSub && sNameFullW * 0.78 > inlineSubAvailW))
    );
    const hasMetaRow = showFormPill || dexMovesAbove;
    const metaRowH = hasMetaRow ? (showFormPill ? Math.max(formPillH, dexMovesAbove ? dexH : 0) : dexH) : 0;

    const bgImgUrl = resolveBgImage(item);
    const bgImg = bgImgUrl ? this.imageCache.get(bgImgUrl) || null : null;
    if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
      ctx.save();
      rrectPath(ctx, x, y, w, cardH, cfg.r);
      ctx.clip();
      const bScale = Math.max(w / bgImg.naturalWidth, cardH / bgImg.naturalHeight);
      const bw = bgImg.naturalWidth * bScale;
      const bh = bgImg.naturalHeight * bScale;
      ctx.globalAlpha = isMuted ? 0.45 : 0.85;
      ctx.drawImage(bgImg, x + (w - bw) / 2, y + (cardH - bh) / 2, bw, bh);

      // Start bottom fade right at the top edge of the Pokémon name (below Costume/Form badge)
      const fadeTop = Math.max(y + cardH * 0.66, footTop - 4);
      const fadeH = Math.max(1, y + cardH - fadeTop);
      const fadeGrad = ctx.createLinearGradient(x, fadeTop, x, y + cardH);
      fadeGrad.addColorStop(0, isShiny ? 'rgba(255,251,235,0)' : 'rgba(255,255,255,0)');
      fadeGrad.addColorStop(0.30, isShiny ? 'rgba(255,251,235,0.82)' : 'rgba(255,255,255,0.82)');
      fadeGrad.addColorStop(1, isShiny ? 'rgba(255,251,235,0.96)' : 'rgba(255,255,255,0.96)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = fadeGrad;
      ctx.fillRect(x, fadeTop, w, fadeH);
      ctx.restore();
      rrectPath(ctx, x, y, w, cardH, cfg.r);
    }

    ctx.lineWidth = cfg.bw;
    ctx.strokeStyle = isShiny ? '#B47B00' : '#14171F';
    if (isMuted) ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 1. Draw artwork first (full upper space open since Costume/Form pill sits above Pokémon name)
    const heroPop = this.heroPokemonPop !== false;
    const artTop = heroPop ? Math.max(y + 1, topY - 2) : (topY + 2);
    const artBottom = heroPop
      ? (footTop + (hasMetaRow ? Math.round(metaRowH * 0.45) : 2))
      : (footTop - (hasMetaRow ? Math.round(metaRowH * 0.55) : 1));
    const artH = artBottom - artTop;
    const artUrl = resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender });
    const img = this.imageCache.get(artUrl) || null;

    if (artH >= 14) {
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const popMult = heroPop ? 1.22 : 1.0;
        const maxW = (heroPop ? w * 1.06 : iw * 0.96);
        const maxH = artH * popMult;
        const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        const dx = x + (w - dw) / 2;
        const dy = artTop + (artH - dh) / 2;
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        if (Math.min(img.naturalWidth, img.naturalHeight) >= 256 && Math.min(dw, dh) < 64) {
          const minSide = 64;
          const boost = minSide / Math.max(1, Math.min(dw, dh));
          const bdw = Math.min(maxW, dw * boost);
          const bdh = Math.min(maxH, dh * boost);
          const bscale = Math.min(bdw / img.naturalWidth, bdh / img.naturalHeight);
          const fdw = img.naturalWidth * bscale;
          const fdh = img.naturalHeight * bscale;
          ctx.drawImage(img, x + (w - fdw) / 2, artTop + (artH - fdh) / 2, fdw, fdh);
        } else {
          ctx.drawImage(img, dx, dy, dw, dh);
        }
        ctx.restore();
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
        const badgeAlpha = isMuted ? 0.35 : 0.58;
        if (item._unownGrouped && Array.isArray(item._unownRows) && item._unownRows.length > 0) {
          ctx.font = `900 8px ${FONT_MONO}`;
          const rowH = 10;
          const padX = 5;
          const twoCharExtra = ctx.measureText('MM').width;
          const baseBoxW = Math.max(24, ...item._unownRows.map((r) => ctx.measureText(r).width + padX * 2));
          const boxW = Math.min(w - 4, baseBoxW + twoCharExtra);
          const boxH = item._unownRows.length * rowH + 4;
          const bx = rightEdge - boxW;
          const counterReserve = (kind === 'offer' || item.paused) ? (Math.ceil(cfg.qty + 4) + 3) : 1;
          const minBy = topY + counterReserve;
          const by = Math.max(minBy, artBottom - boxH);
          rrectPath(ctx, bx, by, boxW, boxH, 4);
          ctx.fillStyle = `rgba(20, 23, 31, ${badgeAlpha})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(255, 255, 255, ${Math.min(0.85, badgeAlpha + 0.2)})`;
          ctx.lineWidth = 0.7;
          ctx.stroke();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          item._unownRows.forEach((rowTxt, idx) => {
            ctx.fillText(rowTxt, bx + boxW / 2, by + 2 + rowH * (idx + 0.5));
          });
          ctx.textAlign = 'left';
        } else {
          ctx.font = `900 8.5px ${FONT_MONO}`;
          const uw = Math.max(14, ctx.measureText(item.form).width + 6);
          rrectPath(ctx, rightEdge - uw, artBottom - 13, uw, 13, 3.5);
          ctx.fillStyle = `rgba(20, 23, 31, ${badgeAlpha})`;
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(item.form, rightEdge - uw / 2, artBottom - 6.5);
          ctx.textAlign = 'left';
        }
      }
    }

    // 2. Top-left vertical attribute icons + Top-right Row 1 counter / paused badge
    const attrs = getItemAttrList(item, this.pokedex);
    let ay = topY;
    for (const attr of attrs) {
      if (ay + cfg.ico > footTop - (hasMetaRow ? metaRowH + 4 : 2)) break;
      drawAttrBadgeCanvas(ctx, attr, ix, ay, cfg.ico);
      ay += cfg.ico + 2;
    }

    let rightRow2Y = topY;
    if (kind === 'offer') {
      const qty = Number(item.qty) || 0;
      const qtyTxt = `×${qty}`;
      ctx.font = `900 ${cfg.qty}px ${FONT_MONO}`;
      const qw = ctx.measureText(qtyTxt).width;
      const qh = Math.ceil(cfg.qty + 4);
      const qbw = qw + 6;
      const qx = rightEdge - qbw;
      rrectPath(ctx, qx, topY, qbw, qh, 4);
      ctx.fillStyle = isShiny ? 'rgba(255, 251, 235, 0.88)' : 'rgba(255, 255, 255, 0.88)';
      ctx.fill();
      ctx.fillStyle = qty <= 0 ? '#C81E2B' : '#14171F';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(qtyTxt, qx + qbw / 2, topY + qh / 2 + 0.3);
      ctx.textAlign = 'left';
      rightRow2Y = topY + qh + 2;
    } else if (item.paused) {
      const pTxt = t('badgePaused', primaryLang);
      ctx.font = `800 8px ${FONT_UI}`;
      const pw = Math.min(44, ctx.measureText(pTxt).width + 8);
      rrectPath(ctx, rightEdge - pw, topY + 1, pw, 12, 4);
      ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(ctx, pTxt, pw - 4), rightEdge - pw / 2, topY + 7);
      ctx.textAlign = 'left';
      rightRow2Y = topY + 15;
    }

    // 3. Top-right Row 2+: Background label (right-aligned, semi-transparent white backdrop)
    if (bgLabelText) {
      const compactBg = Boolean(this.compactLabelMode);
      const effBgFont = compactBg ? Math.max(5.5, Math.round(cfg.bgFont * 0.88 * 10) / 10) : cfg.bgFont;
      const effBgMaxLines = compactBg ? Math.min(2, cfg.bgMaxLines) : cfg.bgMaxLines;
      ctx.font = `800 ${effBgFont}px ${FONT_UI}`;
      const leftReserve = attrs.length > 0 ? cfg.ico + 4 : 0;
      const maxBgBoxW = Math.max(36, rightEdge - (attrs.length > 0 ? (ix + cfg.ico + 4) : ix));
      const padX = compactBg ? 3 : 4;
      const padY = compactBg ? 1.8 : 2.5;
      const bgLines = wrapCanvasTextLines(ctx, bgLabelText, maxBgBoxW - padX * 2, effBgMaxLines);
      if (bgLines.length > 0) {
        const lineH = Math.ceil(effBgFont * (compactBg ? 1.16 : 1.24));
        const textMaxW = Math.max(...bgLines.map((l) => ctx.measureText(l).width));
        const boxW = Math.min(maxBgBoxW, textMaxW + padX * 2);
        const boxH = bgLines.length * lineH + padY * 2;
        const maxBottomY = footTop - (hasMetaRow ? metaRowH + 4 : 4);
        if (rightRow2Y + boxH <= maxBottomY) {
          const bx = rightEdge - boxW;
          rrectPath(ctx, bx, rightRow2Y, boxW, boxH, compactBg ? 4 : 5);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.46)';
          ctx.fill();
          ctx.lineWidth = 0.75;
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
          ctx.stroke();
          ctx.fillStyle = '#0F172A';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'top';
          for (let li = 0; li < bgLines.length; li++) {
            ctx.fillText(bgLines[li], rightEdge - padX, rightRow2Y + padY + li * lineH);
          }
          ctx.textAlign = 'left';
        }
      }
    }

    const drawDexPill = (dx, dy) => {
      rrectPath(ctx, dx, dy, dexW, dexH, Math.min(3.5, dexH / 2));
      ctx.fillStyle = isShiny ? 'rgba(254, 243, 199, 0.92)' : 'rgba(241, 245, 249, 0.92)';
      ctx.fill();
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = isShiny ? 'rgba(180, 123, 0, 0.48)' : 'rgba(100, 116, 139, 0.45)';
      ctx.stroke();
      ctx.font = `700 ${dexFont}px ${FONT_MONO}`;
      ctx.fillStyle = isShiny ? '#78350F' : '#334155';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(dexNum, dx + dexW / 2, dy + dexH / 2 + 0.25);
      ctx.textAlign = 'left';
    };

    // 4. Directly ABOVE Pokémon name: escaped 0025 pill (Plan B) + Costume / Form pill + optional Note/Move chip
    const metaRowY = hasMetaRow ? footTop - metaRowH - 2 : footTop;
    let leftOccupiedW = 0;
    let topMetaY = metaRowY;
    if (dexMovesAbove) {
      const aboveDexY = metaRowY + Math.max(0, (metaRowH - dexH) / 2);
      drawDexPill(ix, aboveDexY);
      leftOccupiedW = dexW;
    }

    if (showFormPill) {
      ctx.font = `800 ${Math.max(6.5, cfg.pill - 0.5)}px ${FONT_UI}`;
      const effectiveFormP = this.compactLabelMode ? shortenExportLabel(formP) : formP;
      const besideDex = dexMovesAbove && (iw - dexW - 3) >= 26;
      const formX = besideDex ? ix + dexW + 3 : ix;
      const formMaxW = besideDex ? Math.max(20, rightEdge - formX) : iw;
      const formY = besideDex
        ? metaRowY + Math.max(0, (metaRowH - formPillH) / 2)
        : dexMovesAbove
          ? Math.max(topY + cfg.ico + 1, metaRowY - formPillH - 2)
          : metaRowY;
      const pillLabel = truncateText(ctx, effectiveFormP, formMaxW - 8);
      if (pillLabel) {
        const formPillW = Math.min(formMaxW, ctx.measureText(pillLabel).width + 8);
        rrectPath(ctx, formX, formY, formPillW, formPillH, formPillH / 2);
        const pillAlpha = isMuted ? 0.35 : 0.58;
        const baseHex = (item.form === 'costume' || item.formLabel)
          ? '#E11D48'
          : (getFormPillColor(item.form) || '#0F766E');
        const hex = String(baseHex).replace('#', '');
        const pr = parseInt(hex.slice(0, 2), 16) || 225;
        const pg = parseInt(hex.slice(2, 4), 16) || 29;
        const pb = parseInt(hex.slice(4, 6), 16) || 72;
        ctx.save();
        ctx.fillStyle = `rgba(${pr}, ${pg}, ${pb}, ${pillAlpha})`;
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#FFFFFF';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(pillLabel, formX + 4, formY + formPillH / 2 + 0.3);
        if (besideDex || !dexMovesAbove) {
          leftOccupiedW = Math.max(leftOccupiedW, (formX - ix) + formPillW);
        } else {
          topMetaY = Math.min(topMetaY, formY);
        }
      }
    }

    if (chipText && cfg.chip > 0) {
      ctx.font = `700 ${cfg.chip}px ${FONT_UI}`;
      const maxChipW = Math.max(36, iw);
      const chipLabel = truncateText(ctx, chipText, maxChipW - 8);
      if (chipLabel) {
        const chipW = Math.min(maxChipW, ctx.measureText(chipLabel).width + 8);
        const chH = Math.ceil(cfg.chip + 4.5);
        const cx = rightEdge - chipW;
        const fitsOnMetaRow = hasMetaRow && leftOccupiedW > 0 && leftOccupiedW + 3 + chipW <= iw;
        const cy = fitsOnMetaRow
          ? Math.round(metaRowY + (metaRowH - chH) / 2)
          : hasMetaRow
            ? Math.max(topY + cfg.ico + 1, topMetaY - chH - 2)
            : Math.max(topY + cfg.ico + 1, footTop - chH - 2);
        rrectPath(ctx, cx, cy, chipW, chH, chH / 2);
        ctx.fillStyle = isMuted ? 'rgba(255, 255, 255, 0.35)' : 'rgba(255, 255, 255, 0.58)';
        ctx.fill();
        ctx.lineWidth = 0.75;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.stroke();
        ctx.fillStyle = '#1E293B';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillText(chipLabel, cx + chipW / 2, cy + chH / 2 + 0.2);
        ctx.textAlign = 'left';
      }
    }

    // 5. Primary & secondary Pokémon names (inline 0025 pill when fits, else full-width + auto-fit shrink)
    const curY = footTop;
    let nameStartX = ix;
    if (dexNum && !dexMovesAbove) {
      const dexY = curY + Math.max(0, (namePHeight - dexH) / 2 - 0.5);
      drawDexPill(ix, dexY);
      nameStartX = ix + dexW + dexGap;
    }

    const minNamePFont = dexMovesAbove || !dexNum
      ? Math.max(6.2, cfg.nameP * 0.74)
      : Math.max(6.5, cfg.nameP * 0.90);
    let effNamePFont = cfg.nameP;
    const calcGReserve = (f) => (gSym ? Math.ceil(f * 1.05) + 2 : 0);
    let availNameW = Math.max(14, rightEdge - nameStartX - calcGReserve(effNamePFont));
    if (pNameFullW > availNameW) {
      const targetFont = cfg.nameP * (availNameW / Math.max(1, pNameFullW));
      effNamePFont = Math.max(minNamePFont, Math.min(cfg.nameP, Math.floor(targetFont * 10) / 10));
      availNameW = Math.max(14, rightEdge - nameStartX - calcGReserve(effNamePFont));
    }

    ctx.font = `900 ${effNamePFont}px ${FONT_UI}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const drawnPName = truncateText(ctx, pName, availNameW);
    const nameYOffset = Math.max(0, (namePHeight - Math.ceil(effNamePFont * 1.24)) / 2);
    ctx.fillStyle = '#14171F';
    ctx.fillText(drawnPName, nameStartX, curY + nameYOffset);
    if (gSym) {
      const gx = nameStartX + ctx.measureText(drawnPName).width + 2;
      ctx.fillStyle = item.gender === 'm' ? '#2563EB' : '#DB2777';
      ctx.fillText(gSym, Math.min(rightEdge - effNamePFont * 0.9, gx), curY + nameYOffset);
    }

    if (showSub) {
      const subAvailW = Math.max(14, rightEdge - nameStartX);
      ctx.font = `700 ${cfg.nameS}px ${FONT_UI}`;
      const sFullW = sNameFullW || ctx.measureText(sName).width;
      let effNameSFont = cfg.nameS;
      if (sFullW > subAvailW) {
        const minSubFont = Math.max(5.8, cfg.nameS * 0.76);
        const targetSub = cfg.nameS * (subAvailW / Math.max(1, sFullW));
        effNameSFont = Math.max(minSubFont, Math.min(cfg.nameS, Math.floor(targetSub * 10) / 10));
        ctx.font = `700 ${effNameSFont}px ${FONT_UI}`;
      }
      ctx.fillStyle = '#0F766E';
      ctx.fillText(truncateText(ctx, sName, subAvailW), nameStartX, curY + namePHeight);
    }

    ctx.restore();
  }

  _drawPageFooter(ctx, { pageW, pageH, padX, padY }) {
    const fy = pageH - padY - 12;
    ctx.beginPath();
    ctx.moveTo(padX, fy);
    ctx.lineTo(pageW - padX, fy);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.font = `700 9px ${FONT_MONO}`;
    ctx.fillStyle = '#94A3B8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('PokéTrade Board', pageW / 2, fy + 3);
    ctx.textAlign = 'left';
  }

  _createPageCanvas(pageW, pageH, scale = 3) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(pageW * scale);
    canvas.height = Math.round(pageH * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);
    return { canvas, ctx };
  }

  _releaseCanvas(canvas) {
    if (!canvas) return;
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {}
  }

  _makePreviewDataUrl(sourceCanvas, maxSide = 360) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return '';
    try {
      const ratio = Math.min(1, maxSide / Math.max(sourceCanvas.width, sourceCanvas.height));
      const tw = Math.max(1, Math.round(sourceCanvas.width * ratio));
      const th = Math.max(1, Math.round(sourceCanvas.height * ratio));
      const tmp = document.createElement('canvas');
      tmp.width = tw;
      tmp.height = th;
      const tctx = tmp.getContext('2d');
      tctx.fillStyle = '#FFFFFF';
      tctx.fillRect(0, 0, tw, th);
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(sourceCanvas, 0, 0, tw, th);
      const url = tmp.toDataURL('image/jpeg', 0.78);
      this._releaseCanvas(tmp);
      return url;
    } catch {
      return sourceCanvas.toDataURL('image/jpeg', 0.72);
    }
  }

  _renderPlanPageCanvas(plan, pg, { pageNum, totalPages, wantsCount, offersCount, qrCanvas, qrExpiresAt = 0, qrTtlSeconds = 0, qrHasInbox = false, primaryLang, subLang, qrLang, freeText, customTitle, scale = 3 }) {
    const { canvas, ctx } = this._createPageCanvas(plan.pageW, plan.pageH, scale);

    this._drawPageHeader(ctx, {
      x: plan.padX,
      y: plan.padY,
      w: pg.isFirst ? plan.headerW : plan.fullInnerW,
      h: pg.isFirst ? plan.headerH : plan.headerHNext,
      isFirst: pg.isFirst,
      pageNum,
      totalPages,
      wantsCount,
      offersCount,
      isLand: plan.isLand,
      primaryLang,
      freeText,
      customTitle
    });

    if (pg.isFirst && plan.includeQr && qrCanvas) {
      this._drawQrBlock(ctx, {
        x: plan.qrBoxX,
        y: plan.qrBoxY,
        w: plan.qrBoxW,
        h: plan.qrBoxH,
        qrImgSize: plan.qrImgSize,
        qrCanvas,
        qrExpiresAt,
        qrTtlSeconds,
        qrHasInbox,
        primaryLang,
        subLang,
        qrLang
      });
    }

    pg.blocks.forEach((blk) => {
      this._drawSectionHeading(ctx, {
        x: plan.padX,
        y: blk.headY,
        w: blk.headW,
        kind: blk.kind,
        count: blk.totalInKind,
        primaryLang,
        subLang,
        isCont: blk.isCont
      });
      blk.rows.forEach((rw) => {
        rw.items.forEach((it, cIdx) => {
          this._drawCard(ctx, it, {
            x: plan.padX + cIdx * (plan.cardW + plan.cardGap),
            y: rw.y,
            w: plan.cardW,
            h: plan.cardH,
            kind: blk.kind,
            primaryLang,
            subLang,
            tier: plan.tier
          });
        });
      });
    });

    this._drawPageFooter(ctx, {
      pageW: plan.pageW,
      pageH: plan.pageH,
      padX: plan.padX,
      padY: plan.padY
    });

    return canvas;
  }

  _renderOnePageCanvas(layout, { wants, offers, qrCanvas, qrExpiresAt = 0, qrTtlSeconds = 0, qrHasInbox = false, primaryLang, subLang, qrLang, freeText, customTitle, scale = 3 }) {
    const { canvas, ctx } = this._createPageCanvas(layout.pageW, layout.pageH, scale);

    this._drawPageHeader(ctx, {
      x: layout.padX,
      y: layout.padY,
      w: layout.headerW,
      h: layout.headerH,
      isFirst: true,
      pageNum: 1,
      totalPages: 1,
      wantsCount: wants.length,
      offersCount: offers.length,
      isLand: layout.isLand,
      primaryLang,
      freeText,
      customTitle
    });

    if (layout.includeQr && qrCanvas) {
      this._drawQrBlock(ctx, {
        x: layout.qrBoxX,
        y: layout.qrBoxY,
        w: layout.qrBoxW,
        h: layout.qrBoxH,
        qrImgSize: layout.qrImgSize,
        qrCanvas,
        qrExpiresAt,
        qrTtlSeconds,
        qrHasInbox,
        primaryLang,
        subLang,
        qrLang
      });
    }

    if (layout.mode === 'side') {
      const leftW = layout.wCols * layout.cardW + Math.max(0, layout.wCols - 1) * layout.cardGap;
      const rightX = layout.padX + leftW + layout.paneGap;
      const rightW = layout.fullInnerW - leftW - layout.paneGap;

      const divX = layout.padX + leftW + layout.paneGap / 2;
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(divX, layout.bodyTop);
      ctx.lineTo(divX, layout.maxBottom);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#CBD5E1';
      ctx.stroke();
      ctx.restore();

      const leftHeadW =
        layout.includeQr && layout.padX + leftW > layout.qrBoxX - layout.qrGap
          ? (layout.qrBoxX - layout.qrGap) - layout.padX
          : leftW;
      this._drawSectionHeading(ctx, {
        x: layout.padX,
        y: layout.bodyTop,
        w: leftHeadW,
        kind: 'want',
        count: wants.length,
        primaryLang,
        subLang
      });

      let lNarrowCols = layout.wCols;
      if (layout.includeQr && layout.padX + leftW > layout.qrBoxX - layout.qrGap) {
        lNarrowCols = Math.max(1, Math.min(layout.wCols, Math.floor((leftHeadW + layout.cardGap) / (layout.cardW + layout.cardGap))));
      }
      let lIdx = 0;
      let ly = layout.bodyTop + 26;
      while (lIdx < wants.length) {
        const rc = layout.includeQr && ly < layout.qrClearY ? lNarrowCols : layout.wCols;
        for (let c = 0; c < rc && lIdx < wants.length; c++, lIdx++) {
          this._drawCard(ctx, wants[lIdx], {
            x: layout.padX + c * (layout.cardW + layout.cardGap),
            y: ly,
            w: layout.cardW,
            h: layout.cardH,
            kind: 'want',
            primaryLang,
            subLang,
            tier: layout.tier
          });
        }
        ly += layout.cardH + layout.cardGap;
      }

      const rightHeadNarrow = layout.includeQr && layout.rightStartY < layout.qrClearY;
      const rightHeadW = rightHeadNarrow
        ? Math.max(layout.cardW, (layout.qrBoxX - layout.qrGap) - rightX)
        : rightW;
      this._drawSectionHeading(ctx, {
        x: rightX,
        y: layout.rightStartY,
        w: rightHeadW,
        kind: 'offer',
        count: offers.length,
        primaryLang,
        subLang
      });

      let rIdx = 0;
      let ry = layout.rightStartY + 26;
      while (rIdx < offers.length) {
        const rc = layout.includeQr && ry < layout.qrClearY && layout.oNarrowCols > 0 ? layout.oNarrowCols : layout.oCols;
        for (let c = 0; c < rc && rIdx < offers.length; c++, rIdx++) {
          this._drawCard(ctx, offers[rIdx], {
            x: rightX + c * (layout.cardW + layout.cardGap),
            y: ry,
            w: layout.cardW,
            h: layout.cardH,
            kind: 'offer',
            primaryLang,
            subLang,
            tier: layout.tier
          });
        }
        ry += layout.cardH + layout.cardGap;
      }
    } else {
      let curY = layout.bodyTop;
      let drawnAny = false;
      const drawSec = (kind, items) => {
        if (!items.length) return;
        if (drawnAny) curY += 8;
        drawnAny = true;
        const headW = layout.includeQr && curY < layout.qrClearY ? layout.headerW : layout.fullInnerW;
        this._drawSectionHeading(ctx, {
          x: layout.padX,
          y: curY,
          w: headW,
          kind,
          count: items.length,
          primaryLang,
          subLang
        });
        curY += 26;
        let idx = 0;
        while (idx < items.length) {
          const rc = layout.includeQr && curY < layout.qrClearY ? layout.narrowCols : layout.cols;
          for (let c = 0; c < rc && idx < items.length; c++, idx++) {
            this._drawCard(ctx, items[idx], {
              x: layout.padX + c * (layout.cardW + layout.cardGap),
              y: curY,
              w: layout.cardW,
              h: layout.cardH,
              kind,
              primaryLang,
              subLang,
              tier: layout.tier
            });
          }
          curY += layout.cardH + (idx < items.length ? layout.cardGap : 0);
        }
      };
      drawSec('want', wants);
      drawSec('offer', offers);
    }

    this._drawPageFooter(ctx, {
      pageW: layout.pageW,
      pageH: layout.pageH,
      padX: layout.padX,
      padY: layout.padY
    });

    return canvas;
  }

  _renderAllCanvases({ wants, offers, qrCanvas, qrExpiresAt = 0, qrTtlSeconds = 0, qrHasInbox = false, forceOnePage = false }) {
    const { primaryLang, subLang, qrLang } = this._getDisplayLangs();
    const effectiveFit = forceOnePage ? 'onepage' : this.opts.fitMode;
    const scale = 3;
    const freeText = this.opts.freeText || '';
    const customTitle = this.opts.customTitle || '';

    const useTargetMulti = effectiveFit === 'onepage' && !forceOnePage && this._getTargetPages() > 1;
    if (effectiveFit === 'multipage' || useTargetMulti) {
      const plan =
        effectiveFit === 'multipage'
          ? this._computeMultiPagePlan(wants, offers, this.opts)
          : this._computeTargetPagePlan(wants, offers, this.opts);
      const totalPages = plan.pages.length;
      const canvases = plan.pages.map((pg, idx) =>
        this._renderPlanPageCanvas(plan, pg, {
          pageNum: idx + 1,
          totalPages,
          wantsCount: wants.length,
          offersCount: offers.length,
          qrCanvas,
          qrExpiresAt,
          qrTtlSeconds,
          qrHasInbox,
          primaryLang,
          subLang,
          qrLang,
          freeText,
          customTitle,
          scale
        })
      );
      return { canvases, isLand: plan.isLand };
    }

    const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
    const canvas = this._renderOnePageCanvas(layout, {
      wants,
      offers,
      qrCanvas,
      qrExpiresAt,
      qrTtlSeconds,
      qrHasInbox,
      primaryLang,
      subLang,
      qrLang,
      freeText,
      customTitle,
      scale
    });
    return { canvases: [canvas], isLand: layout.isLand };
  }

  async _exportPagesSequentially({ wants, offers, qrCanvas, qrExpiresAt = 0, qrTtlSeconds = 0, qrHasInbox = false, format = 'pdf', hLang = 'ja' }) {
    const { primaryLang, subLang, qrLang } = this._getDisplayLangs();
    const forceOnePage = format === 'png';
    const effectiveFit = forceOnePage ? 'onepage' : this.opts.fitMode;
    const scale = 3;
    const freeText = this.opts.freeText || '';
    const customTitle = this.opts.customTitle || '';

    const useTargetMulti = effectiveFit === 'onepage' && !forceOnePage && this._getTargetPages() > 1;
    if (effectiveFit === 'multipage' || useTargetMulti) {
      const plan =
        effectiveFit === 'multipage'
          ? this._computeMultiPagePlan(wants, offers, this.opts)
          : this._computeTargetPagePlan(wants, offers, this.opts);
      const totalPages = plan.pages.length;
      const ptW = plan.pdfPtW;
      const ptH = plan.pdfPtH;
      const jpegPages = [];
      let previewUrl = '';

      for (let i = 0; i < totalPages; i++) {
        if (totalPages > 1) {
          this._setStatus(t('exportStatusPage', hLang, { cur: i + 1, total: totalPages }), true);
          await new Promise((r) => requestAnimationFrame(r));
        }
        const canvas = this._renderPlanPageCanvas(plan, plan.pages[i], {
          pageNum: i + 1,
          totalPages,
          wantsCount: wants.length,
          offersCount: offers.length,
          qrCanvas,
          qrExpiresAt,
          qrTtlSeconds,
          qrHasInbox,
          primaryLang,
          subLang,
          qrLang,
          freeText,
          customTitle,
          scale
        });
        try {
          if (i === 0) {
            previewUrl = this._makePreviewDataUrl(canvas);
          }
          const pxW = canvas.width;
          const pxH = canvas.height;
          const bytes = await canvasToJpegBytes(canvas, 0.92);
          jpegPages.push({ bytes, pxW, pxH, ptW, ptH });
        } finally {
          // Immediately release ~30MB backing store before allocating the next page
          this._releaseCanvas(canvas);
        }
      }

      const blob = buildPdfBlobFromJpegs(jpegPages);
      return { blob, previewUrl, isLand: plan.isLand };
    }

    const layout = this._computeAutoFitLayout(wants.length, offers.length, this.opts);
    const canvas = this._renderOnePageCanvas(layout, {
      wants,
      offers,
      qrCanvas,
      qrExpiresAt,
      qrTtlSeconds,
      qrHasInbox,
      primaryLang,
      subLang,
      qrLang,
      freeText,
      customTitle,
      scale
    });
    try {
      const previewUrl = this._makePreviewDataUrl(canvas);
      if (format === 'png') {
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        return { blob, previewUrl, isLand: layout.isLand };
      }
      const ptW = layout.pdfPtW;
      const ptH = layout.pdfPtH;
      const pxW = canvas.width;
      const pxH = canvas.height;
      const bytes = await canvasToJpegBytes(canvas, 0.92);
      const blob = buildPdfBlobFromJpegs([{ bytes, pxW, pxH, ptW, ptH }]);
      return { blob, previewUrl, isLand: layout.isLand };
    } finally {
      this._releaseCanvas(canvas);
    }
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

  _showReadyBox(result, previewOrCanvas, hLang) {
    this._clearLastResult();
    const previewUrl =
      typeof previewOrCanvas === 'string'
        ? previewOrCanvas
        : this._makePreviewDataUrl(previewOrCanvas);
    const warnings = Array.isArray(result.warnings) ? result.warnings.filter(Boolean) : [];
    this.lastResult = { ...result, warnings, previewUrl };

    const box = this._el('#export-ready-box');
    const thumb = this._el('#export-ready-thumb');
    const info = this._el('#export-ready-info');
    const btn = this._el('#btn-export-ready-share');
    const warnEl = this._el('#export-ready-warn');
    if (thumb) thumb.src = previewUrl;
    if (info) {
      const kb = Math.max(1, Math.round(result.blob.size / 1024));
      info.textContent = `${result.filename} (${kb} KB)`;
    }
    if (btn) btn.textContent = t('exportReadyShareBtn', hLang);
    const notSaved = this._el('#export-ready-not-saved');
    if (notSaved) notSaved.textContent = t('exportReadyNotSaved', hLang);
    this.resultSaved = false;
    if (box) {
      box.hidden = false;
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (warnEl) {
      if (warnings.length > 0) {
        warnEl.textContent = warnings.join('\n');
        warnEl.hidden = false;
      } else {
        warnEl.hidden = true;
        warnEl.textContent = '';
      }
    }
  }

  _markResultSaved(format, hLang) {
    this.resultSaved = true;
    const notSaved = this._el('#export-ready-not-saved');
    if (notSaved) {
      notSaved.textContent = t(format === 'png' ? 'exportSuccessPng' : 'exportSuccessPdf', hLang);
    }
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

    let qrMeta = null;
    try {
      await this._ensureThaiNamesIfNeeded();
      this._setStatus(t('exportStatusImgs', hLang, { done: 0, total: allItems.length }), true);
      await hydrateStoreRoAssets(this.store, { retryPendingStd: navigator.onLine !== false }).catch(() => {});
      await this._preloadImages(allItems, (done, total) => {
        this._setStatus(t('exportStatusImgs', hLang, { done, total }), true);
      });

      this._setStatus(t('exportStatusRender', hLang), true);
      await new Promise((r) => requestAnimationFrame(r));

      qrMeta = await this._generateHostQrCanvas();
      const { blob, previewUrl } = await this._exportPagesSequentially({
        wants,
        offers,
        qrCanvas: qrMeta?.canvas || null,
        qrExpiresAt: qrMeta?.expiresAt || 0,
        qrTtlSeconds: qrMeta?.ttlSeconds || 0,
        qrHasInbox: Boolean(qrMeta?.hasInbox),
        format,
        hLang
      });

      const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const prefix = IS_PROTO ? 'poketrade-proto-list' : 'poketrade-list';
      const filename = format === 'png' ? `${prefix}-${dateTag}.png` : `${prefix}-${dateTag}.pdf`;
      const mimeType = format === 'png' ? 'image/png' : 'application/pdf';

      const exportWarnings = Array.isArray(qrMeta?.warnings) ? qrMeta.warnings.filter(Boolean) : [];
      this._showReadyBox({ blob, filename, mimeType, warnings: exportWarnings }, previewUrl, hLang);
      const outcome = await this._deliverFile(blob, filename, mimeType, { fromFreshTap: false });
      if (outcome === 'shared' || outcome === 'downloaded') {
        this._markResultSaved(format, hLang);
      }
      if (exportWarnings.length > 0) {
        // Never clobber fallback warnings with a generic success toast
        this.showToast(exportWarnings.join(' / '), { duration: 6000 });
      } else if (outcome === 'needs-tap') {
        this.showToast(t('exportReadyTapHint', hLang));
      } else if (outcome !== 'cancelled') {
        this.showToast(t(format === 'png' ? 'exportSuccessPng' : 'exportSuccessPdf', hLang));
      }
    } catch (err) {
      console.error('Export failed:', err);
      this.showToast(t('exportError', hLang));
    } finally {
      if (qrMeta?.canvas) this._releaseCanvas(qrMeta.canvas);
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
      if (btn.dataset.expPaper) {
        this.opts.paperSize = EXPORT_PAPER_SPECS[btn.dataset.expPaper] ? btn.dataset.expPaper : 'a4';
        changed = true;
      } else if (btn.dataset.expOrient) {
        this.opts.orientation = btn.dataset.expOrient;
        changed = true;
      } else if (btn.dataset.expFit) {
        this.opts.fitMode = btn.dataset.expFit;
        changed = true;
      } else if (btn.dataset.expPages) {
        this.opts.fitMode = 'onepage';
        this.opts.targetPages = this._clampTargetPages(btn.dataset.expPages);
        const pageInput = this._el('#input-export-pages');
        if (pageInput) pageInput.value = String(this.opts.targetPages);
        changed = true;
      } else if (btn.id === 'btn-export-pages-dec') {
        this.opts.fitMode = 'onepage';
        this.opts.targetPages = this._clampTargetPages(this._getTargetPages() - 1);
        const pageInput = this._el('#input-export-pages');
        if (pageInput) pageInput.value = String(this.opts.targetPages);
        changed = true;
      } else if (btn.id === 'btn-export-pages-inc') {
        this.opts.fitMode = 'onepage';
        this.opts.targetPages = this._clampTargetPages(this._getTargetPages() + 1);
        const pageInput = this._el('#input-export-pages');
        if (pageInput) pageInput.value = String(this.opts.targetPages);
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
      } else if (btn.dataset.expQrLang) {
        this.opts.qrLangChoice = btn.dataset.expQrLang === 'sub' ? 'sub' : 'primary';
        changed = true;
      } else if (btn.dataset.expQr) {
        this.opts.includeQr = btn.dataset.expQr === 'on';
        changed = true;
      } else if (btn.dataset.expTtl) {
        const nextTtl = Number(btn.dataset.expTtl);
        if (EXPORT_QR_TTL_PRESETS.includes(nextTtl)) {
          this.opts.qrTtlSeconds = nextTtl;
          changed = true;
        }
      }
      if (changed) {
        this._clearLastResult(true);
        this._renderModal();
      }
    });

    const pageInputEl = this._el('#input-export-pages');
    pageInputEl?.addEventListener('input', (e) => {
      if (this.isExporting) return;
      const raw = String(e.target.value || '').trim();
      if (!raw) return;
      const parsed = Math.floor(Number(raw));
      if (!Number.isFinite(parsed) || parsed < 1) return;
      const clamped = this._clampTargetPages(parsed);
      if (clamped !== this.opts.targetPages || this.opts.fitMode !== 'onepage') {
        this.opts.fitMode = 'onepage';
        this.opts.targetPages = clamped;
        this._clearLastResult(true);
        this._renderModal();
      }
    });
    const commitPageInput = (e) => {
      if (this.isExporting) return;
      const clamped = this._clampTargetPages(e.target.value);
      e.target.value = String(clamped);
      if (clamped !== this.opts.targetPages || this.opts.fitMode !== 'onepage') {
        this.opts.fitMode = 'onepage';
        this.opts.targetPages = clamped;
        this._clearLastResult(true);
      }
      this._renderModal();
    };
    pageInputEl?.addEventListener('change', commitPageInput);
    pageInputEl?.addEventListener('blur', commitPageInput);

    this._el('#select-export-primary-lang')?.addEventListener('change', (e) => {
      const nextPri = e.target.value || 'ja';
      this.opts.primaryLang = nextPri;
      if (this.opts.subLang === nextPri) {
        this.opts.subLang = 'none';
      }
      this.opts.qrLangChoice = 'primary';
      this._ensureThaiNamesIfNeeded();
      this._clearLastResult(true);
      this._renderModal();
    });

    this._el('#select-export-sub-lang')?.addEventListener('change', (e) => {
      const nextSub = e.target.value || 'none';
      this.opts.subLang = nextSub === this.opts.primaryLang ? 'none' : nextSub;
      this.opts.qrLangChoice = 'primary';
      this._ensureThaiNamesIfNeeded();
      this._clearLastResult(true);
      this._renderModal();
    });

    this._el('#input-export-title')?.addEventListener('input', (e) => {
      this.opts.customTitle = String(e.target.value || '').slice(0, 40);
      this._saveNote();
      this._clearLastResult(true);
    });

    this._el('#input-export-freeword')?.addEventListener('input', (e) => {
      this.opts.freeText = String(e.target.value || '').slice(0, 80);
      this._saveNote();
      this._clearLastResult(true);
    });

    this._el('#chk-export-qr-inbox')?.addEventListener('change', (e) => {
      this.opts.includeBoardInbox = Boolean(e.target.checked);
      this._clearLastResult(true);
      this._renderModal();
    });

    this._el('#btn-export-qr-without')?.addEventListener('click', () => {
      this.opts.includeQr = false;
      this.qrNoQrAcknowledged = true;
      this._clearLastResult(true);
      this._renderModal();
    });
    this._el('#btn-export-qr-settings')?.addEventListener('click', () => {
      if (this.isExporting) return;
      if (this.lastResult && !this.resultSaved) {
        const hLang = this.store.getState().prefs.hostLang || 'ja';
        if (!window.confirm(t('exportCloseConfirm', hLang))) return;
      }
      this._clearLastResult();
      this._el('#modal-export-pdf').hidden = true;
      this.syncModalLock();
      if (this.onGoMediaSettings) this.onGoMediaSettings();
    });
    this._el('#btn-run-export-pdf')?.addEventListener('click', () => this.runExport('pdf'));
    this._el('#btn-run-export-png')?.addEventListener('click', () => this.runExport('png'));
    const unownChk = this._el('#chk-export-unown-group');
    if (unownChk && !unownChk.dataset.boundUnown) {
      unownChk.dataset.boundUnown = '1';
      unownChk.checked = Boolean(this.groupUnownLetters);
      unownChk.addEventListener('change', (e) => {
        this.groupUnownLetters = Boolean(e.target.checked);
        this._clearLastResult(true);
        this._renderModal();
      });
    }
    const heroChk = this._el('#chk-export-hero-pop');
    if (heroChk && !heroChk.dataset.boundHeroPop) {
      heroChk.dataset.boundHeroPop = '1';
      heroChk.checked = this.heroPokemonPop !== false;
      heroChk.addEventListener('change', (e) => {
        this.heroPokemonPop = Boolean(e.target.checked);
        this._clearLastResult(true);
        this._renderModal();
      });
    }
    const compactChk = this._el('#chk-export-compact-labels');
    if (compactChk && !compactChk.dataset.boundCompact) {
      compactChk.dataset.boundCompact = '1';
      compactChk.checked = Boolean(this.compactLabelMode);
      compactChk.addEventListener('change', (e) => {
        this.compactLabelMode = Boolean(e.target.checked);
        this._clearLastResult(true);
        this._renderModal();
      });
    }

    this._el('#btn-export-ready-share')?.addEventListener('click', async () => {
      if (!this.lastResult) return;
      const hLang = this.store.getState().prefs.hostLang || 'ja';
      const { blob, filename, mimeType, warnings = [] } = this.lastResult;
      const outcome = await this._deliverFile(blob, filename, mimeType, { fromFreshTap: true });
      if (outcome === 'shared' || outcome === 'downloaded') {
        this._markResultSaved(mimeType === 'image/png' ? 'png' : 'pdf', hLang);
      }
      if (outcome !== 'cancelled') {
        if (warnings.length > 0) {
          this.showToast(warnings.join(' / '), { duration: 6000 });
        } else {
          this.showToast(t(mimeType === 'image/png' ? 'exportSuccessPng' : 'exportSuccessPdf', hLang));
        }
      }
    });
  }
}
