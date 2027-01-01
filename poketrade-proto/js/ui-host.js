// ==========================================================================
// PokéTrade Board v1.1.0 — Host Inventory, AND Filters, Sort & Smart Bulk (Phase B)
// ==========================================================================

import { t, getFormLabel, getAllFormLabelVariants, getAiCsvPrompt, getPromptReportLangName, getSpeechLocale } from './i18n.js';
import {
  QUICK_SPECIAL_SPECIES,
  getSpecialPickerForDex,
  getSpecialFormLabel,
  getArtworkUrl,
  getSpriteUrl,
  getAvailableFormsForDex,
  hasGmaxForDex,
  normalizeQuery,
  sortPokemonItems
} from './pokedex.js';
import { makeItemDedupKey, extractImageKeyword, resolveCustomImage, resolveBgImage } from './store.js';
import { shouldUseSilhouette } from './display-images.js';
import { isServerLoggedIn } from './server-sync.js';
import {
  resolveCatalogBaseUrl,
  resolveCatalogManifestBaseUrl,
  getCachedManifest,
  syncCatalogManifest,
  needsThumbPackMigrationSync,
  matchCatalogForCsvRow,
  filterCatalogCostumesForPicker,
  filterCatalogBgsForPicker,
  resolveCostumeVariantForShiny,
  resolveCostumeVariantForGender,
  isFemaleCatalogCostume,
  isMaleCatalogCostume,
  resolveItemAssetKeys,
  fetchCatalogAssetsBatch,
  pruneRoAssetCache,
  collectProtectedRoKeys
} from './catalog-sync.js';
import {
  BASE_FORMS,
  escapeHtml,
  resolveDisplayForm,
  renderSlimCard, renderFilterChipLabel
} from './ui-cards.js';

function splitBulkCsvLine(rawLine) {
  const line = String(rawLine || '');
  // TSV mode when tab is present and no quoted CSV commas are used
  if (line.includes('\t') && !line.includes(',')) {
    return line.split('\t').map((c) => {
      const t = c.trim();
      return t.length >= 2 && t.startsWith('"') && t.endsWith('"')
        ? t.slice(1, -1).replace(/""/g, '"').trim()
        : t;
    });
  }
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && cur.trim() === '') {
      inQuotes = true;
      cur = '';
    } else if (ch === ',' || ch === '\t') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

// AI replies copied as a whole contain prose around the CSV code block.
// Only rows starting with a Type token (WANT/OFFER/LF/FT or the Japanese
// equivalents) are import data; explanation lines, code fences and blank
// lines are ignored instead of being counted as parse errors.
const BULK_CSV_WANT_TOKENS = new Set(['lf', 'want', '欲しい', '求'].map((s) => normalizeQuery(s)));
const BULK_CSV_OFFER_TOKENS = new Set(['ft', 'offer', '出せる', '譲', '出'].map((s) => normalizeQuery(s)));
const BULK_CSV_HEADER_TOKENS = new Set(['区分', 'type', '種別'].map((s) => normalizeQuery(s)));

function extractAiCsvLines(rawText) {
  const out = [];
  for (const rawLine of String(rawText || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || /^```/.test(line) || /^~~~/.test(line)) continue;
    // Tolerate markdown decoration around a row (quote / bullet / numbering).
    line = line.replace(/^(?:>\s*|[-*+]\s+|\d+[.)]\s+)+/, '').trim();
    // Tolerate a markdown table row: | WANT | Pikachu | ... |
    if (line.startsWith('|')) {
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      if (cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      line = cells.join(',');
    }
    const cols = splitBulkCsvLine(line);
    if (cols.length < 2 || !String(cols[1] || '').trim()) continue;
    const firstNorm = normalizeQuery(cols[0]);
    if (BULK_CSV_HEADER_TOKENS.has(firstNorm)) continue;
    if (BULK_CSV_WANT_TOKENS.has(firstNorm) || BULK_CSV_OFFER_TOKENS.has(firstNorm)) {
      out.push(line);
    }
  }
  return out;
}

function normCsvToken(val) {
  let s = String(val || '').trim().normalize('NFKC');
  s = s.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  return s.toLowerCase().replace(/[\s\-_.'’]/g, '');
}

function parseBoolToken(val) {
  const s = normCsvToken(val);
  return ['アリ', 'yes', 'true', '1', 'y', 'o', '○', '有', 'shiny', '色違イ'].includes(s);
}

function parseBgToken(val) {
  const s = normCsvToken(val);
  if (['ロケ背景', 'ロケーション', 'ロケーション背景', 'location', 'locationbg', 'loc'].includes(s)) {
    return 'location';
  }
  if (['スペシャル背景', 'スペシャル', 'special', 'specialbg', 'sp'].includes(s)) {
    return 'special';
  }
  return 'none';
}

function parseFormToken(val, dex) {
  const raw = String(val || '').trim();
  const s = normCsvToken(raw);
  if (!s || ['通常', 'normal', 'ナシ', 'none', 'default'].includes(s)) {
    return { form: 'normal', formLabel: '' };
  }
  if (['アローラ', 'alola', 'alolan'].includes(s)) return { form: 'alola', formLabel: '' };
  if (['ガラル', 'galar', 'galarian'].includes(s)) return { form: 'galar', formLabel: '' };
  if (['ヒスイ', 'hisui', 'hisuian'].includes(s)) return { form: 'hisui', formLabel: '' };
  if (['パルデア', 'paldea', 'paldean'].includes(s)) return { form: 'paldea', formLabel: '' };
  if (['オリジン', 'origin'].includes(s)) return { form: 'origin', formLabel: '' };
  if (['衣装', 'costume', 'コスチューム', 'ソノ他', 'other'].includes(s)) {
    return { form: 'costume', formLabel: '' };
  }

  const picker = getSpecialPickerForDex(dex);
  if (picker) {
    const upper = raw.toUpperCase();
    // Pass 1: exact match on code, label, or any localized form variant (prevents e.g. Vivillon "Sun" matching German "Monsun")
    let matched = picker.items.find((it) => {
      if (it.code.toUpperCase() === upper) return true;
      if (normCsvToken(it.code) === s) return true;
      if (it.label && normCsvToken(it.label) === s) return true;
      const variants = getAllFormLabelVariants(it.code);
      return variants.some((v) => {
        const nv = normCsvToken(v);
        return Boolean(nv && nv === s);
      });
    });
    // Pass 2: fallback substring match only when Pass 1 finds no exact match
    if (!matched) {
      matched = picker.items.find((it) => {
        if (it.label && normCsvToken(it.label).includes(s)) return true;
        const variants = getAllFormLabelVariants(it.code);
        return variants.some((v) => {
          const nv = normCsvToken(v);
          return Boolean(nv && (nv.includes(s) || (s.length >= 2 && s.includes(nv))));
        });
      });
    }
    if (matched) {
      return { form: matched.code, formLabel: getSpecialFormLabel(dex, matched.code, 'en') };
    }
  }

  return { form: 'costume', formLabel: raw.slice(0, 64) };
}


function trimAndFitCanvasToDataUrl(srcCanvas, size = 256, padRatio = 0.03) {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const imgData = sctx.getImageData(0, 0, sw, sh);
  const data = imgData.data;

  let minX = sw, minY = sh, maxX = -1, maxY = -1;
  let hasTransparency = false;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const a = data[(y * sw + x) * 4 + 3];
      if (a < 250) hasTransparency = true;
      if (a > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  let sx = 0, sy = 0, cw = sw, ch = sh;
  if (hasTransparency && maxX >= minX && maxY >= minY) {
    sx = minX;
    sy = minY;
    cw = maxX - minX + 1;
    ch = maxY - minY + 1;
  }

  const pad = Math.round(size * padRatio);
  const inner = Math.max(16, size - pad * 2);
  const scale = Math.min(inner / cw, inner / ch);
  const dw = Math.max(1, Math.round(cw * scale));
  const dh = Math.max(1, Math.round(ch * scale));
  const dx = Math.floor((size - dw) / 2);
  const dy = Math.floor((size - dh) / 2);

  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const octx = out.getContext('2d');
  octx.clearRect(0, 0, size, size);
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(srcCanvas, sx, sy, cw, ch, dx, dy, dw, dh);

  let dataUrl = '';
  try {
    dataUrl = out.toDataURL('image/webp', 0.88);
  } catch {}
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = out.toDataURL('image/png');
  }
  return dataUrl;
}


function computeDataUrlFingerprint(dataUrl) {
  return new Promise((resolve) => {
    if (!dataUrl || !String(dataUrl).startsWith('data:image/')) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      try {
        const s = 16;
        const c = document.createElement('canvas');
        c.width = s;
        c.height = s;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.clearRect(0, 0, s, s);
        ctx.drawImage(img, 0, 0, s, s);
        resolve(ctx.getImageData(0, 0, s, s).data);
      } catch {
        resolve(null);
      }
    };
    img.src = dataUrl;
  });
}

function areFingerprintsSimilar(fpA, fpB, maxDiff = 10) {
  if (!fpA || !fpB || fpA.length !== fpB.length) return false;
  let totalDiff = 0;
  let activePixels = 0;
  for (let i = 0; i < fpA.length; i += 4) {
    const a1 = fpA[i + 3];
    const a2 = fpB[i + 3];
    if (a1 < 20 && a2 < 20) continue;
    activePixels++;
    const dr = Math.abs(fpA[i] - fpB[i]);
    const dg = Math.abs(fpA[i + 1] - fpB[i + 1]);
    const db = Math.abs(fpA[i + 2] - fpB[i + 2]);
    const da = Math.abs(a1 - a2);
    totalDiff += (dr + dg + db + da) / 4;
  }
  if (activePixels < 8) return false;
  return totalDiff / activePixels <= maxDiff;
}


function compressBgImageFile(file, maxSize = 360) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        const scale = Math.min(1, maxSize / Math.max(iw, ih));
        const cw = Math.max(1, Math.round(iw * scale));
        const ch = Math.max(1, Math.round(ih * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function compressCustomImageFile(file, size = 256) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No file'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Read failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed'));
      img.onload = () => {
        try {
          const sw = img.naturalWidth || img.width;
          const sh = img.naturalHeight || img.height;
          if (!sw || !sh) {
            reject(new Error('Empty image'));
            return;
          }
          const tmp = document.createElement('canvas');
          tmp.width = sw;
          tmp.height = sh;
          tmp.getContext('2d').drawImage(img, 0, 0);
          resolve(trimAndFitCanvasToDataUrl(tmp, size, 0.03));
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function extractCellFromScreenshot(img, rect, cols = 3) {
  const isDex = cols === 4;

  let isShiny = false;
  if (!isDex) {
    const spX = Math.max(0, Math.floor(rect.x + rect.w * 0.04));
    const spY = Math.max(0, Math.floor(rect.y + rect.h * 0.12));
    const spW = Math.max(8, Math.floor(rect.w * 0.32));
    const spH = Math.max(8, Math.floor(rect.h * 0.28));
    const sc = document.createElement('canvas');
    sc.width = spW;
    sc.height = spH;
    const sctx = sc.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, spX, spY, spW, spH, 0, 0, spW, spH);
    const sd = sctx.getImageData(0, 0, spW, spH).data;
    let tealHits = 0;
    for (let i = 0; i < sd.length; i += 4) {
      const r = sd[i], g = sd[i + 1], b = sd[i + 2];
      if (r < 120 && g > 70 && g < 165 && b > 100 && (b - r) > 25) tealHits++;
    }
    isShiny = tealHits >= 18;
  }

  const sx = Math.max(0, Math.floor(rect.x + rect.w * (isDex ? 0.06 : 0.08)));
  const sy = Math.max(0, Math.floor(rect.y + rect.h * (isDex ? 0.06 : 0.24)));
  const sw = Math.max(8, Math.floor(rect.w * (isDex ? 0.88 : 0.84)));
  const sh = Math.max(8, Math.floor(rect.h * (isDex ? 0.88 : 0.49)));

  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  const imgData = ctx.getImageData(0, 0, sw, sh);
  const d = imgData.data;

  const visited = new Uint8Array(sw * sh);
  const qx = new Int32Array(sw * sh);
  const qy = new Int32Array(sw * sh);
  let head = 0, tail = 0;

  const corners = [
    0,
    (sw - 1) * 4,
    ((sh - 1) * sw) * 4,
    ((sh - 1) * sw + (sw - 1)) * 4
  ];
  let br = 0, bg = 0, bb = 0;
  for (const ci of corners) {
    br += d[ci]; bg += d[ci + 1]; bb += d[ci + 2];
  }
  br /= 4; bg /= 4; bb /= 4;

  const isBgPixel = (x, y) => {
    const i = (y * sw + x) * 4;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const dist = Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb);
    if (dist < (isDex ? 62 : 48)) return true;
    if (r > 235 && g > 235 && b > 235) return true;
    return false;
  };

  const pushIfBg = (x, y) => {
    const idx = y * sw + x;
    if (visited[idx]) return;
    if (!isBgPixel(x, y)) return;
    visited[idx] = 1;
    qx[tail] = x;
    qy[tail] = y;
    tail++;
  };

  for (let x = 0; x < sw; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, sh - 1);
  }
  for (let y = 0; y < sh; y++) {
    pushIfBg(0, y);
    pushIfBg(sw - 1, y);
  }

  while (head < tail) {
    const x = qx[head];
    const y = qy[head];
    head++;
    d[(y * sw + x) * 4 + 3] = 0;
    if (x > 0) pushIfBg(x - 1, y);
    if (x + 1 < sw) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y + 1 < sh) pushIfBg(x, y + 1);
  }

  ctx.putImageData(imgData, 0, 0);
  const dataUrl = trimAndFitCanvasToDataUrl(c, 256, 0.03);
  return { dataUrl, shiny: isShiny };
}

function parseImageMeta(name, dataUrl) {
  const stem = String(name || '').replace(/\.[^.]+$/, '');
  const isBg = /^bg(?:[_\-]|$)/i.test(stem);
  const mNum = stem.match(/^0*(\d+)(?:[_\-\s]|$)/);
  const numPrefix = mNum ? parseInt(mNum[1], 10) : null;
  const normStem = stem.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').trim();
  const tokens = normStem.split(/\s+/).filter(Boolean);
  return { name, stem: stem.toLowerCase(), normStem, tokens, numPrefix, dataUrl, isBg };
}

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream not supported');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

export async function extractAssetsFromZip(zipFile) {
  const buf = await zipFile.arrayBuffer();
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const decoder = new TextDecoder('utf-8');
  const images = [];
  let csvText = '';
  let csvName = '';

  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  const minOff = Math.max(0, u8.length - 65557);
  for (let i = u8.length - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return { images, csvText, csvName };

  const cdCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let idx = 0; idx < cdCount; idx++) {
    if (cdOffset + 46 > u8.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOff = view.getUint32(cdOffset + 42, true);
    const fullName = decoder.decode(u8.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const baseName = fullName.split('/').pop() || '';
    if (!baseName || baseName.startsWith('._') || fullName.includes('__MACOSX/')) continue;
    const isImg = /\.(png|jpe?g|webp)$/i.test(baseName);
    const isCsv = /\.(csv|txt)$/i.test(baseName);
    if (!isImg && !isCsv) continue;
    if (localHeaderOff + 30 > u8.length || view.getUint32(localHeaderOff, true) !== 0x04034b50) continue;

    const lNameLen = view.getUint16(localHeaderOff + 26, true);
    const lExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const compBytes = u8.subarray(dataStart, dataStart + compSize);

    let rawBytes = null;
    if (method === 0) {
      rawBytes = compBytes;
    } else if (method === 8) {
      try {
        rawBytes = await inflateRawBytes(compBytes);
      } catch (err) {
        console.warn('[PokéTrade] ZIP deflate error:', baseName, err);
        continue;
      }
    } else {
      continue;
    }

    if (isImg) {
      const ext = baseName.split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      images.push({ name: baseName, blob: new Blob([rawBytes], { type: mime }) });
    } else if (isCsv) {
      const text = decoder.decode(rawBytes).replace(/^\uFEFF/, '').trim();
      if (text && (!csvText || /\.csv$/i.test(baseName))) {
        csvText = text;
        csvName = baseName;
      }
    }
  }
  images.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return { images, csvText, csvName };
}

function getAiSingleZipPrompt(lang = 'en') {
  const reportLang = getPromptReportLangName(lang);
  return [
    'Read the attached Pokémon GO screenshot of ONE Pokémon (individual detail screen) and return ONE ZIP file containing a headerless 11-column CSV file (list.csv, exactly ONE row for that single Pokémon) plus any needed cropped images:',
    '',
    'Language Rule:',
    '- Perform all internal processing and CSV formatting in English.',
    `- Write all progress updates and your final processing report in ${reportLang}.`,
    '',
    'Step 0 — Classify the single Pokémon first before creating any image:',
    '- Costume check: Is this a Costume Pokémon (hat/outfit/event costume)? If NO (standard/normal/regional/origin/Unown/Vivillon/Furfrou/Spinda/Oricorio/Gigantamax), DO NOT crop or export a Pokémon PNG. Leave ImageFile BLANK.',
    '- Background check: Does the screenshot show a Location Background or Special Background? If YES, you MUST create a background image file and link it in BgImageFile.',
    '',
    '1) A ZIP file containing the CSV file (list.csv, exactly one row) AND ONLY needed custom images (Costume Pokémon PNG and/or Background image):',
    '[A] Costume Pokémon PNGs (RGBA, transparent background) — STRICTLY COSTUME POKÉMON ONLY:',
    '- NEVER crop or include PNGs for non-costume Pokémon (e.g. normal Mewtwo, Charizard, Galarian Zapdos, etc.) because the app uses official artwork automatically.',
    '- For Costume Pokémon only: name PNGs in reading order (e.g. 01_pikachu_coat.png), cleanly isolate ONLY the Pokémon + its costume onto a fully transparent RGBA background, tightly crop (~2-3% padding), and center into a 256x256 square PNG.',
    '- UI & Background Pattern Removal Rules (CRITICAL):',
    '  1) Detail / Box screens: Completely remove the curved white semi-circular CP level arc (fan-shaped meter) and its white level dot, CP text, star/camera/close/menu icons, shiny/lucky sparkles, and the bottom white rounded info panel. Do NOT leave stray arc fragments or white panel edges attached to the Pokémon.',
    '  2) Pokédex screens: Completely remove the geometric grid / lattice background pattern (grid lines, squares, pale cyan/gray shading), Pokédex numbers, gender/shiny buttons, and tile borders—including any grid background trapped inside enclosed gaps (between legs, arms, tails, or accessories).',
    '  3) Protect white costumes & bodies: NEVER blindly delete all white/light-gray pixels globally (which puts holes in white hats, eyes, or fur).',
    '  4) Preferred method: If image editing/segmentation is available, cleanly erase overlapping UI (CP arc, white panel) and reconstruct any occluded Pokémon silhouette before exporting transparent RGBA. If using Python only, use foreground segmentation / edge-aware masking rather than single-color thresholding, remove detached thin arc/dot artifacts via connected-component filtering, clear enclosed background holes, and apply light edge defringing (no white halo).',
    '- Reuse identical costume images: if the same Pokémon with the exact same costume and shiny status appears multiple times, include only ONE PNG in the ZIP and reuse its filename.',
    '',
    '[B] Background Images (Location BG / Special BG) — REQUIRED when a special/location background is visible:',
    '- Create a reusable background image (JPEG or PNG, e.g. bg_tokyo.jpg, bg_tainan.jpg, bg_wild_area.jpg) and include it in the ZIP.',
    '- If image editing/generation is available, cleanly remove the Pokémon, CP arc, icons, and white info panel to reconstruct the scenic background. If only Python is available, crop the upper scenic background area cleanly and save it.',
    '- Reuse identical background images: if multiple Pokémon share the same Location/Special background, include only ONE background file in the ZIP and reuse the exact same filename in the BgImageFile column.',
    '- If NO costume Pokémon AND NO special/location background exists, the ZIP contains only list.csv.',
    '',
    '2) The headerless CSV inside the ZIP (list.csv) with EXACTLY 11 columns and exactly ONE row:',
    'Type,PokemonName,Form,Shiny,Background,Gigantamax,SpecialMove,Qty,Note,ImageFile,BgImageFile',
    'Rules:',
    '- Type: OFFER (For Trade; default) or WANT (Looking For). FT / LF are also accepted.',
    '- PokemonName: Official English Pokémon name (put regional prefix in Form, e.g. Vulpix,Alola)',
    '- Form: normal, alola, galar, hisui, paldea, origin, Unown letter (A-Z,!,?), Vivillon/Furfrou/Spinda/Oricorio/Flabébé/Rotom/Incarnate/Therian/Paldean Tauros (Combat/Blaze/Aqua)/Lycanroc/Toxtricity/Pumpkaboo size/Urshifu/Minior core (Red/Orange/Yellow/Green/Blue/Indigo/Violet Core) or other multi-form name, OR for Costume Pokémon write the concise costume name directly (e.g. Safari Hat, Red hooded costume) instead of generic "costume". Append (Male)/(Female) (or ♂/♀) to Form for ANY Pokémon when gender matters (e.g. Safari Hat (Female), Alola (Male), Female).',
    '- Shiny: set to yes whenever the Pokémon shows shiny coloration or sparkle effects around it; otherwise no.',
    '- Gigantamax / SpecialMove: yes or no',
    '- Background: none, location, or special',
    '- Qty: Integer count (merge identical rows with summed Qty; default 1)',
    '- Note (REQUIRED when Background is location or special): For Location BG, ALWAYS write the official in-game event city/landmark name (e.g. Tokyo LBG, Chiba, Tennozu, Sendai, Tainan)—official Location BG city names are NOT private GPS info. For Special BG, ALWAYS write the event/theme/species background name (e.g. Wild Area, GO Fest, Zamazenta BG). Exclude ONLY personal info like Trainer Name or the personal catch address/map at the bottom of the screen.',
    '- ImageFile (10th column): exact costume PNG filename from the ZIP ONLY for Costume Pokémon; MUST be BLANK for non-costume Pokémon.',
    '- BgImageFile (11th column): exact shared background filename from the ZIP (e.g. bg_tokyo.jpg) when a Location/Special background image is created; otherwise BLANK.',
    '- Always include all 11 columns (10 commas per row) even when ImageFile or BgImageFile is blank.',
    '- Exclude untradable Mythical Pokémon (Mew, Celebi, Jirachi, Deoxys, Darkrai, Genesect, Hoopa, Zarude). Meltan and Melmetal ARE tradable and may be included.',
    '',
    'Example (one row only):',
    'OFFER,Pikachu,Safari Hat,yes,location,no,no,1,Tokyo LBG,01_pikachu_safari.png,bg_tokyo.jpg'
  ].join('\n');
}


export class HostUI {
  constructor({ store, pokedex, showToast, onStateChanged, onCatalogUpdated, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.onStateChanged = onStateChanged;
    this.onCatalogUpdated = typeof onCatalogUpdated === 'function' ? onCatalogUpdated : (() => {});
    this.syncModalLock = syncModalLock || (() => {});
    this._isRefreshingCatalog = false;
    this._pickerScrollSeq = 0;
    this._manifestSyncInFlight = false;
    this._manifestSyncSeq = 0;
    this._isSyncRerender = false;
    this._pickerAutoScroll = null;
    this._resetPickerAutoScrollState();

    // Always-visible filter state per tab (Multi-Select AND tags)
    this.filters = {
      want: { q: '', tags: new Set() },
      offer: { q: '', tags: new Set() }
    };

    // Add/Edit modal state
    this.editor = {
      mode: 'add',
      type: 'want',
      editId: null,
      selectedDex: null,
      form: 'normal',
      unownSelected: new Set(['A']),
      customForm: '',
      gender: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      qty: 1,
      note: '',
      region: 'popular',
      regionLimit: 120
    };

    // Bulk modal state (Append default / Replace selectable)
    this.bulk = {
      activeTab: 'csv',
      importMode: 'append',
      overrideTarget: 'auto',
      defaultType: 'offer',
      mismatchDismissed: false,
      aiPromptCopied: false,
      aiReturnedFromExt: false,
      csvParsed: [],
      uncertainNotes: [],
      uncertainCount: 0,
      images: [],
      roSelections: {},
      roThumbMap: {},
      roParseSeq: 0,
      csvCatalogLoading: false,
      cropCols: 3,
      cropTarget: 'offer',
      cropImg: null,
      cropTopPct: 14,
      cropRowHPct: 18,
      cropDedupImg: true,
      bulkDedupImg: true,
      cropSelected: new Set(),
      cropItems: [],
      cropBatchDex: 25,
      rapidTarget: 'offer',
      rapidRegion: 'popular',
      rapidRegionLimit: 120,
      rapidQueue: []
    };

    this.roThumbCache = {};
    this._roLazyObservers = new Map();
    this._bindEvents();
  }

  get lang() {
    return this.store.getState().prefs.hostLang;
  }

  get partnerLang() {
    return this.store.getState().prefs.partnerLang;
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  _notifyImportResult({ added, merged }) {
    const lang = this.lang;
    if (added > 0 && merged > 0) {
      this.showToast(t('toastAddedMerged', lang, { added, merged }));
    } else if (merged > 0) {
      this.showToast(t('toastMergedOnly', lang, { merged }));
    } else {
      this.showToast(t('toastAdded', lang, { count: added }));
    }
  }

  // -------------------- Render Want & Offer Lists --------------------
  renderLists() {
    const state = this.store.getState();
    const lang = this.lang;
    this._renderNextStepBanner(state, lang);
    const stats = this.store.getQrTargetStats();

    this._renderQrMeter('#qr-meter-want', '#qr-alert-want', stats, lang);
    this._renderQrMeter('#qr-meter-offer', '#qr-alert-offer', stats, lang);

    this._renderFilterBar('want', lang);
    this._renderFilterBar('offer', lang);
    // Silhouette switch on the list screens themselves (proto.25):
    // visible while images are off, one press turns both settings on.
    const showHostImagesBar = shouldUseSilhouette()
      || this.store.getState().prefs?.roCatalogEnabled !== true;
    document.querySelectorAll('.host-images-bar').forEach((bar) => {
      bar.hidden = !showHostImagesBar;
      const btn = bar.querySelector('.host-show-images-btn');
      if (btn) btn.textContent = t('btnPreviewShowImages', lang);
    });

    this._renderCardGrid('#list-host-want', state.wants, 'want', lang);
    this._renderCardGrid('#list-host-offer', state.offers, 'offer', lang);
  }

  _renderQrMeter(meterSel, alertSel, stats, lang) {
    const el = this._el(meterSel);
    const alertEl = this._el(alertSel);
    if (!el) return;

    const prefs = this.store.getState().prefs || {};
    const hasKv = isServerLoggedIn(); // proto.16: cloud QR = server share

    if (hasKv) {
      el.className = 'qr-meter qr-meter-compact is-cloud';
      el.setAttribute('aria-label', `${t('qrTargetLabel', lang)} ${stats.total} Cloud`);
      el.innerHTML = `<span class="qr-meter-compact-label mono">☁️ QR ${stats.total}</span>`;
      if (alertEl) {
        alertEl.hidden = true;
      }
      return;
    }

    const ratio = Math.min(100, Math.round((stats.total / stats.max) * 100));
    const level = stats.isOverMax ? 'is-danger' : stats.isWarn ? 'is-warn' : '';
    el.className = `qr-meter qr-meter-compact${level ? ` ${level}` : ''}`;
    el.setAttribute('aria-label', `${t('qrTargetLabel', lang)} ${stats.total}/${stats.max}`);
    el.innerHTML = `
      <span class="qr-meter-compact-label mono">QR ${stats.total}/${stats.max}</span>
      <span class="qr-meter-track"><span class="qr-meter-fill" style="width:${ratio}%"></span></span>
    `;

    if (alertEl) {
      if (stats.isOverMax) {
        alertEl.hidden = false;
        alertEl.className = 'qr-alert is-danger';
        alertEl.textContent = t('qrOverNeedKvMsg', lang, { total: stats.total, max: stats.max });
      } else if (stats.isWarn) {
        alertEl.hidden = false;
        alertEl.className = 'qr-alert is-warn';
        alertEl.textContent = t('qrWarnMsg', lang, { total: stats.total, max: stats.max });
      } else {
        alertEl.hidden = true;
      }
    }
  }

  _renderFilterBar(type, lang) {
    const bar = this._el(`#filter-bar-${type}`);
    const f = this.filters[type];
    if (!bar) return;

    const input = bar.querySelector('.filter-search-input');
    if (input) input.placeholder = t('searchPlaceholder', lang);
    const clearBtn = bar.querySelector('.btn-clear-search');
    if (clearBtn) clearBtn.hidden = !f.q;

    // Multi-Select AND Chips (Order: All, Shiny, BG, Legendary, UB, G-Max [+ In Stock for Offer])
    const chips = [
      { key: 'all', label: t('filterAll', lang) },
      { key: 'shiny', label: t('filterShiny', lang) },
      { key: 'bg', label: t('filterBg', lang) },
      { key: 'legendary', label: t('filterLegendary', lang) },
      { key: 'ub', label: t('filterUb', lang) },
      { key: 'gmax', label: t('filterGmax', lang) },
      ...(type === 'offer' ? [{ key: 'instock', label: t('filterInStock', lang) }] : [])
    ];
    const chipRow = bar.querySelector('.filter-chips');
    if (chipRow) {
      chipRow.innerHTML = chips
        .map((c) => {
          const isActive = c.key === 'all' ? f.tags.size === 0 : f.tags.has(c.key);
          return `<button class="chip chip-compact ${isActive ? 'is-active' : ''}" data-filter-type="${type}" data-filter-tag="${c.key}" type="button" aria-pressed="${isActive}">${renderFilterChipLabel(c.key, c.label)}</button>`;
        })
        .join('');
    }

    // Sort Selector (Display-language Name Sort included)
    const sortSel = this._el(`#sort-select-${type}`);
    if (sortSel) {
      const currentSort =
        type === 'want'
          ? (this.store.getState().prefs.sortWant || 'recent')
          : (this.store.getState().prefs.sortOffer || 'recent');
      const opts = [
        { val: 'recent', label: t('sortRecent', lang) },
        { val: 'dex', label: t('sortDex', lang) },
        { val: 'name', label: t('sortName', lang) },
        { val: 'rare', label: t('sortRare', lang) },
        ...(type === 'offer' ? [{ val: 'qty', label: t('sortQty', lang) }] : [])
      ];
      sortSel.innerHTML = opts
        .map((o) => `<option value="${o.val}">⇅ ${escapeHtml(o.label)}</option>`)
        .join('');
      sortSel.value = opts.some((o) => o.val === currentSort) ? currentSort : 'recent';
      const dirBtn = this._el(`#sort-dir-${type}`);
      if (dirBtn) {
        const dir = (type === 'want' ? this.store.getState().prefs.sortDirWant : this.store.getState().prefs.sortDirOffer) === 'desc' ? 'desc' : 'asc';
        dirBtn.textContent = dir === 'desc' ? '↓' : '↑';
        dirBtn.setAttribute('aria-pressed', String(dir === 'desc'));
        dirBtn.setAttribute('aria-label', t('sortDirToggle', lang, { dir: t(dir === 'desc' ? 'sortDirDesc' : 'sortDirAsc', lang) }));
        dirBtn.title = t(dir === 'desc' ? 'sortDirDesc' : 'sortDirAsc', lang);
      }
    }

    const viewMode = this.store.getState().prefs.hostViewMode || 'list';
    bar.querySelectorAll('.btn-view-toggle').forEach((btn) => {
      const on = btn.dataset.viewMode === viewMode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  _applyFilters(items, type) {
    const f = this.filters[type];
    const qNorm = normalizeQuery(f.q);
    const tags = f.tags;

    const filtered = items.filter((item) => {
      // Strict AND condition across all selected attribute/category chips
      if (tags.has('shiny') && !item.shiny) return false;
      if (tags.has('bg') && item.bg === 'none') return false;
      if (tags.has('gmax') && !item.gmax) return false;
      if (tags.has('legendary') && !this.pokedex.isLegendary(item.dex)) return false;
      if (tags.has('ub') && !this.pokedex.isUltraBeast(item.dex)) return false;
      if (tags.has('instock') && (Number(item.qty) || 0) < 1) return false;

      if (qNorm) {
        const names = item.name || this.pokedex.getNames(item.dex);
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

    const sortKey =
      type === 'want'
        ? (this.store.getState().prefs.sortWant || 'recent')
        : (this.store.getState().prefs.sortOffer || 'recent');

    const sortDir =
      (type === 'want' ? this.store.getState().prefs.sortDirWant : this.store.getState().prefs.sortDirOffer) === 'desc'
        ? 'desc'
        : 'asc';
    return sortPokemonItems(filtered, {
      sortKey,
      sortDir,
      lang: this.lang,
      pokedex: this.pokedex,
      type
    });
  }

  _renderCardGrid(gridSel, items, type, lang) {
    const grid = this._el(gridSel);
    if (!grid) return;
    const viewMode = this.store.getState().prefs.hostViewMode || 'list';
    grid.classList.toggle('is-tile-grid', viewMode === 'tile');
    const pLang = this.partnerLang;
    const filtered = this._applyFilters(items, type);

    const countEl = this._el(`#filter-count-${type}`);
    if (countEl) {
      countEl.textContent = `${filtered.length}/${items.length}`;
      countEl.classList.toggle('is-filtered', filtered.length !== items.length);
    }

    if (!filtered.length) {
      if (items.length === 0) {
        grid.innerHTML = `
          <div class="empty-card empty-start-card">
            <strong class="empty-start-title">${escapeHtml(t('emptyStartTitle', lang))}</strong>
            <p class="empty-start-desc">${escapeHtml(t(type === 'want' ? 'emptyStartDescWant' : 'emptyStartDescOffer', lang))}</p>
            <div class="empty-start-actions">
              <button class="btn btn-primary empty-start-btn empty-start-btn-primary" type="button" data-empty-bulk="${type}">${escapeHtml(t('btnEmptyListImage', lang))}</button>
              <button class="btn btn-secondary empty-start-btn empty-start-btn-rapid" type="button" data-empty-rapid="${type}">${escapeHtml(t('btnEmptyRapid', lang))}</button>
              <button class="btn btn-secondary empty-start-btn empty-start-btn-add" type="button" data-empty-add="${type}">${escapeHtml(t('btnEmptyAdd', lang))}</button>
            </div>
          </div>`;
      } else {
        grid.innerHTML = `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;
      }
      return;
    }

    grid.innerHTML = filtered
      .map((item) => {
        const isZero = type === 'offer' && (Number(item.qty) || 0) === 0;
        const isPaused = Boolean(item.paused);
        const pauseBtnHtml = `
          <button class="btn-pause btn-pause-slim ${isPaused ? 'is-off' : ''}"
                  data-pause-type="${type}" data-id="${escapeHtml(item.id)}" type="button">
            ${escapeHtml(isPaused ? t('statusPaused', lang) : t('statusActive', lang))}
          </button>
        `;

        const stockStepperHtml =
          type === 'offer'
            ? `
              <div class="slim-stock-stepper">
                <button class="btn-stock-slim btn-stock btn-stock-minus" data-stock-id="${escapeHtml(item.id)}" data-delta="-1" type="button" aria-label="Decrease">−</button>
                <span class="mono slim-stock-val">×${item.qty}</span>
                <button class="btn-stock-slim btn-stock btn-stock-plus" data-stock-id="${escapeHtml(item.id)}" data-delta="1" type="button" aria-label="Increase">+</button>
              </div>
            `
            : '';

        return renderSlimCard(item, {
          pokedex: this.pokedex,
          primaryLang: lang,
          subLang: pLang,
          showSubName: true,
          showNoteIcon: true,
          viewMode,
          isZero,
          isPaused,
          bodyAttrs: `data-edit-type="${type}" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('btnEdit', lang))}"`,
          rightHtml: pauseBtnHtml,
          rightTopHtml: pauseBtnHtml,
          rightBottomHtml: stockStepperHtml
        });
      })
      .join('');
  }

  // -------------------- Smart +Add / Edit Modal --------------------
  _renderNextStepBanner(state, lang) {
    const banner = this._el('#host-next-step-banner');
    if (!banner) return;
    const total = (state.wants?.length || 0) + (state.offers?.length || 0);
    const show = total > 0 && !state.meta?.nextStepDismissed;
    banner.hidden = !show;
    if (!show) return;
    const txt = this._el('#next-step-banner-text');
    if (txt) txt.textContent = t('nextStepBannerText', lang);
    const btnA = this._el('#btn-next-step-approach');
    if (btnA) btnA.textContent = t('nextStepBtnApproach', lang);
    const btnP = this._el('#btn-next-step-print');
    if (btnP) btnP.textContent = t('nextStepBtnPrint', lang);
    const btnC = this._el('#btn-next-step-catalog');
    if (btnC) btnC.textContent = t('nextStepBtnCatalog', lang);
  }

  _syncManifestAndRefreshEditor() {
    const roBase = resolveCatalogBaseUrl(this.store.getState().prefs);
    if (!roBase || navigator.onLine === false) return;
    const cached = getCachedManifest();
    // Manual-first KV conservation: auto-fetch on initial uncached load, URL change, or one-time legacy pre-pack migration
    if (cached && cached.baseUrl === roBase && cached.fetchedAt && !needsThumbPackMigrationSync(cached, roBase)) return;
    const mySeq = this._pickerScrollSeq;
    this._manifestSyncInFlight = true;
    this._manifestSyncSeq = mySeq;
    syncCatalogManifest(roBase, { ifMissingOnly: true }).then((res) => {
      if (res?.ok && res.manifest?.items?.length) {
        this.onCatalogUpdated();
        const addModal = this._el('#modal-add');
        if (addModal && !addModal.hidden) {
          this._preserveAddInputs();
          this._isSyncRerender = true;
          try {
            this._renderAddModal();
          } finally {
            this._isSyncRerender = false;
          }
        }
        const bulkModal = this._el('#modal-bulk');
        if (bulkModal && !bulkModal.hidden) this._renderBulkModal();
      }
    }).catch(() => {}).finally(() => {
      if (this._manifestSyncSeq === mySeq) {
        this._manifestSyncInFlight = false;
      }
      if (mySeq === this._pickerScrollSeq && this._pickerAutoScroll) {
        for (const kind of ['costume', 'bg']) {
          const st = this._pickerAutoScroll[kind];
          if (st && !st.rafScheduled) {
            st.pending = false;
          }
        }
      }
    });
  }

  _preserveAddInputs() {
    if (!this.editor) return;
    const noteEl = this._el('#input-add-note');
    if (noteEl) this.editor.note = noteEl.value;
    const cfEl = this._el('#input-custom-form');
    if (cfEl) this.editor.customForm = cfEl.value;
  }

  async _manualRefreshCatalog({ triggerBtn = null, reparseCsv = false } = {}) {
    const lang = this.lang;
    const roBase = resolveCatalogBaseUrl(this.store.getState().prefs);
    if (!roBase) return;
    if (navigator.onLine === false) {
      this.showToast(t('toastRoCatalogError', lang));
      return;
    }
    if (this._isRefreshingCatalog) return;

    this._isRefreshingCatalog = true;
    const inlineBtns = [
      this._el('#btn-add-refresh-costumes'),
      this._el('#btn-add-refresh-costumes-empty'),
      this._el('#btn-add-refresh-bgs'),
      triggerBtn
    ].filter((b, i, arr) => b && arr.indexOf(b) === i);
    const savedLabels = new Map();
    for (const b of inlineBtns) {
      savedLabels.set(b, b.textContent);
      b.disabled = true;
    }
    if (triggerBtn) triggerBtn.textContent = t('roRefreshingInline', lang);

    try {
      const res = await syncCatalogManifest(roBase, { force: true, manual: true });
      if (res?.reason === 'cooldown') {
        this.showToast(t('toastRoCatalogCooldown', lang));
      } else if (res?.reason === 'empty_manifest' || res?.reason === 'manifest_shrink') {
        this.showToast(t('toastRoCatalogEmptyManifest', lang));
      } else if (res?.ok && res.manifest) {
        this.onCatalogUpdated();
        const addModal = this._el('#modal-add');
        if (addModal && !addModal.hidden) {
          this._preserveAddInputs();
          this._isSyncRerender = true;
          try {
            this._renderAddModal();
          } finally {
            this._isSyncRerender = false;
          }
        }
        const bulkModal = this._el('#modal-bulk');
        if (bulkModal && !bulkModal.hidden) {
          this._renderBulkModal();
          if (reparseCsv && (this._el('#input-bulk-csv')?.value || '').trim()) {
            await this._parseAndPreviewCsv();
          }
        }
        const msg = res.notModified
          ? t('toastRoCatalogAlreadyLatest', lang)
          : res.addedCount > 0
            ? t('toastRoCatalogUpdatedAdded', lang, { diff: res.addedCount })
            : t('toastRoCatalogUpdated', lang);
        this.showToast(msg);
      } else {
        this.showToast(t('toastRoCatalogError', lang));
      }
    } finally {
      this._isRefreshingCatalog = false;
      for (const b of inlineBtns) {
        b.disabled = false;
        if (savedLabels.has(b) && b.textContent === t('roRefreshingInline', lang)) {
          b.textContent = savedLabels.get(b);
        }
      }
    }
  }

  _fetchRoThumbsAndRefresh(keyVerPairs, onLoaded) {
    const roBase = resolveCatalogBaseUrl(this.store.getState().prefs);
    if (!roBase || !keyVerPairs.length) return;
    const missing = keyVerPairs.filter(([k]) => k && !this.roThumbCache[k]);
    if (!missing.length) return;
    fetchCatalogAssetsBatch(roBase, missing).then((resMap) => {
      let updated = false;
      for (const [k, r] of resMap.entries()) {
        if (r && r.ok && r.dataUrl) {
          this.roThumbCache[k] = r.dataUrl;
          updated = true;
        }
      }
      if (updated && typeof onLoaded === 'function') onLoaded();
    }).catch(() => {});
  }

  _disconnectLazyRoThumbs(slotKey) {
    const rec = this._roLazyObservers?.get(slotKey);
    if (!rec) return;
    rec.active = false;
    if (rec.timer) clearTimeout(rec.timer);
    if (rec.retryTimers) {
      for (const tid of rec.retryTimers) clearTimeout(tid);
      rec.retryTimers.clear();
    }
    if (rec.onOnline) window.removeEventListener('online', rec.onOnline);
    if (rec.observer) rec.observer.disconnect();
    this._roLazyObservers.delete(slotKey);
  }

  _applyLoadedLazyThumb(containerEl, assetKey, dataUrl, { cover = false } = {}) {
    if (!containerEl || !assetKey || !dataUrl) return;
    const tiles = containerEl.querySelectorAll('[data-lazy-thumb-key]');
    for (const tile of tiles) {
      if (tile.dataset.lazyThumbKey !== assetKey) continue;
      const ph = tile.querySelector('.ro-thumb-placeholder');
      if (ph) {
        const img = document.createElement('img');
        img.src = dataUrl;
        img.alt = '';
        if (cover) img.style.objectFit = 'cover';
        ph.replaceWith(img);
      }
      delete tile.dataset.lazyThumbKey;
      delete tile.dataset.lazyThumbVer;
    }
  }

  _observeLazyRoThumbs(containerEl, { slotKey = '', cover = false, root = null } = {}) {
    if (!containerEl || shouldUseSilhouette()) return;
    const key = slotKey || containerEl.id || 'default';
    this._disconnectLazyRoThumbs(key);

    const targets = Array.from(containerEl.querySelectorAll('[data-lazy-thumb-key]'));
    if (!targets.length) return;

    const roBase = resolveCatalogBaseUrl(this.store.getState().prefs);
    if (!roBase) return;

    const MAX_LAZY_RETRIES = 3;
    const LAZY_RETRY_COOLDOWN_MS = 4000;
    const isRetryableReason = (reason) => {
      const r = String(reason || '');
      return r === 'network' || r === 'timeout' || /^http_5\d\d$/.test(r);
    };
    const pendingMap = new Map();       // assetKey -> v
    const retryCounts = new Map();      // assetKey -> count
    const permanentFailed = new Set();  // not_found / auth / bad_response -> never retry
    const rec = { observer: null, timer: null, retryTimers: new Set(), onOnline: null, active: true, rateLimited: false };
    this._roLazyObservers.set(key, rec);

    const stopOnRateLimit = () => {
      rec.rateLimited = true;
      pendingMap.clear();
      if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
      for (const tid of rec.retryTimers) clearTimeout(tid);
      rec.retryTimers.clear();
      if (rec.observer) rec.observer.disconnect();
    };

    const requeueFailedKeys = (failedKeys) => {
      if (!rec.active || rec.rateLimited || !failedKeys.length || !rec.observer) return;
      const eligible = [];
      for (const fk of failedKeys) {
        if (permanentFailed.has(fk)) continue;
        const tries = retryCounts.get(fk) || 0;
        if (tries >= MAX_LAZY_RETRIES) continue;
        retryCounts.set(fk, tries + 1);
        eligible.push(fk);
      }
      if (!eligible.length) return;
      const tid = setTimeout(() => {
        rec.retryTimers.delete(tid);
        if (!rec.active || rec.rateLimited || !rec.observer) return;
        const failSet = new Set(eligible);
        containerEl.querySelectorAll('[data-lazy-thumb-key]').forEach((tile) => {
          const tk = tile.dataset.lazyThumbKey;
          if (tk && failSet.has(tk) && !permanentFailed.has(tk)) {
            rec.observer.observe(tile);
          }
        });
      }, LAZY_RETRY_COOLDOWN_MS);
      rec.retryTimers.add(tid);
    };

    const flushPending = () => {
      rec.timer = null;
      if (!rec.active || rec.rateLimited || !pendingMap.size) return;
      const pairs = [];
      for (const [k, v] of pendingMap.entries()) {
        if (permanentFailed.has(k)) continue;
        const cached = this.roThumbCache[k];
        if (cached) {
          this._applyLoadedLazyThumb(containerEl, k, cached, { cover });
        } else {
          pairs.push([k, v]);
        }
      }
      pendingMap.clear();
      if (!pairs.length) return;

      fetchCatalogAssetsBatch(roBase, pairs)
        .then((resMap) => {
          if (!rec.active || rec.rateLimited) return;
          const retryableKeys = [];
          for (const [k] of pairs) {
            const r = resMap.get(k);
            if (r && r.ok && r.dataUrl) {
              this.roThumbCache[k] = r.dataUrl;
              retryCounts.delete(k);
              this._applyLoadedLazyThumb(containerEl, k, r.dataUrl, { cover });
            } else if (r?.reason === 'rate_limit') {
              stopOnRateLimit();
              return;
            } else if (isRetryableReason(r?.reason)) {
              retryableKeys.push(k);
            } else {
              // not_found / auth / bad_response -> do NOT retry (prevents IP miss-limit 429)
              permanentFailed.add(k);
            }
          }
          if (retryableKeys.length) requeueFailedKeys(retryableKeys);
        })
        .catch(() => {
          if (!rec.active || rec.rateLimited) return;
          requeueFailedKeys(pairs.map(([k]) => k));
        });
    };

    const scheduleKey = (assetKey, ver) => {
      if (!assetKey || rec.rateLimited || permanentFailed.has(assetKey)) return;
      if (this.roThumbCache[assetKey]) {
        this._applyLoadedLazyThumb(containerEl, assetKey, this.roThumbCache[assetKey], { cover });
        return;
      }
      pendingMap.set(assetKey, Number(ver) || 1);
      if (!rec.timer) {
        rec.timer = setTimeout(flushPending, 50);
      }
    };

    if (typeof IntersectionObserver !== 'function') {
      targets.slice(0, 24).forEach((el) => scheduleKey(el.dataset.lazyThumbKey, el.dataset.lazyThumbVer));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!rec.active || rec.rateLimited) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          observer.unobserve(el);
          scheduleKey(el.dataset.lazyThumbKey, el.dataset.lazyThumbVer);
        }
      },
      {
        root: root || null,
        rootMargin: '80px 40px',
        threshold: 0.01
      }
    );
    rec.observer = observer;
    for (const el of targets) {
      observer.observe(el);
    }

    // Auto-recover transient-failed placeholders when connectivity returns (skip not_found/auth/rate_limit)
    rec.onOnline = () => {
      if (!rec.active || rec.rateLimited || !rec.observer) return;
      retryCounts.clear();
      containerEl.querySelectorAll('[data-lazy-thumb-key]').forEach((tile) => {
        const tk = tile.dataset.lazyThumbKey;
        if (tk && !permanentFailed.has(tk)) {
          rec.observer.observe(tile);
        }
      });
    };
    window.addEventListener('online', rec.onOnline);
  }

  _resolveRoPreviewSrc(roObj, kind) {
    if (!roObj || shouldUseSilhouette()) return '';
    const resolved = kind === 'bg' ? resolveBgImage(roObj) : resolveCustomImage(roObj);
    if (resolved) return resolved;
    const tKey = kind === 'bg' ? roObj.roBgThumbKey : roObj.roCostumeThumbKey;
    const sKey = kind === 'bg' ? roObj.roBgStdKey : roObj.roCostumeStdKey;
    return (tKey && this.roThumbCache[tKey]) || (sKey && this.roThumbCache[sKey]) || '';
  }

  openAddModal(type) {
    this._resetPickerAutoScrollState({ costume: false, bg: false });
    this.editor = {
      mode: 'add',
      type,
      editId: null,
      selectedDex: null,
      form: 'normal',
      unownSelected: new Set(['A']),
      customForm: '',
      gender: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      qty: 1,
      note: '',
      customImageId: '',
      pendingCustomImage: '',
      pendingCustomImageLabel: '',
      bgImageId: '',
      pendingBgImage: '',
      pendingBgImageLabel: '',
      roCostume: null,
      roBg: null,
      roCostumeQuery: '',
      roBgQuery: '',
      shinyOnlyCostumes: false
    };
    this._el('#input-add-search').value = '';
    this._renderAddModal();
    this._el('#modal-add').hidden = false;
    this.syncModalLock();
    this._syncManifestAndRefreshEditor();
  }

  openEditModal(type, id) {
    const list = type === 'want' ? this.store.getState().wants : this.store.getState().offers;
    const item = list.find((x) => x.id === id);
    if (!item) return;

    const roEnabled = this.store.getState().prefs?.roCatalogEnabled === true;
    this._resetPickerAutoScrollState({
      costume: Boolean(roEnabled && item.roCostumeId && !item.customImageId),
      bg: Boolean(roEnabled && item.roBgId && item.bg !== 'none' && !item.bgImageId)
    });
    this.editor = {
      mode: 'edit',
      type,
      editId: id,
      selectedDex: item.dex,
      form: item.form || 'normal',
      unownSelected: new Set([item.form || 'A']),
      customForm: item.form === 'costume' ? (item.formLabel || '') : '',
      gender: item.gender === 'm' || item.gender === 'f' ? item.gender : '',
      shiny: Boolean(item.shiny),
      bg: item.bg || 'none',
      gmax: Boolean(item.gmax),
      move: Boolean(item.move),
      qty: type === 'offer' ? Number(item.qty) : 1,
      note: item.note || '',
      customImageId: item.customImageId || '',
      pendingCustomImage: '',
      pendingCustomImageLabel: '',
      bgImageId: item.bgImageId || '',
      pendingBgImage: '',
      pendingBgImageLabel: '',
      roCostume: item.roCostumeId ? (() => {
        const m = getCachedManifest();
        const found = m?.items?.find((x) => x.id === item.roCostumeId) || null;
        const k = found ? resolveItemAssetKeys(found, Boolean(item.shiny)) : null;
        return {
          roCostumeId: item.roCostumeId,
          roCostumeThumbKey: item.roCostumeThumbKey || '',
          roCostumeStdKey: item.roCostumeStdKey || '',
          roCostumeVer: item.roCostumeVer || 1,
          roCostumePendingStd: Boolean(item.roCostumePendingStd),
          label: found?.label || '',
          usedNormalFallback: Boolean(item.shiny && k?.usedNormalFallback)
        };
      })() : null,
      roBg: item.roBgId ? (() => {
        const m = getCachedManifest();
        const found = m?.items?.find((x) => x.id === item.roBgId) || null;
        return {
          roBgId: item.roBgId,
          roBgThumbKey: item.roBgThumbKey || '',
          roBgStdKey: item.roBgStdKey || '',
          roBgVer: item.roBgVer || 1,
          roBgPendingStd: Boolean(item.roBgPendingStd),
          label: found?.label || item.roBgLabel || ''
        };
      })() : null,
      roCostumeQuery: '',
      roBgQuery: '',
      shinyOnlyCostumes: false
    };
    this._el('#input-add-search').value = '';
    this._syncManifestAndRefreshEditor();
    this._renderAddModal();
    this._el('#modal-add').hidden = false;
    this.syncModalLock();
  }

  _selectDexInEditor(dex) {
    if (this.editor.mode === 'edit') return;
    const id = Number(dex);
    if (this.pokedex.isUntradableMythical(id)) {
      this.showToast(t('toastMythicalExcluded', this.lang));
      return;
    }
    this.editor.selectedDex = id;
    const picker = getSpecialPickerForDex(id);
    if (picker && !picker.multi) {
      this.editor.form = picker.defaultCode || picker.items[0].code;
    } else if (picker?.multi) {
      this.editor.unownSelected = new Set(['A']);
    } else {
      this.editor.form = 'normal';
    }
    if (!hasGmaxForDex(id)) {
      this.editor.gmax = false;
    }
    this._resetPickerAutoScrollState({ costume: false, bg: false });
    this.editor.roCostume = null;
    this.editor.roCostumeQuery = '';
    this.editor.shinyOnlyCostumes = false;
    this._renderAddModal();
  }

  _nowMs() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
  }

  _resetPickerAutoScrollState({ costume = false, bg = false } = {}) {
    if (this._pickerAutoScroll) {
      for (const kind of ['costume', 'bg']) {
        const prev = this._pickerAutoScroll[kind];
        if (prev?.rafId && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(prev.rafId);
        }
      }
    }
    this._pickerScrollSeq = (this._pickerScrollSeq || 0) + 1;
    this._pickerAutoScroll = {
      costume: { pending: Boolean(costume), userScrolled: false, lastAutoTop: null, ignoreScrollUntil: 0, rafId: 0, rafScheduled: false },
      bg: { pending: Boolean(bg), userScrolled: false, lastAutoTop: null, ignoreScrollUntil: 0, rafId: 0, rafScheduled: false }
    };
  }

  _isManifestSyncActiveForSession() {
    return Boolean(this._manifestSyncInFlight && this._manifestSyncSeq === this._pickerScrollSeq);
  }

  _markPickerUserInteracted(kind) {
    const st = this._pickerAutoScroll?.[kind];
    if (!st) return;
    if (st.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    st.rafScheduled = false;
    st.pending = false;
    st.userScrolled = true;
  }

  _handlePickerHiddenForAutoScroll(kind, { forceClear = false } = {}) {
    const st = this._pickerAutoScroll?.[kind];
    if (!st) return;
    if (st.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    st.rafScheduled = false;
    if (forceClear || !this._isManifestSyncActiveForSession()) {
      st.pending = false;
    }
  }

  _restorePickerScrollTop(gridEl, kind, top) {
    if (!gridEl) return;
    const st = this._pickerAutoScroll?.[kind];
    if (st) {
      st.ignoreScrollUntil = this._nowMs() + 250;
    }
    gridEl.scrollTop = top;
    if (st) {
      st.lastAutoTop = gridEl.scrollTop;
    }
  }

  _bindPickerScrollGuards() {
    const pairs = [
      ['costume', '#add-ro-costume-picker-grid'],
      ['bg', '#add-ro-bg-lib-grid']
    ];
    for (const [kind, sel] of pairs) {
      const gridEl = this._el(sel);
      if (!gridEl) continue;
      const mark = () => this._markPickerUserInteracted(kind);
      gridEl.addEventListener('wheel', mark, { passive: true });
      gridEl.addEventListener('touchmove', mark, { passive: true });
      gridEl.addEventListener('pointerdown', mark, { passive: true });
      gridEl.addEventListener('scroll', () => {
        const st = this._pickerAutoScroll?.[kind];
        if (!st) return;
        if (this._nowMs() < st.ignoreScrollUntil && st.lastAutoTop !== null && Math.abs(gridEl.scrollTop - st.lastAutoTop) <= 2) {
          return;
        }
        this._markPickerUserInteracted(kind);
      }, { passive: true });
    }
  }

  _schedulePickerAutoScroll(gridEl, kind, itemSel) {
    const st = this._pickerAutoScroll?.[kind];
    if (!st || !st.pending || st.userScrolled) return;
    if (!gridEl || !gridEl.querySelector(itemSel)) {
      if (!this._isManifestSyncActiveForSession()) {
        st.pending = false;
      }
      return;
    }
    const mySeq = this._pickerScrollSeq;
    if (st.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(st.rafId);
    }
    st.rafScheduled = true;
    st.rafId = requestAnimationFrame(() => {
      st.rafId = 0;
      st.rafScheduled = false;
      if (mySeq !== this._pickerScrollSeq) return;
      const addModal = this._el('#modal-add');
      if (!addModal || addModal.hidden || st.userScrolled || !st.pending) {
        st.pending = false;
        return;
      }
      if (gridEl.closest('[hidden]') || gridEl.clientHeight <= 0) {
        if (!this._isManifestSyncActiveForSession()) {
          st.pending = false;
        }
        return;
      }
      this._scrollPickerToSelected(gridEl, kind, itemSel);
      st.pending = false;
    });
  }

  _scrollPickerToSelected(gridEl, kind, itemSel) {
    if (!gridEl || gridEl.clientHeight <= 0) return false;
    const sel = gridEl.querySelector(itemSel);
    if (!sel) return false;
    const gridRect = gridEl.getBoundingClientRect();
    const selRect = sel.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      gridEl.scrollTop + (selRect.top - gridRect.top) - Math.floor((gridEl.clientHeight - sel.offsetHeight) / 2)
    );
    const st = this._pickerAutoScroll?.[kind];
    if (st) {
      st.ignoreScrollUntil = this._nowMs() + 250;
    }
    gridEl.scrollTop = targetTop;
    if (st) {
      st.lastAutoTop = gridEl.scrollTop;
    }
    return true;
  }

  _renderAddModal() {
    const lang = this.lang;
    const pLang = this.partnerLang;
    const ed = this.editor;
    const isEdit = ed.mode === 'edit';

    this._el('#add-modal-title').textContent =
      isEdit
        ? t('editModalTitle', lang)
        : ed.type === 'want'
          ? t('addModalTitleWant', lang)
          : t('addModalTitleOffer', lang);

    // Hide species switcher / search when editing an existing entry
    this._el('#add-quick-specials-wrap').hidden = isEdit;
    this._el('#lbl-select-pokemon').hidden = isEdit;
    this._el('#add-search-bar-wrap').hidden = isEdit;
    this._el('#add-region-chips').hidden = isEdit;
    this._el('#add-search-results').hidden = isEdit;

    if (!isEdit) {
      this._el('#lbl-quick-specials').textContent = t('quickFormsLabel', lang);
      this._el('#add-quick-specials').innerHTML = QUICK_SPECIAL_SPECIES.map(
        (s) => `
          <button class="chip ${ed.selectedDex === s.dex ? 'is-active' : ''}" data-quick-dex="${s.dex}" type="button">
            ${s.icon} ${escapeHtml(s.label)}
          </button>`
      ).join('');

      this._el('#lbl-select-pokemon').textContent = t('labelSelectPokemon', lang);
      this._el('#input-add-search').placeholder = t('searchPlaceholder', lang);
    }
    this._el('#lbl-form').textContent = t('labelForm', lang);
    this._el('#lbl-special-picker').textContent = t('labelSpecialPicker', lang);
    this._el('#lbl-custom-form').textContent = t('labelCustomForm', lang);
    this._el('#input-custom-form').placeholder = t('placeholderCustomForm', lang);
    this._el('#lbl-attrs').textContent = t('labelAttrs', lang);
    this._el('#lbl-qty').textContent = t('labelQty', lang);
    this._el('#lbl-note').textContent = t('labelNote', lang);
    const activePreviewUrl = ed.pendingCustomImage || (ed.customImageId ? this.store.getCustomImage(ed.customImageId) : '') || this._resolveRoPreviewSrc(ed.roCostume, 'costume');
    const lblCImg = this._el('#lbl-custom-img');
    if (lblCImg) lblCImg.textContent = t('fieldCustomImage', lang);
    const lblAdvanced = this._el('#lbl-advanced-title');
    if (lblAdvanced) lblAdvanced.textContent = t('advancedTitle', lang);
    const btnOpenSingleAi = this._el('#btn-open-single-ai-zip');
    if (btnOpenSingleAi) btnOpenSingleAi.textContent = t('singleAiTitle', lang);
    const lblBgField = this._el('#lbl-bg-img-field');
    if (lblBgField) lblBgField.textContent = t('fieldBgImage', lang);
    const btnPickCImg = this._el('#btn-pick-custom-img');
    if (btnPickCImg) btnPickCImg.textContent = t('btnPickCustomImage', lang);
    const btnClrCImg = this._el('#btn-clear-custom-img');
    if (btnClrCImg) {
      btnClrCImg.textContent = t('btnClearCustomImage', lang);
      btnClrCImg.hidden = !activePreviewUrl;
    }
    const hintCImg = this._el('#lbl-custom-img-hint');
    if (hintCImg) hintCImg.textContent = t('addCustomImgHint', lang);
    const activeCustomLabel = ed.pendingCustomImage
      ? (ed.pendingCustomImageLabel || '')
      : (ed.customImageId && typeof this.store.getCustomImageLabel === 'function' ? this.store.getCustomImageLabel(ed.customImageId) : '')
      || (ed.roCostume ? `${t('roCatalogLinkedBadge', lang)}${ed.roCostume.label ? ' · ' + ed.roCostume.label : ''}` : '');
    const prevCImg = this._el('#add-custom-img-preview');
    if (prevCImg) {
      prevCImg.hidden = !activePreviewUrl;
      prevCImg.src = activePreviewUrl || '';
      prevCImg.dataset.zoomCaption = activeCustomLabel;
    }
    const kwCImg = this._el('#add-custom-img-keyword');
    if (kwCImg) {
      kwCImg.hidden = !(activePreviewUrl && activeCustomLabel);
      kwCImg.textContent = activeCustomLabel ? `🏷️ ${activeCustomLabel}` : '';
    }
    const libWrap = this._el('#add-custom-img-library');
    const libGrid = this._el('#add-custom-img-lib-grid');
    const lblReuse = this._el('#lbl-reuse-custom-img');
    if (libWrap && libGrid) {
      const savedImgs = this.store.getCustomImagesList();
      if (savedImgs.length > 0) {
        libWrap.hidden = false;
        if (lblReuse) lblReuse.textContent = t('labelReuseCustomImage', lang);
        libGrid.innerHTML = savedImgs
          .map(({ id, dataUrl, label }) => {
            const isSel = !ed.pendingCustomImage && ed.customImageId === id;
            const cap = label ? `<span class="img-lib-caption">${escapeHtml(label)}</span>` : '';
            return `<button class="custom-img-lib-btn${isSel ? ' is-selected' : ''}${label ? ' has-caption' : ''}" type="button" data-cimg-id="${escapeHtml(id)}" title="${escapeHtml(label || '')}"><img src="${escapeHtml(dataUrl)}" alt="" decoding="async">${cap}</button>`;
          })
          .join('');
        libGrid.querySelectorAll('[data-cimg-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!this.editor) return;
            this._markPickerUserInteracted('costume');
            this.editor.customImageId = btn.dataset.cimgId || '';
            this.editor.pendingCustomImage = '';
            this.editor.roCostume = null;
            this.editor.pendingCustomImageLabel = '';
            this._renderAddModal();
          });
        });
      } else {
        libWrap.hidden = true;
        libGrid.innerHTML = '';
      }
    }

    this._renderRoCostumePickerOnly();

    const activeBgUrl = ed.pendingBgImage || (ed.bgImageId ? this.store.getBgImage(ed.bgImageId) : '') || this._resolveRoPreviewSrc(ed.roBg, 'bg');
    const hasRoBase = Boolean(resolveCatalogBaseUrl(this.store.getState().prefs));
    const lblBgImg = this._el('#lbl-bg-img');
    if (lblBgImg) lblBgImg.textContent = t('labelBgSection', lang);
    const btnRefreshBgs = this._el('#btn-add-refresh-bgs');
    if (btnRefreshBgs) {
      btnRefreshBgs.hidden = !(hasRoBase && (ed.bg !== 'none' || Boolean(activeBgUrl)));
      if (!this._isRefreshingCatalog) btnRefreshBgs.textContent = t('btnRefreshAssetsInline', lang);
    }
    const showBgControls = ed.bg !== 'none' || Boolean(activeBgUrl);
    const bgControlsWrap = this._el('#add-bg-img-controls-wrap');
    if (bgControlsWrap) bgControlsWrap.hidden = !showBgControls;
    const bgCard = this._el('#add-bg-priority-card');
    if (bgCard) bgCard.classList.toggle('is-bg-compact', !showBgControls);
    const btnPickBg = this._el('#btn-pick-bg-img');
    if (btnPickBg) btnPickBg.textContent = t('btnPickBgImg', lang);
    const btnClrBg = this._el('#btn-clear-bg-img');
    if (btnClrBg) {
      btnClrBg.textContent = t('btnClearBgImg', lang);
      btnClrBg.hidden = !activeBgUrl;
    }
    const hintBg = this._el('#lbl-bg-img-hint');
    if (hintBg) hintBg.textContent = t('hintBgImg', lang);
    const activeBgLabel = ed.pendingBgImage
      ? (ed.pendingBgImageLabel || '')
      : (ed.bgImageId && typeof this.store.getBgImageLabel === 'function' ? this.store.getBgImageLabel(ed.bgImageId) : '')
      || (ed.roBg ? `${t('roCatalogBgLinkedBadge', lang)}${ed.roBg.label ? ' · ' + ed.roBg.label : ''}` : '');
    const prevBg = this._el('#add-bg-img-preview');
    if (prevBg) {
      prevBg.hidden = !activeBgUrl;
      prevBg.src = activeBgUrl || '';
      prevBg.dataset.zoomCaption = activeBgLabel;
    }
    const kwBg = this._el('#add-bg-img-keyword');
    if (kwBg) {
      kwBg.hidden = !(activeBgUrl && activeBgLabel);
      kwBg.textContent = activeBgLabel ? `🏷️ ${activeBgLabel}` : '';
    }
    const bgLibWrap = this._el('#add-bg-img-library');
    const bgLibGrid = this._el('#add-bg-img-lib-grid');
    const lblReuseBg = this._el('#lbl-reuse-bg-img');
    if (bgLibWrap && bgLibGrid) {
      const savedBgs = this.store.getBgImagesList();
      if (savedBgs.length > 0) {
        bgLibWrap.hidden = false;
        if (lblReuseBg) lblReuseBg.textContent = t('labelReuseBgImg', lang);
        bgLibGrid.innerHTML = savedBgs
          .map(({ id, dataUrl, kind, label }) => {
            const isSel = !ed.pendingBgImage && ed.bgImageId === id;
            const kindBadge = kind === 'location'
              ? '<span class="bg-kind-badge" aria-hidden="true">🗺️</span>'
              : kind === 'special'
              ? '<span class="bg-kind-badge" aria-hidden="true">🎆</span>'
              : '';
            const cap = label ? `<span class="img-lib-caption">${escapeHtml(label)}</span>` : '';
            return `<button class="custom-img-lib-btn${isSel ? ' is-selected' : ''}${label ? ' has-caption' : ''}" type="button" data-bgimg-id="${escapeHtml(id)}" data-bgimg-kind="${escapeHtml(kind || '')}" title="${escapeHtml(label || '')}"><img src="${escapeHtml(dataUrl)}" alt="" style="object-fit:cover;" decoding="async">${kindBadge}${cap}</button>`;
          })
          .join('');
        bgLibGrid.querySelectorAll('[data-bgimg-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!this.editor) return;
            this._markPickerUserInteracted('bg');
            this.editor.bgImageId = btn.dataset.bgimgId || '';
            this.editor.pendingBgImage = '';
            this.editor.roBg = null;
            this.editor.pendingBgImageLabel = '';
            const rememberedKind = btn.dataset.bgimgKind || '';
            if (rememberedKind === 'location' || rememberedKind === 'special') {
              this.editor.bg = rememberedKind;
            } else if (this.editor.bg === 'none') {
              this.editor.bg = 'location';
            }
            this._renderAddModal();
          });
        });
      } else {
        bgLibWrap.hidden = true;
        bgLibGrid.innerHTML = '';
      }
    }

    // Shared RO Catalog Background Picker
    this._renderRoBgPickerOnly();
    this._el('#input-add-note').placeholder = t('placeholderNote', lang);
    this._el('#btn-save-add').textContent = t('btnSave', lang);
    this._el('#btn-delete-item').textContent = t('btnDelete', lang);
    this._el('#btn-delete-item').hidden = ed.mode !== 'edit';
    this._el('#btn-save-add').style.gridColumn = ed.mode === 'edit' ? 'span 1' : 'span 2';

    const selBox = this._el('#add-selected-preview');
    selBox.classList.toggle('is-edit-locked', isEdit);
    if (ed.selectedDex) {
      const names = this.pokedex.getNames(ed.selectedDex);
      selBox.hidden = false;
      selBox.innerHTML = `
        <img class="poke-sprite-sm" src="${escapeHtml(getArtworkUrl(ed.selectedDex, ed.shiny, { form: ed.form, gmax: ed.gmax, gender: ed.gender }))}" alt=""
             onerror="window.__pokeImgFallback(this, ${ed.selectedDex});" decoding="async">
        <span class="sprite-fallback mono" hidden>#${ed.selectedDex}</span>
        <div>
          <div class="mono poke-dex">#${String(ed.selectedDex).padStart(4, '0')}</div>
          <div class="poke-name">${escapeHtml(names[lang] || names.en)}</div>
          ${pLang !== lang ? `<div class="poke-partner-sub">${escapeHtml(names[pLang] || names.en)}</div>` : ''}
        </div>
      `;
    } else {
      selBox.hidden = true;
    }

    if (!isEdit) {
      this._renderAddSearchResults();
    } else {
      this._el('#add-search-results').innerHTML = '';
    }

    const picker = ed.selectedDex ? getSpecialPickerForDex(ed.selectedDex) : null;
    const baseWrap = this._el('#add-base-forms');
    const specialWrap = this._el('#add-special-picker-wrap');
    const customWrap = this._el('#add-custom-form-wrap');

    if (picker) {
      baseWrap.hidden = true;
      specialWrap.hidden = false;
      this._el('#special-picker-hint').textContent =
        picker.multi && ed.mode === 'add' ? t('unownMultiHint', lang) : '';

      const grid = this._el('#add-special-picker-grid');
      grid.className = picker.multi ? 'unown-grid' : 'visual-picker-grid';
      const pickerHtml = picker.items
        .map((it) => {
          const active = picker.multi
            ? ed.unownSelected.has(it.code)
            : (ed.form === it.code || (it.code === 'incarnate' && ed.form === 'normal') || (it.code === 'pal_combat' && ed.form === 'paldea'));
          const lbl = picker.multi ? it.code : getSpecialFormLabel(ed.selectedDex, it.code, lang);
          const iconHtml = picker.multi
            ? ''
            : it.hasArt
              ? `<img class="picker-chip-thumb" src="${escapeHtml(getArtworkUrl(ed.selectedDex, ed.shiny, { form: it.code }))}" alt="" loading="lazy" onerror="window.__pokeImgFallback(this, ${Number(ed.selectedDex) || 0});" decoding="async">`
              : `<span class="swatch-dot" style="background:${it.swatch}"></span>`;
          return `
            <button class="picker-chip ${active ? 'is-active' : ''}${it.hasArt ? ' has-thumb' : ''}" data-special-code="${escapeHtml(it.code)}" type="button">
              ${iconHtml}
              <span class="picker-chip-label">${escapeHtml(lbl)}</span>
            </button>
          `;
        })
        .join('');
      const costumeChipHtml = (!picker.multi && picker.allowCostume !== false)
        ? `
          <button class="picker-chip ${ed.form === 'costume' ? 'is-active' : ''}" data-special-code="costume" type="button">
            <span class="picker-chip-ico" aria-hidden="true">🎀</span>
            <span class="picker-chip-label">${escapeHtml(getFormLabel('costume', lang))}</span>
          </button>
        `
        : '';
      grid.innerHTML = pickerHtml + costumeChipHtml;
    } else {
      baseWrap.hidden = false;
      specialWrap.hidden = true;
      const availForms = ed.selectedDex ? new Set(getAvailableFormsForDex(ed.selectedDex)) : new Set();
      const visibleForms = BASE_FORMS.filter(
        (f) => f === 'normal' || f === 'costume' || availForms.has(f) || ed.form === f
      );
      baseWrap.innerHTML = visibleForms.map(
        (f) =>
          `<button class="chip ${ed.form === f ? 'is-active' : ''}" data-base-form="${f}" type="button">${escapeHtml(getFormLabel(f, lang))}</button>`
      ).join('');
    }

    // Show manual costume input & Option-1 refresh bar whenever 'costume' is active (including multi-form species)
    const showCustomForm = Boolean(ed.form === 'costume' && !(picker && picker.multi));
    customWrap.hidden = !showCustomForm;
    this._el('#input-custom-form').value = ed.customForm;
    const missingCostumeBar = this._el('#add-costume-missing-bar');
    if (missingCostumeBar) {
      const showMissingRefresh = Boolean(showCustomForm && hasRoBase && !ed.roCostume?.roCostumeId);
      missingCostumeBar.hidden = !showMissingRefresh;
      if (showMissingRefresh) {
        const hintEl = this._el('#lbl-costume-missing-hint');
        if (hintEl) hintEl.textContent = t('costumeMissingRefreshHint', lang);
        const btnRefEmpty = this._el('#btn-add-refresh-costumes-empty');
        if (btnRefEmpty && !this._isRefreshingCatalog) {
          btnRefEmpty.textContent = t('btnRefreshCostumesInline', lang);
        }
      }
    }

    this._el('#toggle-shiny').textContent = t('attrShiny', lang);
    this._el('#toggle-shiny').classList.toggle('is-active', ed.shiny);
    const gmaxBtn = this._el('#toggle-gmax');
    const gmaxAllowed = !ed.selectedDex || hasGmaxForDex(ed.selectedDex) || ed.gmax;
    gmaxBtn.hidden = !gmaxAllowed;
    gmaxBtn.textContent = t('attrGmax', lang);
    gmaxBtn.classList.toggle('is-active', ed.gmax);
    this._el('#toggle-move').textContent = t('attrMove', lang);
    this._el('#toggle-move').classList.toggle('is-active', ed.move);

    const lblGen = this._el('#lbl-gender');
    if (lblGen) lblGen.textContent = t('labelGender', lang);
    const gNone = this._el('#gender-none');
    const gM = this._el('#gender-m');
    const gF = this._el('#gender-f');
    if (gNone) { gNone.textContent = t('genderAny', lang); gNone.classList.toggle('is-active', !ed.gender); }
    if (gM) { gM.textContent = t('genderMale', lang); gM.classList.toggle('is-active', ed.gender === 'm'); }
    if (gF) { gF.textContent = t('genderFemale', lang); gF.classList.toggle('is-active', ed.gender === 'f'); }

    this._el('#bg-none').textContent = t('attrBgNone', lang);
    this._el('#bg-location').textContent = t('attrBgLoc', lang);
    this._el('#bg-special').textContent = t('attrBgSp', lang);
    ['none', 'location', 'special'].forEach((bgKey) => {
      this._el(`#bg-${bgKey}`).classList.toggle('is-active', ed.bg === bgKey);
    });

    this._el('#add-qty-wrap').hidden = ed.type !== 'offer';
    this._el('#add-qty-val').textContent = String(ed.qty);
    this._el('#input-add-note').value = ed.note;
  }

  _renderRegionChips(containerSel, activeRegion, dataAttr, lang, isSearching) {
    const wrap = this._el(containerSel);
    if (!wrap) return;
    const regions = this.pokedex.getAvailableRegions();
    wrap.innerHTML = regions
      .map((r) => {
        const active = !isSearching && activeRegion === r.id;
        const label = r.icon ? `${r.icon} ${t(r.i18nKey, lang)}` : t(r.i18nKey, lang);
        return `<button class="chip ${active ? 'is-active' : ''}" ${dataAttr}="${r.id}" type="button">${escapeHtml(label)}</button>`;
      })
      .join('');
  }

  _renderAddSearchResults() {
    const lang = this.lang;
    const q = this._el('#input-add-search').value;
    const hasQuery = Boolean(q.trim());
    this._renderRegionChips('#add-region-chips', this.editor.region, 'data-add-region', lang, hasQuery);
    const allHits = hasQuery
      ? this.pokedex.search(q, lang, 30)
      : this.pokedex.getByRegion(this.editor.region);
    const isAllMode = !hasQuery && this.editor.region === 'all';
    const visibleHits = isAllMode ? allHits.slice(0, this.editor.regionLimit) : allHits;
    const remCount = Math.max(0, allHits.length - visibleHits.length);
    const listEl = this._el('#add-search-results');

    const moreBtnHtml = remCount > 0
      ? `<button class="btn btn-secondary btn-sm btn-show-more-grid" data-add-show-more="1" type="button">${escapeHtml(t('btnShowMore', lang, { rem: remCount }))}</button>`
      : '';

    listEl.innerHTML = visibleHits
      .map((entry) => {
        const untradable = this.pokedex.isUntradableMythical(entry.dex);
        const active = !untradable && this.editor.selectedDex === entry.dex;
        return `
          <button class="search-hit ${active ? 'is-active' : ''} ${untradable ? 'is-disabled' : ''}"
                  data-pick-dex="${entry.dex}" type="button" aria-disabled="${untradable}">
            <img class="poke-sprite-xs" src="${escapeHtml(getSpriteUrl(entry.dex, false))}" alt="" loading="lazy"
                 onerror="window.__pokeImgFallback(this, ${Number(entry.dex) || 0});" decoding="async">
            <span class="search-hit-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
            ${untradable
              ? `<span class="tag tag-out">🚫 ${escapeHtml(t('badgeUntradable', lang))}</span>`
              : `<span class="mono search-hit-dex">#${entry.dex}</span>`}
          </button>
        `;
      })
      .join('') + moreBtnHtml;
  }

  _renderRoCostumePickerOnly() {
    const ed = this.editor;
    const lang = this.lang;
    const wrap = this._el('#add-ro-costume-picker-wrap');
    const grid = this._el('#add-ro-costume-picker-grid');
    const lbl = this._el('#lbl-ro-costume-picker');
    const shinyOnlyWrap = this._el('#add-ro-shiny-only-wrap');
    const shinyOnlyChk = this._el('#chk-ro-shiny-only');
    const shinyOnlyLbl = this._el('#lbl-ro-shiny-only');
    const searchInput = this._el('#input-add-ro-costume-search');
    const shinyWarn = this._el('#add-ro-costume-shiny-warn');
    const offBar = this._el('#add-ro-catalog-off-bar');
    const offLbl = this._el('#lbl-ro-catalog-off-bar');
    const offBtn = this._el('#btn-enable-ro-catalog-inline');
    if (!wrap || !grid || !ed) return;

    const roEnabled = this.store.getState().prefs?.roCatalogEnabled === true;
    if (offBar) {
      const showOffBar = !roEnabled && (Boolean(ed.selectedDex) || ed.form === 'costume' || ed.bg !== 'none');
      offBar.hidden = !showOffBar;
      if (showOffBar) {
        if (offLbl) offLbl.textContent = t('roCatalogOffBarText', lang);
        if (offBtn) offBtn.textContent = t('btnEnableRoCatalogInline', lang);
      }
    }
    if (!roEnabled) {
      this._disconnectLazyRoThumbs('add-ro-costume');
      this._handlePickerHiddenForAutoScroll('costume', { forceClear: true });
      wrap.hidden = true;
      grid.innerHTML = '';
      if (shinyOnlyWrap) shinyOnlyWrap.hidden = true;
      if (shinyWarn) shinyWarn.hidden = true;
      return;
    }

    const manifest = getCachedManifest();
    const res = ed.selectedDex && manifest?.items?.length
      ? filterCatalogCostumesForPicker(manifest, {
          dex: ed.selectedDex,
          shiny: ed.shiny,
          query: ed.roCostumeQuery || '',
          shinyOnly: Boolean(ed.shiny && ed.shinyOnlyCostumes),
          gender: ed.gender || ''
        })
      : { items: [], totalForDex: 0, visibleTotalBeforeQuery: 0, shinyRegisteredCount: 0, normalFallbackCount: 0 };

    // Spec 4.3: Hide section when no costumes exist for this Dex (or none valid in Normal mode without gender filter)
    if (res.totalForDex === 0 || (!ed.shiny && !ed.roCostumeQuery && !ed.gender && res.visibleTotalBeforeQuery === 0)) {
      this._disconnectLazyRoThumbs('add-ro-costume');
      this._handlePickerHiddenForAutoScroll('costume', { forceClear: Boolean(ed.roCostumeQuery) });
      wrap.hidden = true;
      grid.innerHTML = '';
      if (shinyOnlyWrap) shinyOnlyWrap.hidden = true;
      if (shinyWarn) shinyWarn.hidden = true;
      return;
    }

    wrap.hidden = false;
    if (lbl) lbl.textContent = `${t('roCostumePickerTitle', lang)} (${res.visibleTotalBeforeQuery})`;
    const btnRefreshCos = this._el('#btn-add-refresh-costumes');
    if (btnRefreshCos) {
      const hasBase = Boolean(resolveCatalogBaseUrl(this.store.getState().prefs));
      btnRefreshCos.hidden = !hasBase;
      if (hasBase && !this._isRefreshingCatalog) {
        btnRefreshCos.textContent = t('btnRefreshAssetsInline', lang);
      }
    }

    // Spec 4.2: Toggle "色違い画像があるものだけ表示" when Shiny is ON and normal-fallback items exist
    if (shinyOnlyWrap && shinyOnlyChk && shinyOnlyLbl) {
      const showStrictToggle = Boolean(ed.shiny && res.normalFallbackCount > 0);
      shinyOnlyWrap.hidden = !showStrictToggle;
      if (showStrictToggle) {
        shinyOnlyChk.checked = Boolean(ed.shinyOnlyCostumes);
        shinyOnlyLbl.textContent = t('roShinyOnlyFilterLabel', lang);
      }
    }

    // Spec 5.1: Mini keyword filter shown when >= 6 candidates exist for this Pokémon
    if (searchInput) {
      const showSearch = res.totalForDex >= 6;
      searchInput.hidden = !showSearch;
      searchInput.placeholder = t('roCostumeSearchPlaceholder', lang);
      if (showSearch && searchInput.value !== (ed.roCostumeQuery || '')) {
        searchInput.value = ed.roCostumeQuery || '';
      }
    }

    const hasRoSelected = Boolean(!ed.pendingCustomImage && !ed.customImageId && ed.roCostume?.roCostumeId);
    const isNoneSelected = !hasRoSelected && !ed.pendingCustomImage && !ed.customImageId && ed.form === 'normal';
    const isOtherSelected = !hasRoSelected && ed.form === 'costume';

    const htmlParts = [];

    // Spec 5.1: Leading chip — 「衣装なし（通常）」
    if (!ed.roCostumeQuery) {
      htmlParts.push(
        `<button class="ro-costume-tile ro-costume-action-tile${isNoneSelected ? ' is-selected' : ''}" type="button" data-ro-cimg-action="none">` +
          `<span class="ro-action-icon" aria-hidden="true">○</span>` +
          `<span class="ro-tile-caption">${escapeHtml(t('roCostumeNoneLabel', lang))}</span>` +
        `</button>`
      );
    }

    // Gender filtering is applied inside filterCatalogCostumesForPicker()
    const orderedCostumeEntries = res.items;
    // Spec 5.1: Costume candidate chips (52x52 transparent PNG + clear wrapping label; lazy-loaded on intersect)
    for (const entry of orderedCostumeEntries) {
      const it = entry.item;
      const k = entry.keys;
      const src = shouldUseSilhouette() ? '' : ((k.thumbKey && (this.roThumbCache[k.thumbKey] || resolveCustomImage({ roCostumeThumbKey: k.thumbKey }))) || '');
      const lazyAttr = (!src && k.thumbKey && !shouldUseSilhouette())
        ? ` data-lazy-thumb-key="${escapeHtml(k.thumbKey)}" data-lazy-thumb-ver="${Number(k.v) || 1}"`
        : '';
      const isSel = hasRoSelected && (ed.roCostume?.roCostumeId === it.id || (ed.roCostume?.label && ed.roCostume.label === entry.label));
      const badgeHtml = ed.shiny
        ? (k.isShinyAsset
          ? '<span class="ro-tile-shiny-tag is-shiny" aria-hidden="true">✨</span>'
          : `<span class="ro-tile-shiny-tag is-fallback">${escapeHtml(t('roNormalFallbackTag', lang))}</span>`)
        : '';
      htmlParts.push(
        `<button class="ro-costume-tile${isSel ? ' is-selected' : ''}${entry.usedNormalFallback ? ' is-fallback-tile' : ''}" type="button" data-ro-cimg-id="${escapeHtml(it.id)}"${lazyAttr} title="${escapeHtml(entry.label || '')}">` +
          `<span class="ro-tile-thumb-wrap">${src ? `<img src="${escapeHtml(src)}" alt="" decoding="async">` : shouldUseSilhouette() && ed.selectedDex ? `<img src="${escapeHtml(getArtworkUrl(ed.selectedDex, false))}" alt="" decoding="async" onerror="window.__pokeImgFallback(this, ${Number(ed.selectedDex) || 0});">` : '<span class="ro-thumb-placeholder">🎀</span>'}</span>` +
          `${badgeHtml}` +
          `<span class="ro-tile-caption">${escapeHtml(entry.label || '')}</span>` +
        `</button>`
      );
    }

    if (res.items.length === 0 && ed.roCostumeQuery) {
      htmlParts.push(`<div class="ro-costume-empty">${escapeHtml(t('emptyList', lang))}</div>`);
    }

    // Spec 5.1: Trailing chip — 「その他（衣装名を入力）」
    htmlParts.push(
      `<button class="ro-costume-tile ro-costume-action-tile${isOtherSelected ? ' is-selected' : ''}" type="button" data-ro-cimg-action="other">` +
        `<span class="ro-action-icon" aria-hidden="true">✎</span>` +
        `<span class="ro-tile-caption">${escapeHtml(t('roCostumeOtherLabel', lang))}</span>` +
      `</button>`
    );

    const prevCostumeScrollTop = this._isSyncRerender ? grid.scrollTop : 0;
    grid.innerHTML = htmlParts.join('');

    // Wire 「衣装なし（通常）」 & 「その他（衣装名を入力）」
    grid.querySelectorAll('[data-ro-cimg-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.editor) return;
        this._markPickerUserInteracted('costume');
        const act = btn.dataset.roCimgAction;
        if (act === 'none') {
          this.editor.roCostume = null;
          this.editor.customImageId = '';
          this.editor.pendingCustomImage = '';
          this.editor.pendingCustomImageLabel = '';
          const picker = getSpecialPickerForDex(this.editor.selectedDex);
          if (!picker || !picker.multi) {
            this.editor.form = picker ? (picker.defaultCode || picker.items[0].code) : 'normal';
            this.editor.customForm = '';
          }
          this._renderAddModal();
        } else if (act === 'other') {
          const prevRoLabel = this.editor.roCostume?.label || '';
          this.editor.roCostume = null;
          const picker = getSpecialPickerForDex(this.editor.selectedDex);
          if (!picker || picker.allowCostume !== false) {
            this.editor.form = 'costume';
            if (prevRoLabel && this.editor.customForm === String(prevRoLabel).slice(0, 64)) {
              this.editor.customForm = '';
            }
          }
          this._renderAddModal();
          const cfInp = this._el('#input-custom-form');
          if (cfInp && !cfInp.closest('[hidden]')) {
            cfInp.focus();
          }
        }
      });
    });

    // Wire Costume candidate tiles (instant 1-tap selection, no confirmation modal)
    grid.querySelectorAll('[data-ro-cimg-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = res.items.find((x) => x.item.id === btn.dataset.roCimgId);
        if (!entry || !this.editor) return;
        this._markPickerUserInteracted('costume');
        const found = entry.item;
        const k = entry.keys;
        if (k.missingAsset) return;
        this.editor.roCostume = {
          roCostumeId: found.id,
          roCostumeThumbKey: k.thumbKey,
          roCostumeStdKey: k.stdKey,
          roCostumeVer: k.v,
          label: entry.label || '',
          usedNormalFallback: Boolean(entry.usedNormalFallback)
        };
        this.editor.customImageId = '';
        this.editor.pendingCustomImage = '';
        this.editor.pendingCustomImageLabel = '';
        if (!this.editor.gender) {
          if (isFemaleCatalogCostume(entry)) this.editor.gender = 'f';
          else if (isMaleCatalogCostume(entry)) this.editor.gender = 'm';
        }
        const picker = getSpecialPickerForDex(this.editor.selectedDex);
        if (!picker || picker.allowCostume !== false) {
          this.editor.form = 'costume';
          this.editor.customForm = String(entry.label || '').slice(0, 64);
        }
        this._renderAddModal();
      });
    });

    if (shinyWarn) {
      const selectedFallback = Boolean(ed.shiny && hasRoSelected && ed.roCostume?.usedNormalFallback);
      shinyWarn.hidden = !selectedFallback;
      if (selectedFallback) {
        shinyWarn.textContent = t('roShinyMissingWarn', lang);
      }
    }

    this._observeLazyRoThumbs(grid, { slotKey: 'add-ro-costume', cover: false, root: grid });
    const costumeSt = this._pickerAutoScroll?.costume;
    const costumeItemSel = '.ro-costume-tile.is-selected[data-ro-cimg-id]';
    if (ed.roCostumeQuery) {
      this._handlePickerHiddenForAutoScroll('costume', { forceClear: true });
    }
    const willAutoScrollCostume = Boolean(!ed.roCostumeQuery && costumeSt?.pending && !costumeSt?.userScrolled && grid.querySelector(costumeItemSel));
    if (this._isSyncRerender && prevCostumeScrollTop > 0 && !willAutoScrollCostume) {
      this._restorePickerScrollTop(grid, 'costume', prevCostumeScrollTop);
    }
    if (!ed.roCostumeQuery) {
      this._schedulePickerAutoScroll(grid, 'costume', costumeItemSel);
    }
  }

  _renderRoBgPickerOnly() {
    const ed = this.editor;
    const lang = this.lang;
    const roBgWrap = this._el('#add-ro-bg-library');
    const roBgGrid = this._el('#add-ro-bg-lib-grid');
    const lblRoBg = this._el('#lbl-ro-bg-lib');
    const searchInput = this._el('#input-add-ro-bg-search');
    if (!roBgWrap || !roBgGrid || !ed) return;

    const roEnabled = this.store.getState().prefs?.roCatalogEnabled === true;
    if (!roEnabled || (ed.bg === 'none' && !ed.roBg)) {
      this._disconnectLazyRoThumbs('add-ro-bg');
      this._handlePickerHiddenForAutoScroll('bg', { forceClear: true });
      roBgWrap.hidden = true;
      roBgGrid.innerHTML = '';
      if (searchInput) searchInput.hidden = true;
      return;
    }

    const manifest = getCachedManifest();
    const res = filterCatalogBgsForPicker(manifest, {
      bgKind: ed.bg,
      query: ed.roBgQuery || ''
    });

    if (res.totalAll === 0) {
      this._disconnectLazyRoThumbs('add-ro-bg');
      this._handlePickerHiddenForAutoScroll('bg', { forceClear: Boolean(ed.roBgQuery) });
      roBgWrap.hidden = true;
      roBgGrid.innerHTML = '';
      if (searchInput) searchInput.hidden = true;
      return;
    }

    roBgWrap.hidden = false;
    if (lblRoBg) lblRoBg.textContent = `${t('labelRoCatalogBg', lang)} (${res.totalForKind})`;

    if (searchInput) {
      searchInput.hidden = false;
      searchInput.placeholder = t('roBgSearchPlaceholder', lang);
      if (searchInput.value !== (ed.roBgQuery || '')) {
        searchInput.value = ed.roBgQuery || '';
      }
    }

    if (res.items.length === 0) {
      this._disconnectLazyRoThumbs('add-ro-bg');
      this._handlePickerHiddenForAutoScroll('bg', { forceClear: Boolean(ed.roBgQuery) });
      roBgGrid.innerHTML = `<div class="ro-costume-empty">${escapeHtml(t('emptyList', lang))}</div>`;
      return;
    }

    const prevBgScrollTop = this._isSyncRerender ? roBgGrid.scrollTop : 0;
    roBgGrid.innerHTML = res.items.map((it) => {
      const k = resolveItemAssetKeys(it, false);
      const src = shouldUseSilhouette() ? '' : ((k.thumbKey && (this.roThumbCache[k.thumbKey] || resolveBgImage({ roBgThumbKey: k.thumbKey }))) || '');
      const lazyAttr = (!src && k.thumbKey && !shouldUseSilhouette())
        ? ` data-lazy-thumb-key="${escapeHtml(k.thumbKey)}" data-lazy-thumb-ver="${Number(k.v) || 1}"`
        : '';
      const isSel = !ed.pendingBgImage && !ed.bgImageId && ed.roBg?.roBgId === it.id;
      const kindBadge = it.bgKind === 'special'
        ? '<span class="ro-bg-kind-badge" aria-hidden="true">🎆</span>'
        : '<span class="ro-bg-kind-badge" aria-hidden="true">🗺️</span>';
      return `<button class="ro-bg-tile${isSel ? ' is-selected' : ''}" type="button" data-ro-bgimg-id="${escapeHtml(it.id)}"${lazyAttr} title="${escapeHtml(it.label || '')}">` +
        `<span class="ro-bg-thumb-wrap">${src ? `<img src="${escapeHtml(src)}" alt="" decoding="async">` : '<span class="ro-thumb-placeholder">☁️</span>'}${kindBadge}</span>` +
        `<span class="ro-bg-caption">${escapeHtml(it.label || '')}</span>` +
        `</button>`;
    }).join('');

    roBgGrid.querySelectorAll('[data-ro-bgimg-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = res.items.find((x) => x.id === btn.dataset.roBgimgId);
        if (!found || !this.editor) return;
        this._markPickerUserInteracted('bg');
        const k = resolveItemAssetKeys(found, false);
        this.editor.roBg = {
          roBgId: found.id,
          roBgThumbKey: k.thumbKey,
          roBgStdKey: k.stdKey,
          roBgVer: k.v,
          label: found.label || ''
        };
        this.editor.bgImageId = '';
        this.editor.pendingBgImage = '';
        this.editor.pendingBgImageLabel = '';
        this.editor.bg = found.bgKind === 'special' ? 'special' : 'location';
        this._renderAddModal();
      });
    });

    this._observeLazyRoThumbs(roBgGrid, { slotKey: 'add-ro-bg', cover: false, root: roBgGrid });
    const bgSt = this._pickerAutoScroll?.bg;
    const bgItemSel = '.ro-bg-tile.is-selected[data-ro-bgimg-id]';
    if (ed.roBgQuery || ed.bg === 'none') {
      this._handlePickerHiddenForAutoScroll('bg', { forceClear: true });
    }
    const willAutoScrollBg = Boolean(!ed.roBgQuery && ed.bg !== 'none' && bgSt?.pending && !bgSt?.userScrolled && roBgGrid.querySelector(bgItemSel));
    if (this._isSyncRerender && prevBgScrollTop > 0 && !willAutoScrollBg) {
      this._restorePickerScrollTop(roBgGrid, 'bg', prevBgScrollTop);
    }
    if (!ed.roBgQuery && ed.bg !== 'none') {
      this._schedulePickerAutoScroll(roBgGrid, 'bg', bgItemSel);
    }
  }

  async _saveAddModal() {
    const ed = this.editor;
    const lang = this.lang;
    if (!ed.selectedDex) {
      this.showToast(t('toastSelectPokemonFirst', lang));
      return;
    }
    if (this.pokedex.isUntradableMythical(ed.selectedDex)) {
      this.showToast(t('toastMythicalExcluded', lang));
      return;
    }

    const names = this.pokedex.getNames(ed.selectedDex);
    const picker = getSpecialPickerForDex(ed.selectedDex);
    const note = this._el('#input-add-note').value.trim();
    const finalCustomImageId = ed.pendingCustomImage
      ? this.store.addCustomImage(ed.pendingCustomImage, ed.pendingCustomImageLabel || '')
      : (ed.customImageId || '');
    const finalBgImageId = ed.pendingBgImage
      ? this.store.addBgImage(ed.pendingBgImage, ed.bg, ed.pendingBgImageLabel || '')
      : (ed.bgImageId || '');
    if (finalBgImageId && (ed.bg === 'location' || ed.bg === 'special') && typeof this.store.setBgImageKind === 'function') {
      this.store.setBgImageKind(finalBgImageId, ed.bg);
    }
    const customForm = this._el('#input-custom-form').value.trim();

    // Stage 2 (Save Confirmation): fetch standard-resolution RO catalog asset(s) when selected
    const roBaseUrl = resolveCatalogBaseUrl(this.store.getState().prefs);
    const roCostumeObj = !finalCustomImageId && ed.roCostume?.roCostumeId ? { ...ed.roCostume } : null;
    const roBgObj = !finalBgImageId && ed.roBg?.roBgId ? { ...ed.roBg } : null;
    const stdJobs = new Map();
    if (roCostumeObj?.roCostumeStdKey) stdJobs.set(roCostumeObj.roCostumeStdKey, roCostumeObj.roCostumeVer || 1);
    if (roBgObj?.roBgStdKey) stdJobs.set(roBgObj.roBgStdKey, roBgObj.roBgVer || 1);

    let stdFailCount = 0;
    if (roBaseUrl && stdJobs.size > 0) {
      const saveBtn = this._el('#btn-save-add');
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = t('roFetchingStdProgress', lang, { count: stdJobs.size });
      }
      try {
        const resMap = await fetchCatalogAssetsBatch(roBaseUrl, stdJobs);
        if (roCostumeObj?.roCostumeStdKey) {
          const ok = Boolean(resMap.get(roCostumeObj.roCostumeStdKey)?.ok);
          roCostumeObj.roCostumePendingStd = !ok;
          if (!ok) stdFailCount++;
        }
        if (roBgObj?.roBgStdKey) {
          const ok = Boolean(resMap.get(roBgObj.roBgStdKey)?.ok);
          roBgObj.roBgPendingStd = !ok;
          if (!ok) stdFailCount++;
        }
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = t('btnSave', lang);
        }
      }
    }

    const roPayload = {
      roCostumeId: roCostumeObj ? roCostumeObj.roCostumeId : '',
      ...(roCostumeObj ? {
        roCostumeThumbKey: roCostumeObj.roCostumeThumbKey || '',
        roCostumeStdKey: roCostumeObj.roCostumeStdKey || '',
        roCostumeVer: roCostumeObj.roCostumeVer || 1,
        roCostumePendingStd: Boolean(roCostumeObj.roCostumePendingStd)
      } : {}),
      roBgId: roBgObj ? roBgObj.roBgId : '',
      ...(roBgObj ? {
        roBgThumbKey: roBgObj.roBgThumbKey || '',
        roBgStdKey: roBgObj.roBgStdKey || '',
        roBgVer: roBgObj.roBgVer || 1,
        roBgPendingStd: Boolean(roBgObj.roBgPendingStd),
        roBgLabel: roBgObj.label || ''
      } : {})
    };

    if (ed.mode === 'edit') {
      const formCode = picker?.multi ? Array.from(ed.unownSelected)[0] || 'A' : ed.form;
      const formLabel =
        formCode === 'costume'
          ? customForm
          : picker && !BASE_FORMS.includes(formCode)
            ? getSpecialFormLabel(ed.selectedDex, formCode, lang)
            : '';
      this.store.updateItem(ed.type, ed.editId, {
        dex: ed.selectedDex,
        name: names,
        form: formCode,
        formLabel,
        gender: ed.gender || '',
        shiny: ed.shiny,
        bg: ed.bg,
        gmax: ed.gmax,
        move: ed.move,
        qty: ed.qty,
        note,
        customImageId: finalCustomImageId,
        bgImageId: finalBgImageId,
        ...roPayload
      });
      this.showToast(t('toastUpdated', lang));
    } else if (picker?.multi && ed.unownSelected.size > 0) {
      const batch = Array.from(ed.unownSelected).map((letter) => ({
        type: ed.type,
        data: {
          dex: ed.selectedDex,
          name: names,
          form: letter,
          formLabel: letter,
          gender: ed.gender || '',
          shiny: ed.shiny,
          bg: ed.bg,
          gmax: ed.gmax,
          move: ed.move,
          qty: ed.qty,
          note,
          customImageId: finalCustomImageId,
          bgImageId: finalBgImageId,
          ...roPayload
        }
      }));
      const res = this.store.addItemsBatch(batch, { mode: 'append' });
      this._notifyImportResult(res);
    } else {
      const formLabel =
        ed.form === 'costume'
          ? customForm
          : picker && !BASE_FORMS.includes(ed.form)
            ? getSpecialFormLabel(ed.selectedDex, ed.form, lang)
            : '';
      const { merged } = this.store.addItem(ed.type, {
        dex: ed.selectedDex,
        name: names,
        form: ed.form,
        formLabel,
        gender: ed.gender || '',
        shiny: ed.shiny,
        bg: ed.bg,
        gmax: ed.gmax,
        move: ed.move,
        qty: ed.qty,
        note,
        customImageId: finalCustomImageId,
        bgImageId: finalBgImageId,
        ...roPayload
      });
      this._notifyImportResult({ added: merged ? 0 : 1, merged: merged ? 1 : 0 });
    }

    if (roCostumeObj || roBgObj) {
      pruneRoAssetCache(collectProtectedRoKeys(this.store.getState())).catch(() => {});
    }
    this._resetPickerAutoScrollState({ costume: false, bg: false });
    this._el('#modal-add').hidden = true;
    this.syncModalLock();
    if (stdFailCount > 0) {
      setTimeout(() => this.showToast(t('toastRoStdPartialFail', lang, { count: stdFailCount }), { duration: 4200 }), 350);
    }
    this.onStateChanged();
  }

  // -------------------- Bulk Add Modal (English Prompt + Append/Replace + Dedup + Mythical Filter) --------------------
  _appendRoCatalogHintToPrompt(basePrompt) {
    const roBaseUrl = resolveCatalogBaseUrl(this.store.getState().prefs);
    if (!roBaseUrl) return basePrompt;
    const manifest = getCachedManifest();
    if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) return basePrompt;
    const pikaLabels = [];
    const seen = new Set();
    for (const it of manifest.items) {
      if (it.kind !== 'costume' || Number(it.dex) !== 25) continue;
      const clean = String(it.label || '').replace(/\s*\(female\)\s*/ig, '').trim();
      if (!clean) continue;
      const low = clean.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      pikaLabels.push(clean);
    }
    if (!pikaLabels.length) return basePrompt;
    return (
      basePrompt +
      '\n\nRegistered Pikachu (#25) Costume Labels (ALWAYS pick the closest exact label from this list for Pikachu costumes; append "(Female)" if heart-shaped tail, or "(Male)" when straight-tail male gender is specified):\n' +
      pikaLabels.join(' | ')
    );
  }


  async _copySingleAiPrompt() {
    const prompt = this._appendRoCatalogHintToPrompt(getAiSingleZipPrompt(this.lang));
    try {
      await navigator.clipboard.writeText(prompt);
      this.showToast(t('toastPromptCopied', this.lang));
    } catch {
      window.prompt('Copy:', prompt);
    }
  }

  _openSingleAiZipModal() {
    const lang = this.lang;
    this._singleAiZipReady = false;
    const title = this._el('#single-ai-zip-title');
    if (title) title.textContent = t('singleAiTitle', lang);
    const hint = this._el('#single-ai-zip-hint');
    if (hint) hint.textContent = t('singleAiHint', lang);
    const acc = this._el('#single-ai-zip-accuracy');
    if (acc) acc.textContent = t('aiAccuracyNote', lang);
    const copyBtn = this._el('#btn-single-ai-zip-copy');
    if (copyBtn) copyBtn.textContent = t('btnListImageCopyPrompt', lang);
    const pickBtn = this._el('#btn-single-ai-zip-pick');
    if (pickBtn) pickBtn.textContent = t('btnPickSingleAiZip', lang);
    const regBtn = this._el('#btn-single-ai-zip-register');
    if (regBtn) { regBtn.textContent = t('btnRegisterSingleAiZip', lang); regBtn.hidden = true; }
    const summaryEl = this._el('#single-ai-zip-summary');
    if (summaryEl) { summaryEl.textContent = ''; summaryEl.hidden = true; }
    this._el('#modal-single-ai-zip').hidden = false;
    this.syncModalLock();
  }

  // Single-Pokémon AI ZIP import (same asset-ZIP format as the former
  // bulk import): one CSV row + cropped costume/background images.
  // Edit mode keeps the species locked and updates attributes + images.
  async _handleSingleAiZipFile(file) {
    if (!file) return false;
    let extracted;
    try {
      extracted = await extractAssetsFromZip(file);
    } catch {
      extracted = { images: [], csvText: '' };
    }
    if (!extracted.csvText) {
      this.showToast(t('toastSingleAiFailed', this.lang), { duration: 4200 });
      return false;
    }
    return this._applySingleAiZip(extracted.csvText, extracted.images || []);
  }

  async _applySingleAiZip(csvText, images) {
    const lang = this.lang;
    const ed = this.editor;
    if (!ed) return false;
    const csvLines = extractAiCsvLines(csvText);
    const lines = csvLines.length
      ? csvLines
      : String(csvText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !/^```/.test(l) && !/^~~~/.test(l));
    let parsed = null;
    for (const line of lines) {
      let cols = splitBulkCsvLine(line);
      if (cols.length < 2) continue;
      const firstNorm = normalizeQuery(cols[0]);
      if (BULK_CSV_HEADER_TOKENS.has(firstNorm)) continue;
      // Tolerate a row without the Type column.
      if (!BULK_CSV_WANT_TOKENS.has(firstNorm) && !BULK_CSV_OFFER_TOKENS.has(firstNorm)
          && this.pokedex.resolveByNameOrDex(cols[0])
          && !this.pokedex.resolveByNameOrDex(cols[1])) {
        cols = ['OFFER', ...cols];
      }
      const entry = this.pokedex.resolveByNameOrDex(cols[1]);
      if (!entry || this.pokedex.isUntradableMythical(entry.dex)) continue;
      let rawFormCol = String(cols[2] || '').trim();
      let gender = '';
      const gSuffix = rawFormCol.match(/(?:\s*[(（]\s*(male|female|オス|メス|♂|♀)\s*[)）]|\s*(♂|♀))\s*$/i);
      if (gSuffix) {
        const gTok = (gSuffix[1] || gSuffix[2] || '').toLowerCase();
        gender = (gTok === 'female' || gTok === 'メス' || gTok === '♀') ? 'f' : 'm';
        rawFormCol = rawFormCol.slice(0, gSuffix.index).trim();
      }
      const { form, formLabel } = parseFormToken(rawFormCol, entry.dex);
      parsed = {
        entry,
        form,
        formLabel,
        gender,
        shiny: parseBoolToken(cols[3]),
        bg: parseBgToken(cols[4]),
        gmax: parseBoolToken(cols[5]),
        move: parseBoolToken(cols[6]),
        qty: Math.max(1, parseInt(cols[7], 10) || 1),
        note: String(cols[8] || '').trim().slice(0, 24),
        imageFile: String(cols[9] || '').trim(),
        bgImageFile: String(cols[10] || '').trim()
      };
      break;
    }
    if (!parsed) {
      this.showToast(t('toastSingleAiFailed', lang), { duration: 4200 });
      return false;
    }
    // Edit mode: never overwrite a different species' attributes/images.
    if (ed.mode === 'edit' && parsed.entry.dex !== ed.selectedDex) {
      const curNames = this.pokedex.getNames(ed.selectedDex);
      const zipNames = this.pokedex.getNames(parsed.entry.dex);
      const msg = t('singleAiZipSpeciesMismatch', lang, {
        zip: `${zipNames[lang] || zipNames.en || ''} #${parsed.entry.dex}`,
        current: `${curNames[lang] || curNames.en || ''} #${ed.selectedDex}`
      });
      this.showToast(msg, { duration: 5200 });
      const summaryEl = this._el('#single-ai-zip-summary');
      if (summaryEl) { summaryEl.textContent = `⚠️ ${msg}`; summaryEl.hidden = false; }
      const regBtn = this._el('#btn-single-ai-zip-register');
      if (regBtn) regBtn.hidden = true;
      this._singleAiZipReady = false;
      return false;
    }
    // Attach cropped images from the ZIP (same asset-ZIP format as the
    // former bulk import): only when ImageFile / BgImageFile names one.
    // A blank column means no image; never guess from other ZIP files.
    const findImg = (fileName) => {
      const base = String(fileName || '').split('/').pop().trim().toLowerCase();
      if (!base) return null;
      return images.find((im) => im.name.toLowerCase() === base) || null;
    };
    const costumeImg = findImg(parsed.imageFile);
    const bgImg = findImg(parsed.bgImageFile);
    let costumeDataUrl = '';
    let bgDataUrl = '';
    const failedImages = [];
    if (parsed.imageFile && !costumeImg) failedImages.push(parsed.imageFile);
    if (parsed.bgImageFile && !bgImg) failedImages.push(parsed.bgImageFile);
    if (costumeImg) {
      try { costumeDataUrl = await compressCustomImageFile(costumeImg.blob, 256); }
      catch { failedImages.push(costumeImg.name); }
      if (!costumeDataUrl && !failedImages.includes(costumeImg.name)) failedImages.push(costumeImg.name);
    }
    if (bgImg) {
      try { bgDataUrl = await compressBgImageFile(bgImg.blob, 360); }
      catch { failedImages.push(bgImg.name); }
      if (!bgDataUrl && !failedImages.includes(bgImg.name)) failedImages.push(bgImg.name);
    }
    if (failedImages.length) {
      this.showToast(t('toastSingleAiImageFailed', lang, { names: failedImages.join(', ') }), { duration: 5200 });
    }

    // Edit mode keeps the species locked; attributes still apply.
    if (ed.mode !== 'edit') {
      ed.selectedDex = parsed.entry.dex;
      const picker = getSpecialPickerForDex(parsed.entry.dex);
      if (picker?.multi) {
        ed.unownSelected = new Set([/^[A-Z!?]$/.test(parsed.form) ? parsed.form : 'A']);
      }
    }
    ed.form = parsed.form;
    ed.customForm = parsed.form === 'costume' ? String(parsed.formLabel || '').slice(0, 64) : '';
    ed.gender = parsed.gender;
    ed.shiny = parsed.shiny;
    ed.bg = parsed.bg;
    ed.gmax = parsed.gmax && hasGmaxForDex(ed.selectedDex);
    ed.move = parsed.move;
    if (ed.type === 'offer') ed.qty = parsed.qty;
    ed.note = parsed.note;
    ed.roCostume = null;
    ed.roBg = null;
    if (costumeDataUrl) {
      ed.pendingCustomImage = costumeDataUrl;
      ed.pendingCustomImageLabel = parsed.formLabel || costumeImg.name;
      ed.customImageId = '';
    }
    if (bgDataUrl) {
      ed.pendingBgImage = bgDataUrl;
      ed.pendingBgImageLabel = parsed.note || bgImg.name;
      ed.bgImageId = '';
      if (ed.bg === 'none') ed.bg = 'location';
    }
    ed.roCostumeQuery = '';
    ed.roBgQuery = '';

    const prefs = this.store.getState().prefs || {};
    if (prefs.roCatalogEnabled === true) {
      const manifestBase = resolveCatalogManifestBaseUrl(prefs);
      let manifest = manifestBase ? getCachedManifest() : null;
      if (manifestBase && (!manifest || manifest.baseUrl !== manifestBase) && navigator.onLine !== false) {
        const syncRes = await syncCatalogManifest(manifestBase, { ifMissingOnly: true }).catch(() => null);
        if (syncRes?.manifest) manifest = syncRes.manifest;
      }
      if (manifest?.items?.length) {
        const match = matchCatalogForCsvRow(manifest, {
          dex: ed.selectedDex,
          pokemonNames: [parsed.entry.names?.en, parsed.entry.names?.ja].filter(Boolean),
          form: parsed.form,
          formLabel: parsed.formLabel,
          gender: parsed.gender,
          shiny: parsed.shiny,
          bg: parsed.bg,
          note: parsed.note,
          imageCol: '',
          bgImageCol: ''
        });
        if (match.costume.status === 'matched' && match.costume.best && !ed.pendingCustomImage && !ed.customImageId) {
          const item = match.costume.best;
          const k = resolveItemAssetKeys(item, parsed.shiny);
          if (!k.missingAsset) {
            ed.roCostume = {
              roCostumeId: item.id,
              roCostumeThumbKey: k.thumbKey,
              roCostumeStdKey: k.stdKey,
              roCostumeVer: k.v,
              label: item.label || '',
              usedNormalFallback: Boolean(k.usedNormalFallback)
            };
            ed.form = 'costume';
            ed.customForm = String(item.label || '').slice(0, 64);
          }
        }
        if (match.bg.status === 'matched' && match.bg.best && !ed.pendingBgImage && !ed.bgImageId) {
          const item = match.bg.best;
          const k = resolveItemAssetKeys(item, false);
          if (!k.missingAsset) {
            ed.roBg = {
              roBgId: item.id,
              roBgThumbKey: k.thumbKey,
              roBgStdKey: k.stdKey,
              roBgVer: k.v,
              label: item.label || ''
            };
            ed.bg = item.bgKind === 'special' ? 'special' : 'location';
          }
        }
      }
    }

    this._resetPickerAutoScrollState({ costume: Boolean(ed.roCostume), bg: Boolean(ed.roBg) });
    this._renderAddModal();
    const names = this.pokedex.getNames(ed.selectedDex);
    const summaryEl = this._el('#single-ai-zip-summary');
    if (summaryEl) {
      const parts = [
        `${names[lang] || names.en || ''} #${ed.selectedDex}`,
        parsed.formLabel || parsed.form,
        parsed.shiny ? '✨' : '',
        parsed.bg !== 'none' ? parsed.bg : '',
        costumeDataUrl && costumeImg ? `🖼️ ${costumeImg.name}` : '',
        bgDataUrl && bgImg ? `🏞️ ${bgImg.name}` : ''
      ].filter(Boolean).join(' / ');
      summaryEl.textContent = `${parts} — ${t('singleAiZipReady', lang)}`;
      summaryEl.hidden = false;
    }
    const regBtn = this._el('#btn-single-ai-zip-register');
    if (regBtn) regBtn.hidden = false;
    this._singleAiZipReady = true;
    return true;
  }


  async _registerSingleAiZip() {
    if (!this._singleAiZipReady) return;
    this._singleAiZipReady = false;
    this._el('#modal-single-ai-zip').hidden = true;
    await this._saveAddModal();
    this.syncModalLock();
  }

  async _copyAiCsvPrompt() {
    const prompt = this._appendRoCatalogHintToPrompt(getAiCsvPrompt(this.lang));
    try {
      await navigator.clipboard.writeText(prompt);
      this.bulk.aiPromptCopied = true;
      this._renderBulkModal();
      this.showToast(t('toastPromptCopied', this.lang));
      // No scroll/focus here: moving the screen right after copying hides
      // the steps and the toast. The paste field highlight (is-paste-next)
      // already marks where the reply goes.
    } catch {
      window.prompt('Copy:', prompt);
    }
  }

  openBulkModal(defaultType, initialTab = 'csv') {
    this.bulk.defaultType = defaultType;
    this.bulk.activeTab = ['csv', 'crop', 'rapid'].includes(initialTab) ? initialTab : 'csv';
    this.bulk.overrideTarget = 'auto';
    this.bulk.mismatchDismissed = false;
    this.bulk.aiPromptCopied = false;
    this.bulk.aiReturnedFromExt = false;
    this.bulk.importMode = 'append';
    this.bulk.cropTarget = defaultType;
    this.bulk.rapidTarget = defaultType;
    this.bulk.csvParsed = [];
    this.bulk.uncertainNotes = [];
    this.bulk.uncertainCount = 0;
    this.bulk.images = [];
    this.bulk.roSelections = {};
    this.bulk.roThumbMap = {};
    this.bulk.roBrowseRow = null;
    this.bulk.csvCatalogLoading = false;
    document.getElementById('ro-browse-portal')?.remove();
    const roManifestBase = resolveCatalogManifestBaseUrl(this.store.getState().prefs);
    if (roManifestBase && navigator.onLine !== false) {
      syncCatalogManifest(roManifestBase, { ifMissingOnly: true }).catch(() => {});
    }
    this.bulk.cropImg = null;
    this.bulk.cropSelected = new Set();
    this.bulk.cropItems = [];
    this.bulk.rapidQueue = [];
    this._el('#input-bulk-csv').value = '';
    this._el('#input-rapid-search').value = '';
    this._el('#bulk-csv-preview').innerHTML = '';
    this._el('#btn-import-csv').hidden = true;
    this._syncImportBar();
    const guideEl = this._el('#bulk-mini-guide');
    if (guideEl) {
      // The list-image card now carries the steps; the mini guide (old
      // tab-first flow) stays behind the ? toggle to avoid duplication.
      guideEl.hidden = true;
    }
    // Show the modal even if a render step fails, so the button never
    // looks dead with the error only in the console.
    try {
      this._renderBulkModal();
    } catch (err) {
      console.error('[PokéTrade] bulk modal render error:', err);
    }
    this._el('#modal-bulk').hidden = false;
    this.syncModalLock();
  }


  _openBulkTab(tab) {
    this.bulk.activeTab = tab;
    this.bulk.aiPromptCopied = false;
    this.bulk.aiReturnedFromExt = false;
    this._renderBulkModal();
    const panel = this._el(tab === 'rapid' ? '#bulk-panel-rapid' : tab === 'crop' ? '#bulk-panel-crop' : '#bulk-panel-csv');
    panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  _hasCsvCostumeOrBg(rows) {
    if (!Array.isArray(rows)) return false;
    return rows.some((r) => {
      if (!r || !r.ok) return false;
      const d = r.data || r;
      const formVal = String(d.form || '').trim().toLowerCase();
      const bgVal = String(d.bg || '').trim().toLowerCase();
      const hasForm = Boolean(formVal && formVal !== 'normal') || Boolean(String(d.formLabel || '').trim());
      const hasBg = Boolean(bgVal && bgVal !== 'none') || Boolean(String(d.bgLabel || '').trim());
      return hasForm || hasBg || Boolean(r.needsBgAsset) || Boolean(r.roCostumeItem) || Boolean(r.roBgItem);
    });
  }

  _csvCatalogBaseUrl() {
    const prefs = this.store.getState().prefs || {};
    return prefs.roCatalogEnabled === true ? resolveCatalogBaseUrl(prefs) : '';
  }

  // Single preview action: one explicit press opts in to BOTH Pokémon
  // image display and the costume/background catalog, then candidate
  // images are fetched and shown. Settings keeps two toggles but
  // they are linked (catalog ON forces images ON; images OFF turns
  // the catalog OFF), and an existing catalog setting is never reset
  // by merely opening the preview (this runs only on the press).
  // List-screen counterpart of the preview/guest button: one press
  // opts in to both Pokémon image display and the costume/background
  // catalog (linked settings), then the catalog manifest is synced.
  async _showHostImages() {
    const lang = this.lang;
    const catalogWasOff = this.store.getState().prefs?.roCatalogEnabled !== true;
    this.store.setPokemonImagesOptIn(true);
    this.store.setRoCatalogEnabled(true);
    const imgToggle = document.querySelector('#toggle-pokemon-images');
    if (imgToggle) imgToggle.checked = true;
    const roToggle = document.querySelector('#toggle-ro-catalog');
    if (roToggle) roToggle.checked = true;
    const roBox = document.querySelector('#ro-catalog-settings-box');
    if (roBox) roBox.hidden = false;
    this.renderLists();
    this.onCatalogUpdated?.();
    if (!catalogWasOff) { this.onStateChanged?.(); return; }
    const prefs = this.store.getState().prefs || {};
    const baseUrl = resolveCatalogManifestBaseUrl(prefs);
    if (!baseUrl || navigator.onLine === false) {
      this.showToast(t('catalogLoadFail', lang), { duration: 4200 });
      this.onStateChanged?.();
      return;
    }
    const res = await syncCatalogManifest(baseUrl, { force: true, manual: true }).catch(() => null);
    if (!res?.ok || !res.manifest) {
      this.showToast(t('catalogLoadFail', lang), { duration: 4200 });
    }
    this.renderLists();
    this.onCatalogUpdated?.();
    this.onStateChanged?.();
  }

  async _showPreviewImages() {
    if (this.bulk.csvCatalogLoading) return;
    const lang = this.lang;
    const catalogWasOff = this.store.getState().prefs?.roCatalogEnabled !== true;
    this.store.setPokemonImagesOptIn(true);
    this.store.setRoCatalogEnabled(true);
    const imgToggle = document.querySelector('#toggle-pokemon-images');
    if (imgToggle) imgToggle.checked = true;
    const roToggle = document.querySelector('#toggle-ro-catalog');
    if (roToggle) roToggle.checked = true;
    const roBox = document.querySelector('#ro-catalog-settings-box');
    if (roBox) roBox.hidden = false;
    this.renderLists();
    this.onCatalogUpdated?.();
    // Keep the single button visible (disabled, loading label) until
    // candidate thumbnails are in, even though both settings are
    // already on.
    this.bulk.csvCatalogLoading = true;
    this._renderPreviewImagesBar();
    try {
      if (!catalogWasOff) {
        // Catalog already on: thumbs skipped while silhouette mode was
        // on are fetched now so the candidates actually appear.
        await this._fetchPreviewCandidateThumbs();
        this._renderCsvPreviewHtml();
        this.onStateChanged?.();
        return;
      }
      const prefs = this.store.getState().prefs || {};
      const baseUrl = resolveCatalogManifestBaseUrl(prefs);
      if (!baseUrl || navigator.onLine === false) {
        // Both settings stay on (explicit press); sprites show and any
        // already-matched candidate thumbs are still attempted.
        await this._fetchPreviewCandidateThumbs();
        this._renderCsvPreviewHtml();
        this.onStateChanged?.();
        this.showToast(t('catalogLoadFail', lang), { duration: 4200 });
        return;
      }
      const res = await syncCatalogManifest(baseUrl, { force: true, manual: true });
      if (!res?.ok || !res.manifest) {
        await this._fetchPreviewCandidateThumbs();
        this._renderCsvPreviewHtml();
        this.onStateChanged?.();
        this.showToast(t('catalogLoadFail', lang), { duration: 4200 });
        return;
      }
      this.onCatalogUpdated?.();
      if ((this._el('#input-bulk-csv')?.value || '').trim()) {
        // Re-parse so rows re-match against the fresh manifest, then
        // fetch candidate thumbs deterministically (the parse stage-1
        // fetch is fire-and-forget and may not have landed yet).
        await this._parseAndPreviewCsv();
        await this._fetchPreviewCandidateThumbs();
        this._renderCsvPreviewHtml();
      } else {
        await this._fetchPreviewCandidateThumbs();
        this._renderCsvPreviewHtml();
      }
      this.onStateChanged?.();
      this.showToast(t('toastRoCatalogEnabled', lang), { duration: 3200 });
    } catch {
      await this._fetchPreviewCandidateThumbs().catch(() => {});
      this._renderCsvPreviewHtml();
      this.onStateChanged?.();
      this.showToast(t('catalogLoadFail', lang), { duration: 4200 });
    } finally {
      this.bulk.csvCatalogLoading = false;
      this._renderPreviewImagesBar();
    }
  }

  _renderPreviewImagesBar() {
    // The bar is rendered inside the CSV preview, directly above the list.
    // Re-rendering the preview reflects loading / loaded / failed states.
    if ((this.bulk.csvParsed || []).length) this._renderCsvPreviewHtml();
  }

  _renderBulkModal() {
    const lang = this.lang;
    this._renderPreviewImagesBar();
    this._el('#bulk-modal-title').textContent = t('bulkModalTitle', lang);
    const gTitle = this._el('#bulk-mini-guide-title');
    if (gTitle) gTitle.textContent = t('bulkMiniGuideTitle', lang);
    const gs1 = this._el('#bulk-mini-step-1');
    const gs2 = this._el('#bulk-mini-step-2');
    const gs3 = this._el('#bulk-mini-step-3');
    if (gs1) gs1.textContent = t('bulkMiniStep1', lang);
    if (gs2) gs2.textContent = t('bulkMiniStep2', lang);
    if (gs3) gs3.textContent = t('bulkMiniStep3', lang);
    const liTitle = this._el('#bulk-list-image-title');
    if (liTitle) liTitle.textContent = t('listImageTitle', lang);
    for (let i = 0; i <= 3; i++) {
      const li = this._el(`#bulk-list-image-step-${i}`);
      if (li) li.textContent = t(`listImageStep${i}`, lang);
    }
    const liNoAi = this._el('#bulk-list-image-noai');
    if (liNoAi) liNoAi.textContent = t('listImageNoAiNote', lang);
    const otherTitle = this._el('#lbl-bulk-other-methods');
    if (otherTitle) otherTitle.textContent = t('otherMethodsTitle', lang);
    const noImageTitle = this._el('#lbl-bulk-no-image');
    if (noImageTitle) noImageTitle.textContent = t('noImageTitle', lang);
    const liRapid = this._el('#btn-list-image-rapid');
    if (liRapid) liRapid.textContent = t('btnNoAiRapid', lang);
    const liCrop = this._el('#btn-list-image-crop');
    if (liCrop) liCrop.textContent = t('btnNoAiCrop', lang);
    const liAddOne = this._el('#btn-list-image-add-one');
    if (liAddOne) liAddOne.textContent = t('btnNoAiAddOne', lang);
    const liCopy = this._el('#btn-list-image-copy-prompt');
    if (liCopy) liCopy.textContent = t('btnListImageCopyPrompt', lang);
    const extTitle = this._el('#lbl-bulk-ext-ai');
    if (extTitle) extTitle.textContent = t('extAiTitle', lang);
    for (let i = 1; i <= 3; i++) {
      const el = this._el(`#bulk-ext-ai-step-${i}`);
      if (el) el.textContent = t(`extAiStep${i}`, lang);
    }
    const liCard = this._el('#bulk-list-image-card');
    if (liCard) liCard.hidden = this.bulk.activeTab !== 'csv';
    this._el('#tab-bulk-crop').textContent = t('bulkTabCrop', lang);
    this._el('#tab-bulk-rapid').textContent = t('bulkTabRapid', lang);
    this._el('#tab-bulk-csv').textContent = t('bulkTabAi', lang);
    this._el('#tab-bulk-crop').classList.toggle('is-active', this.bulk.activeTab === 'crop');
    this._el('#tab-bulk-rapid').classList.toggle('is-active', this.bulk.activeTab === 'rapid');
    this._el('#tab-bulk-csv').classList.toggle('is-active', this.bulk.activeTab === 'csv');
    this._el('#bulk-panel-crop').hidden = this.bulk.activeTab !== 'crop';
    this._el('#bulk-panel-rapid').hidden = this.bulk.activeTab !== 'rapid';
    this._el('#bulk-panel-csv').hidden = this.bulk.activeTab !== 'csv';
    // No "other methods" fold: the AI screen is this screen, and crop /
    // rapid are reached from the no-AI direct buttons. The tab row only
    // appears inside crop / rapid so the user can switch back.
    const tabsWrap = this._el('#bulk-tabs-wrap');
    if (tabsWrap) tabsWrap.hidden = this.bulk.activeTab === 'csv';
    const pasteLbl = this._el('#lbl-bulk-paste-ai');
    if (pasteLbl) pasteLbl.textContent = t('bulkPasteAiLabel', lang);

    this._renderCropPanel();

    const lblAdv = this._el('#lbl-bulk-ai-adv');
    if (lblAdv) lblAdv.textContent = t('bulkAdvOptionsLabel', lang);
    const hasCsvValid = (this.bulk.csvParsed || []).some((r) => r.ok);
    const pasteNext = Boolean(this.bulk.aiPromptCopied && !hasCsvValid);
    this._el('#input-bulk-csv')?.classList.toggle('is-paste-next', pasteNext);
    this._el('#lbl-bulk-paste-ai')?.classList.toggle('is-next', pasteNext);
    const nextBanner = this._el('#bulk-ai-next-banner');
    if (nextBanner) {
      const showNext = Boolean(this.bulk.aiPromptCopied && !hasCsvValid);
      nextBanner.hidden = !showNext;
      if (showNext) {
        nextBanner.textContent = t('bulkAiCopiedNextText', lang);
      }
    }
    const lblBulkDedup = this._el('#lbl-bulk-dedup-img');
    if (lblBulkDedup) lblBulkDedup.textContent = t('labelDedupSimilarImages', lang);
    const chkBulkDedup = this._el('#chk-bulk-dedup-img');
    if (chkBulkDedup) chkBulkDedup.checked = Boolean(this.bulk.bulkDedupImg);
    const bulkHelpBtn = this._el('#btn-help-bulk');
    if (bulkHelpBtn) bulkHelpBtn.textContent = `? ${t('btnHelpMore', lang)}`;

    const ov = this.bulk.overrideTarget || 'auto';
    const ovChoiceKey = ov === 'want' ? 'bulkOverrideWant' : ov === 'offer' ? 'bulkOverrideOffer' : 'bulkOverrideAuto';
    this._el('#lbl-bulk-override').textContent = `${t('bulkOverrideLabel', lang)}：${t(ovChoiceKey, lang)}`;
    const btnOvAuto = this._el('#btn-bulk-override-auto');
    const btnOvWant = this._el('#btn-bulk-override-want');
    const btnOvOffer = this._el('#btn-bulk-override-offer');
    if (btnOvAuto) {
      btnOvAuto.textContent = t('bulkOverrideAuto', lang);
      btnOvAuto.classList.toggle('is-active', ov === 'auto');
    }
    if (btnOvWant) {
      btnOvWant.textContent = t('bulkOverrideWant', lang);
      btnOvWant.classList.toggle('is-active', ov === 'want');
    }
    if (btnOvOffer) {
      btnOvOffer.textContent = t('bulkOverrideOffer', lang);
      btnOvOffer.classList.toggle('is-active', ov === 'offer');
    }
    const ovHint = this._el('#bulk-override-hint');
    if (ovHint) {
      const hintKey = ov === 'want' ? 'bulkOverrideHintWant' : ov === 'offer' ? 'bulkOverrideHintOffer' : 'bulkOverrideHintAuto';
      ovHint.textContent = t(hintKey, lang);
    }

    this._el('#lbl-bulk-mode').textContent = t('bulkModeLabel', lang);
    this._el('#btn-bulk-mode-append').textContent = t('bulkModeAppend', lang);
    this._el('#btn-bulk-mode-replace').textContent = t('bulkModeReplace', lang);
    this._el('#btn-bulk-mode-append').classList.toggle('is-active', this.bulk.importMode === 'append');
    this._el('#btn-bulk-mode-replace').classList.toggle('is-active', this.bulk.importMode === 'replace');
    const warnEl = this._el('#bulk-replace-warning');
    warnEl.textContent = t('bulkReplaceWarning', lang);
    warnEl.hidden = this.bulk.importMode !== 'replace';

    this._el('#input-bulk-csv').placeholder = t('bulkCsvPlaceholderEn', lang);
    const btnPasteCsv = this._el('#btn-paste-bulk-csv');
    if (btnPasteCsv) btnPasteCsv.textContent = t('btnPasteBulkCsv', lang);
    const btnClearCsv = this._el('#btn-clear-bulk-csv');
    if (btnClearCsv) btnClearCsv.textContent = t('btnClearBulkCsv', lang);

    this._el('#bulk-rapid-guide').textContent = t('bulkRapidGuide', lang);
    this._el('#btn-rapid-target-want').textContent = t('bulkRapidTargetWant', lang);
    this._el('#btn-rapid-target-offer').textContent = t('bulkRapidTargetOffer', lang);
    this._el('#btn-rapid-target-want').classList.toggle('is-active', this.bulk.rapidTarget === 'want');
    this._el('#btn-rapid-target-offer').classList.toggle('is-active', this.bulk.rapidTarget === 'offer');
    this._el('#input-rapid-search').placeholder = t('searchPlaceholder', lang);
    const rapidShinyLbl = this._el('#rapid-shiny-label');
    if (rapidShinyLbl) rapidShinyLbl.textContent = t('attrShiny', lang);
    this._el('#btn-clear-queue').textContent = t('btnClearQueue', lang);

    this._renderRapidGrid();
    this._renderRapidQueueBar();
  }

  _getReplaceTargets(validRows) {
    const override = this.bulk.overrideTarget || 'auto';
    if (override === 'want') return ['want'];
    if (override === 'offer') return ['offer'];
    const targets = new Set(validRows.map((r) => r.type));
    return Array.from(targets);
  }

  _autoEstimateCropGrid() {
    const img = this.bulk.cropImg;
    const isDex = this.bulk.cropCols === 4;
    if (!img) {
      this.bulk.cropTopPct = isDex ? 20 : 21;
      this.bulk.cropRowHPct = isDex ? 14 : 17;
      return;
    }
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    const aspect = h / w;
    if (aspect < 0.72) {
      this.bulk.cropTopPct = 0;
      this.bulk.cropRowHPct = Math.min(100, Math.max(70, Math.round((w * (isDex ? 0.305 : 0.365) / h) * 100)));
    } else if (isDex) {
      this.bulk.cropTopPct = aspect >= 1.9 ? 20 : 16;
      this.bulk.cropRowHPct = Math.min(40, Math.max(10, Math.round((w * 0.305 / h) * 100)));
    } else {
      this.bulk.cropTopPct = aspect >= 1.9 ? 21 : 18;
      this.bulk.cropRowHPct = Math.min(45, Math.max(12, Math.round((w * 0.365 / h) * 100)));
    }
  }

  _getCropCells() {
    const img = this.bulk.cropImg;
    if (!img) return [];
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const topY = Math.round(h * (this.bulk.cropTopPct / 100));
    const rowH = Math.max(24, Math.round(h * (this.bulk.cropRowHPct / 100)));
    const cols = this.bulk.cropCols === 4 ? 4 : 3;
    const marginX = Math.round(w * (cols === 4 ? 0.05 : 0.02));
    const colW = (w - marginX * 2) / cols;
    const maxRows = Math.max(1, Math.min(7, Math.floor((h - topY) / rowH)));
    const cells = [];
    for (let r = 0; r < maxRows; r++) {
      for (let c = 0; c < cols; c++) {
        cells.push({
          idx: r * cols + c,
          x: Math.round(marginX + c * colW),
          y: topY + r * rowH,
          w: Math.round(colW),
          h: rowH
        });
      }
    }
    return cells;
  }

  _renderCropPanel() {
    const lang = this.lang;
    const g = this._el('#bulk-crop-guide');
    if (g) g.textContent = t('bulkCropGuide', lang);
    const btnG3 = this._el('#btn-crop-grid-3');
    const btnG4 = this._el('#btn-crop-grid-4');
    if (btnG3) {
      btnG3.textContent = t('cropGridBox3', lang);
      btnG3.classList.toggle('is-active', this.bulk.cropCols !== 4);
    }
    if (btnG4) {
      btnG4.textContent = t('cropGridDex4', lang);
      btnG4.classList.toggle('is-active', this.bulk.cropCols === 4);
    }
    const lblCropDedup = this._el('#lbl-crop-dedup-img');
    if (lblCropDedup) lblCropDedup.textContent = t('labelDedupSimilarImages', lang);
    const chkCropDedup = this._el('#chk-crop-dedup-img');
    if (chkCropDedup) chkCropDedup.checked = Boolean(this.bulk.cropDedupImg);
    const btnO = this._el('#btn-crop-target-offer');
    const btnW = this._el('#btn-crop-target-want');
    if (btnO) {
      btnO.textContent = t('bulkRapidTargetOffer', lang);
      btnO.classList.toggle('is-active', this.bulk.cropTarget === 'offer');
    }
    if (btnW) {
      btnW.textContent = t('bulkRapidTargetWant', lang);
      btnW.classList.toggle('is-active', this.bulk.cropTarget === 'want');
    }
    const btnPick = this._el('#btn-crop-pick-screenshot');
    if (btnPick) btnPick.textContent = t('btnCropPickScreenshot', lang);

    const cropStep = this.bulk.cropItems.length > 0 ? 3 : this.bulk.cropImg ? 2 : 1;
    const cs1 = this._el('#crop-step-ind-1');
    const cs2 = this._el('#crop-step-ind-2');
    const cs3 = this._el('#crop-step-ind-3');
    if (cs1) {
      cs1.textContent = t('cropStep1Pill', lang);
      cs1.classList.toggle('is-active', cropStep === 1);
      cs1.classList.toggle('is-done', cropStep > 1);
    }
    if (cs2) {
      cs2.textContent = t('cropStep2Pill', lang);
      cs2.classList.toggle('is-active', cropStep === 2);
      cs2.classList.toggle('is-done', cropStep > 2);
    }
    if (cs3) {
      cs3.textContent = t('cropStep3Pill', lang);
      cs3.classList.toggle('is-active', cropStep === 3);
    }
    const step1 = this._el('#crop-step1-wrap');
    const step2 = this._el('#crop-step2-wrap');
    const step3 = this._el('#crop-step3-wrap');
    const gridTypeWrap = this._el('#crop-grid-type-wrap');
    if (gridTypeWrap) gridTypeWrap.hidden = cropStep === 3;
    if (step1) step1.hidden = cropStep !== 1;
    if (step2) step2.hidden = cropStep !== 2;
    if (step3) step3.hidden = cropStep !== 3;
    const btnBack1 = this._el('#btn-crop-back-step1');
    if (btnBack1) btnBack1.textContent = t('btnCropBackStep1', lang);
    const btnBack2 = this._el('#btn-crop-back-step2');
    if (btnBack2) btnBack2.textContent = t('btnCropBackStep2', lang);
    const lblSliders = this._el('#lbl-crop-sliders-toggle');
    if (lblSliders) lblSliders.textContent = t('cropSlidersToggle', lang);

    if (this.bulk.cropImg) {
      this._el('#crop-step2-hint').textContent = t('cropStep2Hint', lang);
      this._el('#lbl-crop-top').textContent = t('cropTopLabel', lang);
      this._el('#lbl-crop-rowh').textContent = t('cropRowHLabel', lang);
      this._el('#val-crop-top').textContent = `${this.bulk.cropTopPct}%`;
      this._el('#val-crop-rowh').textContent = `${this.bulk.cropRowHPct}%`;
      this._el('#range-crop-top').value = String(this.bulk.cropTopPct);
      this._el('#range-crop-rowh').value = String(this.bulk.cropRowHPct);
      this._el('#btn-crop-select-all').textContent = t('btnSelectAll', lang);
      this._el('#btn-crop-clear-all').textContent = t('btnClearSelection', lang);
      this._el('#btn-crop-extract').textContent = t('btnCropExtract', lang, { count: this.bulk.cropSelected.size });
      this._drawCropGrid();
    }

    if (this.bulk.cropItems.length > 0) {
      this._el('#lbl-crop-batch').textContent = t('cropBatchLabel', lang);
      const batchInp = this._el('#input-crop-batch-poke');
      if (batchInp && !batchInp.value) {
        const entry = this.pokedex.getByDex(this.bulk.cropBatchDex || 25);
        batchInp.placeholder = entry ? (entry.names[lang] || entry.names.en) : 'Pikachu';
      }
      this._el('#lbl-crop-batch-costume').textContent = t('cropCostumeLabel', lang);
      this._el('#btn-crop-batch-apply').textContent = t('btnCropBatchApply', lang);
      this._el('#btn-crop-register').textContent = t('btnCropRegister', lang, { count: this.bulk.cropItems.length });
      this._renderCropExtractedList();
    }
  }

  _drawCropGrid() {
    const canvas = this._el('#crop-grid-canvas');
    const img = this.bulk.cropImg;
    if (!canvas || !img) return;
    const maxW = 360;
    const scale = Math.min(1, maxW / (img.naturalWidth || img.width));
    const cw = Math.round((img.naturalWidth || img.width) * scale);
    const ch = Math.round((img.naturalHeight || img.height) * scale);
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, cw, ch);

    const cells = this._getCropCells();
    for (const cell of cells) {
      const rx = cell.x * scale;
      const ry = cell.y * scale;
      const rw = cell.w * scale;
      const rh = cell.h * scale;
      const isSel = this.bulk.cropSelected.has(cell.idx);
      ctx.fillStyle = isSel ? 'rgba(16, 185, 129, 0.20)' : 'rgba(15, 23, 42, 0.45)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = isSel ? '#10B981' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = isSel ? 2.5 : 1;
      ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
      if (isSel) {
        ctx.fillStyle = '#10B981';
        ctx.fillRect(rx + 4, ry + 4, 20, 18);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillText(String(cell.idx + 1), rx + 8, ry + 17);
      }
    }
  }

  _renderCropExtractedList() {
    const lang = this.lang;
    const wrap = this._el('#crop-extracted-list');
    if (!wrap) return;
    wrap.innerHTML = this.bulk.cropItems
      .map((it, idx) => {
        const entry = this.pokedex.getByDex(it.dex);
        const pName = entry ? (entry.names[lang] || entry.names.en) : `#${it.dex}`;
        return `
          <div class="crop-item-row" data-crop-row="${idx}">
            <img class="crop-item-thumb" src="${escapeHtml(it.dataUrl)}" alt="" decoding="async">
            <div class="crop-item-body">
              <div class="crop-item-top">
                <strong class="crop-item-name">${escapeHtml(pName)}</strong>
                <button class="btn btn-xs ${it.shiny ? 'btn-accent' : 'btn-secondary'}" type="button" data-crop-shiny="${idx}">✨</button>
                <button class="btn btn-xs ${it.form === 'costume' ? 'btn-accent' : 'btn-secondary'}" type="button" data-crop-costume="${idx}">🎀</button>
                <button class="btn btn-icon btn-xs" type="button" data-crop-del="${idx}" aria-label="Remove">✕</button>
              </div>
              <input class="text-input crop-item-note" type="text" maxlength="24" value="${escapeHtml(it.note || '')}" placeholder="${escapeHtml(t('placeholderNote', lang))}" data-crop-note="${idx}">
            </div>
          </div>
        `;
      })
      .join('');

    wrap.querySelectorAll('[data-crop-shiny]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.cropShiny);
        if (this.bulk.cropItems[i]) {
          this.bulk.cropItems[i].shiny = !this.bulk.cropItems[i].shiny;
          this._renderCropExtractedList();
        }
      });
    });
    wrap.querySelectorAll('[data-crop-costume]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.cropCostume);
        if (this.bulk.cropItems[i]) {
          this.bulk.cropItems[i].form = this.bulk.cropItems[i].form === 'costume' ? 'normal' : 'costume';
          this._renderCropExtractedList();
        }
      });
    });
    wrap.querySelectorAll('[data-crop-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.cropDel);
        this.bulk.cropItems.splice(i, 1);
        this._renderCropPanel();
      });
    });
    wrap.querySelectorAll('[data-crop-note]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const i = Number(inp.dataset.cropNote);
        if (this.bulk.cropItems[i]) {
          this.bulk.cropItems[i].note = inp.value.slice(0, 24);
        }
      });
    });
  }

  _matchBulkImage(validIndex, imageCol, entry, note, usedIndices, { hasImageColumn = false, excludedBgTargets = null } = {}) {
    const imgs = this.bulk.images || [];
    if (!imgs.length) return null;

    // 1. Exact filename or stem match from 10th column (allow reuse across multiple rows)
    if (imageCol) {
      const target = imageCol.trim().toLowerCase();
      const targetStem = target.replace(/\.[^.]+$/, '');
      for (let i = 0; i < imgs.length; i++) {
        if (imgs[i].name.toLowerCase() === target || imgs[i].stem === targetStem) {
          usedIndices.add(i);
          return imgs[i];
        }
      }
    }

    // When 10th column (ImageFile) exists and is intentionally blank, never guess from bg_* or sequence/name
    if (hasImageColumn && !imageCol) {
      return null;
    }

    const isEligibleCustom = (im) => {
      if (!im || im.isBg) return false;
      if (excludedBgTargets && (excludedBgTargets.has(im.name.toLowerCase()) || excludedBgTargets.has(im.stem))) {
        return false;
      }
      return true;
    };

    // 2. Leading sequence number match (01_, 02_, ...) aligned with 1-based row index (legacy <=9-col CSV only)
    const seqNum = validIndex + 1;
    for (let i = 0; i < imgs.length; i++) {
      if (usedIndices.has(i) || !isEligibleCustom(imgs[i])) continue;
      if (imgs[i].numPrefix === seqNum) {
        usedIndices.add(i);
        return imgs[i];
      }
    }

    // 3. Name + note keyword match (legacy <=9-col CSV only, non-background images only)
    const enName = String(entry?.names?.en || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const jaName = String(entry?.names?.ja || '').toLowerCase();
    const noteTokens = String(note || '')
      .toLowerCase()
      .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, ' ')
      .split(/\s+/)
      .filter((tok) => tok.length >= 2);

    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < imgs.length; i++) {
      if (usedIndices.has(i) || !isEligibleCustom(imgs[i])) continue;
      const im = imgs[i];
      let score = 0;
      if (enName && im.stem.includes(enName)) score += 10;
      if (jaName && im.stem.includes(jaName)) score += 10;
      if (score > 0) {
        for (const nt of noteTokens) {
          if (im.stem.includes(nt)) score += 5;
        }
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
    }
    if (bestIdx !== -1) {
      usedIndices.add(bestIdx);
      return imgs[bestIdx];
    }
    return null;
  }

  async _parseAndPreviewCsv() {
    const lang = this.lang;
    const rawText = this._el('#input-bulk-csv').value;
    const override = this.bulk.overrideTarget || 'auto';
    const isReplace = this.bulk.importMode === 'replace';
    const parseSeq = ++this.bulk.roParseSeq;

    // Accept the whole AI reply as pasted: keep only the CSV rows and
    // ignore surrounding explanation text / code fences.
    const lines = extractAiCsvLines(rawText);
    this._bulkCsvDirty = false;
    // Rows without the Type column are dropped by extraction; count them
    // so the preview can explain instead of silently showing nothing.
    const extractedSet = new Set(lines);
    let noTypeCount = 0;
    for (const rawLine of String(rawText || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || extractedSet.has(line) || /^```/.test(line) || /^~~~/.test(line)) continue;
      const cols = splitBulkCsvLine(line.replace(/^[\s>\-*•]+/, '').replace(/^\d+[.)]\s*/, ''));
      if (cols.length < 2) continue;
      if (this.pokedex.resolveByNameOrDex(cols[0]) && !this.pokedex.resolveByNameOrDex(cols[1])) noTypeCount++;
    }
    this.bulk._noTypeCount = noTypeCount;

    // Ensure RO Catalog manifest is available for metadata normalization even when image display is OFF
    const state = this.store.getState();
    const roBaseUrl = this._csvCatalogBaseUrl();
    const roManifestBaseUrl = resolveCatalogManifestBaseUrl(state.prefs);
    let roManifest = roManifestBaseUrl ? getCachedManifest() : null;
    if (roManifestBaseUrl && (!roManifest || roManifest.baseUrl !== roManifestBaseUrl || needsThumbPackMigrationSync(roManifest, roManifestBaseUrl)) && navigator.onLine !== false) {
      const syncRes = await syncCatalogManifest(roManifestBaseUrl, { ifMissingOnly: true });
      if (this.bulk.roParseSeq !== parseSeq) return;
      if (syncRes.manifest) roManifest = syncRes.manifest;
    }

    // Seed seen keys from existing store ONLY in Append mode
    const seenKeys = {
      want: isReplace ? new Set() : new Set(state.wants.map((x) => makeItemDedupKey(x))),
      offer: isReplace ? new Set() : new Set(state.offers.map((x) => makeItemDedupKey(x)))
    };

    const explicitBgTargets = new Set();
    for (const rawLine of lines) {
      const c = splitBulkCsvLine(rawLine);
      const bgCol = (c[10] || '').trim().toLowerCase();
      if (bgCol) {
        explicitBgTargets.add(bgCol);
        explicitBgTargets.add(bgCol.replace(/\.[^.]+$/, ''));
      }
    }

    const parsed = [];
    const usedImageIndices = new Set();
    const canonicalImgs = new Map();
    const roThumbQueue = new Map(); // thumbKey -> version

    let validIdx = 0;
    let matchedImgCount = 0;
    let mergedImgCount = 0;
    let matchedBgCount = 0;
    let roMatchedCount = 0;
    let roAmbiguousCount = 0;
    let unmatchedAssetNeedCount = 0;
    let dupCount = 0;
    let mythCount = 0;
    let errCount = 0;
    let csvExplicitWant = 0;
    let csvExplicitOffer = 0;

    const queueRoThumb = (catItem, shiny) => {
      if (!catItem) return '';
      const keys = resolveItemAssetKeys(catItem, shiny);
      if (keys.thumbKey && !roThumbQueue.has(keys.thumbKey)) {
        roThumbQueue.set(keys.thumbKey, keys.v);
      }
      return keys.thumbKey;
    };

    for (const line of lines) {
      const cols = splitBulkCsvLine(line);
      if (cols.length < 2) {
        parsed.push({ ok: false, raw: line, reason: 'Columns < 2' });
        errCount++;
        continue;
      }

      const firstNorm = normalizeQuery(cols[0]);
      if (BULK_CSV_HEADER_TOKENS.has(firstNorm)) continue;

      const isExplicitWant = BULK_CSV_WANT_TOKENS.has(firstNorm);
      const isExplicitOffer = BULK_CSV_OFFER_TOKENS.has(firstNorm);
      const csvType = isExplicitWant ? 'want' : isExplicitOffer ? 'offer' : (this.bulk.defaultType || 'offer');
      const targetType = override === 'auto' ? csvType : override;

      const entry = this.pokedex.resolveByNameOrDex(cols[1]);
      if (!entry) {
        parsed.push({ ok: false, raw: line, reason: `Unknown: ${cols[1]}` });
        errCount++;
        continue;
      }

      // Exclude untradable Mythical Pokémon (Meltan #808 & Melmetal #809 are allowed)
      if (this.pokedex.isUntradableMythical(entry.dex)) {
        parsed.push({
          ok: false,
          excludedMythical: true,
          dex: entry.dex,
          name: entry.names[lang] || entry.names.en,
          raw: line
        });
        mythCount++;
        continue;
      }

      let rawFormCol = String(cols[2] || '').trim();
      let gender = '';
      const gSuffix = rawFormCol.match(/(?:\s*[(（]\s*(male|female|オス|メス|♂|♀)\s*[)）]|\s*(♂|♀))\s*$/i);
      if (gSuffix) {
        const gTok = (gSuffix[1] || gSuffix[2] || '').toLowerCase();
        gender = (gTok === 'female' || gTok === 'メス' || gTok === '♀') ? 'f' : 'm';
        rawFormCol = rawFormCol.slice(0, gSuffix.index).trim();
      } else if (/^(male|female|オス|メス|♂|♀)$/i.test(rawFormCol)) {
        const gTok = rawFormCol.toLowerCase();
        gender = (gTok === 'female' || gTok === 'メス' || gTok === '♀') ? 'f' : 'm';
        rawFormCol = '';
      }
      let { form, formLabel } = parseFormToken(rawFormCol, entry.dex);
      const shiny = parseBoolToken(cols[3]);
      const bg = parseBgToken(cols[4]);
      const gmax = parseBoolToken(cols[5]);
      const move = parseBoolToken(cols[6]);
      const qty = Math.max(1, parseInt(cols[7], 10) || 1);
      const rawNoteCol = String(cols[8] || '').trim();
      let note = rawNoteCol.slice(0, 24);
      const isBgHintNote = bg !== 'none' && (/\b(bg|lbg|background|location|special)\b|背景/i.test(rawNoteCol));
      const isGenderOnlyNote = /^(?:[(（]\s*(male|female|オス|メス|♂|♀)\s*[)）]|(male|female|オス|メス|♂|♀))$/i.test(rawNoteCol);
      if (isGenderOnlyNote) {
        if (!gender) {
          const gTok = rawNoteCol.replace(/[()（）\s]/g, '').toLowerCase();
          gender = (gTok === 'female' || gTok === 'メス' || gTok === '♀') ? 'f' : 'm';
        }
        note = '';
      } else if (form === 'costume' && !formLabel && rawNoteCol && !isBgHintNote && !/^(xxl|xxs|g-?max|d-?max|bg|背景)/i.test(rawNoteCol)) {
        let promoted = rawNoteCol;
        const ngSuffix = promoted.match(/(?:\s*[(（]\s*(male|female|オス|メス|♂|♀)\s*[)）]|\s*(♂|♀))\s*$/i);
        if (ngSuffix) {
          if (!gender) {
            const gTok = (ngSuffix[1] || ngSuffix[2] || '').toLowerCase();
            gender = (gTok === 'female' || gTok === 'メス' || gTok === '♀') ? 'f' : 'm';
          }
          promoted = promoted.slice(0, ngSuffix.index).trim();
        }
        if (promoted) {
          formLabel = promoted.slice(0, 64);
          note = '';
        }
      }
      const hasImageColumn = cols.length >= 10;
      const imageCol = (cols[9] || '').trim();
      const bgImageCol = (cols[10] || '').trim();
      let matchedBgImg = null;
      if (bgImageCol && (this.bulk.images || []).length) {
        const bTarget = bgImageCol.toLowerCase();
        const bStem = bTarget.replace(/\.[^.]+$/, '');
        matchedBgImg = this.bulk.images.find((im) => im.name.toLowerCase() === bTarget || im.stem === bStem) || null;
        if (matchedBgImg) matchedBgCount++;
      }
      let matchedImg = this._matchBulkImage(validIdx, imageCol, entry, note, usedImageIndices, {
        hasImageColumn,
        excludedBgTargets: explicitBgTargets
      });
      const rowKey = validIdx;
      validIdx++;

      if (matchedImg) {
        if (this.bulk.bulkDedupImg && matchedImg.fp) {
          const groupKey = `${entry.dex}|${shiny ? 1 : 0}`;
          if (!canonicalImgs.has(groupKey)) canonicalImgs.set(groupKey, []);
          const reps = canonicalImgs.get(groupKey);
          const foundRep = reps.find((rep) => areFingerprintsSimilar(rep.fp, matchedImg.fp));
          if (foundRep) {
            matchedImg = foundRep;
            mergedImgCount++;
          } else {
            reps.push(matchedImg);
          }
        }
        matchedImgCount++;
      }

      // RO Shared Catalog matching (only for slots not already supplied by a local image)
      const roMatch = roManifest
        ? matchCatalogForCsvRow(roManifest, {
            dex: entry.dex,
            pokemonNames: [entry.names?.en, entry.names?.ja].filter(Boolean),
            form,
            formLabel,
            gender,
            shiny,
            bg,
            note,
            imageCol,
            bgImageCol
          })
        : { costume: { status: 'none', best: null, candidates: [] }, bg: { status: 'none', best: null, candidates: [] } };

      const sel = this.bulk.roSelections[rowKey] || {};
      const manifestItems = Array.isArray(roManifest?.items) ? roManifest.items : [];
      let roCostumeItem = null;
      let roCostumeStatus = 'none';
      let roCostumeCandidates = [];
      if (!matchedImg && (roMatch.costume.status !== 'none' || sel.costumeId)) {
        roCostumeCandidates = roMatch.costume.candidates || [];
        if (sel.costumeId === '__none__') {
          roCostumeStatus = 'cleared';
        } else if (sel.costumeId) {
          roCostumeItem =
            roCostumeCandidates.find((c) => c.id === sel.costumeId) ||
            manifestItems.find((c) => c.kind === 'costume' && c.id === sel.costumeId) ||
            roMatch.costume.best;
          roCostumeStatus = roCostumeItem ? 'matched' : roMatch.costume.status;
        } else if (roMatch.costume.status === 'matched') {
          roCostumeItem = roMatch.costume.best;
          roCostumeStatus = 'matched';
        } else {
          roCostumeStatus = 'ambiguous';
        }
      }

      let roBgItem = null;
      let roBgStatus = 'none';
      let roBgCandidates = [];
      if (!matchedBgImg && (roMatch.bg.status !== 'none' || sel.bgId)) {
        roBgCandidates = roMatch.bg.candidates || [];
        if (sel.bgId === '__none__') {
          roBgStatus = 'cleared';
        } else if (sel.bgId) {
          roBgItem =
            roBgCandidates.find((c) => c.id === sel.bgId) ||
            manifestItems.find((c) => c.kind === 'bg' && c.id === sel.bgId) ||
            roMatch.bg.best;
          roBgStatus = roBgItem ? 'matched' : roMatch.bg.status;
        } else if (roMatch.bg.status === 'matched') {
          roBgItem = roMatch.bg.best;
          roBgStatus = 'matched';
        } else {
          roBgStatus = 'ambiguous';
        }
      }

      if (roCostumeItem) {
        queueRoThumb(roCostumeItem, shiny);
        roMatchedCount++;
      } else if (roCostumeStatus === 'ambiguous') {
        roCostumeCandidates.forEach((c) => queueRoThumb(c, shiny));
        roAmbiguousCount++;
      }

      if (roBgItem) {
        queueRoThumb(roBgItem, false);
        roMatchedCount++;
      } else if (roBgStatus === 'ambiguous') {
        roBgCandidates.forEach((c) => queueRoThumb(c, false));
        roAmbiguousCount++;
      }

      const needsCostumeAsset = form === 'costume' && !matchedImg && !roCostumeItem && roCostumeStatus !== 'ambiguous';
      const needsBgAsset = (bg === 'location' || bg === 'special') && !matchedBgImg && !roBgItem && roBgStatus !== 'ambiguous';
      if (needsCostumeAsset || needsBgAsset) {
        unmatchedAssetNeedCount++;
      }

      const data = {
        dex: entry.dex,
        name: { ...entry.names },
        form,
        formLabel,
        gender,
        shiny,
        bg,
        gmax,
        move,
        qty,
        note,
        ...(matchedImg ? { _bulkImageDataUrl: matchedImg.dataUrl, _bulkImageName: matchedImg.name } : {}),
        ...(matchedBgImg ? { _bulkBgImageDataUrl: matchedBgImg.dataUrl, _bulkBgImageName: matchedBgImg.name } : {}),
        ...(roCostumeItem ? { _roCostumeItem: roCostumeItem } : {}),
        ...(roBgItem ? { _roBgItem: roBgItem } : {})
      };

      const dedupKey = makeItemDedupKey({
        ...data,
        ...(matchedImg ? { customImageId: `bulk:${matchedImg.name}` } : {}),
        ...(roCostumeItem ? { roCostumeId: roCostumeItem.id } : {}),
        ...(roBgItem ? { roBgId: roBgItem.id } : {})
      });
      const willMerge = seenKeys[targetType].has(dedupKey);
      if (willMerge) dupCount++;
      else seenKeys[targetType].add(dedupKey);

      if (isExplicitWant) csvExplicitWant++;
      else if (isExplicitOffer) csvExplicitOffer++;

      parsed.push({
        ok: true,
        rowKey,
        type: targetType,
        willMerge,
        roCostumeStatus,
        roCostumeItem,
        roCostumeCandidates,
        roBgStatus,
        roBgItem,
        roBgCandidates,
        needsCostumeAsset,
        needsBgAsset,
        data
      });
    }

    this.bulk.csvParsed = parsed;
    this.bulk._lastSummaryMeta = {
      dupCount,
      mythCount,
      errCount,
      matchedImgCount,
      mergedImgCount,
      matchedBgCount,
      roMatchedCount,
      roAmbiguousCount,
      unmatchedAssetNeedCount,
      csvExplicitWant,
      csvExplicitOffer
    };

    this._renderCsvPreviewHtml();

    // Stage 1 (Preview): Batch-fetch ONLY lightweight thumb assets from RO KV (never std during preview)
    if (roBaseUrl && roThumbQueue.size > 0) {
      const missingEntries = Array.from(roThumbQueue.entries()).filter(([k]) => !this.bulk.roThumbMap[k]);
      if (missingEntries.length > 0) {
        fetchCatalogAssetsBatch(roBaseUrl, missingEntries).then((resMap) => {
          if (this.bulk.roParseSeq !== parseSeq) return;
          let updated = false;
          for (const [k, r] of resMap.entries()) {
            if (r && r.ok && r.dataUrl) {
              this.bulk.roThumbMap[k] = r.dataUrl;
              updated = true;
            }
          }
          if (updated) {
            this._renderCsvPreviewHtml();
          }
        }).catch(() => {});
      }
    }
  }

  // Fetch costume/background candidate thumbnails for the current CSV
  // preview rows (matched + ambiguous candidates) into bulk.roThumbMap.
  // No-op when the catalog is not loaded (no base URL) or images are
  // still in silhouette mode.
  async _fetchPreviewCandidateThumbs() {
    if (shouldUseSilhouette()) return;
    const roBaseUrl = this._csvCatalogBaseUrl();
    if (!roBaseUrl) return;
    const queue = new Map();
    const queueItem = (catItem, shiny) => {
      if (!catItem) return;
      const keys = resolveItemAssetKeys(catItem, shiny);
      if (keys.thumbKey && !this.bulk.roThumbMap[keys.thumbKey] && !queue.has(keys.thumbKey)) {
        queue.set(keys.thumbKey, keys.v);
      }
    };
    for (const row of this.bulk.csvParsed || []) {
      if (!row.ok) continue;
      const shiny = Boolean(row.data?.shiny);
      queueItem(row.roCostumeItem, shiny);
      (row.roCostumeCandidates || []).forEach((c) => queueItem(c, shiny));
      queueItem(row.roBgItem, false);
      (row.roBgCandidates || []).forEach((c) => queueItem(c, false));
    }
    if (!queue.size) return;
    try {
      const resMap = await fetchCatalogAssetsBatch(roBaseUrl, Array.from(queue.entries()));
      for (const [k, r] of resMap.entries()) {
        if (r && r.ok && r.dataUrl) this.bulk.roThumbMap[k] = r.dataUrl;
      }
    } catch {}
  }

  _buildBulkRoBrowseResultsHtml(row, kind, queryText = '') {
    const lang = this.lang;
    const d = row.data;
    const roBaseUrl = this._csvCatalogBaseUrl();
    const roManifestBaseUrl = resolveCatalogManifestBaseUrl(this.store.getState().prefs);
    const manifest = roManifestBaseUrl ? getCachedManifest() : null;
    if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) {
      return `<div class="ro-browse-empty">${escapeHtml(t('roBrowseEmpty', lang))}</div>`;
    }

    let rawList = [];
    if (kind === 'costume') {
      const res = filterCatalogCostumesForPicker(manifest, {
        dex: d.dex,
        shiny: Boolean(d.shiny),
        query: queryText || '',
        shinyOnly: false,
        gender: d.gender || ''
      });
      rawList = (res.items || []).map((g) => g.item || g).filter(Boolean);
    } else {
      const res = filterCatalogBgsForPicker(manifest, {
        bgKind: d.bg === 'location' || d.bg === 'special' ? d.bg : 'none',
        query: queryText || ''
      });
      rawList = res.items || [];
    }

    // Deduplicate identical labels
    const dedup = [];
    const seen = new Set();
    for (const it of rawList) {
      const lk = String(it.label || '').trim().toLowerCase();
      if (lk && seen.has(lk)) continue;
      if (lk) seen.add(lk);
      dedup.push(it);
    }

    const visible = dedup;
    if (roBaseUrl && visible.length) {
      const missing = [];
      for (const it of visible) {
        const k = resolveItemAssetKeys(it, kind === 'costume' ? d.shiny : false);
        if (k.thumbKey && !this.bulk.roThumbMap[k.thumbKey]) {
          missing.push([k.thumbKey, k.v]);
        }
      }
      if (missing.length) {
        fetchCatalogAssetsBatch(roBaseUrl, missing).then((resMap) => {
          let updated = false;
          for (const [k, r] of resMap.entries()) {
            if (r && r.ok && r.dataUrl) {
              this.bulk.roThumbMap[k] = r.dataUrl;
              updated = true;
            }
          }
          if (updated && this.bulk.roBrowseRow?.rowKey === row.rowKey && this.bulk.roBrowseRow?.kind === kind) {
            const box = document.querySelector(`#ro-browse-portal[data-ro-browse-box="${row.rowKey}:${kind}"] .ro-browse-results`);
            if (box) {
              box.innerHTML = this._buildBulkRoBrowseResultsHtml(row, kind, this.bulk.roBrowseRow.query || '');
              box.querySelectorAll('[data-ro-pick]').forEach((b) => {
                b.addEventListener('click', () => {
                  const [rks, kk, id] = String(b.dataset.roPick || '').split(':');
                  const rkn = Number(rks);
                  if (!this.bulk.roSelections[rkn]) this.bulk.roSelections[rkn] = {};
                  if (kk === 'costume') this.bulk.roSelections[rkn].costumeId = id;
                  else if (kk === 'bg') this.bulk.roSelections[rkn].bgId = id;
                  this.bulk.roBrowseRow = null;
                  this._parseAndPreviewCsv();
                });
              });
            }
          }
        }).catch(() => {});
      }
    }

    if (!visible.length) {
      return `<div class="ro-browse-empty">${escapeHtml(t('roBrowseEmpty', lang))}</div>`;
    }

    const cards = visible.map((cand) => {
      const ck = resolveItemAssetKeys(cand, kind === 'costume' ? d.shiny : false);
      const ts = !shouldUseSilhouette() && ck.thumbKey ? this.bulk.roThumbMap[ck.thumbKey] || '' : '';
      const shTag = kind === 'costume' && d.shiny ? (ck.isShinyAsset ? '✨ ' : `(${t('roNormalFallbackTag', lang)}) `) : '';
      const rawAl = Array.isArray(cand.aliases) ? cand.aliases : [];
      const jaHints = rawAl.filter((s) => /[^\x00-\x7F]/.test(s) && !/^(メス|オス|♀|♂|ハート尻尾)$/.test(s)).slice(0, 2);
      const sub = jaHints.join(' / ');
      const isBg = kind === 'bg';
      return `<button class="ro-cand-card${isBg ? ' is-bg-card' : ''}" type="button" data-ro-pick="${row.rowKey}:${kind}:${escapeHtml(cand.id)}">${ts ? `<img class="ro-cand-img${isBg ? ' is-bg' : ''}" src="${escapeHtml(ts)}" alt="" decoding="async">` : `<span class="ro-cand-img is-empty">${isBg ? '🖼️' : '🎭'}</span>`}<span class="ro-cand-meta"><span class="ro-cand-title">${escapeHtml(shTag + cand.label)}</span>${sub ? `<span class="ro-cand-sub">${escapeHtml(sub)}</span>` : ''}</span></button>`;
    }).join('');
    return `<div class="ro-cand-grid">${cards}</div>`;
  }

  _renderBulkRoBrowsePortal() {
    const existing = document.getElementById('ro-browse-portal');
    const br = this.bulk.roBrowseRow;
    if (!br) {
      if (existing) existing.remove();
      return;
    }
    const row = (this.bulk.csvParsed || []).find((r) => r.ok && r.rowKey === br.rowKey);
    if (!row) {
      this.bulk.roBrowseRow = null;
      if (existing) existing.remove();
      return;
    }
    const lang = this.lang;
    const d = row.data;
    const itemsHtml = this._buildBulkRoBrowseResultsHtml(row, br.kind, br.query || '');
    const headerTitle = `${d.name[lang] || d.name.en} #${d.dex}`;

    let portal = existing;
    if (!portal) {
      portal = document.createElement('div');
      portal.id = 'ro-browse-portal';
      portal.className = 'ro-browse-box';
      document.body.appendChild(portal);
    }
    portal.setAttribute('data-ro-browse-box', `${br.rowKey}:${br.kind}`);
    portal.innerHTML = `
      <div class="ro-browse-top">
        <span class="ro-browse-title">${escapeHtml(headerTitle)}</span>
        <button class="btn btn-secondary btn-xs" type="button" data-ro-browse-close="1">${escapeHtml(t('roBrowseClose', lang))}</button>
      </div>
      <div class="ro-browse-head">
        <input class="ro-browse-input" type="search" data-ro-browse-input="${br.rowKey}:${br.kind}" value="${escapeHtml(br.query || '')}" placeholder="${escapeHtml(t('roBrowsePlaceholder', lang))}">
      </div>
      <div class="ro-browse-results">${itemsHtml}</div>
    `;

    const bindPickButtons = (container) => {
      container.querySelectorAll('[data-ro-pick]').forEach((b) => {
        b.addEventListener('click', () => {
          const [rks, kk, id] = String(b.dataset.roPick || '').split(':');
          const rkn = Number(rks);
          if (!this.bulk.roSelections[rkn]) this.bulk.roSelections[rkn] = {};
          if (kk === 'costume') this.bulk.roSelections[rkn].costumeId = id;
          else if (kk === 'bg') this.bulk.roSelections[rkn].bgId = id;
          this.bulk.roBrowseRow = null;
          this._renderBulkRoBrowsePortal();
          this._parseAndPreviewCsv();
        });
      });
    };

    bindPickButtons(portal);

    portal.querySelector('[data-ro-browse-close]')?.addEventListener('click', () => {
      this.bulk.roBrowseRow = null;
      this._renderBulkRoBrowsePortal();
    });

    const inp = portal.querySelector('[data-ro-browse-input]');
    if (inp) {
      inp.addEventListener('input', () => {
        const q = inp.value || '';
        this.bulk.roBrowseRow = { rowKey: br.rowKey, kind: br.kind, query: q };
        const box = portal.querySelector('.ro-browse-results');
        if (box) {
          box.innerHTML = this._buildBulkRoBrowseResultsHtml(row, br.kind, q);
          bindPickButtons(box);
        }
      });
    }
  }

  _syncImportBar() {
    const btn = this._el('#btn-import-csv');
    const topBtn = this._el('#btn-import-csv-top');
    if (topBtn && btn) {
      topBtn.hidden = btn.hidden;
      topBtn.textContent = btn.textContent;
      topBtn.disabled = btn.disabled;
    }
    for (const row of [this._el('#bulk-import-row'), this._el('#bulk-import-row-top')]) {
      if (row && btn) row.hidden = btn.hidden;
    }
  }

  _renderCsvPreviewHtml() {
    const lang = this.lang;
    const parsed = this.bulk.csvParsed || [];
    const meta = this.bulk._lastSummaryMeta || {};
    if (!parsed.length) {
      const prev = this._el('#bulk-csv-preview');
      if (prev) {
        prev.innerHTML = (this.bulk._noTypeCount || 0) > 0
          ? `<p class="field-help" role="alert">⚠️ ${escapeHtml(t('bulkNoTypeRowsNote', lang))}</p>`
          : '';
      }
      const imp = this._el('#btn-import-csv');
      if (imp) imp.hidden = true;
      this._syncImportBar();
      return;
    }
    const override = this.bulk.overrideTarget || 'auto';
    const okList = parsed.filter((p) => p.ok);

    const isMixedCsv = (meta.csvExplicitWant || 0) > 0 && (meta.csvExplicitOffer || 0) > 0;
    const isMismatchCsv =
      !isMixedCsv &&
      ((override === 'want' && (meta.csvExplicitOffer || 0) > 0) ||
        (override === 'offer' && (meta.csvExplicitWant || 0) > 0));
    const showMismatchBanner =
      okList.length > 0 && override !== 'auto' && !this.bulk.mismatchDismissed && (isMixedCsv || isMismatchCsv);

    let mismatchBannerHtml = '';
    if (showMismatchBanner) {
      const currentLabel = t(override === 'want' ? 'tabWant' : 'tabOffer', lang);
      const csvLabel = t((meta.csvExplicitWant || 0) > 0 ? 'tabWant' : 'tabOffer', lang);
      const csvCount = (meta.csvExplicitWant || 0) > 0 ? meta.csvExplicitWant : meta.csvExplicitOffer;
      const descText = isMixedCsv
        ? t('bulkCsvMixedDesc', lang, { want: meta.csvExplicitWant, offer: meta.csvExplicitOffer })
        : t('bulkCsvMismatchDesc', lang, { current: currentLabel, csv: csvLabel, count: csvCount });
      const btnCsvText = isMixedCsv
        ? t('btnBulkUseCsvSplit', lang)
        : t('btnBulkUseCsvTarget', lang, { csv: csvLabel });
      const btnKeepText = t('btnBulkKeepCurrentTarget', lang, { current: currentLabel });
      mismatchBannerHtml = `
        <div class="bulk-mismatch-banner" role="alert">
          <div class="bulk-mismatch-title">⚠️ ${escapeHtml(t('bulkCsvMismatchTitle', lang))}</div>
          <p class="bulk-mismatch-desc">${escapeHtml(descText)}</p>
          <div class="bulk-mismatch-actions">
            <button class="btn btn-primary btn-xs" type="button" data-bulk-resolve="auto">${escapeHtml(btnCsvText)}</button>
            <button class="btn btn-secondary btn-xs" type="button" data-bulk-resolve="keep">${escapeHtml(btnKeepText)}</button>
          </div>
        </div>
      `;
    }

    const hasRoUrlForBulk = Boolean(resolveCatalogBaseUrl(this.store.getState().prefs));
    const unmatchedBtnHtml = (meta.unmatchedAssetNeedCount || 0) > 0
      ? `
        <div class="ro-unmatched-bar">
          <span class="ro-unmatched-text">⚠️ ${escapeHtml(t('roUnmatchedHint', lang, { count: meta.unmatchedAssetNeedCount }))}</span>
          <div class="ro-unmatched-actions">
            ${hasRoUrlForBulk ? `<button class="btn btn-secondary btn-xs ro-inline-refresh-btn" type="button" data-ro-refresh-unmatched="1">${escapeHtml(t('btnRefreshAssetsInline', lang))}</button>` : ''}
            <button class="btn btn-secondary btn-xs" type="button" data-ro-attach-unmatched="1">${escapeHtml(t('btnRoAttachUnmatched', lang))}</button>
          </div>
        </div>
      `
      : '';

    const catalogNotLoaded =
      this.store.getState().prefs?.roCatalogEnabled !== true;

    // Rows that need a check: server-reading uncertainty notes matched
    // by Pokémon name / dex number, unreadable rows, and rows with
    // unchosen costume/background candidates.
    const uncertainNotes = this.bulk.uncertainNotes || [];
    const noteText = uncertainNotes.join('\n').toLowerCase();
    const rowNeedsCheck = (row) => {
      if (row.excludedMythical) return false;
      if (!row.ok) return true;
      if (row.roCostumeStatus === 'ambiguous' || row.roBgStatus === 'ambiguous') return true;
      if (!noteText) return false;
      if (noteText.includes(`#${row.data.dex}`)) return true;
      return Object.values(row.data.name || {})
        .filter((n) => n && String(n).length >= 2)
        .some((n) => noteText.includes(String(n).toLowerCase()));
    };
    const needsCheckCount = parsed.filter(rowNeedsCheck).length;
    const uncertainBarHtml = needsCheckCount > 0
      ? `<button class="btn btn-secondary btn-sm bulk-uncertain-jump" type="button" data-uncertain-jump="1">${escapeHtml(t('bulkUncertainJump', lang, { n: needsCheckCount }))}</button>`
      : '';
    const uncertainNotesHtml = uncertainNotes.length
      ? `<details class="bulk-uncertain-notes"><summary>${escapeHtml(t('bulkUncertainNotesTitle', lang))}</summary><ul>${uncertainNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul></details>`
      : '';

    // One button, no guidance text: the silhouettes in the rows below
    // plus this single action. Pressing it turns on both Pokémon
    // image display and the costume/background catalog (the two
    // Settings toggles are linked the same way). Shown while either
    // is off, and while loading after the press.
    // Shown regardless of costume/background candidates: rows are
    // silhouettes while images are off, so the way to turn images on
    // must be on this screen too (proto.25).
    const showImagesBar =
      (shouldUseSilhouette() || catalogNotLoaded || this.bulk.csvCatalogLoading);
    const imagesGuideBarHtml = showImagesBar
      ? `
        <div class="guest-ro-load-bar preview-images-bar">
          <button class="btn btn-secondary btn-xs guest-ro-load-btn preview-images-btn" type="button" data-preview-show-images="1" ${this.bulk.csvCatalogLoading ? 'disabled' : ''}>${escapeHtml(t(this.bulk.csvCatalogLoading ? 'catalogLoadLoading' : 'btnPreviewShowImages', lang))}</button>
        </div>
      `
      : '';

    const previewEl = this._el('#bulk-csv-preview');
    const prevCsvListScroll = previewEl?.querySelector('.csv-preview-list')?.scrollTop || 0;
    const bulkSheetEl = this._el('#modal-bulk .modal-sheet');
    const prevBulkSheetScroll = bulkSheetEl ? bulkSheetEl.scrollTop : 0;
    previewEl.innerHTML = `
      ${mismatchBannerHtml}
      <div class="mono-badge" style="margin-bottom:8px;display:inline-block;">
        ${escapeHtml(t('bulkPreviewSummaryV2', lang, { ok: okList.length, dup: meta.dupCount || 0, myth: meta.mythCount || 0, err: meta.errCount || 0 }))}${meta.matchedImgCount > 0 ? ` · 🖼️ ${meta.matchedImgCount}/${okList.length}${meta.mergedImgCount > 0 ? ` (→${meta.matchedImgCount - meta.mergedImgCount})` : ''}` : ''}${meta.matchedBgCount > 0 ? ` · 🏞️ ${meta.matchedBgCount}` : ''}${meta.roMatchedCount > 0 ? ` · ☁️ ${meta.roMatchedCount}` : ''}${meta.roAmbiguousCount > 0 ? ` · ⚠️ ${meta.roAmbiguousCount}` : ''}
      </div>
      ${(this.bulk._noTypeCount || 0) > 0 ? `<p class="field-help" role="alert" style="margin:0 0 8px;">⚠️ ${escapeHtml(t('bulkNoTypeRowsNote', lang))}</p>` : ''}
      ${uncertainBarHtml}
      ${uncertainNotesHtml}
      <p class="field-help" style="margin:0 0 8px;">${escapeHtml(t('previewCheckNote', lang))}</p>
      ${unmatchedBtnHtml}
      ${imagesGuideBarHtml}
      <div class="csv-preview-list">
        ${parsed
          .map((row) => {
            if (row.excludedMythical) {
              return `<div class="csv-row is-excluded">🚫 ${escapeHtml(t('csvTagMythicalExcluded', lang))} — <strong>${escapeHtml(row.name)}</strong> <span class="mono">#${row.dex}</span></div>`;
            }
            if (!row.ok) {
              return `<div class="csv-row is-error is-needs-check"><span class="bulk-uncertain-badge">${escapeHtml(t('bulkUncertainBadge', lang))}</span> ✕ ${escapeHtml(row.reason)} — <code>${escapeHtml(row.raw)}</code></div>`;
            }
            const d = row.data;
            const tags = [
              d.shiny ? '✨' : '',
              d.bg === 'location' ? '🗺️' : d.bg === 'special' ? '🎆' : '',
              d.gmax ? '👑' : '',
              d.move ? '⚔️' : ''
            ].join('');

            const roCThumbKey = row.roCostumeItem ? resolveItemAssetKeys(row.roCostumeItem, d.shiny).thumbKey : '';
            const roBThumbKey = row.roBgItem ? resolveItemAssetKeys(row.roBgItem, false).thumbKey : '';
            const costumeSrc = d._bulkImageDataUrl || (!shouldUseSilhouette() && roCThumbKey ? this.bulk.roThumbMap[roCThumbKey] || '' : '');
            const bgSrc = d._bulkBgImageDataUrl || (!shouldUseSilhouette() && roBThumbKey ? this.bulk.roThumbMap[roBThumbKey] || '' : '');
            // Base thumbnail for every row: getArtworkUrl returns the
            // silhouette while images are off and the artwork once the
            // user opts in. Previously rows only had costume/background
            // thumbs, so neither silhouette nor artwork ever appeared.
            const baseSrc = getArtworkUrl(d.dex, d.shiny, { form: d.form, gmax: d.gmax, gender: d.gender });
            const mainSrc = costumeSrc || baseSrc;

            const roBadges = [];
            if (row.roCostumeItem) {
              const cKeys = resolveItemAssetKeys(row.roCostumeItem, d.shiny);
              const cIcon = d.shiny && cKeys.isShinyAsset ? '☁️✨' : '☁️';
              roBadges.push(`<button class="ro-match-pill" type="button" data-ro-clear="${row.rowKey}:costume" title="${escapeHtml(t('roTapToUnlink', lang))}">${cIcon} ${escapeHtml(row.roCostumeItem.label)} ✕</button>`);
              if (d.shiny && cKeys.usedNormalFallback) {
                roBadges.push(`<span class="ro-unmatched-pill is-shiny-warn">${escapeHtml(t('roShinyMissingWarn', lang))}</span>`);
              }
            }
            if (row.roBgItem) {
              roBadges.push(`<button class="ro-match-pill is-bg" type="button" data-ro-clear="${row.rowKey}:bg" title="${escapeHtml(t('roTapToUnlink', lang))}">☁️🏞️ ${escapeHtml(row.roBgItem.label)} ✕</button>`);
            }
            if (row.needsCostumeAsset || row.needsBgAsset) {
              roBadges.push(`<span class="ro-unmatched-pill">${escapeHtml(t('roBadgeUnmatched', lang))}</span>`);
            }

            const formatCandSub = (cand) => {
              const lblLow = String(cand.label || '').trim().toLowerCase();
              const raw = Array.isArray(cand.aliases) ? cand.aliases : [];
              const uniq = [];
              const seen = new Set([lblLow]);
              for (const a of raw) {
                const s = String(a || '').trim();
                if (!s) continue;
                const low = s.toLowerCase();
                if (seen.has(low) || /^(female|male|メス|オス|♀|♂|ハート尻尾)$/i.test(s)) continue;
                seen.add(low);
                uniq.push(s);
              }
              // Prioritize Japanese/CJK hints first, then concise English
              const jaFirst = uniq.filter((s) => /[^\x00-\x7F]/.test(s));
              const asciiRest = uniq.filter((s) => !/[^\x00-\x7F]/.test(s));
              return [...jaFirst, ...asciiRest].slice(0, 3).join(' / ');
            };



            const ambBlocks = [];
            const browseCostumeOpen = this.bulk.roBrowseRow?.rowKey === row.rowKey && this.bulk.roBrowseRow?.kind === 'costume';
            if ((row.roCostumeStatus === 'ambiguous' && row.roCostumeCandidates?.length) || browseCostumeOpen) {
              const cards = (row.roCostumeCandidates || []).map((cand) => {
                const ck = resolveItemAssetKeys(cand, d.shiny);
                const ts = !shouldUseSilhouette() && ck.thumbKey ? this.bulk.roThumbMap[ck.thumbKey] || '' : '';
                const shTag = d.shiny ? (ck.isShinyAsset ? '✨ ' : `(${t('roNormalFallbackTag', lang)}) `) : '';
                const sub = formatCandSub(cand);
                const candSrc = ts || (shouldUseSilhouette() ? getArtworkUrl(d.dex, false) : '');
                return `<button class="ro-cand-card" type="button" data-ro-pick="${row.rowKey}:costume:${escapeHtml(cand.id)}">${candSrc ? `<img class="ro-cand-img" src="${escapeHtml(candSrc)}" alt="" decoding="async"${ts ? '' : ` onerror="window.__pokeImgFallback(this, ${Number(d.dex) || 0});"`}>` : '<span class="ro-cand-img is-empty">🎭</span>'}<span class="ro-cand-meta"><span class="ro-cand-title">${escapeHtml(shTag + cand.label)}</span>${sub ? `<span class="ro-cand-sub">${escapeHtml(sub)}</span>` : ''}</span></button>`;
              }).join('');
              ambBlocks.push(`
                <div class="ro-amb-row">
                  <span class="ro-amb-label">⚠️ ${escapeHtml(t('roCandidatePickCostume', lang, { count: (row.roCostumeCandidates || []).length }))}</span>
                  ${cards ? `<div class="ro-cand-grid">${cards}</div>` : ''}
                  <div class="ro-amb-actions">
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-browse="${row.rowKey}:costume">${escapeHtml(t('btnRoBrowseCatalog', lang))}</button>
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-clear="${row.rowKey}:costume">${escapeHtml(t('btnRoClearNone', lang))}</button>
                  </div>
                  
                </div>
              `);
            } else if (row.needsCostumeAsset && row.roCostumeStatus === 'none' && resolveCatalogManifestBaseUrl(this.store.getState().prefs)) {
              ambBlocks.push(`
                <div class="ro-amb-row is-soft">
                  <div class="ro-amb-actions">
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-browse="${row.rowKey}:costume">${escapeHtml(t('btnRoBrowseCostume', lang))}</button>
                  </div>
                </div>
              `);
            }

            const browseBgOpen = this.bulk.roBrowseRow?.rowKey === row.rowKey && this.bulk.roBrowseRow?.kind === 'bg';
            if ((row.roBgStatus === 'ambiguous' && row.roBgCandidates?.length) || browseBgOpen) {
              const cards = (row.roBgCandidates || []).map((cand) => {
                const tk = resolveItemAssetKeys(cand, false).thumbKey;
                const ts = !shouldUseSilhouette() && tk ? this.bulk.roThumbMap[tk] || '' : '';
                const sub = formatCandSub(cand);
                return `<button class="ro-cand-card is-bg-card" type="button" data-ro-pick="${row.rowKey}:bg:${escapeHtml(cand.id)}">${ts ? `<img class="ro-cand-img is-bg" src="${escapeHtml(ts)}" alt="" decoding="async">` : '<span class="ro-cand-img is-empty">🖼️</span>'}<span class="ro-cand-meta"><span class="ro-cand-title">${escapeHtml(cand.label)}</span>${sub ? `<span class="ro-cand-sub">${escapeHtml(sub)}</span>` : ''}</span></button>`;
              }).join('');
              ambBlocks.push(`
                <div class="ro-amb-row">
                  <span class="ro-amb-label">⚠️ ${escapeHtml(t('roCandidatePickBg', lang, { count: (row.roBgCandidates || []).length }))}</span>
                  ${cards ? `<div class="ro-cand-grid">${cards}</div>` : ''}
                  <div class="ro-amb-actions">
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-browse="${row.rowKey}:bg">${escapeHtml(t('btnRoBrowseCatalog', lang))}</button>
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-clear="${row.rowKey}:bg">${escapeHtml(t('btnRoClearNone', lang))}</button>
                  </div>
                  
                </div>
              `);
            } else if (row.needsBgAsset && row.roBgStatus === 'none' && resolveCatalogManifestBaseUrl(this.store.getState().prefs)) {
              ambBlocks.push(`
                <div class="ro-amb-row is-soft">
                  <div class="ro-amb-actions">
                    <button class="btn btn-secondary btn-xs" type="button" data-ro-browse="${row.rowKey}:bg">${escapeHtml(t('btnRoBrowseBg', lang))}</button>
                  </div>
                </div>
              `);
            }

            const needsCheck = rowNeedsCheck(row);
            return `
              <div class="csv-row is-ok${ambBlocks.length ? ' has-ro-amb' : ''}${needsCheck ? ' is-needs-check' : ''}">
                <div class="csv-row-main">
                  ${needsCheck ? `<span class="bulk-uncertain-badge">${escapeHtml(t('bulkUncertainBadge', lang))}</span>` : ''}
                  ${bgSrc ? `<img class="csv-row-thumb is-bg-thumb" src="${escapeHtml(bgSrc)}" alt="" decoding="async">` : ''}
                  ${mainSrc ? `<img class="csv-row-thumb" src="${escapeHtml(mainSrc)}" alt="" decoding="async"${mainSrc === baseSrc ? ` onerror="window.__pokeImgFallback(this, ${Number(d.dex) || 0});"` : ''}><span class="sprite-fallback mono" hidden>#${d.dex}</span>` : ''}
                  <span class="mono-pill">${escapeHtml(t(row.type === 'want' ? 'tabWant' : 'tabOffer', lang))}</span>
                  ${row.willMerge ? `<span class="mono-pill mono-pill-merge">${escapeHtml(t('csvTagMerged', lang))}</span>` : ''}
                  <strong>${escapeHtml(d.name[lang] || d.name.en)}</strong>
                  <span class="mono">#${d.dex}</span>
                  <span>${escapeHtml(resolveDisplayForm(d, lang))}</span>
                  <span>${tags}</span>
                  ${row.type === 'offer' ? `<span class="mono">×${d.qty}</span>` : ''}
                  <span>${escapeHtml(d.note)}</span>
                  ${roBadges.join('')}
                </div>
                ${ambBlocks.join('')}
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    previewEl.querySelector('[data-uncertain-jump]')?.addEventListener('click', () => {
      const rows = [...previewEl.querySelectorAll('.csv-row.is-needs-check')];
      if (!rows.length) return;
      this.bulk._uncertainCursor = ((this.bulk._uncertainCursor ?? -1) + 1) % rows.length;
      const target = rows[this.bulk._uncertainCursor];
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('is-check-flash');
      void target.offsetWidth;
      target.classList.add('is-check-flash');
      setTimeout(() => target.classList.remove('is-check-flash'), 2600);
    });

    previewEl.querySelectorAll('[data-bulk-resolve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.bulkResolve;
        this.bulk.mismatchDismissed = true;
        if (action === 'auto') {
          this.bulk.overrideTarget = 'auto';
          this._renderBulkModal();
        }
        this._parseAndPreviewCsv();
      });
    });

    previewEl.querySelectorAll('[data-ro-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [rkStr, kind, id] = String(btn.dataset.roPick || '').split(':');
        const rk = Number(rkStr);
        if (!this.bulk.roSelections[rk]) this.bulk.roSelections[rk] = {};
        if (kind === 'costume') this.bulk.roSelections[rk].costumeId = id;
        else if (kind === 'bg') this.bulk.roSelections[rk].bgId = id;
        if (this.bulk.roBrowseRow?.rowKey === rk && this.bulk.roBrowseRow?.kind === kind) {
          this.bulk.roBrowseRow = null;
        }
        this._parseAndPreviewCsv();
      });
    });

    previewEl.querySelectorAll('[data-ro-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [rkStr, kind] = String(btn.dataset.roClear || '').split(':');
        const rk = Number(rkStr);
        if (!this.bulk.roSelections[rk]) this.bulk.roSelections[rk] = {};
        if (kind === 'costume') this.bulk.roSelections[rk].costumeId = '__none__';
        else if (kind === 'bg') this.bulk.roSelections[rk].bgId = '__none__';
        if (this.bulk.roBrowseRow?.rowKey === rk && this.bulk.roBrowseRow?.kind === kind) {
          this.bulk.roBrowseRow = null;
        }
        this._parseAndPreviewCsv();
      });
    });

    previewEl.querySelectorAll('[data-ro-browse]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [rkStr, kind] = String(btn.dataset.roBrowse || '').split(':');
        const rk = Number(rkStr);
        this.bulk.roBrowseRow = { rowKey: rk, kind, query: '' };
        this._renderBulkRoBrowsePortal();
      });
    });

    this._renderBulkRoBrowsePortal();

    previewEl.querySelector('[data-preview-show-images]')?.addEventListener('click', () => {
      this._showPreviewImages();
    });

    previewEl.querySelectorAll('[data-ro-refresh-unmatched]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._manualRefreshCatalog({ triggerBtn: btn, reparseCsv: true });
      });
    });

    previewEl.querySelectorAll('[data-ro-attach-unmatched]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = this._el('#input-bulk-images');
        if (inp) {
          inp.value = '';
          inp.click();
        }
      });
    });

    const nextCsvListEl = previewEl?.querySelector('.csv-preview-list');
    if (nextCsvListEl && prevCsvListScroll > 0) {
      nextCsvListEl.scrollTop = prevCsvListScroll;
    }
    if (bulkSheetEl && prevBulkSheetScroll > 0) {
      bulkSheetEl.scrollTop = prevBulkSheetScroll;
    }

      const importBtn = this._el('#btn-import-csv');
    importBtn.hidden = okList.length === 0;
    importBtn.textContent = t('btnImportRows', lang, { count: okList.length });
    this._syncImportBar();
    if (this.bulk._scrollToPreviewPending && parsed.length) {
      this.bulk._scrollToPreviewPending = false;
      // Scroll only now that the preview is rendered; scrolling earlier
      // is undone by the scroll-position restore above / async parsing.
      const target = this._el('#bulk-import-row-top') || previewEl;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }));
    }
    const nb = this._el('#bulk-ai-next-banner');
    if (nb) nb.hidden = !(this.bulk.aiPromptCopied && okList.length === 0);
  }
  _renderRapidGrid() {
    const lang = this.lang;
    const q = this._el('#input-rapid-search').value;
    const hasQuery = Boolean(q.trim());
    this._renderRegionChips('#rapid-region-chips', this.bulk.rapidRegion, 'data-rapid-region', lang, hasQuery);

    const allHits = hasQuery
      ? this.pokedex.search(q, lang, 40)
      : this.pokedex.getByRegion(this.bulk.rapidRegion);
    const isAllMode = !hasQuery && this.bulk.rapidRegion === 'all';
    const visibleHits = isAllMode ? allHits.slice(0, this.bulk.rapidRegionLimit) : allHits;
    const remCount = Math.max(0, allHits.length - visibleHits.length);

    if (hasQuery) {
      this._el('#rapid-list-label').textContent = t('bulkSearchLabel', lang);
    } else if (this.bulk.rapidRegion === 'popular') {
      this._el('#rapid-list-label').textContent = t('bulkPopularLabel', lang);
    } else {
      const reg = this.pokedex.getAvailableRegions().find((r) => r.id === this.bulk.rapidRegion);
      const regName = reg ? t(reg.i18nKey, lang) : '';
      this._el('#rapid-list-label').textContent = isAllMode
        ? `${regName} (${visibleHits.length}/${allHits.length})`
        : `${regName} (${allHits.length})`;
    }

    const moreBtnHtml = remCount > 0
      ? `<button class="btn btn-secondary btn-sm btn-show-more-grid" data-rapid-show-more="1" type="button">${escapeHtml(t('btnShowMore', lang, { rem: remCount }))}</button>`
      : '';

    const shinyOn = this._el('#chk-rapid-shiny').checked;
    this._el('#rapid-tap-grid').innerHTML = visibleHits
      .map((entry) => {
        const untradable = this.pokedex.isUntradableMythical(entry.dex);
        const queuedCount = untradable
          ? 0
          : this.bulk.rapidQueue.filter(
              (qItem) => qItem.dex === entry.dex && qItem.shiny === shinyOn
            ).length;
        return `
          <div class="rapid-tile ${queuedCount ? 'has-count' : ''} ${untradable ? 'is-disabled' : ''}"
               data-rapid-dex="${entry.dex}" role="button" tabindex="${untradable ? -1 : 0}" aria-disabled="${untradable}">
            ${!untradable && queuedCount > 0 ? `<button class="rapid-dec-btn" type="button" data-rapid-dec="${entry.dex}" aria-label="-1">−</button>` : ''}
            ${untradable ? `<span class="rapid-badge">🚫</span>` : queuedCount ? `<span class="rapid-badge mono">+${queuedCount}</span>` : ''}
            <img class="poke-sprite-sm" src="${escapeHtml(getArtworkUrl(entry.dex, shinyOn))}" alt="" loading="lazy"
                 onerror="window.__pokeImgFallback(this, ${entry.dex});" decoding="async">
            <span class="sprite-fallback mono" hidden>#${entry.dex}</span>
            <span class="rapid-tile-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
          </div>
        `;
      })
      .join('') + moreBtnHtml;
  }

  _renderRapidQueueBar() {
    const lang = this.lang;
    const count = this.bulk.rapidQueue.length;
    const btn = this._el('#btn-commit-queue');
    btn.disabled = count === 0;
    btn.textContent = t('btnCommitQueue', lang, { count });
  }

  // -------------------- Voice Search --------------------
  _startVoiceSearch(targetInputEl, onText) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.showToast(t('toastVoiceNotSupported', this.lang));
      return;
    }
    const rec = new SR();
    rec.lang = getSpeechLocale(this.lang);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.showToast(t('toastVoiceListening', this.lang));

    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (targetInputEl) targetInputEl.value = transcript;
      onText(transcript);
    };
    rec.onerror = () => {};
    rec.start();
  }

  // -------------------- Event Wiring --------------------
  _bindEvents() {
    this._bindPickerScrollGuards();
    this._el('#btn-enable-ro-catalog-inline')?.addEventListener('click', () => {
      // Catalog ON also forces Pokémon image display ON (store).
      this.store.setRoCatalogEnabled(true);
      const tgl = this._el('#toggle-ro-catalog');
      if (tgl) tgl.checked = true;
      const imgTgl = this._el('#toggle-pokemon-images');
      if (imgTgl) imgTgl.checked = true;
      const box = this._el('#ro-catalog-settings-box');
      if (box) box.hidden = false;
      this.showToast(t('toastRoCatalogEnabled', this.lang));
      const ed = this.editor;
      this._resetPickerAutoScrollState({
        costume: Boolean(ed?.mode === 'edit' && ed.roCostume?.roCostumeId && !ed.customImageId && !ed.pendingCustomImage && !ed.roCostumeQuery),
        bg: Boolean(ed?.mode === 'edit' && ed.bg !== 'none' && ed.roBg?.roBgId && !ed.bgImageId && !ed.pendingBgImage && !ed.roBgQuery)
      });
      this._syncManifestAndRefreshEditor();
      this._renderAddModal();
      this.renderLists();
    });

    document.querySelectorAll('.host-show-images-btn').forEach((btn) => {
      btn.addEventListener('click', () => this._showHostImages());
    });
    this._el('#btn-add-want').addEventListener('click', () => this.openAddModal('want'));
    this._el('#btn-add-offer').addEventListener('click', () => this.openAddModal('offer'));
    this._el('#btn-bulk-want').addEventListener('click', () => this.openBulkModal('want'));
    this._el('#btn-bulk-offer').addEventListener('click', () => this.openBulkModal('offer'));

    // Always-visible search, clear & sort controls for Want / Offer
    ['want', 'offer'].forEach((type) => {
      const bar = this._el(`#filter-bar-${type}`);
      const input = bar.querySelector('.filter-search-input');
      const clearBtn = bar.querySelector('.btn-clear-search');
      const sortSel = this._el(`#sort-select-${type}`);

      const updateSearch = (val) => {
        this.filters[type].q = val;
        clearBtn.hidden = !val;
        this._renderCardGrid(
          `#list-host-${type}`,
          this.store.getState()[type === 'want' ? 'wants' : 'offers'],
          type,
          this.lang
        );
      };

      input.addEventListener('input', (e) => updateSearch(e.target.value));
      clearBtn.addEventListener('click', () => {
        input.value = '';
        updateSearch('');
      });
      bar.querySelectorAll('.btn-view-toggle').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.store.setViewMode('host', btn.dataset.viewMode);
          this.renderLists();
        });
      });
      this._el(`#sort-dir-${type}`)?.addEventListener('click', () => {
        const cur = (type === 'want' ? this.store.getState().prefs.sortDirWant : this.store.getState().prefs.sortDirOffer) === 'desc' ? 'desc' : 'asc';
        this.store.setSortDir(type, cur === 'desc' ? 'asc' : 'desc');
        this.renderLists();
      });
      sortSel.addEventListener('change', (e) => {
        this.store.setSort(type, e.target.value);
        this._renderCardGrid(
          `#list-host-${type}`,
          this.store.getState()[type === 'want' ? 'wants' : 'offers'],
          type,
          this.lang
        );
      });
    });

    this._el('#host-shell').addEventListener('click', (e) => {
      const emptyAdd = e.target.closest('[data-empty-add]');
      if (emptyAdd) {
        this.openAddModal(emptyAdd.dataset.emptyAdd);
        return;
      }
      const emptyBulk = e.target.closest('[data-empty-bulk]');
      if (emptyBulk) {
        this.openBulkModal(emptyBulk.dataset.emptyBulk);
        return;
      }
      const emptyRapid = e.target.closest('[data-empty-rapid]');
      if (emptyRapid) {
        this.openBulkModal(emptyRapid.dataset.emptyRapid, 'rapid');
        return;
      }
      const filterChip = e.target.closest('[data-filter-tag]');
      if (filterChip) {
        const type = filterChip.dataset.filterType;
        const tag = filterChip.dataset.filterTag;
        const set = this.filters[type].tags;
        if (tag === 'all') {
          set.clear();
        } else if (set.has(tag)) {
          set.delete(tag);
        } else {
          set.add(tag);
        }
        this.renderLists();
        return;
      }
      const editTarget = e.target.closest('[data-edit-type]');
      if (editTarget) {
        this.openEditModal(editTarget.dataset.editType, editTarget.dataset.id);
      }
    });

    // Add/Edit Modal Events
    this._el('#btn-open-single-ai-zip')?.addEventListener('click', () => this._openSingleAiZipModal());
    this._el('#btn-close-single-ai-zip')?.addEventListener('click', () => {
      this._el('#modal-single-ai-zip').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-single-ai-zip-copy')?.addEventListener('click', () => this._copySingleAiPrompt());
    this._el('#btn-single-ai-zip-pick')?.addEventListener('click', () => {
      const inp = this._el('#input-single-ai-zip');
      if (inp) { inp.value = ''; inp.click(); }
    });
    this._el('#input-single-ai-zip')?.addEventListener('change', (e) => {
      const f = (e.target.files || [])[0];
      if (f) this._handleSingleAiZipFile(f);
    });
    this._el('#btn-single-ai-zip-register')?.addEventListener('click', () => this._registerSingleAiZip());
    this._el('#btn-close-add').addEventListener('click', () => {
      this._resetPickerAutoScrollState({ costume: false, bg: false });
      this._el('#modal-add').hidden = true;
      this.syncModalLock();
    });
    this._el('#add-quick-specials').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-quick-dex]');
      if (btn) this._selectDexInEditor(btn.dataset.quickDex);
    });
    this._el('#input-add-search').addEventListener('input', () => this._renderAddSearchResults());
    this._el('#btn-voice-add').addEventListener('click', () => {
      this._startVoiceSearch(this._el('#input-add-search'), () => this._renderAddSearchResults());
    });

    this._el('#add-region-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-add-region]');
      if (!btn) return;
      this.editor.region = btn.dataset.addRegion;
      this.editor.regionLimit = 120;
      this._el('#input-add-search').value = '';
      this._renderAddSearchResults();
      const listEl = this._el('#add-search-results');
      if (listEl) listEl.scrollTop = 0;
    });

    this._el('#add-search-results').addEventListener('click', (e) => {
      if (e.target.closest('[data-add-show-more]')) {
        this.editor.regionLimit += 120;
        this._renderAddSearchResults();
        return;
      }
      const btn = e.target.closest('[data-pick-dex]');
      if (btn) this._selectDexInEditor(btn.dataset.pickDex);
    });

    this._el('#add-base-forms').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-base-form]');
      if (!btn) return;
      this._markPickerUserInteracted('costume');
      this.editor.form = btn.dataset.baseForm;
      if (this.editor.form !== 'costume') {
        this.editor.roCostume = null;
      }
      this._renderAddModal();
    });

    this._el('#add-special-picker-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-special-code]');
      if (!btn) return;
      this._markPickerUserInteracted('costume');
      const code = btn.dataset.specialCode;
      const picker = getSpecialPickerForDex(this.editor.selectedDex);
      if (picker?.multi && this.editor.mode === 'add') {
        if (this.editor.unownSelected.has(code)) {
          if (this.editor.unownSelected.size > 1) this.editor.unownSelected.delete(code);
        } else {
          this.editor.unownSelected.add(code);
        }
      } else if (picker?.multi) {
        this.editor.unownSelected = new Set([code]);
      } else {
        this.editor.form = code;
        if (code !== 'costume') {
          this.editor.roCostume = null;
        }
      }
      this._renderAddModal();
    });

    this._el('#input-custom-form').addEventListener('input', (e) => {
      this.editor.customForm = e.target.value;
    });
    this._el('#input-add-note')?.addEventListener('input', (e) => {
      this.editor.note = e.target.value;
    });
    this._el('#btn-add-refresh-costumes')?.addEventListener('click', (e) => {
      this._manualRefreshCatalog({ triggerBtn: e.currentTarget });
    });
    this._el('#btn-add-refresh-costumes-empty')?.addEventListener('click', (e) => {
      this._manualRefreshCatalog({ triggerBtn: e.currentTarget });
    });
    this._el('#btn-add-refresh-bgs')?.addEventListener('click', (e) => {
      this._manualRefreshCatalog({ triggerBtn: e.currentTarget });
    });

    this._el('#toggle-shiny').addEventListener('click', () => {
      this._markPickerUserInteracted('costume');
      this.editor.shiny = !this.editor.shiny;
      if (!this.editor.shiny) {
        this.editor.shinyOnlyCostumes = false;
      }
      // Spec 4.2: Auto-follow selected costume when toggling Shiny ON/OFF (paired by dex + Label)
      if (this.editor.roCostume?.roCostumeId || (this.editor.form === 'costume' && this.editor.customForm)) {
        const m = getCachedManifest();
        const resolved = resolveCostumeVariantForShiny(m, {
          dex: this.editor.selectedDex,
          currentItemId: this.editor.roCostume?.roCostumeId || '',
          currentLabel: this.editor.roCostume?.label || this.editor.customForm || '',
          shiny: this.editor.shiny
        });
        if (resolved && !resolved.missingForMode && resolved.item) {
          this.editor.roCostume = {
            roCostumeId: resolved.item.id,
            roCostumeThumbKey: resolved.keys.thumbKey,
            roCostumeStdKey: resolved.keys.stdKey,
            roCostumeVer: resolved.keys.v,
            label: resolved.label || '',
            usedNormalFallback: Boolean(resolved.keys.usedNormalFallback)
          };
        } else if (resolved?.missingForMode) {
          // Shiny-only image cannot be used for non-shiny; keep form & customForm label intact
          this.editor.roCostume = null;
        }
      }
      this._renderAddModal();
    });

    this._el('#input-add-ro-costume-search')?.addEventListener('input', (e) => {
      if (!this.editor) return;
      this._markPickerUserInteracted('costume');
      this.editor.roCostumeQuery = e.target.value || '';
      this._renderRoCostumePickerOnly();
    });

    this._el('#chk-ro-shiny-only')?.addEventListener('change', (e) => {
      if (!this.editor) return;
      this._markPickerUserInteracted('costume');
      this.editor.shinyOnlyCostumes = Boolean(e.target.checked);
      this._renderRoCostumePickerOnly();
    });
    this._el('#toggle-gmax').addEventListener('click', () => {
      this.editor.gmax = !this.editor.gmax;
      this._renderAddModal();
    });
    this._el('#toggle-move').addEventListener('click', () => {
      this.editor.move = !this.editor.move;
      this._renderAddModal();
    });
    [['none', ''], ['m', 'm'], ['f', 'f']].forEach(([suffix, val]) => {
      this._el(`#gender-${suffix}`)?.addEventListener('click', () => {
        this.editor.gender = val;
        if ((val === 'm' || val === 'f') && this.editor?.roCostume?.roCostumeId && this.editor?.selectedDex) {
          const manifest = getCachedManifest();
          const swapped = resolveCostumeVariantForGender(manifest, {
            dex: this.editor.selectedDex,
            currentItemId: this.editor.roCostume.roCostumeId,
            currentLabel: this.editor.roCostume.label || this.editor.customForm || '',
            shiny: Boolean(this.editor.shiny),
            gender: val
          });
          if (swapped?.item) {
            this.editor.roCostume = {
              roCostumeId: swapped.item.id,
              roCostumeThumbKey: swapped.keys.thumbKey,
              roCostumeStdKey: swapped.keys.stdKey,
              roCostumeVer: swapped.keys.v,
              label: swapped.label || '',
              usedNormalFallback: Boolean(swapped.usedNormalFallback)
            };
            if (this.editor.form === 'costume') {
              this.editor.customForm = String(swapped.label || '').slice(0, 64);
            }
          } else {
            const curItem = Array.isArray(manifest?.items)
              ? manifest.items.find((it) => it && it.id === this.editor.roCostume.roCostumeId)
              : null;
            const checkTarget = curItem || { label: this.editor.roCostume.label || this.editor.customForm || '' };
            const isConflict =
              (val === 'm' && isFemaleCatalogCostume(checkTarget)) ||
              (val === 'f' && isMaleCatalogCostume(checkTarget));
            if (isConflict) {
              this.editor.roCostume = null;
              if (this.editor.form === 'costume' && !this.editor.customImageId && !this.editor.pendingCustomImage) {
                this.editor.form = 'normal';
                this.editor.customForm = '';
              }
              if (this.showToast) {
                this.showToast(t('toastCostumeGenderCleared', this.lang), { duration: 3200 });
              }
            }
          }
        }
        this._renderAddModal();
      });
    });
    ['none', 'location', 'special'].forEach((bgKey) => {
      this._el(`#bg-${bgKey}`).addEventListener('click', () => {
        this._markPickerUserInteracted('bg');
        this.editor.bg = bgKey;
        if (bgKey === 'none') {
          this.editor.bgImageId = '';
          this.editor.pendingBgImage = '';
          this.editor.pendingBgImageLabel = '';
          this.editor.roBg = null;
        }
        this._renderAddModal();
      });
    });
    this._el('#input-add-ro-bg-search')?.addEventListener('input', (e) => {
      if (!this.editor) return;
      this._markPickerUserInteracted('bg');
      this.editor.roBgQuery = e.target.value;
      this._renderRoBgPickerOnly();
    });

    this._el('#btn-qty-minus').addEventListener('click', () => {
      this.editor.qty = Math.max(0, this.editor.qty - 1);
      this._el('#add-qty-val').textContent = String(this.editor.qty);
    });
    this._el('#btn-qty-plus').addEventListener('click', () => {
      this.editor.qty = Math.min(99, this.editor.qty + 1);
      this._el('#add-qty-val').textContent = String(this.editor.qty);
    });

    this._el('#btn-save-add').addEventListener('click', () => this._saveAddModal());
    this._el('#btn-pick-custom-img')?.addEventListener('click', () => {
      const inp = this._el('#input-add-custom-img');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    this._el('#input-add-custom-img')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.editor) return;
      try {
        const dataUrl = await compressCustomImageFile(file, 256);
        this._markPickerUserInteracted('costume');
        this.editor.pendingCustomImage = dataUrl;
        this.editor.pendingCustomImageLabel = extractImageKeyword(file.name);
        this.editor.customImageId = '';
        this.editor.roCostume = null;
        this._renderAddModal();
      } catch (err) {
        console.error('[PokéTrade] custom image error:', err);
      }
    });
    this._el('#btn-clear-custom-img')?.addEventListener('click', () => {
      if (!this.editor) return;
      this._markPickerUserInteracted('costume');
      this.editor.customImageId = '';
      this.editor.pendingCustomImage = '';
      this.editor.pendingCustomImageLabel = '';
      this.editor.roCostume = null;
      this._renderAddModal();
    });
    this._el('#btn-pick-bg-img')?.addEventListener('click', () => {
      const inp = this._el('#input-add-bg-img');
      if (inp) { inp.value = ''; inp.click(); }
    });
    this._el('#input-add-bg-img')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !this.editor) return;
      try {
        const dataUrl = await compressBgImageFile(file, 360);
        this._markPickerUserInteracted('bg');
        this.editor.pendingBgImage = dataUrl;
        this.editor.pendingBgImageLabel = extractImageKeyword(file.name);
        this.editor.bgImageId = '';
        this.editor.roBg = null;
        if (this.editor.bg === 'none') {
          this.editor.bg = 'location';
        }
        this._renderAddModal();
      } catch {
        // ignore invalid image
      }
    });
    this._el('#btn-clear-bg-img')?.addEventListener('click', () => {
      if (!this.editor) return;
      this._markPickerUserInteracted('bg');
      this.editor.bgImageId = '';
      this.editor.pendingBgImage = '';
      this.editor.pendingBgImageLabel = '';
      this.editor.roBg = null;
      this._renderAddModal();
    });

    // Image Zoom Lightbox
    const openImgLightbox = (src, caption = '') => {
      if (!src) return;
      const modal = this._el('#modal-img-lightbox');
      const photo = this._el('#img-lightbox-photo');
      const cap = this._el('#img-lightbox-caption');
      if (!modal || !photo) return;
      photo.src = src;
      if (cap) {
        cap.textContent = caption || '';
        cap.hidden = !caption;
      }
      modal.hidden = false;
      this.syncModalLock();
    };
    const closeImgLightbox = () => {
      const modal = this._el('#modal-img-lightbox');
      if (modal) modal.hidden = true;
      this.syncModalLock();
    };
    this._el('#add-bg-img-preview')?.addEventListener('click', (e) => {
      const img = e.currentTarget;
      if (!img.hidden && img.src) openImgLightbox(img.src, img.dataset.zoomCaption || '');
    });
    this._el('#add-custom-img-preview')?.addEventListener('click', (e) => {
      const img = e.currentTarget;
      if (!img.hidden && img.src) openImgLightbox(img.src, img.dataset.zoomCaption || '');
    });
    this._el('#btn-close-img-lightbox')?.addEventListener('click', closeImgLightbox);
    this._el('#modal-img-lightbox')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget || e.target.id === 'img-lightbox-photo') closeImgLightbox();
    });
    this._el('#btn-delete-item').addEventListener('click', () => {
      if (window.confirm(t('confirmDelete', this.lang))) {
        this.store.deleteItem(this.editor.type, this.editor.editId);
        this._resetPickerAutoScrollState({ costume: false, bg: false });
        this._el('#modal-add').hidden = true;
        this.syncModalLock();
        this.showToast(t('toastDeleted', this.lang));
        this.onStateChanged();
      }
    });

    // Bulk Modal Events
    this._el('#btn-close-bulk').addEventListener('click', () => {
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
    });
    this._el('#btn-next-step-approach')?.addEventListener('click', () => {
      this._el('#btn-approach')?.click();
    });
    this._el('#btn-list-image-rapid')?.addEventListener('click', () => this._openBulkTab('rapid'));
    this._el('#btn-list-image-crop')?.addEventListener('click', () => this._openBulkTab('crop'));
    this._el('#btn-list-image-add-one')?.addEventListener('click', () => {
      this._el('#modal-bulk').hidden = true;
      this.openAddModal(this.bulk.defaultType === 'offer' ? 'offer' : 'want');
    });
    this._el('#btn-next-step-print')?.addEventListener('click', () => {
      this._el('#btn-print-offer')?.click();
    });
    this._el('#btn-next-step-catalog')?.addEventListener('click', () => {
      this._el('#btn-open-catalog')?.click();
    });
    this._el('#btn-next-step-dismiss')?.addEventListener('click', () => {
      this.store.dismissNextStepBanner();
      this._renderNextStepBanner(this.store.getState(), this.lang);
    });

    this._el('#btn-toggle-bulk-guide')?.addEventListener('click', () => {
      const g = this._el('#bulk-mini-guide');
      if (g) g.hidden = !g.hidden;
    });
    this._el('#btn-close-bulk-guide')?.addEventListener('click', () => {
      const g = this._el('#bulk-mini-guide');
      if (g) g.hidden = true;
      this.store.markBulkGuideSeen();
    });

    const resetAiCopyBanner = () => {
      this.bulk.aiPromptCopied = false;
      this.bulk.aiReturnedFromExt = false;
    };
    this._el('#tab-bulk-crop')?.addEventListener('click', () => {
      this.bulk.activeTab = 'crop';
      resetAiCopyBanner();
      this._renderBulkModal();
    });
    this._el('#tab-bulk-csv').addEventListener('click', () => {
      this.bulk.activeTab = 'csv';
      resetAiCopyBanner();
      this._renderBulkModal();
    });
    this._el('#tab-bulk-rapid').addEventListener('click', () => {
      this.bulk.activeTab = 'rapid';
      resetAiCopyBanner();
      this._renderBulkModal();
    });
    this._el('#btn-crop-target-offer')?.addEventListener('click', () => {
      this.bulk.cropTarget = 'offer';
      this._renderCropPanel();
    });
    this._el('#btn-crop-target-want')?.addEventListener('click', () => {
      this.bulk.cropTarget = 'want';
      this._renderCropPanel();
    });
    this._el('#btn-crop-back-step1')?.addEventListener('click', () => {
      this.bulk.cropImg = null;
      this.bulk.cropItems = [];
      this.bulk.cropSelected = new Set();
      this._renderCropPanel();
    });
    this._el('#btn-crop-back-step2')?.addEventListener('click', () => {
      this.bulk.cropItems = [];
      this._renderCropPanel();
    });
    this._el('#btn-crop-pick-screenshot')?.addEventListener('click', () => {
      const inp = this._el('#input-crop-screenshot');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    this._el('#input-crop-screenshot')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          this.bulk.cropImg = img;
          this.bulk.cropItems = [];
          this._autoEstimateCropGrid();
          const cells = this._getCropCells();
          this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
          this._renderCropPanel();
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
    this._el('#range-crop-top')?.addEventListener('input', (e) => {
      this.bulk.cropTopPct = Number(e.target.value) || 0;
      const cells = this._getCropCells();
      this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
      this._renderCropPanel();
    });
    this._el('#range-crop-rowh')?.addEventListener('input', (e) => {
      this.bulk.cropRowHPct = Number(e.target.value) || 18;
      const cells = this._getCropCells();
      this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
      this._renderCropPanel();
    });
    this._el('#crop-grid-canvas')?.addEventListener('click', (e) => {
      const canvas = this._el('#crop-grid-canvas');
      const img = this.bulk.cropImg;
      if (!canvas || !img) return;
      const rect = canvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * (img.naturalWidth || img.width);
      const py = ((e.clientY - rect.top) / rect.height) * (img.naturalHeight || img.height);
      const cells = this._getCropCells();
      for (const cell of cells) {
        if (px >= cell.x && px <= cell.x + cell.w && py >= cell.y && py <= cell.y + cell.h) {
          if (this.bulk.cropSelected.has(cell.idx)) this.bulk.cropSelected.delete(cell.idx);
          else this.bulk.cropSelected.add(cell.idx);
          this._renderCropPanel();
          break;
        }
      }
    });
    this._el('#btn-crop-select-all')?.addEventListener('click', () => {
      const cells = this._getCropCells();
      this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
      this._renderCropPanel();
    });
    this._el('#btn-crop-clear-all')?.addEventListener('click', () => {
      this.bulk.cropSelected = new Set();
      this._renderCropPanel();
    });
    this._el('#btn-crop-grid-3')?.addEventListener('click', () => {
      this.bulk.cropCols = 3;
      this._autoEstimateCropGrid();
      if (this.bulk.cropImg) {
        const cells = this._getCropCells();
        this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
      }
      this._renderCropPanel();
    });
    this._el('#btn-crop-grid-4')?.addEventListener('click', () => {
      this.bulk.cropCols = 4;
      this._autoEstimateCropGrid();
      if (this.bulk.cropImg) {
        const cells = this._getCropCells();
        this.bulk.cropSelected = new Set(cells.map((c) => c.idx));
      }
      this._renderCropPanel();
    });
    this._el('#chk-crop-dedup-img')?.addEventListener('change', (e) => {
      this.bulk.cropDedupImg = Boolean(e.target.checked);
    });
    this._el('#chk-bulk-dedup-img')?.addEventListener('change', (e) => {
      this.bulk.bulkDedupImg = Boolean(e.target.checked);
      if (this._el('#input-bulk-csv')?.value.trim()) {
        this._parseAndPreviewCsv();
      }
    });

    this._el('#btn-crop-extract')?.addEventListener('click', async () => {
      const img = this.bulk.cropImg;
      if (!img) return;
      const cells = this._getCropCells().filter((c) => this.bulk.cropSelected.has(c.idx));
      if (!cells.length) return;
      const defaultDex = this.bulk.cropBatchDex || 25;
      const cols = this.bulk.cropCols === 4 ? 4 : 3;
      const extracted = [];
      for (const cell of cells) {
        const { dataUrl, shiny } = extractCellFromScreenshot(img, cell, cols);
        const fp = await computeDataUrlFingerprint(dataUrl);
        extracted.push({ dex: defaultDex, form: 'costume', shiny, note: '', dataUrl, fp });
      }
      this.bulk.cropItems = extracted;
      this._renderCropPanel();
      const step3 = this._el('#crop-step3-wrap');
      if (step3 && !step3.hidden) {
        setTimeout(() => step3.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    });
    this._el('#input-crop-batch-poke')?.addEventListener('input', (e) => {
      const q = e.target.value.trim();
      const box = this._el('#crop-batch-suggest');
      if (!box) return;
      if (!q) {
        box.hidden = true;
        box.innerHTML = '';
        return;
      }
      const hits = this.pokedex.search(q, this.lang, 8);
      if (!hits.length) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.innerHTML = hits
        .map((en) => `<button class="crop-suggest-btn" type="button" data-dex="${en.dex}">#${en.dex} ${escapeHtml(en.names[this.lang] || en.names.en)}</button>`)
        .join('');
      box.querySelectorAll('[data-dex]').forEach((b) => {
        b.addEventListener('click', () => {
          const d = Number(b.dataset.dex);
          this.bulk.cropBatchDex = d;
          const en = this.pokedex.getByDex(d);
          this._el('#input-crop-batch-poke').value = en ? (en.names[this.lang] || en.names.en) : '';
          box.hidden = true;
        });
      });
    });
    this._el('#btn-crop-batch-apply')?.addEventListener('click', () => {
      const q = this._el('#input-crop-batch-poke')?.value.trim();
      if (q) {
        const resolved = this.pokedex.resolveByNameOrDex(q);
        if (resolved) this.bulk.cropBatchDex = resolved.dex;
      }
      const isCostume = Boolean(this._el('#chk-crop-batch-costume')?.checked);
      const dex = this.bulk.cropBatchDex || 25;
      for (const it of this.bulk.cropItems) {
        it.dex = dex;
        it.form = isCostume ? 'costume' : 'normal';
      }
      this._renderCropExtractedList();
    });
    this._el('#btn-crop-register')?.addEventListener('click', async () => {
      if (!this.bulk.cropItems.length) return;
      const repsByGroup = new Map();
      const entries = this.bulk.cropItems.map((it) => {
        const names = this.pokedex.getNames(it.dex);
        let targetDataUrl = it.dataUrl;
        if (this.bulk.cropDedupImg && it.fp) {
          const gKey = `${it.dex}|${it.shiny ? 1 : 0}`;
          if (!repsByGroup.has(gKey)) repsByGroup.set(gKey, []);
          const reps = repsByGroup.get(gKey);
          const match = reps.find((r) => areFingerprintsSimilar(r.fp, it.fp));
          if (match) {
            targetDataUrl = match.dataUrl;
          } else {
            reps.push({ fp: it.fp, dataUrl: it.dataUrl });
          }
        }
        const cimgId = this.store.addCustomImage(targetDataUrl);
        return {
          type: this.bulk.cropTarget,
          data: {
            dex: it.dex,
            name: names,
            form: it.form,
            formLabel: '',
            shiny: Boolean(it.shiny),
            bg: 'none',
            gmax: false,
            move: false,
            qty: 1,
            note: it.note || '',
            customImageId: cimgId,
            bgImageId: ''
          }
        };
      });
      const res = this.store.addItemsBatch(entries, { mode: 'append' });
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
      this._notifyImportResult(res);
      this.onStateChanged();
    });

    // Append / Replace mode switcher (re-runs preview live if CSV is already entered)
    const setBulkMode = (mode) => {
      this.bulk.importMode = mode;
      this._renderBulkModal();
      if (this._el('#input-bulk-csv').value.trim()) this._parseAndPreviewCsv();
    };
    this._el('#btn-bulk-mode-append').addEventListener('click', () => setBulkMode('append'));
    this._el('#btn-bulk-mode-replace').addEventListener('click', () => setBulkMode('replace'));
    const setBulkOverride = (target) => {
      this.bulk.overrideTarget = target;
      this.bulk.mismatchDismissed = true;
      this._renderBulkModal();
      if (this._el('#input-bulk-csv').value.trim()) this._parseAndPreviewCsv();
    };
    this._el('#btn-bulk-override-auto')?.addEventListener('click', () => setBulkOverride('auto'));
    this._el('#btn-bulk-override-want')?.addEventListener('click', () => setBulkOverride('want'));
    this._el('#btn-bulk-override-offer')?.addEventListener('click', () => setBulkOverride('offer'));

    this._el('#btn-list-image-copy-prompt')?.addEventListener('click', () => this._copyAiCsvPrompt());
    // Image supplement for catalog-unmatched costume/background rows only.
    this._el('#input-bulk-images')?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const loaded = [];
      for (const f of files) {
        if (!(f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name))) continue;
        try {
          const isBgName = /^bg(?:[_\-]|$)/i.test(f.name || '');
          const dataUrl = isBgName ? await compressBgImageFile(f, 360) : await compressCustomImageFile(f, 256);
          const meta = parseImageMeta(f.name, dataUrl);
          meta.fp = await computeDataUrlFingerprint(dataUrl);
          loaded.push(meta);
        } catch {}
      }
      loaded.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
      this.bulk.images = loaded;
      this._renderBulkModal();
      if (this._el('#input-bulk-csv').value.trim()) {
        this._parseAndPreviewCsv();
      }
      if (loaded.length) {
        this.showToast(t('toastBulkImagesLoaded', this.lang, { count: loaded.length }));
      }
    });

    window.addEventListener('poketrade:server-read-result', (e) => {
      // Fired after the server reading fills the textarea; manual
      // edits clear these again in the input handler below.
      this.bulk.uncertainCount = Number(e.detail?.uncertainCount) || 0;
      this.bulk.uncertainNotes = Array.isArray(e.detail?.uncertainNotes) ? e.detail.uncertainNotes : [];
      this.bulk._uncertainCursor = -1;
      this.bulk._scrollToPreviewPending = true;
      if ((this.bulk.csvParsed || []).length) this._renderCsvPreviewHtml();
    });

    this._el('#input-bulk-csv')?.addEventListener('input', () => {
      this._bulkCsvDirty = true;
      this.bulk.uncertainNotes = [];
      this.bulk.uncertainCount = 0;
      this.bulk._scrollToPreviewPending = false;
      this.bulk.mismatchDismissed = false;
      const val = this._el('#input-bulk-csv').value;
      if (val.trim()) {
        this.bulk.aiReturnedFromExt = true;
      }
      this._renderBulkModal();
      // Typing/pasting goes straight to preview without an extra tap;
      // clearing the field clears the preview too.
      clearTimeout(this._bulkCsvAutoTimer);
      if (val.trim()) {
        this._bulkCsvAutoTimer = setTimeout(() => {
          if (this._el('#input-bulk-csv')?.value.trim()) this._parseAndPreviewCsv();
        }, 700);
      } else {
        this.bulk.roParseSeq = (this.bulk.roParseSeq || 0) + 1;
        this.bulk.csvParsed = [];
        this.bulk._lastSummaryMeta = null;
        this.bulk._noTypeCount = 0;
        this.bulk.roSelections = {};
        this.bulk.roBrowseRow = null;
        this._renderBulkRoBrowsePortal();
        this._renderCsvPreviewHtml();
      }
    });
    this._el('#input-bulk-csv')?.addEventListener('paste', () => {
      setTimeout(async () => {
        if (!this._el('#input-bulk-csv')?.value.trim()) return;
        await this._parseAndPreviewCsv();
        // Pasting the AI answer jumps to the preview top so the imported
        // list is visible; typing/editing and target changes do not scroll.
        this._el('#bulk-csv-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 50);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.bulk.aiPromptCopied && !this.bulk.aiReturnedFromExt) {
        const bulkModal = this._el('#modal-bulk');
        if (bulkModal && !bulkModal.hidden && this.bulk.activeTab === 'csv') {
          this.bulk.aiReturnedFromExt = true;
          // Returning from the AI app: highlight only, no scroll/focus,
          // so the user lands back where they left the screen.
          this._renderBulkModal();
        }
      }
    });
    this._el('#btn-paste-bulk-csv')?.addEventListener('click', async () => {
      const ta = this._el('#input-bulk-csv');
      if (!ta) return;
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          throw new Error('no-clipboard');
        }
        const text = await navigator.clipboard.readText();
        if (!text || !text.trim()) {
          this.showToast(t('toastClipboardEmpty', this.lang));
          return;
        }
        ta.value = text;
        ta.blur();
        this.bulk.mismatchDismissed = false;
        this.showToast(t('toastCsvPasted', this.lang));
        await this._parseAndPreviewCsv();
        this._el('#bulk-csv-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      } catch {
        // Fallback: scroll textarea to top of modal and focus
      }
      this.showToast(t('toastClipboardDenied', this.lang));
      ta.scrollIntoView({ behavior: 'smooth', block: 'start' });
      ta.focus();
    });

    this._el('#btn-clear-bulk-csv')?.addEventListener('click', () => {
      const ta = this._el('#input-bulk-csv');
      if (ta) ta.value = '';
      this.bulk.roParseSeq = (this.bulk.roParseSeq || 0) + 1;
      this.bulk.csvParsed = [];
      this.bulk._lastSummaryMeta = null;
      this.bulk._noTypeCount = 0;
      this._bulkCsvDirty = false;
      this.bulk.mismatchDismissed = false;
      this.bulk.roSelections = {};
      this.bulk.roBrowseRow = null;
      this._renderBulkRoBrowsePortal();
      this._renderCsvPreviewHtml();
    });

    this._el('#input-bulk-csv')?.addEventListener('focus', (e) => {
      const el = e.currentTarget;
      setTimeout(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 260);
    });

    this._el('#btn-import-csv-top')?.addEventListener('click', () => {
      this._el('#btn-import-csv')?.click();
    });
    this._el('#btn-import-csv').addEventListener('click', async () => {
        const importBtnEl = this._el('#btn-import-csv');
        if (this._importingCsv) return;
        this._importingCsv = true;
        if (importBtnEl) importBtnEl.disabled = true;
        try {
      // Re-parse the latest input so edits inside the debounce window
      // are what actually gets imported.
      if (this._bulkCsvDirty) {
        clearTimeout(this._bulkCsvAutoTimer);
        await this._parseAndPreviewCsv();
      }
      const valid = this.bulk.csvParsed.filter((r) => r.ok);
        
      if (!valid.length) return;

      const mode = this.bulk.importMode;
      const replaceTargets = mode === 'replace' ? this._getReplaceTargets(valid) : [];
      if (mode === 'replace') {
        const state = this.store.getState();
        const existingCount =
          (replaceTargets.includes('want') ? state.wants.length : 0) +
          (replaceTargets.includes('offer') ? state.offers.length : 0);
        if (existingCount > 0) {
          const targetNames = [];
          if (replaceTargets.includes('want')) targetNames.push(`${t('tabWant', this.lang)} (${state.wants.length})`);
          if (replaceTargets.includes('offer')) targetNames.push(`${t('tabOffer', this.lang)} (${state.offers.length})`);
          const confirmMsg = `[${targetNames.join(' / ')}]\n` + t('bulkReplaceConfirm', this.lang, { count: existingCount });
          if (!window.confirm(confirmMsg)) {
            return;
          }
        }
      }

      // Stage 2 (Save Confirmation): Fetch standard-resolution assets ONLY for confirmed RO-linked items
      const importBtn = this._el('#btn-import-csv');
      const roBaseUrl = this._csvCatalogBaseUrl();
      const stdJobs = new Map();
      for (const r of valid) {
        const d = r.data;
        if (!d._bulkImageDataUrl && d._roCostumeItem) {
          const k = resolveItemAssetKeys(d._roCostumeItem, d.shiny);
          if (k.stdKey && !stdJobs.has(k.stdKey)) stdJobs.set(k.stdKey, k.v);
        }
        if (!d._bulkBgImageDataUrl && d._roBgItem) {
          const k = resolveItemAssetKeys(d._roBgItem, false);
          if (k.stdKey && !stdJobs.has(k.stdKey)) stdJobs.set(k.stdKey, k.v);
        }
      }

      const stdResultMap = new Map();
      let stdFailCount = 0;
      if (roBaseUrl && stdJobs.size > 0) {
        if (importBtn) {
          importBtn.disabled = true;
          importBtn.textContent = t('roFetchingStdProgress', this.lang, { count: stdJobs.size });
        }
        try {
          const resMap = await fetchCatalogAssetsBatch(roBaseUrl, stdJobs);
          for (const stdKey of stdJobs.keys()) {
            const ok = Boolean(resMap.get(stdKey)?.ok);
            stdResultMap.set(stdKey, ok);
            if (!ok) stdFailCount++;
          }
        } finally {
          if (importBtn) importBtn.disabled = false;
        }
      }

      const res = this.store.addItemsBatch(
        valid.map((r) => {
          const cleanData = { ...r.data };
          if (cleanData._bulkImageDataUrl) {
            cleanData.customImageId = this.store.addCustomImage(
              cleanData._bulkImageDataUrl,
              extractImageKeyword(cleanData._bulkImageName || '')
            );
          } else if (cleanData._roCostumeItem) {
            const cItem = cleanData._roCostumeItem;
            const k = resolveItemAssetKeys(cItem, cleanData.shiny);
            if (!k.missingAsset) {
              cleanData.roCostumeId = cItem.id;
              cleanData.roCostumeThumbKey = k.thumbKey;
              cleanData.roCostumeStdKey = k.stdKey;
              cleanData.roCostumeVer = k.v;
              if (cleanData.form === 'normal') {
                cleanData.form = 'costume';
                if (!cleanData.formLabel) cleanData.formLabel = String(cItem.label || '').slice(0, 64);
              }
              if (k.stdKey && stdResultMap.get(k.stdKey) === false) {
                cleanData.roCostumePendingStd = true;
              }
            }
          }
          delete cleanData._bulkImageDataUrl;
          delete cleanData._roCostumeItem;

          if (cleanData._bulkBgImageDataUrl) {
            cleanData.bgImageId = this.store.addBgImage(
              cleanData._bulkBgImageDataUrl,
              cleanData.bg,
              extractImageKeyword(cleanData._bulkBgImageName || '')
            );
          } else if (cleanData._roBgItem) {
            const bItem = cleanData._roBgItem;
            const k = resolveItemAssetKeys(bItem, false);
            cleanData.roBgId = bItem.id;
            cleanData.roBgThumbKey = k.thumbKey;
            cleanData.roBgStdKey = k.stdKey;
            cleanData.roBgVer = k.v;
            if (bItem.label) cleanData.roBgLabel = String(bItem.label).trim().slice(0, 64);
            if (k.stdKey && stdResultMap.get(k.stdKey) === false) {
              cleanData.roBgPendingStd = true;
            }
          }
          delete cleanData._bulkBgImageDataUrl;
          delete cleanData._bulkBgImageName;
          delete cleanData._bulkImageName;
          delete cleanData._roBgItem;
          return { type: r.type, data: cleanData };
        }),
        { mode, replaceTargets }
      );
      pruneRoAssetCache(collectProtectedRoKeys(this.store.getState())).catch(() => {});
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
      this._notifyImportResult(res);
      if (stdFailCount > 0) {
        setTimeout(() => {
          this.showToast(t('toastRoStdPartialFail', this.lang, { count: stdFailCount }), { duration: 4200 });
        }, 400);
      }
      this.onStateChanged();
    
        } finally {
          this._importingCsv = false;
          if (importBtnEl) importBtnEl.disabled = false;
        }
      });

    const setRapidTarget = (target) => {
      if (this.bulk.rapidTarget !== target && this.bulk.rapidQueue.length) {
        this.showToast(t('rapidSwitchWarn', this.lang, {
          count: this.bulk.rapidQueue.length,
          target: t(target === 'want' ? 'tabWant' : 'tabOffer', this.lang)
        }), { duration: 4600 });
      }
      this.bulk.rapidTarget = target;
      this._renderBulkModal();
    };
    this._el('#btn-rapid-target-want').addEventListener('click', () => setRapidTarget('want'));
    this._el('#btn-rapid-target-offer').addEventListener('click', () => setRapidTarget('offer'));
    this._el('#input-rapid-search').addEventListener('input', () => this._renderRapidGrid());
    this._el('#chk-rapid-shiny').addEventListener('change', () => this._renderRapidGrid());

    this._el('#rapid-region-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rapid-region]');
      if (!btn) return;
      this.bulk.rapidRegion = btn.dataset.rapidRegion;
      this.bulk.rapidRegionLimit = 120;
      this._el('#input-rapid-search').value = '';
      this._renderRapidGrid();
      const gridEl = this._el('#rapid-tap-grid');
      if (gridEl) gridEl.scrollTop = 0;
    });

    this._el('#rapid-tap-grid').addEventListener('click', (e) => {
      if (e.target.closest('[data-rapid-show-more]')) {
        this.bulk.rapidRegionLimit += 120;
        this._renderRapidGrid();
        return;
      }
      const decBtn = e.target.closest('[data-rapid-dec]');
      if (decBtn) {
        e.stopPropagation();
        const dex = Number(decBtn.dataset.rapidDec);
        const shiny = this._el('#chk-rapid-shiny').checked;
        for (let i = this.bulk.rapidQueue.length - 1; i >= 0; i--) {
          if (this.bulk.rapidQueue[i].dex === dex && this.bulk.rapidQueue[i].shiny === shiny) {
            this.bulk.rapidQueue.splice(i, 1);
            break;
          }
        }
        this._renderRapidGrid();
        this._renderRapidQueueBar();
        return;
      }

      const tile = e.target.closest('[data-rapid-dex]');
      if (!tile) return;
      const dex = Number(tile.dataset.rapidDex);
      if (this.pokedex.isUntradableMythical(dex)) {
        this.showToast(t('toastMythicalExcluded', this.lang));
        return;
      }
      const shiny = this._el('#chk-rapid-shiny').checked;
      this.bulk.rapidQueue.push({ dex, name: this.pokedex.getNames(dex), shiny });
      this._renderRapidGrid();
      this._renderRapidQueueBar();
    });

    this._el('#btn-clear-queue').addEventListener('click', () => {
      this.bulk.rapidQueue = [];
      this._renderRapidGrid();
      this._renderRapidQueueBar();
    });

    this._el('#btn-commit-queue').addEventListener('click', async () => {
      if (!this.bulk.rapidQueue.length) return;
      const entries = this.bulk.rapidQueue.map((q) => ({
        type: this.bulk.rapidTarget,
        data: {
          dex: q.dex,
          name: q.name,
          form: 'normal',
          shiny: q.shiny,
          bg: 'none',
          qty: 1,
          bgImageId: ''
        }
      }));
      const res = this.store.addItemsBatch(entries, { mode: 'append' });
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
      this._notifyImportResult(res);
      this.onStateChanged();
    });
  }
}
