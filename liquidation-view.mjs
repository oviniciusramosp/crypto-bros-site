import {
  buildPortfolio, contractSymbol, crossTrigger, DEFAULT_MAINTENANCE_PERCENT, isolatedTrigger,
  portfolioTopUp, readDecimal, readPosition, SAFETY_PRICE_FACTOR, scenarioTriggers, simulatePortfolio, sizeField, SIZE_FIELDS,
} from './liquidation.mjs?v=5';
import { ICON_COLUMNS, ICON_SYMBOLS } from './assets/tickers/liquidation-icon-sheet.mjs?v=1';

const ICON_SIZE = 32;
const ICON_SHEET_URL = new URL('./assets/tickers/liquidation-icon-sheet.webp?v=1', import.meta.url).href;
const ICON_INDEX = new Map(ICON_SYMBOLS.map((symbol, index) => [symbol, index]));

const DETAILS_CHEVRON = `<svg class="liq-position__chevron" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none">
  <path d="m5 8 5 5 5-5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
const UNIFORM_MIN = -100;
const UNIFORM_MAX = 300;
const UNIFORM_DECIMAL_PLACES = 2;
const UNIFORM_MARKS = [-100, -75, -50, -25, 0, 25, 50, 100, 150, 200, 250, 300];
const UNIFORM_LABELS = new Set([-100, 0, 100, 200, 300]);
const TOP_UP_MARKS = [...UNIFORM_MARKS, -10, -5, 5, 10];
const uniformProgress = (value) => (value - UNIFORM_MIN) / (UNIFORM_MAX - UNIFORM_MIN) * 100;
const clampUniform = (value) => Math.min(UNIFORM_MAX, Math.max(UNIFORM_MIN, value));
const SIZE_OPTIONS = [['mark', 'sizeAtMark'], ['coins', 'sizeCoins'], ['entry', 'sizeAtEntry']];
const POSITION_FIELDS = ['symbol', 'side', 'mode', 'margin', 'entry', ...Object.values(SIZE_FIELDS), 'pnl', 'rate'];
const hasPositionInputs = (position) => ['symbol', 'margin', 'entry', sizeField(position), 'pnl', 'markInput', 'rate']
  .some((key) => position[key].trim());
const emptyPosition = () => ({
  symbol: '', side: 'long', mode: 'cross', margin: '', entry: '', sizeMode: 'mark', quantity: '',
  markSize: '', entrySize: '', pnl: '', markInput: '', quotedAt: null, rate: '',
});

function openDraft(key, accountId) {
  const scopedKey = key + ':' + (accountId ?? 'guest');
  const store = (draft) => {
    const serialized = JSON.stringify(draft);
    try {
      localStorage.setItem(scopedKey, serialized);
      try { sessionStorage.removeItem(scopedKey); } catch { /* Storage is optional. */ }
      return;
    } catch { /* Fall back to the current tab when local storage is unavailable. */ }
    try { sessionStorage.setItem(scopedKey, serialized); } catch { /* Storage is optional. */ }
  };
  let saved;
  let draft;
  try { saved = sessionStorage.getItem(scopedKey); } catch { /* Storage is optional. */ }
  if (!saved) {
    try { saved = localStorage.getItem(scopedKey); } catch { /* Storage is optional. */ }
  }
  try {
    const legacy = accountId && !saved ? sessionStorage.getItem(key) : null;
    draft = JSON.parse(saved || legacy || 'null');
    if (legacy && draft && Array.isArray(draft.positions)) {
      store(draft);
      sessionStorage.removeItem(key);
    }
  } catch { /* A corrupt or unavailable draft leaves the form empty. */ }
  if (draft && Array.isArray(draft.positions)) {
    draft.positions = draft.positions.map((position) => ({ ...emptyPosition(), sizeMode: 'coins', ...position }));
  } else {
    draft = { equity: '', positions: [emptyPosition()], scenario: 'uniform', uniform: '', moves: {} };
  }
  draft.customUnit = draft.customUnit === 'price' ? 'price' : 'percent';
  draft.prices ??= {};
  return { draft, store: () => store(draft) };
}

export function mountLiquidation(root, escape, { draftKey, accountId, getQuote }) {
  const { draft, store } = openDraft(draftKey, accountId);
  const events = new AbortController();
  const expanded = new Set(draft.positions.slice(0, 1));
  let iconsReady = false;
  let removed = null;
  let positionToRemove;
  let lang;
  let t;
  let number;
  let priceNumber;
  let percentNumber;
  let rateNumber;
  let uniformNumber;
  let uniformPercentNumber;
  let quoteNumber;
  let quoteTime;
  let draggingSlider = false;
  let uniformBeforeEdit;
  let uniformTarget = null;
  let currentMarks = new Map();
  const find = (id) => root.querySelector('#liq-' + id);
  const usdt = (value) => number.format(value) + ' USDT';
  const markPrice = (value) => priceNumber.format(value) + ' USDT';
  const percent = (value) => percentNumber.format(value === 0 ? 0 : value);
  const label = (key) => escape(t(key));
  const syntheticPosition = (index) => t('positionName', { number: index + 1 });
  const pnlTone = (value) => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
  const title = (p, i) => contractSymbol(p.symbol) ? contractSymbol(p.symbol) + '/USDT' : syntheticPosition(i);
  function info(id, name, hint) {
    return `<details class="liq-info">
      <summary aria-label="${escape(t('fieldInfo', { field: name }))}">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.25">
          <circle cx="8" cy="8" r="6.25"/><path d="M8 7.5v3.5m0-6h.01" stroke-linecap="round"/>
        </svg>
      </summary>
      <p class="liq-info__text" id="liq-${id}-hint">${escape(hint)}</p>
    </details>`;
  }

  function field(id, key, value, { unit = '', placeholder = '', inputmode = 'decimal', select, description, hint, text } = {}) {
    const name = text || t(key);
    const describedBy = [hint ? 'liq-' + id + '-hint' : description, 'liq-' + id + '-error'].filter(Boolean).join(' ');
    const attrs = `id="liq-${id}" aria-describedby="${describedBy}"`;
    const control = select
      ? `<div class="liq-select-wrap">
          <select ${attrs} class="liq-select">${select.map(([val, text]) =>
            `<option value="${val}"${val === value ? ' selected' : ''}>${label(text)}</option>`).join('')}</select>
          <svg class="liq-select-chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none">
            <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>`
      : `<div class="calc-field__row liq-input">
          <input ${attrs} class="calc-field__input" inputmode="${inputmode}" autocomplete="off" spellcheck="false"
            maxlength="32" value="${escape(value)}" placeholder="${escape(placeholder)}">
          ${unit ? `<span class="calc-field__suffix" aria-hidden="true">${escape(unit)}</span>` : ''}
        </div>`;
    return `<div class="liq-field">
      <div class="liq-field-label">
        <label class="calc-field__label" for="liq-${id}">${escape(name)}${unit ? `<span class="liq-sr-only"> (${escape(unit)})</span>` : ''}</label>
        ${hint ? info(id, name, hint) : ''}
      </div>
      ${control}<span class="liq-error" id="liq-${id}-error" hidden></span>
    </div>`;
  }

  function metric(key, value, { main = false, danger = false, tone = '', text } = {}) {
    return `<div class="liq-metric${main ? ' liq-metric--main' : ''}${danger ? ' liq-metric--danger' : ''}">
      <dt>${text ? escape(text) : label(key)}</dt><dd${tone ? ` data-pnl-tone="${tone}"` : ''}>${escape(value)}</dd></div>`;
  }

  function showError(id, key) {
    const input = find(id);
    const error = find(id + '-error');
    if (!input || !error) return;
    const show = Boolean(key && input.value.trim());
    if (show) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    error.hidden = !show;
    error.textContent = show ? t(key) : '';
  }

  function triggerText(result, price) {
    if (!result) return '–';
    if (result.status === 'now') return t('atLimitNow');
    if (result.status === 'none') return t('noEstimate');
    return markPrice(price * (1 + result.move)) + ' (' + percent(result.move) + ')';
  }

  function renderSize(position, i) {
    const key = sizeField(position);
    const coins = key === SIZE_FIELDS.coins;
    return field('position-' + i + '-' + key, coins ? 'quantity' : 'notional', position[key], {
      unit: coins ? '' : 'USDT', placeholder: coins ? (lang === 'pt' ? '0,25' : '0.25') : '1000',
    });
  }

  function refreshQuotes() {
    if (!lang) return;
    draft.positions.forEach((p, i) => {
      const quote = p.pnl.trim() ? null : getQuote(contractSymbol(p.symbol));
      const button = find('site-quote-' + i);
      const caption = find('site-quote-' + i + '-caption');
      const usingReference = !p.pnl.trim() && readDecimal(p.markInput) > 0;
      button.hidden = !quote;
      caption.hidden = !quote && !usingReference;
      if (usingReference) {
        caption.textContent = p.quotedAt ? t('quoteApplied', { time: quoteTime.format(p.quotedAt) }) : t('savedMarkApplied');
      } else if (quote) {
        caption.textContent = t('quoteReady', { price: priceNumber.format(quote.price) + ' USD' });
      }
    });
  }

  function refreshCoinIcon(index, symbol) {
    const badge = find('position-' + index + '-icon');
    const cell = iconsReady ? ICON_INDEX.get(symbol) : undefined;
    const hasIcon = cell !== undefined;
    if (badge.dataset.symbol === symbol && badge.classList.contains('liq-coin--image') === hasIcon) return;
    badge.dataset.symbol = symbol;
    badge.hidden = !symbol;
    badge.textContent = hasIcon ? '' : symbol[0] || '';
    badge.classList.toggle('liq-coin--image', hasIcon);
    badge.style.backgroundPosition = hasIcon
      ? `${-(cell % ICON_COLUMNS) * ICON_SIZE}px ${-Math.floor(cell / ICON_COLUMNS) * ICON_SIZE}px`
      : '';
  }

  // Every calculator loads the same asset. Tickers and portfolio inputs stay local.
  const iconSheet = new Image();
  const iconRows = Math.ceil(ICON_SYMBOLS.length / ICON_COLUMNS);
  root.style.setProperty('--liq-icon-sheet', `url("${ICON_SHEET_URL}")`);
  root.style.setProperty('--liq-icon-sheet-size', `${ICON_COLUMNS * ICON_SIZE}px ${iconRows * ICON_SIZE}px`);
  iconSheet.addEventListener('load', () => {
    iconsReady = true;
    if (lang) draft.positions.forEach((position, index) => refreshCoinIcon(index, contractSymbol(position.symbol)));
  }, { once: true, signal: events.signal });
  iconSheet.src = ICON_SHEET_URL;

  function expandableHeading(key) {
    return `<summary class="liq-expandable__summary"><span>${label(key)}</span>${DETAILS_CHEVRON}</summary>`;
  }

  function renderPosition(position, i) {
    const id = (key) => 'position-' + i + '-' + key;
    return `<div class="liq-position-row">
    <details class="calc-card liq-card liq-position" data-position="${i}"${expanded.has(position) ? ' open' : ''}>
      <summary class="liq-position__summary">
        <span class="liq-position__identity">
          <span class="liq-coin" id="liq-position-${i}-icon" aria-hidden="true" hidden></span>
          <span class="liq-position__summary-text">
            <span class="liq-position__title" id="liq-position-${i}-title">${escape(title(position, i))}</span>
            <span class="liq-position__meta-wrap"><span class="liq-position__meta" id="liq-position-${i}-meta"></span></span>
          </span>
        </span>
        <span class="liq-position__pnl" id="liq-position-${i}-pnl-preview" hidden></span>
        ${DETAILS_CHEVRON}
      </summary>
      <div class="liq-fields">
        ${field(id('symbol'), 'contract', position.symbol, { placeholder: 'BTC/USDT', inputmode: 'text' })}
        ${field(id('side'), 'side', position.side, { select: [['long', 'long'], ['short', 'short']] })}
        ${field(id('mode'), 'mode', position.mode, { select: [['cross', 'cross'], ['isolated', 'isolated']] })}
        ${field(id('margin'), position.mode === 'isolated' ? 'isolatedMargin' : 'margin', position.margin, { unit: 'USDT', placeholder: '200' })}
        ${field(id('sizeMode'), 'sizeMode', position.sizeMode, { select: SIZE_OPTIONS, hint: t('sizeHelp') })}
        <div id="liq-position-${i}-size">${renderSize(position, i)}</div>
        ${field(id('entry'), 'entry', position.entry, { unit: 'USDT', placeholder: '2000' })}
        ${field(id('rate'), 'rate', position.rate, { unit: '%', placeholder: rateNumber.format(DEFAULT_MAINTENANCE_PERCENT), hint: t('rateHelp', { rate: rateNumber.format(DEFAULT_MAINTENANCE_PERCENT) }) })}
        ${field(id('pnl'), 'pnl', position.pnl, { unit: 'USDT', inputmode: 'text', hint: t('pnlHelp') })}
        <div class="liq-quote">
          <p class="liq-help" id="liq-site-quote-${i}-caption" hidden></p>
          <button class="liq-action" id="liq-site-quote-${i}" type="button" data-quote="${i}"
            aria-describedby="liq-site-quote-${i}-caption" hidden>${label('useQuote')}</button>
        </div>
      </div>
      <dl class="liq-metrics liq-position__metrics" id="liq-position-${i}-result"></dl>
    </details>
    <button class="liq-action liq-action--remove" type="button" data-remove="${i}" aria-haspopup="dialog">
      ${label('remove')}
    </button>
    </div>`;
  }

  function renderPnlPreview(index, pnl, margin, estimated) {
    const preview = find('position-' + index + '-pnl-preview');
    preview.hidden = pnl === null;
    if (preview.hidden) return;
    const returnOnMargin = margin > 0 ? pnl / margin : null;
    preview.dataset.pnlTone = pnlTone(pnl);
    preview.innerHTML = `
      <span class="liq-sr-only">${label(estimated ? 'estimatedPnl' : 'pnl')}</span>
      <span class="liq-position__pnl-value">${escape(usdt(pnl))}</span>
      <span class="liq-position__pnl-percent">
        <span class="liq-sr-only">${label('pnlOnMargin')}</span>
        ${Number.isFinite(returnOnMargin) ? escape(percent(returnOnMargin)) : '–'}
      </span>`;
  }

  function renderPositions() {
    find('positions').innerHTML = draft.positions.map(renderPosition).join('');
    find('undo').hidden = !removed;
    find('removed').textContent = removed ? t('removed') : '';
  }

  function renderUniformSlider() {
    return `<div class="liq-range-heading">
      <div>
        <label class="calc-field__label" for="liq-uniform-slider">${label('uniformMove')}</label>
        <span class="liq-range-reference" id="liq-uniform-reference">${label('uniformReference')}</span>
      </div>
      <label class="liq-range-value">
        <span class="liq-sr-only">${label('exactMove')}</span>
        <input id="liq-uniform" value="${escape(draft.uniform)}" inputmode="text" maxlength="24"
          autocomplete="off" placeholder="0" aria-describedby="liq-uniform-reference liq-uniform-error">
        <span aria-hidden="true">%</span>
      </label>
    </div>
    <div class="liq-range-wrap">
      <input class="liq-range" id="liq-uniform-slider" type="range" min="${UNIFORM_MIN}" max="${UNIFORM_MAX}"
        step="any" value="0" style="--neutral:${uniformProgress(0)}%" aria-describedby="liq-uniform-reference liq-range-marker-description">
      <div class="liq-range-marker-track" id="liq-range-marker-track" aria-hidden="true" hidden>
        <span class="liq-range-marker-line"></span>
      </div>
    </div>
    <span class="liq-sr-only" id="liq-range-marker-description"></span>
    <div class="liq-range-ticks" aria-hidden="true">${UNIFORM_MARKS.map((mark) =>
      `<span style="--at:${uniformProgress(mark)}%">${UNIFORM_LABELS.has(mark) ? escape(percent(mark / 100)) : ''}</span>`).join('')}
    </div>
    <span class="liq-error" id="liq-uniform-error" hidden></span>
    <p id="liq-scenario-action-note" class="liq-help" role="status" hidden></p>`;
  }

  function readUniform(value) {
    const parsed = readDecimal(value.replace(/\s*%\s*$/, ''));
    return parsed === null ? null : readDecimal(uniformNumber.format(parsed));
  }

  function syncUniformSlider() {
    const slider = find('uniform-slider');
    const value = clampUniform(readUniform(draft.uniform) ?? 0);
    slider.value = String(value);
    slider.setAttribute('aria-valuetext', percent(value / 100));
  }

  function setUniform(value) {
    draft.uniform = uniformNumber.format(value);
    find('uniform').value = draft.uniform;
  }

  function editUniform(value) {
    setUniform(value);
    store();
    refresh();
  }

  function updateUniformLimit(portfolio, autoApply) {
    const track = find('range-marker-track');
    const description = find('range-marker-description');
    const note = find('scenario-action-note');
    uniformTarget = null;
    track.hidden = true;
    description.textContent = '';
    note.hidden = true;
    if (!portfolio) return;

    const { cross, isolated } = scenarioTriggers(portfolio);
    const moves = [cross, ...isolated].flatMap((result) => result?.move == null ? [] : [result.move]);
    const first = moves.sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    const target = first === undefined ? null : first * 100;
    if (target === null || target < UNIFORM_MIN || target > UNIFORM_MAX) {
      note.textContent = target === null ? t('noUniformTrigger')
        : t('thresholdOutsideSlider', { value: uniformPercentNumber.format(first) });
      note.hidden = false;
      return;
    }

    // Round towards a breached threshold at the slider's displayed precision.
    const scale = 10 ** UNIFORM_DECIMAL_PLACES;
    uniformTarget = clampUniform(Math.sign(target) * Math.ceil(Math.abs(target) * scale) / scale);
    const value = uniformPercentNumber.format(uniformTarget / 100);
    description.textContent = t('liquidationMarkerDescription', { value });
    track.style.setProperty('--liq-marker-x', uniformProgress(uniformTarget) + '%');
    track.hidden = false;
    if (autoApply) setUniform(uniformTarget);
  }

  function renderScenarioFields() {
    syncUniformSlider();
    const custom = draft.scenario === 'custom';
    const price = draft.customUnit === 'price';
    find('uniform-fields').hidden = custom;
    find('custom-inputs').hidden = !custom;
    const symbols = Array.from(new Set(draft.positions.map((p) => contractSymbol(p.symbol)).filter(Boolean)));
    const keys = draft.customUnit + ':' + symbols.join(' ');
    const container = find('custom-fields');
    if (container.dataset.symbols !== keys) {
      container.dataset.symbols = keys;
      const values = price ? draft.prices : draft.moves;
      container.innerHTML = symbols.length
        ? symbols.map((symbol) => field('move-' + symbol, null, values[symbol] || '', {
            text: symbol + '/USDT', unit: price ? 'USDT' : '%',
            inputmode: price ? 'decimal' : 'text', description: price ? 'liq-price-input-help' : 'liq-scenario-hint',
          })).join('')
        : `<p class="liq-muted">${label('addContracts')}</p>`;
    }
    for (const symbol of symbols) {
      const mark = price ? currentMarks.get(symbol) : undefined;
      find('move-' + symbol).placeholder = mark === undefined ? (price ? '' : '0') : quoteNumber.format(mark);
    }
  }

  function scenarioToggle(name, selected, legend, options) {
    return `<fieldset class="liq-switch">
      <legend class="liq-sr-only">${label(legend)}</legend>
      ${options.map(([value, key]) =>
        `<label><input type="radio" name="${name}" value="${value}"${selected === value ? ' checked' : ''}><span>${label(key)}</span></label>`).join('')}
    </fieldset>`;
  }

  function setCustomUnit(unit) {
    if (draft.customUnit === unit) return;
    const toPrice = unit === 'price';
    const source = toPrice ? draft.moves : draft.prices;
    const target = toPrice ? draft.prices : draft.moves;
    for (const [symbol, mark] of currentMarks) {
      const raw = source[symbol]?.trim();
      if (!raw) {
        delete target[symbol];
        continue;
      }
      const value = readDecimal(raw);
      if (value === null || value < (toPrice ? -100 : 0)) continue;
      const converted = toPrice ? mark * (1 + value / 100) : (value / mark - 1) * 100;
      target[symbol] = quoteNumber.format(converted);
    }
    draft.customUnit = unit;
  }

  function renderThresholds(portfolio, alongMoves, { cross, isolated }) {
    const firstIsolated = isolated.filter((position) => position.move !== null)
      .sort((a, b) => a.move - b.move)[0];
    const rows = [];
    if (cross) rows.push(['cross', cross]);
    if (isolated.length) rows.push(['firstIsolatedLimit', firstIsolated]);

    const symbols = new Set([...portfolio.crossed, ...portfolio.isolated].map((p) => p.symbol));
    function thresholdRow(key, trigger) {
      const name = trigger?.position?.symbol;
      let value = t('noScenarioLimit');
      if (trigger?.status === 'now') value = t('atLimitNow');
      if (trigger?.status === 'estimate') {
        value = t('scenarioScale', { scale: rateNumber.format(trigger.move * 100) + '%' });
      }
      if (name) value += ' · ' + name + '/USDT';
      const row = metric(key, value, { danger: trigger?.status === 'now' });
      if (trigger?.status !== 'estimate') return row;
      const thresholds = Array.from(symbols).filter((symbol) => alongMoves(symbol) !== 0)
        .map((symbol) => symbol + '/USDT ' + percent(alongMoves(symbol) * trigger.move));
      return row + `<div class="liq-threshold-moves"><dt class="liq-sr-only">${label('scenarioAtLimit')}</dt>
        <dd>${thresholds.map((value) => `<span>${escape(value)}</span>`).join(' ')}</dd></div>`;
    }

    return `<h4 id="liq-scenario-threshold-title">${label('scenarioThreshold')}</h4><dl class="liq-metrics">${rows.map(([key, result]) => thresholdRow(key, result)).join('')}</dl>`;
  }

  function refreshTopUp(portfolio, movement, uniform) {
    const panel = find('top-up');
    const amount = find('top-up-amount');
    const body = find('top-up-body');
    panel.hidden = !portfolio;
    if (!portfolio) return;
    const selected = portfolioTopUp(portfolio, movement);
    amount.textContent = selected ? usdt(selected.total) : '–';
    if (!panel.open) return;
    if (!selected) {
      body.innerHTML = `<p class="liq-help">${label('topUpUnavailable')}</p>`;
      return;
    }

    const active = uniform ? movement('') : 1;
    const levels = uniform
      ? [...new Set([...TOP_UP_MARKS.map((mark) => mark / 100), active])].sort((a, b) => a - b)
      : [0, .25, .5, .75, 1];
    const singleAsset = currentMarks.size === 1 ? currentMarks.entries().next().value : null;
    const mixed = portfolio.crossed.length > 0 && portfolio.isolated.length > 0;
    const bands = levels.map((level) => {
      const isSelected = level === active;
      const shock = (symbol) => uniform ? level : movement(symbol) * level;
      const result = isSelected ? selected : portfolioTopUp(portfolio, shock);
      const caption = uniform ? uniformPercentNumber.format(level) : rateNumber.format(level * 100) + '%';
      const price = singleAsset ? singleAsset[1] * (1 + shock(singleAsset[0])) : null;
      const priceRange = price === null ? '' : t('topUpPriceRange', {
        from: priceNumber.format(price),
        to: markPrice(price * SAFETY_PRICE_FACTOR),
      });
      const split = mixed && result?.total > 0
        ? t('topUpSplit', { cross: number.format(result.cross), isolated: number.format(result.total - result.cross) })
        : '';
      return `<div class="liq-metric liq-top-up-band"${isSelected ? ' aria-current="true"' : ''}>
        <dt>${escape(caption)}${priceRange ? `<small>${escape(priceRange)}</small>` : ''}</dt>
        <dd>${result ? escape(usdt(result.total)) : '–'}${split ? `<small>${escape(split)}</small>` : ''}</dd>
      </div>`;
    }).join('');
    const allocations = (selected.cross > 0 ? metric('crossMarginTopUp', usdt(selected.cross)) : '') +
      selected.isolated.filter(({ amount }) => amount > 0).map(({ position, amount }) =>
        metric(null, usdt(amount), {
          text: t('isolated') + ' · ' + position.symbol + '/USDT · ' + t(position.direction > 0 ? 'long' : 'short'),
        })).join('');
    body.innerHTML = `
      ${selected.atLimitNow ? `<p class="liq-help liq-top-up-at-limit">${label('topUpAtLimit')}</p>` : ''}
      ${allocations ? `<h4>${label('topUpAllocation')}</h4><dl class="liq-metrics">${allocations}</dl>` : ''}
      <p class="liq-help">${label('topUpSafetyHelp')} ${label(uniform ? 'topUpUniformHelp' : 'topUpTokenHelp')}</p>
      <dl class="liq-metrics liq-top-up-bands">${bands}</dl>
      <p class="liq-help">${label('topUpScope')}</p>
      ${portfolio.isolated.length ? `<p class="liq-help">${label('topUpIsolatedHelp')}</p>` : ''}`;
  }

  function refreshScenario(portfolio) {
    const uniform = draft.scenario === 'uniform';
    const price = !uniform && draft.customUnit === 'price';
    const activeInputs = uniform ? [find('uniform')] : Array.from(find('custom-fields').querySelectorAll('input'));
    const moves = new Map();
    let valid = true;
    for (const input of activeInputs) {
      const symbol = uniform ? '' : input.id.slice('liq-move-'.length);
      const raw = input.value.trim();
      const value = !raw ? 0 : uniform ? readUniform(raw) : readDecimal(raw);
      const usable = value !== null && value >= (price ? 0 : UNIFORM_MIN) && (!uniform || value <= UNIFORM_MAX);
      showError(input.id.slice(4), usable ? '' : price ? 'nonnegativeError' : uniform ? 'moveRangeError' : 'moveError');
      if (!usable) {
        valid = false;
        continue;
      }
      const mark = currentMarks.get(symbol);
      moves.set(symbol, price ? (raw && mark !== undefined ? value / mark - 1 : 0) : value / 100);
    }
    const output = find('scenario-result');
    const details = find('scenario-details');
    const detailsBody = find('scenario-details-body');
    const prices = find('scenario-prices');
    const pricesBody = find('scenario-prices-body');
    const status = find('scenario-status');
    const statusText = find('scenario-status-text');
    const statusIcon = find('scenario-status-icon');
    const thresholds = find('scenario-thresholds');
    const movement = (symbol) => moves.get(uniform ? '' : symbol) ?? 0;
    const triggers = !uniform && portfolio && valid ? scenarioTriggers(portfolio, movement) : null;
    thresholds.hidden = !triggers;
    thresholds.innerHTML = triggers ? renderThresholds(portfolio, movement, triggers) : '';

    output.innerHTML = '';
    details.hidden = !portfolio || !valid;
    prices.hidden = details.hidden;
    refreshTopUp(valid ? portfolio : null, movement, uniform);
    status.className = 'liq-status liq-muted';
    statusIcon.setAttribute('hidden', '');
    if (!portfolio || !valid) {
      statusText.textContent = t(valid ? 'needPortfolio' : 'fixMoves');
      return;
    }
    const result = simulatePortfolio(portfolio, movement);
    const { cross, isolated } = result;
    const pnlChange = (cross?.pnlChange ?? 0) + isolated.reduce((sum, p) => sum + p.pnlChange, 0);
    const isolatedHits = isolated.filter((p) => p.breached);
    const breached = cross?.breached || isolatedHits.length > 0;
    status.classList.toggle('liq-status--danger', breached);
    statusIcon.toggleAttribute('hidden', !breached);
    statusText.textContent = t(cross?.breached ? 'crossBreached' : breached ? 'isolatedBreached' : 'belowLimit');
    output.innerHTML = `<dl class="liq-metrics">
      ${metric('projectedEquity', usdt(readDecimal(draft.equity) + pnlChange), { main: true })}
    </dl>`;
    pricesBody.innerHTML = Array.from(currentMarks, ([symbol, mark]) =>
      metric(null, markPrice(mark * (1 + movement(symbol))), { text: symbol + '/USDT' })).join('');
    detailsBody.innerHTML = `<dl class="liq-metrics">
      ${metric('pnlChange', usdt(pnlChange))}
      ${cross ? metric('crossEquity', usdt(cross.equity)) + metric('crossMaintenance', usdt(cross.maintenance)) +
        metric('crossBuffer', usdt(cross.gap), { danger: cross.breached }) : ''}
    </dl>
    ${isolatedHits.length ? `<ul class="liq-hit-list">${isolatedHits.map(({ position: p }) =>
      `<li>${escape(p.symbol + '/USDT · ' + t(p.direction > 0 ? 'long' : 'short'))}</li>`).join('')}</ul>` : ''}`;
  }

  function refresh(autoApply = false) {
    const equity = readDecimal(draft.equity);
    showError('equity', equity === null ? 'numberError' : '');
    const rows = draft.positions.map((p, id) => readPosition({ ...p, id }));
    const positions = rows.flatMap((row) => row.position ? [row.position] : []);
    const complete = positions.length > 0 &&
      rows.every(({ position }, i) => position || !hasPositionInputs(draft.positions[i]));
    const portfolio = equity !== null && complete ? buildPortfolio(equity, positions) : null;
    const aligned = portfolio ? [...portfolio.crossed, ...portfolio.isolated] : [];
    currentMarks = new Map(aligned.map((p) => [p.symbol, p.mark]));
    rows.forEach(({ errors, position }, i) => {
      const raw = draft.positions[i];
      const heading = title(raw, i);
      find('position-' + i + '-title').textContent = heading;
      refreshCoinIcon(i, contractSymbol(raw.symbol));
      const marginLabel = root.querySelector(`label[for="liq-position-${i}-margin"]`);
      marginLabel.firstChild.textContent = t(raw.mode === 'isolated' ? 'isolatedMargin' : 'margin');
      root.querySelector(`[data-remove="${i}"]`).setAttribute('aria-label', t('removeNamed', { name: heading }));
      POSITION_FIELDS.forEach((key) => showError('position-' + i + '-' + key, errors[key]));
      if (position) position = aligned.find((p) => p.id === i) || position;
      const pnlInput = find('position-' + i + '-pnl');
      const estimated = position?.estimatedPnl;
      pnlInput.labels[0].firstChild.textContent = t(estimated ? 'estimatedPnl' : 'pnl');
      pnlInput.placeholder = estimated ? quoteNumber.format(position.pnl) : '';
      const pnl = estimated ? position.pnl : readDecimal(raw.pnl);
      pnlInput.dataset.pnlTone = pnlTone(pnl);
      renderPnlPreview(i, pnl, readDecimal(raw.margin), estimated);
      const liquidation = position?.isolated ? isolatedTrigger(position)
        : position && portfolio ? crossTrigger(portfolio, position.symbol) : null;
      const meta = t(raw.side === 'short' ? 'short' : 'long') + ' · ' + t(raw.mode === 'isolated' ? 'isolated' : 'cross');
      let summary = meta;
      if (!position && hasPositionInputs(raw)) summary += ' · ' + t('incompletePosition');
      if (liquidation?.status === 'now') summary += ' · ' + t('atLimitNow');
      if (liquidation?.status === 'estimate') {
        summary += ' · ' + t('positionLimit', { value: triggerText(liquidation, position.mark) });
      }
      find('position-' + i + '-meta').textContent = summary;
      find('position-' + i + '-result').innerHTML =
        metric('mark', position ? markPrice(position.mark) : '–') +
        metric('liquidationPrice', triggerText(liquidation, position?.mark), {
          danger: liquidation?.status === 'now',
        });
    });

    find('summary').innerHTML =
      metric('walletBalance', portfolio ? usdt(portfolio.balance) : '–', { main: true }) +
      metric('totalPnl', portfolio ? usdt(portfolio.unrealized) : '–', { tone: pnlTone(portfolio?.unrealized) });
    updateUniformLimit(portfolio, autoApply);
    renderScenarioFields();
    refreshScenario(portfolio);
    refreshQuotes();
  }

  root.addEventListener('input', (event) => {
    const input = event.target;
    let portfolioChanged = false;
    if (input.id === 'liq-equity') {
      draft.equity = input.value;
      portfolioChanged = true;
    }
    else if (input.id === 'liq-uniform-slider') {
      const pointerValue = Number(input.value);
      let value = Math.round(pointerValue);
      if (draggingSlider) {
        const snapDistance = (UNIFORM_MAX - UNIFORM_MIN) * .02;
        let closest = uniformTarget ?? UNIFORM_MARKS[0];
        for (const mark of UNIFORM_MARKS) {
          if (Math.abs(mark - pointerValue) < Math.abs(closest - pointerValue)) closest = mark;
        }
        if (Math.abs(closest - pointerValue) <= snapDistance) value = closest;
      }
      editUniform(value);
      return;
    } else if (input.id === 'liq-uniform') draft.uniform = input.value;
    else if (input.id.startsWith('liq-move-')) {
      const values = draft.customUnit === 'price' ? draft.prices : draft.moves;
      values[input.id.slice('liq-move-'.length)] = input.value;
    }
    else {
      const positionField = /^liq-position-(\d+)-(\w+)$/.exec(input.id);
      if (!positionField) return;
      const [, index, key] = positionField;
      const position = draft.positions[Number(index)];
      if (key === 'pnl' || (key === 'symbol' && contractSymbol(position.symbol) !== contractSymbol(input.value))) {
        position.markInput = '';
        position.quotedAt = null;
      }
      position[key] = input.value;
      if (key === 'sizeMode') find('position-' + index + '-size').innerHTML = renderSize(position, index);
      portfolioChanged = true;
    }
    refresh(portfolioChanged);
    store();
  }, { signal: events.signal });

  root.addEventListener('pointerdown', (event) => {
    draggingSlider = event.target.id === 'liq-uniform-slider';
  }, { signal: events.signal });
  for (const eventName of ['pointerup', 'pointercancel']) {
    window.addEventListener(eventName, () => { draggingSlider = false; }, { signal: events.signal });
  }
  root.addEventListener('focusin', (event) => {
    if (event.target.id !== 'liq-uniform') return;
    uniformBeforeEdit = Number(find('uniform-slider').value);
    event.target.select();
  }, { signal: events.signal });
  root.addEventListener('focusout', (event) => {
    if (event.target.id !== 'liq-uniform') return;
    const value = event.target.value.trim() ? readUniform(event.target.value) : 0;
    editUniform(clampUniform(value ?? uniformBeforeEdit ?? 0));
  }, { signal: events.signal });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && find('remove-dialog')?.open) {
      event.stopPropagation();
      return;
    }
    if (event.target.id === 'liq-uniform' && ['Enter', 'Escape'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') editUniform(uniformBeforeEdit ?? 0);
      event.target.blur();
    } else if (event.key === 'Escape') {
      const open = root.querySelector('.liq-info[open]');
      if (open) {
        event.stopPropagation();
        open.open = false;
        open.querySelector('summary').focus();
      }
    }
  }, { signal: events.signal });
  document.addEventListener('click', (event) => {
    root.querySelectorAll('.liq-info[open]').forEach((tip) => {
      if (!tip.contains(event.target)) tip.open = false;
    });
  }, { signal: events.signal });

  root.addEventListener('change', (event) => {
    if (event.target.name === 'liq-scenario') draft.scenario = event.target.value;
    else if (event.target.name === 'liq-custom-unit') setCustomUnit(event.target.value);
    else return;
    store();
    refresh();
  }, { signal: events.signal });

  root.addEventListener('toggle', (event) => {
    const card = event.target;
    if (card.id === 'liq-top-up' && card.open) {
      refresh();
      return;
    }
    if (!card.matches('.liq-position') || !root.contains(card)) return;
    const position = draft.positions[Number(card.dataset.position)];
    if (card.open) expanded.add(position);
    else expanded.delete(position);
  }, { capture: true, signal: events.signal });

  root.addEventListener('click', (event) => {
    const dialog = find('remove-dialog');
    if (event.target === dialog) {
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
        dialog.close();
      }
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    let focusIndex;
    if (button.dataset.quote !== undefined) {
      const index = Number(button.dataset.quote);
      const position = draft.positions[index];
      const quote = getQuote(contractSymbol(position.symbol));
      if (!quote || position.pnl.trim()) return;
      position.markInput = quoteNumber.format(quote.price);
      position.quotedAt = quote.updatedAt;
      refresh(true);
      store();
      return;
    }
    if (button.id === 'liq-add') {
      const position = emptyPosition();
      expanded.clear();
      expanded.add(position);
      draft.positions.unshift(position);
      focusIndex = 0;
    } else if (button.dataset.remove !== undefined) {
      const index = Number(button.dataset.remove);
      positionToRemove = draft.positions[index];
      find('remove-description').textContent = t('removeDescription', {
        name: title(positionToRemove, index),
        side: t(positionToRemove.side === 'short' ? 'short' : 'long'),
      });
      dialog.showModal();
      return;
    } else if (button.id === 'liq-confirm-remove' && dialog.open) {
      const index = draft.positions.indexOf(positionToRemove);
      dialog.close();
      if (index === -1) return;
      const [position] = draft.positions.splice(index, 1);
      expanded.delete(position);
      removed = { position, index };
    } else if (button.id === 'liq-undo-button' && removed) {
      focusIndex = Math.min(removed.index, draft.positions.length);
      draft.positions.splice(focusIndex, 0, removed.position);
      expanded.add(removed.position);
      removed = null;
    } else return;
    renderPositions();
    refresh(button.id !== 'liq-add');
    store();
    if (focusIndex !== undefined) find('position-' + focusIndex + '-symbol').focus();
    else find('undo-button').focus();
  }, { signal: events.signal });

  return {
    refreshQuotes,
    destroy() {
      events.abort();
      root.replaceChildren();
    },
    render(language, translate) {
      if (lang === language) return;
      lang = language;
      t = translate;
      const locale = lang === 'pt' ? 'pt-BR' : 'en-US';
      rateNumber = new Intl.NumberFormat(locale);
      uniformNumber = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: UNIFORM_DECIMAL_PLACES });
      uniformPercentNumber = new Intl.NumberFormat(locale, {
        style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: UNIFORM_DECIMAL_PLACES,
      });
      const savedUniform = readUniform(draft.uniform);
      if (savedUniform !== null) draft.uniform = uniformNumber.format(clampUniform(savedUniform));
      quoteNumber = new Intl.NumberFormat(locale, { useGrouping: false, maximumSignificantDigits: 15 });
      quoteTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
      number = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      priceNumber = new Intl.NumberFormat(locale, { maximumSignificantDigits: 8 });
      percentNumber = new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 4 });
      root.innerHTML = `
        <header class="liq-header">
          <h1 class="calc__title">${label('title')}</h1>
          <p class="calc__subtitle">${label('intro')}</p>
        </header>
        <div class="liq-layout">
          <div class="liq-column">
            <section class="calc-card liq-card" aria-labelledby="liq-wallet-title">
              <h2 id="liq-wallet-title">${label('wallet')}</h2>
              <p class="liq-wallet-privacy" id="liq-wallet-privacy">${label('walletPrivacy')}</p>
              <div class="liq-wallet-equity">
                ${field('equity', 'equity', draft.equity, { unit: 'USDT', placeholder: '1000', inputmode: 'text', hint: t('equityHelp') })}
              </div>
            </section>
            <section class="liq-position-section" aria-labelledby="liq-positions-title">
              <div class="liq-section-heading">
                <h2 id="liq-positions-title">${label('positions')}</h2>
                <button class="liq-action liq-action--add" id="liq-add" type="button"><span aria-hidden="true">+</span>${label('add')}</button>
              </div>
              <div class="liq-column liq-positions" id="liq-positions"></div>
              <div class="liq-undo" id="liq-undo" hidden>
                <span id="liq-removed" role="status"></span>
                <button class="liq-action" type="button" id="liq-undo-button">${label('undo')}</button>
              </div>
              <div class="liq-notice">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01" stroke-linecap="round"/></svg>
                <div><strong>${label('feeNotice')}</strong><p>${label('scopeNotice')}</p></div>
              </div>
            </section>
          </div>
          <div class="liq-column">
            <section class="calc-card liq-card" aria-labelledby="liq-summary-title">
              <h2 id="liq-summary-title">${label('summary')}</h2>
              <dl class="liq-metrics" id="liq-summary"></dl>
              <section class="liq-scenario" aria-labelledby="liq-scenario-title">
                <div class="liq-field-label liq-scenario-heading">
                  <h3 id="liq-scenario-title">${label('scenario')}</h3>
                  ${info('scenario', t('scenario'), t('moveHelp'))}
                </div>
                ${scenarioToggle('liq-scenario', draft.scenario, 'moveType', [['uniform', 'uniformMode'], ['custom', 'customMode']])}
                <div id="liq-uniform-fields">${renderUniformSlider()}</div>
                <div id="liq-custom-inputs" hidden>
                  ${scenarioToggle('liq-custom-unit', draft.customUnit, 'customUnit', [['percent', 'customPercent'], ['price', 'customPrice']])}
                  <p id="liq-price-input-help" class="liq-sr-only">${label('priceInputHelp')}</p>
                  <div class="liq-fields" id="liq-custom-fields"></div>
                </div>
                <section class="liq-thresholds" id="liq-scenario-thresholds" aria-labelledby="liq-scenario-threshold-title" hidden></section>
                <p id="liq-scenario-status" class="liq-status" role="status">
                  <svg id="liq-scenario-status-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" hidden>
                    <circle cx="12" cy="12" r="9" fill="currentColor"/>
                    <path d="M12 7.5v5m0 3.5h.01" fill="none" stroke="var(--surface)" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                  <span id="liq-scenario-status-text"></span>
                </p>
                <div id="liq-scenario-result"></div>
                <details class="liq-expandable liq-projection" id="liq-top-up" hidden>
                  <summary class="liq-expandable__summary">
                    <span>${label('topUpTitle')}</span>
                    <span class="liq-top-up-amount" id="liq-top-up-amount"></span>
                    ${DETAILS_CHEVRON}
                  </summary>
                  <div class="liq-top-up-body" id="liq-top-up-body"></div>
                </details>
                <details class="liq-expandable liq-projection" id="liq-scenario-details" hidden>
                  ${expandableHeading('scenarioDetails')}
                  <div id="liq-scenario-details-body"></div>
                </details>
                <details class="liq-expandable liq-projection" id="liq-scenario-prices" hidden>
                  ${expandableHeading('projectedPrices')}
                  <dl class="liq-metrics" id="liq-scenario-prices-body"></dl>
                </details>
              </section>
            </section>
            <details class="calc-card liq-card liq-expandable liq-method">
              ${expandableHeading('method')}
              <p>${label('methodBalance')}</p>
              <p>${label('methodSize')}</p>
              <p>${label('methodMark')}</p>
              <p>${label('methodQuote')}</p>
              <p>${label('methodCross')}</p>
              <p>${label('methodIsolated')}</p>
              <p>${label('methodLimits')}</p>
            </details>
          </div>
        </div>
        <dialog class="liq-remove-dialog" id="liq-remove-dialog" aria-labelledby="liq-remove-title" aria-describedby="liq-remove-description">
          <div class="liq-remove-dialog__icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18m-2 0v14H5V6m4 0V3h6v3m-5 4v6m4-6v6"/>
            </svg>
          </div>
          <h2 id="liq-remove-title">${label('removeTitle')}</h2>
          <p id="liq-remove-description"></p>
          <form method="dialog" class="liq-remove-dialog__actions">
            <button class="liq-action liq-remove-dialog__cancel" type="submit" autofocus>${label('cancelRemove')}</button>
            <button class="liq-action liq-action--remove" id="liq-confirm-remove" type="button">${label('confirmRemove')}</button>
          </form>
        </dialog>`;
      renderPositions();
      refresh(!draft.uniform.trim());
    },
  };
}
