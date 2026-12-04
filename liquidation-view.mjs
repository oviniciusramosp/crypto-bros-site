import {
  buildPortfolio, contractSymbol, crossTrigger, isolatedTrigger, readDecimal, readPosition, simulatePortfolio,
} from './liquidation.mjs?v=1';

const POSITION_FIELDS = ['symbol', 'side', 'mode', 'margin', 'entry', 'quantity', 'pnl', 'rate'];
const emptyPosition = () => ({ symbol: '', side: 'long', mode: 'cross', margin: '', entry: '', quantity: '', pnl: '', rate: '' });

function restoreDraft(draftKey) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey));
    if (draft && Array.isArray(draft.positions)) return draft;
  } catch { /* Storage may be unavailable in a private context. */ }
  return { equity: '', positions: [emptyPosition()], scenario: 'uniform', uniform: '', moves: {} };
}

export function mountLiquidation(root, escape, draftKey) {
  const draft = restoreDraft(draftKey);
  const events = new AbortController();
  let removed = null;
  let lang;
  let t;
  let number;
  let priceNumber;
  let percentNumber;
  const find = (id) => root.querySelector('#liq-' + id);
  const usdt = (value) => number.format(value) + ' USDT';
  const markPrice = (value) => priceNumber.format(value) + ' USDT';
  const percent = (value) => percentNumber.format(value === 0 ? 0 : value);
  const label = (key) => escape(t(key));
  const syntheticPosition = (index) => t('positionName', { number: index + 1 });
  const title = (p, i) => contractSymbol(p.symbol) ? contractSymbol(p.symbol) + '/USDT' : syntheticPosition(i);
  const store = () => {
    try { sessionStorage.setItem(draftKey, JSON.stringify(draft)); } catch { /* Storage is optional. */ }
  };

  function field(id, key, value, { unit = '', placeholder = '', inputmode = 'decimal', select, description, text } = {}) {
    const describedBy = [description, 'liq-' + id + '-error'].filter(Boolean).join(' ');
    const attrs = `id="liq-${id}" aria-describedby="${describedBy}"`;
    const control = select
      ? `<select ${attrs} class="liq-select">${select.map(([val, text]) =>
          `<option value="${val}"${val === value ? ' selected' : ''}>${label(text)}</option>`).join('')}</select>`
      : `<div class="calc-field__row liq-input">
          <input ${attrs} class="calc-field__input" inputmode="${inputmode}" autocomplete="off" spellcheck="false"
            maxlength="32" value="${escape(value)}" placeholder="${escape(placeholder)}">
          ${unit ? `<span class="calc-field__suffix" aria-hidden="true">${escape(unit)}</span>` : ''}
        </div>`;
    return `<div class="liq-field">
      <label class="calc-field__label" for="liq-${id}">${text ? escape(text) : label(key)}${unit ? `<span class="liq-sr-only"> (${escape(unit)})</span>` : ''}</label>
      ${control}<span class="liq-error" id="liq-${id}-error" hidden></span>
    </div>`;
  }

  function metric(key, value, { main = false, danger = false } = {}) {
    return `<div class="liq-metric${main ? ' liq-metric--main' : ''}${danger ? ' liq-metric--danger' : ''}">
      <dt>${label(key)}</dt><dd>${escape(value)}</dd></div>`;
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
        ${field(id('entry'), 'entry', position.entry, { unit: 'USDT', placeholder: '2000' })}
        ${field(id('quantity'), 'quantity', position.quantity, { placeholder: lang === 'pt' ? '0,25' : '0.25' })}
        ${field(id('pnl'), 'pnl', position.pnl, { unit: 'USDT', placeholder: '−50', inputmode: 'text', description: 'liq-pnl-help' })}
        ${field(id('rate'), 'rate', position.rate, { unit: '%', placeholder: '0', description: 'liq-rate-help' })}
      </div>
      <dl class="liq-metrics liq-position__metrics" id="liq-position-${i}-result"></dl>
    </article>`;
  }

  function renderPositions() {
    find('positions').innerHTML = draft.positions.map(renderPosition).join('');
    find('undo').hidden = !removed;
    find('removed').textContent = removed ? t('removed') : '';
  }

  function renderScenarioFields() {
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
          unit: '%', placeholder: '0', inputmode: 'text', description: 'liq-scenario-help',
        })).join('')
      : `<p class="liq-muted">${label('addContracts')}</p>`;
  }

  function refreshScenario(portfolio) {
    const uniform = draft.scenario === 'uniform';
    const activeInputs = uniform ? [find('uniform')] : Array.from(find('custom-fields').querySelectorAll('input'));
    const moves = new Map();
    let valid = true;
    for (const input of activeInputs) {
      const move = input.value.trim() ? readDecimal(input.value) : 0;
      const usable = move !== null && move >= -100;
      showError(input.id.slice(4), usable ? '' : 'moveError');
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
      if (position) position = aligned.find((p) => p.id === i) || position;
      const liquidation = position?.isolated ? isolatedTrigger(position)
        : position && portfolio ? crossTrigger(portfolio, position.symbol) : null;
      find('position-' + i + '-result').innerHTML =
        metric('mark', position ? markPrice(position.mark) : '–') +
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
  }

  root.addEventListener('input', (event) => {
    const input = event.target;
    if (input.id === 'liq-equity') draft.equity = input.value;
    else if (input.id === 'liq-uniform') draft.uniform = input.value;
    else if (input.id.startsWith('liq-move-')) draft.moves[input.id.slice('liq-move-'.length)] = input.value;
    else {
      const positionField = /^liq-position-(\d+)-(\w+)$/.exec(input.id);
      if (!positionField) return;
      draft.positions[Number(positionField[1])][positionField[2]] = input.value;
    }
    store();
    refresh();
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
    destroy() {
      events.abort();
      root.replaceChildren();
    },
    render(language, translate) {
      if (lang === language) return;
      lang = language;
      t = translate;
      const locale = lang === 'pt' ? 'pt-BR' : 'en-US';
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
              ${field('equity', 'equity', draft.equity, { unit: 'USDT', placeholder: '1000', inputmode: 'text', description: 'liq-equity-help' })}
              <p class="liq-help" id="liq-equity-help">${label('equityHelp')}</p>
            </section>
            <section class="liq-position-section" aria-labelledby="liq-positions-title">
              <div class="liq-section-heading">
                <h2 id="liq-positions-title">${label('positions')}</h2>
                <button class="liq-action liq-action--add" id="liq-add" type="button"><span aria-hidden="true">+</span>${label('add')}</button>
              </div>
              <div class="liq-field-notes">
                <p class="liq-help" id="liq-pnl-help">${label('pnlHelp')}</p>
                <p class="liq-help" id="liq-rate-help">${label('rateHelp')}</p>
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
              <h2 id="liq-scenario-title">${label('scenario')}</h2>
              <fieldset class="liq-switch">
                <legend class="liq-sr-only">${label('moveType')}</legend>
                ${[['uniform', 'uniformMode'], ['custom', 'customMode']].map(([value, key]) =>
                  `<label><input type="radio" name="liq-scenario" value="${value}"${draft.scenario === value ? ' checked' : ''}><span>${label(key)}</span></label>`).join('')}
              </fieldset>
              <div id="liq-uniform-fields">${field('uniform', 'uniformMove', draft.uniform, {
                unit: '%', placeholder: '0', inputmode: 'text', description: 'liq-scenario-help',
              })}</div>
              <div class="liq-fields" id="liq-custom-fields"></div>
              <p class="liq-help" id="liq-scenario-help">${label('moveHelp')}</p>
              <p id="liq-scenario-status" class="liq-status" role="status"></p>
              <div id="liq-scenario-result"></div>
            </section>
            <details class="calc-card liq-card liq-method">
              <summary>${label('method')}</summary>
              <p>${label('methodBalance')}</p>
              <p>${label('methodMark')}</p>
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
