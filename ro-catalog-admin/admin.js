// ==========================================================================
// PokéTrade RO Catalog Admin v1.5.0 — Standalone Smartphone Manager
// Zero external dependencies. Communicates strictly with configured Worker:
//   - GET  /catalog/admin/ping, /catalog/admin/manifest (X-Admin-Key)
//   - POST /catalog/admin/upsert, /export-bundle, /import-bundle (X-Admin-Key)
//   - DELETE /catalog/admin/item/:id (X-Admin-Key)
//   - POST /catalog/admin/assets (X-Admin-Key, 30-key batch thumb previews)
// ==========================================================================

const STORAGE_CONN_KEY = 'poketrade_ro_admin_conn_v1';
const SESSION_ADMIN_KEY = 'poketrade_ro_admin_key_sess_v1';
const STORAGE_THEME_KEY = 'poketrade_ro_admin_theme_v1';

// Common Pokémon English name -> National Dex # for ZIP+CSV convenience
const COMMON_DEX_MAP = {
  bulbasaur: 1, charmander: 4, charizard: 6, squirtle: 7, blastoise: 9,
  pikachu: 25, raichu: 26, vulpix: 37, jigglypuff: 39, clefairy: 35,
  psyduck: 54, growlithe: 58, slowpoke: 79, gengar: 94, chansey: 113,
  lapras: 131, eevee: 133, snorlax: 143, articuno: 144, zapdos: 145,
  moltres: 146, dragonite: 149, mewtwo: 150, pichu: 172, togepi: 175,
  unown: 201, wobbufet: 202, wobbuffet: 202, sneasel: 215, delibird: 225,
  lugia: 249, hooh: 250, gardevoir: 282, sableye: 302, absol: 359,
  latias: 380, latios: 381, kyogre: 382, groudon: 383, rayquaza: 384,
  piplup: 393, shinx: 403, lucario: 448, croagunk: 453, dialga: 483,
  palkia: 484, giratina: 487, cresselia: 488, reshiram: 643, zekrom: 644,
  kyurem: 646, froakie: 656, dedenne: 702, pumpkaboo: 710, xerneas: 716,
  yveltal: 717, rowlet: 722, mimikyu: 778, solgaleo: 791, lunala: 792,
  necrozma: 800, wooloo: 831, falinks: 870, zacian: 888, zamazenta: 889,
  sprigatito: 906, fuecoco: 909, quaxly: 912
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  workerUrl: '',
  adminKey: '',
  kvMode: '',
  manifest: { version: '0', updatedAt: '', items: [] },
  thumbCache: new Map(),
  listFilter: 'all',
  listQuery: '',
  editor: {
    editId: '',
    kind: 'costume',
    bgKind: 'location',
    thumbDataUrl: '',
    stdDataUrl: '',
    shinyThumbDataUrl: '',
    shinyStdDataUrl: '',
    clearShiny: false
  },
  bulkItems: []
};

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && !(u.hostname === 'localhost' && u.protocol === 'http:')) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

let toastTimer = null;
function showToast(msg, ms = 2800) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// -------------------- Theme --------------------
function applyTheme(mode) {
  const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = mode === 'dark' || (mode !== 'light' && sysDark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const m = $('#meta-theme-color');
  if (m) m.setAttribute('content', dark ? '#0B1120' : '#F6F4EE');
  $('#btn-theme-cycle').textContent = mode === 'dark' ? '🌙' : mode === 'light' ? '☀️' : '🌓';
}

function initTheme() {
  const saved = localStorage.getItem(STORAGE_THEME_KEY) || 'system';
  applyTheme(saved);
  $('#btn-theme-cycle').addEventListener('click', () => {
    const cur = localStorage.getItem(STORAGE_THEME_KEY) || 'system';
    const next = cur === 'system' ? 'dark' : cur === 'dark' ? 'light' : 'system';
    localStorage.setItem(STORAGE_THEME_KEY, next);
    applyTheme(next);
  });
}

// -------------------- Image Generators (Thumb + Std in Browser) --------------------
function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function trimAndEncodeCostume(img, size, quality) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.clearRect(0, 0, sw, sh);
  tctx.drawImage(img, 0, 0);

  let minX = sw, minY = sh, maxX = -1, maxY = -1, hasAlpha = false;
  try {
    const d = tctx.getImageData(0, 0, sw, sh).data;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const a = d[(y * sw + x) * 4 + 3];
        if (a < 250) hasAlpha = true;
        if (a > 12) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } catch {}

  let sx = 0, sy = 0, cw = sw, ch = sh;
  if (hasAlpha && maxX >= minX && maxY >= minY) {
    sx = minX;
    sy = minY;
    cw = maxX - minX + 1;
    ch = maxY - minY + 1;
  }

  const pad = Math.round(size * 0.03);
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
  octx.drawImage(tmp, sx, sy, cw, ch, dx, dy, dw, dh);

  let dataUrl = '';
  try { dataUrl = out.toDataURL('image/webp', quality); } catch {}
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = out.toDataURL('image/png');
  }
  return dataUrl;
}

function encodeBg(img, maxDim, quality) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const tw = Math.max(1, Math.round(sw * scale));
  const th = Math.max(1, Math.round(sh * scale));

  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, tw, th);

  let dataUrl = '';
  try { dataUrl = out.toDataURL('image/webp', quality); } catch {}
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = out.toDataURL('image/jpeg', quality);
  }
  return dataUrl;
}

async function generateTwoStageFromBlob(blob, kind) {
  const img = await loadImageFromBlob(blob);
  if (kind === 'bg') {
    return {
      thumbDataUrl: encodeBg(img, 160, 0.74),
      stdDataUrl: encodeBg(img, 540, 0.84)
    };
  }
  return {
    thumbDataUrl: trimAndEncodeCostume(img, 128, 0.82),
    stdDataUrl: trimAndEncodeCostume(img, 256, 0.90)
  };
}

function kbStr(dataUrl) {
  if (!dataUrl) return '0 KB';
  return `${Math.max(1, Math.round((dataUrl.length * 0.75) / 1024))} KB`;
}

// -------------------- Pure-JS ZIP Extractor --------------------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  w.write(bytes);
  w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

async function extractZip(file) {
  const buf = await file.arrayBuffer();
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const dec = new TextDecoder('utf-8');
  const images = [];
  let csvText = '';

  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return { images, csvText };

  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    if (off + 46 > u8.length || view.getUint32(off, true) !== 0x02014b50) break;
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nLen = view.getUint16(off + 28, true);
    const eLen = view.getUint16(off + 30, true);
    const cLen = view.getUint16(off + 32, true);
    const lOff = view.getUint32(off + 42, true);
    const full = dec.decode(u8.subarray(off + 46, off + 46 + nLen));
    off += 46 + nLen + eLen + cLen;

    const base = full.split('/').pop() || '';
    if (!base || base.startsWith('._') || full.includes('__MACOSX/')) continue;
    const isImg = /\.(png|jpe?g|webp)$/i.test(base);
    const isCsv = /\.(csv|txt)$/i.test(base);
    if (!isImg && !isCsv) continue;
    if (lOff + 30 > u8.length || view.getUint32(lOff, true) !== 0x04034b50) continue;

    const ln = view.getUint16(lOff + 26, true);
    const le = view.getUint16(lOff + 28, true);
    const comp = u8.subarray(lOff + 30 + ln + le, lOff + 30 + ln + le + compSize);
    let raw = null;
    if (method === 0) raw = comp;
    else if (method === 8) {
      try { raw = await inflateRaw(comp); } catch { continue; }
    } else continue;

    if (isImg) {
      const ext = base.split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      images.push({ name: base, blob: new Blob([raw], { type: mime }) });
    } else if (isCsv) {
      const txt = dec.decode(raw).replace(/^\uFEFF/, '').trim();
      if (txt && (!csvText || /\.csv$/i.test(base))) csvText = txt;
    }
  }
  return { images, csvText };
}

// -------------------- Admin API Calls --------------------
async function adminFetch(path, { method = 'GET', body = null } = {}) {
  const base = normalizeUrl(state.workerUrl);
  if (!base || !state.adminKey) throw new Error('Worker URL と ADMIN_KEY を設定してください');
  const headers = { 'X-Admin-Key': state.adminKey };
  if (body !== null) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

async function fetchThumbsBatchAdmin(keys) {
  const missing = Array.from(new Set(keys.filter((k) => k && !state.thumbCache.has(k))));
  if (!missing.length) return;
  const CHUNK = 30;
  for (let i = 0; i < missing.length; i += CHUNK) {
    const chunk = missing.slice(i, i + CHUNK);
    try {
      const res = await adminFetch('/catalog/admin/assets', {
        method: 'POST',
        body: { keys: chunk }
      });
      const assets = res?.assets && typeof res.assets === 'object' ? res.assets : {};
      for (const [k, dataUrl] of Object.entries(assets)) {
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          state.thumbCache.set(k, dataUrl);
        }
      }
    } catch {
      // Stop further chunks on auth/rate errors
      break;
    }
  }
}

function saveConnToStorage() {
  // Security: Store ONLY workerUrl in localStorage (never persist ADMIN_KEY in localStorage)
  try {
    localStorage.setItem(STORAGE_CONN_KEY, JSON.stringify({
      workerUrl: state.workerUrl
    }));
  } catch {}
  // Keep ADMIN_KEY in tab-scoped sessionStorage only (cleared when tab closes)
  try {
    if (state.adminKey) sessionStorage.setItem(SESSION_ADMIN_KEY, state.adminKey);
    else sessionStorage.removeItem(SESSION_ADMIN_KEY);
  } catch {}
}

function loadConnFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_CONN_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      state.workerUrl = normalizeUrl(p.workerUrl || '');
      // Strip legacy plaintext adminKey from localStorage if migrated from proto.1
      if (p && Object.prototype.hasOwnProperty.call(p, 'adminKey')) {
        localStorage.setItem(STORAGE_CONN_KEY, JSON.stringify({ workerUrl: state.workerUrl }));
      }
    }
  } catch {}
  try {
    state.adminKey = String(sessionStorage.getItem(SESSION_ADMIN_KEY) || '').trim();
  } catch {}
}

function clearAdminSessionKey() {
  state.adminKey = '';
  try { sessionStorage.removeItem(SESSION_ADMIN_KEY); } catch {}
  const inp = $('#inp-admin-key');
  if (inp) inp.value = '';
  updateConnSummary();
}

function updateConnSummary() {
  const el = $('#conn-summary');
  if (!state.workerUrl || !state.adminKey) {
    el.textContent = '未接続（接続設定を入力してください）';
    el.classList.remove('is-ok');
    return;
  }
  const modeLbl = state.kvMode ? `[${state.kvMode}] ` : '';
  el.textContent = `✅ ${modeLbl}${state.manifest.items.length}件 · v${state.manifest.version || '0'}`;
  el.classList.add('is-ok');
}

async function loadManifestFromServer({ silent = false } = {}) {
  try {
    const data = await adminFetch('/catalog/admin/manifest');
    state.manifest = {
      version: data.version || '0',
      updatedAt: data.updatedAt || '',
      items: Array.isArray(data.items) ? data.items : []
    };
    state.kvMode = data.kvMode || '';
    updateConnSummary();
    renderCatalogList();
    if (!silent) showToast(`カタログを読み込みました（${state.manifest.items.length}件）`);
  } catch (err) {
    if (!silent) showToast(`読込エラー: ${err.message}`, 3600);
  }
}

// -------------------- Tab Navigation --------------------
function switchTab(tab) {
  $$('.seg-tabs .seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  ['list', 'editor', 'bulk', 'migrate'].forEach((t) => {
    $(`#panel-${t}`).hidden = t !== tab;
  });
}

// -------------------- Tab 1: List Rendering --------------------
function renderCatalogList() {
  const wrap = $('#catalog-list-wrap');
  const q = state.listQuery.trim().toLowerCase();
  const items = (state.manifest.items || []).filter((it) => {
    if (state.listFilter === 'costume' && it.kind !== 'costume') return false;
    if (state.listFilter === 'location' && !(it.kind === 'bg' && it.bgKind === 'location')) return false;
    if (state.listFilter === 'special' && !(it.kind === 'bg' && it.bgKind === 'special')) return false;
    if (q) {
      const hay = [String(it.dex || ''), it.label || '', ...(it.aliases || []), it.id || ''].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!items.length) {
    wrap.innerHTML = `<div class="empty-box">登録アセットがありません（「＋ 登録/編集」または「📦 ZIP一括」から追加できます）</div>`;
    return;
  }

  wrap.innerHTML = items.map((it) => {
    const badge = it.kind === 'costume'
      ? `🎀 #${it.dex}${it.shinyThumbKey ? ' ✨色違い有' : ''}`
      : it.bgKind === 'special' ? '🎆 SP背景' : '🗺️ ロケ背景';
    const thumbSrc = state.thumbCache.get(it.thumbKey) || '';
    return `
      <div class="cat-row" data-item-id="${escapeHtml(it.id)}">
        <img class="cat-thumb ${it.kind === 'bg' ? 'is-bg' : ''}" data-thumb-key="${escapeHtml(it.thumbKey)}" src="${thumbSrc}" alt="">
        <div class="cat-info">
          <div class="cat-title-line">
            <span class="cat-badge">${escapeHtml(badge)}</span>
            <span class="cat-label">${escapeHtml(it.label)}</span>
          </div>
          <div class="cat-aliases">${escapeHtml((it.aliases || []).join(', '))}</div>
          <div class="cat-meta mono">id:${escapeHtml(it.id)} · v${Number(it.v) || 1}</div>
        </div>
        <div class="cat-actions">
          <button class="btn btn-secondary btn-xs" data-edit-id="${escapeHtml(it.id)}" type="button">編集</button>
          <button class="btn btn-danger-outline btn-xs" data-del-id="${escapeHtml(it.id)}" type="button">削除</button>
        </div>
      </div>
    `;
  }).join('');

  // Batch-fetch missing thumbnails via Admin API (30 keys/req, never hits public rate pool)
  const imgEls = Array.from(wrap.querySelectorAll('img[data-thumb-key]'));
  const missingKeys = imgEls
    .map((el) => el.dataset.thumbKey)
    .filter((k) => k && !state.thumbCache.has(k));
  if (missingKeys.length > 0 && state.workerUrl && state.adminKey) {
    fetchThumbsBatchAdmin(missingKeys).then(() => {
      for (const el of imgEls) {
        const k = el.dataset.thumbKey;
        const url = k ? state.thumbCache.get(k) : '';
        if (url) el.src = url;
      }
    });
  }
}

// -------------------- Tab 2: Single Editor --------------------
function resetEditor() {
  state.editor = {
    editId: '',
    kind: 'costume',
    bgKind: 'location',
    thumbDataUrl: '',
    stdDataUrl: '',
    shinyThumbDataUrl: '',
    shinyStdDataUrl: '',
    clearShiny: false
  };
  $('#inp-ed-dex').value = '';
  $('#inp-ed-label').value = '';
  $('#inp-ed-aliases').value = '';
  $('#prev-main-box').hidden = true;
  $('#prev-shiny-box').hidden = true;
  $('#btn-clear-shiny-img').hidden = true;
  renderEditorState();
}

function renderEditorState() {
  const ed = state.editor;
  $('#editor-title').textContent = ed.editId ? `アセット編集 (${ed.editId})` : '新規アセット登録';
  $('#btn-editor-reset').hidden = !ed.editId;
  $('#btn-kind-costume').classList.toggle('is-active', ed.kind === 'costume');
  $('#btn-kind-bg').classList.toggle('is-active', ed.kind === 'bg');
  $('#wrap-costume-fields').hidden = ed.kind !== 'costume';
  $('#wrap-bg-fields').hidden = ed.kind !== 'bg';
  $('#wrap-shiny-img').hidden = ed.kind !== 'costume';
  $('#btn-bg-location').classList.toggle('is-active', ed.bgKind === 'location');
  $('#btn-bg-special').classList.toggle('is-active', ed.bgKind === 'special');

  if (ed.thumbDataUrl && ed.stdDataUrl) {
    $('#prev-main-box').hidden = false;
    $('#prev-main-thumb').src = ed.thumbDataUrl;
    $('#prev-main-std').src = ed.stdDataUrl;
    $('#info-main-thumb').textContent = `縮小版 ${kbStr(ed.thumbDataUrl)}`;
    $('#info-main-std').textContent = `標準版 ${kbStr(ed.stdDataUrl)}`;
  }
  if (ed.shinyThumbDataUrl && ed.shinyStdDataUrl) {
    $('#prev-shiny-box').hidden = false;
    $('#prev-shiny-thumb').src = ed.shinyThumbDataUrl;
    $('#prev-shiny-std').src = ed.shinyStdDataUrl;
    $('#info-shiny-thumb').textContent = `色違縮小 ${kbStr(ed.shinyThumbDataUrl)}`;
    $('#info-shiny-std').textContent = `色違標準 ${kbStr(ed.shinyStdDataUrl)}`;
    $('#btn-clear-shiny-img').hidden = false;
  }
}

function openEditorForItem(item) {
  resetEditor();
  state.editor.editId = item.id;
  state.editor.kind = item.kind === 'bg' ? 'bg' : 'costume';
  state.editor.bgKind = item.bgKind === 'special' ? 'special' : 'location';
  $('#inp-ed-dex').value = item.dex ? String(item.dex) : '';
  $('#inp-ed-label').value = item.label || '';
  $('#inp-ed-aliases').value = (item.aliases || []).join(', ');
  if (item.shinyThumbKey) {
    $('#btn-clear-shiny-img').hidden = false;
  }
  renderEditorState();
  switchTab('editor');
}

// -------------------- Tab 3: Bulk ZIP + CSV --------------------
function guessDexFromText(str) {
  const clean = String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const tok of clean.split(/\s+/)) {
    if (COMMON_DEX_MAP[tok]) return COMMON_DEX_MAP[tok];
  }
  return 0;
}

function cleanLabelFromFilename(name) {
  return String(name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/^0*\d+[_\-\s]+/, '')
    .replace(/^bg[_\-\s]+/i, '')
    .replace(/^(?:special|location)[_\-\s]+/i, '')
    .replace(/[_\-]+/g, ' ')
    .trim();
}

function renderBulkQueue() {
  const wrap = $('#bulk-queue-wrap');
  const upBtn = $('#btn-bulk-upload');
  if (!state.bulkItems.length) {
    wrap.innerHTML = '';
    upBtn.hidden = true;
    return;
  }
  upBtn.hidden = false;
  const checkedCount = state.bulkItems.filter((x) => x.selected).length;
  upBtn.textContent = `☁️ 選択した ${checkedCount}件 をKVへ一括登録`;
  upBtn.disabled = checkedCount === 0;

  wrap.innerHTML = state.bulkItems.map((it, idx) => `
    <div class="bulk-item" data-bidx="${idx}">
      <input type="checkbox" data-b-sel="${idx}" ${it.selected ? 'checked' : ''}>
      <img class="cat-thumb ${it.kind === 'bg' ? 'is-bg' : ''}" src="${it.thumbDataUrl}" alt="">
      <div class="bulk-item-fields">
        <div class="bulk-row-2">
          <select class="input" data-b-kind="${idx}">
            <option value="costume" ${it.kind === 'costume' ? 'selected' : ''}>🎀衣装</option>
            <option value="location" ${it.kind === 'bg' && it.bgKind === 'location' ? 'selected' : ''}>🗺️ロケ</option>
            <option value="special" ${it.kind === 'bg' && it.bgKind === 'special' ? 'selected' : ''}>🎆SP</option>
          </select>
          <input class="input" data-b-label="${idx}" type="text" value="${escapeHtml(it.label)}" placeholder="ラベル">
        </div>
        ${it.kind === 'costume' ? `<input class="input mono" data-b-dex="${idx}" type="number" inputmode="numeric" value="${it.dex || ''}" placeholder="図鑑番号 (例: 25)">` : ''}
        <input class="input" data-b-aliases="${idx}" type="text" value="${escapeHtml(it.aliases)}" placeholder="エイリアス (カンマ区切り)">
        <span class="cat-meta mono">${escapeHtml(it.fileName)} · 縮小 ${kbStr(it.thumbDataUrl)} / 標準 ${kbStr(it.stdDataUrl)}</span>
      </div>
    </div>
  `).join('');
}

// -------------------- Event Binding --------------------
function bindEvents() {
  $('#btn-test-conn').addEventListener('click', async () => {
    const url = normalizeUrl($('#inp-worker-url').value);
    const key = $('#inp-admin-key').value.trim();
    const st = $('#conn-test-msg');
    if (!url || !key) {
      st.className = 'status-msg is-err';
      st.textContent = '⚠️ Worker URL と ADMIN_KEY を入力してください';
      st.hidden = false;
      return;
    }
    state.workerUrl = url;
    state.adminKey = key;
    st.className = 'status-msg';
    st.textContent = '接続を確認中…';
    st.hidden = false;
    try {
      const res = await adminFetch('/catalog/admin/ping');
      state.kvMode = res.kvMode || '';
      st.className = 'status-msg is-ok';
      st.textContent = `✅ 接続OK [${res.kvMode}] 登録数: ${res.itemCount}件 (v${res.manifestVersion})`;
    } catch (err) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 接続エラー: ${err.message}`;
    }
  });

  $('#form-conn').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = normalizeUrl($('#inp-worker-url').value);
    const key = $('#inp-admin-key').value.trim();
    if (!url || !key) {
      showToast('Worker URL と ADMIN_KEY を入力してください');
      return;
    }
    state.workerUrl = url;
    state.adminKey = key;
    saveConnToStorage();
    await loadManifestFromServer();
    $('#conn-details').open = false;
  });

  $('#btn-clear-admin-key').addEventListener('click', () => {
    clearAdminSessionKey();
    state.manifest = { version: '0', updatedAt: '', items: [] };
    state.thumbCache.clear();
    renderCatalogList();
    showToast('管理者キーを消去しました');
  });

  $('#btn-reload-manifest').addEventListener('click', () => loadManifestFromServer());

  $$('.seg-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // List filters
  $('#inp-list-search').addEventListener('input', (e) => {
    state.listQuery = e.target.value;
    renderCatalogList();
  });
  $$('[data-kind-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.listFilter = btn.dataset.kindFilter;
      $$('[data-kind-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderCatalogList();
    });
  });

  $('#catalog-list-wrap').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) {
      const it = state.manifest.items.find((x) => x.id === editBtn.dataset.editId);
      if (it) openEditorForItem(it);
      return;
    }
    const delBtn = e.target.closest('[data-del-id]');
    if (delBtn) {
      const id = delBtn.dataset.delId;
      const it = state.manifest.items.find((x) => x.id === id);
      if (!confirm(`「${it?.label || id}」をカタログから削除しますか？`)) return;
      try {
        await adminFetch(`/catalog/admin/item/${encodeURIComponent(id)}`, { method: 'DELETE' });
        showToast('削除しました');
        await loadManifestFromServer({ silent: true });
      } catch (err) {
        showToast(`削除失敗: ${err.message}`, 3600);
      }
    }
  });

  // Single Editor
  $('#btn-editor-reset').addEventListener('click', () => resetEditor());
  $('#btn-kind-costume').addEventListener('click', () => {
    state.editor.kind = 'costume';
    renderEditorState();
  });
  $('#btn-kind-bg').addEventListener('click', () => {
    state.editor.kind = 'bg';
    renderEditorState();
  });
  $('#btn-bg-location').addEventListener('click', () => {
    state.editor.bgKind = 'location';
    renderEditorState();
  });
  $('#btn-bg-special').addEventListener('click', () => {
    state.editor.bgKind = 'special';
    renderEditorState();
  });
  $$('[data-quick-dex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('#inp-ed-dex').value = btn.dataset.quickDex;
    });
  });

  $('#btn-pick-main-img').addEventListener('click', () => {
    $('#inp-ed-img').value = '';
    $('#inp-ed-img').click();
  });
  $('#inp-ed-img').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const pair = await generateTwoStageFromBlob(file, state.editor.kind);
      state.editor.thumbDataUrl = pair.thumbDataUrl;
      state.editor.stdDataUrl = pair.stdDataUrl;
      if (!$('#inp-ed-label').value.trim()) {
        const cleaned = cleanLabelFromFilename(file.name);
        if (cleaned) $('#inp-ed-label').value = cleaned;
      }
      renderEditorState();
    } catch {
      showToast('画像の読み込みに失敗しました');
    }
  });

  $('#btn-pick-shiny-img').addEventListener('click', () => {
    $('#inp-ed-shiny-img').value = '';
    $('#inp-ed-shiny-img').click();
  });
  $('#inp-ed-shiny-img').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const pair = await generateTwoStageFromBlob(file, 'costume');
      state.editor.shinyThumbDataUrl = pair.thumbDataUrl;
      state.editor.shinyStdDataUrl = pair.stdDataUrl;
      state.editor.clearShiny = false;
      renderEditorState();
    } catch {
      showToast('色違い画像の読み込みに失敗しました');
    }
  });
  $('#btn-clear-shiny-img').addEventListener('click', () => {
    state.editor.shinyThumbDataUrl = '';
    state.editor.shinyStdDataUrl = '';
    state.editor.clearShiny = true;
    $('#prev-shiny-box').hidden = true;
    $('#btn-clear-shiny-img').hidden = true;
  });

  $('#btn-ed-submit').addEventListener('click', async () => {
    const ed = state.editor;
    const label = $('#inp-ed-label').value.trim();
    const aliases = $('#inp-ed-aliases').value.trim();
    const dex = parseInt($('#inp-ed-dex').value, 10) || 0;
    if (ed.kind === 'costume' && !dex) {
      showToast('図鑑番号を入力してください');
      return;
    }
    if (!label && !aliases) {
      showToast('ラベルまたはエイリアスを入力してください');
      return;
    }
    if (!ed.editId && (!ed.thumbDataUrl || !ed.stdDataUrl)) {
      showToast('画像を選択してください');
      return;
    }
    const btn = $('#btn-ed-submit');
    btn.disabled = true;
    try {
      await adminFetch('/catalog/admin/upsert', {
        method: 'POST',
        body: {
          id: ed.editId || undefined,
          kind: ed.kind,
          dex: ed.kind === 'costume' ? dex : 0,
          bgKind: ed.kind === 'bg' ? ed.bgKind : '',
          label,
          aliases,
          thumbDataUrl: ed.thumbDataUrl || undefined,
          stdDataUrl: ed.stdDataUrl || undefined,
          shinyThumbDataUrl: ed.shinyThumbDataUrl || undefined,
          shinyStdDataUrl: ed.shinyStdDataUrl || undefined,
          clearShiny: ed.clearShiny
        }
      });
      showToast(ed.editId ? '更新しました！' : 'カタログに登録しました！');
      resetEditor();
      await loadManifestFromServer({ silent: true });
      switchTab('list');
    } catch (err) {
      showToast(`保存エラー: ${err.message}`, 3600);
    } finally {
      btn.disabled = false;
    }
  });

  // Bulk ZIP + CSV
  $('#btn-bulk-pick').addEventListener('click', () => {
    $('#inp-bulk-files').value = '';
    $('#inp-bulk-files').click();
  });
  $('#inp-bulk-files').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const rawImgs = [];
    let csvText = '';
    for (const f of files) {
      if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
        const res = await extractZip(f);
        rawImgs.push(...res.images);
        if (res.csvText && !csvText) csvText = res.csvText;
      } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)) {
        rawImgs.push({ name: f.name, blob: f });
      }
    }

    // Parse optional CSV hints by filename
    const csvByFile = new Map();
    if (csvText) {
      for (const line of csvText.split(/\r?\n/)) {
        const cols = line.split(/[,\t]/).map((c) => c.trim());
        if (cols.length < 10) continue;
        const poke = cols[1] || '';
        const form = cols[2] || '';
        const bgType = (cols[4] || '').toLowerCase();
        const note = cols[8] || '';
        const imgCol = (cols[9] || '').toLowerCase();
        const bgCol = (cols[10] || '').toLowerCase();
        if (imgCol) {
          csvByFile.set(imgCol, {
            kind: 'costume',
            dex: guessDexFromText(poke),
            label: form && form.toLowerCase() !== 'normal' ? form : cleanLabelFromFilename(imgCol),
            aliases: [form, note, cleanLabelFromFilename(imgCol)].filter(Boolean).join(', ')
          });
        }
        if (bgCol) {
          csvByFile.set(bgCol, {
            kind: 'bg',
            bgKind: bgType.includes('special') || bgCol.includes('special') ? 'special' : 'location',
            dex: 0,
            label: note || cleanLabelFromFilename(bgCol),
            aliases: [note, cleanLabelFromFilename(bgCol)].filter(Boolean).join(', ')
          });
        }
      }
    }

    const prepared = [];
    for (const ent of rawImgs) {
      const low = ent.name.toLowerCase();
      const hint = csvByFile.get(low);
      const isBg = hint ? hint.kind === 'bg' : /^bg(?:[_\-]|$)/i.test(ent.name);
      const bgKind = hint?.bgKind || (low.includes('special') ? 'special' : 'location');
      const kind = isBg ? 'bg' : 'costume';
      const pair = await generateTwoStageFromBlob(ent.blob, kind);
      const cleanName = cleanLabelFromFilename(ent.name);
      prepared.push({
        selected: true,
        fileName: ent.name,
        kind,
        bgKind,
        dex: hint?.dex || (isBg ? 0 : guessDexFromText(ent.name)),
        label: hint?.label || cleanName || ent.name,
        aliases: hint?.aliases || cleanName,
        thumbDataUrl: pair.thumbDataUrl,
        stdDataUrl: pair.stdDataUrl
      });
    }
    state.bulkItems = prepared;
    renderBulkQueue();
    showToast(`${prepared.length}件の画像アセットを展開しました`);
  });

  $('#bulk-queue-wrap').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.bSel !== undefined) {
      state.bulkItems[Number(t.dataset.bSel)].selected = t.checked;
      renderBulkQueue();
    } else if (t.dataset.bKind !== undefined) {
      const it = state.bulkItems[Number(t.dataset.bKind)];
      if (t.value === 'costume') {
        it.kind = 'costume';
      } else {
        it.kind = 'bg';
        it.bgKind = t.value;
      }
      renderBulkQueue();
    }
  });
  $('#bulk-queue-wrap').addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.bLabel !== undefined) state.bulkItems[Number(t.dataset.bLabel)].label = t.value;
    if (t.dataset.bDex !== undefined) state.bulkItems[Number(t.dataset.bDex)].dex = parseInt(t.value, 10) || 0;
    if (t.dataset.bAliases !== undefined) state.bulkItems[Number(t.dataset.bAliases)].aliases = t.value;
  });

  $('#btn-bulk-upload').addEventListener('click', async () => {
    const targets = state.bulkItems.filter((x) => x.selected);
    if (!targets.length) return;
    for (const it of targets) {
      if (it.kind === 'costume' && !it.dex) {
        showToast(`衣装「${it.label}」の図鑑番号を入力してください`, 3500);
        return;
      }
    }
    const btn = $('#btn-bulk-upload');
    const prog = $('#bulk-progress');
    btn.disabled = true;
    prog.hidden = false;
    prog.className = 'status-msg';
    let okCount = 0;
    let errCount = 0;
    for (let i = 0; i < targets.length; i++) {
      const it = targets[i];
      prog.textContent = `登録中… (${i + 1}/${targets.length}) ${it.label}`;
      try {
        await adminFetch('/catalog/admin/upsert', {
          method: 'POST',
          body: {
            kind: it.kind,
            dex: it.kind === 'costume' ? it.dex : 0,
            bgKind: it.kind === 'bg' ? it.bgKind : '',
            label: it.label,
            aliases: it.aliases || it.label,
            thumbDataUrl: it.thumbDataUrl,
            stdDataUrl: it.stdDataUrl
          }
        });
        okCount++;
      } catch {
        errCount++;
      }
    }
    btn.disabled = false;
    prog.className = errCount ? 'status-msg is-err' : 'status-msg is-ok';
    prog.textContent = `完了: 成功 ${okCount}件 / 失敗 ${errCount}件`;
    if (okCount > 0) {
      state.bulkItems = [];
      renderBulkQueue();
      await loadManifestFromServer({ silent: true });
    }
  });

  // Tab 4: Export / Import Migration Bundle
  $('#btn-export-bundle').addEventListener('click', async () => {
    const st = $('#migrate-status');
    st.className = 'status-msg';
    st.textContent = 'バックアップを生成中…';
    st.hidden = false;
    try {
      const bundle = await adminFetch('/catalog/admin/export-bundle', { method: 'POST' });
      const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ro-catalog-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      st.className = 'status-msg is-ok';
      st.textContent = `✅ バックアップ書き出し完了（${bundle.manifest?.items?.length || 0}件）`;
    } catch (err) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 書き出し失敗: ${err.message}`;
    }
  });

  $('#btn-import-bundle').addEventListener('click', () => {
    $('#inp-import-bundle').value = '';
    $('#inp-import-bundle').click();
  });
  $('#inp-import-bundle').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const replace = Boolean($('#chk-import-replace').checked);
    if (replace && !confirm('接続先KVの既存カタログを置き換えますか？')) return;
    const st = $('#migrate-status');
    st.className = 'status-msg';
    st.textContent = '復元・移行中…';
    st.hidden = false;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await adminFetch('/catalog/admin/import-bundle', {
        method: 'POST',
        body: { ...parsed, replace }
      });
      st.className = 'status-msg is-ok';
      st.textContent = `✅ 復元完了 [${res.kvMode}] ${res.importedCount}件取込 / 合計 ${res.totalItems}件`;
      await loadManifestFromServer({ silent: true });
    } catch (err) {
      st.className = 'status-msg is-err';
      st.textContent = `❌ 復元失敗: ${err.message}`;
    }
  });
}

// -------------------- Boot --------------------
initTheme();
loadConnFromStorage();
$('#inp-worker-url').value = state.workerUrl;
$('#inp-admin-key').value = state.adminKey;
bindEvents();
renderEditorState();
if (state.workerUrl && state.adminKey) {
  $('#conn-details').open = false;
  loadManifestFromServer({ silent: true });
} else {
  updateConnSummary();
  renderCatalogList();
}
