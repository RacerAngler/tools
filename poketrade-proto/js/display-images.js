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
// One shared display setting for host and guest screens on this
// device (proto.21, reverting the proto.20 guest-only override at
// the user's direction): if Pokémon images are on, a guest list
// opened from a QR shows images from the start; if off, it starts
// as silhouettes with the "show images" button.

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

export function isPokemonImagesOptIn() {
  return optIn;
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
