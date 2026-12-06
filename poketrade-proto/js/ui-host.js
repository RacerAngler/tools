// ==========================================================================
// PokéTrade Board [PROTO] — Host Inventory, Artwork Cards & Always-On Filter
// ==========================================================================

import { t, getFormLabel, getAiCsvPrompt, getSpeechLocale } from './i18n.js';
import {
  QUICK_SPECIAL_SPECIES,
  getSpecialPickerForDex,
  getSpecialFormLabel,
  getArtworkUrl,
  getSpriteUrl,
  normalizeQuery
} from './pokedex.js';

const BASE_FORMS = ['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume'];

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseBoolToken(val) {
  const s = normalizeQuery(val);
  return ['あり', 'アリ', 'yes', 'true', '1', 'y', 'o', '○', '有', 'shiny', '色違い'].includes(s);
}

function parseBgToken(val) {
  const s = normalizeQuery(val);
  if (['ロケ背景', 'ロケーション', 'ロケーション背景', 'location', 'locationbg', 'loc'].includes(s)) {
    return 'location';
  }
  if (['スペシャル背景', 'スペシャル', 'special', 'specialbg', 'sp'].includes(s)) {
    return 'special';
  }
  return 'none';
}

function parseFormToken(val, dex) {
  const raw = String(val || '').trim();
  const s = normalizeQuery(raw);
  if (!s || ['通常', 'normal', 'なし', 'none', 'default'].includes(s)) {
    return { form: 'normal', formLabel: '' };
  }
  if (['アローラ', 'alola', 'alolan'].includes(s)) return { form: 'alola', formLabel: '' };
  if (['ガラル', 'galar', 'galarian'].includes(s)) return { form: 'galar', formLabel: '' };
  if (['ヒスイ', 'hisui', 'hisuian'].includes(s)) return { form: 'hisui', formLabel: '' };
  if (['パルデア', 'paldea', 'paldean'].includes(s)) return { form: 'paldea', formLabel: '' };
  if (['オリジン', 'origin'].includes(s)) return { form: 'origin', formLabel: '' };
  if (['衣装', 'costume', 'コスチューム', 'その他', 'other'].includes(s)) {
    return { form: 'costume', formLabel: '' };
  }

  const picker = getSpecialPickerForDex(dex);
  if (picker) {
    const upper = raw.toUpperCase();
    const matched = picker.items.find(
      (it) => it.code.toUpperCase() === upper || normalizeQuery(it.label).includes(s)
    );
    if (matched) return { form: matched.code, formLabel: matched.label };
  }

  return { form: 'costume', formLabel: raw.slice(0, 24) };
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

export class HostUI {
  constructor({ store, pokedex, showToast, onStateChanged, syncModalLock }) {
    this.store = store;
    this.pokedex = pokedex;
    this.showToast = showToast;
    this.onStateChanged = onStateChanged;
    this.syncModalLock = syncModalLock || (() => {});

    // Always-visible filter state per tab
    this.filters = {
      want: { q: '', tag: 'all' },
      offer: { q: '', tag: 'all' }
    };

    // Add/Edit modal state
    this.editor = {
      mode: 'add',
      type: 'want',
      editId: null,
      selectedDex: null,
      form: 'normal',
      unownSelected: new Set(['A']),
      customForm: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      qty: 1,
      note: ''
    };

    // Bulk modal state
    this.bulk = {
      activeTab: 'csv',
      defaultType: 'offer',
      csvParsed: [],
      rapidTarget: 'offer',
      rapidQueue: []
    };

    this._bindEvents();
  }

  get lang() {
    return this.store.getState().prefs.hostLang;
  }

  get partnerLang() {
    return this.store.getState().prefs.partnerLang;
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  // -------------------- Render Want & Offer Lists --------------------
  renderLists() {
    const state = this.store.getState();
    const lang = this.lang;
    const stats = this.store.getQrTargetStats();

    this._renderQrMeter('#qr-meter-want', '#qr-alert-want', stats, lang);
    this._renderQrMeter('#qr-meter-offer', '#qr-alert-offer', stats, lang);

    this._renderFilterBar('want', lang);
    this._renderFilterBar('offer', lang);

    this._renderCardGrid('#list-host-want', state.wants, 'want', lang);
    this._renderCardGrid('#list-host-offer', state.offers, 'offer', lang);
  }

  _renderQrMeter(meterSel, alertSel, stats, lang) {
    const el = this._el(meterSel);
    const alertEl = this._el(alertSel);
    if (!el) return;

    const ratio = Math.min(100, Math.round((stats.total / stats.max) * 100));
    const level = stats.isOverMax ? 'is-danger' : stats.isWarn ? 'is-warn' : '';
    el.className = `qr-meter ${level}`;
    el.innerHTML = `
      <span class="mono">${escapeHtml(t('qrTargetLabel', lang))}: ${stats.total}/${stats.max}</span>
      <span class="qr-meter-track"><span class="qr-meter-fill" style="width:${ratio}%"></span></span>
    `;

    if (alertEl) {
      if (stats.isOverMax) {
        alertEl.hidden = false;
        alertEl.className = 'qr-alert is-danger';
        alertEl.textContent = t('qrOverMsg', lang, { total: stats.total, max: stats.max });
      } else if (stats.isWarn) {
        alertEl.hidden = false;
        alertEl.className = 'qr-alert is-warn';
        alertEl.textContent = t('qrWarnMsg', lang, { total: stats.total, max: stats.max });
      } else {
        alertEl.hidden = true;
      }
    }
  }

  _renderFilterBar(type, lang) {
    const bar = this._el(`#filter-bar-${type}`);
    const f = this.filters[type];
    if (!bar) return;

    const input = bar.querySelector('.filter-search-input');
    if (input) input.placeholder = t('searchPlaceholder', lang);
    const clearBtn = bar.querySelector('.btn-clear-search');
    if (clearBtn) clearBtn.hidden = !f.q;

    const chips = [
      { key: 'all', label: t('filterAll', lang) },
      { key: 'shiny', label: t('filterShiny', lang) },
      { key: 'bg', label: t('filterBg', lang) },
      { key: 'gmax', label: t('filterGmax', lang) },
      { key: 'move', label: t('filterMove', lang) },
      ...(type === 'offer' ? [{ key: 'instock', label: t('filterInStock', lang) }] : [])
    ];
    const chipRow = bar.querySelector('.filter-chips');
    if (chipRow) {
      chipRow.innerHTML = chips
        .map(
          (c) =>
            `<button class="chip ${f.tag === c.key ? 'is-active' : ''}" data-filter-type="${type}" data-filter-tag="${c.key}" type="button">${escapeHtml(c.label)}</button>`
        )
        .join('');
    }
  }

  _applyFilters(items, type) {
    const f = this.filters[type];
    const qNorm = normalizeQuery(f.q);
    return items.filter((item) => {
      if (f.tag === 'shiny' && !item.shiny) return false;
      if (f.tag === 'bg' && item.bg === 'none') return false;
      if (f.tag === 'gmax' && !item.gmax) return false;
      if (f.tag === 'move' && !item.move) return false;
      if (f.tag === 'instock' && (Number(item.qty) || 0) < 1) return false;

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
  }

  _renderCardGrid(gridSel, items, type, lang) {
    const grid = this._el(gridSel);
    if (!grid) return;
    const pLang = this.partnerLang;
    const filtered = this._applyFilters(items, type);

    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-card">${escapeHtml(t('emptyList', lang))}</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((item) => {
        const isZero = type === 'offer' && (Number(item.qty) || 0) === 0;
        const isPaused = Boolean(item.paused);
        const names = item.name || this.pokedex.getNames(item.dex);
        const displayName = names[lang] || names.en || `#${item.dex}`;
        const partnerName = names[pLang] || names.en || '';
        const formText = resolveDisplayForm(item, lang);
        const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
        const metaLine = [isUnown ? '' : formText, item.note].filter(Boolean).join(' · ');
        const artUrl = getArtworkUrl(item.dex, item.shiny);

        const badges = [
          item.shiny ? `<span class="tag tag-shiny">✨</span>` : '',
          item.bg === 'location' ? `<span class="tag">🗺️</span>` : '',
          item.bg === 'special' ? `<span class="tag">🎆</span>` : '',
          item.gmax ? `<span class="tag">👑</span>` : '',
          item.move ? `<span class="tag">⚔️</span>` : ''
        ].join('');

        return `
          <article class="poke-card ${item.shiny ? 'is-shiny-card' : ''} ${isZero ? 'is-zero' : ''} ${isPaused ? 'is-paused' : ''}">
            <div class="poke-card-head">
              <span class="mono poke-dex">#${String(item.dex).padStart(4, '0')}</span>
              <button class="btn-pause ${isPaused ? 'is-off' : ''}" data-pause-type="${type}" data-id="${item.id}" type="button">
                ${escapeHtml(isPaused ? t('statusPaused', lang) : t('statusActive', lang))}
              </button>
            </div>

            <div class="artwork-stage ${item.shiny ? 'is-shiny' : ''}">
              <img class="poke-artwork" src="${artUrl}" alt="${escapeHtml(displayName)}" loading="lazy"
                   onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
              <span class="sprite-fallback mono" hidden>#${item.dex}</span>
              ${isUnown ? `<span class="unown-badge mono">${escapeHtml(item.form)}</span>` : ''}
              <button class="btn-card-edit" data-edit-type="${type}" data-id="${item.id}" type="button" aria-label="${escapeHtml(t('btnEdit', lang))}">✎</button>
            </div>

            <div class="poke-title-col">
              <div class="poke-name">${escapeHtml(displayName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</div>
              ${pLang !== lang && partnerName ? `<div class="poke-partner-sub">${escapeHtml(partnerName)}</div>` : ''}
              ${metaLine ? `<div class="poke-meta">${escapeHtml(metaLine)}</div>` : ''}
            </div>

            <div class="tag-row">${badges}</div>

            ${type === 'offer' ? `
              <div class="stock-row">
                <button class="btn-stock btn-stock-minus" data-stock-id="${item.id}" data-delta="-1" type="button" aria-label="Decrease">−</button>
                <span class="mono stock-count">×${item.qty}</span>
                <button class="btn-stock btn-stock-plus" data-stock-id="${item.id}" data-delta="1" type="button" aria-label="Increase">+</button>
              </div>
            ` : ''}
          </article>
        `;
      })
      .join('');
  }

  // -------------------- Smart +Add / Edit Modal --------------------
  openAddModal(type) {
    this.editor = {
      mode: 'add',
      type,
      editId: null,
      selectedDex: null,
      form: 'normal',
      unownSelected: new Set(['A']),
      customForm: '',
      shiny: false,
      bg: 'none',
      gmax: false,
      move: false,
      qty: 1,
      note: ''
    };
    this._el('#input-add-search').value = '';
    this._renderAddModal();
    this._el('#modal-add').hidden = false;
    this.syncModalLock();
  }

  openEditModal(type, id) {
    const list = type === 'want' ? this.store.getState().wants : this.store.getState().offers;
    const item = list.find((x) => x.id === id);
    if (!item) return;

    this.editor = {
      mode: 'edit',
      type,
      editId: id,
      selectedDex: item.dex,
      form: item.form || 'normal',
      unownSelected: new Set([item.form || 'A']),
      customForm: item.form === 'costume' ? (item.formLabel || '') : '',
      shiny: Boolean(item.shiny),
      bg: item.bg || 'none',
      gmax: Boolean(item.gmax),
      move: Boolean(item.move),
      qty: type === 'offer' ? Number(item.qty) : 1,
      note: item.note || ''
    };
    this._el('#input-add-search').value = '';
    this._renderAddModal();
    this._el('#modal-add').hidden = false;
    this.syncModalLock();
  }

  _selectDexInEditor(dex) {
    this.editor.selectedDex = Number(dex);
    const picker = getSpecialPickerForDex(dex);
    if (picker && !picker.multi) {
      this.editor.form = picker.items[0].code;
    } else if (picker?.multi) {
      this.editor.unownSelected = new Set(['A']);
    } else {
      this.editor.form = 'normal';
    }
    this._renderAddModal();
  }

  _renderAddModal() {
    const lang = this.lang;
    const pLang = this.partnerLang;
    const ed = this.editor;

    this._el('#add-modal-title').textContent =
      ed.mode === 'edit'
        ? t('editModalTitle', lang)
        : ed.type === 'want'
          ? t('addModalTitleWant', lang)
          : t('addModalTitleOffer', lang);

    this._el('#lbl-quick-specials').textContent = t('quickFormsLabel', lang);
    this._el('#add-quick-specials').innerHTML = QUICK_SPECIAL_SPECIES.map(
      (s) => `
        <button class="chip ${ed.selectedDex === s.dex ? 'is-active' : ''}" data-quick-dex="${s.dex}" type="button">
          ${s.icon} ${escapeHtml(s.label)}
        </button>`
    ).join('');

    this._el('#lbl-select-pokemon').textContent = t('labelSelectPokemon', lang);
    this._el('#input-add-search').placeholder = t('searchPlaceholder', lang);
    this._el('#lbl-form').textContent = t('labelForm', lang);
    this._el('#lbl-special-picker').textContent = t('labelSpecialPicker', lang);
    this._el('#lbl-custom-form').textContent = t('labelCustomForm', lang);
    this._el('#input-custom-form').placeholder = t('placeholderCustomForm', lang);
    this._el('#lbl-attrs').textContent = t('labelAttrs', lang);
    this._el('#lbl-qty').textContent = t('labelQty', lang);
    this._el('#lbl-note').textContent = t('labelNote', lang);
    this._el('#input-add-note').placeholder = t('placeholderNote', lang);
    this._el('#btn-save-add').textContent = t('btnSave', lang);
    this._el('#btn-delete-item').textContent = t('btnDelete', lang);
    this._el('#btn-delete-item').hidden = ed.mode !== 'edit';
    this._el('#btn-save-add').style.gridColumn = ed.mode === 'edit' ? 'span 1' : 'span 2';

    const selBox = this._el('#add-selected-preview');
    if (ed.selectedDex) {
      const names = this.pokedex.getNames(ed.selectedDex);
      selBox.hidden = false;
      selBox.innerHTML = `
        <img class="poke-sprite-sm" src="${getArtworkUrl(ed.selectedDex, ed.shiny)}" alt=""
             onerror="window.__pokeImgFallback(this, ${ed.selectedDex});">
        <span class="sprite-fallback mono" hidden>#${ed.selectedDex}</span>
        <div>
          <div class="mono poke-dex">#${String(ed.selectedDex).padStart(4, '0')}</div>
          <div class="poke-name">${escapeHtml(names[lang] || names.en)}</div>
          ${pLang !== lang ? `<div class="poke-partner-sub">${escapeHtml(names[pLang] || names.en)}</div>` : ''}
        </div>
      `;
    } else {
      selBox.hidden = true;
    }

    this._renderAddSearchResults();

    const picker = ed.selectedDex ? getSpecialPickerForDex(ed.selectedDex) : null;
    const baseWrap = this._el('#add-base-forms');
    const specialWrap = this._el('#add-special-picker-wrap');
    const customWrap = this._el('#add-custom-form-wrap');

    if (picker) {
      baseWrap.hidden = true;
      specialWrap.hidden = false;
      customWrap.hidden = true;
      this._el('#special-picker-hint').textContent =
        picker.multi && ed.mode === 'add' ? t('unownMultiHint', lang) : '';

      const grid = this._el('#add-special-picker-grid');
      grid.className = picker.multi ? 'unown-grid' : 'visual-picker-grid';
      grid.innerHTML = picker.items
        .map((it) => {
          const active = picker.multi ? ed.unownSelected.has(it.code) : ed.form === it.code;
          return `
            <button class="picker-chip ${active ? 'is-active' : ''}" data-special-code="${escapeHtml(it.code)}" type="button">
              ${picker.multi ? '' : `<span class="swatch-dot" style="background:${it.swatch}"></span>`}
              <span>${escapeHtml(it.label)}</span>
            </button>
          `;
        })
        .join('');
    } else {
      baseWrap.hidden = false;
      specialWrap.hidden = true;
      baseWrap.innerHTML = BASE_FORMS.map(
        (f) =>
          `<button class="chip ${ed.form === f ? 'is-active' : ''}" data-base-form="${f}" type="button">${escapeHtml(getFormLabel(f, lang))}</button>`
      ).join('');
      customWrap.hidden = ed.form !== 'costume';
      this._el('#input-custom-form').value = ed.customForm;
    }

    this._el('#toggle-shiny').textContent = t('attrShiny', lang);
    this._el('#toggle-shiny').classList.toggle('is-active', ed.shiny);
    this._el('#toggle-gmax').textContent = t('attrGmax', lang);
    this._el('#toggle-gmax').classList.toggle('is-active', ed.gmax);
    this._el('#toggle-move').textContent = t('attrMove', lang);
    this._el('#toggle-move').classList.toggle('is-active', ed.move);

    this._el('#bg-none').textContent = t('attrBgNone', lang);
    this._el('#bg-location').textContent = t('attrBgLoc', lang);
    this._el('#bg-special').textContent = t('attrBgSp', lang);
    ['none', 'location', 'special'].forEach((bgKey) => {
      this._el(`#bg-${bgKey}`).classList.toggle('is-active', ed.bg === bgKey);
    });

    this._el('#add-qty-wrap').hidden = ed.type !== 'offer';
    this._el('#add-qty-val').textContent = String(ed.qty);
    this._el('#input-add-note').value = ed.note;
  }

  _renderAddSearchResults() {
    const lang = this.lang;
    const q = this._el('#input-add-search').value;
    const hits = this.pokedex.search(q, lang, 18);
    const listEl = this._el('#add-search-results');

    listEl.innerHTML = hits
      .map((entry) => {
        const active = this.editor.selectedDex === entry.dex;
        return `
          <button class="search-hit ${active ? 'is-active' : ''}" data-pick-dex="${entry.dex}" type="button">
            <img class="poke-sprite-xs" src="${getSpriteUrl(entry.dex, false)}" alt="" loading="lazy"
                 onerror="this.style.display='none'">
            <span class="search-hit-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
            <span class="mono search-hit-dex">#${entry.dex}</span>
          </button>
        `;
      })
      .join('');
  }

  _saveAddModal() {
    const ed = this.editor;
    const lang = this.lang;
    if (!ed.selectedDex) {
      this.showToast(t('toastSelectPokemonFirst', lang));
      return;
    }

    const names = this.pokedex.getNames(ed.selectedDex);
    const picker = getSpecialPickerForDex(ed.selectedDex);
    const note = this._el('#input-add-note').value.trim();
    const customForm = this._el('#input-custom-form').value.trim();

    if (ed.mode === 'edit') {
      const formCode = picker?.multi ? Array.from(ed.unownSelected)[0] || 'A' : ed.form;
      const formLabel =
        formCode === 'costume'
          ? customForm
          : picker
            ? getSpecialFormLabel(ed.selectedDex, formCode)
            : '';
      this.store.updateItem(ed.type, ed.editId, {
        dex: ed.selectedDex,
        name: names,
        form: formCode,
        formLabel,
        shiny: ed.shiny,
        bg: ed.bg,
        gmax: ed.gmax,
        move: ed.move,
        qty: ed.qty,
        note
      });
      this.showToast(t('toastUpdated', lang));
    } else if (picker?.multi && ed.unownSelected.size > 0) {
      const batch = Array.from(ed.unownSelected).map((letter) => ({
        type: ed.type,
        data: {
          dex: ed.selectedDex,
          name: names,
          form: letter,
          formLabel: letter,
          shiny: ed.shiny,
          bg: ed.bg,
          gmax: ed.gmax,
          move: ed.move,
          qty: ed.qty,
          note
        }
      }));
      const added = this.store.addItemsBatch(batch);
      this.showToast(t('toastAdded', lang, { count: added }));
    } else {
      const formLabel =
        ed.form === 'costume'
          ? customForm
          : picker
            ? getSpecialFormLabel(ed.selectedDex, ed.form)
            : '';
      this.store.addItem(ed.type, {
        dex: ed.selectedDex,
        name: names,
        form: ed.form,
        formLabel,
        shiny: ed.shiny,
        bg: ed.bg,
        gmax: ed.gmax,
        move: ed.move,
        qty: ed.qty,
        note
      });
      this.showToast(t('toastAdded', lang, { count: 1 }));
    }

    this._el('#modal-add').hidden = true;
    this.syncModalLock();
    this.onStateChanged();
  }

  // -------------------- Bulk Add Modal (CSV + Rapid Tap) --------------------
  openBulkModal(defaultType) {
    this.bulk.defaultType = defaultType;
    this.bulk.rapidTarget = defaultType;
    this.bulk.csvParsed = [];
    this.bulk.rapidQueue = [];
    this._el('#input-bulk-csv').value = '';
    this._el('#input-rapid-search').value = '';
    this._el('#bulk-csv-preview').innerHTML = '';
    this._el('#btn-import-csv').hidden = true;
    this._renderBulkModal();
    this._el('#modal-bulk').hidden = false;
    this.syncModalLock();
  }

  _renderBulkModal() {
    const lang = this.lang;
    this._el('#bulk-modal-title').textContent = t('bulkModalTitle', lang);
    this._el('#tab-bulk-csv').textContent = t('bulkTabCsv', lang);
    this._el('#tab-bulk-rapid').textContent = t('bulkTabRapid', lang);
    this._el('#tab-bulk-csv').classList.toggle('is-active', this.bulk.activeTab === 'csv');
    this._el('#tab-bulk-rapid').classList.toggle('is-active', this.bulk.activeTab === 'rapid');
    this._el('#bulk-panel-csv').hidden = this.bulk.activeTab !== 'csv';
    this._el('#bulk-panel-rapid').hidden = this.bulk.activeTab !== 'rapid';

    this._el('#bulk-csv-steps-title').textContent = t('bulkCsvStepsTitle', lang);
    this._el('#bulk-csv-step-1').textContent = t('bulkCsvStep1', lang);
    this._el('#bulk-csv-step-2').textContent = t('bulkCsvStep2', lang);
    this._el('#bulk-csv-step-3').textContent = t('bulkCsvStep3', lang);
    this._el('#btn-copy-ai-prompt').textContent = t('btnCopyPrompt', lang);
    this._el('#lbl-bulk-override').textContent = t('bulkOverrideLabel', lang);
    this._el('#opt-override-auto').textContent = t('bulkOverrideAuto', lang);
    this._el('#opt-override-want').textContent = t('bulkOverrideWant', lang);
    this._el('#opt-override-offer').textContent = t('bulkOverrideOffer', lang);
    this._el('#input-bulk-csv').placeholder = t('bulkCsvPlaceholder', lang);
    this._el('#btn-preview-csv').textContent = t('btnPreviewCsv', lang);

    this._el('#bulk-rapid-guide').textContent = t('bulkRapidGuide', lang);
    this._el('#btn-rapid-target-want').textContent = t('bulkRapidTargetWant', lang);
    this._el('#btn-rapid-target-offer').textContent = t('bulkRapidTargetOffer', lang);
    this._el('#btn-rapid-target-want').classList.toggle('is-active', this.bulk.rapidTarget === 'want');
    this._el('#btn-rapid-target-offer').classList.toggle('is-active', this.bulk.rapidTarget === 'offer');
    this._el('#input-rapid-search').placeholder = t('searchPlaceholder', lang);
    this._el('#btn-clear-queue').textContent = t('btnClearQueue', lang);

    this._renderRapidGrid();
    this._renderRapidQueueBar();
  }

  _parseAndPreviewCsv() {
    const lang = this.lang;
    const rawText = this._el('#input-bulk-csv').value;
    const override = this._el('#select-bulk-override').value;

    const cleaned = rawText.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const parsed = [];
    for (const line of lines) {
      const cols = line.split(/[,\t]/).map((c) => c.trim());
      if (cols.length < 2) {
        parsed.push({ ok: false, raw: line, reason: 'Columns < 2' });
        continue;
      }

      const firstNorm = normalizeQuery(cols[0]);
      if (['区分', 'type', '種別'].includes(firstNorm)) continue;

      const csvType = ['lf', 'want', '欲しい', '求'].includes(firstNorm) ? 'want' : 'offer';
      const targetType = override === 'auto' ? csvType : override;

      const entry = this.pokedex.resolveByNameOrDex(cols[1]);
      if (!entry) {
        parsed.push({ ok: false, raw: line, reason: `Unknown: ${cols[1]}` });
        continue;
      }

      const { form, formLabel } = parseFormToken(cols[2], entry.dex);
      const shiny = parseBoolToken(cols[3]);
      const bg = parseBgToken(cols[4]);
      const gmax = parseBoolToken(cols[5]);
      const move = parseBoolToken(cols[6]);
      const qty = Math.max(1, parseInt(cols[7], 10) || 1);
      const note = (cols[8] || '').slice(0, 24);

      parsed.push({
        ok: true,
        type: targetType,
        data: {
          dex: entry.dex,
          name: { ...entry.names },
          form,
          formLabel,
          shiny,
          bg,
          gmax,
          move,
          qty,
          note
        }
      });
    }

    this.bulk.csvParsed = parsed;
    const okList = parsed.filter((p) => p.ok);
    const errCount = parsed.length - okList.length;

    const previewEl = this._el('#bulk-csv-preview');
    previewEl.innerHTML = `
      <div class="mono-badge" style="margin-bottom:8px;display:inline-block;">
        ${escapeHtml(t('bulkPreviewSummary', lang, { ok: okList.length, err: errCount }))}
      </div>
      <div class="csv-preview-list">
        ${parsed
          .map((row) => {
            if (!row.ok) {
              return `<div class="csv-row is-error">✕ ${escapeHtml(row.reason)} — <code>${escapeHtml(row.raw)}</code></div>`;
            }
            const d = row.data;
            const tags = [
              d.shiny ? '✨' : '',
              d.bg === 'location' ? '🗺️' : d.bg === 'special' ? '🎆' : '',
              d.gmax ? '👑' : '',
              d.move ? '⚔️' : ''
            ].join('');
            return `
              <div class="csv-row is-ok">
                <span class="mono-pill">${row.type === 'want' ? 'LF' : 'FT'}</span>
                <strong>${escapeHtml(d.name[lang] || d.name.en)}</strong>
                <span class="mono">#${d.dex}</span>
                <span>${escapeHtml(resolveDisplayForm(d, lang))}</span>
                <span>${tags}</span>
                ${row.type === 'offer' ? `<span class="mono">×${d.qty}</span>` : ''}
                <span>${escapeHtml(d.note)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    const importBtn = this._el('#btn-import-csv');
    importBtn.hidden = okList.length === 0;
    importBtn.textContent = t('btnImportRows', lang, { count: okList.length });
  }

  _renderRapidGrid() {
    const lang = this.lang;
    const q = this._el('#input-rapid-search').value;
    const hits = this.pokedex.search(q, lang, 30);
    this._el('#rapid-list-label').textContent = q.trim()
      ? t('bulkSearchLabel', lang)
      : t('bulkPopularLabel', lang);

    const shinyOn = this._el('#chk-rapid-shiny').checked;
    this._el('#rapid-tap-grid').innerHTML = hits
      .map((entry) => {
        const queuedCount = this.bulk.rapidQueue.filter(
          (qItem) => qItem.dex === entry.dex && qItem.shiny === shinyOn
        ).length;
        return `
          <button class="rapid-tile ${queuedCount ? 'has-count' : ''}" data-rapid-dex="${entry.dex}" type="button">
            ${queuedCount ? `<span class="rapid-badge mono">+${queuedCount}</span>` : ''}
            <img class="poke-sprite-sm" src="${getArtworkUrl(entry.dex, shinyOn)}" alt="" loading="lazy"
                 onerror="window.__pokeImgFallback(this, ${entry.dex});">
            <span class="sprite-fallback mono" hidden>#${entry.dex}</span>
            <span class="rapid-tile-name">${escapeHtml(entry.names[lang] || entry.names.en)}</span>
          </button>
        `;
      })
      .join('');
  }

  _renderRapidQueueBar() {
    const lang = this.lang;
    const count = this.bulk.rapidQueue.length;
    const btn = this._el('#btn-commit-queue');
    btn.disabled = count === 0;
    btn.textContent = t('btnCommitQueue', lang, { count });
  }

  // -------------------- Voice Search --------------------
  _startVoiceSearch(targetInputEl, onText) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.showToast(t('toastVoiceNotSupported', this.lang));
      return;
    }
    const rec = new SR();
    rec.lang = getSpeechLocale(this.lang);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.showToast(t('toastVoiceListening', this.lang));

    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (targetInputEl) targetInputEl.value = transcript;
      onText(transcript);
    };
    rec.onerror = () => {};
    rec.start();
  }

  // -------------------- Event Wiring --------------------
  _bindEvents() {
    this._el('#btn-add-want').addEventListener('click', () => this.openAddModal('want'));
    this._el('#btn-add-offer').addEventListener('click', () => this.openAddModal('offer'));
    this._el('#btn-bulk-want').addEventListener('click', () => this.openBulkModal('want'));
    this._el('#btn-bulk-offer').addEventListener('click', () => this.openBulkModal('offer'));

    // Always-visible search, clear & voice buttons for Want / Offer
    ['want', 'offer'].forEach((type) => {
      const bar = this._el(`#filter-bar-${type}`);
      const input = bar.querySelector('.filter-search-input');
      const clearBtn = bar.querySelector('.btn-clear-search');
      const voiceBtn = bar.querySelector('.btn-voice-filter');

      const updateSearch = (val) => {
        this.filters[type].q = val;
        clearBtn.hidden = !val;
        this._renderCardGrid(
          `#list-host-${type}`,
          this.store.getState()[type === 'want' ? 'wants' : 'offers'],
          type,
          this.lang
        );
      };

      input.addEventListener('input', (e) => updateSearch(e.target.value));
      clearBtn.addEventListener('click', () => {
        input.value = '';
        updateSearch('');
      });
      voiceBtn.addEventListener('click', () => {
        this._startVoiceSearch(input, (txt) => updateSearch(txt));
      });
    });

    this._el('#host-shell').addEventListener('click', (e) => {
      const filterChip = e.target.closest('[data-filter-tag]');
      if (filterChip) {
        const type = filterChip.dataset.filterType;
        this.filters[type].tag = filterChip.dataset.filterTag;
        this.renderLists();
        return;
      }
      const editBtn = e.target.closest('.btn-card-edit');
      if (editBtn) {
        this.openEditModal(editBtn.dataset.editType, editBtn.dataset.id);
      }
    });

    // Add/Edit Modal Events
    this._el('#btn-close-add').addEventListener('click', () => {
      this._el('#modal-add').hidden = true;
      this.syncModalLock();
    });
    this._el('#add-quick-specials').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-quick-dex]');
      if (btn) this._selectDexInEditor(btn.dataset.quickDex);
    });
    this._el('#input-add-search').addEventListener('input', () => this._renderAddSearchResults());
    this._el('#btn-voice-add').addEventListener('click', () => {
      this._startVoiceSearch(this._el('#input-add-search'), () => this._renderAddSearchResults());
    });

    this._el('#add-search-results').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-dex]');
      if (btn) this._selectDexInEditor(btn.dataset.pickDex);
    });

    this._el('#add-base-forms').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-base-form]');
      if (!btn) return;
      this.editor.form = btn.dataset.baseForm;
      this._renderAddModal();
    });

    this._el('#add-special-picker-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-special-code]');
      if (!btn) return;
      const code = btn.dataset.specialCode;
      const picker = getSpecialPickerForDex(this.editor.selectedDex);
      if (picker?.multi && this.editor.mode === 'add') {
        if (this.editor.unownSelected.has(code)) {
          if (this.editor.unownSelected.size > 1) this.editor.unownSelected.delete(code);
        } else {
          this.editor.unownSelected.add(code);
        }
      } else if (picker?.multi) {
        this.editor.unownSelected = new Set([code]);
      } else {
        this.editor.form = code;
      }
      this._renderAddModal();
    });

    this._el('#input-custom-form').addEventListener('input', (e) => {
      this.editor.customForm = e.target.value;
    });

    this._el('#toggle-shiny').addEventListener('click', () => {
      this.editor.shiny = !this.editor.shiny;
      this._renderAddModal();
    });
    this._el('#toggle-gmax').addEventListener('click', () => {
      this.editor.gmax = !this.editor.gmax;
      this._renderAddModal();
    });
    this._el('#toggle-move').addEventListener('click', () => {
      this.editor.move = !this.editor.move;
      this._renderAddModal();
    });
    ['none', 'location', 'special'].forEach((bgKey) => {
      this._el(`#bg-${bgKey}`).addEventListener('click', () => {
        this.editor.bg = bgKey;
        this._renderAddModal();
      });
    });

    this._el('#btn-qty-minus').addEventListener('click', () => {
      this.editor.qty = Math.max(0, this.editor.qty - 1);
      this._el('#add-qty-val').textContent = String(this.editor.qty);
    });
    this._el('#btn-qty-plus').addEventListener('click', () => {
      this.editor.qty = Math.min(99, this.editor.qty + 1);
      this._el('#add-qty-val').textContent = String(this.editor.qty);
    });

    this._el('#btn-save-add').addEventListener('click', () => this._saveAddModal());
    this._el('#btn-delete-item').addEventListener('click', () => {
      if (window.confirm(t('confirmDelete', this.lang))) {
        this.store.deleteItem(this.editor.type, this.editor.editId);
        this._el('#modal-add').hidden = true;
        this.syncModalLock();
        this.showToast(t('toastDeleted', this.lang));
        this.onStateChanged();
      }
    });

    // Bulk Modal Events
    this._el('#btn-close-bulk').addEventListener('click', () => {
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
    });
    this._el('#tab-bulk-csv').addEventListener('click', () => {
      this.bulk.activeTab = 'csv';
      this._renderBulkModal();
    });
    this._el('#tab-bulk-rapid').addEventListener('click', () => {
      this.bulk.activeTab = 'rapid';
      this._renderBulkModal();
    });

    this._el('#btn-copy-ai-prompt').addEventListener('click', async () => {
      const prompt = getAiCsvPrompt(this.lang);
      try {
        await navigator.clipboard.writeText(prompt);
        this.showToast(t('toastPromptCopied', this.lang));
      } catch {
        window.prompt('Copy:', prompt);
      }
    });

    this._el('#btn-preview-csv').addEventListener('click', () => this._parseAndPreviewCsv());
    this._el('#btn-import-csv').addEventListener('click', () => {
      const valid = this.bulk.csvParsed.filter((r) => r.ok);
      if (!valid.length) return;
      const count = this.store.addItemsBatch(valid.map((r) => ({ type: r.type, data: r.data })));
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
      this.showToast(t('toastAdded', this.lang, { count }));
      this.onStateChanged();
    });

    this._el('#btn-rapid-target-want').addEventListener('click', () => {
      this.bulk.rapidTarget = 'want';
      this._renderBulkModal();
    });
    this._el('#btn-rapid-target-offer').addEventListener('click', () => {
      this.bulk.rapidTarget = 'offer';
      this._renderBulkModal();
    });
    this._el('#input-rapid-search').addEventListener('input', () => this._renderRapidGrid());
    this._el('#chk-rapid-shiny').addEventListener('change', () => this._renderRapidGrid());

    this._el('#rapid-tap-grid').addEventListener('click', (e) => {
      const tile = e.target.closest('[data-rapid-dex]');
      if (!tile) return;
      const dex = Number(tile.dataset.rapidDex);
      const shiny = this._el('#chk-rapid-shiny').checked;
      this.bulk.rapidQueue.push({ dex, name: this.pokedex.getNames(dex), shiny });
      this._renderRapidGrid();
      this._renderRapidQueueBar();
    });

    this._el('#btn-clear-queue').addEventListener('click', () => {
      this.bulk.rapidQueue = [];
      this._renderRapidGrid();
      this._renderRapidQueueBar();
    });

    this._el('#btn-commit-queue').addEventListener('click', () => {
      if (!this.bulk.rapidQueue.length) return;
      const entries = [];
      if (this.bulk.rapidTarget === 'offer') {
        const grouped = new Map();
        for (const q of this.bulk.rapidQueue) {
          const key = `${q.dex}_${q.shiny ? 1 : 0}`;
          const prev = grouped.get(key);
          if (prev) prev.qty += 1;
          else grouped.set(key, { ...q, qty: 1 });
        }
        for (const g of grouped.values()) {
          entries.push({
            type: 'offer',
            data: { dex: g.dex, name: g.name, form: 'normal', shiny: g.shiny, bg: 'none', qty: g.qty }
          });
        }
      } else {
        const seen = new Set();
        for (const q of this.bulk.rapidQueue) {
          const key = `${q.dex}_${q.shiny ? 1 : 0}`;
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({
            type: 'want',
            data: { dex: q.dex, name: q.name, form: 'normal', shiny: q.shiny, bg: 'none' }
          });
        }
      }
      const count = this.store.addItemsBatch(entries);
      this._el('#modal-bulk').hidden = true;
      this.syncModalLock();
      this.showToast(t('toastAdded', this.lang, { count }));
      this.onStateChanged();
    });
  }
}
