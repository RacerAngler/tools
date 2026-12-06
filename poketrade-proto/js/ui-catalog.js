// ==========================================================================
// PokéTrade Board [PROTO] — Trade Catalog (交換カタログ)
// 1-device quick browsing for 60–80 Pokémon -> Pick candidates -> Trade Board
// Includes seamless "Own Phone QR" escape hatch & 180° flip.
// ==========================================================================

import { t, getFormLabel } from './i18n.js';
import { getSpecialFormLabel, getArtworkUrl, normalizeQuery } from './pokedex.js';

const BASE_FORMS = ['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume'];

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveDisplayForm(item, lang) {
  if (!item.form || item.form === 'normal') return '';
  if (BASE_FORMS.includes(item.form)) {
    if (item.form === 'costume' && item.formLabel) return item.formLabel;
    return getFormLabel(item.form, lang);
  }
  const sp = getSpecialFormLabel(item.dex, item.form);
  if (sp) return sp;
  return item.formLabel || item.form;
}

export class CatalogUI {
  constructor({ store, pokedex, showToast, onOpenQrModal, onLaunchBoardFromCatalog, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.onOpenQrModal = onOpenQrModal;
    this.onLaunchBoardFromCatalog = onLaunchBoardFromCatalog;
    this.syncModalLock = syncModalLock || (() => {});

    this.activeTab = 'offers'; // 'offers' ([Host] Offers) | 'wants' ([Host] Wants)
    this.flipped = false;
    this.filterQ = '';
    this.filterTag = 'all';
    this.pickedOfferIds = new Set();
    this.pickedWantIds = new Set();

    this._bindEvents();
  }

  get hostLang() {
    return this.store.getState().prefs.hostLang;
  }

  get partnerLang() {
    return this.store.getState().prefs.partnerLang;
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  open() {
    this.flipped = false;
    this.filterQ = '';
    this.filterTag = 'all';
    this._el('#input-catalog-search').value = '';
    this._render();
    this._el('#modal-catalog').hidden = false;
    this.syncModalLock();
  }

  close() {
    this._el('#modal-catalog').hidden = true;
    this.syncModalLock();
  }

  _render() {
    const state = this.store.getState();
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const hostNick = state.profile.nickname || 'Host';

    this._el('#catalog-rotatable').classList.toggle('is-flipped', this.flipped);

    // Header: Partner's Language primary + My Language sub
    const pTitle = t('catalogTitle', pLang);
    const hTitle = t('catalogTitle', hLang);
    this._el('#catalog-title').textContent = pLang === hLang ? pTitle : `${pTitle} / ${hTitle}`;
    this._el('#btn-catalog-qr').textContent = t('catalogBtnQr', pLang);
    this._el('#catalog-guide').textContent = t('catalogGuide', pLang);

    // Active pool (only non-paused, and qty >= 1 for offers)
    const activeOffers = state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    const activeWants = state.wants.filter((w) => !w.paused);

    // Clean stale picks if stock dropped to 0 or deleted
    const offerIdSet = new Set(activeOffers.map((o) => o.id));
    const wantIdSet = new Set(activeWants.map((w) => w.id));
    for (const id of Array.from(this.pickedOfferIds)) {
      if (!offerIdSet.has(id)) this.pickedOfferIds.delete(id);
    }
    for (const id of Array.from(this.pickedWantIds)) {
      if (!wantIdSet.has(id)) this.pickedWantIds.delete(id);
    }

    // Explicit Named Ownership tabs
    const offersPickBadge = this.pickedOfferIds.size ? ` (${this.pickedOfferIds.size})` : '';
    const wantsPickBadge = this.pickedWantIds.size ? ` (${this.pickedWantIds.size})` : '';
    this._el('#tab-catalog-offers').textContent =
      `${t('catalogTabHostOffers', pLang, { host: hostNick })} [${activeOffers.length}]${offersPickBadge}`;
    this._el('#tab-catalog-wants').textContent =
      `${t('catalogTabHostWants', pLang, { host: hostNick })} [${activeWants.length}]${wantsPickBadge}`;
    this._el('#tab-catalog-offers').classList.toggle('is-active', this.activeTab === 'offers');
    this._el('#tab-catalog-wants').classList.toggle('is-active', this.activeTab === 'wants');

    // Search & filter chips
    this._el('#input-catalog-search').placeholder = t('searchPlaceholder', pLang);
    this._el('#btn-catalog-clear-search').hidden = !this.filterQ;

    const chips = [
      { key: 'all', label: t('filterAll', pLang) },
      { key: 'shiny', label: t('filterShiny', pLang) },
      { key: 'bg', label: t('filterBg', pLang) },
      { key: 'gmax', label: t('filterGmax', pLang) },
      { key: 'move', label: t('filterMove', pLang) }
    ];
    this._el('#catalog-filter-chips').innerHTML = chips
      .map(
        (c) =>
          `<button class="chip ${this.filterTag === c.key ? 'is-active' : ''}" data-cat-filter="${c.key}" type="button">${escapeHtml(c.label)}</button>`
      )
      .join('');

    // Filter active list
    const sourceList = this.activeTab === 'offers' ? activeOffers : activeWants;
    const qNorm = normalizeQuery(this.filterQ);
    const filtered = sourceList.filter((item) => {
      if (this.filterTag === 'shiny' && !item.shiny) return false;
      if (this.filterTag === 'bg' && item.bg === 'none') return false;
      if (this.filterTag === 'gmax' && !item.gmax) return false;
      if (this.filterTag === 'move' && !item.move) return false;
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

    const grid = this._el('#catalog-card-grid');
    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-card">${escapeHtml(t('emptyList', pLang))}</div>`;
    } else {
      const pickedSet = this.activeTab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
      grid.innerHTML = filtered
        .map((item) => {
          const isPicked = pickedSet.has(item.id);
          const names = item.name || this.pokedex.getNames(item.dex);
          const pName = names[pLang] || names.en || `#${item.dex}`;
          const hName = names[hLang] || names.en || '';
          const formP = resolveDisplayForm(item, pLang);
          const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
          const metaLine = [isUnown ? '' : formP, item.note].filter(Boolean).join(' · ');
          const badges = [
            item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
            item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
            item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
            item.gmax ? `<span class="tag">👑</span>` : '',
            item.move ? `<span class="tag">⚔️</span>` : ''
          ].join('');

          return `
            <button class="poke-card poke-card-selectable catalog-card ${item.shiny ? 'is-shiny-card' : ''} ${isPicked ? 'is-selected' : ''}"
                    data-cat-pick="${escapeHtml(item.id)}" type="button">
              <div class="poke-card-head">
                <span class="mono poke-dex">#${String(item.dex).padStart(4, '0')}</span>
                <span class="select-check ${isPicked ? 'is-on' : ''}">${isPicked ? '✓' : ''}</span>
              </div>
              <div class="artwork-stage artwork-stage-compact ${item.shiny ? 'is-shiny' : ''}">
                <img class="poke-artwork" src="${getArtworkUrl(item.dex, item.shiny)}" alt="${escapeHtml(pName)}" loading="lazy"
                     onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
                <span class="sprite-fallback mono" hidden>#${item.dex}</span>
                ${isUnown ? `<span class="unown-badge mono">${escapeHtml(item.form)}</span>` : ''}
                ${this.activeTab === 'offers' && item.qty ? `<span class="qty-corner mono">×${item.qty}</span>` : ''}
              </div>
              <div class="poke-title-col">
                <div class="poke-name">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</div>
                ${hLang !== pLang && hName ? `<div class="poke-partner-sub">${escapeHtml(hName)}</div>` : ''}
                ${metaLine ? `<div class="poke-meta">${escapeHtml(metaLine)}</div>` : ''}
              </div>
              <div class="tag-row">${badges}</div>
            </button>
          `;
        })
        .join('');
    }

    // Sticky footer counts & CTA
    this._el('#catalog-picked-offers-lbl').textContent = t('catalogPickedOffers', hLang);
    this._el('#catalog-picked-offers-val').textContent = String(this.pickedOfferIds.size);
    this._el('#catalog-picked-wants-lbl').textContent = t('catalogPickedWants', hLang);
    this._el('#catalog-picked-wants-val').textContent = String(this.pickedWantIds.size);
    this._el('#btn-catalog-clear-picks').hidden =
      this.pickedOfferIds.size === 0 && this.pickedWantIds.size === 0;
    this._el('#btn-catalog-to-board').textContent = t('catalogBtnToBoard', hLang);
  }

  _launchTradeBoard() {
    const state = this.store.getState();
    const activeOffers = state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    const activeWants = state.wants.filter((w) => !w.paused);

    const chosenOffers = this.pickedOfferIds.size > 0
      ? activeOffers.filter((o) => this.pickedOfferIds.has(o.id))
      : [];
    const chosenWants = this.pickedWantIds.size > 0
      ? activeWants.filter((w) => this.pickedWantIds.has(w.id))
      : [];

    if (chosenOffers.length === 0 && chosenWants.length === 0) {
      this.showToast(t('catalogEmptyPickToast', this.hostLang));
    }

    const syntheticEntry = {
      guest: {
        guestId: 'CAT',
        nickname: t('catalogDirectPartner', this.partnerLang),
        lang: this.partnerLang
      },
      requestedOffers: chosenOffers.map((item) => ({
        item,
        available: (Number(item.qty) || 0) >= 1 && !item.paused,
        outOfStock: (Number(item.qty) || 0) === 0,
        paused: Boolean(item.paused)
      })),
      matchedWants: chosenWants.map((item) => ({
        item,
        isExactWantMatch: true
      })),
      customOffers: []
    };

    this.close();
    this.onLaunchBoardFromCatalog(syntheticEntry, {
      autoSelectSingle: true
    });
  }

  _bindEvents() {
    this._el('#btn-open-catalog').addEventListener('click', () => this.open());
    this._el('#btn-close-catalog').addEventListener('click', () => this.close());

    this._el('#btn-catalog-flip').addEventListener('click', () => {
      this.flipped = !this.flipped;
      this._el('#catalog-rotatable').classList.toggle('is-flipped', this.flipped);
    });

    this._el('#btn-catalog-qr').addEventListener('click', () => {
      this.close();
      this.onOpenQrModal();
    });

    this._el('#tab-catalog-offers').addEventListener('click', () => {
      this.activeTab = 'offers';
      this._render();
    });
    this._el('#tab-catalog-wants').addEventListener('click', () => {
      this.activeTab = 'wants';
      this._render();
    });

    this._el('#input-catalog-search').addEventListener('input', (e) => {
      this.filterQ = e.target.value;
      this._render();
    });
    this._el('#btn-catalog-clear-search').addEventListener('click', () => {
      this.filterQ = '';
      this._el('#input-catalog-search').value = '';
      this._render();
    });

    this._el('#catalog-filter-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cat-filter]');
      if (!chip) return;
      this.filterTag = chip.dataset.catFilter;
      this._render();
    });

    this._el('#catalog-card-grid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-cat-pick]');
      if (!card) return;
      const id = card.dataset.catPick;
      const set = this.activeTab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
      if (set.has(id)) set.delete(id);
      else set.add(id);
      this._render();
    });

    this._el('#btn-catalog-clear-picks').addEventListener('click', () => {
      this.pickedOfferIds.clear();
      this.pickedWantIds.clear();
      this._render();
    });

    this._el('#btn-catalog-to-board').addEventListener('click', () => this._launchTradeBoard());
  }
}
