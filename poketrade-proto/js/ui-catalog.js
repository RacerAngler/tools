// ==========================================================================
// PokéTrade Board v1.1.0 — Trade Catalog (交換カタログ / Phase H Unified)
// Pinned top controls + Unified Slim Cards (body=detail, check=instant)
// ==========================================================================

import { t, formatLangSwapPill } from './i18n.js';
import { normalizeQuery, sortPokemonItems } from './pokedex.js';
import { escapeHtml, renderSlimCard, renderFilterChipLabel, renderDetailSheetHtml } from './ui-cards.js';

export class CatalogUI {
  constructor({ store, pokedex, showToast, onOpenQrModal, onLaunchBoardFromCatalog, onDirectDealFromCatalog, onPartnerLangChange, onStateChanged, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.onOpenQrModal = onOpenQrModal;
    this.onLaunchBoardFromCatalog = onLaunchBoardFromCatalog;
    this.onDirectDealFromCatalog = typeof onDirectDealFromCatalog === 'function' ? onDirectDealFromCatalog : null;
    this.onPartnerLangChange = onPartnerLangChange || (() => {});
    this.onStateChanged = onStateChanged || (() => {});
    this.syncModalLock = syncModalLock || (() => {});

    this.activeTab = 'offers'; // 'offers' ([Host] Offers) | 'wants' ([Host] Wants)
    this.primarySide = 'partner'; // Default: Partner/Guest language primary
    this.flipped = false;
    this.filterQ = '';
    this.filterTags = new Set(); // Multi-select AND filters
    this.sortBy = {
      offers: 'recent',
      wants: 'recent'
    };
    this.pickedOfferIds = new Set();
    this.pickedWantIds = new Set();
    this.existingGuestId = null;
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

  open({ partnerLang = null, primarySide = 'partner', resetPicks = false, existingGuestId = null } = {}) {
    if (partnerLang && partnerLang !== this.partnerLang) {
      this.store.setLanguages({ partnerLang });
      this.onStateChanged();
    }
    const prefs = this.store.getState().prefs;
    this.primarySide = primarySide || 'partner';
    this.existingGuestId = existingGuestId || null;
    this.flipped = false;
    this.filterQ = '';
    this.filterTags.clear();
    if (resetPicks) {
      this.pickedOfferIds.clear();
      this.pickedWantIds.clear();
    }
    this.sortBy.offers = prefs.sortOffer || 'recent';
    this.sortBy.wants = prefs.sortWant || 'recent';
    this.detailTarget = null;
    this._el('#input-catalog-search').value = '';
    this._el('#modal-catalog-detail').hidden = true;
    if ((this.hostLang === 'th' || this.partnerLang === 'th') && this.pokedex?.loadThaiNames) {
      this.pokedex.loadThaiNames().then((changed) => {
        if (changed && !this._el('#modal-catalog').hidden) this.render();
      }).catch(() => {});
    }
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

  _getDisplayLangs() {
    const hLang = this.hostLang;
    const pLang = this.partnerLang;
    const primaryLang = this.primarySide === 'host' ? hLang : pLang;
    const subLang = this.primarySide === 'host' ? pLang : hLang;
    return { hLang, pLang, primaryLang, subLang };
  }

  render() {
    this._render();
    if (this.detailTarget && !this._el('#modal-catalog-detail').hidden) {
      const { activeOffers, activeWants } = this._getActivePools();
      const list = this.detailTarget.tab === 'offers' ? activeOffers : activeWants;
      const item = list.find((x) => x.id === this.detailTarget.itemId);
      if (item) this._renderDetailModal(item);
    }
  }

  _render() {
    const state = this.store.getState();
    const { hLang, pLang, primaryLang, subLang } = this._getDisplayLangs();
    const hostNick = state.profile.nickname || t('roleHost', primaryLang);

    this._el('#catalog-rotatable').classList.toggle('is-flipped', this.flipped);
    const catFlipBtn = this._el('#btn-catalog-flip');
    if (catFlipBtn) {
      catFlipBtn.classList.toggle('is-rotated', this.flipped);
      catFlipBtn.setAttribute('aria-pressed', String(this.flipped));
    }

    // Header (Selected language title only + unified top-right EN⇄JP pill)
    const catTitleEl = this._el('#catalog-title');
    if (catTitleEl) catTitleEl.textContent = t('catalogTitle', primaryLang);
    this._el('#btn-catalog-qr').textContent = t('catalogBtnQr', primaryLang);
    this._el('#catalog-noqr-banner').textContent = t('catalogNoQrBanner', primaryLang);
    this._el('#catalog-guide').textContent =
      this.activeTab === 'offers'
        ? t('guideGuestHostOffers', primaryLang, { host: hostNick })
        : t('guideGuestYouOffer', primaryLang);

    const partnerLblEl = this._el('#catalog-partner-lang-label');
    if (partnerLblEl) partnerLblEl.textContent = t('labelPartnerLang', hLang);
    const partnerSel = this._el('#select-catalog-partner-lang');
    if (partnerSel) {
      partnerSel.value = pLang;
      partnerSel.setAttribute('aria-label', t('labelPartnerLang', hLang));
    }

    const langBtn = this._el('#btn-catalog-lang-toggle');
    langBtn.hidden = hLang === pLang;
    langBtn.textContent = formatLangSwapPill(primaryLang, subLang);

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

    // Pinned Tabs (Explicit Named Ownership in primaryLang)
    const offersPickBadge = this.pickedOfferIds.size ? ` ✓${this.pickedOfferIds.size}` : '';
    const wantsPickBadge = this.pickedWantIds.size ? ` ✓${this.pickedWantIds.size}` : '';
    this._el('#tab-catalog-offers').textContent =
      `${t('catalogTabHostOffers', primaryLang, { host: hostNick })} (${activeOffers.length})${offersPickBadge}`;
    this._el('#tab-catalog-wants').textContent =
      `${t('guestTabYouOffer', primaryLang)} (${activeWants.length})${wantsPickBadge}`;
    this._el('#tab-catalog-offers').classList.toggle('is-active', this.activeTab === 'offers');
    this._el('#tab-catalog-wants').classList.toggle('is-active', this.activeTab === 'wants');

    // Pinned Search + Sort (Name Sort follows primaryLang)
    this._el('#input-catalog-search').placeholder = t('searchPlaceholder', primaryLang);
    this._el('#btn-catalog-clear-search').hidden = !this.filterQ;

    const sortSel = this._el('#select-catalog-sort');
    const sortOpts = [
      { val: 'recent', label: t('sortRecent', primaryLang) },
      { val: 'dex', label: t('sortDex', primaryLang) },
      { val: 'name', label: t('sortName', primaryLang) },
      { val: 'rare', label: t('sortRare', primaryLang) },
      ...(this.activeTab === 'offers' ? [{ val: 'qty', label: t('sortQty', primaryLang) }] : [])
    ];
    const currentSort = this.sortBy[this.activeTab] || 'recent';
    sortSel.innerHTML = sortOpts
      .map((o) => `<option value="${o.val}">⇅ ${escapeHtml(o.label)}</option>`)
      .join('');
    sortSel.value = sortOpts.some((o) => o.val === currentSort) ? currentSort : 'recent';

    // Pinned Multi-Select AND Filter Chips (Unified Order)
    const chips = [
      { key: 'all', label: t('filterAll', primaryLang) },
      { key: 'shiny', label: t('filterShiny', primaryLang) },
      { key: 'bg', label: t('filterBg', primaryLang) },
      { key: 'legendary', label: t('filterLegendary', primaryLang) },
      { key: 'ub', label: t('filterUb', primaryLang) },
      { key: 'gmax', label: t('filterGmax', primaryLang) }
    ];
    this._el('#catalog-filter-chips').innerHTML = chips
      .map((c) => {
        const isActive = c.key === 'all' ? this.filterTags.size === 0 : this.filterTags.has(c.key);
        return `<button class="chip chip-compact ${isActive ? 'is-active' : ''}" data-cat-filter="${c.key}" type="button" aria-pressed="${isActive}">${renderFilterChipLabel(c.key, c.label)}</button>`;
      })
      .join('');

    // Apply AND filters + display-only sort (in primaryLang)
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
      lang: primaryLang,
      pokedex: this.pokedex,
      type: this.activeTab === 'offers' ? 'offer' : 'want'
    });

    const countEl = this._el('#catalog-filter-count');
    countEl.textContent = `${filtered.length}/${sourceList.length}`;
    countEl.classList.toggle('is-filtered', filtered.length !== sourceList.length);

    // Render Unified Slim Cards
    const listEl = this._el('#catalog-card-grid');
    const viewMode = state.prefs.catalogViewMode || 'tile';
    this._el('#catalog-view-toggle')?.querySelectorAll('.btn-view-toggle').forEach((btn) => {
      const on = btn.dataset.viewMode === viewMode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    listEl.classList.toggle('is-tile-grid', viewMode === 'tile' && filtered.length > 0);

    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-card">${escapeHtml(t('emptyList', primaryLang))}</div>`;
    } else {
      const pickedSet = this.activeTab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
      const ordered = [
        ...filtered.filter((it) => pickedSet.has(it.id)),
        ...filtered.filter((it) => !pickedSet.has(it.id))
      ];
      listEl.innerHTML = ordered
        .map((item) => {
          const isPicked = pickedSet.has(item.id);
          const rightHtml = `
            ${this.activeTab === 'offers' && item.qty ? `<span class="mono slim-qty">×${item.qty}</span>` : ''}
            <button class="slim-check-btn ${isPicked ? 'is-on' : ''}" data-cat-quick-pick="${escapeHtml(item.id)}" type="button" aria-pressed="${isPicked}" aria-label="Toggle">
              <span class="select-check ${isPicked ? 'is-on' : ''}">${isPicked ? '✓' : ''}</span>
            </button>
          `;
          return renderSlimCard(item, {
            pokedex: this.pokedex,
            primaryLang,
            subLang,
            showSubName: true,
            showNoteIcon: true,
            viewMode,
            isSelected: isPicked,
            bodyAttrs: `data-cat-detail="${escapeHtml(item.id)}"`,
            rightHtml
          });
        })
        .join('');
    }

    // Sticky footer counts & CTA (unified 1-row pill style with Request Detail)
    const wCount = this.pickedOfferIds.size;
    const oCount = this.pickedWantIds.size;
    this._el('#btn-catalog-clear-picks').hidden = wCount === 0 && oCount === 0;
    const pillHtml = (wCount > 0 || oCount > 0)
      ? `<span class="req-mutual-pill mono">★${wCount} ⇄${oCount}</span>`
      : '';
    const isDirectPair = Boolean(this.onDirectDealFromCatalog && wCount === 1 && oCount === 1);
    const ctaKey = isDirectPair ? 'btnDirectDealPair' : 'catalogBtnToBoard';
    this._el('#btn-catalog-to-board').innerHTML =
      `<span>${escapeHtml(t(ctaKey, primaryLang))}</span>${pillHtml}`;
  }

  _togglePick(tab, itemId, { silent = false } = {}) {
    const set = tab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
    let checked = false;
    if (set.has(itemId)) {
      set.delete(itemId);
      checked = false;
    } else {
      set.add(itemId);
      checked = true;
    }
    this._render();
    requestAnimationFrame(() => {
      const btn = this._el('#catalog-card-grid')?.querySelector(`[data-cat-quick-pick="${CSS.escape(itemId)}"]`);
      const card = btn ? btn.closest('article') || btn : null;
      if (card) {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        card.classList.add('is-just-toggled');
        setTimeout(() => card.classList.remove('is-just-toggled'), 550);
      }
    });
    if (!silent) {
      this.showToast(
        checked ? t('catalogToastChecked', this.partnerLang) : t('catalogToastUnchecked', this.partnerLang),
        { duration: 1300 }
      );
    }
  }

  // -------------------- Tap Slim Card -> Shared Detail Sheet --------------------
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
    const { primaryLang: pLang, subLang: hLang } = this._getDisplayLangs();
    const hostNick = this.store.getState().profile.nickname || t('roleHost', pLang);
    const tab = this.detailTarget?.tab || this.activeTab;
    const pickedSet = tab === 'offers' ? this.pickedOfferIds : this.pickedWantIds;
    const isPicked = pickedSet.has(item.id);

    this._el('#catalog-detail-sheet').classList.toggle('is-flipped', this.flipped);

    const view = renderDetailSheetHtml(item, {
      pokedex: this.pokedex,
      primaryLang: pLang,
      subLang: hLang,
      ownerLabel:
        tab === 'offers'
          ? t('catalogTabHostOffers', pLang, { host: hostNick })
          : t('guestTabYouOffer', pLang),
      showQty: tab === 'offers',
      isPicked
    });

    this._el('#catalog-detail-dex').textContent = view.dexText;
    this._el('#catalog-detail-owner').textContent = view.ownerText;
    const artWrap = this._el('#catalog-detail-art-wrap');
    artWrap.className = view.artWrapClass;
    artWrap.innerHTML = view.artHtml;
    this._el('#catalog-detail-name-p').textContent = view.namePrimary;
    const subEl = this._el('#catalog-detail-name-h');
    subEl.hidden = !view.nameSub;
    subEl.textContent = view.nameSub;
    this._el('#catalog-detail-attrs').innerHTML = view.attrsHtml;
    const metaBox = this._el('#catalog-detail-meta');
    metaBox.hidden = !view.hasMeta;
    metaBox.innerHTML = view.metaHtml;

    const toggleBtn = this._el('#btn-catalog-detail-toggle');
    toggleBtn.className = view.toggleClass;
    toggleBtn.textContent = view.toggleText;
    this._el('#btn-catalog-detail-close-bottom').textContent = view.closeText;
  }

  _toggleCurrentDetailPick() {
    if (!this.detailTarget) return;
    const { tab, itemId } = this.detailTarget;
    this._closeDetailModal();
    this._togglePick(tab, itemId, { silent: false });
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

    const pLang = this.partnerLang;
    const reuseId = this.existingGuestId;
    this.pickedOfferIds.clear();
    this.pickedWantIds.clear();
    this.existingGuestId = null;

    this.close();
    if (this.onDirectDealFromCatalog && chosenOffers.length === 1 && chosenWants.length === 1) {
      this.onDirectDealFromCatalog({
        hostOfferItem: chosenOffers[0],
        guestOfferItem: chosenWants[0],
        partnerLang: pLang,
        existingGuestId: reuseId
      });
      return;
    }
    this.onLaunchBoardFromCatalog(
      {
        requestedOfferIds: chosenOffers.map((o) => o.id),
        matchedWantIds: chosenWants.map((w) => w.id),
        partnerLang: pLang,
        existingGuestId: reuseId
      },
      {
        autoSelectSingle: true,
        primarySide: 'host'
      }
    );
  }

  _bindEvents() {
    this._el('#btn-open-catalog').addEventListener('click', () => this.open());
    this._el('#btn-close-catalog').addEventListener('click', () => this.close());

    this._el('#btn-catalog-flip').addEventListener('click', () => {
      this.flipped = !this.flipped;
      this.primarySide = this.flipped ? 'partner' : 'host';
      this._render();
    });

    this._el('#btn-catalog-qr').addEventListener('click', () => {
      this.close();
      this.onOpenQrModal();
    });

    this._el('#select-catalog-partner-lang')?.addEventListener('change', (e) => {
      const nextLang = e.target.value;
      if (!nextLang) return;
      this.store.setLanguages({ partnerLang: nextLang });
      this.primarySide = 'partner';
      this.onPartnerLangChange(nextLang);
      this.onStateChanged();
      this._render();
    });

    this._el('#btn-catalog-lang-toggle').addEventListener('click', () => {
      this.primarySide = this.primarySide === 'partner' ? 'host' : 'partner';
      this._render();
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

    this._el('#catalog-view-toggle')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-view-toggle');
      if (!btn) return;
      this.store.setViewMode('catalog', btn.dataset.viewMode);
      this._render();
    });

    this._el('#select-catalog-sort').addEventListener('change', (e) => {
      this.sortBy[this.activeTab] = e.target.value;
      this._render();
    });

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

    this._el('#catalog-card-grid').addEventListener('click', (e) => {
      const quickBtn = e.target.closest('[data-cat-quick-pick]');
      if (quickBtn) {
        this._togglePick(this.activeTab, quickBtn.dataset.catQuickPick, { silent: true });
        return;
      }
      const detailBtn = e.target.closest('[data-cat-detail]');
      if (detailBtn) {
        this._openDetailModal(detailBtn.dataset.catDetail);
      }
    });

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
