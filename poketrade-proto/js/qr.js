// ==========================================================================
// PokéTrade Board — Offline QR Compact Binary Codec (Calibrated ECC: M)
// Zero external dependencies. Uses compact binary packing + deflate-raw + Base64URL.
// ==========================================================================

export const FORMAT_VERSION = 3;
export const DEFAULT_QR_ECC = 'M';

export const LANG_CODES = ['ja', 'en', 'zh-TW', 'zh-CN', 'ko', 'th', 'de'];

// Fixed form code table (0..254). 255 = custom UTF-8 form string follows.
const FORM_TABLE = [
  'normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ!?'.split(''),
  // Vivillon 18 patterns
  'viv_icy', 'viv_polar', 'viv_tundra', 'viv_continental', 'viv_garden', 'viv_elegant',
  'viv_meadow', 'viv_modern', 'viv_marine', 'viv_archipelago', 'viv_highplains', 'viv_sandstorm',
  'viv_river', 'viv_monsoon', 'viv_savanna', 'viv_sun', 'viv_ocean', 'viv_jungle',
  // Furfrou 10 trims
  'fur_natural', 'fur_heart', 'fur_star', 'fur_diamond', 'fur_debutante',
  'fur_matron', 'fur_dandy', 'fur_lareine', 'fur_kabuki', 'fur_pharaoh',
  // Spinda 9 patterns
  'spinda_1', 'spinda_2', 'spinda_3', 'spinda_4', 'spinda_5',
  'spinda_6', 'spinda_7', 'spinda_8', 'spinda_9', 'spinda_heart',
  // Oricorio 4 styles
  'ori_baile', 'ori_pompom', 'ori_pau', 'ori_sensu',
  // Flabébé 5 colors
  'fla_red', 'fla_yellow', 'fla_orange', 'fla_blue', 'fla_white',
  // Extended multi-form codes (v1.5.0-proto.14 — appended for 100% QR backward compatibility)
  'cas_sunny', 'cas_rainy', 'cas_snowy',
  'bur_plant', 'bur_sandy', 'bur_trash',
  'che_overcast', 'che_sunshine',
  'sh_west', 'sh_east',
  'rot_heat', 'rot_wash', 'rot_frost', 'rot_fan', 'rot_mow',
  'bas_red', 'bas_blue', 'bas_white',
  'sea_spring', 'sea_summer', 'sea_autumn', 'sea_winter',
  'incarnate', 'therian',
  'size_s', 'size_m', 'size_l', 'size_xl',
  'lyc_midday', 'lyc_midnight', 'lyc_dusk',
  'tox_amped', 'tox_lowkey',
  'sin_phony', 'sin_antique',
  'urs_single', 'urs_rapid',
  'pal_combat', 'pal_blaze', 'pal_aqua',
  'mau_four', 'mau_three',
  'sq_green', 'sq_blue', 'sq_yellow', 'sq_white',
  'tat_curly', 'tat_droopy', 'tat_stretchy',
  'dud_two', 'dud_three',
  'pol_counterfeit', 'pol_artisan',
  'gender_m', 'gender_f',
  // Minior 7 core colors (v1.6.0-proto.16)
  'min_red', 'min_orange', 'min_yellow', 'min_green', 'min_blue', 'min_indigo', 'min_violet'
];

const FORM_TO_CODE = new Map(FORM_TABLE.map((f, i) => [f, i]));
const CODE_TO_FORM = new Map(FORM_TABLE.map((f, i) => [i, f]));

const FLAG_SHINY = 1 << 0;
const FLAG_BG_LOC = 1 << 1;
const FLAG_BG_SP = 1 << 2;
const FLAG_GMAX = 1 << 3;
const FLAG_MOVE = 1 << 4;
const FLAG_HAS_FORM_STR = 1 << 5;
const FLAG_HAS_NOTE = 1 << 6;
const FLAG_HAS_QTY = 1 << 7;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') +
    '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressBytes(rawBytes) {
  if (typeof CompressionStream === 'function') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(rawBytes);
      writer.close();
      const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
      if (compressed.length + 1 < rawBytes.length + 1) {
        const out = new Uint8Array(compressed.length + 1);
        out[0] = 1;
        out.set(compressed, 1);
        return { bytes: out, compressed: true };
      }
    } catch {
      // Fall through to raw
    }
  }
  const out = new Uint8Array(rawBytes.length + 1);
  out[0] = 0;
  out.set(rawBytes, 1);
  return { bytes: out, compressed: false };
}

async function decompressBytes(wrappedBytes) {
  if (!wrappedBytes || wrappedBytes.length < 2) throw new Error('Payload too short');
  const mode = wrappedBytes[0];
  const body = wrappedBytes.subarray(1);
  if (mode === 0) return body;
  if (mode === 1) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Browser does not support DecompressionStream');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(body);
    writer.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  throw new Error(`Unknown compression mode: ${mode}`);
}

class ByteWriter {
  constructor() { this.buf = []; }
  u8(v) { this.buf.push(v & 0xff); }
  u16(v) { this.buf.push((v >> 8) & 0xff, v & 0xff); }
  u32(v) {
    const n = v >>> 0;
    this.buf.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  }
  str(s, maxBytes = 48) {
    const encoded = encoder.encode(String(s || ''));
    const slice = encoded.length > maxBytes ? encoded.subarray(0, maxBytes) : encoded;
    this.u8(slice.length);
    for (let i = 0; i < slice.length; i++) this.buf.push(slice[i]);
  }
  toUint8Array() { return new Uint8Array(this.buf); }
}

class ByteReader {
  constructor(bytes) { this.bytes = bytes; this.pos = 0; }
  u8() {
    if (this.pos >= this.bytes.length) throw new Error('Unexpected EOF (u8)');
    return this.bytes[this.pos++];
  }
  u16() { return (this.u8() << 8) | this.u8(); }
  u32() {
    return (
      ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) >>> 0
    );
  }
  str() {
    const len = this.u8();
    if (this.pos + len > this.bytes.length) throw new Error('Unexpected EOF (str)');
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return decoder.decode(slice);
  }
}

function normGenderVal(g) {
  return g === 'm' || g === 'f' ? g : '';
}

function writePokeItem(w, item, includeQty) {
  const dex = Math.max(0, Math.min(65535, Number(item.dex) || 0));
  const formKey = item.form || 'normal';
  const knownFormCode = FORM_TO_CODE.has(formKey) ? FORM_TO_CODE.get(formKey) : 255;
  const customFormText =
    knownFormCode === 255
      ? String(item.formLabel || formKey).slice(0, 64)
      : (formKey === 'costume' && item.formLabel ? String(item.formLabel).slice(0, 64) : '');
  const noteText = String(item.note || '').trim().slice(0, 18);

  let flags = 0;
  if (item.shiny) flags |= FLAG_SHINY;
  if (item.bg === 'location') flags |= FLAG_BG_LOC;
  if (item.bg === 'special') flags |= FLAG_BG_SP;
  if (item.gmax) flags |= FLAG_GMAX;
  if (item.move) flags |= FLAG_MOVE;
  if (customFormText) flags |= FLAG_HAS_FORM_STR;
  if (noteText) flags |= FLAG_HAS_NOTE;
  if (includeQty && (Number(item.qty) || 1) > 1) flags |= FLAG_HAS_QTY;

  w.u16(dex);
  w.u8(knownFormCode);
  w.u8(flags);
  const g = normGenderVal(item.gender);
  w.u8(g === 'm' ? 1 : g === 'f' ? 2 : 0);
  if (flags & FLAG_HAS_QTY) w.u8(Math.max(1, Math.min(255, Number(item.qty) || 1)));
  if (flags & FLAG_HAS_FORM_STR) w.str(customFormText, 96);
  if (flags & FLAG_HAS_NOTE) w.str(noteText, 36);
}

function readPokeItem(r, isOffer) {
  const dex = r.u16();
  const formCode = r.u8();
  const flags = r.u8();
  const extra = r.u8();
  const gender = extra === 1 ? 'm' : extra === 2 ? 'f' : '';
  const qty = isOffer ? ((flags & FLAG_HAS_QTY) ? r.u8() : 1) : undefined;
  const form = CODE_TO_FORM.has(formCode) ? CODE_TO_FORM.get(formCode) : 'custom';
  const customFormLabel = (flags & FLAG_HAS_FORM_STR) ? r.str() : '';
  const note = (flags & FLAG_HAS_NOTE) ? r.str() : '';

  return {
    dex,
    form,
    formLabel: customFormLabel || (form === 'normal' ? '' : form),
    ...(gender ? { gender } : {}),
    shiny: Boolean(flags & FLAG_SHINY),
    bg: (flags & FLAG_BG_LOC) ? 'location' : (flags & FLAG_BG_SP) ? 'special' : 'none',
    gmax: Boolean(flags & FLAG_GMAX),
    move: Boolean(flags & FLAG_MOVE),
    ...(isOffer ? { qty } : {}),
    note
  };
}

export async function encodeHostPayload({
  hostUid = 0,
  snapId = 0,
  nickname,
  hostLang,
  wants,
  offers
}) {
  const activeWants = (wants || []).filter((x) => !x.paused);
  const activeOffers = (offers || []).filter((x) => !x.paused && (Number(x.qty) || 0) >= 1);

  const w = new ByteWriter();
  w.u8(FORMAT_VERSION);
  w.u32(hostUid >>> 0);
  w.u16(snapId & 0xffff);
  w.u8(Math.max(0, LANG_CODES.indexOf(hostLang || 'ja')));
  w.str(String(nickname || '').trim().slice(0, 24), 48);

  w.u16(activeWants.length);
  for (const item of activeWants) writePokeItem(w, item, false);

  w.u16(activeOffers.length);
  for (const item of activeOffers) writePokeItem(w, item, true);

  const rawBytes = w.toUint8Array();
  const { bytes: packedBytes, compressed } = await compressBytes(rawBytes);
  const token = bytesToBase64Url(packedBytes);

  return {
    token,
    stats: {
      wantsCount: activeWants.length,
      offersCount: activeOffers.length,
      totalItems: activeWants.length + activeOffers.length,
      rawBytes: rawBytes.length,
      packedBytes: packedBytes.length,
      tokenChars: token.length,
      compressed
    }
  };
}

export async function decodeHostPayload(token) {
  const t0 = performance.now();
  const wrapped = base64UrlToBytes(token);
  const raw = await decompressBytes(wrapped);
  const r = new ByteReader(raw);

  const version = r.u8();
  if (version !== FORMAT_VERSION) {
    const err = new Error(`Unsupported host QR version: ${version}`);
    err.code = 'QR_VERSION_MISMATCH';
    throw err;
  }
  const hostUid = r.u32();
  const snapId = r.u16();
  const hostLang = LANG_CODES[r.u8()] || 'ja';
  const nickname = r.str();

  const wantsLen = r.u16();
  const wants = [];
  for (let i = 0; i < wantsLen; i++) wants.push({ idx: i, ...readPokeItem(r, false) });

  const offersLen = r.u16();
  const offers = [];
  for (let i = 0; i < offersLen; i++) offers.push({ idx: i, ...readPokeItem(r, true) });

  return {
    version,
    hostUid,
    snapId,
    hostLang,
    nickname,
    wants,
    offers,
    decodeMs: Math.round((performance.now() - t0) * 10) / 10
  };
}

export async function buildHostShareUrl({
  baseUrl,
  hostUid = 0,
  snapId = 0,
  nickname,
  hostLang,
  partnerLang,
  wants,
  offers,
  mediaRef = '',
  inboxRef = '',
  catalogRef = '',
  boardRef = '',
  shareId = '',
  preEncoded = null
}) {
  const { token, stats } = preEncoded || await encodeHostPayload({
    hostUid,
    snapId,
    nickname,
    hostLang,
    wants,
    offers
  });
  const url = new URL(baseUrl);
  url.search = '';
  url.searchParams.set('mode', 'guest');
  url.searchParams.set('l', partnerLang || 'en');
  // Share QR (?s=<shareId>, proto.15): the board snapshot and the guest
  // inbox both live on the server under one unguessable id, so the QR
  // carries neither the list (d=) nor a personal-KV board/inbox ref
  // (b=/ib=). Older clients ignore s= and stay in host mode; d=/b= QRs
  // issued before keep working unchanged.
  if (shareId) {
    url.searchParams.set('s', String(shareId));
  } else if (boardRef) {
    url.searchParams.set('b', String(boardRef));
  } else {
    url.searchParams.set('d', token);
  }
  if (mediaRef) url.searchParams.set('m', String(mediaRef));
  if (catalogRef) url.searchParams.set('c', String(catalogRef));
  if (inboxRef) url.searchParams.set('ib', String(inboxRef));
  const fullUrl = url.toString();

  return {
    url: fullUrl,
    token,
    boardRef: boardRef ? String(boardRef) : '',
    shareId: shareId ? String(shareId) : '',
    isCloudBoard: Boolean(boardRef),
    isServerShare: Boolean(shareId),
    stats: { ...stats, urlChars: fullUrl.length }
  };
}


// Parse a host share URL (scanned/pasted) into its guest-launch parts.
// Accepts every issued form: offline ?d=, personal-KV cloud board ?b=
// (plus ?ib= inbox), and server share ?s=<shareId> (proto.15). Returns
// null when the text is not a guest URL with a payload reference.
export function parseHostShareUrl(rawText) {
  let u;
  try { u = new URL(String(rawText || '').trim()); } catch { return null; }
  if (u.searchParams.get('mode') !== 'guest') return null;
  const parts = {
    token: u.searchParams.get('d') || '',
    boardRef: u.searchParams.get('b') || '',
    shareId: u.searchParams.get('s') || '',
    mediaRef: u.searchParams.get('m') || '',
    catalogRef: u.searchParams.get('c') || '',
    inboxRef: u.searchParams.get('ib') || '',
    lang: u.searchParams.get('l') || ''
  };
  if (!parts.token && !parts.boardRef && !parts.shareId) return null;
  return parts;
}

// ==========================================================================
// Deal Confirmation QR (Host -> Guest GO Search Sheet, ?mode=deal)
// Privacy-strict: ONLY nicknames & the 2 agreed Pokémon. Zero friend code.
// ==========================================================================
export const DEAL_FORMAT_VERSION = 2;

export async function encodeDealPayload({
  hostNickname = '',
  guestLabel = '',
  hostLang = 'ja',
  partnerLang = 'en',
  hostItem = null,
  guestItem = null
}) {
  const hasHost = Boolean(hostItem && !hostItem.isOther && Number(hostItem.dex) > 0);
  const hasGuest = Boolean(guestItem && !guestItem.isOther && Number(guestItem.dex) > 0);

  const w = new ByteWriter();
  w.u8(DEAL_FORMAT_VERSION);
  w.u8(Math.max(0, LANG_CODES.indexOf(hostLang || 'ja')));
  w.u8(Math.max(0, LANG_CODES.indexOf(partnerLang || 'en')));
  w.str(String(hostNickname || '').trim().slice(0, 24), 48);
  w.str(String(guestLabel || '').trim().slice(0, 24), 48);

  const flags = (hasHost ? 1 : 0) | (hasGuest ? 2 : 0);
  w.u8(flags);
  if (hasHost) writePokeItem(w, hostItem, false);
  if (hasGuest) writePokeItem(w, guestItem, false);

  const rawBytes = w.toUint8Array();
  const { bytes: packedBytes, compressed } = await compressBytes(rawBytes);
  const token = bytesToBase64Url(packedBytes);

  return { token, rawBytes: rawBytes.length, packedBytes: packedBytes.length, compressed };
}

export async function decodeDealPayload(token) {
  const wrapped = base64UrlToBytes(token);
  const raw = await decompressBytes(wrapped);
  const r = new ByteReader(raw);

  const version = r.u8();
  if (version !== DEAL_FORMAT_VERSION) {
    const err = new Error(`Unsupported deal QR version: ${version}`);
    err.code = 'QR_VERSION_MISMATCH';
    throw err;
  }
  const hostLang = LANG_CODES[r.u8()] || 'ja';
  const partnerLang = LANG_CODES[r.u8()] || 'en';
  const hostNickname = r.str();
  const guestLabel = r.str();
  const flags = r.u8();
  const hostItem = (flags & 1) ? { isOther: false, ...readPokeItem(r, false) } : { isOther: true };
  const guestItem = (flags & 2) ? { isOther: false, ...readPokeItem(r, false) } : { isOther: true };

  return {
    version,
    hostLang,
    partnerLang,
    hostNickname,
    guestLabel,
    hostItem,
    guestItem
  };
}

export async function buildDealShareUrl({
  baseUrl,
  hostNickname = '',
  guestLabel = '',
  hostLang = 'ja',
  partnerLang = 'en',
  hostItem = null,
  guestItem = null
}) {
  const { token } = await encodeDealPayload({
    hostNickname,
    guestLabel,
    hostLang,
    partnerLang,
    hostItem,
    guestItem
  });
  const url = new URL(baseUrl);
  url.search = '';
  url.searchParams.set('mode', 'deal');
  url.searchParams.set('l', partnerLang || 'en');
  url.searchParams.set('d', token);
  return { url: url.toString(), token };
}

export const RETURN_QR_PREFIX = 'PTB1:';

function writeIndexList(w, indices) {
  const unique = Array.from(new Set((indices || []).map((n) => Number(n)).filter((n) => n >= 0 && n <= 65535)))
    .sort((a, b) => a - b);
  w.u16(unique.length);
  for (const idx of unique) w.u16(idx);
}

function readIndexList(r) {
  const len = r.u16();
  const out = [];
  for (let i = 0; i < len; i++) out.push(r.u16());
  return out;
}

export async function encodeGuestReturn({
  hostUid = 0,
  snapId = 0,
  guestId,
  guestNickname,
  guestLang,
  wantOfferIndices,
  haveWantIndices,
  customOffers
}) {
  const customs = customOffers || [];
  const w = new ByteWriter();
  w.u8(FORMAT_VERSION);
  w.u32(hostUid >>> 0);
  w.u16(snapId & 0xffff);
  w.u8(Math.max(0, LANG_CODES.indexOf(guestLang || 'en')));
  w.str(String(guestId || 'A1').slice(0, 6), 12);
  w.str(String(guestNickname || '').slice(0, 20), 40);

  writeIndexList(w, wantOfferIndices);
  writeIndexList(w, haveWantIndices);

  w.u16(customs.length);
  for (const item of customs) writePokeItem(w, item, false);

  const rawBytes = w.toUint8Array();
  const { bytes: packedBytes, compressed } = await compressBytes(rawBytes);
  const payload = RETURN_QR_PREFIX + bytesToBase64Url(packedBytes);

  return {
    payload,
    stats: {
      rawBytes: rawBytes.length,
      packedBytes: packedBytes.length,
      payloadChars: payload.length,
      compressed
    }
  };
}

export async function decodeGuestReturn(rawText) {
  const t0 = performance.now();
  const trimmed = String(rawText || '').trim();
  if (!trimmed.toUpperCase().startsWith(RETURN_QR_PREFIX)) {
    throw new Error('Not a valid PokéTrade Return QR (missing PTB1: prefix)');
  }
  const token = trimmed.slice(RETURN_QR_PREFIX.length).trim();
  const wrapped = base64UrlToBytes(token);
  const raw = await decompressBytes(wrapped);
  const r = new ByteReader(raw);

  const version = r.u8();
  if (version !== FORMAT_VERSION) {
    const err = new Error(`Unsupported return QR version: ${version}`);
    err.code = 'QR_VERSION_MISMATCH';
    throw err;
  }
  const hostUid = r.u32();
  const snapId = r.u16();
  const guestLang = LANG_CODES[r.u8()] || 'en';
  const guestId = r.str();
  const guestNickname = r.str();
  const wantOfferIndices = readIndexList(r);
  const haveWantIndices = readIndexList(r);

  const customLen = r.u16();
  const customOffers = [];
  for (let i = 0; i < customLen; i++) customOffers.push(readPokeItem(r, false));

  return {
    version,
    hostUid,
    snapId,
    guestId,
    guestNickname,
    guestLang,
    wantOfferIndices,
    haveWantIndices,
    customOffers,
    decodeMs: Math.round((performance.now() - t0) * 10) / 10
  };
}

export function renderQrToCanvas(
  canvas,
  text,
  { ecc = DEFAULT_QR_ECC, targetSize = 300, quietModules = 4 } = {}
) {
  if (typeof window.qrcode !== 'function') {
    throw new Error('qrcode-generator library not loaded');
  }
  const qr = window.qrcode(0, ecc);
  qr.addData(text, 'Byte');
  qr.make();

  const moduleCount = qr.getModuleCount();
  const qrVersion = Math.round((moduleCount - 17) / 4);
  const totalModules = moduleCount + quietModules * 2;
  const scale = Math.max(2, Math.floor((targetSize * (window.devicePixelRatio || 1)) / totalModules));
  const pixelSize = totalModules * scale;

  canvas.width = pixelSize;
  canvas.height = pixelSize;
  canvas.style.width = `${Math.min(targetSize, Math.round(pixelSize / (window.devicePixelRatio || 1)))}px`;
  canvas.style.height = canvas.style.width;

  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, pixelSize, pixelSize);

  ctx.fillStyle = '#14171F';
  for (let row = 0; row < moduleCount; row++) {
    for (let col = 0; col < moduleCount; col++) {
      if (qr.isDark(row, col)) {
        ctx.fillRect((col + quietModules) * scale, (row + quietModules) * scale, scale, scale);
      }
    }
  }

  const rating =
    qrVersion <= 14 ? 'easy' :
    qrVersion <= 20 ? 'moderate' :
    'dense';

  return { moduleCount, qrVersion, ecc, rating };
}
