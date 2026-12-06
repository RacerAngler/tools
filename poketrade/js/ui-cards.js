// ==========================================================================
// PokéTrade Board [PROTO] — Shared Pokémon Card & Detail Renderer (Phase K Unified)
// Single source of truth for attribute order, shiny frame, Unown badge,
// dual-language naming, Slim List Cards, and Detail Sheets.
// ==========================================================================

import { t, getFormLabel } from './i18n.js';
import { getSpecialFormLabel, getArtworkUrl } from './pokedex.js';

export const BASE_FORMS = ['normal', 'alola', 'galar', 'hisui', 'paldea', 'origin', 'costume'];

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function resolveDisplayForm(item, lang) {
  if (!item || !item.form || item.form === 'normal') return '';
  if (BASE_FORMS.includes(item.form)) {
    if (item.form === 'costume' && item.formLabel) return item.formLabel;
    return getFormLabel(item.form, lang);
  }
  const sp = getSpecialFormLabel(item.dex, item.form);
  if (sp) return sp;
  return item.formLabel || item.form;
}

// Unified attribute icon order across ALL screens:
// ✨ Shiny -> 🗺️/🎆 BG -> 🌟 Legendary -> 👾 UB -> 👑 G-Max -> ⚔️ Move -> 📝 Note
export function renderAttrIcons(item, pokedex, { showNoteIcon = true } = {}) {
  if (!item) return '';
  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  return [
    item.shiny ? `<span class="slim-ico slim-ico-shiny" title="Shiny">✨</span>` : '',
    item.bg === 'location' ? `<span class="slim-ico" title="Location BG">🗺️</span>` : '',
    item.bg === 'special' ? `<span class="slim-ico" title="Special BG">🎆</span>` : '',
    cls.legendary ? `<span class="slim-ico slim-ico-leg" title="Legendary">🌟</span>` : '',
    cls.ub ? `<span class="slim-ico slim-ico-ub" title="Ultra Beast">👾</span>` : '',
    item.gmax ? `<span class="slim-ico" title="Gigantamax">👑</span>` : '',
    item.move ? `<span class="slim-ico" title="Special Move">⚔️</span>` : '',
    showNoteIcon && item.note ? `<span class="slim-ico" title="Note">📝</span>` : ''
  ].join('');
}

// Unified full-text attribute pills in the exact same order
export function renderAttrPills(item, pokedex, lang, { pillClass = 'detail-pill' } = {}) {
  if (!item) return [];
  const cls = pokedex ? pokedex.getClassification(item.dex) : { legendary: false, ub: false };
  const pills = [];
  if (item.shiny) pills.push(`<span class="${pillClass} tag-shiny is-shiny">${escapeHtml(t('attrShiny', lang))}</span>`);
  if (item.bg === 'location') pills.push(`<span class="${pillClass}">${escapeHtml(t('attrBgLoc', lang))}</span>`);
  if (item.bg === 'special') pills.push(`<span class="${pillClass}">${escapeHtml(t('attrBgSp', lang))}</span>`);
  if (cls.legendary) pills.push(`<span class="${pillClass} tag-leg is-leg">${escapeHtml(t('filterLegendary', lang))}</span>`);
  if (cls.ub) pills.push(`<span class="${pillClass} tag-ub is-ub">${escapeHtml(t('filterUb', lang))}</span>`);
  if (item.gmax) pills.push(`<span class="${pillClass}">${escapeHtml(t('attrGmax', lang))}</span>`);
  if (item.move) pills.push(`<span class="${pillClass}">${escapeHtml(t('attrMove', lang))}</span>`);
  return pills;
}

// Unified 1-column Slim List Card used by Host Want/Offer, Trade Catalog, Guest, and Requests Detail
export function renderSlimCard(
  item,
  {
    pokedex,
    primaryLang,
    subLang,
    showSubName = true,
    showNoteIcon = true,
    isSelected = false,
    isZero = false,
    isPaused = false,
    extraClasses = '',
    bodyAttrs = '',
    extraBottomHtml = '',
    rightHtml = ''
  } = {}
) {
  const names = item.name || (pokedex ? pokedex.getNames(item.dex) : null) || {};
  const pName = names[primaryLang] || names.en || `#${item.dex}`;
  const sName = names[subLang] || names.en || '';
  const formP = resolveDisplayForm(item, primaryLang);
  const isUnown = Number(item.dex) === 201 && item.form && item.form !== 'normal';
  const formInline = isUnown ? ` (${item.form})` : formP ? ` · ${formP}` : '';
  const icons = renderAttrIcons(item, pokedex, { showNoteIcon });

  const classes = [
    'slim-card',
    item.shiny ? 'is-shiny-card' : '',
    isSelected ? 'is-selected' : '',
    isZero ? 'is-zero' : '',
    isPaused ? 'is-paused' : '',
    extraClasses
  ]
    .filter(Boolean)
    .join(' ');

  const bodyInner = `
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
        ${showSubName && subLang && subLang !== primaryLang && sName ? `<span class="slim-sub-name">${escapeHtml(sName)}</span>` : ''}
        ${icons ? `<span class="slim-icons">${icons}</span>` : ''}
        ${extraBottomHtml}
      </div>
    </div>
  `;

  const bodyEl = bodyAttrs
    ? `<button class="slim-body-btn" ${bodyAttrs} type="button">${bodyInner}</button>`
    : `<div class="slim-body-static">${bodyInner}</div>`;

  return `
    <article class="${classes}">
      ${bodyEl}
      ${rightHtml ? `<div class="slim-right">${rightHtml}</div>` : ''}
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
    artWrapClass: `catalog-detail-art-wrap ${item.shiny ? 'is-shiny' : ''}`,
    artHtml: `
      <img class="catalog-detail-art" src="${getArtworkUrl(item.dex, item.shiny)}" alt="${escapeHtml(pName)}"
           onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
      <span class="sprite-fallback mono" hidden>#${item.dex}</span>
      ${isUnown ? `<span class="unown-badge unown-badge-lg mono">${escapeHtml(item.form)}</span>` : ''}
    `,
    namePrimary: `${pName}${isUnown ? ` (${item.form})` : ''}`,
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
    animRole = ''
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
  const artUrl = getArtworkUrl(item.dex, item.shiny);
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

  return `
    <article class="confirmed-card ${variantClass} ${item.shiny ? 'is-shiny-card' : ''} ${confirmed ? 'is-agreed' : ''} ${animClass}" data-confirmed-side="${escapeHtml(side)}">
      <div class="cc-top">
        <div class="cc-owner-wrap">
          <span class="cc-owner-p">${escapeHtml(ownerPrimary)}</span>
          ${ownerSubHtml}
        </div>
        <div class="cc-top-right">
          <span class="mono cc-dex">#${String(item.dex).padStart(4, '0')}</span>
          ${statusBadge}
        </div>
      </div>
      <div class="cc-body-row">
        <div class="cc-art-wrap ${item.shiny ? 'is-shiny' : ''}">
          <img class="cc-art" src="${artUrl}" alt="${escapeHtml(pName)}"
               onerror="window.__pokeImgFallback(this, ${Number(item.dex) || 0});">
          <span class="sprite-fallback mono" hidden>#${item.dex}</span>
          ${isUnown ? `<span class="${unownClass}">${escapeHtml(item.form)}</span>` : ''}
        </div>
        <div class="cc-detail-col">
          <div class="cc-name-row">
            <span class="cc-name-p">${escapeHtml(pName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>
            ${subLang && subLang !== primaryLang ? `<span class="cc-name-s">${escapeHtml(sName)}${isUnown ? ` (${escapeHtml(item.form)})` : ''}</span>` : ''}
          </div>
          <div class="cc-pills">
            ${pills.length ? pills.join('') : `<span class="cc-no-attrs">${escapeHtml(t('catalogDetailNoAttrs', primaryLang))}</span>`}
          </div>
          ${metaBits.length ? `<div class="cc-meta-line">${metaBits.join('')}</div>` : ''}
        </div>
      </div>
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
  celebrate = false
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
    animRole: celebrate ? 'top' : ''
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
    animRole: celebrate ? 'bottom' : ''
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
