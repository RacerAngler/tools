// ==========================================================================
// PokéTrade Board v1.5.0 — Read-Only Shared Asset Catalog Client
//   • Keyword normalization (Dex/BG anchor + aliases, ambiguous detection)
//   • 2-Stage Fetch: thumb on preview -> std on save confirmation
//   • Cache Storage (poketrade-ro-assets-v1) + LRU eviction (max 200 / ~15MB)
//   • Version-aware refresh & fallback to thumb + lazy auto-retry for std
//   • Compact QR catalog reference (&c=...) so RO assets bypass personal MEDIA_KV
// ==========================================================================

import { IS_PROTO, setActiveRoAsset, getActiveRoAsset, deleteActiveRoAsset, setActiveRoBgLabels } from './store.js';
import { normalizeWorkerBaseUrl, isAppRunningOnLocalhost } from './media-sync.js';

export const CATALOG_CLIENT_KEY = 'v1:ptb_cat_pub_v1_9k4m2x8p1q';
export const DEFAULT_CATALOG_BASE_URL = 'https://catalog.poketradeboard.workers.dev';
export const RO_ASSET_CACHE_NAME = 'poketrade-ro-assets-v1';

const MANIFEST_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_manifest_v1'
  : 'poketrade_ro_manifest_v1';

const LRU_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_lru_v1'
  : 'poketrade_ro_lru_v1';

const CITY_ALIASES_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_city_aliases_v1'
  : 'poketrade_ro_city_aliases_v1';

const RESOLVED_META_STORAGE_KEY = IS_PROTO
  ? 'poketrade_proto_ro_resolved_meta_v1'
  : 'poketrade_ro_resolved_meta_v1';

const RESOLVED_META_MAX_ENTRIES = 400;

const LRU_MAX_ENTRIES = 1000;
const LRU_MAX_BYTES = 60 * 1024 * 1024; // ~60MB soft cap (fits 100+ Pikachu costumes + BGs + std)
const FETCH_TIMEOUT_MS = 10000;
// Manual-first manifest policy (Plan A): auto-fetch only when uncached; subsequent updates via manual button or Guest QR unknown ID
const MANUAL_REFRESH_COOLDOWN_MS = 5000; // Shared 5s guard across Settings & Add/Bulk
const HYBRID_PACK_THRESHOLD = 4; // >=4 uncached thumbs in same pack -> 1 pack Read; <=3 -> lightweight batch

let memManifest = null;
let memCityAliases = null;
let memCityAliasMatchers = [];
let memCityAliasMatcherVersion = '';
let lastManualSyncAt = 0;

// -------------------- KV 1-Key City Aliases Dictionary (Runtime Search Expansion) --------------------
const CITY_LATIN_SKIP_LOWER = new Set(['date', 'nice', 'bath', 'split', 'mobile', 'reading', 'sale', 'best', 'orange']);
const CITY_LATIN_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ'’\-.\s]+$/;
const CITY_KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
const CITY_KATA_ONLY_RE = /^[\u30A1-\u30FA\u30FC・\s]+$/;
const CITY_HANGUL_RE = /[\uAC00-\uD7A3]/;
const CITY_JP_SUFFIX_RE = /[都道府県市町村区]$/;
const CITY_DELIM_L = '(?:^|[\\s,、_\\-/()（）.:：・「」『』【】\\[\\]]|(?:gofest|gotour|safari|gowa|l?bg)(?:20\\d{2})?|20\\d{2})';
const CITY_DELIM_R = '(?:20\\d{2})?(?:L?BG)?(?:$|[\\s,、_\\-/()（）.:：・「」『』【】\\[\\]])';

function escapeCityRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCityBoundaryRegex(rawTerm) {
  const esc = escapeCityRegExp(rawTerm);
  if (CITY_LATIN_RE.test(rawTerm)) {
    return new RegExp(`${CITY_DELIM_L}(${esc})${CITY_DELIM_R}`, 'i');
  }
  if (CITY_KATA_ONLY_RE.test(rawTerm)) {
    return new RegExp(`(?:^|[^\u30A1-\u30FA\u30FC])(${esc})(?:$|[^\u30A1-\u30FA\u30FC])`);
  }
  if (CITY_KANJI_RE.test(rawTerm)) {
    return new RegExp(`(?:^|[^\u4E00-\u9FFF\u3400-\u4DBF]|[都道府県])(${esc})`);
  }
  if (CITY_HANGUL_RE.test(rawTerm)) {
    if (rawTerm.length <= 2) {
      return new RegExp(`(?:^|[^\uAC00-\uD7A3])(${esc})(?:$|[^\uAC00-\uD7A3]|[시도역])`);
    }
    return new RegExp(`(?:^|[^\uAC00-\uD7A3])(${esc})`);
  }
  return new RegExp(`(${esc})`, 'i');
}

const CITY_FALSE_POSITIVE_WORDS = [
  '大津波', '大分前', '三重に', '日向ぼっこ', '朝日新聞', '昭和時代',
  '大和撫子', '伊勢海老', '奈良漬け', '高松宮', '松山千春', '大山椒'
];

function isCityFalsePositiveAt(text, start, matchedLen) {
  for (const w of CITY_FALSE_POSITIVE_WORDS) {
    if (w.length > matchedLen && text.startsWith(w, start)) return true;
  }
  return false;
}

function execCitySpan(re, text) {
  const m = re.exec(text);
  if (!m || !m[1]) return null;
  const fullIdx = m.index;
  const offset = m[0].toLowerCase().indexOf(m[1].toLowerCase());
  const start = fullIdx + (offset >= 0 ? offset : 0);
  if (isCityFalsePositiveAt(text, start, m[1].length)) return null;
  return { start, end: start + m[1].length };
}

function buildCityAliasMatchers(entries) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const out = [];
  for (const row of entries) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const checks = [];
    const seen = new Set();
    const addTerm = (rawStr) => {
      const name = String(rawStr || '').trim();
      if (!name) return;
      const low = name.toLowerCase();
      if (seen.has(low)) return;
      if (CITY_LATIN_RE.test(name)) {
        if (name.length < 2 || CITY_LATIN_SKIP_LOWER.has(low)) return;
      } else if (name.length < 2) {
        return;
      }
      seen.add(low);
      checks.push({
        term: name,
        low,
        re: buildCityBoundaryRegex(name),
        norm: normalizeCatalogToken(name)
      });
    };
    for (let i = 0; i < row.length; i++) {
      const name = String(row[i] || '').trim();
      if (!name) continue;
      addTerm(name);
      if ((i === 1 || i >= 6) && CITY_JP_SUFFIX_RE.test(name)) {
        const stem = name.replace(CITY_JP_SUFFIX_RE, '');
        if (stem.length >= 2) addTerm(stem);
      }
    }
    if (checks.length >= 2) {
      out.push({ checks });
    }
  }
  return out;
}

export function getCachedCityAliases() {
  if (memCityAliases) return memCityAliases;
  try {
    const raw = window.localStorage.getItem(CITY_ALIASES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.entries)) {
      memCityAliases = parsed;
      return memCityAliases;
    }
  } catch {}
  return null;
}

function saveCachedCityAliases(doc, baseUrl) {
  const record = {
    baseUrl,
    version: String(doc?.version || '0'),
    updatedAt: String(doc?.updatedAt || ''),
    fetchedAt: Date.now(),
    entries: Array.isArray(doc?.entries) ? doc.entries : []
  };
  memCityAliases = record;
  memCityAliasMatcherVersion = '';
  memCityAliasMatchers = [];
  try {
    window.localStorage.setItem(CITY_ALIASES_STORAGE_KEY, JSON.stringify(record));
  } catch {}
  return record;
}

export function getCityAliasesStats() {
  const cached = getCachedCityAliases();
  return {
    version: cached?.version || '',
    count: Array.isArray(cached?.entries) ? cached.entries.length : 0,
    updatedAt: cached?.updatedAt || ''
  };
}

function getActiveCityAliasMatchers() {
  const cached = getCachedCityAliases();
  if (!cached || !Array.isArray(cached.entries) || !cached.entries.length) return [];
  const sig = `${cached.baseUrl}|${cached.version}|${cached.entries.length}`;
  if (memCityAliasMatcherVersion !== sig) {
    memCityAliasMatchers = buildCityAliasMatchers(cached.entries);
    memCityAliasMatcherVersion = sig;
  }
  return memCityAliasMatchers;
}

function expandQueriesWithCityAliases(rawQueries) {
  const baseList = Array.isArray(rawQueries) ? rawQueries.filter(Boolean) : [rawQueries].filter(Boolean);
  const matchers = getActiveCityAliasMatchers();
  if (!matchers.length || !baseList.length) {
    return { extraTermChecks: [] };
  }
  const extraTermMap = new Map();
  for (const raw of baseList) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const sNorm = s.normalize('NFKC').replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
    const hits = [];
    for (let mi = 0; mi < matchers.length; mi++) {
      const m = matchers[mi];
      let bestSpan = null;
      for (const chk of m.checks) {
        const sp = execCitySpan(chk.re, sNorm);
        if (sp && (!bestSpan || (sp.end - sp.start) > (bestSpan.end - bestSpan.start))) {
          bestSpan = sp;
        }
      }
      if (bestSpan) hits.push({ mi, span: bestSpan });
    }
    // Longest-span subsumption: e.g. '大津市' suppresses '津市', 'นิวไทเป' suppresses 'ไทเป'
    for (let i = 0; i < hits.length; i++) {
      const a = hits[i].span;
      let subsumed = false;
      for (let j = 0; j < hits.length; j++) {
        if (i === j) continue;
        const b = hits[j].span;
        if (b.start <= a.start && a.end <= b.end && (b.end - b.start) > (a.end - a.start)) {
          subsumed = true;
          break;
        }
      }
      if (subsumed) continue;
      for (const chk of matchers[hits[i].mi].checks) {
        if (!extraTermMap.has(chk.low)) extraTermMap.set(chk.low, chk);
      }
    }
  }
  return { extraTermChecks: Array.from(extraTermMap.values()) };
}

function matchCatalogItemWithCityTerms(item, extraTermChecks) {
  if (!item || !Array.isArray(extraTermChecks) || !extraTermChecks.length) return 0;
  const labelRaw = String(item.label || '').trim();
  const aliasRaws = Array.isArray(item.aliases) ? item.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [];
  const normOne = (s) => s.normalize('NFKC').replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  if (labelRaw) {
    const ln = normOne(labelRaw);
    for (const tc of extraTermChecks) {
      if (tc.re.test(ln)) return 92;
    }
  }
  for (const al of aliasRaws) {
    const an = normOne(al);
    for (const tc of extraTermChecks) {
      if (tc.re.test(an)) return 88;
    }
  }
  return 0;
}

export function needsCityAliasesSync(manifest, baseUrlInput) {
  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  const remoteVer = String(manifest?.aliasesVersion || '').trim();
  if (!baseUrl || !remoteVer) return false;
  const cached = getCachedCityAliases();
  return !(cached && cached.baseUrl === baseUrl && cached.version === remoteVer);
}

export async function syncCityAliasesIfNeeded(baseUrlInput, manifest, { force = false } = {}) {
  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  const remoteVer = String(manifest?.aliasesVersion || '').trim();
  if (!baseUrl || !remoteVer) {
    return { ok: true, skipped: true, reason: 'no_remote_version', count: getCityAliasesStats().count };
  }
  const cached = getCachedCityAliases();
  const hasSameBase = Boolean(cached && cached.baseUrl === baseUrl);
  if (!force && hasSameBase && cached.version === remoteVer) {
    return { ok: true, fromCache: true, version: cached.version, count: cached.entries.length };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers = { 'X-Catalog-Key': CATALOG_CLIENT_KEY };
    if (!force && hasSameBase && cached.version) {
      headers['If-None-Match'] = `"${cached.version}"`;
    }
    const reqUrl = force ? `${baseUrl}/catalog/city-aliases?_t=${Date.now()}` : `${baseUrl}/catalog/city-aliases`;
    const resp = await fetch(reqUrl, {
      method: 'GET',
      headers,
      cache: force ? 'no-store' : 'default',
      signal: ctrl.signal
    });
    if (resp.status === 304 && cached) {
      const saved = saveCachedCityAliases({ ...cached, version: cached.version || remoteVer }, baseUrl);
      return { ok: true, notModified: true, version: saved.version, count: saved.entries.length };
    }
    if (!resp.ok) {
      return { ok: false, reason: `http_${resp.status}`, count: getCityAliasesStats().count };
    }
    const data = await resp.json();
    if (!data || !Array.isArray(data.entries)) {
      return { ok: false, reason: 'bad_response', count: getCityAliasesStats().count };
    }
    const saved = saveCachedCityAliases(data, baseUrl);
    return { ok: true, updated: true, version: saved.version, count: saved.entries.length };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', count: getCityAliasesStats().count };
  } finally {
    clearTimeout(timer);
  }
}
let lastManualSyncBaseUrl = '';
const inflightAssets = new Map();
const inflightPacks = new Map();

export function resolveCatalogManifestBaseUrl(prefs = {}) {
  const custom = normalizeWorkerBaseUrl(prefs?.catalogWorkerUrl || '');
  if (custom) return custom;
  return normalizeWorkerBaseUrl(DEFAULT_CATALOG_BASE_URL);
}

export function resolveCatalogBaseUrl(prefs = {}) {
  if (prefs?.roCatalogEnabled !== true) return '';
  return resolveCatalogManifestBaseUrl(prefs);
}

// -------------------- Normalization, Synonyms & Fuzzy Matching --------------------
const NOISE_TOKENS = new Set([
  'costume', 'event', 'with', 'wearing', 'outfit', 'pokemon', 'poke', 'bg', 'lbg', 'sbg',
  'special', 'location', 'background', 'normal', 'form', 'version', 'ver', 'the', 'and', 'in', 'of', 'a',
  'イショウ', 'コスチューム', 'イベント', 'ポケモン', 'ハイケイ', 'ロケハイケイ', 'スペシャルハイケイ', 'ツウジョウ'
]);

// Synonym groups (each entry normalized via normalizeCatalogToken)
const SYNONYM_GROUPS = [
  ['hat', 'cap', 'ボウシ', 'ボウ', 'ハット', 'キャップ'],
  ['saree', 'sari', 'サリー'],
  ['kurta', 'クルタ'],
  ['scarf', 'muffler', 'マフラー', 'スカーフ'],
  ['sunglasses', 'shades', 'glasses', 'サングラス', 'メガネ'],
  ['crown', 'tiara', 'オウカン', 'クラウン', 'ティアラ'],
  ['shirt', 'tee', 'tshirt', 'シャツ', 'tシャツ', 'かりゆし', 'カリユシ'],
  ['balloon', 'flying', 'ソラトブ', 'フウセン', 'バルーン'],
  ['coat', 'jacket', 'コート', 'ジャケット'],
  ['hoodie', 'hooded', 'hood', 'パーカー', 'フード'],
  ['ribbon', 'bow', 'リボン'],
  ['flower', 'floral', 'blossom', 'ハナ', 'フラワー', 'ハナカザリ'],
  ['witch', 'wizard', 'マジョ', 'ウィッチ'],
  ['santa', 'holiday', 'christmas', 'xmas', 'サンタ', 'ホリデー', 'クリスマス'],
  ['detective', 'タンテイ', 'メイタンテイ'],
  ['safari', 'サファリ'],
  ['party', 'パーティ', 'パーティー'],
  ['world', 'wcs', 'worlds', 'ワールド'],
  ['raincoat', 'poncho', 'レインコート', 'ポンチョ'],
  ['kimono', 'yukata', 'キモノ', 'ユカタ'],
  ['visor', 'sunvisor', 'バイザー', 'サンバイザー'],
  ['afro', 'pokexciting', 'アフロ'],
  ['tophat', 'silkhat', 'シルクハット'],
  ['beanie', 'knit', 'ニット', 'ビーニー'],
  ['shiny', 'イロチガイ', 'イロチ', 'シャイニー'],
  ['sendai', 'センダイ', 'ジョウゼンジ', 'jozenji'],
  ['chiba', 'チバ', 'マクハリ', 'makuhari'],
  ['tennozu', 'テンノウズ'],
  ['tokyo', 'トウキョウ'],
  ['osaka', 'オオサカ'],
  ['fukuoka', 'フクオカ'],
  ['nagasaki', 'ナガサキ'],
  ['tainan', 'タイナン'],
  ['taipei', 'タイペイ'],
  ['yokohama', 'ヨコハマ']
];

const SYNONYM_CANON_MAP = new Map();
SYNONYM_GROUPS.forEach((grp, idx) => {
  const canon = `@syn${idx}`;
  for (const w of grp) {
    const k = String(w)
      .normalize('NFKC')
      .replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
      .toLowerCase()
      .replace(/\s+/g, '');
    if (k) SYNONYM_CANON_MAP.set(k, canon);
  }
});

export function normalizeCatalogToken(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .replace(/[ーｰ]/g, 'ー')
    .toLowerCase()
    .replace(/[_\-‐‑‒–—・/\\|()[\]{}.,:;!?'"`~@#%^&*+=<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactToken(raw) {
  return normalizeCatalogToken(raw).replace(/\s+/g, '');
}

function splitTokens(raw, { stripNoise = false, extraNoise = null } = {}) {
  const rawTokens = normalizeCatalogToken(raw)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (!stripNoise && !extraNoise) return rawTokens;
  return rawTokens.filter((t) => {
    if (stripNoise && NOISE_TOKENS.has(t)) return false;
    if (extraNoise && extraNoise.has(t)) return false;
    return true;
  });
}

function stripSpeciesFromCompact(comp, speciesCompList) {
  let out = comp;
  for (const sp of speciesCompList) {
    if (sp && sp.length >= 3 && out.includes(sp) && out.length > sp.length) {
      out = out.replaceAll(sp, '');
    }
  }
  return out;
}

function toSynonymCanon(tok) {
  return SYNONYM_CANON_MAP.get(tok) || tok;
}

// Fast bounded Levenshtein distance (returns maxDist + 1 if exceeded)
function boundedLevenshtein(a, b, maxDist = 2) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function areTokensFuzzyMatch(tokA, tokB) {
  if (tokA === tokB) return 1.0;
  if (toSynonymCanon(tokA) === toSynonymCanon(tokB)) return 0.96;
  const minLen = Math.min(tokA.length, tokB.length);
  if (minLen >= 4) {
    const maxD = minLen >= 7 ? 2 : 1;
    const d = boundedLevenshtein(tokA, tokB, maxD);
    if (d <= maxD) return d === 1 ? 0.85 : 0.75;
  }
  return 0;
}

function syncRoBgLabelsToStore(manifest) {
  if (!manifest || !Array.isArray(manifest.items)) return;
  const map = {};
  for (const m of manifest.items) {
    if (m && m.kind === 'bg' && m.id && m.label) {
      map[m.id] = m.label;
    }
  }
  setActiveRoBgLabels(map);
}

export function getCachedManifest() {
  if (memManifest) return memManifest;
  try {
    const raw = window.localStorage.getItem(MANIFEST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.items)) {
      memManifest = parsed;
      syncRoBgLabelsToStore(memManifest);
      return memManifest;
    }
  } catch {}
  return null;
}

export function needsThumbPackMigrationSync(manifest, baseUrlInput) {
  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl || !manifest || manifest.baseUrl !== baseUrl || !manifest.fetchedAt) return false;
  // Legacy caches saved prior to thumb-pack support lack packSchema / thumbPacks -> run one-time migration sync
  return Number(manifest.packSchema) !== 1 || !Object.prototype.hasOwnProperty.call(manifest, 'thumbPacks');
}

function saveCachedManifest(manifest, baseUrl) {
  const record = {
    baseUrl,
    packSchema: 1,
    version: String(manifest.version || '0'),
    updatedAt: String(manifest.updatedAt || ''),
    aliasesVersion: typeof manifest.aliasesVersion === 'string' ? manifest.aliasesVersion.trim() : '',
    fetchedAt: Date.now(),
    items: Array.isArray(manifest.items) ? manifest.items : [],
    thumbPacks: manifest?.thumbPacks && typeof manifest.thumbPacks === 'object' ? manifest.thumbPacks : {}
  };
  memManifest = record;
  syncRoBgLabelsToStore(record);
  clearResolvedMetaForBase(baseUrl);
  try {
    window.localStorage.setItem(MANIFEST_STORAGE_KEY, JSON.stringify(record));
  } catch {}
  return record;
}

const MANIFEST_REVALIDATE_TTL_MS = 5 * 60 * 1000;

export async function syncCatalogManifest(baseUrlInput, { force = false, ifMissingOnly = false, manual = false, skipCityAliases = false, revalidate = false } = {}) {
  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) return { ok: false, reason: 'no_url', manifest: getCachedManifest() };

  const cached = getCachedManifest();
  const hasSameBaseCache = Boolean(cached && cached.baseUrl === baseUrl && cached.fetchedAt);
  const needsPackMigration = hasSameBaseCache && needsThumbPackMigrationSync(cached, baseUrl);
  const needsRevalidate = Boolean(
    revalidate &&
    hasSameBaseCache &&
    (Date.now() - Number(cached.fetchedAt || 0) >= MANIFEST_REVALIDATE_TTL_MS)
  );

  if (manual && lastManualSyncBaseUrl === baseUrl) {
    const elapsed = Date.now() - lastManualSyncAt;
    if (elapsed < MANUAL_REFRESH_COOLDOWN_MS) {
      return {
        ok: false,
        reason: 'cooldown',
        cooldownRemainingMs: MANUAL_REFRESH_COOLDOWN_MS - elapsed,
        manifest: cached
      };
    }
  }

  // Manual-first KV conservation (Plan A): reuse local cached manifest unless force: true,
  // ETag revalidate window elapsed, or legacy pre-pack cache requires one-time migration sync.
  if (!force && !needsRevalidate && hasSameBaseCache && !needsPackMigration) {
    if (!skipCityAliases && needsCityAliasesSync(cached, baseUrl)) {
      await syncCityAliasesIfNeeded(baseUrl, cached, { force: false }).catch(() => {});
    }
    return { ok: true, fromCache: true, manifest: cached };
  }

  const prevVersion = hasSameBaseCache ? String(cached.version || '') : '';
  const prevItems = hasSameBaseCache && Array.isArray(cached.items) ? cached.items : [];
  const prevCount = prevItems.length;
  const prevIdSet = new Set(prevItems.map((it) => it && it.id).filter(Boolean));

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers = { 'X-Catalog-Key': CATALOG_CLIENT_KEY };
    // Omit If-None-Match during one-time pack migration so we receive full JSON including thumbPacks
    if (!force && !needsPackMigration && hasSameBaseCache && cached.version) {
      headers['If-None-Match'] = `"${cached.version}"`;
    }
    // Bypass 120s browser HTTP cache on manual refresh (force: true)
    const reqUrl = force ? `${baseUrl}/catalog/manifest?_t=${Date.now()}` : `${baseUrl}/catalog/manifest`;
    const resp = await fetch(reqUrl, {
      method: 'GET',
      headers,
      cache: force ? 'no-store' : 'default',
      signal: ctrl.signal
    });
    if (resp.status === 304 && cached) {
      cached.fetchedAt = Date.now();
      saveCachedManifest(cached, baseUrl);
      if (!skipCityAliases && needsCityAliasesSync(cached, baseUrl)) {
        await syncCityAliasesIfNeeded(baseUrl, cached, { force: false }).catch(() => {});
      }
      if (manual) {
        lastManualSyncAt = Date.now();
        lastManualSyncBaseUrl = baseUrl;
      }
      return {
        ok: true,
        updated: false,
        notModified: true,
        prevCount,
        newCount: cached.items.length,
        addedCount: 0,
        removedCount: 0,
        manifest: cached
      };
    }
    if (resp.status === 403) return { ok: false, reason: 'auth', manifest: cached };
    if (resp.status === 429) return { ok: false, reason: 'rate_limit', manifest: cached };
    if (!resp.ok) return { ok: false, reason: `http_${resp.status}`, manifest: cached };
    const data = await resp.json();
    if (!data || !Array.isArray(data.items)) {
      return { ok: false, reason: 'bad_response', manifest: cached };
    }
    // Guard against an empty/sharply-shrunken manifest wiping the local cache
    // and purging catalog images (e.g. server-side reset or partial publish).
    if (data.items.length === 0) {
      return { ok: false, reason: 'empty_manifest', manifest: cached };
    }
    if (prevCount >= 10 && data.items.length < prevCount / 2) {
      return { ok: false, reason: 'manifest_shrink', manifest: cached };
    }
    const saved = saveCachedManifest(data, baseUrl);
    const aliasSync = skipCityAliases ? null : await syncCityAliasesIfNeeded(baseUrl, saved, { force: false }).catch(() => null);
    if (hasSameBaseCache && prevItems.length > 0) {
      purgeRemovedManifestAssets(prevItems, saved.items).catch(() => {});
    }
    if (manual) {
      lastManualSyncAt = Date.now();
      lastManualSyncBaseUrl = baseUrl;
    }
    const sameVer = Boolean(prevVersion && prevVersion === saved.version);
    const newCount = saved.items.length;
    const nextIdSet = new Set(saved.items.map((it) => it && it.id).filter(Boolean));
    let addedCount = 0;
    let removedCount = 0;
    if (hasSameBaseCache) {
      for (const id of nextIdSet) {
        if (!prevIdSet.has(id)) addedCount++;
      }
      for (const id of prevIdSet) {
        if (!nextIdSet.has(id)) removedCount++;
      }
    } else {
      addedCount = newCount;
    }
    return {
      ok: true,
      updated: !sameVer,
      notModified: sameVer,
      prevCount,
      newCount,
      addedCount,
      removedCount,
      cityAliasesUpdated: Boolean(aliasSync?.updated),
      cityAliasesCount: getCityAliasesStats().count,
      manifest: saved
    };
  } catch (err) {
    return {
      ok: false,
      reason: err?.name === 'AbortError' ? 'timeout' : 'network',
      manifest: cached
    };
  } finally {
    clearTimeout(timer);
  }
}

function scoreAliasMatch(candidate, queries, queryTokens, { speciesCompList = [], extraNoise = null } = {}) {
  const rawAliases = [candidate.label, ...(Array.isArray(candidate.aliases) ? candidate.aliases : [])].filter(Boolean);
  const qTokArr = Array.from(queryTokens);
  let best = 0;

  for (const alias of rawAliases) {
    const aNorm = normalizeCatalogToken(alias);
    const aComp = compactToken(alias);
    if (!aNorm || !aComp) continue;
    const aCore = stripSpeciesFromCompact(aComp, speciesCompList);
    const aTokens = splitTokens(alias, { stripNoise: true, extraNoise });
    const aTokensAll = aTokens.length ? aTokens : splitTokens(alias);

    for (const q of queries) {
      const qNorm = normalizeCatalogToken(q);
      const qComp = compactToken(q);
      if (!qNorm || !qComp) continue;
      const qCore = stripSpeciesFromCompact(qComp, speciesCompList);

      if (qComp === aComp || qNorm === aNorm || (qCore.length >= 2 && aCore.length >= 2 && qCore === aCore)) {
        best = Math.max(best, 100);
        continue;
      }
      if (toSynonymCanon(qCore) === toSynonymCanon(aCore) && qCore.length >= 2) {
        best = Math.max(best, 94);
        continue;
      }
      if (aCore.length >= 3 && qCore.includes(aCore)) {
        best = Math.max(best, 85);
      } else if (qCore.length >= 3 && aCore.includes(qCore)) {
        best = Math.max(best, 76);
      } else if (aCore.length >= 4 && qCore.length >= 4) {
        const maxD = Math.min(aCore.length, qCore.length) >= 7 ? 2 : 1;
        const d = boundedLevenshtein(aCore, qCore, maxD);
        if (d <= maxD) {
          best = Math.max(best, d === 1 ? 82 : 70);
        }
      }
    }

    if (aTokensAll.length > 0 && qTokArr.length > 0) {
      const GENERIC_COSTUME_TOKS = new Set(['hat', 'cap', 'shirt', 'costume', 'outfit', 'attire', 'female', 'male', 'mini', 'pikachu']);
      let hitWeighted = 0;
      let totalWeight = 0;
      let specificHits = 0;
      for (const at of aTokensAll) {
        const canon = toSynonymCanon(at);
        const w = GENERIC_COSTUME_TOKS.has(at) || GENERIC_COSTUME_TOKS.has(canon) ? 0.35 : 1.0;
        totalWeight += w;
        let tokBest = 0;
        for (const qt of qTokArr) {
          const m = areTokensFuzzyMatch(at, qt);
          if (m > tokBest) tokBest = m;
        }
        if (tokBest > 0) {
          hitWeighted += tokBest * w;
          if (w >= 1.0 && tokBest >= 0.85) specificHits++;
        }
      }
      if (hitWeighted > 0 && totalWeight > 0) {
        const ratio = hitWeighted / totalWeight;
        // Require at least one non-generic token hit to cross high-confidence threshold
        const capScore = specificHits === 0 ? 52 : 90;
        const sc = Math.min(capScore, Math.round(48 + ratio * 42));
        best = Math.max(best, sc);
      }
    }
  }
  return best;
}

export function resolveItemAssetKeys(catalogItem, shiny = false) {
  if (!catalogItem) {
    return {
      thumbKey: '',
      stdKey: '',
      v: 1,
      hasNormal: false,
      hasShiny: false,
      isShinyAsset: false,
      usedNormalFallback: false,
      missingAsset: true
    };
  }
  const hasNormal = Boolean(catalogItem.thumbKey || catalogItem.stdKey);
  const hasShiny = Boolean(catalogItem.shinyThumbKey || catalogItem.shinyStdKey);
  const wantShiny = Boolean(shiny);

  if (wantShiny) {
    if (hasShiny) {
      return {
        thumbKey: catalogItem.shinyThumbKey || catalogItem.shinyStdKey || '',
        stdKey: catalogItem.shinyStdKey || catalogItem.shinyThumbKey || '',
        v: Number(catalogItem.v) || 1,
        hasNormal,
        hasShiny,
        isShinyAsset: true,
        usedNormalFallback: false,
        missingAsset: false
      };
    }
    if (hasNormal) {
      return {
        thumbKey: catalogItem.thumbKey || catalogItem.stdKey || '',
        stdKey: catalogItem.stdKey || catalogItem.thumbKey || '',
        v: Number(catalogItem.v) || 1,
        hasNormal,
        hasShiny,
        isShinyAsset: false,
        usedNormalFallback: true,
        missingAsset: false
      };
    }
  } else if (hasNormal) {
    return {
      thumbKey: catalogItem.thumbKey || catalogItem.stdKey || '',
      stdKey: catalogItem.stdKey || catalogItem.thumbKey || '',
      v: Number(catalogItem.v) || 1,
      hasNormal,
      hasShiny,
      isShinyAsset: false,
      usedNormalFallback: false,
      missingAsset: false
    };
  }

  return {
    thumbKey: '',
    stdKey: '',
    v: Number(catalogItem.v) || 1,
    hasNormal,
    hasShiny,
    isShinyAsset: false,
    usedNormalFallback: false,
    missingAsset: true
  };
}

export function pairCostumeCatalogItemsForDex(manifest, dex) {
  if (!manifest || !Array.isArray(manifest.items) || !Number(dex)) return [];
  const raw = manifest.items.filter((it) => it && it.kind === 'costume' && Number(it.dex) === Number(dex));
  if (!raw.length) return [];

  const groups = [];
  const byKey = new Map();
  for (const it of raw) {
    const normLbl = compactToken(it.label || (Array.isArray(it.aliases) ? it.aliases[0] : '') || it.id);
    const gKey = normLbl || it.id;
    let grp = byKey.get(gKey);
    if (!grp) {
      grp = {
        key: gKey,
        label: it.label || '',
        aliases: Array.isArray(it.aliases) ? [...it.aliases] : [],
        normalItem: null,
        shinyItem: null,
        items: []
      };
      byKey.set(gKey, grp);
      groups.push(grp);
    } else if (Array.isArray(it.aliases)) {
      for (const a of it.aliases) {
        if (a && !grp.aliases.includes(a)) grp.aliases.push(a);
      }
    }
    grp.items.push(it);
    if ((it.thumbKey || it.stdKey) && !grp.normalItem) grp.normalItem = it;
    if ((it.shinyThumbKey || it.shinyStdKey) && !grp.shinyItem) grp.shinyItem = it;
  }
  return groups;
}

export function resolveCostumeVariantForShiny(manifest, { dex, currentItemId = '', currentLabel = '', shiny = false } = {}) {
  const groups = pairCostumeCatalogItemsForDex(manifest, dex);
  if (!groups.length) return null;

  let grp = null;
  if (currentItemId) {
    grp = groups.find((g) => g.items.some((it) => it.id === currentItemId)) || null;
  }
  if (!grp && currentLabel) {
    const targetKey = compactToken(currentLabel);
    grp = groups.find((g) => g.key === targetKey) || null;
  }
  if (!grp) return null;

  const targetItem = shiny ? (grp.shinyItem || grp.normalItem) : grp.normalItem;
  if (!targetItem) return { missingForMode: true, label: grp.label };

  const k = resolveItemAssetKeys(targetItem, shiny);
  if (k.missingAsset) return { missingForMode: true, label: grp.label };
  return {
    missingForMode: false,
    item: targetItem,
    keys: k,
    label: targetItem.label || grp.label
  };
}

function compareCatalogLabelAsc(aLabel, bLabel, aId = '', bId = '') {
  const cmp = String(aLabel || '').localeCompare(String(bLabel || ''), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
  if (cmp !== 0) return cmp;
  return String(aId || '').localeCompare(String(bId || ''));
}

const FEMALE_COSTUME_RE = /\(\s*female(?:\s+[^)]*)?\s*\)|\bfemale\b|♀|(?:^|[^ァ-ヶーぁ-ん])(?:メス|めす)|ハート尻尾/i;
const MALE_COSTUME_LABEL_RE = /\(\s*male(?:\s+[^)]*)?\s*\)|\bmale\s+only\b|♂|(?:^|[^ァ-ヶーぁ-ん])(?:オス|おす)(?:$|[^ァ-ヶーぁ-ん])/i;
const MALE_COSTUME_ALIAS_RE = /\(\s*male(?:\s+[^)]*)?\s*\)|\bmale\b|♂|(?:^|[^ァ-ヶーぁ-ん])(?:オス|おす)(?:$|[^ァ-ヶーぁ-ん])/i;

export function isFemaleCatalogCostume(item) {
  if (!item || typeof item !== 'object') return false;
  if (FEMALE_COSTUME_RE.test(String(item.label || ''))) return true;
  if (Array.isArray(item.aliases)) {
    return item.aliases.some((a) => FEMALE_COSTUME_RE.test(String(a || '')));
  }
  return false;
}

export function isMaleCatalogCostume(item) {
  if (!item || typeof item !== 'object') return false;
  if (isFemaleCatalogCostume(item)) return false;
  if (MALE_COSTUME_LABEL_RE.test(String(item.label || ''))) return true;
  if (Array.isArray(item.aliases)) {
    return item.aliases.some((a) => {
      const s = String(a || '');
      return !FEMALE_COSTUME_RE.test(s) && MALE_COSTUME_ALIAS_RE.test(s);
    });
  }
  return false;
}

function costumeGenderBaseKey(label) {
  return compactToken(String(label || '').replace(/\s*\(\s*(?:female|male(?:\s+shiny)?(?:\s+only)?)\s*\)\s*/ig, ''));
}

export function resolveCostumeVariantForGender(manifest, { dex, currentItemId = '', currentLabel = '', shiny = false, gender = '' } = {}) {
  if (gender !== 'm' && gender !== 'f') return null;
  const groups = pairCostumeCatalogItemsForDex(manifest, dex);
  if (!groups.length) return null;

  let curGrp = null;
  if (currentItemId) {
    curGrp = groups.find((g) => g.items.some((it) => it.id === currentItemId)) || null;
  }
  if (!curGrp && currentLabel) {
    const targetKey = compactToken(currentLabel);
    curGrp = groups.find((g) => g.key === targetKey) || null;
  }
  if (!curGrp) return null;

  const curIsFemale = isFemaleCatalogCostume(curGrp);
  if ((gender === 'f' && curIsFemale) || (gender === 'm' && !curIsFemale)) return null;

  const curBase = costumeGenderBaseKey(curGrp.label);
  if (!curBase) return null;

  const sibling = groups.find((g) => {
    if (g === curGrp) return false;
    if (costumeGenderBaseKey(g.label) !== curBase) return false;
    return gender === 'f' ? isFemaleCatalogCostume(g) : !isFemaleCatalogCostume(g);
  });
  if (!sibling) return null;

  const targetItem = shiny ? (sibling.shinyItem || sibling.normalItem) : sibling.normalItem;
  if (!targetItem) return null;
  const k = resolveItemAssetKeys(targetItem, shiny);
  if (k.missingAsset) return null;
  return {
    item: targetItem,
    keys: k,
    label: targetItem.label || sibling.label,
    usedNormalFallback: Boolean(shiny && !sibling.shinyItem && sibling.normalItem)
  };
}

export function filterCatalogCostumesForPicker(manifest, { dex, shiny = false, query = '', shinyOnly = false, gender = '' } = {}) {
  const groups = pairCostumeCatalogItemsForDex(manifest, dex);
  if (!groups.length) {
    return {
      items: [],
      totalForDex: 0,
      visibleTotalBeforeQuery: 0,
      shinyRegisteredCount: 0,
      normalFallbackCount: 0
    };
  }

  const qRaw = String(query || '').trim();
  const qTokens = qRaw ? new Set(splitTokens(qRaw, { stripNoise: true })) : null;
  const qNorm = qRaw ? normalizeCatalogToken(qRaw) : '';
  const { extraTermChecks } = qRaw ? expandQueriesWithCityAliases([qRaw]) : { extraTermChecks: [] };

  const matchesQuery = (grp) => {
    if (!qRaw) return true;
    const hay = normalizeCatalogToken([grp.label, ...(grp.aliases || [])].join(' '));
    if (hay.includes(qNorm)) return true;
    if (extraTermChecks.length && matchCatalogItemWithCityTerms({ label: grp.label, aliases: grp.aliases }, extraTermChecks) > 0) {
      return true;
    }
    const sc = scoreAliasMatch({ label: grp.label, aliases: grp.aliases }, [qRaw], qTokens || new Set());
    return sc >= 55;
  };

  // Filter by selected gender (v1.8.1):
  //   - 'm': exclude female-labeled / female-only costumes
  //   - 'f': exclude male-only costumes and male counterparts that have a dedicated (Female) sibling
  //   - '' : show all costumes
  let genderGroups = groups;
  if (gender === 'm') {
    genderGroups = groups.filter((g) => !isFemaleCatalogCostume(g));
  } else if (gender === 'f') {
    const femaleBaseSet = new Set();
    for (const g of groups) {
      if (isFemaleCatalogCostume(g)) {
        const bk = costumeGenderBaseKey(g.label);
        if (bk) femaleBaseSet.add(bk);
      }
    }
    genderGroups = groups.filter((g) => {
      if (isMaleCatalogCostume(g)) return false;
      if (isFemaleCatalogCostume(g)) return true;
      const bk = costumeGenderBaseKey(g.label);
      return !(bk && femaleBaseSet.has(bk));
    });
  }

  // Determine base candidates valid for current shiny + gender state (before keyword query)
  const shinyRegisteredCount = genderGroups.filter((g) => Boolean(g.shinyItem)).length;
  const normalFallbackCount = genderGroups.filter((g) => !g.shinyItem && Boolean(g.normalItem)).length;

  const sortGroupsByName = (arr) =>
    [...arr].sort((a, b) => compareCatalogLabelAsc(a.label, b.label, a.key, b.key));

  let modeGroups;
  if (shiny) {
    // Spec 4.2: When Shiny is ON, keep shiny-registered group before normal-fallback group, each sorted by name.
    const withShiny = sortGroupsByName(genderGroups.filter((g) => Boolean(g.shinyItem)));
    const normalOnly = sortGroupsByName(genderGroups.filter((g) => !g.shinyItem && Boolean(g.normalItem)));
    modeGroups = shinyOnly ? withShiny : [...withShiny, ...normalOnly];
  } else {
    // Spec 4.2: When Shiny is OFF, show costumes that have a normal image, sorted by name.
    modeGroups = sortGroupsByName(genderGroups.filter((g) => Boolean(g.normalItem)));
  }

  const resolvedItems = modeGroups
    .filter(matchesQuery)
    .map((grp) => {
      const targetItem = shiny ? (grp.shinyItem || grp.normalItem) : grp.normalItem;
      const keys = resolveItemAssetKeys(targetItem, shiny);
      return {
        groupKey: grp.key,
        item: targetItem,
        label: targetItem.label || grp.label,
        aliases: grp.aliases,
        keys,
        hasShinyAsset: Boolean(grp.shinyItem),
        usedNormalFallback: Boolean(shiny && !grp.shinyItem && grp.normalItem)
      };
    })
    .filter((x) => !x.keys.missingAsset);

  return {
    items: resolvedItems,
    totalForDex: groups.length,
    visibleTotalBeforeQuery: modeGroups.length,
    shinyRegisteredCount,
    normalFallbackCount
  };
}

export function filterCatalogBgsForPicker(manifest, { bgKind = 'none', query = '' } = {}) {
  const allRoBgs = manifest && Array.isArray(manifest.items)
    ? manifest.items.filter((it) => it && it.kind === 'bg')
    : [];
  if (!allRoBgs.length) {
    return { items: [], totalAll: 0, totalForKind: 0 };
  }

  const byKind = (bgKind === 'location' || bgKind === 'special')
    ? allRoBgs.filter((it) => !it.bgKind || it.bgKind === bgKind)
    : allRoBgs;
  const baseList = [...(byKind.length > 0 ? byKind : allRoBgs)].sort((a, b) =>
    compareCatalogLabelAsc(a?.label, b?.label, a?.id, b?.id)
  );

  const qRaw = String(query || '').trim();
  if (!qRaw) {
    return { items: baseList, totalAll: allRoBgs.length, totalForKind: baseList.length };
  }

  const qNorm = normalizeCatalogToken(qRaw);
  const origQTokens = new Set(splitTokens(qRaw, { stripNoise: false }));
  const { extraTermChecks } = expandQueriesWithCityAliases([qRaw]);
  const matched = baseList.filter((it) => {
    const hay = normalizeCatalogToken([it.label, ...(Array.isArray(it.aliases) ? it.aliases : [])].join(' '));
    if (qNorm && hay.includes(qNorm)) return true;
    if (extraTermChecks.length && matchCatalogItemWithCityTerms(it, extraTermChecks) > 0) return true;
    const sc = scoreAliasMatch(it, [qRaw], origQTokens);
    return sc >= 55;
  });

  return { items: matched, totalAll: allRoBgs.length, totalForKind: baseList.length };
}

export function matchCatalogForCsvRow(manifest, { dex, pokemonNames = [], form, formLabel, gender = '', shiny, bg, note, imageCol, bgImageCol }) {
  const result = {
    costume: { status: 'none', best: null, candidates: [], rescuedFromNormal: false },
    bg: { status: 'none', best: null, candidates: [] }
  };
  if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) {
    return result;
  }

  const speciesCompList = (Array.isArray(pokemonNames) ? pokemonNames : [])
    .map((n) => compactToken(n))
    .filter((s) => s.length >= 2);
  const speciesNoiseSet = new Set(speciesCompList);

  // 1. Costume match (mandatory anchor: dex)
  const isExplicitCostume =
    form === 'costume' ||
    Boolean(formLabel) ||
    Boolean(imageCol) ||
    (form && !['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin'].includes(form));

  // Form=Normal rescue: also check when Note exists and dex has registered costumes
  const canRescueNormal = (!form || form === 'normal') && Boolean(note) && Number(dex) > 0;

  if ((isExplicitCostume || canRescueNormal) && Number(dex) > 0) {
    const allCostumesForDex = manifest.items.filter((it) => it.kind === 'costume' && Number(it.dex) === Number(dex));
    // Safety: when shiny=false, never match shiny-only items
    const costumeItems = shiny
      ? allCostumesForDex
      : allCostumesForDex.filter((it) => Boolean(it.thumbKey || it.stdKey));

    if (costumeItems.length > 0) {
      const queries = [
        formLabel,
        form && form !== 'costume' && form !== 'normal' ? form : '',
        note,
        String(imageCol || '').replace(/\.[^.]+$/, '')
      ].filter(Boolean);
      const qTokens = new Set();
      queries.forEach((q) => splitTokens(q, { stripNoise: true, extraNoise: speciesNoiseSet }).forEach((tok) => qTokens.add(tok)));

      let matchedByAlias = false;
      const minThreshold = isExplicitCostume ? 55 : 74; // Stricter threshold for Form=Normal Note rescue

      if (queries.length > 0) {
        const { extraTermChecks: costumeCityChecks } = isExplicitCostume
          ? expandQueriesWithCityAliases(queries)
          : { extraTermChecks: [] };
        // Pre-scan which base labels have a dedicated "(Female)" sibling in this dex
        const femaleBaseLabelSet = new Set();
        for (const it of costumeItems) {
          const lbl = String(it.label || '').trim();
          if (/\(female\)/i.test(lbl)) {
            const baseComp = compactToken(lbl.replace(/\s*\(female\)\s*/ig, ''));
            if (baseComp) femaleBaseLabelSet.add(baseComp);
          }
        }
        const primaryQuery = String(formLabel || '').trim();
        const pqNorm = normalizeCatalogToken(primaryQuery);
        const pqComp = compactToken(primaryQuery);

        const scored = costumeItems
          .map((item) => {
            const rawScore = scoreAliasMatch(item, queries, qTokens, {
              speciesCompList,
              extraNoise: speciesNoiseSet
            });
            const dictScore = costumeCityChecks.length ? matchCatalogItemWithCityTerms(item, costumeCityChecks) : 0;
            const baseScore = Math.max(rawScore, dictScore);
            const hasShinyAsset = Boolean(item.shinyThumbKey || item.shinyStdKey);
            // Shiny boost breaks ties in favor of items that have a real shiny costume asset
            const shinyBonus = shiny && hasShinyAsset && baseScore >= minThreshold ? 6 : 0;

            const itemLbl = String(item.label || '').trim();
            const itemLblNorm = normalizeCatalogToken(itemLbl);
            const itemLblComp = compactToken(itemLbl);
            const itemBaseComp = costumeGenderBaseKey(itemLbl);
            const isFemaleItem = isFemaleCatalogCostume(item);
            const isMaleItem = isMaleCatalogCostume(item);
            const hasFemaleCounterpart = !isFemaleItem && femaleBaseLabelSet.has(itemBaseComp);

            const exactLabelMatch = Boolean(pqComp && (itemLblComp === pqComp || itemLblNorm === pqNorm));
            const exactBaseMatch = Boolean(pqComp && itemBaseComp === pqComp);

            let genderAdj = 0;
            if (gender === 'f') {
              if (isFemaleItem) genderAdj = 14;
              else if (isMaleItem) genderAdj = -14;
              else if (exactLabelMatch && !hasFemaleCounterpart) genderAdj = 12; // Unisex / single-entry costume
              else genderAdj = -14;
            } else if (gender === 'm') {
              genderAdj = isFemaleItem ? -14 : (isMaleItem ? 12 : 8);
            } else {
              // Unspecified gender: strongly favor exact non-female label match over (Female) or substring matches
              if (exactLabelMatch && !isFemaleItem) genderAdj = 14;
              else if (isFemaleItem) genderAdj = -4;
            }

            const exactFemaleBase = Boolean(gender === 'f' && isFemaleItem && exactBaseMatch);
            const effectiveBaseScore = exactFemaleBase ? Math.max(baseScore, 100) : baseScore;
            const genderMismatch =
              (gender === 'm' && isFemaleItem) ||
              (gender === 'f' && (isMaleItem || (!isFemaleItem && hasFemaleCounterpart)));
            const exactBonus = (exactLabelMatch || exactFemaleBase) ? 12 : 0;
            return {
              item,
              baseScore: effectiveBaseScore,
              score: effectiveBaseScore + shinyBonus + genderAdj + exactBonus,
              hasShinyAsset,
              genderMismatch
            };
          })
          .filter((x) => x.baseScore >= minThreshold)
          .sort((a, b) => b.score - a.score);

        // Deduplicate candidates sharing the exact same normalized label (keeps highest-scoring entry)
        const dedupScored = [];
        const seenLbl = new Set();
        for (const s of scored) {
          const lk = String(s.item.label || '').trim().toLowerCase();
          if (lk && seenLbl.has(lk)) continue;
          if (lk) seenLbl.add(lk);
          dedupScored.push(s);
        }
        scored.length = 0;
        scored.push(...dedupScored);

        if (scored.length === 1) {
          const only = scored[0];
          result.costume = only.genderMismatch
            ? {
                status: 'ambiguous',
                best: null,
                candidates: [only.item],
                rescuedFromNormal: !isExplicitCostume
              }
            : {
                status: 'matched',
                best: only.item,
                candidates: [only.item],
                rescuedFromNormal: !isExplicitCostume
              };
          matchedByAlias = true;
        } else if (scored.length > 1) {
          const top = scored[0];
          const second = scored[1];
          if (!top.genderMismatch && top.baseScore >= 92 && top.score - second.score >= 12) {
            result.costume = {
              status: 'matched',
              best: top.item,
              candidates: scored.slice(0, 6).map((s) => s.item),
              rescuedFromNormal: !isExplicitCostume
            };
          } else {
            result.costume = {
              status: 'ambiguous',
              best: null,
              candidates: scored.slice(0, 6).map((s) => s.item),
              rescuedFromNormal: !isExplicitCostume
            };
          }
          matchedByAlias = true;
        }
      }
      // Fallback: if form is explicitly costume (or had costume label) but no alias hit, offer dex-matched candidates for 1-tap pick
      if (!matchedByAlias && (form === 'costume' || Boolean(formLabel))) {
        const ordered = shiny
          ? [
              ...costumeItems.filter((it) => Boolean(it.shinyThumbKey || it.shinyStdKey)),
              ...costumeItems.filter((it) => !(it.shinyThumbKey || it.shinyStdKey))
            ]
          : costumeItems;
        result.costume = {
          status: 'ambiguous',
          best: null,
          candidates: ordered.slice(0, 8),
          rescuedFromNormal: false
        };
      }
    }
  }

  // 2. Background match (mandatory anchor: bg === location | special)
  if (bg === 'location' || bg === 'special') {
    const bgItems = manifest.items.filter((it) => it.kind === 'bg' && (!it.bgKind || it.bgKind === bg));
    if (bgItems.length > 0) {
      const bgFileClean = String(bgImageCol || '')
        .replace(/\.[^.]+$/, '')
        .replace(/^bg[_\-\s]+/i, '')
        .replace(/^(?:special|location)[_\-\s]+/i, '');
      const speciesQueries = bg === 'special' && Array.isArray(pokemonNames) ? pokemonNames.filter(Boolean) : [];
      const rawQueries = [note, formLabel, bgFileClean, ...speciesQueries].filter(Boolean);
      const { extraTermChecks } = expandQueriesWithCityAliases(rawQueries);
      const qTokens = new Set();
      rawQueries.forEach((q) => splitTokens(q, { stripNoise: true }).forEach((tok) => qTokens.add(tok)));

      let matchedByAlias = false;
      if (rawQueries.length > 0) {
        const scored = bgItems
          .map((item) => {
            const rawScore = scoreAliasMatch(item, rawQueries, qTokens);
            const dictScore = extraTermChecks.length ? matchCatalogItemWithCityTerms(item, extraTermChecks) : 0;
            return { item, score: Math.max(rawScore, dictScore) };
          })
          .filter((x) => x.score >= 55)
          .sort((a, b) => b.score - a.score);

        if (scored.length === 1) {
          result.bg = { status: 'matched', best: scored[0].item, candidates: scored.map((s) => s.item) };
          matchedByAlias = true;
        } else if (scored.length > 1) {
          const top = scored[0];
          const second = scored[1];
          if (top.score >= 92 && top.score - second.score >= 12) {
            result.bg = { status: 'matched', best: top.item, candidates: scored.slice(0, 6).map((s) => s.item) };
          } else {
            result.bg = { status: 'ambiguous', best: null, candidates: scored.slice(0, 6).map((s) => s.item) };
          }
          matchedByAlias = true;
        }
      }
      // Fallback: when Note is blank (e.g. ChatGPT omitted city) or no alias hit, present registered BGs of this kind for 1-tap selection
      if (!matchedByAlias) {
        result.bg = { status: 'ambiguous', best: null, candidates: bgItems.slice(0, 10) };
      }
    }
  }

  return result;
}

// -------------------- Cache Storage + LRU Management --------------------
function cacheSyntheticUrl(assetKey, v = 1) {
  return `https://ro-cache.local/asset/${encodeURIComponent(assetKey)}?v=${Number(v) || 1}`;
}

function loadLruMap() {
  try {
    const raw = window.localStorage.getItem(LRU_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLruMap(map) {
  try {
    window.localStorage.setItem(LRU_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function touchLruEntry(assetKey, v, bytes) {
  const map = loadLruMap();
  map[assetKey] = {
    v: Number(v) || 1,
    bytes: Number(bytes) || 0,
    lastUsedAt: Date.now()
  };
  saveLruMap(map);
}

export function getRoCacheStats() {
  const map = loadLruMap();
  const entries = Object.values(map);
  const totalBytes = entries.reduce((sum, e) => sum + (Number(e.bytes) || 0), 0);
  return { count: entries.length, totalBytes };
}

export async function pruneRoAssetCache(protectedKeys = new Set()) {
  const map = loadLruMap();
  const keys = Object.keys(map);
  if (!keys.length) return { evicted: 0, remaining: 0 };

  let totalBytes = keys.reduce((s, k) => s + (Number(map[k]?.bytes) || 0), 0);
  if (keys.length <= LRU_MAX_ENTRIES && totalBytes <= LRU_MAX_BYTES) {
    return { evicted: 0, remaining: keys.length };
  }

  const evictable = keys
    .filter((k) => !protectedKeys.has(k))
    .sort((a, b) => (Number(map[a]?.lastUsedAt) || 0) - (Number(map[b]?.lastUsedAt) || 0));

  let cache = null;
  try {
    if ('caches' in window) cache = await window.caches.open(RO_ASSET_CACHE_NAME);
  } catch {}

  let evicted = 0;
  let remainingCount = keys.length;
  for (const k of evictable) {
    if (remainingCount <= LRU_MAX_ENTRIES && totalBytes <= LRU_MAX_BYTES) break;
    const entry = map[k];
    if (cache && entry) {
      try {
        await cache.delete(cacheSyntheticUrl(k, entry.v));
      } catch {}
    }
    deleteActiveRoAsset(k);
    totalBytes -= Number(entry?.bytes) || 0;
    delete map[k];
    remainingCount--;
    evicted++;
  }
  saveLruMap(map);
  return { evicted, remaining: remainingCount };
}

export async function clearUnusedRoCache(protectedKeys = new Set()) {
  const map = loadLruMap();
  let cache = null;
  try {
    if ('caches' in window) cache = await window.caches.open(RO_ASSET_CACHE_NAME);
  } catch {}

  let evicted = 0;
  for (const k of Object.keys(map)) {
    if (protectedKeys.has(k)) continue;
    if (cache) {
      try {
        await cache.delete(cacheSyntheticUrl(k, map[k]?.v));
      } catch {}
    }
    deleteActiveRoAsset(k);
    delete map[k];
    evicted++;
  }
  saveLruMap(map);
  return { evicted, remaining: Object.keys(map).length };
}

async function deleteAssetFromCache(assetKey) {
  if (!assetKey) return;
  deleteActiveRoAsset(assetKey);
  const map = loadLruMap();
  const entry = map[assetKey];
  if (entry) {
    delete map[assetKey];
    saveLruMap(map);
  }
  if (!('caches' in window)) return;
  try {
    const cache = await window.caches.open(RO_ASSET_CACHE_NAME);
    if (entry) {
      await cache.delete(cacheSyntheticUrl(assetKey, entry.v));
    }
    const targetPrefix = `https://ro-cache.local/asset/${encodeURIComponent(assetKey)}`;
    const reqs = await cache.keys();
    for (const req of reqs) {
      if (req.url === targetPrefix || req.url.startsWith(`${targetPrefix}?`)) {
        await cache.delete(req);
      }
    }
  } catch {}
}

async function purgeRemovedManifestAssets(prevItems, nextItems) {
  const prevKeys = new Set();
  for (const it of prevItems || []) {
    if (it?.thumbKey) prevKeys.add(it.thumbKey);
    if (it?.stdKey) prevKeys.add(it.stdKey);
    if (it?.shinyThumbKey) prevKeys.add(it.shinyThumbKey);
    if (it?.shinyStdKey) prevKeys.add(it.shinyStdKey);
  }
  if (!prevKeys.size) return 0;
  const nextKeys = new Set();
  for (const it of nextItems || []) {
    if (it?.thumbKey) nextKeys.add(it.thumbKey);
    if (it?.stdKey) nextKeys.add(it.stdKey);
    if (it?.shinyThumbKey) nextKeys.add(it.shinyThumbKey);
    if (it?.shinyStdKey) nextKeys.add(it.shinyStdKey);
  }
  let purged = 0;
  for (const k of prevKeys) {
    if (!nextKeys.has(k)) {
      await deleteAssetFromCache(k);
      purged++;
    }
  }
  return purged;
}

export function collectProtectedRoKeys(state) {
  const set = new Set();
  for (const it of [...(state?.wants || []), ...(state?.offers || [])]) {
    if (it?.roCostumeThumbKey) set.add(it.roCostumeThumbKey);
    if (it?.roCostumeStdKey) set.add(it.roCostumeStdKey);
    if (it?.roBgThumbKey) set.add(it.roBgThumbKey);
    if (it?.roBgStdKey) set.add(it.roBgStdKey);
  }
  return set;
}

async function readAssetFromCache(assetKey, v = 1) {
  const inMem = getActiveRoAsset(assetKey);
  if (inMem) return inMem;
  if (!('caches' in window)) return '';
  try {
    const cache = await window.caches.open(RO_ASSET_CACHE_NAME);
    const hit = await cache.match(cacheSyntheticUrl(assetKey, v));
    if (!hit) return '';
    const text = await hit.text();
    if (text && text.startsWith('data:image/')) {
      setActiveRoAsset(assetKey, text);
      touchLruEntry(assetKey, v, text.length);
      return text;
    }
  } catch {}
  return '';
}

async function writeAssetToCache(assetKey, v, dataUrl) {
  if (!assetKey || !dataUrl || !dataUrl.startsWith('data:image/')) return;
  setActiveRoAsset(assetKey, dataUrl);
  if ('caches' in window) {
    try {
      const cache = await window.caches.open(RO_ASSET_CACHE_NAME);
      // Remove any older version entry if present
      const lru = loadLruMap();
      const prev = lru[assetKey];
      if (prev && prev.v !== (Number(v) || 1)) {
        try {
          await cache.delete(cacheSyntheticUrl(assetKey, prev.v));
        } catch {}
      }
      await cache.put(
        cacheSyntheticUrl(assetKey, v),
        new Response(dataUrl, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
      );
    } catch {}
  }
  touchLruEntry(assetKey, v, dataUrl.length);
}

export async function fetchCatalogAsset(baseUrlInput, assetKey, v = 1) {
  if (!assetKey) return { ok: false, reason: 'no_key', dataUrl: '' };

  const cached = await readAssetFromCache(assetKey, v);
  if (cached) return { ok: true, fromCache: true, dataUrl: cached };

  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) return { ok: false, reason: 'no_url', dataUrl: '' };

  const flightKey = `${baseUrl}|${assetKey}|${v}`;
  if (inflightAssets.has(flightKey)) {
    return inflightAssets.get(flightKey);
  }

  const job = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(`${baseUrl}/catalog/asset/${encodeURIComponent(assetKey)}`, {
        method: 'GET',
        headers: { 'X-Catalog-Key': CATALOG_CLIENT_KEY },
        cache: 'no-cache',
        signal: ctrl.signal
      });
      if (!resp.ok) {
        if (resp.status === 404) {
          await deleteAssetFromCache(assetKey);
        }
        const reason = resp.status === 404
          ? 'not_found'
          : resp.status === 429
            ? 'rate_limit'
            : (resp.status === 401 || resp.status === 403)
              ? 'auth'
              : `http_${resp.status}`;
        return { ok: false, status: resp.status, reason, dataUrl: '' };
      }
      const data = await resp.json();
      const dataUrl = typeof data?.dataUrl === 'string' ? data.dataUrl : '';
      if (!dataUrl.startsWith('data:image/')) {
        return { ok: false, reason: 'bad_response', dataUrl: '' };
      }
      const effectiveVer = Number(data.v) || Number(v) || 1;
      await writeAssetToCache(assetKey, effectiveVer, dataUrl);
      return { ok: true, fromCache: false, dataUrl };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', dataUrl: '' };
    } finally {
      clearTimeout(timer);
      inflightAssets.delete(flightKey);
    }
  })();

  inflightAssets.set(flightKey, job);
  return job;
}

function buildThumbKeyToPackMap(manifest, baseUrl) {
  const map = new Map();
  if (!manifest || manifest.baseUrl !== baseUrl) return map;
  const packs = manifest.thumbPacks && typeof manifest.thumbPacks === 'object' ? manifest.thumbPacks : null;
  if (!packs || !Object.keys(packs).length) return map;
  for (const it of manifest.items || []) {
    if (!it) continue;
    if (it.thumbKey && it.tpId && packs[it.tpId]?.key) {
      map.set(it.thumbKey, { packId: it.tpId, packMeta: packs[it.tpId] });
    }
    if (it.shinyThumbKey && it.stpId && packs[it.stpId]?.key) {
      map.set(it.shinyThumbKey, { packId: it.stpId, packMeta: packs[it.stpId] });
    }
  }
  return map;
}

async function fetchCatalogThumbPack(baseUrl, packMeta) {
  const packKey = String(packMeta?.key || '').trim();
  const packV = Math.max(1, Number(packMeta?.v) || 1);
  if (!baseUrl || !packKey) return { ok: false, reason: 'no_key', unpacked: null };
  const inflightKey = `${baseUrl}::${packKey}@${packV}`;
  if (inflightPacks.has(inflightKey)) {
    return inflightPacks.get(inflightKey);
  }
  const job = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS + 6000);
    try {
      const resp = await fetch(`${baseUrl}/catalog/tpack/${encodeURIComponent(packKey)}?v=${packV}`, {
        method: 'GET',
        headers: { 'X-Catalog-Key': CATALOG_CLIENT_KEY },
        cache: 'default',
        signal: ctrl.signal
      });
      if (!resp.ok) {
        const reason = resp.status === 429
          ? 'rate_limit'
          : (resp.status === 401 || resp.status === 403)
            ? 'auth'
            : resp.status === 404
              ? 'not_found'
              : `http_${resp.status}`;
        return { ok: false, status: resp.status, reason, unpacked: null };
      }
      const data = await resp.json().catch(() => null);
      const assetsObj = data?.assets && typeof data.assets === 'object' ? data.assets : null;
      if (!assetsObj) return { ok: false, reason: 'bad_response', unpacked: null };
      const unpacked = new Map();
      const entries = Object.entries(assetsObj);
      for (const [ak, val] of entries) {
        const dataUrl = typeof val?.dataUrl === 'string' ? val.dataUrl : '';
        if (!dataUrl.startsWith('data:image/')) continue;
        const effVer = Number(val?.v) || 1;
        unpacked.set(ak, { v: effVer, dataUrl });
        await writeAssetToCache(ak, effVer, dataUrl);
      }
      return { ok: true, unpacked };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', unpacked: null };
    } finally {
      clearTimeout(timer);
      inflightPacks.delete(inflightKey);
    }
  })();
  inflightPacks.set(inflightKey, job);
  return job;
}

export async function fetchCatalogAssetsBatch(baseUrlInput, keyVerEntries, { packThreshold = HYBRID_PACK_THRESHOLD } = {}) {
  const resultMap = new Map();
  const pairs = keyVerEntries instanceof Map
    ? Array.from(keyVerEntries.entries())
    : Array.isArray(keyVerEntries)
      ? keyVerEntries
      : [];
  if (!pairs.length) return resultMap;

  const uncached = new Map(); // key -> v
  for (const entry of pairs) {
    const k = Array.isArray(entry) ? String(entry[0] || '').trim() : String(entry?.key || '').trim();
    const v = Array.isArray(entry) ? (Number(entry[1]) || 1) : (Number(entry?.v) || 1);
    if (!k) continue;
    const hit = await readAssetFromCache(k, v);
    if (hit) {
      resultMap.set(k, { ok: true, fromCache: true, dataUrl: hit });
    } else if (!uncached.has(k)) {
      uncached.set(k, v);
    }
  }

  if (uncached.size === 0) return resultMap;

  const baseUrl = normalizeWorkerBaseUrl(baseUrlInput);
  if (!baseUrl) {
    for (const k of uncached.keys()) {
      resultMap.set(k, { ok: false, reason: 'no_url', dataUrl: '' });
    }
    return resultMap;
  }

  // Hybrid Thumbnail Pack fetch: if >= packThreshold uncached thumbs belong to the same pack,
  // fetch that pack in 1 KV Read and unpack all ~36 thumbs into Cache Storage.
  // (Small 1-3 item requests e.g. search hits or light Guest QR skip packs for instant low-bandwidth load.)
  const threshold = Math.max(1, Number(packThreshold) || HYBRID_PACK_THRESHOLD);
  const keyToPack = buildThumbKeyToPackMap(getCachedManifest(), baseUrl);
  if (keyToPack.size > 0 && uncached.size >= threshold) {
    const groupedByPack = new Map(); // packId -> { packMeta, keys: [] }
    for (const k of uncached.keys()) {
      const info = keyToPack.get(k);
      if (!info) continue;
      if (!groupedByPack.has(info.packId)) {
        groupedByPack.set(info.packId, { packMeta: info.packMeta, keys: [] });
      }
      groupedByPack.get(info.packId).keys.push(k);
    }
    const eligiblePacks = Array.from(groupedByPack.values()).filter((g) => g.keys.length >= threshold);
    if (eligiblePacks.length > 0) {
      const packResults = await Promise.all(
        eligiblePacks.map((g) => fetchCatalogThumbPack(baseUrl, g.packMeta))
      );
      let hitRateOrAuthStop = '';
      for (let pi = 0; pi < eligiblePacks.length; pi++) {
        const pr = packResults[pi];
        if (!pr?.ok) {
          if (pr?.reason === 'rate_limit' || pr?.reason === 'auth') {
            hitRateOrAuthStop = pr.reason;
          }
          continue;
        }
        const unpacked = pr.unpacked;
        if (!unpacked) continue;
        for (const k of eligiblePacks[pi].keys) {
          const hit = unpacked.get(k);
          if (hit && hit.dataUrl) {
            resultMap.set(k, { ok: true, fromCache: false, fromPack: true, dataUrl: hit.dataUrl });
            uncached.delete(k);
          }
        }
      }
      if (hitRateOrAuthStop) {
        for (const k of uncached.keys()) {
          resultMap.set(k, { ok: false, reason: hitRateOrAuthStop, dataUrl: '' });
        }
        return resultMap;
      }
    }
  }

  if (uncached.size === 0) return resultMap;

  const keysArr = Array.from(uncached.keys());
  const CHUNK_SIZE = 30;
  let fallbackSingle = false;

  for (let i = 0; i < keysArr.length; i += CHUNK_SIZE) {
    const chunk = keysArr.slice(i, i + CHUNK_SIZE);
    if (!fallbackSingle && chunk.length > 1) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS + 4000);
      try {
        const resp = await fetch(`${baseUrl}/catalog/assets`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Catalog-Key': CATALOG_CLIENT_KEY
          },
          body: JSON.stringify({ keys: chunk }),
          signal: ctrl.signal
        });
        if (resp.status === 404 || resp.status === 405) {
          fallbackSingle = true;
        } else if (resp.ok) {
          const data = await resp.json().catch(() => null);
          const mapObj = data?.assets && typeof data.assets === 'object' ? data.assets : {};
          for (const k of chunk) {
            const item = mapObj[k];
            const dataUrl = typeof item?.dataUrl === 'string' ? item.dataUrl : '';
            if (dataUrl.startsWith('data:image/')) {
              const effVer = Number(item.v) || uncached.get(k) || 1;
              await writeAssetToCache(k, effVer, dataUrl);
              resultMap.set(k, { ok: true, fromCache: false, dataUrl });
            } else {
              resultMap.set(k, { ok: false, reason: 'not_found', dataUrl: '' });
            }
          }
          continue;
        } else {
          const reason = resp.status === 429
            ? 'rate_limit'
            : (resp.status === 401 || resp.status === 403)
              ? 'auth'
              : `http_${resp.status}`;
          for (const k of chunk) {
            resultMap.set(k, { ok: false, status: resp.status, reason, dataUrl: '' });
          }
          if (reason === 'rate_limit' || reason === 'auth') {
            for (const remKey of keysArr.slice(i + CHUNK_SIZE)) {
              resultMap.set(remKey, { ok: false, status: resp.status, reason, dataUrl: '' });
            }
            return resultMap;
          }
          continue;
        }
      } catch (err) {
        const reason = err?.name === 'AbortError' ? 'timeout' : 'network';
        for (const k of chunk) {
          resultMap.set(k, { ok: false, reason, dataUrl: '' });
        }
        continue;
      } finally {
        clearTimeout(timer);
      }
    }

    // Single-key path (single item or fallback for older worker without POST /catalog/assets)
    const CONC = 6;
    for (let j = 0; j < chunk.length; j += CONC) {
      const slice = chunk.slice(j, j + CONC);
      await Promise.all(
        slice.map(async (k) => {
          const r = await fetchCatalogAsset(baseUrl, k, uncached.get(k) || 1);
          resultMap.set(k, r);
        })
      );
    }
  }

  return resultMap;
}

// Hydrate all RO assets referenced by saved wants/offers from Cache Storage (and retry pending std if online)
export async function hydrateStoreRoAssets(store, { retryPendingStd = false, forceRefreshManifest = false } = {}) {
  const state = store.getState();
  const baseUrl = resolveCatalogBaseUrl(state.prefs);
  const allItems = [...(state.wants || []), ...(state.offers || [])];
  const roItems = allItems.filter(
    (it) => it && (it.roCostumeThumbKey || it.roCostumeStdKey || it.roBgThumbKey || it.roBgStdKey)
  );

  let manifest = getCachedManifest();
  // On-demand KV Read conservation: sync on boot only if board uses RO assets and manifest is missing or legacy (pre-pack)
  const needsInitialSync = Boolean(
    baseUrl &&
    roItems.length > 0 &&
    (!manifest || manifest.baseUrl !== baseUrl || needsThumbPackMigrationSync(manifest, baseUrl))
  );
  if (baseUrl && (forceRefreshManifest || needsInitialSync)) {
    const syncRes = await syncCatalogManifest(baseUrl, {
      force: forceRefreshManifest,
      ifMissingOnly: !forceRefreshManifest
    });
    if (syncRes.manifest) manifest = syncRes.manifest;
  }

  const manifestMap = new Map((manifest?.items || []).map((m) => [m.id, m]));
  let loaded = 0;
  let upgradedStd = 0;
  let updatedFromManifest = false;

  const batchFetchKeys = new Map(); // stdKey -> ver
  const pendingCostumeItems = [];
  const pendingBgItems = [];
  const missingStdCostumeKeys = new Set();
  const missingStdBgKeys = new Set();

  for (const it of roItems) {
    // Check if manifest updated the asset version/keys
    if (it.roCostumeId && manifestMap.has(it.roCostumeId)) {
      const m = manifestMap.get(it.roCostumeId);
      const resolved = resolveItemAssetKeys(m, it.shiny);
      if (resolved.stdKey && (resolved.stdKey !== it.roCostumeStdKey || Number(m.v) !== Number(it.roCostumeVer))) {
        it.roCostumeThumbKey = resolved.thumbKey;
        it.roCostumeStdKey = resolved.stdKey;
        it.roCostumeVer = resolved.v;
        it.roCostumePendingStd = true;
        updatedFromManifest = true;
      }
    }
    if (it.roBgId && manifestMap.has(it.roBgId)) {
      const m = manifestMap.get(it.roBgId);
      if (m.label && it.roBgLabel !== m.label) {
        it.roBgLabel = String(m.label).trim().slice(0, 64);
        updatedFromManifest = true;
      }
      if (m.stdKey && (m.stdKey !== it.roBgStdKey || Number(m.v) !== Number(it.roBgVer))) {
        it.roBgThumbKey = m.thumbKey;
        it.roBgStdKey = m.stdKey;
        it.roBgVer = Number(m.v) || 1;
        it.roBgPendingStd = true;
        updatedFromManifest = true;
      }
    }

    // Hydrate costume (cache first, queue missing std for batch fetch)
    if (it.roCostumeStdKey && !it.roCostumePendingStd) {
      const c = await readAssetFromCache(it.roCostumeStdKey, it.roCostumeVer);
      if (c) loaded++;
      else if (baseUrl && navigator.onLine !== false) {
        batchFetchKeys.set(it.roCostumeStdKey, it.roCostumeVer || 1);
        missingStdCostumeKeys.add(it.roCostumeStdKey);
      }
    } else if (it.roCostumeThumbKey) {
      const c = await readAssetFromCache(it.roCostumeThumbKey, it.roCostumeVer);
      if (c) loaded++;
      if (retryPendingStd && it.roCostumePendingStd && it.roCostumeStdKey && baseUrl && navigator.onLine !== false) {
        batchFetchKeys.set(it.roCostumeStdKey, it.roCostumeVer || 1);
        pendingCostumeItems.push(it);
      }
    }

    // Hydrate bg (cache first, queue missing std for batch fetch)
    if (it.roBgStdKey && !it.roBgPendingStd) {
      const c = await readAssetFromCache(it.roBgStdKey, it.roBgVer);
      if (c) loaded++;
      else if (baseUrl && navigator.onLine !== false) {
        batchFetchKeys.set(it.roBgStdKey, it.roBgVer || 1);
        missingStdBgKeys.add(it.roBgStdKey);
      }
    } else if (it.roBgThumbKey) {
      const c = await readAssetFromCache(it.roBgThumbKey, it.roBgVer);
      if (c) loaded++;
      if (retryPendingStd && it.roBgPendingStd && it.roBgStdKey && baseUrl && navigator.onLine !== false) {
        batchFetchKeys.set(it.roBgStdKey, it.roBgVer || 1);
        pendingBgItems.push(it);
      }
    }
  }

  if (baseUrl && batchFetchKeys.size > 0 && navigator.onLine !== false) {
    const resMap = await fetchCatalogAssetsBatch(baseUrl, batchFetchKeys);
    for (const k of missingStdCostumeKeys) {
      if (resMap.get(k)?.ok) loaded++;
    }
    for (const k of missingStdBgKeys) {
      if (resMap.get(k)?.ok) loaded++;
    }
    for (const it of pendingCostumeItems) {
      if (resMap.get(it.roCostumeStdKey)?.ok) {
        it.roCostumePendingStd = false;
        upgradedStd++;
        updatedFromManifest = true;
      }
    }
    for (const it of pendingBgItems) {
      if (resMap.get(it.roBgStdKey)?.ok) {
        it.roBgPendingStd = false;
        upgradedStd++;
        updatedFromManifest = true;
      }
    }
  }

  if (updatedFromManifest && typeof store._save === 'function') {
    store._save();
  }
  await pruneRoAssetCache(collectProtectedRoKeys(state));
  return { loaded, upgradedStd, manifest };
}

// -------------------- Compact QR Catalog Ref (&c=...) --------------------
// Encodes ONLY RO-backed items using short manifest IDs so QR remains tiny:
//   w:<workersSubdomain>|w:0=c12ab3.b99xy1,3=.b99xy1|o:1=c55zz1
export function buildCatalogQrRef({ catalogBaseUrl, wants = [], offers = [] }) {
  const base = normalizeWorkerBaseUrl(catalogBaseUrl);
  if (!base) return '';

  const encodeList = (list) => {
    const segs = [];
    list.forEach((it, idx) => {
      const cid = it?.roCostumeId || '';
      const bid = it?.roBgId || '';
      if (!cid && !bid) return;
      segs.push(bid ? `${idx}=${cid}.${bid}` : `${idx}=${cid}`);
    });
    return segs.join(',');
  };

  const wSeg = encodeList(wants);
  const oSeg = encodeList(offers);
  if (!wSeg && !oSeg) return '';

  let hostPart = `u:${base}`;
  try {
    const u = new URL(base);
    if (u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') && (!u.pathname || u.pathname === '/')) {
      hostPart = `w:${u.hostname.slice(0, -'.workers.dev'.length)}`;
    }
  } catch {}

  const parts = [hostPart];
  if (wSeg) parts.push(`w:${wSeg}`);
  if (oSeg) parts.push(`o:${oSeg}`);
  return parts.join('|');
}

export function decodeCatalogQrRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  const parts = raw.split('|');
  if (parts.length < 2) return null;

  let baseUrl = '';
  const hostPart = parts[0];
  if (hostPart.startsWith('w:')) {
    const sub = hostPart.slice(2);
    if (!/^[a-zA-Z0-9.-]+$/.test(sub)) return null;
    baseUrl = `https://${sub}.workers.dev`;
  } else if (hostPart.startsWith('u:')) {
    baseUrl = normalizeWorkerBaseUrl(hostPart.slice(2), { allowLocalhost: isAppRunningOnLocalhost() });
  }
  if (!baseUrl) return null;

  const parseSide = (seg) => {
    const out = [];
    for (const tok of seg.split(',')) {
      const eq = tok.indexOf('=');
      if (eq <= 0) continue;
      const idx = parseInt(tok.slice(0, eq), 10);
      if (!Number.isFinite(idx) || idx < 0) continue;
      const val = tok.slice(eq + 1);
      const dot = val.indexOf('.');
      const cId = dot >= 0 ? val.slice(0, dot) : val;
      const bId = dot >= 0 ? val.slice(dot + 1) : '';
      if (cId || bId) out.push([idx, cId, bId]);
    }
    return out;
  };

  let w = [];
  let o = [];
  for (let i = 1; i < parts.length; i++) {
    if (parts[i].startsWith('w:')) w = parseSide(parts[i].slice(2));
    else if (parts[i].startsWith('o:')) o = parseSide(parts[i].slice(2));
  }
  if (!w.length && !o.length) return null;
  return { baseUrl, w, o };
}

// Guest-side: resolve &c=... using manifest + lightweight thumb fetch (cached in RO_ASSET_CACHE_NAME)
let memResolvedMeta = null;

function loadResolvedMetaRecord(baseUrl) {
  if (!baseUrl) return { baseUrl: '', items: {} };
  if (memResolvedMeta && memResolvedMeta.baseUrl === baseUrl && memResolvedMeta.items && typeof memResolvedMeta.items === 'object') {
    return memResolvedMeta;
  }
  try {
    const raw = window.localStorage.getItem(RESOLVED_META_STORAGE_KEY);
    if (!raw) return { baseUrl, items: {} };
    const parsed = JSON.parse(raw);
    if (parsed && parsed.baseUrl === baseUrl && parsed.items && typeof parsed.items === 'object') {
      memResolvedMeta = parsed;
      return parsed;
    }
  } catch {}
  return { baseUrl, items: {} };
}

function saveResolvedMetaEntries(baseUrl, updates) {
  if (!baseUrl || !updates || !Object.keys(updates).length) return;
  const rec = loadResolvedMetaRecord(baseUrl);
  const nextItems = { ...(rec.items || {}) };
  const now = Date.now();
  for (const [id, patch] of Object.entries(updates)) {
    if (!id || !patch) continue;
    const prev = nextItems[id] && typeof nextItems[id] === 'object' ? nextItems[id] : {};
    nextItems[id] = {
      ...prev,
      ...patch,
      ts: now
    };
  }
  const keys = Object.keys(nextItems);
  if (keys.length > RESOLVED_META_MAX_ENTRIES) {
    keys
      .sort((a, b) => (Number(nextItems[a]?.ts) || 0) - (Number(nextItems[b]?.ts) || 0))
      .slice(0, keys.length - RESOLVED_META_MAX_ENTRIES)
      .forEach((k) => { delete nextItems[k]; });
  }
  const saved = { baseUrl, updatedAt: now, items: nextItems };
  memResolvedMeta = saved;
  try {
    window.localStorage.setItem(RESOLVED_META_STORAGE_KEY, JSON.stringify(saved));
  } catch {}
}

function clearResolvedMetaForBase(baseUrl) {
  if (!baseUrl) return;
  if (memResolvedMeta && memResolvedMeta.baseUrl === baseUrl) {
    memResolvedMeta = null;
  }
  try {
    const raw = window.localStorage.getItem(RESOLVED_META_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.baseUrl === baseUrl) {
      window.localStorage.removeItem(RESOLVED_META_STORAGE_KEY);
    }
  } catch {}
}

async function fetchCatalogResolveChunk(baseUrl, tokens) {
  if (!baseUrl || !Array.isArray(tokens) || !tokens.length) {
    return { ok: false, reason: 'no_tokens', items: {}, missingIds: [] };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS + 4000);
  try {
    const qs = encodeURIComponent(tokens.join(','));
    const resp = await fetch(`${baseUrl}/catalog/resolve?ids=${qs}`, {
      method: 'GET',
      headers: { 'X-Catalog-Key': CATALOG_CLIENT_KEY },
      cache: 'default',
      signal: ctrl.signal
    });
    if (resp.status === 404 || resp.status === 405) {
      return { ok: false, status: resp.status, reason: 'unsupported', items: {}, missingIds: [] };
    }
    if (resp.status === 429) {
      return { ok: false, status: 429, reason: 'rate_limit', items: {}, missingIds: [] };
    }
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, status: resp.status, reason: 'auth', items: {}, missingIds: [] };
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, reason: `http_${resp.status}`, items: {}, missingIds: [] };
    }
    const data = await resp.json().catch(() => null);
    if (!data || data.ok !== true || !data.items || typeof data.items !== 'object') {
      return { ok: false, reason: 'bad_response', items: {}, missingIds: [] };
    }
    return {
      ok: true,
      manifestVersion: String(data.manifestVersion || ''),
      items: data.items,
      missingIds: Array.isArray(data.missingIds) ? data.missingIds : []
    };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network', items: {}, missingIds: [] };
  } finally {
    clearTimeout(timer);
  }
}

function buildResolveChunks(tokens, { maxTokens = 25, maxQueryChars = 1400 } = {}) {
  const sorted = Array.from(new Set(tokens)).sort();
  const chunks = [];
  let cur = [];
  let curLen = 0;
  for (const tok of sorted) {
    const addLen = tok.length + (cur.length ? 3 : 0); // ',' encodes as %2C (3 chars)
    if (cur.length > 0 && (cur.length >= maxTokens || curLen + addLen > maxQueryChars)) {
      chunks.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(tok);
    curLen += addLen;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function fetchAndApplyCatalogRefLegacy(payload, parsed) {
  const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const isRetryableReason = (reason) => (
    reason !== 'rate_limit' &&
    reason !== 'auth' &&
    reason !== 'no_url' &&
    reason !== 'not_found'
  );

  const neededIds = new Set();
  for (const [, cId, bId] of [...parsed.w, ...parsed.o]) {
    if (cId) neededIds.add(cId);
    if (bId) neededIds.add(bId);
  }

  let manifest = getCachedManifest();
  const hasSameBase = Boolean(manifest && manifest.baseUrl === parsed.baseUrl && Array.isArray(manifest.items));
  let missingAnyId = !hasSameBase;
  if (hasSameBase) {
    const cachedIds = new Set(manifest.items.map((m) => m.id));
    for (const id of neededIds) {
      if (!cachedIds.has(id)) {
        missingAnyId = true;
        break;
      }
    }
  }
  let manifestReason = '';
  if (missingAnyId) {
    // Guest image resolution does not need the 45KB city-aliases search dictionary
    let syncRes = await syncCatalogManifest(parsed.baseUrl, { force: hasSameBase, skipCityAliases: true });
    if (!syncRes?.ok && navigator.onLine !== false && isRetryableReason(syncRes?.reason)) {
      await waitMs(900);
      syncRes = await syncCatalogManifest(parsed.baseUrl, { force: hasSameBase, skipCityAliases: true });
    }
    if (syncRes?.manifest) manifest = syncRes.manifest;
    if (!syncRes?.ok) manifestReason = String(syncRes?.reason || 'network');
  }
  if (!manifest || !Array.isArray(manifest.items) || !manifest.items.length) {
    return { ok: false, applied: 0, failedCount: neededIds.size, missingCount: 0, reason: manifestReason || 'no_manifest' };
  }

  syncRoBgLabelsToStore(manifest);
  const map = new Map(manifest.items.map((m) => [m.id, m]));
  const keyVerMap = new Map();
  const bindings = [];
  let labelApplied = 0;
  let unresolvedIdCount = 0;

  const collectSide = (items, entries) => {
    if (!Array.isArray(items) || !Array.isArray(entries)) return;
    for (const [idx, cId, bId] of entries) {
      const item = items[idx];
      if (!item) continue;
      if (cId) {
        if (map.has(cId)) {
          const m = map.get(cId);
          const { thumbKey, v } = resolveItemAssetKeys(m, item.shiny);
          if (thumbKey) {
            keyVerMap.set(thumbKey, v);
            bindings.push({ item, field: 'customImage', key: thumbKey });
          } else {
            unresolvedIdCount++;
          }
        } else {
          unresolvedIdCount++;
        }
      }
      if (bId) {
        if (map.has(bId)) {
          const m = map.get(bId);
          if (m.label) {
            item.roBgLabel = String(m.label).trim().slice(0, 64);
            labelApplied++;
          }
          const thumbKey = m.thumbKey || m.stdKey;
          if (thumbKey) {
            keyVerMap.set(thumbKey, Number(m.v) || 1);
            bindings.push({ item, field: 'bgImage', key: thumbKey });
          } else {
            unresolvedIdCount++;
          }
        } else {
          unresolvedIdCount++;
        }
      }
    }
  };

  collectSide(payload.wants, parsed.w);
  collectSide(payload.offers, parsed.o);

  if (!bindings.length) {
    // Missing/deleted IDs fall back silently to official artwork (failedCount = 0)
    return { ok: true, applied: labelApplied, failedCount: 0, missingCount: unresolvedIdCount, totalRequested: 0 };
  }

  const fetchedMap = await fetchCatalogAssetsBatch(parsed.baseUrl, keyVerMap);

  const retryMap = new Map();
  for (const [k, v] of keyVerMap.entries()) {
    const r = fetchedMap.get(k);
    if (!r || (!r.ok && isRetryableReason(r.reason))) {
      retryMap.set(k, v);
    }
  }
  if (retryMap.size > 0 && navigator.onLine !== false) {
    await waitMs(900);
    const retryRes = await fetchCatalogAssetsBatch(parsed.baseUrl, retryMap);
    for (const [k, r] of retryRes.entries()) {
      if (r && r.ok && r.dataUrl) {
        fetchedMap.set(k, r);
      } else if (!fetchedMap.has(k)) {
        fetchedMap.set(k, r);
      }
    }
  }

  let applied = labelApplied;
  let networkFailedCount = 0;
  let notFoundCount = 0;
  for (const b of bindings) {
    const res = fetchedMap.get(b.key);
    if (res && res.ok && res.dataUrl) {
      b.item[b.field] = res.dataUrl;
      applied++;
    } else if (res && res.reason === 'not_found') {
      notFoundCount++;
    } else {
      networkFailedCount++;
    }
  }
  return {
    ok: true,
    applied,
    failedCount: networkFailedCount,
    missingCount: unresolvedIdCount + notFoundCount,
    totalRequested: bindings.length
  };
}

// Guest-side: text-only background label resolution (ZERO image asset fetches)
// Populates item.roBgLabel from lightweight manifest JSON (ETag/304) so BG labels show even while images are OFF.
export async function applyCatalogBgLabelsOnlyToPayload(payload, catalogRef) {
  const parsed = decodeCatalogQrRef(catalogRef);
  if (!parsed || !payload) return { ok: false, applied: 0, changed: 0, totalBg: 0, reason: 'invalid_ref' };

  const bgBindings = [];
  const neededBgIds = new Set();
  const collectSide = (items, entries) => {
    if (!Array.isArray(items) || !Array.isArray(entries)) return;
    for (const [idx, , bId] of entries) {
      const item = items[idx];
      if (!item || !bId) continue;
      bgBindings.push({ item, bId });
      neededBgIds.add(bId);
    }
  };
  collectSide(payload.wants, parsed.w);
  collectSide(payload.offers, parsed.o);
  if (!bgBindings.length) {
    return { ok: true, applied: 0, changed: 0, totalBg: 0 };
  }

  let manifest = getCachedManifest();
  const hasSameBase = Boolean(manifest && manifest.baseUrl === parsed.baseUrl && Array.isArray(manifest.items));
  let missingAnyId = !hasSameBase;
  if (hasSameBase) {
    const idSet = new Set(manifest.items.map((m) => m && m.id).filter(Boolean));
    for (const id of neededBgIds) {
      if (!idSet.has(id)) {
        missingAnyId = true;
        break;
      }
    }
  }

  if (navigator.onLine !== false) {
    if (missingAnyId) {
      const syncRes = await syncCatalogManifest(parsed.baseUrl, { force: hasSameBase, skipCityAliases: true }).catch(() => null);
      if (syncRes?.manifest) manifest = syncRes.manifest;
    } else {
      const syncRes = await syncCatalogManifest(parsed.baseUrl, { revalidate: true, skipCityAliases: true }).catch(() => null);
      if (syncRes?.manifest) manifest = syncRes.manifest;
    }
  }

  const manifestMap = (manifest && manifest.baseUrl === parsed.baseUrl && Array.isArray(manifest.items))
    ? new Map(manifest.items.map((m) => [m.id, m]))
    : null;
  const resolvedMetaItems = loadResolvedMetaRecord(parsed.baseUrl).items || {};

  let applied = 0;
  let changed = 0;
  const bgLabelPatches = {};

  for (const { item, bId } of bgBindings) {
    const mfItem = manifestMap ? manifestMap.get(bId) : null;
    const rawLabel = (mfItem && typeof mfItem.label === 'string' && mfItem.label.trim())
      ? mfItem.label.trim()
      : (resolvedMetaItems[bId] && typeof resolvedMetaItems[bId].label === 'string' && resolvedMetaItems[bId].label.trim())
        ? resolvedMetaItems[bId].label.trim()
        : '';
    if (!rawLabel) continue;
    const cleanLabel = rawLabel.slice(0, 64);
    if (item.roBgLabel !== cleanLabel) {
      item.roBgLabel = cleanLabel;
      changed++;
    }
    bgLabelPatches[bId] = cleanLabel;
    applied++;
  }

  if (Object.keys(bgLabelPatches).length > 0) {
    setActiveRoBgLabels(bgLabelPatches);
  }

  return { ok: true, applied, changed, totalBg: bgBindings.length };
}

// Guest-side: resolve &c=... via 1-roundtrip HTTP-cached GET /catalog/resolve (with local 0-Read cache & 404 legacy fallback)
export async function fetchAndApplyCatalogRefToPayload(payload, catalogRef) {
  const parsed = decodeCatalogQrRef(catalogRef);
  if (!parsed || !payload) return { ok: false, applied: 0, failedCount: 0, missingCount: 0, reason: 'invalid_ref' };

  const bindings = [];
  const collectSide = (items, entries) => {
    if (!Array.isArray(items) || !Array.isArray(entries)) return;
    for (const [idx, cId, bId] of entries) {
      const item = items[idx];
      if (!item) continue;
      if (cId) {
        const wantShiny = Boolean(item.shiny);
        bindings.push({
          item,
          field: 'customImage',
          kind: 'costume',
          id: cId,
          wantShiny,
          tok: wantShiny ? `${cId}:s` : cId,
          resolved: false
        });
      }
      if (bId) {
        bindings.push({
          item,
          field: 'bgImage',
          kind: 'bg',
          id: bId,
          wantShiny: false,
          tok: bId,
          resolved: false
        });
      }
    }
  };
  collectSide(payload.wants, parsed.w);
  collectSide(payload.offers, parsed.o);
  if (!bindings.length) return { ok: true, applied: 0, failedCount: 0, missingCount: 0, totalRequested: 0 };

  // Step 1: Local 0-Read cache lookup (manifest cache or lightweight resolvedMeta + Cache Storage)
  const cachedManifest = getCachedManifest();
  const manifestMap = (cachedManifest && cachedManifest.baseUrl === parsed.baseUrl && Array.isArray(cachedManifest.items))
    ? new Map(cachedManifest.items.map((m) => [m.id, m]))
    : null;
  const resolvedMetaItems = loadResolvedMetaRecord(parsed.baseUrl).items || {};

  let applied = 0;
  const bgLabelPatches = {};
  const unresolvedTokSet = new Set();

  for (const b of bindings) {
    let thumbKey = '';
    let ver = 1;
    let bgLabel = '';

    const mfItem = manifestMap ? manifestMap.get(b.id) : null;
    if (mfItem) {
      if (b.kind === 'bg') {
        thumbKey = mfItem.thumbKey || mfItem.stdKey || '';
        ver = Number(mfItem.v) || 1;
        bgLabel = String(mfItem.label || '').trim();
      } else {
        const k = resolveItemAssetKeys(mfItem, b.wantShiny);
        thumbKey = k.thumbKey || '';
        ver = Number(k.v) || 1;
      }
    } else if (resolvedMetaItems[b.id]) {
      const rm = resolvedMetaItems[b.id];
      if (b.kind === 'bg') {
        thumbKey = rm.thumbKey || '';
        ver = Number(rm.v) || 1;
        bgLabel = String(rm.label || '').trim();
      } else if (b.wantShiny && rm.shinyThumbKey) {
        thumbKey = rm.shinyThumbKey;
        ver = Number(rm.shinyV || rm.v) || 1;
      } else if (!b.wantShiny && rm.thumbKey) {
        thumbKey = rm.thumbKey;
        ver = Number(rm.v) || 1;
      }
    }

    if (b.kind === 'bg' && bgLabel) {
      b.item.roBgLabel = bgLabel.slice(0, 64);
      bgLabelPatches[b.id] = bgLabel;
    }

    if (thumbKey) {
      const cachedUrl = await readAssetFromCache(thumbKey, ver);
      if (cachedUrl) {
        b.item[b.field] = cachedUrl;
        b.resolved = true;
        applied++;
        continue;
      }
    }
    unresolvedTokSet.add(b.tok);
  }

  if (Object.keys(bgLabelPatches).length > 0) {
    setActiveRoBgLabels(bgLabelPatches);
  }
  if (unresolvedTokSet.size === 0) {
    return { ok: true, applied, failedCount: 0, missingCount: 0, totalRequested: bindings.length, fromCache: true };
  }

  // Step 2: Pinpoint GET /catalog/resolve for only uncached tokens (deterministic sorted URLs)
  const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const isRetryableReason = (reason) => (
    reason !== 'rate_limit' &&
    reason !== 'auth' &&
    reason !== 'unsupported' &&
    reason !== 'no_tokens'
  );

  const runResolveBatch = async (tokenList) => {
    const chunks = buildResolveChunks(tokenList);
    const resolvedByTok = new Map();
    const missingTokSet = new Set();
    const retryableTokSet = new Set();
    let sawUnsupported = false;
    let hardStopReason = '';

    const CONC = 2;
    for (let i = 0; i < chunks.length; i += CONC) {
      const slice = chunks.slice(i, i + CONC);
      const results = await Promise.all(slice.map((ch) => fetchCatalogResolveChunk(parsed.baseUrl, ch)));
      for (let j = 0; j < slice.length; j++) {
        const ch = slice[j];
        const r = results[j];
        if (!r?.ok) {
          if (r?.reason === 'unsupported') {
            sawUnsupported = true;
            break;
          }
          if (r?.reason === 'rate_limit' || r?.reason === 'auth') {
            hardStopReason = r.reason;
          } else if (isRetryableReason(r?.reason)) {
            ch.forEach((tok) => retryableTokSet.add(tok));
          }
          continue;
        }
        for (const [tok, ent] of Object.entries(r.items || {})) {
          if (ent && typeof ent.dataUrl === 'string' && ent.dataUrl.startsWith('data:image/')) {
            resolvedByTok.set(tok, ent);
          }
        }
        for (const mt of r.missingIds || []) {
          missingTokSet.add(mt);
        }
      }
      if (sawUnsupported || hardStopReason) break;
    }
    return { resolvedByTok, missingTokSet, retryableTokSet, sawUnsupported, hardStopReason };
  };

  let batchRes = await runResolveBatch(Array.from(unresolvedTokSet));
  if (batchRes.sawUnsupported) {
    // Seamless fallback for older Worker deployments without GET /catalog/resolve
    return fetchAndApplyCatalogRefLegacy(payload, parsed);
  }

  // 1x automatic retry for transient network/timeout failures
  if (batchRes.retryableTokSet.size > 0 && !batchRes.hardStopReason && navigator.onLine !== false) {
    await waitMs(900);
    const retryRes = await runResolveBatch(Array.from(batchRes.retryableTokSet));
    if (retryRes.sawUnsupported) {
      return fetchAndApplyCatalogRefLegacy(payload, parsed);
    }
    for (const [tok, ent] of retryRes.resolvedByTok.entries()) {
      batchRes.resolvedByTok.set(tok, ent);
    }
    for (const mt of retryRes.missingTokSet) {
      batchRes.missingTokSet.add(mt);
    }
  }

  // Persist resolved thumbnails to Cache Storage & lightweight metadata to localStorage
  const metaPatches = {};
  const newBgLabels = {};
  for (const [tok, ent] of batchRes.resolvedByTok.entries()) {
    const effV = Number(ent.v) || 1;
    if (ent.thumbKey && ent.dataUrl) {
      await writeAssetToCache(ent.thumbKey, effV, ent.dataUrl);
    }
    const id = String(ent.id || tok.replace(/:s$/, ''));
    const wantShiny = tok.endsWith(':s');
    const prevPatch = metaPatches[id] || {};
    if (ent.kind === 'bg') {
      metaPatches[id] = {
        ...prevPatch,
        kind: 'bg',
        bgKind: ent.bgKind || 'location',
        label: String(ent.label || '').trim(),
        thumbKey: ent.thumbKey || '',
        v: effV
      };
      if (ent.label) newBgLabels[id] = String(ent.label).trim();
    } else if (wantShiny) {
      metaPatches[id] = {
        ...prevPatch,
        kind: 'costume',
        label: String(ent.label || prevPatch.label || '').trim(),
        shinyThumbKey: ent.thumbKey || '',
        shinyV: effV
      };
    } else {
      metaPatches[id] = {
        ...prevPatch,
        kind: 'costume',
        label: String(ent.label || prevPatch.label || '').trim(),
        thumbKey: ent.thumbKey || '',
        v: effV
      };
    }
  }
  if (Object.keys(metaPatches).length > 0) {
    saveResolvedMetaEntries(parsed.baseUrl, metaPatches);
  }
  if (Object.keys(newBgLabels).length > 0) {
    setActiveRoBgLabels(newBgLabels);
  }

  let networkFailedCount = 0;
  let missingCount = 0;
  for (const b of bindings) {
    if (b.resolved) continue;
    const ent = batchRes.resolvedByTok.get(b.tok);
    if (ent && ent.dataUrl) {
      b.item[b.field] = ent.dataUrl;
      if (b.kind === 'bg' && ent.label) {
        b.item.roBgLabel = String(ent.label).trim().slice(0, 64);
      }
      b.resolved = true;
      applied++;
    } else if (batchRes.missingTokSet.has(b.tok)) {
      // Confirmed deleted/missing on server -> silent fallback to official artwork
      missingCount++;
    } else {
      networkFailedCount++;
    }
  }

  return {
    ok: true,
    applied,
    failedCount: networkFailedCount,
    missingCount,
    totalRequested: bindings.length,
    viaResolve: true
  };
}
