// ==========================================================================
// PokéTrade Board — Pokémon image display mode (silhouette by default)
//
// Default: Pokémon are shown as silhouettes. Only when the user opts in
// (Settings toggle, prefs.pokemonImagesOptIn) are sprites and costume /
// background images shown.
//
// The silhouette source is the dedicated silhouette Worker. Its base
// URL is configurable (prefs.silhouetteBaseUrl, settable via
// Store.setSilhouetteBaseUrl); empty means the built-in default below.
// When a silhouette image fails to load, callers fall back to the
// conventional display.
//
// Expected Worker route:  GET {base}/silhouette/{dex}.png
// (one silhouette per species; shiny / form / costume do not apply).
// ==========================================================================

export const DEFAULT_SILHOUETTE_BASE_URL = 'https://silhouette.poketradeboard.workers.dev';

let optIn = false;
let baseUrl = DEFAULT_SILHOUETTE_BASE_URL;
// Guest-screen override (proto.20): null = follow the host setting.
// A guest list opened from a QR always starts as silhouettes, even on
// a device whose host setting already opted in to Pokémon images —
// the host's opt-in is not the guest's. The guest screen sets this to
// false on entry and to true only when its own "show images" button
// is pressed; leaving the guest screen resets it to null so host
// screens keep following the host setting.
let guestOptInOverride = null;

// Accept only https URLs (http on localhost for development), stored
// without a trailing slash. Anything else becomes '' (unset).
export function sanitizeSilhouetteBaseUrl(raw) {
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  try {
    const u = new URL(clean);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(isLocal && u.protocol === 'http:')) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function configurePokemonImageDisplay({ optIn: nextOptIn, baseUrl: nextBaseUrl } = {}) {
  optIn = Boolean(nextOptIn);
  baseUrl = sanitizeSilhouetteBaseUrl(nextBaseUrl) || DEFAULT_SILHOUETTE_BASE_URL;
}

export function setGuestImageDisplayOverride(next) {
  guestOptInOverride = next === null || next === undefined ? null : Boolean(next);
}

export function getGuestImageDisplayOverride() {
  return guestOptInOverride;
}

export function isPokemonImagesOptIn() {
  return guestOptInOverride !== null ? guestOptInOverride : optIn;
}

export function getSilhouetteBaseUrl() {
  return baseUrl;
}

// True when silhouettes should be shown: the user has not opted in to
// Pokémon images. A silhouette that fails to load falls back to the
// conventional artwork per image (see pokedex.js).
export function shouldUseSilhouette() {
  return !isPokemonImagesOptIn() && Boolean(baseUrl);
}

export function getSilhouetteUrl(dex) {
  const id = Number(dex) || 0;
  if (!id || !baseUrl) return '';
  return `${baseUrl}/silhouette/${id}.png`;
}
