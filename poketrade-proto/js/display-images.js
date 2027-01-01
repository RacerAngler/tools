// ==========================================================================
// PokéTrade Board — Pokémon image display mode (silhouette by default)
//
// Default: Pokémon are shown as silhouettes. Only when the user opts in
// (Settings toggle, prefs.pokemonImagesOptIn) are sprites and costume /
// background images shown.
//
// The silhouette source is a future dedicated Worker. Its base URL is
// configurable (prefs.silhouetteBaseUrl, settable via
// Store.setSilhouetteBaseUrl); the built-in default below is empty until
// that Worker exists. While the base URL is unset — or a silhouette
// image fails to load — callers fall back to the conventional display,
// so nothing breaks before the Worker is deployed.
//
// Expected Worker route:  GET {base}/silhouette/{dex}.png
// (one silhouette per species; shiny / form / costume do not apply).
// ==========================================================================

export const DEFAULT_SILHOUETTE_BASE_URL = '';
// Placeholder for the future dedicated silhouette Worker, e.g.
// 'https://silhouette.poketradeboard.workers.dev' once it is deployed.

let optIn = false;
let baseUrl = DEFAULT_SILHOUETTE_BASE_URL;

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

// True only when silhouettes can actually be served: not opted in AND a
// silhouette source is configured. When false, conventional display is
// used (opt-in, or fallback while the Worker is not deployed yet).
export function shouldUseSilhouette() {
  return !optIn && Boolean(baseUrl);
}

export function getSilhouetteUrl(dex) {
  const id = Number(dex) || 0;
  if (!id || !baseUrl) return '';
  return `${baseUrl}/silhouette/${id}.png`;
}
