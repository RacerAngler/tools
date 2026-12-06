// ==========================================================================
// PokéTrade Board — Guest Mode & Offline Return QR Flow (Phase 3)
// Strictly rendered in Partner's Language. Zero personal info collected/sent.
// ==========================================================================

import { t, getFormLabel } from './i18n.js';
import {
  getSpecialPickerForDex,
  getSpecialFormLabel,
  getArtworkUrl,
  getSpriteUrl
} from './pokedex.js';
import {
  DEFAULT_QR_ECC,
  decodeHostPayload,
  encodeGuestReturn,
  renderQrToCanvas
} from './qr.js';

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

export class GuestUI {
  constructor({ store, pokedex, showToast, openFullscreenQr, onExitPreview, onSimulateHostScan }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.openFullscreenQr = openFullscreenQr;
    this.onExitPreview = onExitPreview;
    this.onSimulateHostScan = onSimulateHostScan;

    this.lang = 'en';
    this.isPreview = false;
    this.hostPayload = null; // decoded { nickname, hostLang, wants, offers }
    this.selectedOfferIdx = new Set(); // indices into hostPayload.offers
    this.selectedWantIdx = new Set();  // indices into hostPayload.wants
    this.customOffers = [];            // extra Pokémon proposed by guest
    this.lastReturnPayload = '';

    // Custom Add modal state
    this.customDraft = {
      dex: null,
      form: 'normal',
      customForm: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      note: ''
    };

    this._bindEvents();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  async loadFromToken(token, { lang, isPreview = false } = {}) {
    this.lang = lang || this.store.getState().prefs.partnerLang || 'en';
    this.isPreview = isPreview;
    this.selectedOfferIdx.clear();
    this.selectedWantIdx.clear();
    this.customOffers = [];
    this.lastReturnPayload = '';

    try {
      this.hostPayload = await decodeHostPayload(token);
      this.render();
      return true;
    } catch (err) {
      console.error('Guest decode failed:', err);
      this.hostPayload = null;
      this.showToast(t('guestDecodeError', this.lang));
      return false;
    }
  }

  setLanguage(lang) {
    this.lang = lang;
    this.render();
  }

  render() {
    const lang = this.lang;
    const state = this.store.getState();
    const hostNick = this.hostPayload?.nickname || state.profile.nickname || 'Host';
    const wants = this.hostPayload?.wants || [];
    const offers = this.hostPayload?.offers || [];

    document.documentElement.lang = lang;

    // Header: always-visible Guest ID + optional marker nickname
    this._el('#select-guest-lang').value = lang;
    this._el('#guest-id-code').textContent = state.guestSession.id;
    this._el('#guest-id-name-display').textContent =
      state.guestSession.nickname || t('guestNoNick', lang);
    const nickInput = this._el('#input-guest-nickname');
    if (nickInput.value !== state.guestSession.nickname) {
      nickInput.value = state.guestSession.nickname;
    }
    nickInput.placeholder = t('guestNickPlaceholder', lang);

    const exitBtn = this._el('#btn-exit-guest-preview');
    exitBtn.hidden = !this.isPreview;
    exitBtn.textContent = t('btnBackToHost', lang);

    // Tabs & 1-line guides (explicit Host Nickname)
    const offerCountLabel = this.selectedOfferIdx.size ? ` (${this.selectedOfferIdx.size})` : '';
    const youOfferTotal = this.selectedWantIdx.size + this.customOffers.length;
    const youOfferCountLabel = youOfferTotal ? ` (${youOfferTotal})` : '';

    this._el('#tab-guest-host-offers').textContent =
      t('guestTabHostOffers', lang, { host: hostNick }) + offerCountLabel;
    this._el('#tab-guest-you-offer').textContent =
      t('guestTabYouOffer', lang) + youOfferCountLabel;

    this._el('#guide-guest-host-offers').textContent =
      t('guideGuestHostOffers', lang, { host: hostNick });
    this._el('#guide-guest-you-offer').textContent = t('guideGuestYouOffer', lang);

    this._el('#btn-guest-add-custom').textContent = t('btnAdd', lang);
    this._el('#btn-guest-select-all').textContent = t('btnSelectAll', lang);
    this._el('#btn-guest-clear-all').textContent = t('btnClearAll', lang);
    this._el('#guest-custom-section-title').textContent = t('guestCustomSection', lang);

    // Render Tab 1: [Host] Can Offer
    this._el('#list-guest-host-offers').innerHTML = offers.length
      ? offers.map((item) => this._renderSelectableCard(item, 'offer', lang)).join('')
      : `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;

    // Render Tab 2: You Can Offer (Host Wants + Custom Proposals)
    this._el('#list-guest-you-offer').innerHTML = wants.length
      ? wants.map((item) => this._renderSelectableCard(item, 'want', lang)).join('')
      : `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;

    this._renderCustomOffersList(lang);

    // Footer CTA with live counts
    const genBtn = this._el('#btn-generate-return-qr');
    genBtn.textContent = t('guestFooterSummary', lang, {
      w: this.selectedOfferIdx.size,
      o: youOfferTotal
    });
  }

  _renderSelectableCard(item, kind, lang) {
    const isSelected =
      kind === 'offer'
        ? this.selectedOfferIdx.has(item.idx)
        : this.selectedWantIdx.has(item.idx);
    const names = this.pokedex.getNames(item.dex);
    const displayName = names[lang] || names.en || `#${item.dex}`;
    const formText = resolveDisplayForm(item, lang);
    const metaLine = [formText, item.note].filter(Boolean).join(' · ');
    const sprite = getArtworkUrl(item.dex, item.shiny);
    const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';

    const badges = [
      item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
      item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
      item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
      item.gmax ? `<span class="tag">👑</span>` : '',
      item.move ? `<span class="tag">⚔️</span>` : ''
    ].join('');

    return `
      <button class="poke-card poke-card-selectable ${isSelected ? 'is-selected' : ''}"
              data-guest-pick="${kind}" data-idx="${item.idx}" type="button">
        <div class="poke-card-head">
          <span class="mono poke-dex">#${String(item.dex).padStart(4, '0')}</span>
          <span class="select-check ${isSelected ? 'is-on' : ''}">${isSelected ? '✓' : ''}</span>
        </div>
        <div class="poke-hero">
          <div class="sprite-wrap ${item.shiny ? 'is-shiny' : ''}">
            <img class="poke-sprite" src="${sprite}" alt="" loading="lazy"
                 onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
            <span class="sprite-fallback mono" hidden>#${item.dex}</span>
            ${isUnown ? `<span class="unown-badge unown-badge-sm mono">${escapeHtml(item.form)}</span>` : ''}
          </div>
          <div class="poke-title-col">
            <div class="poke-name">${escapeHtml(displayName)}</div>
            <div class="poke-meta">${escapeHtml(metaLine)}</div>
          </div>
        </div>
        <div class="tag-row">
          ${badges}
          ${kind === 'offer' && item.qty ? `<span class="mono stock-pill">×${item.qty}</span>` : ''}
        </div>
      </button>
    `;
  }

  _renderCustomOffersList(lang) {
    const container = this._el('#list-guest-custom-offers');
    if (!this.customOffers.length) {
      container.innerHTML = `<div class="empty-card">${escapeHtml(t('guestCustomEmpty', lang))}</div>`;
      return;
    }

    container.innerHTML = this.customOffers
      .map((item, idx) => {
        const names = this.pokedex.getNames(item.dex);
        const displayName = names[lang] || names.en || `#${item.dex}`;
        const formText = resolveDisplayForm(item, lang);
        const metaLine = [formText, item.note].filter(Boolean).join(' · ');
        const badges = [
          item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
          item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
          item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
          item.gmax ? `<span class="tag">👑</span>` : '',
          item.move ? `<span class="tag">⚔️</span>` : ''
        ].join('');

        return `
          <article class="poke-card is-selected">
            <div class="poke-card-head">
              <span class="mono poke-dex">#${String(item.dex).padStart(4, '0')}</span>
              <button class="btn-card-edit" data-remove-custom="${idx}" type="button" aria-label="Remove">✕</button>
            </div>
            <div class="poke-hero">
              <div class="sprite-wrap ${item.shiny ? 'is-shiny' : ''}">
                <img class="poke-sprite" src="${getArtworkUrl(item.dex, item.shiny)}" alt="" loading="lazy"
                     onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
                <span class="sprite-fallback mono" hidden>#${item.dex}</span>
              </div>
              <div class="poke-title-col">
                <div class="poke-name">${escapeHtml(displayName)}</div>
                <div class="poke-meta">${escapeHtml(metaLine)}</div>
              </div>
            </div>
            <div class="tag-row">${badges}</div>
          </article>
        `;
      })
      .join('');
  }

  // -------------------- Guest Custom Proposal Modal --------------------
  _openCustomAddModal() {
    this.customDraft = {
      dex: null,
      form: 'normal',
      customForm: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      note: ''
    };
    this._el('#input-guest-add-search').value = '';
    this._renderCustomAddModal();
    this._el('#modal-guest-add').hidden = false;
  }

  _renderCustomAddModal() {
    const lang = this.lang;
    const d = this.customDraft;

    this._el('#guest-add-modal-title').textContent = t('guestCustomAddTitle', lang);
    this._el('#input-guest-add-search').placeholder = t('searchPlaceholder', lang);
    this._el('#lbl-guest-form').textContent = t('labelForm', lang);
    this._el('#lbl-guest-custom-form').textContent = t('labelCustomForm', lang);
    this._el('#input-guest-custom-form').placeholder = t('placeholderCustomForm', lang);
    this._el('#lbl-guest-attrs').textContent = t('labelAttrs', lang);
    this._el('#lbl-guest-note').textContent = t('labelNote', lang);
    this._el('#input-guest-add-note').placeholder = t('placeholderNote', lang);
    this._el('#btn-save-guest-add').textContent = t('btnAdd', lang);

    const preview = this._el('#guest-add-selected-preview');
    if (d.dex) {
      const names = this.pokedex.getNames(d.dex);
      preview.hidden = false;
      preview.innerHTML = `
        <img class="poke-sprite-sm" src="${getSpriteUrl(d.dex, d.shiny)}" alt="" onerror="this.style.display='none'">
        <div>
          <div class="mono poke-dex">#${String(d.dex).padStart(4, '0')}</div>
          <div class="poke-name">${escapeHtml(names[lang] || names.en)}</div>
        </div>
      `;
    } else {
      preview.hidden = true;
    }

    this._renderGuestSearchResults();

    const picker = d.dex ? getSpecialPickerForDex(d.dex) : null;
    const baseWrap = this._el('#guest-add-base-forms');
    const spWrap = this._el('#guest-add-special-wrap');
    const customWrap = this._el('#guest-add-custom-form-wrap');

    if (picker) {
      baseWrap.hidden = true;
      spWrap.hidden = false;
      customWrap.hidden = true;
      const grid = this._el('#guest-add-special-grid');
      grid.className = picker.multi ? 'unown-grid' : 'visual-picker-grid';
      grid.innerHTML = picker.items
        .map(
          (it) => `
          <button class="picker-chip ${d.form === it.code ? 'is-active' : ''}" data-gsp-code="${escapeHtml(it.code)}" type="button">
            ${picker.multi ? '' : `<span class="swatch-dot" style="background:${it.swatch}"></span>`}
            <span>${escapeHtml(it.label)}</span>
          </button>`
        )
        .join('');
    } else {
      baseWrap.hidden = false;
      spWrap.hidden = true;
      baseWrap.innerHTML = BASE_FORMS.map(
        (f) =>
          `<button class="chip ${d.form === f ? 'is-active' : ''}" data-gbase-form="${f}" type="button">${escapeHtml(getFormLabel(f, lang))}</button>`
      ).join('');
      customWrap.hidden = d.form !== 'costume';
      this._el('#input-guest-custom-form').value = d.customForm;
    }

    this._el('#g-toggle-shiny').textContent = t('attrShiny', lang);
    this._el('#g-toggle-shiny').classList.toggle('is-active', d.shiny);
    this._el('#g-toggle-gmax').textContent = t('attrGmax', lang);
    this._el('#g-toggle-gmax').classList.toggle('is-active', d.gmax);
    this._el('#g-toggle-move').textContent = t('attrMove', lang);
    this._el('#g-toggle-move').classList.toggle('is-active', d.move);

    this._el('#g-bg-none').textContent = t('attrBgNone', lang);
    this._el('#g-bg-location').textContent = t('attrBgLoc', lang);
    this._el('#g-bg-special').textContent = t('attrBgSp', lang);
    ['none', 'location', 'special'].forEach((k) => {
      this._el(`#g-bg-${k}`).classList.toggle('is-active', d.bg === k);
    });
    this._el('#input-guest-add-note').value = d.note;
  }

  _renderGuestSearchResults() {
    const lang = this.lang;
    const q = this._el('#input-guest-add-search').value;
    const hits = this.pokedex.search(q, lang, 16);
    this._el('#guest-add-search-results').innerHTML = hits
      .map((entry) => {
        const untradable = this.pokedex.isUntradableMythical(entry.dex);
        const active = !untradable && this.customDraft.dex === entry.dex;
        return `
        <button class="search-hit ${active ? 'is-active' : ''} ${untradable ? 'is-disabled' : ''}"
                data-gpick-dex="${entry.dex}" type="button" aria-disabled="${untradable}">
          <img class="poke-sprite-xs" src="${getSpriteUrl(entry.dex, false)}" alt="" loading="lazy" onerror="this.style.display='none'">
          <span class="search-hit-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
          ${untradable
            ? `<span class="tag tag-out">🚫 ${escapeHtml(t('badgeUntradable', lang))}</span>`
            : `<span class="mono search-hit-dex">#${entry.dex}</span>`}
        </button>`;
      })
      .join('');
  }

  // -------------------- Generate Return QR Modal --------------------
  async _openReturnQrModal() {
    const lang = this.lang;
    const state = this.store.getState();
    const hostNick = this.hostPayload?.nickname || 'Host';

    const res = await encodeGuestReturn({
      guestId: state.guestSession.id,
      guestNickname: state.guestSession.nickname,
      guestLang: lang,
      wantOfferIndices: Array.from(this.selectedOfferIdx),
      haveWantIndices: Array.from(this.selectedWantIdx),
      customOffers: this.customOffers
    });

    this.lastReturnPayload = res.payload;

    this._el('#guest-return-modal-title').textContent = t('guestReturnModalTitle', lang);
    this._el('#guest-return-guide').textContent = t('guestReturnGuide', lang, { host: hostNick });
    this._el('#guest-return-id-badge').textContent =
      `[${state.guestSession.id}] ${state.guestSession.nickname || t('guestNoNick', lang)}`;
    this._el('#guest-return-zoom-hint').textContent = t('btnZoomQr', lang);
    this._el('#btn-copy-return-code').textContent = t('btnCopyReturnCode', lang);

    const simBtn = this._el('#btn-simulate-host-scan');
    simBtn.hidden = !this.isPreview;
    simBtn.textContent = t('btnSimulateHostScan', lang);

    const canvas = this._el('#guest-return-qr-canvas');
    renderQrToCanvas(canvas, res.payload, { ecc: DEFAULT_QR_ECC, targetSize: 270 });

    this._el('#modal-guest-return').hidden = false;
  }

  // -------------------- Event Wiring --------------------
  _bindEvents() {
    this._el('#select-guest-lang').addEventListener('change', (e) => {
      this.setLanguage(e.target.value);
    });

    this._el('#btn-exit-guest-preview').addEventListener('click', () => {
      this.onExitPreview();
    });

    this._el('#input-guest-nickname').addEventListener('input', (e) => {
      this.store.setGuestNickname(e.target.value);
      this._el('#guest-id-name-display').textContent =
        e.target.value.trim() || t('guestNoNick', this.lang);
    });

    // Card toggle clicks (Want / Offer selection + Custom remove)
    this._el('#guest-shell').addEventListener('click', (e) => {
      const pickBtn = e.target.closest('[data-guest-pick]');
      if (pickBtn) {
        const kind = pickBtn.dataset.guestPick;
        const idx = Number(pickBtn.dataset.idx);
        const set = kind === 'offer' ? this.selectedOfferIdx : this.selectedWantIdx;
        if (set.has(idx)) set.delete(idx);
        else set.add(idx);
        this.render();
        return;
      }
      const rmBtn = e.target.closest('[data-remove-custom]');
      if (rmBtn) {
        this.customOffers.splice(Number(rmBtn.dataset.removeCustom), 1);
        this.render();
      }
    });

    // Subtle Select All / Clear All with 1-tap Undo Toast (Q4)
    this._el('#btn-guest-select-all').addEventListener('click', () => {
      const wants = this.hostPayload?.wants || [];
      if (!wants.length) return;
      const prev = new Set(this.selectedWantIdx);
      wants.forEach((w) => this.selectedWantIdx.add(w.idx));
      this.render();
      this.showToast(t('guestSelectAllToast', this.lang, { count: wants.length }), {
        actionLabel: t('btnUndo', this.lang),
        duration: 4500,
        onAction: () => {
          this.selectedWantIdx = prev;
          this.render();
          this.showToast(t('toastUndone', this.lang));
        }
      });
    });

    this._el('#btn-guest-clear-all').addEventListener('click', () => {
      if (!this.selectedWantIdx.size) return;
      const prev = new Set(this.selectedWantIdx);
      this.selectedWantIdx.clear();
      this.render();
      this.showToast(t('guestClearAllToast', this.lang), {
        actionLabel: t('btnUndo', this.lang),
        duration: 4000,
        onAction: () => {
          this.selectedWantIdx = prev;
          this.render();
          this.showToast(t('toastUndone', this.lang));
        }
      });
    });

    // Guest Custom Add Modal
    this._el('#btn-guest-add-custom').addEventListener('click', () => this._openCustomAddModal());
    this._el('#btn-close-guest-add').addEventListener('click', () => {
      this._el('#modal-guest-add').hidden = true;
    });
    this._el('#input-guest-add-search').addEventListener('input', () => this._renderGuestSearchResults());

    this._el('#guest-add-search-results').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gpick-dex]');
      if (!btn) return;
      const dex = Number(btn.dataset.gpickDex);
      if (this.pokedex.isUntradableMythical(dex)) {
        this.showToast(t('toastMythicalExcluded', this.lang));
        return;
      }
      this.customDraft.dex = dex;
      const picker = getSpecialPickerForDex(dex);
      this.customDraft.form = picker ? picker.items[0].code : 'normal';
      this._renderCustomAddModal();
    });

    this._el('#guest-add-base-forms').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gbase-form]');
      if (!btn) return;
      this.customDraft.form = btn.dataset.gbaseForm;
      this._renderCustomAddModal();
    });

    this._el('#guest-add-special-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gsp-code]');
      if (!btn) return;
      this.customDraft.form = btn.dataset.gspCode;
      this._renderCustomAddModal();
    });

    this._el('#input-guest-custom-form').addEventListener('input', (e) => {
      this.customDraft.customForm = e.target.value;
    });
    this._el('#input-guest-add-note').addEventListener('input', (e) => {
      this.customDraft.note = e.target.value;
    });

    this._el('#g-toggle-shiny').addEventListener('click', () => {
      this.customDraft.shiny = !this.customDraft.shiny;
      this._renderCustomAddModal();
    });
    this._el('#g-toggle-gmax').addEventListener('click', () => {
      this.customDraft.gmax = !this.customDraft.gmax;
      this._renderCustomAddModal();
    });
    this._el('#g-toggle-move').addEventListener('click', () => {
      this.customDraft.move = !this.customDraft.move;
      this._renderCustomAddModal();
    });
    ['none', 'location', 'special'].forEach((k) => {
      this._el(`#g-bg-${k}`).addEventListener('click', () => {
        this.customDraft.bg = k;
        this._renderCustomAddModal();
      });
    });

    this._el('#btn-save-guest-add').addEventListener('click', () => {
      if (!this.customDraft.dex) {
        this.showToast(t('toastSelectPokemonFirst', this.lang));
        return;
      }
      if (this.pokedex.isUntradableMythical(this.customDraft.dex)) {
        this.showToast(t('toastMythicalExcluded', this.lang));
        return;
      }
      const d = this.customDraft;
      const picker = getSpecialPickerForDex(d.dex);
      const formLabel =
        d.form === 'costume'
          ? d.customForm.trim()
          : picker
            ? getSpecialFormLabel(d.dex, d.form)
            : '';
      this.customOffers.push({
        dex: d.dex,
        form: d.form,
        formLabel,
        shiny: d.shiny,
        bg: d.bg,
        gmax: d.gmax,
        move: d.move,
        note: d.note.trim().slice(0, 18)
      });
      this._el('#modal-guest-add').hidden = true;
      this.render();
    });

    // Return QR Modal
    this._el('#btn-generate-return-qr').addEventListener('click', () => this._openReturnQrModal());
    this._el('#btn-close-guest-return').addEventListener('click', () => {
      this._el('#modal-guest-return').hidden = true;
    });
    this._el('#guest-return-qr-canvas').addEventListener('click', () => {
      if (this.lastReturnPayload) this.openFullscreenQr(this.lastReturnPayload, DEFAULT_QR_ECC);
    });
    this._el('#btn-copy-return-code').addEventListener('click', async () => {
      if (!this.lastReturnPayload) return;
      await navigator.clipboard?.writeText(this.lastReturnPayload);
      this.showToast(t('toastReturnCopied', this.lang));
    });
    this._el('#btn-simulate-host-scan').addEventListener('click', () => {
      if (!this.lastReturnPayload) return;
      this._el('#modal-guest-return').hidden = true;
      this.onSimulateHostScan(this.lastReturnPayload);
    });
  }
}
