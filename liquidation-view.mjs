import {
  buildPortfolio, contractSymbol, crossTrigger, DEFAULT_MAINTENANCE_PERCENT, isolatedTrigger,
  readDecimal, readPosition, simulatePortfolio, sizeField, SIZE_FIELDS,
} from './liquidation.mjs?v=2';

const UNIFORM_MIN = -100;
const UNIFORM_MAX = 300;
const UNIFORM_MARKS = [-100, -75, -50, -25, 0, 25, 50, 100, 150, 200, 250, 300];
const UNIFORM_LABELS = new Set([-100, 0, 100, 200, 300]);
const uniformProgress = (value) => (value - UNIFORM_MIN) / (UNIFORM_MAX - UNIFORM_MIN) * 100;
const clampUniform = (value) => Math.min(UNIFORM_MAX, Math.max(UNIFORM_MIN, value));
const readUniform = (value) => readDecimal(value.replace(/\s*%\s*$/, ''));
const SIZE_OPTIONS = [['coins', 'sizeCoins'], ['mark', 'sizeAtMark'], ['entry', 'sizeAtEntry']];
const POSITION_FIELDS = ['symbol', 'side', 'mode', 'margin', 'entry', ...Object.values(SIZE_FIELDS), 'pnl', 'markInput', 'rate'];
const emptyPosition = () => ({
  symbol: '', side: 'long', mode: 'cross', margin: '', entry: '', sizeMode: 'coins', quantity: '',
  markSize: '', entrySize: '', pnl: '', markInput: '', quotedAt: null, rate: '',
});

function openDraft(key, accountId) {
  const scopedKey = accountId ? key + ':' + accountId : key;
  const store = (draft) => {
    const serialized = JSON.stringify(draft);
    if (accountId) {
      try {
        localStorage.setItem(scopedKey, serialized);
        try { sessionStorage.removeItem(scopedKey); } catch { /* Storage is optional. */ }
        return;
      } catch { /* Fall back to the current tab when local storage is unavailable. */ }
    }
    try { sessionStorage.setItem(scopedKey, serialized); } catch { /* Storage is optional. */ }
  };
  let saved;
  let draft;
  try { saved = sessionStorage.getItem(scopedKey); } catch { /* Storage is optional. */ }
  if (accountId && !saved) {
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
    draft.positions = draft.positions.map((position) => ({ ...emptyPosition(), ...position }));
  } else {
    draft = { equity: '', positions: [emptyPosition()], scenario: 'uniform', uniform: '', moves: {} };
  }
  return { draft, store: () => store(draft) };
}

export function mountLiquidation(root, escape, { draftKey, accountId, getQuote }) {
  const { draft, store } = openDraft(draftKey, accountId);
  const events = new AbortController();
  let removed = null;
  let lang;
  let t;
  let number;
  let priceNumber;
  let percentNumber;
  let rateNumber;
  let quoteNumber;
  let quoteTime;
  let draggingSlider = false;
  let uniformBeforeEdit;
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

  function metric(key, value, { main = false, danger = false, tone = '' } = {}) {
    return `<div class="liq-metric${main ? ' liq-metric--main' : ''}${danger ? ' liq-metric--danger' : ''}">
      <dt>${label(key)}</dt><dd${tone ? ` data-pnl-tone="${tone}"` : ''}>${escape(value)}</dd></div>`;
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

  function triggerText(result, { price, decline = false } = {}) {
    if (!result) return '–';
    if (result.status === 'now') return t('atLimitNow');
    if (result.status === 'none') return t(decline ? 'noDecline' : 'noEstimate');
    if (price === undefined) return percent(result.move);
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
      const usingQuote = p.quotedAt && !p.pnl.trim();
      button.hidden = !quote;
      caption.hidden = !quote && !usingQuote;
      if (usingQuote) {
        caption.textContent = t('quoteApplied', { time: quoteTime.format(p.quotedAt) });
      } else if (quote) {
        caption.textContent = t('quoteReady', { price: priceNumber.format(quote.price) + ' USD' });
      }
    });
  }

  function renderPosition(position, i) {
    const id = (key) => 'position-' + i + '-' + key;
    return `<article class="calc-card liq-card liq-position" aria-labelledby="liq-position-${i}-title">
      <div class="liq-position__header">
        <h3 id="liq-position-${i}-title">${escape(title(position, i))}</h3>
        <button class="liq-action liq-action--remove" type="button" data-remove="${i}" aria-label="${escape(t('removeNamed', { name: title(position, i) }))}">
          ${label('remove')}
        </button>
      </div>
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
        ${field(id('markInput'), 'markInput', position.markInput, { unit: 'USDT', hint: t('markHelp') })}
      </div>
      <div class="liq-quote">
        <p class="liq-help" id="liq-site-quote-${i}-caption" hidden></p>
        <button class="liq-action" id="liq-site-quote-${i}" type="button" data-quote="${i}"
          aria-describedby="liq-site-quote-${i}-caption" hidden>${label('useQuote')}</button>
      </div>
      <dl class="liq-metrics liq-position__metrics" id="liq-position-${i}-result"></dl>
    </article>`;
  }

  function renderPositions() {
    find('positions').innerHTML = draft.positions.map(renderPosition).join('');
    find('undo').hidden = !removed;
    find('removed').textContent = removed ? t('removed') : '';
  }

  function renderUniformSlider() {
    return `<div class="liq-range-heading">
      <label class="calc-field__label" for="liq-uniform-slider">${label('uniformMove')}</label>
      <label class="liq-range-value">
        <span class="liq-sr-only">${label('exactMove')}</span>
        <input id="liq-uniform" value="${escape(draft.uniform)}" inputmode="text" maxlength="24"
          autocomplete="off" placeholder="0" aria-describedby="liq-uniform-error">
        <span aria-hidden="true">%</span>
      </label>
    </div>
    <input class="liq-range" id="liq-uniform-slider" type="range" min="${UNIFORM_MIN}" max="${UNIFORM_MAX}"
      step="any" value="0" aria-describedby="liq-scenario-hint">
    <div class="liq-range-ticks" aria-hidden="true">${UNIFORM_MARKS.map((mark) =>
      `<span style="--at:${uniformProgress(mark)}%">${UNIFORM_LABELS.has(mark) ? escape(percent(mark / 100)) : ''}</span>`).join('')}
    </div>
    <span class="liq-error" id="liq-uniform-error" hidden></span>`;
  }

  function syncUniformSlider() {
    const slider = find('uniform-slider');
    const value = clampUniform(readUniform(draft.uniform) ?? 0);
    slider.value = String(value);
    slider.style.setProperty('--fill', uniformProgress(value) + '%');
    slider.setAttribute('aria-valuetext', percent(value / 100));
  }

  function editUniform(value) {
    const formatted = quoteNumber.format(value);
    draft.uniform = formatted;
    find('uniform').value = formatted;
    store();
    refresh();
  }

  function renderScenarioFields() {
    syncUniformSlider();
    const custom = draft.scenario === 'custom';
    find('uniform-fields').hidden = custom;
    find('custom-fields').hidden = !custom;
    const symbols = Array.from(new Set(draft.positions.map((p) => contractSymbol(p.symbol)).filter(Boolean)));
    const keys = symbols.join(' ');
    const container = find('custom-fields');
    if (container.dataset.symbols === keys) return;
    container.dataset.symbols = keys;
    container.innerHTML = symbols.length
      ? symbols.map((symbol) => field('move-' + symbol, null, draft.moves[symbol] || '', {
          text: symbol + '/USDT',
          unit: '%', placeholder: '0', inputmode: 'text', description: 'liq-scenario-hint',
        })).join('')
      : `<p class="liq-muted">${label('addContracts')}</p>`;
  }

  function refreshScenario(portfolio) {
    const uniform = draft.scenario === 'uniform';
    const activeInputs = uniform ? [find('uniform')] : Array.from(find('custom-fields').querySelectorAll('input'));
    const moves = new Map();
    let valid = true;
    for (const input of activeInputs) {
      const move = !input.value.trim() ? 0 : uniform ? readUniform(input.value) : readDecimal(input.value);
      const usable = move !== null && move >= -100 && (!uniform || move <= UNIFORM_MAX);
      showError(input.id.slice(4), usable ? '' : uniform ? 'moveRangeError' : 'moveError');
      if (usable) moves.set(uniform ? '' : input.id.slice('liq-move-'.length), move / 100);
      else valid = false;
    }
    const output = find('scenario-result');
    const status = find('scenario-status');
    output.innerHTML = '';
    status.className = 'liq-status liq-muted';
    if (!portfolio || !valid) {
      status.textContent = t(valid ? 'needPortfolio' : 'fixMoves');
      return;
    }
    const result = simulatePortfolio(portfolio, (symbol) => moves.get(uniform ? '' : symbol) ?? 0);
    const { cross, isolated } = result;
    const pnlChange = (cross?.pnlChange ?? 0) + isolated.reduce((sum, p) => sum + p.pnlChange, 0);
    const isolatedHits = isolated.filter((p) => p.breached);
    const breached = cross?.breached || isolatedHits.length > 0;
    status.classList.toggle('liq-status--danger', breached);
    status.textContent = t(cross?.breached ? 'crossBreached' : breached ? 'isolatedBreached' : 'belowLimit');
    output.innerHTML = `<dl class="liq-metrics">
      ${metric('projectedEquity', usdt(readDecimal(draft.equity) + pnlChange), { main: true })}
      ${metric('pnlChange', usdt(pnlChange))}
      ${cross ? metric('crossEquity', usdt(cross.equity)) + metric('crossMaintenance', usdt(cross.maintenance)) +
        metric('crossBuffer', usdt(cross.gap), { danger: cross.breached }) : ''}
    </dl>
    ${isolatedHits.length ? `<ul class="liq-hit-list">${isolatedHits.map(({ position: p }) =>
      `<li>${escape(p.symbol + '/USDT · ' + t(p.direction > 0 ? 'long' : 'short'))}</li>`).join('')}</ul>` : ''}`;
  }

  function refresh() {
    const equity = readDecimal(draft.equity);
    showError('equity', equity === null ? 'numberError' : '');
    const rows = draft.positions.map((p, id) => readPosition({ ...p, id }));
    const positions = rows.flatMap((row) => row.position ? [row.position] : []);
    const complete = positions.length > 0 && positions.length === rows.length;
    const portfolio = equity !== null && complete ? buildPortfolio(equity, positions) : null;
    const aligned = portfolio ? [...portfolio.crossed, ...portfolio.isolated] : [];
    rows.forEach(({ errors, position }, i) => {
      const raw = draft.positions[i];
      const heading = title(raw, i);
      find('position-' + i + '-title').textContent = heading;
      const marginLabel = root.querySelector(`label[for="liq-position-${i}-margin"]`);
      marginLabel.firstChild.textContent = t(raw.mode === 'isolated' ? 'isolatedMargin' : 'margin');
      root.querySelector(`[data-remove="${i}"]`).setAttribute('aria-label', t('removeNamed', { name: heading }));
      POSITION_FIELDS.forEach((key) => showError('position-' + i + '-' + key, errors[key]));
      find('position-' + i + '-pnl').dataset.pnlTone = pnlTone(readDecimal(raw.pnl));
      if (position) position = aligned.find((p) => p.id === i) || position;
      const liquidation = position?.isolated ? isolatedTrigger(position)
        : position && portfolio ? crossTrigger(portfolio, position.symbol) : null;
      find('position-' + i + '-result').innerHTML =
        metric('mark', position ? markPrice(position.mark) : '–') +
        (position?.estimatedPnl ? metric('estimatedPnl', usdt(position.pnl), { tone: pnlTone(position.pnl) }) : '') +
        metric('liquidationPrice', triggerText(liquidation, { price: position?.mark }), {
          danger: liquidation?.status === 'now',
        });
    });

    const crossFall = portfolio && crossTrigger(portfolio);
    const firstIsolated = portfolio?.isolated
      .map((position) => ({ position, result: isolatedTrigger(position) }))
      .filter(({ result }) => result.move !== null && result.move <= 0)
      .sort((a, b) => b.result.move - a.result.move)[0];
    const isolatedFall = firstIsolated
      ? triggerText(firstIsolated.result) + ' · ' + firstIsolated.position.symbol + '/USDT'
      : t('noDecline');

    find('summary').innerHTML =
      metric('walletBalance', portfolio ? usdt(portfolio.balance) : '–', { main: true }) +
      metric('totalPnl', portfolio ? usdt(portfolio.unrealized) : '–') +
      (portfolio && !portfolio.crossed.length ? '' :
        metric('crossDecline', triggerText(crossFall, { decline: true }), { danger: crossFall?.status === 'now' })) +
      (portfolio?.isolated.length ? metric('firstIsolated', isolatedFall, { danger: firstIsolated?.result.status === 'now' }) : '');
    find('summary-note').textContent = t(portfolio ? 'declineNote' : 'needPortfolio');
    renderScenarioFields();
    refreshScenario(portfolio);
    refreshQuotes();
  }

  root.addEventListener('input', (event) => {
    const input = event.target;
    if (input.id === 'liq-equity') draft.equity = input.value;
    else if (input.id === 'liq-uniform-slider') {
      let value = Math.round(Number(input.value));
      if (draggingSlider) {
        const snapDistance = (UNIFORM_MAX - UNIFORM_MIN) * .02;
        value = UNIFORM_MARKS.find((mark) => Math.abs(mark - value) <= snapDistance) ?? value;
      }
      editUniform(value);
      return;
    } else if (input.id === 'liq-uniform') draft.uniform = input.value;
    else if (input.id.startsWith('liq-move-')) draft.moves[input.id.slice('liq-move-'.length)] = input.value;
    else {
      const positionField = /^liq-position-(\d+)-(\w+)$/.exec(input.id);
      if (!positionField) return;
      const [, index, key] = positionField;
      const position = draft.positions[Number(index)];
      if (key === 'markInput') position.quotedAt = null;
      if (key === 'symbol' && position.quotedAt && contractSymbol(position.symbol) !== contractSymbol(input.value)) {
        position.markInput = '';
        position.quotedAt = null;
        find('position-' + index + '-markInput').value = '';
      }
      position[key] = input.value;
      if (key === 'sizeMode') find('position-' + index + '-size').innerHTML = renderSize(position, index);
    }
    store();
    refresh();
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
    if (event.target.name !== 'liq-scenario') return;
    draft.scenario = event.target.value;
    store();
    refresh();
  }, { signal: events.signal });

  root.addEventListener('click', (event) => {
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
      find('position-' + index + '-markInput').value = position.markInput;
      store();
      refresh();
      return;
    }
    if (button.id === 'liq-add') {
      focusIndex = draft.positions.push(emptyPosition()) - 1;
    } else if (button.dataset.remove !== undefined) {
      const index = Number(button.dataset.remove);
      const [position] = draft.positions.splice(index, 1);
      removed = { position, index };
    } else if (button.id === 'liq-undo-button' && removed) {
      focusIndex = Math.min(removed.index, draft.positions.length);
      draft.positions.splice(focusIndex, 0, removed.position);
      removed = null;
    } else return;
    store();
    renderPositions();
    refresh();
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
      quoteNumber = new Intl.NumberFormat(locale, { useGrouping: false, maximumSignificantDigits: 15 });
      quoteTime = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
      number = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      priceNumber = new Intl.NumberFormat(locale, { maximumSignificantDigits: 8 });
      percentNumber = new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 4 });
      root.innerHTML = `
        <header class="liq-header">
          <h1 class="calc__title">${label('title')}</h1>
          <p class="calc__subtitle">${label('intro')}</p>
          <div class="liq-notice">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01" stroke-linecap="round"/></svg>
            <div><strong>${label('feeNotice')}</strong><p>${label('scopeNotice')}</p></div>
          </div>
        </header>
        <div class="liq-layout">
          <div class="liq-column">
            <section class="calc-card liq-card" aria-labelledby="liq-wallet-title">
              <h2 id="liq-wallet-title">${label('wallet')}</h2>
              ${field('equity', 'equity', draft.equity, { unit: 'USDT', placeholder: '1000', inputmode: 'text', hint: t('equityHelp') })}
              ${accountId ? `<p class="liq-help">${label('savedLocally')}</p>` : ''}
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
            </section>
          </div>
          <div class="liq-column">
            <section class="calc-card liq-card" aria-labelledby="liq-summary-title">
              <h2 id="liq-summary-title">${label('summary')}</h2>
              <dl class="liq-metrics" id="liq-summary"></dl>
              <p class="liq-help" id="liq-summary-note"></p>
            </section>
            <section class="calc-card liq-card" aria-labelledby="liq-scenario-title">
              <div class="liq-field-label liq-scenario-heading">
                <h2 id="liq-scenario-title">${label('scenario')}</h2>
                ${info('scenario', t('scenario'), t('moveHelp'))}
              </div>
              <fieldset class="liq-switch">
                <legend class="liq-sr-only">${label('moveType')}</legend>
                ${[['uniform', 'uniformMode'], ['custom', 'customMode']].map(([value, key]) =>
                  `<label><input type="radio" name="liq-scenario" value="${value}"${draft.scenario === value ? ' checked' : ''}><span>${label(key)}</span></label>`).join('')}
              </fieldset>
              <div id="liq-uniform-fields">${renderUniformSlider()}</div>
              <div class="liq-fields" id="liq-custom-fields"></div>
              <p id="liq-scenario-status" class="liq-status" role="status"></p>
              <div id="liq-scenario-result"></div>
            </section>
            <details class="calc-card liq-card liq-method">
              <summary>${label('method')}</summary>
              <p>${label('methodBalance')}</p>
              <p>${label('methodSize')}</p>
              <p>${label('methodMark')}</p>
              <p>${label('methodQuote')}</p>
              <p>${label('methodCross')}</p>
              <p>${label('methodIsolated')}</p>
              <p>${label('methodLimits')}</p>
            </details>
          </div>
        </div>`;
      renderPositions();
      refresh();
    },
  };
}
