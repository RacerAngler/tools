// ==========================================================================
// PokéTrade Board v1.1.0 — Shared Pokémon Card & Detail Renderer (Phase K Unified)
// Single source of truth for attribute order, shiny frame, Unown badge,
// dual-language naming, Slim List Cards, and Detail Sheets.
// ==========================================================================

import { t, getFormLabel } from './i18n.js';
import { getSpecialFormLabel, getArtworkUrl } from './pokedex.js';
import { resolveCustomImage, resolveBgImage, resolveBgLabel } from './store.js';

export const BASE_FORMS = ['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume'];

export function formatDexNumber(dex) {
  const n = Number(dex);
  if (!Number.isFinite(n) || n <= 0) return '';
  return String(Math.floor(n)).padStart(4, '0');
}

export function renderDexPillHtml(itemOrDex, extraCls = '') {
  if (itemOrDex && typeof itemOrDex === 'object' && itemOrDex.isOther) return '';
  const rawDex = itemOrDex && typeof itemOrDex === 'object' ? itemOrDex.dex : itemOrDex;
  const num = formatDexNumber(rawDex);
  if (!num) return '';
  return `<span class="dex-pill mono${extraCls ? ` ${extraCls}` : ''}">${num}</span>`;
}

export function renderGenderBadgeHtml(item, extraCls = '') {
  const g = item?.gender === 'm' || item?.gender === 'f' ? item.gender : '';
  if (!g) return '';
  const sym = g === 'm' ? '♂' : '♀';
  return `<span class="gender-badge is-${g}${extraCls ? ` ${extraCls}` : ''}" aria-label="${g === 'm' ? 'Male' : 'Female'}">${sym}</span>`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
// Attribute values use the same escaping (both quote kinds covered).
export const escapeAttr = escapeHtml;

export function resolveDisplayForm(item, lang) {
  if (!item || !item.form || item.form === 'normal') return '';
  if (item.form === 'costume') {
    return item.formLabel || getFormLabel('costume', lang);
  }
  if (Number(item.dex) === 201) return String(item.form);
  const translated = getFormLabel(item.form, lang);
  if (translated && translated !== item.form) return translated;
  const sp = getSpecialFormLabel(item.dex, item.form, lang);
  if (sp) return sp;
  return item.formLabel || item.form;
}


// Unified 7-Attribute Circular SVG Icons (24x24 viewBox, scalable by CSS)
const ATTR_SVG_MAP = {
  shiny: `<circle cx="12" cy="12" r="11" fill="#1E293B"/><path d="M13.5 5.2L14.9 9.1L18.8 10.5L14.9 11.9L13.5 15.8L12.1 11.9L8.2 10.5L12.1 9.1Z" fill="#FACC15"/><path d="M8 13.5L8.7 15.3L10.5 16L8.7 16.7L8 18.5L7.3 16.7L5.5 16L7.3 15.3Z" fill="#FDE047"/><path d="M8.5 6.2L9 7.5L10.3 8L9 8.5L8.5 9.8L8 8.5L6.7 8L8 7.5Z" fill="#FDE047"/>`,
  'bg-location': `<circle cx="12" cy="12" r="11" fill="#0F766E"/><path d="M12 5.5C9.2 5.5 7 7.7 7 10.5C7 14.1 12 18.8 12 18.8C12 18.8 17 14.1 17 10.5C17 7.7 14.8 5.5 12 5.5ZM12 12.4C10.9 12.4 10 11.5 10 10.4C10 9.3 10.9 8.4 12 8.4C13.1 8.4 14 9.3 14 10.4C14 11.5 13.1 12.4 12 12.4Z" fill="#FFFFFF"/>`,
  'bg-special': `<circle cx="12" cy="12" r="11" fill="#4338CA"/><g stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round"><line x1="12" y1="5.5" x2="12" y2="9"/><line x1="12" y1="15" x2="12" y2="18.5"/><line x1="5.5" y1="12" x2="9" y2="12"/><line x1="15" y1="12" x2="18.5" y2="12"/><line x1="7.4" y1="7.4" x2="9.8" y2="9.8"/><line x1="14.2" y1="14.2" x2="16.6" y2="16.6"/><line x1="16.6" y1="7.4" x2="14.2" y2="9.8"/><line x1="9.8" y1="14.2" x2="7.4" y2="16.6"/></g><circle cx="12" cy="12" r="1.7" fill="#FFFFFF"/>`,
  legendary: `<circle cx="12" cy="12" r="11" fill="#E06D3B"/><path d="M7.2 6.8L9.6 10.2L12 8.4L14.4 10.2L16.8 6.8L16.1 12.2L17.6 13.2L15.1 15.1L12 18.2L8.9 15.1L6.4 13.2L7.9 12.2Z" fill="#FFFFFF"/><circle cx="10.1" cy="12.2" r="1.05" fill="#E06D3B"/><circle cx="13.9" cy="12.2" r="1.05" fill="#E06D3B"/>`,
  ub: `<circle cx="12" cy="12" r="11" fill="#6D28D9"/><ellipse cx="12" cy="12" rx="6.8" ry="3.2" transform="rotate(-18 12 12)" fill="none" stroke="#FFFFFF" stroke-width="1.8"/><circle cx="12" cy="12" r="2.2" fill="#FFFFFF"/><circle cx="16.8" cy="8.2" r="1.1" fill="#E9D5FF"/>`,
  gmax: `<circle cx="12" cy="12" r="11" fill="#BE185D"/><path d="M8.2 15.6C6.7 15.6 5.6 14.5 5.6 13.1C5.6 11.9 6.5 10.9 7.6 10.7C8 8.7 9.8 7.3 11.9 7.3C14 7.3 15.8 8.7 16.2 10.7C17.4 10.9 18.4 11.9 18.4 13.1C18.4 14.5 17.3 15.6 15.8 15.6H8.2Z" fill="#FFFFFF"/><path d="M9.6 12.5C9.6 11.6 10.5 11 11.7 11C12.9 11 13.8 11.7 13.8 12.6C13.8 13.3 13.1 13.9 12.2 13.9C11.5 13.9 11 13.5 11 13" fill="none" stroke="#BE185D" stroke-width="1.5" stroke-linecap="round"/>`,
  move: `<circle cx="12" cy="12" r="11" fill="#334155"/><path d="M16.8 6.8L17.2 7.2L11.4 14.6L13.1 16.3L11.9 17.5L9.9 15.5L8 17.4L6.6 16L8.5 14.1L6.5 12.1L7.7 10.9L9.4 12.6L16.8 6.8Z" fill="#FFFFFF"/>`
};

export function renderAttrSvg(type, sizeClass = 'attr-svg-sm', title = '') {
  const key = type === 'bg' ? 'bg-location' : type;
  const inner = ATTR_SVG_MAP[key];
  if (!inner) return '';
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<span class="attr-svg-wrap ${sizeClass}"${titleAttr} aria-hidden="true"><svg class="attr-svg" viewBox="0 0 24 24" width="24" height="24">${inner}</svg></span>`;
}

export function renderNoteSvg() {
  return `<svg class="memo-chip-svg" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 20h4.2L19.4 8.8l-4.2-4.2L4 15.8V20zm16.7-12.5c.4-.4.4-1 0-1.4l-2.8-2.8c-.4-.4-1-.4-1.4 0l-1.8 1.8 4.2 4.2 1.8-1.8z" fill="currentColor"/></svg>`;
}

export function stripLeadingEmoji(str) {
  return String(str || '').replace(/^[\u2600-\u27BF\u{1F300}-\u{1FAFF}\uFE0F\s]+/u, '').trim();
}

export function renderFilterChipLabel(key, rawLabel) {
  const svgKey = key === 'bg' ? 'bg-location' : key;
  if (ATTR_SVG_MAP[svgKey]) {
    const clean = stripLeadingEmoji(rawLabel) || rawLabel;
    return `${renderAttrSvg(svgKey, 'attr-svg-chip')}<span class="chip-label-txt">${escapeHtml(clean)}</span>`;
  }
  return escapeHtml(rawLabel);
}

// Unified attribute icon order across ALL screens:
// Shiny -> Location/Special BG -> Legendary -> UB -> G-Max -> Special Move
export function renderAttrIcons(item, pokedex, { showNoteIcon = false, sizeClass = 'attr-svg-sm' } = {}) {
  if (!item) return '';
  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  return [
    item.shiny ? renderAttrSvg('shiny', sizeClass, 'Shiny') : '',
    item.bg === 'location' ? renderAttrSvg('bg-location', sizeClass, 'Location BG') : '',
    item.bg === 'special' ? renderAttrSvg('bg-special', sizeClass, 'Special BG') : '',
    cls.legendary ? renderAttrSvg('legendary', sizeClass, 'Legendary') : '',
    cls.ub ? renderAttrSvg('ub', sizeClass, 'Ultra Beast') : '',
    item.gmax ? renderAttrSvg('gmax', sizeClass, 'Gigantamax') : '',
    item.move ? renderAttrSvg('move', sizeClass, 'Special Move') : '',
    showNoteIcon && item.note ? `<span class="slim-ico-note" title="Note">${renderNoteSvg()}</span>` : ''
  ].join('');
}

// Unified full-text attribute pills with circular SVG icons
export function renderAttrPills(item, pokedex, lang, { pillClass = 'detail-pill' } = {}) {
  if (!item) return [];
  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  const pills = [];
  const mkPill = (svgKey, labelKey, extraCls = '') => {
    const clean = stripLeadingEmoji(t(labelKey, lang)) || t(labelKey, lang);
    return `<span class="${pillClass} pill-with-svg ${extraCls}">${renderAttrSvg(svgKey, 'attr-svg-pill')}<span>${escapeHtml(clean)}</span></span>`;
  };
  if (item.shiny) pills.push(mkPill('shiny', 'attrShiny', 'tag-shiny is-shiny'));
  if (item.bg === 'location') pills.push(mkPill('bg-location', 'attrBgLoc'));
  if (item.bg === 'special') pills.push(mkPill('bg-special', 'attrBgSp'));
  if (cls.legendary) pills.push(mkPill('legendary', 'filterLegendary', 'tag-leg is-leg'));
  if (cls.ub) pills.push(mkPill('ub', 'filterUb', 'tag-ub is-ub'));
  if (item.gmax) pills.push(mkPill('gmax', 'attrGmax'));
  if (item.move) pills.push(mkPill('move', 'attrMove'));
  return pills;
}

// Unified 1-column Slim List Card used by Host Want/Offer, Trade Catalog, Guest, and Requests Detail
function getFormPillClass(form) {
  const f = String(form || '').toLowerCase();
  if (f === 'galar') return 'is-form-galar';
  if (f === 'hisui') return 'is-form-hisui';
  if (f === 'alola') return 'is-form-alola';
  if (f === 'paldea' || f.startsWith('pal_')) return 'is-form-paldea';
  if (f === 'origin' || f === 'therian' || f === 'incarnate') return 'is-form-origin';
  if (f === 'costume') return 'is-form-costume';
  return 'is-form-special';
}

export function renderSlimCard(
  item,
  {
    pokedex,
    primaryLang,
    subLang,
    showSubName = true,
    showNoteIcon = true,
    viewMode = 'list',
    isSelected = false,
    isZero = false,
    isPaused = false,
    extraClasses = '',
    bodyAttrs = '',
    extraBottomHtml = '',
    rightHtml = '',
    rightTopHtml = '',
    rightBottomHtml = ''
  } = {}
) {
  const names = item.name || (pokedex ? pokedex.getNames(item.dex) : null) || {};
  const pName = names[primaryLang] || names.en || `#${item.dex}`;
  const sName = names[subLang] || names.en || '';
  const formP = resolveDisplayForm(item, primaryLang);
  const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
  const formInline = isUnown ? ` (${item.form})` : formP ? ` · ${formP}` : '';
  const noteText = String(item.note || '').trim();
  const bgLabelText = resolveBgLabel(item);
  const hasCenterMemo = Boolean(showNoteIcon && noteText);
  const icons = renderAttrIcons(item, pokedex, { showNoteIcon: false });
  const memoChipHtml = hasCenterMemo
    ? `<span class="slim-memo-chip" title="${escapeHtml(noteText)}">${renderNoteSvg()}<span class="slim-memo-text">${escapeHtml(noteText)}</span></span>`
    : '';

  if (viewMode === 'tile') {
    const tileBg = resolveBgImage(item);
    const tileClasses = [
      'tile-card',
      'is-pdf-tile',
      tileBg ? 'has-tile-bg' : '',
      item.shiny ? 'is-shiny-card' : '',
      isSelected ? 'is-selected' : '',
      isZero ? 'is-zero' : '',
      isPaused ? 'is-paused' : '',
      extraClasses
    ]
      .filter(Boolean)
      .join(' ');

    const formS = resolveDisplayForm(item, subLang);
    const formDual =
      showSubName && subLang && subLang !== primaryLang && formP && formS && formS !== formP
        ? `${formP} / ${formS}`
        : formP;
    const formPillHtml =
      !isUnown && formDual
        ? `<span class="tile-form-pill ${getFormPillClass(item.form)}">${escapeHtml(formDual)}</span>`
        : '';

    const moveLabel = stripLeadingEmoji(t('attrMove', primaryLang)) || t('attrMove', primaryLang);
    const tileChipHtml = noteText
      ? `<span class="tile-meta-chip is-note" title="${escapeHtml(noteText)}">${renderNoteSvg()}<span class="tile-meta-text">${escapeHtml(noteText)}</span></span>`
      : item.move
        ? `<span class="tile-meta-chip is-move">${renderAttrSvg('move', 'attr-svg-xs')}<span class="tile-meta-text">${escapeHtml(moveLabel)}</span></span>`
        : '';

    const showBadgeRow = Boolean(formPillHtml || tileChipHtml || isUnown);
    const uiTopHtml = rightTopHtml || rightHtml;
    const uiBottomHtml = rightBottomHtml || '';
    const hasTopRightStack = Boolean(uiTopHtml || uiBottomHtml || bgLabelText);

    const tileDexPill = renderDexPillHtml(item, 'tile-dex-pill');
    // 6-layer stack (bottom -> top):
    // z:0 Background -> z:1 Large Pokemon -> z:2 Bottom Gradient -> z:3 Text -> z:4 Badges -> z:5 Top-Right UI
    const tileBodyInner = `
      ${tileBg ? `<img class="tile-card-bg" src="${escapeHtml(tileBg)}" alt="" loading="lazy" decoding="async">` : ''}
      <div class="tile-art-stage">
        <img class="tile-artwork" src="${escapeHtml(resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender }))}" alt="" loading="lazy"
             onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async">
        <span class="sprite-fallback mono" hidden>#${item.dex}</span>
      </div>
      <div class="tile-grad-overlay" aria-hidden="true"></div>
      ${icons ? `<div class="tile-icons-layer">${icons}</div>` : ''}
      <div class="tile-bottom-stack">
        ${showBadgeRow ? `
          <div class="tile-form-meta-row">
            ${formPillHtml}
            ${isUnown ? `<span class="unown-badge unown-badge-sm mono">${escapeHtml(item.form)}</span>` : ''}
            ${tileChipHtml}
          </div>
        ` : ''}
        <div class="tile-name-wrap${tileDexPill ? ' has-dex-pill' : ''}">
          ${tileDexPill}
          <div class="tile-name"><span class="tile-name-text">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>${renderGenderBadgeHtml(item)}</div>
          ${showSubName && subLang && subLang !== primaryLang && sName ? `<div class="tile-sub-name">${escapeHtml(sName)}</div>` : ''}
        </div>
        ${extraBottomHtml ? `<div class="tile-extra-row">${extraBottomHtml}</div>` : ''}
      </div>
    `;

    const tileBodyEl = bodyAttrs
      ? `<button class="tile-body-btn" ${bodyAttrs} type="button">${tileBodyInner}</button>`
      : `<div class="tile-body-static">${tileBodyInner}</div>`;

    const topRightStackHtml = hasTopRightStack
      ? `
        <div class="tile-tr-stack">
          ${uiTopHtml ? `<div class="tile-ui-row">${uiTopHtml}</div>` : ''}
          ${bgLabelText ? `<span class="tile-bg-label" title="${escapeHtml(bgLabelText)}">${escapeHtml(bgLabelText)}</span>` : ''}
          ${uiBottomHtml ? `<div class="tile-ui-row tile-ui-stepper-row">${uiBottomHtml}</div>` : ''}
        </div>
      `
      : '';

    return `
      <article class="${tileClasses}">
        ${tileBodyEl}
        ${topRightStackHtml}
      </article>
    `;
  }

  const hasSplitRight = Boolean(rightTopHtml || rightBottomHtml);
  const classes = [
    'slim-card',
    hasSplitRight ? 'has-split-right' : '',
    item.shiny ? 'is-shiny-card' : '',
    isSelected ? 'is-selected' : '',
    isZero ? 'is-zero' : '',
    isPaused ? 'is-paused' : '',
    extraClasses
  ]
    .filter(Boolean)
    .join(' ');

  const slimDexNum = item.isOther ? '' : formatDexNumber(item.dex);
  const slimDexPill = renderDexPillHtml(item, 'slim-dex-pill');
  const showSlimSub = Boolean(showSubName && subLang && subLang !== primaryLang && sName);
  const slimSubSpacer = slimDexNum && showSlimSub
    ? `<span class="dex-pill slim-dex-pill is-dex-spacer mono" aria-hidden="true">${slimDexNum}</span>`
    : '';
  const bodyInner = `
    <div class="slim-icon-wrap ${item.shiny ? 'is-shiny' : ''} ${resolveBgImage(item) ? 'has-bg-img' : ''}">
      ${resolveBgImage(item) ? `<img class="art-bg-img" src="${escapeHtml(resolveBgImage(item))}" alt="" loading="lazy" decoding="async">` : ''}
      <img class="slim-artwork" src="${escapeHtml(resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender }))}" alt="" loading="lazy"
           onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async">
      <span class="sprite-fallback mono" hidden>#${item.dex}</span>
      ${isUnown ? `<span class="unown-badge unown-badge-xs mono">${escapeHtml(item.form)}</span>` : ''}
    </div>
    <div class="slim-line-top">
      ${slimDexPill}
      <span class="slim-name">${escapeHtml(pName)}${renderGenderBadgeHtml(item)}</span>
      ${formInline ? `<span class="slim-form">${escapeHtml(formInline)}</span>` : ''}
    </div>
    <div class="slim-line-bottom">
      ${slimSubSpacer}
      ${showSlimSub ? `<span class="slim-sub-name">${escapeHtml(sName)}</span>` : ''}
      ${icons ? `<span class="slim-icons">${icons}</span>` : ''}
      ${bgLabelText ? `<span class="slim-bg-chip" title="${escapeHtml(bgLabelText)}">${escapeHtml(bgLabelText)}</span>` : ''}
      ${extraBottomHtml}
      ${memoChipHtml}
    </div>
  `;

  const bodyEl = bodyAttrs
    ? `<button class="slim-body-btn" ${bodyAttrs} type="button">${bodyInner}</button>`
    : `<div class="slim-body-static">${bodyInner}</div>`;

  const rightSlotHtml = hasSplitRight
    ? `
      ${rightTopHtml ? `<div class="slim-right-top">${rightTopHtml}</div>` : ''}
      ${rightBottomHtml ? `<div class="slim-right-bottom">${rightBottomHtml}</div>` : ''}
    `
    : rightHtml
    ? `<div class="slim-right">${rightHtml}</div>`
    : '';

  const slimBg = resolveBgImage(item);
  return `
    <article class="${classes}${slimBg ? ' has-card-bg' : ''}">
      ${slimBg ? `<img class="card-bg-img" src="${escapeHtml(slimBg)}" alt="" loading="lazy" decoding="async">` : ''}
      ${bodyEl}
      ${rightSlotHtml}
    </article>
  `;
}

// Shared Detail Sheet content builder (used by both Trade Catalog & Guest Screen)
export function renderDetailSheetHtml(
  item,
  {
    pokedex,
    primaryLang,
    subLang,
    ownerLabel = '',
    showQty = false,
    isPicked = false,
    toggleBtnId = '',
    closeBtnId = ''
  } = {}
) {
  const names = item.name || (pokedex ? pokedex.getNames(item.dex) : null) || {};
  const pName = names[primaryLang] || names.en || `#${item.dex}`;
  const sName = names[subLang] || names.en || '';
  const formP = resolveDisplayForm(item, primaryLang);
  const formS = resolveDisplayForm(item, subLang);
  const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
  const pills = renderAttrPills(item, pokedex, primaryLang, { pillClass: 'detail-pill' });

  const metaRows = [];
  if (formP) {
    const formVal = subLang && subLang !== primaryLang && formS && formS !== formP ? `${formP} / ${formS}` : formP;
    metaRows.push(`
      <div class="detail-meta-row">
        <span class="field-label">${escapeHtml(t('catalogDetailFormLabel', primaryLang))}</span>
        <strong>${escapeHtml(formVal)}</strong>
      </div>`);
  }
  const detBgLabel = resolveBgLabel(item);
  if (detBgLabel) {
    metaRows.push(`
      <div class="detail-meta-row">
        <span class="field-label">${escapeHtml(t('catalogDetailBgLabel', primaryLang))}</span>
        <strong>${escapeHtml(detBgLabel)}</strong>
      </div>`);
  }
  if (showQty && item.qty !== undefined) {
    metaRows.push(`
      <div class="detail-meta-row">
        <span class="field-label">${escapeHtml(t('catalogDetailStockLabel', primaryLang))}</span>
        <strong class="mono">×${item.qty}</strong>
      </div>`);
  }
  if (item.note) {
    metaRows.push(`
      <div class="detail-meta-row">
        <span class="field-label">${escapeHtml(t('catalogDetailNoteLabel', primaryLang))}</span>
        <strong>${escapeHtml(item.note)}</strong>
      </div>`);
  }

  return {
    dexText: `#${String(item.dex).padStart(4, '0')}`,
    ownerText: ownerLabel,
    artWrapClass: `catalog-detail-art-wrap ${item.shiny ? 'is-shiny' : ''} ${resolveBgImage(item) ? 'has-bg-img' : ''}`,
    artHtml: `
      ${resolveBgImage(item) ? `<img class="art-bg-img" src="${escapeHtml(resolveBgImage(item))}" alt="" decoding="async">` : ''}
      <img class="catalog-detail-art" src="${escapeHtml(resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender }))}" alt="${escapeHtml(pName)}"
           onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async">
      <span class="sprite-fallback mono" hidden>#${item.dex}</span>
      ${isUnown ? `<span class="unown-badge unown-badge-lg mono">${escapeHtml(item.form)}</span>` : ''}
    `,
    namePrimary: `${pName}${isUnown ? ` (${item.form})` : ''}${item.gender === 'm' ? ' ♂' : item.gender === 'f' ? ' ♀' : ''}`,
    namePrimaryHtml: `${renderDexPillHtml(item, 'detail-dex-pill')}<span class="detail-name-text">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>${renderGenderBadgeHtml(item)}`,
    nameSub: subLang && subLang !== primaryLang && sName ? `${sName}${isUnown ? ` (${item.form})` : ''}` : '',
    attrsHtml: pills.length
      ? pills.join('')
      : `<span class="field-help" style="margin:0;">${escapeHtml(t('catalogDetailNoAttrs', primaryLang))}</span>`,
    metaHtml: metaRows.join(''),
    hasMeta: metaRows.length > 0,
    toggleClass: isPicked ? 'btn btn-danger-outline btn-block' : 'btn btn-accent btn-block',
    toggleText: isPicked ? t('catalogDetailUncheck', primaryLang) : t('catalogDetailCheck', primaryLang),
    closeText: t('btnClose', primaryLang)
  };
}


// Lightweight inline SVG radiant ring + 6 sparkles for Trade Completion Celebration
const CELEBRATION_BURST_SVG = `
  <svg class="trade-burst-svg" viewBox="0 0 120 120" aria-hidden="true">
    <circle class="burst-ring burst-ring-1" cx="60" cy="60" r="22" fill="none" stroke="#10B981" stroke-width="3.5"/>
    <circle class="burst-ring burst-ring-2" cx="60" cy="60" r="14" fill="none" stroke="#F59E0B" stroke-width="2.5"/>
    <g class="burst-sparks">
      <path class="burst-spark s1" d="M60 12 L62.5 19.5 L70 22 L62.5 24.5 L60 32 L57.5 24.5 L50 22 L57.5 19.5 Z" fill="#F59E0B"/>
      <path class="burst-spark s2" d="M98 34 L99.8 39.2 L105 41 L99.8 42.8 L98 48 L96.2 42.8 L91 41 L96.2 39.2 Z" fill="#10B981"/>
      <path class="burst-spark s3" d="M98 76 L99.8 81.2 L105 83 L99.8 84.8 L98 90 L96.2 84.8 L91 83 L96.2 81.2 Z" fill="#F59E0B"/>
      <path class="burst-spark s4" d="M60 88 L62.5 95.5 L70 98 L62.5 100.5 L60 108 L57.5 100.5 L50 98 L57.5 95.5 Z" fill="#10B981"/>
      <path class="burst-spark s5" d="M22 76 L23.8 81.2 L29 83 L23.8 84.8 L22 90 L20.2 84.8 L15 83 L20.2 81.2 Z" fill="#F59E0B"/>
      <path class="burst-spark s6" d="M22 34 L23.8 39.2 L29 41 L23.8 42.8 L22 48 L20.2 42.8 L15 41 L20.2 39.2 Z" fill="#10B981"/>
    </g>
  </svg>
`;

export function formatPokeDisplayName(item, pokedex, lang) {
  if (!item || item.isOther) return t('otherAnyLabel', lang);
  const names = item.name || (pokedex ? pokedex.getNames(item.dex) : null) || {};
  return names[lang] || names.en || `#${item.dex}`;
}

// Unified Rich Confirmed Card shared by:
// - variant: 'board' (Read-Only Completed Trade Board — Dark/Light, 1-screen fit, NO gray-out)
// - variant: 'deal'  (Agree Confirm & Handshake Celebration modals — 1-screen fit)

// ==========================================================================
// 7-Language Pokémon GO Box Search String Builder (v1.5.3-proto.6)
// Uses numeric Pokédex # + official localized attribute filter keys.
// Note: zh-CN shares official ChineseTraditional (zh-TW) search keywords.
// Excludes non-searchable forms (Origin, Unown letter, custom text) & memos.
// ==========================================================================
const GO_SEARCH_TERMS = {
  ja: {
    shiny: '色違い',
    bgLocation: 'ろけーしょんはいけい',
    bgSpecial: 'すぺしゃるはいけい',
    gmax: 'きょだいまっくす',
    alola: 'あろーら',
    galar: 'ガラル',
    hisui: 'ひすい',
    paldea: 'パルデア',
    costume: 'とくべつ',
    move: '@わざ',
    notTraded: '!こうかん',
    male: 'オス',
    female: 'メス'
  },
  en: {
    shiny: 'shiny',
    bgLocation: 'locationbackground',
    bgSpecial: 'specialbackground',
    gmax: 'gigantamax',
    alola: 'alola',
    galar: 'galar',
    hisui: 'hisui',
    paldea: 'paldea',
    costume: 'costume',
    move: '@special',
    notTraded: '!traded',
    male: 'male',
    female: 'female'
  },
  'zh-TW': {
    shiny: '異色',
    bgLocation: '紀念背卡',
    bgSpecial: '特別背卡',
    gmax: '超極巨化',
    alola: '阿羅拉',
    galar: '伽勒爾',
    hisui: '洗翠',
    paldea: '帕底亞',
    costume: '特殊',
    move: '@特別',
    notTraded: '!交換',
    male: '雄性',
    female: '雌性'
  },
  'zh-CN': {
    shiny: '異色',
    bgLocation: '紀念背卡',
    bgSpecial: '特別背卡',
    gmax: '超極巨化',
    alola: '阿羅拉',
    galar: '伽勒爾',
    hisui: '洗翠',
    paldea: '帕底亞',
    costume: '特殊',
    move: '@特別',
    notTraded: '!交換',
    male: '雄性',
    female: '雌性'
  },
  ko: {
    shiny: '색이 다른',
    bgLocation: '로케이션배경',
    bgSpecial: '스페셜배경',
    gmax: '거다이 맥스',
    alola: '알로라',
    galar: '가라르',
    hisui: '히스이',
    paldea: '팔데아',
    costume: '특별',
    move: '@기술',
    notTraded: '!교환',
    male: '수컷',
    female: '암컷'
  },
  th: {
    shiny: 'สีแตกต่าง',
    bgLocation: 'พื้นหลังสถานที่',
    bgSpecial: 'พื้นหลังพิเศษ',
    gmax: 'กิกะแมกซ์',
    alola: 'อโลลา',
    galar: 'กาลาร์',
    hisui: 'ฮิซุย',
    paldea: 'พัลเดีย',
    costume: 'เครื่องแต่งกาย',
    move: '@พิเศษ',
    notTraded: '!แลกเปลี่ยน',
    male: 'ตัวผู้',
    female: 'ตัวเมีย'
  },
  de: {
    shiny: 'schillernd',
    bgLocation: 'ortshintergrund',
    bgSpecial: 'spezialhintergrund',
    gmax: 'gigadynamax',
    alola: 'alola',
    galar: 'galar',
    hisui: 'hisui',
    paldea: 'paldea',
    costume: 'kostümiert',
    move: '@spezial',
    notTraded: '!getauscht',
    male: 'männlich',
    female: 'weiblich'
  }
};

export function getGoSearchTerms(lang = 'en') {
  return GO_SEARCH_TERMS[lang] || GO_SEARCH_TERMS.en;
}

export function buildGoSearchString(
  item,
  lang = 'en',
  { includeNotTraded = true, includeMove = true } = {}
) {
  if (!item || item.isOther) return '';
  const dex = Number(item.dex) || 0;
  if (dex <= 0) return '';

  const dict = getGoSearchTerms(lang);
  const parts = [String(dex)];

  if (item.shiny) parts.push(dict.shiny);
  if (item.bg === 'location') parts.push(dict.bgLocation);
  if (item.bg === 'special') parts.push(dict.bgSpecial);
  if (item.gmax) parts.push(dict.gmax);

  const formKey = String(item.form || '').toLowerCase();
  if (['alola', 'galar', 'hisui', 'paldea', 'costume'].includes(formKey) && dict[formKey]) {
    parts.push(dict[formKey]);
  }
  const gVal = item.gender === 'm' || formKey === 'gender_m' ? 'm' : (item.gender === 'f' || formKey === 'gender_f' ? 'f' : '');
  if (gVal === 'm' && dict.male) parts.push(dict.male);
  if (gVal === 'f' && dict.female) parts.push(dict.female);

  if (includeMove && item.move) parts.push(dict.move);
  if (includeNotTraded) parts.push(dict.notTraded);

  return parts.join('&');
}

export function renderConfirmedCard(
  item,
  {
    pokedex,
    variant = 'deal',
    side = 'host',
    ownerPrimary = '',
    ownerSub = '',
    primaryLang = 'en',
    subLang = 'ja',
    confirmed = true,
    animRole = '',
    footerHtml = ''
  } = {}
) {
  const isBoard = variant === 'board';
  const isOther = !item || item.isOther;
  const ownerSubHtml =
    ownerSub && ownerSub !== ownerPrimary
      ? `<span class="cc-owner-sub">${escapeHtml(ownerSub)}</span>`
      : '';
  const statusBadge = confirmed
    ? `<span class="cc-confirmed-pill">${escapeHtml(t('boardRoConfirmedTag', primaryLang))}</span>`
    : '';

  const animClass = animRole === 'top' ? 'cc-anim-top' : animRole === 'bottom' ? 'cc-anim-bottom' : '';
  const variantClass = isBoard ? 'is-variant-board' : 'is-variant-deal';

  if (isOther) {
    const pText = t('otherAnyLabel', primaryLang);
    const sText = t('otherAnyLabel', subLang);
    const otherNote = String(item?.note || '').trim();
    const otherMetaHtml = otherNote
      ? `<div class="cc-meta-line"><span class="cc-meta-item"><span class="cc-meta-lbl">${escapeHtml(t('catalogDetailNoteLabel', primaryLang))}:</span><strong class="cc-meta-val">${escapeHtml(otherNote)}</strong></span></div>`
      : '';
    return `
      <article class="confirmed-card confirmed-card-other ${variantClass} ${confirmed ? 'is-agreed' : ''} ${animClass}" data-confirmed-side="${escapeHtml(side)}">
        <div class="cc-top">
          <div class="cc-owner-wrap">
            <span class="cc-owner-p">${escapeHtml(ownerPrimary)}</span>
            ${ownerSubHtml}
          </div>
          <div class="cc-top-right">${statusBadge}</div>
        </div>
        <div class="cc-body-row">
          <div class="cc-other-box">＋</div>
          <div class="cc-detail-col">
            <div class="cc-name-row">
              <span class="cc-name-p">${escapeHtml(pText)}</span>
              ${subLang && subLang !== primaryLang ? `<span class="cc-name-s">${escapeHtml(sText)}</span>` : ''}
            </div>
            ${otherMetaHtml}
          </div>
        </div>
      </article>
    `;
  }

  const pName = formatPokeDisplayName(item, pokedex, primaryLang);
  const sName = formatPokeDisplayName(item, pokedex, subLang);
  const formP = resolveDisplayForm(item, primaryLang);
  const formS = resolveDisplayForm(item, subLang);
  const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
  const artUrl = resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender });
  const pills = renderAttrPills(item, pokedex, primaryLang, { pillClass: 'cc-pill' });

  const metaBits = [];
  if (formP && !isUnown) {
    const formVal = subLang && subLang !== primaryLang && formS && formS !== formP ? `${formP} / ${formS}` : formP;
    metaBits.push(`
      <span class="cc-meta-item">
        <span class="cc-meta-lbl">${escapeHtml(t('catalogDetailFormLabel', primaryLang))}:</span>
        <strong class="cc-meta-val">${escapeHtml(formVal)}</strong>
      </span>`);
  }
  if (item.note) {
    metaBits.push(`
      <span class="cc-meta-item">
        <span class="cc-meta-lbl">${escapeHtml(t('catalogDetailNoteLabel', primaryLang))}:</span>
        <strong class="cc-meta-val">${escapeHtml(item.note)}</strong>
      </span>`);
  }

  const unownClass = isBoard ? 'unown-badge mono' : 'unown-badge unown-badge-sm mono';

  const ccBg = resolveBgImage(item);
  const ccDexPill = renderDexPillHtml(item, 'cc-dex-pill');
  return `
    <article class="confirmed-card ${variantClass} ${item.shiny ? 'is-shiny-card' : ''} ${confirmed ? 'is-agreed' : ''} ${animClass} ${ccBg ? 'has-card-bg' : ''}" data-confirmed-side="${escapeHtml(side)}">
      ${ccBg ? `<img class="card-bg-img" src="${escapeHtml(ccBg)}" alt="" loading="lazy" decoding="async">` : ''}
      <div class="cc-top">
        <div class="cc-owner-wrap">
          <span class="cc-owner-p">${escapeHtml(ownerPrimary)}</span>
          ${ownerSubHtml}
        </div>
        <div class="cc-top-right">
          ${statusBadge}
        </div>
      </div>
      <div class="cc-body-row">
        <div class="cc-art-wrap is-zoomable ${item.shiny ? 'is-shiny' : ''} ${resolveBgImage(item) ? 'has-bg-img' : ''}" data-zoom-card-side="${escapeHtml(side)}" role="button" tabindex="0">
          ${resolveBgImage(item) ? `<img class="art-bg-img" src="${escapeHtml(resolveBgImage(item))}" alt="" loading="lazy" decoding="async">` : ''}
          <img class="cc-art" src="${escapeHtml(artUrl)}" alt="${escapeHtml(pName)}"
               onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async" loading="lazy">
          <span class="sprite-fallback mono" hidden>#${item.dex}</span>
          ${isUnown ? `<span class="${unownClass}">${escapeHtml(item.form)}</span>` : ''}
        </div>
        <div class="cc-detail-col">
          <div class="cc-name-row${ccDexPill ? ' has-dex-pill' : ''}">
            ${ccDexPill}
            <span class="cc-name-p"><span class="cc-name-text">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>${renderGenderBadgeHtml(item)}</span>
            ${subLang && subLang !== primaryLang ? `<span class="cc-name-s">${escapeHtml(sName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>` : ''}
          </div>
          <div class="cc-pills">
            ${pills.length ? pills.join('') : `<span class="cc-no-attrs">${escapeHtml(t('catalogDetailNoAttrs', primaryLang))}</span>`}
          </div>
          ${metaBits.length ? `<div class="cc-meta-line">${metaBits.join('')}</div>` : ''}
        </div>
      </div>
      ${footerHtml ? `<div class="cc-footer-slot">${footerHtml}</div>` : ''}
    </article>
  `;
}

// Shared 2-Card Pair Stack for Confirm & Handshake Modals (with optional celebration burst)
export function renderConfirmedPairHtml({
  pokedex,
  hostItem,
  guestItem,
  hostNick,
  guestLabel,
  primaryLang,
  subLang,
  confirmed = false,
  celebrate = false,
  hostFooterHtml = '',
  guestFooterHtml = ''
}) {
  const hostCard = renderConfirmedCard(hostItem, {
    pokedex,
    variant: 'deal',
    side: 'host',
    ownerPrimary: t('boardHostOffers', primaryLang, { name: hostNick }),
    ownerSub: subLang !== primaryLang ? t('boardHostOffers', subLang, { name: hostNick }) : '',
    primaryLang,
    subLang,
    confirmed,
    animRole: celebrate ? 'top' : '',
    footerHtml: hostFooterHtml
  });

  const guestCard = renderConfirmedCard(guestItem, {
    pokedex,
    variant: 'deal',
    side: 'guest',
    ownerPrimary: t('boardGuestOffers', primaryLang, { name: guestLabel }),
    ownerSub: subLang !== primaryLang ? t('boardGuestOffers', subLang, { name: guestLabel }) : '',
    primaryLang,
    subLang,
    confirmed,
    animRole: celebrate ? 'bottom' : '',
    footerHtml: guestFooterHtml
  });

  return `
    ${hostCard}
    <div class="deal-pair-divider ${celebrate ? 'is-celebrating' : ''}" aria-hidden="true">
      <span class="deal-divider-core">⇄</span>
      ${celebrate ? CELEBRATION_BURST_SVG : ''}
    </div>
    ${guestCard}
  `;
}

const EXPORT_FORM_COLORS = {
  galar: '#9333EA',
  hisui: '#C2410C',
  alola: '#0284C7',
  paldea: '#D97706',
  origin: '#1E3A5F',
  costume: '#E11D48',
  special: '#0F766E'
};

const EXPORT_ATTR_META = {
  shiny: { icon: '✨', bg: '#FFFBEB', border: '#B47B00' },
  'bg-location': { icon: '🗺️', bg: '#EFF6FF', border: '#2563EB' },
  'bg-special': { icon: '🎆', bg: '#FDF2F8', border: '#DB2777' },
  legendary: { icon: '🌟', bg: '#FEFCE8', border: '#CA8A04' },
  ub: { icon: '👾', bg: '#F3E8FF', border: '#7C3AED' },
  gmax: { icon: '👑', bg: '#FFF1F2', border: '#E11D48' },
  move: { icon: '⚔️', bg: '#F0FDFA', border: '#0F766E' }
};

export function renderExportStyleCardHtml(item, { pokedex, primaryLang = 'en', subLang = 'ja' } = {}) {
  if (!item || item.isOther || !Number(item.dex)) return '';
  const isShiny = Boolean(item.shiny);
  const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
  const names = item.name || (pokedex ? pokedex.getNames(item.dex) : null) || {};
  const pNameBase = names[primaryLang] || names.en || `#${item.dex}`;
  const pName = isUnown ? `${pNameBase} (${item.form})` : pNameBase;
  const sName = names[subLang] || names.en || '';
  const showSub = Boolean(subLang && subLang !== primaryLang && sName && sName !== pNameBase);

  const formP = resolveDisplayForm(item, primaryLang);
  const showFormPill = Boolean(formP && !isUnown);
  const _fk = String(item.form || '').toLowerCase();
  const formColor = EXPORT_FORM_COLORS[_fk]
    || (_fk.startsWith('pal_') ? EXPORT_FORM_COLORS.paldea : (_fk === 'therian' || _fk === 'incarnate') ? EXPORT_FORM_COLORS.origin : EXPORT_FORM_COLORS.special);

  const artUrl = resolveCustomImage(item) || getArtworkUrl(item.dex, item.shiny, { form: item.form, gmax: item.gmax, gender: item.gender });
  const bgUrl = resolveBgImage(item);

  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  const attrs = [];
  if (item.shiny) attrs.push('shiny');
  if (item.bg === 'location') attrs.push('bg-location');
  if (item.bg === 'special') attrs.push('bg-special');
  if (cls.legendary) attrs.push('legendary');
  if (cls.ub) attrs.push('ub');
  if (item.gmax) attrs.push('gmax');
  if (item.move) attrs.push('move');

  const attrsHtml = attrs
    .map((key) => {
      const m = EXPORT_ATTR_META[key];
      if (!m) return '';
      return `<span class="ezc-attr-ico" style="background:${m.bg};border-color:${m.border};">${m.icon}</span>`;
    })
    .join('');

  const noteText = String(item.note || '').trim();
  const bgLabelText = resolveBgLabel(item);
  const moveLabel = String(t('attrMove', primaryLang) || '').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').trim() || t('attrMove', primaryLang);
  const chipText = noteText || (item.move ? moveLabel : '');
  const ezcDexPill = renderDexPillHtml(item, 'ezc-dex-pill');

  return `
    <div class="export-zoom-card ${isShiny ? 'is-shiny' : ''} ${bgUrl ? 'has-bg' : ''}">
      ${bgUrl ? `<img class="ezc-bg-img" src="${escapeHtml(bgUrl)}" alt="" aria-hidden="true" decoding="async"><div class="ezc-bg-fade"></div>` : ''}
      <div class="ezc-inner">
        <div class="ezc-stage">
          <div class="ezc-attrs">${attrsHtml}</div>
          ${bgLabelText ? `<div class="ezc-top-right"><span class="ezc-bg-label">${escapeHtml(bgLabelText)}</span></div>` : ''}
          <img class="ezc-art" src="${escapeHtml(artUrl)}" alt="${escapeHtml(pName)}"
               onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});" decoding="async">
          ${isUnown ? `<span class="ezc-unown mono">${escapeHtml(item.form)}</span>` : ''}
          ${chipText ? `<span class="ezc-chip">${escapeHtml(chipText)}</span>` : ''}
        </div>
        ${showFormPill ? `<div class="ezc-form-row"><span class="ezc-form-pill" style="background:${formColor};">${escapeHtml(formP)}</span></div>` : ''}
        <div class="ezc-foot${ezcDexPill ? ' has-dex-pill' : ''}">
          ${ezcDexPill}
          <div class="ezc-name-p"><span class="ezc-name-text">${escapeHtml(pName)}</span>${renderGenderBadgeHtml(item)}</div>
          ${showSub ? `<div class="ezc-name-s">${escapeHtml(sName)}</div>` : ''}
        </div>
      </div>
    </div>
  `;
}
