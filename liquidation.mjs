// Linear USDT futures. Each maintenance rate stays constant in the simulation.
export function readDecimal(input) {
  const value = String(input ?? '').trim().replace('−', '-');
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value)) return null;
  const number = Number(value.replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

export function contractSymbol(input) {
  const symbol = String(input ?? '').trim().toUpperCase();
  const base = symbol.replace(/(?:[-/]?USDT)$/, '');
  return /^[A-Z0-9]{1,24}$/.test(base) ? base : '';
}

export const DEFAULT_MAINTENANCE_PERCENT = 0.5;
export const SIZE_FIELDS = { coins: 'quantity', mark: 'markSize', entry: 'entrySize' };

export function sizeField(input) {
  return Object.hasOwn(SIZE_FIELDS, input.sizeMode) ? SIZE_FIELDS[input.sizeMode] : 'quantity';
}

export function readPosition(input) {
  const symbol = contractSymbol(input.symbol);
  const entry = readDecimal(input.entry);
  const sizeKey = sizeField(input);
  const size = readDecimal(input[sizeKey]);
  const hasPnl = Boolean(input.pnl?.trim());
  const suppliedMark = readDecimal(input.markInput);
  const rate = input.rate?.trim() ? readDecimal(input.rate) : DEFAULT_MAINTENANCE_PERCENT;
  const direction = input.side === 'short' ? -1 : 1;
  const margin = readDecimal(input.margin);
  const errors = {};
  let pnl = readDecimal(input.pnl);
  if (!symbol) errors.symbol = 'symbolError';
  if (!(entry > 0)) errors.entry = 'positiveError';
  if (!(size > 0)) errors[sizeKey] = 'positiveError';
  if (hasPnl && pnl === null) errors.pnl = 'numberError';
  if (!hasPnl && !(suppliedMark > 0)) errors.markInput = 'positiveError';
  if (margin === null || margin < 0 || (input.mode === 'isolated' && margin === 0)) {
    errors.margin = input.mode === 'isolated' ? 'positiveError' : 'nonnegativeError';
  }
  if (rate === null || rate < 0 || rate >= 100) errors.rate = 'rateError';

  let quantity = size;
  if (sizeKey === 'entrySize') quantity = size / entry;
  if (sizeKey === 'markSize') {
    // Current notional minus signed PnL gives the entry notional.
    quantity = hasPnl ? (size - direction * pnl) / entry : size / suppliedMark;
    if (!errors.entry && !errors[sizeKey] && !errors.pnl && !errors.markInput && !(quantity > 0)) {
      errors[sizeKey] = 'notionalError';
    }
  }

  const mark = !hasPnl ? suppliedMark
    : sizeKey === 'markSize' ? size / quantity
    : entry + direction * pnl / quantity;
  if (!errors.entry && !errors[sizeKey] && !errors.pnl && !errors.markInput &&
      (!(mark > 0) || !Number.isFinite(mark * quantity))) {
    errors[hasPnl ? 'pnl' : 'markInput'] = 'markError';
  }
  if (Object.keys(errors).length) return { errors, position: null };

  if (!hasPnl) pnl = direction * quantity * (mark - entry);
  return {
    errors,
    position: {
      id: input.id, symbol, direction, isolated: input.mode === 'isolated',
      quantity, mark, pnl, margin, rate: rate / 100, estimatedPnl: !hasPnl,
    },
  };
}

function evaluate(equity, positions, moves = () => 0) {
  let pnlChange = 0;
  let maintenance = 0;
  for (const { symbol, quantity, mark, direction, rate } of positions) {
    const move = moves(symbol);
    pnlChange += direction * quantity * mark * move;
    maintenance += rate * quantity * mark * (1 + move);
  }
  const projectedEquity = equity + pnlChange;
  const gap = projectedEquity - maintenance;
  // Ignore floating-point noise when a scenario lands at the calculated trigger.
  const tolerance = Number.EPSILON * 16 * Math.max(Math.abs(equity), Math.abs(pnlChange), maintenance);
  return { equity: projectedEquity, pnlChange, maintenance, gap, breached: gap <= tolerance };
}

function gapSlope(positions, moves = () => 1) {
  return positions.reduce((total, p) => total + p.quantity * p.mark * (p.direction - p.rate) * moves(p.symbol), 0);
}

function trigger(equity, positions, { moving = positions, declineOnly = false, allowZeroPrice = false } = {}) {
  const current = evaluate(equity, positions);
  if (current.breached) return { status: 'now', move: 0 };
  const move = -current.gap / gapSlope(moving);
  if (!Number.isFinite(move) || move < -1 || (!allowZeroPrice && move === -1) || (declineOnly && move >= 0)) {
    return { status: 'none', move: null };
  }
  return { status: 'estimate', move };
}

export function buildPortfolio(equity, positions) {
  // Positions in the same contract share a mark. Weight the inferred marks
  // by quantity to reduce rounding noise in the supplied unrealized PnL.
  const weights = new Map();
  for (const p of positions) {
    const totals = weights.get(p.symbol) ?? { quantity: 0, notional: 0 };
    totals.quantity += p.quantity;
    totals.notional += p.quantity * p.mark;
    weights.set(p.symbol, totals);
  }
  const aligned = positions.map((p) => {
    const { quantity, notional } = weights.get(p.symbol);
    return { ...p, mark: notional / quantity };
  });

  const crossed = aligned.filter((p) => !p.isolated);
  const isolated = aligned.filter((p) => p.isolated);
  const crossEquity = equity - isolated.reduce((total, p) => total + p.margin + p.pnl, 0);
  const unrealized = positions.reduce((total, p) => total + p.pnl, 0);
  return { balance: equity - unrealized, unrealized, crossed, isolated, crossEquity };
}

export function isolatedTrigger(position) {
  return trigger(position.margin + position.pnl, [position]);
}

export function crossTrigger(portfolio, symbol) {
  const { crossed, crossEquity } = portfolio;
  if (!crossed.length) return null;
  const moving = symbol ? crossed.filter((p) => p.symbol === symbol) : crossed;
  return trigger(crossEquity, crossed, { moving, declineOnly: !symbol });
}

export function scenarioTriggers(portfolio, moves) {
  const { crossed, isolated, crossEquity } = portfolio;
  let maxScale = Infinity;
  if (moves) {
    for (const { symbol } of [...crossed, ...isolated]) {
      const move = moves(symbol);
      if (move < 0) maxScale = Math.min(maxScale, -1 / move);
    }
  }

  function findTrigger(equity, positions) {
    if (!moves) return trigger(equity, positions, { allowZeroPrice: true });
    const current = evaluate(equity, positions);
    if (current.breached) return { status: 'now', move: 0 };

    // A custom scenario scales all entered variations together. Stop when
    // any contract reaches zero rather than projecting negative prices.
    const scale = -current.gap / gapSlope(positions, moves);
    if (!Number.isFinite(scale) || scale <= 0 || scale > maxScale) return { status: 'none', move: null };
    return { status: 'estimate', move: scale };
  }

  return {
    cross: crossed.length ? findTrigger(crossEquity, crossed) : null,
    isolated: isolated.map((position) => ({
      position, ...findTrigger(position.margin + position.pnl, [position]),
    })),
  };
}

export function simulatePortfolio(portfolio, moves) {
  const { crossed, isolated, crossEquity } = portfolio;
  return {
    cross: crossed.length ? evaluate(crossEquity, crossed, moves) : null,
    isolated: isolated.map((p) => ({ position: p, ...evaluate(p.margin + p.pnl, [p], moves) })),
  };
}

// Keep cent-sized increments distinguishable when converting back to USDT.
const MAX_TOP_UP_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / 2);
export const SAFETY_PRICE_FACTOR = 0.95;

function marginTopUp(equity, positions, endpoints) {
  const results = endpoints.map((moves) => evaluate(equity, positions, moves));
  if (results.some(({ gap }) => !Number.isFinite(gap))) return null;
  if (results.every(({ breached }) => !breached)) return { cents: 0, atLimitNow: false };

  // Margin gaps are linear on each leg, so check the start, scenario and safety prices.
  const covers = (cents) => {
    const funded = equity + cents / 100;
    return endpoints.every((moves) => !evaluate(funded, positions, moves).breached);
  };
  let cents = Math.floor(Math.max(0, ...results.map(({ gap }) => -gap)) * 100) + 1;
  if (cents > MAX_TOP_UP_CENTS || !covers(cents) || covers(cents - 1)) {
    // Find the first cent above the threshold using the simulator's tolerance.
    if (!covers(MAX_TOP_UP_CENTS)) return null;
    let below = 0;
    cents = MAX_TOP_UP_CENTS;
    while (cents - below > 1) {
      const middle = below + Math.floor((cents - below) / 2);
      if (covers(middle)) cents = middle;
      else below = middle;
    }
  }
  return { cents, atLimitNow: results[0].breached };
}

export function portfolioTopUp(portfolio, moves) {
  const { crossed, isolated, crossEquity } = portfolio;
  const shocks = new Map();
  for (const { symbol } of [...crossed, ...isolated]) {
    if (shocks.has(symbol)) continue;
    const move = moves(symbol);
    if (!Number.isFinite(move) || move < -1) return null;
    shocks.set(symbol, move);
  }
  const movement = (symbol) => shocks.get(symbol);
  const safetyMove = (symbol) => (1 + movement(symbol)) * SAFETY_PRICE_FACTOR - 1;
  const endpoints = [undefined, movement, safetyMove];
  const cross = crossed.length ? marginTopUp(crossEquity, crossed, endpoints) : { cents: 0 };
  if (!cross) return null;
  let total = cross.cents;
  let atLimitNow = Boolean(cross.atLimitNow);
  const isolatedAmounts = [];
  for (const position of isolated) {
    const result = marginTopUp(position.margin + position.pnl, [position], endpoints);
    if (!result) return null;
    total += result.cents;
    atLimitNow ||= result.atLimitNow;
    isolatedAmounts.push({ position, amount: result.cents / 100 });
  }
  if (total > MAX_TOP_UP_CENTS) return null;
  return { cross: cross.cents / 100, isolated: isolatedAmounts, total: total / 100, atLimitNow };
}
