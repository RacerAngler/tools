// ==========================================================================
// PokéTrade Board [PROTO] — Trade Catalog (交換カタログ / Phase C)
// Pinned top controls (Tabs -> Search/Sort -> AND Filters) + Slim Cards +
// Tap-to-Open Detail Sheet for Checking Candidates -> Trade Board
// ==========================================================================

import { t, getFormLabel } from './i18n.js';
import {
  getSpecialFormLabel,
  getArtworkUrl,
  normalizeQuery,
  sortPokemonItems
} from './pokedex.js';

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
    this.filterTags = new Set(); // Multi-select AND filters
    this.sortBy = {
      offers: 'recent',
      wants: 'recent'
    };
    this.pickedOfferIds = new Set();
    this.pickedWantIds = new Set();
    this.detailTarget = null; // { tab: 'offers'|'wants', itemId: string }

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
    const prefs = this.store.getState().prefs;
    this.flipped = false;
    this.filterQ = '';
    this.filterTags.clear();
    this.sortBy.offers = prefs.sortOffer || 'recent';
    this.sortBy.wants = prefs.sortWant || 'recent';
    this.detailTarget = null;
    this._el('#input-catalog-search').value = '';
    this._el('#modal-catalog-detail').hidden = true;
    this._render();
    this._el('#modal-catalog').hidden = false;
    const scroller = this._el('#catalog-scroll-body');
    if (scroller) scroller.scrollTop = 0;
    this.syncModalLock();
  }

  close() {
    this._el('#modal-catalog-detail').hidden = true;
    this._el('#modal-catalog').hidden = true;
    this.detailTarget = null;
    this.syncModalLock();
  }

  _getActivePools() {
    const state = this.store.getState();
    const activeOffers = state.offers.filter((o) => !o.paused && (Number(o.qty) || 0) >= 1);
    const activeWants = state.wants.filter((w) => !w.paused);
    return { activeOffers, activeWants };
  }

  _render() {
    const state = this.store.getState();
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const hostNick = state.profile.nickname || 'Host';

    this._el('#catalog-rotatable').classList.toggle('is-flipped', this.flipped);

    // Header
    const pTitle = t('catalogTitle', pLang);
    const hTitle = t('catalogTitle', hLang);
    this._el('#catalog-title').textContent = pLang === hLang ? pTitle : `${pTitle} / ${hTitle}`;
    this._el('#btn-catalog-qr').textContent = t('catalogBtnQr', pLang);
    this._el('#catalog-noqr-banner').textContent = t('catalogNoQrBanner', pLang);
    this._el('#catalog-guide').textContent = t('catalogGuideSlim', pLang);

    const { activeOffers, activeWants } = this._getActivePools();

    // Clean stale picks if stock dropped to 0 or deleted
    const offerIdSet = new Set(activeOffers.map((o) => o.id));
    const wantIdSet = new Set(activeWants.map((w) => w.id));
    for (const id of Array.from(this.pickedOfferIds)) {
      if (!offerIdSet.has(id)) this.pickedOfferIds.delete(id);
    }
    for (const id of Array.from(this.pickedWantIds)) {
      if (!wantIdSet.has(id)) this.pickedWantIds.delete(id);
    }

    // Pinned Tabs (Explicit Named Ownership)
    const offersPickBadge = this.pickedOfferIds.size ? ` ✓${this.pickedOfferIds.size}` : '';
    const wantsPickBadge = this.pickedWantIds.size ? ` ✓${this.pickedWantIds.size}` : '';
    this._el('#tab-catalog-offers').textContent =
      `${t('catalogTabHostOffers', pLang, { host: hostNick })} (${activeOffers.length})${offersPickBadge}`;
    this._el('#tab-catalog-wants').textContent =
      `${t('catalogTabHostWants', pLang, { host: hostNick })} (${activeWants.length})${wantsPickBadge}`;
    this._el('#tab-catalog-offers').classList.toggle('is-active', this.activeTab === 'offers');
    this._el('#tab-catalog-wants').classList.toggle('is-active', this.activeTab === 'wants');

    // Pinned Search + Sort (Partner Language Name Sort)
    this._el('#input-catalog-search').placeholder = t('searchPlaceholder', pLang);
    this._el('#btn-catalog-clear-search').hidden = !this.filterQ;

    const sortSel = this._el('#select-catalog-sort');
    const sortOpts = [
      { val: 'recent', label: t('sortRecent', pLang) },
      { val: 'dex', label: t('sortDex', pLang) },
      { val: 'name', label: t('sortName', pLang) },
      { val: 'rare', label: t('sortRare', pLang) },
      ...(this.activeTab === 'offers' ? [{ val: 'qty', label: t('sortQty', pLang) }] : [])
    ];
    const currentSort = this.sortBy[this.activeTab] || 'recent';
    sortSel.innerHTML = sortOpts
      .map((o) => `<option value="${o.val}">⇅ ${escapeHtml(o.label)}</option>`)
      .join('');
    sortSel.value = sortOpts.some((o) => o.val === currentSort) ? currentSort : 'recent';

    // Pinned Multi-Select AND Filter Chips (Order: All, Shiny, BG, Legendary, UB, G-Max)
    const chips = [
      { key: 'all', label: t('filterAll', pLang) },
      { key: 'shiny', label: t('filterShiny', pLang) },
      { key: 'bg', label: t('filterBg', pLang) },
      { key: 'legendary', label: t('filterLegendary', pLang) },
      { key: 'ub', label: t('filterUb', pLang) },
      { key: 'gmax', label: t('filterGmax', pLang) }
    ];
    this._el('#catalog-filter-chips').innerHTML = chips
      .map((c) => {
        const isActive = c.key === 'all' ? this.filterTags.size === 0 : this.filterTags.has(c.key);
        return `<button class="chip chip-compact ${isActive ? 'is-active' : ''}" data-cat-filter="${c.key}" type="button" aria-pressed="${isActive}">${escapeHtml(c.label)}</button>`;
      })
      .join('');

    // Apply AND filters + display-only sort (in Partner's Language!)
    const sourceList = this.activeTab === 'offers' ? activeOffers : activeWants;
    const qNorm = normalizeQuery(this.filterQ);
    const tags = this.filterTags;

    const filteredRaw = sourceList.filter((item) => {
      if (tags.has('shiny') && !item.shiny) return false;
      if (tags.has('bg') && item.bg === 'none') return false;
      if (tags.has('gmax') && !item.gmax) return false;
      if (tags.has('legendary') && !this.pokedex.isLegendary(item.dex)) return false;
      if (tags.has('ub') && !this.pokedex.isUltraBeast(item.dex)) return false;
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

    const filtered = sortPokemonItems(filteredRaw, {
      sortKey: sortSel.value,
      lang: pLang,
      pokedex: this.pokedex,
      type: this.activeTab === 'offers' ? 'offer' : 'want'
    });

    // Filtered count badge
    const countEl = this._el('#catalog-filter-count');
    countEl.textContent = `${filtered.length}/${sourceList.length}`;
    countEl.classList.toggle('is-filtered', filtered.length !== sourceList.length);

    // Render Slim Horizontal Cards (tap to open detail sheet & check)
    const listEl = this._el('#catalog-card-grid');
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-card">${escapeHtml(t('emptyList', pLang))}</div>`;
    } else {
      const pickedSet = this.activeTab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
      listEl.innerHTML = filtered
        .map((item) => {
          const isPicked = pickedSet.has(item.id);
          const names = item.name || this.pokedex.getNames(item.dex);
          const pName = names[pLang] || names.en || `#${item.dex}`;
          const hName = names[hLang] || names.en || '';
          const formP = resolveDisplayForm(item, pLang);
          const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
          const cls = this.pokedex.getClassification(item.dex);

          const icons = [
            item.shiny ? `<span class="slim-ico slim-ico-shiny" title="Shiny">✨</span>` : '',
            item.bg === 'location' ? `<span class="slim-ico" title="Location BG">🗺️</span>` : '',
            item.bg === 'special' ? `<span class="slim-ico" title="Special BG">🎆</span>` : '',
            item.gmax ? `<span class="slim-ico" title="Gigantamax">👑</span>` : '',
            item.move ? `<span class="slim-ico" title="Special Move">⚔️</span>` : '',
            cls.legendary ? `<span class="slim-ico slim-ico-leg" title="Legendary">🌟</span>` : '',
            cls.ub ? `<span class="slim-ico slim-ico-ub" title="Ultra Beast">👾</span>` : '',
            item.note ? `<span class="slim-ico" title="Note">📝</span>` : ''
          ].join('');

          const formInline = isUnown ? ` (${item.form})` : formP ? ` · ${formP}` : '';

          return `
            <button class="catalog-slim-card ${item.shiny ? 'is-shiny-card' : ''} ${isPicked ? 'is-selected' : ''}"
                    data-cat-detail="${escapeHtml(item.id)}" type="button">
              <div class="slim-icon-wrap ${item.shiny ? 'is-shiny' : ''}">
                <img class="slim-artwork" src="${getArtworkUrl(item.dex, item.shiny)}" alt="" loading="lazy"
                     onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
                <span class="sprite-fallback mono" hidden>#${item.dex}</span>
                ${isUnown ? `<span class="unown-badge unown-badge-xs mono">${escapeHtml(item.form)}</span>` : ''}
              </div>

              <div class="slim-main">
                <div class="slim-line-top">
                  <span class="slim-name">${escapeHtml(pName)}</span>
                  ${formInline ? `<span class="slim-form">${escapeHtml(formInline)}</span>` : ''}
                </div>
                <div class="slim-line-bottom">
                  ${hLang !== pLang && hName ? `<span class="slim-sub-name">${escapeHtml(hName)}</span>` : ''}
                  <span class="slim-icons">${icons}</span>
                </div>
              </div>

              <div class="slim-right">
                ${this.activeTab === 'offers' && item.qty ? `<span class="mono slim-qty">×${item.qty}</span>` : ''}
                <span class="select-check ${isPicked ? 'is-on' : ''}">${isPicked ? '✓' : ''}</span>
              </div>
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

  // -------------------- Tap Slim Card -> Detail Sheet Modal --------------------
  _openDetailModal(itemId) {
    const { activeOffers, activeWants } = this._getActivePools();
    const list = this.activeTab === 'offers' ? activeOffers : activeWants;
    const item = list.find((x) => x.id === itemId);
    if (!item) return;

    this.detailTarget = { tab: this.activeTab, itemId };
    this._renderDetailModal(item);
    this._el('#modal-catalog-detail').hidden = false;
    this.syncModalLock();
  }

  _closeDetailModal() {
    this._el('#modal-catalog-detail').hidden = true;
    this.detailTarget = null;
    this.syncModalLock();
  }

  _renderDetailModal(item) {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const hostNick = this.store.getState().profile.nickname || 'Host';
    const tab = this.detailTarget?.tab || this.activeTab;
    const pickedSet = tab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
    const isPicked = pickedSet.has(item.id);

    // Match 180° flip orientation of the catalog so partner sees detail right-side-up
    this._el('#catalog-detail-sheet').classList.toggle('is-flipped', this.flipped);

    const names = item.name || this.pokedex.getNames(item.dex);
    const pName = names[pLang] || names.en || `#${item.dex}`;
    const hName = names[hLang] || names.en || '';
    const formP = resolveDisplayForm(item, pLang);
    const formH = resolveDisplayForm(item, hLang);
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
    const cls = this.pokedex.getClassification(item.dex);

    this._el('#catalog-detail-owner').textContent =
      tab === 'offers'
        ? t('catalogTabHostOffers', pLang, { host: hostNick })
        : t('catalogTabHostWants', pLang, { host: hostNick });
    this._el('#catalog-detail-dex').textContent = `#${String(item.dex).padStart(4, '0')}`;

    const artWrap = this._el('#catalog-detail-art-wrap');
    artWrap.className = `catalog-detail-art-wrap ${item.shiny ? 'is-shiny' : ''}`;
    artWrap.innerHTML = `
      <img class="catalog-detail-art" src="${getArtworkUrl(item.dex, item.shiny)}" alt="${escapeHtml(pName)}"
           onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
      <span class="sprite-fallback mono" hidden>#${item.dex}</span>
      ${isUnown ? `<span class="unown-badge unown-badge-lg mono">${escapeHtml(item.form)}</span>` : ''}
    `;

    this._el('#catalog-detail-name-p').textContent =
      `${pName}${isUnown ? ` (${item.form})` : ''}`;
    const subEl = this._el('#catalog-detail-name-h');
    subEl.hidden = hLang === pLang || !hName;
    subEl.textContent = `${hName}${isUnown ? ` (${item.form})` : ''}`;

    // Full descriptive attribute badges
    const detailPills = [];
    if (item.shiny) detailPills.push(`<span class="detail-pill tag-shiny">${escapeHtml(t('attrShiny', pLang))}</span>`);
    if (item.bg === 'location') detailPills.push(`<span class="detail-pill">${escapeHtml(t('attrBgLoc', pLang))}</span>`);
    if (item.bg === 'special') detailPills.push(`<span class="detail-pill">${escapeHtml(t('attrBgSp', pLang))}</span>`);
    if (item.gmax) detailPills.push(`<span class="detail-pill">${escapeHtml(t('attrGmax', pLang))}</span>`);
    if (item.move) detailPills.push(`<span class="detail-pill">${escapeHtml(t('attrMove', pLang))}</span>`);
    if (cls.legendary) detailPills.push(`<span class="detail-pill tag-leg">${escapeHtml(t('filterLegendary', pLang))}</span>`);
    if (cls.ub) detailPills.push(`<span class="detail-pill tag-ub">${escapeHtml(t('filterUb', pLang))}</span>`);

    this._el('#catalog-detail-attrs').innerHTML = detailPills.length
      ? detailPills.join('')
      : `<span class="field-help" style="margin:0;">${escapeHtml(t('catalogDetailNoAttrs', pLang))}</span>`;

    // Structured meta rows (Form, Stock, Note)
    const metaRows = [];
    if (formP) {
      const formVal = hLang !== pLang && formH && formH !== formP ? `${formP} / ${formH}` : formP;
      metaRows.push(`
        <div class="detail-meta-row">
          <span class="field-label">${escapeHtml(t('catalogDetailFormLabel', pLang))}</span>
          <strong>${escapeHtml(formVal)}</strong>
        </div>`);
    }
    if (tab === 'offers' && item.qty !== undefined) {
      metaRows.push(`
        <div class="detail-meta-row">
          <span class="field-label">${escapeHtml(t('catalogDetailStockLabel', pLang))}</span>
          <strong class="mono">×${item.qty}</strong>
        </div>`);
    }
    if (item.note) {
      metaRows.push(`
        <div class="detail-meta-row">
          <span class="field-label">${escapeHtml(t('catalogDetailNoteLabel', pLang))}</span>
          <strong>${escapeHtml(item.note)}</strong>
        </div>`);
    }
    const metaBox = this._el('#catalog-detail-meta');
    metaBox.hidden = metaRows.length === 0;
    metaBox.innerHTML = metaRows.join('');

    // Primary Check / Uncheck button
    const toggleBtn = this._el('#btn-catalog-detail-toggle');
    toggleBtn.className = isPicked
      ? 'btn btn-danger-outline btn-block'
      : 'btn btn-accent btn-block';
    toggleBtn.textContent = isPicked
      ? t('catalogDetailUncheck', pLang)
      : t('catalogDetailCheck', pLang);

    this._el('#btn-catalog-detail-close-bottom').textContent = t('btnClose', pLang);
  }

  _toggleCurrentDetailPick() {
    if (!this.detailTarget) return;
    const { tab, itemId } = this.detailTarget;
    const set = tab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
    let checked = false;
    if (set.has(itemId)) {
      set.delete(itemId);
      checked = false;
    } else {
      set.add(itemId);
      checked = true;
    }
    this._closeDetailModal();
    this._render();
    this.showToast(
      checked ? t('catalogToastChecked', this.partnerLang) : t('catalogToastUnchecked', this.partnerLang),
      { duration: 1500 }
    );
  }

  _launchTradeBoard() {
    const { activeOffers, activeWants } = this._getActivePools();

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

    const switchTab = (tab) => {
      this.activeTab = tab;
      this._render();
      const scroller = this._el('#catalog-scroll-body');
      if (scroller) scroller.scrollTop = 0;
    };
    this._el('#tab-catalog-offers').addEventListener('click', () => switchTab('offers'));
    this._el('#tab-catalog-wants').addEventListener('click', () => switchTab('wants'));

    this._el('#input-catalog-search').addEventListener('input', (e) => {
      this.filterQ = e.target.value;
      this._render();
    });
    this._el('#btn-catalog-clear-search').addEventListener('click', () => {
      this.filterQ = '';
      this._el('#input-catalog-search').value = '';
      this._render();
    });

    this._el('#select-catalog-sort').addEventListener('change', (e) => {
      this.sortBy[this.activeTab] = e.target.value;
      this._render();
    });

    // Multi-select AND filter chips
    this._el('#catalog-filter-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cat-filter]');
      if (!chip) return;
      const key = chip.dataset.catFilter;
      if (key === 'all') {
        this.filterTags.clear();
      } else if (this.filterTags.has(key)) {
        this.filterTags.delete(key);
      } else {
        this.filterTags.add(key);
      }
      this._render();
    });

    // Tap slim card -> open Detail Sheet
    this._el('#catalog-card-grid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-cat-detail]');
      if (!card) return;
      this._openDetailModal(card.dataset.catDetail);
    });

    // Detail Sheet actions
    this._el('#btn-close-catalog-detail').addEventListener('click', () => this._closeDetailModal());
    this._el('#btn-catalog-detail-close-bottom').addEventListener('click', () => this._closeDetailModal());
    this._el('#btn-catalog-detail-toggle').addEventListener('click', () => this._toggleCurrentDetailPick());

    this._el('#btn-catalog-clear-picks').addEventListener('click', () => {
      this.pickedOfferIds.clear();
      this.pickedWantIds.clear();
      this._render();
    });

    this._el('#btn-catalog-to-board').addEventListener('click', () => this._launchTradeBoard());
  }
}
