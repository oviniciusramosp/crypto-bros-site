import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildPortfolio, contractSymbol, crossTrigger, isolatedTrigger, portfolioTopUp, readDecimal, readPosition, scenarioTriggers, simulatePortfolio,
} from '../liquidation.mjs';

const near = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `expected ${actual} near ${expected}`);

function position(id, overrides = {}) {
  const parsed = readPosition({
    id, symbol: 'BTC', side: 'long', mode: 'cross',
    quantity: '2', entry: '1000', pnl: '-200', margin: '100', rate: '1',
    ...overrides,
  });
  assert.deepEqual(parsed.errors, {});
  return parsed.position;
}

test('recovers the wallet balance before unrealized PnL and separates isolated collateral', () => {
  const positions = [
    position(0),
    position(1, { symbol: 'ETH', side: 'short', quantity: '1', entry: '500', pnl: '50' }),
    position(2, { symbol: 'SOL', mode: 'isolated', quantity: '1', entry: '200', pnl: '-20', margin: '50' }),
  ];
  const portfolio = buildPortfolio(830, positions);
  assert.equal(portfolio.balance, 1000);
  assert.equal(portfolio.unrealized, -170);
  assert.equal(portfolio.crossEquity, 800);

  const { move: btc } = crossTrigger(portfolio, 'BTC');
  const { move: eth } = crossTrigger(portfolio, 'ETH');
  const { move: common } = crossTrigger(portfolio);
  const { move: isolated } = isolatedTrigger(portfolio.isolated[0]);
  near(900 * (1 + btc), 507.32323232323233);
  near(450 * (1 + eth), 1219.8019801980197);
  near(common, -0.5856874293785311, 0.00001);
  near(180 * (1 + isolated), 151.5151515151515);

  const custom = simulatePortfolio(portfolio, (symbol) => ({ BTC: -.3, ETH: .3, SOL: -.2 })[symbol]);
  near(custom.cross.equity, 125);
  near(custom.cross.maintenance, 18.45);
  assert.equal(custom.cross.breached, false);
  assert.equal(custom.isolated[0].breached, true);

  const atThreshold = simulatePortfolio(portfolio, () => common);
  near(atThreshold.cross.gap, 0);
  assert.equal(atThreshold.cross.breached, true);
  assert.equal(atThreshold.isolated[0].breached, true);
});

test('shares the price and scenario move between long and short legs of a contract', () => {
  const positions = [
    position(0, { symbol: 'btc-usdt', pnl: '-200' }),
    position(1, { symbol: 'BTC/USDT', side: 'short', pnl: '199.96' }),
  ];
  const portfolio = buildPortfolio(100, positions);
  near(portfolio.crossed[0].mark, 900.01);
  near(portfolio.crossed[1].mark, 900.01);
  assert.equal(crossTrigger(portfolio).status, 'none');
  const endpoint = crossTrigger(portfolio, 'BTC');
  assert.ok(endpoint.move > 0);
  const { cross } = simulatePortfolio(portfolio, () => endpoint.move);
  near(cross.equity, 100);
  near(cross.gap, 0);
});

test('handles thresholds already reached and unreachable positive prices', () => {
  assert.equal(crossTrigger(buildPortfolio(18, [position(0)])).status, 'now');
  assert.equal(crossTrigger(buildPortfolio(1800, [position(0, { rate: '0' })])).status, 'none');
  assert.equal(crossTrigger(buildPortfolio(100, [position(0, { side: 'short' })])).status, 'none');
  const isolated = position(0, { mode: 'isolated', margin: '200' });
  assert.equal(isolatedTrigger(isolated).status, 'now');
  const portfolio = buildPortfolio(0, [isolated]);
  assert.equal(crossTrigger(portfolio), null);
  assert.equal(simulatePortfolio(portfolio, () => 0).cross, null);
});

test('accepts signed local decimals and rejects invalid marks or maintenance rates', () => {
  assert.equal(readDecimal('−10,25'), -10.25);
  assert.equal(readDecimal('.00001'), .00001);
  assert.equal(readDecimal(''), null);
  assert.equal(readDecimal('1.000,25'), null);
  assert.equal(readDecimal('10abc'), null);
  assert.equal(contractSymbol('eth/usdc'), '');
  assert.equal(position(0, { pnl: '0', rate: '' }).mark, 1000);
  const bad = readPosition({ symbol: 'BTC', entry: '50', quantity: '2', pnl: '-120', margin: '100', rate: '100' });
  assert.deepEqual(bad.errors, { rate: 'rateError', pnl: 'markError' });
  assert.equal(bad.position, null);
});

test('converts either USDT size reference to the same quantity and trigger', () => {
  for (const sample of [
    { side: 'long', pnl: '-200', current: '1800', mark: 900 },
    { side: 'long', pnl: '200', current: '2200', mark: 1100 },
    { side: 'short', pnl: '-200', current: '2200', mark: 1100 },
    { side: 'short', pnl: '200', current: '1800', mark: 900 },
  ]) {
    const { side, pnl, current, mark } = sample;
    const coinPosition = position(0, { side, pnl });
    for (const size of [{ sizeMode: 'mark', markSize: current }, { sizeMode: 'entry', entrySize: '2000' }]) {
      const dollarPosition = position(0, { quantity: '', side, pnl, ...size });
      near(dollarPosition.quantity, 2);
      near(dollarPosition.mark, mark);
      assert.deepEqual(
        crossTrigger(buildPortfolio(1000, [dollarPosition]), 'BTC'),
        crossTrigger(buildPortfolio(1000, [coinPosition]), 'BTC'),
      );
    }
  }
  const bad = readPosition({ symbol: 'BTC', entry: '1000', sizeMode: 'mark', markSize: '100', pnl: '100', margin: '20', rate: '' });
  assert.equal(bad.errors.markSize, 'notionalError');
  assert.equal(bad.position, null);
});

test('uses mark price to estimate a missing PnL and keeps supplied PnL authoritative', () => {
  const variants = [
    { sizeMode: 'coins', quantity: '2' },
    { sizeMode: 'mark', markSize: '1800' },
    { sizeMode: 'entry', entrySize: '2000' },
  ];
  for (const size of variants) {
    const estimated = position(0, { ...size, pnl: '', markInput: '900', rate: '' });
    near(estimated.quantity, 2);
    near(estimated.pnl, -200);
    assert.equal(estimated.estimatedPnl, true);
    assert.equal(estimated.rate, .005);
  }
  const actual = position(0, { pnl: '0', markInput: '900', rate: '0' });
  assert.equal(actual.mark, 1000);
  assert.equal(actual.pnl, 0);
  assert.equal(actual.rate, 0);
  assert.equal(actual.estimatedPnl, false);
});

test('finds the uniform liquidation thresholds in both price directions', () => {
  const onlyShort = buildPortfolio(100, [position(0, { side: 'short', pnl: '0' })]);
  const { cross } = scenarioTriggers(onlyShort);
  assert.equal(cross.status, 'estimate');
  assert.ok(cross.move > 0);
  near(simulatePortfolio(onlyShort, () => cross.move).cross.gap, 0);

  const isolated = buildPortfolio(100, [
    position(0, { mode: 'isolated', pnl: '0', margin: '40' }),
    position(1, { mode: 'isolated', side: 'short', pnl: '0', margin: '60' }),
  ]);
  const result = scenarioTriggers(isolated);
  assert.equal(result.cross, null);
  assert.ok(result.isolated[0].move < 0);
  assert.ok(result.isolated[1].move > 0);

  const zeroPrice = buildPortfolio(1800, [position(0, { rate: '0' })]);
  assert.equal(scenarioTriggers(zeroPrice).cross.move, -1);
  assert.equal(simulatePortfolio(zeroPrice, () => -1).cross.breached, true);
});

test('finds liquidation by scaling the custom moves together', () => {
  const portfolio = buildPortfolio(830, [
    position(0),
    position(1, { symbol: 'ETH', side: 'short', quantity: '1', entry: '500', pnl: '50' }),
    position(2, { symbol: 'SOL', mode: 'isolated', quantity: '1', entry: '200', pnl: '-20', margin: '50' }),
  ]);
  const moves = (symbol) => ({ BTC: -.3, ETH: .3, SOL: -.2 })[symbol];
  const { cross, isolated } = scenarioTriggers(portfolio, moves);
  assert.ok(cross.move > 1);
  assert.ok(isolated[0].move < 1);
  near(simulatePortfolio(portfolio, (symbol) => moves(symbol) * cross.move).cross.gap, 0);
  near(simulatePortfolio(portfolio, (symbol) => moves(symbol) * isolated[0].move).isolated[0].gap, 0);

  assert.equal(scenarioTriggers(portfolio, () => 0).cross.status, 'none');
  assert.equal(scenarioTriggers(buildPortfolio(1900, [position(0)]), () => -.5).cross.status, 'none');
  assert.equal(scenarioTriggers(buildPortfolio(18, [position(0)]), () => 0).cross.status, 'now');
});

test('covers a further 5% drop from each target price with the smallest cent for each margin', () => {
  const portfolio = buildPortfolio(830, [
    position(0),
    position(1, { symbol: 'ETH', side: 'short', quantity: '1', entry: '500', pnl: '50' }),
    position(2, { symbol: 'SOL', mode: 'isolated', quantity: '1', entry: '200', pnl: '-20', margin: '50' }),
  ]);
  const moves = (symbol) => ({ BTC: -.5, ETH: .3, SOL: -.2 })[symbol];
  const { cross, isolated, total, atLimitNow } = portfolioTopUp(portfolio, moves);
  assert.equal(cross, 264.86);
  assert.equal(isolated[0].amount, 14.57);
  assert.equal(total, 279.43);
  assert.equal(atLimitNow, false);
  const applyTopUp = (crossAmount, isolatedAmount) => ({
    ...portfolio,
    crossEquity: portfolio.crossEquity + crossAmount,
    isolated: portfolio.isolated.map((p) => ({ ...p, margin: p.margin + isolatedAmount })),
  });
  for (const progress of [0, .5, 1]) {
    const afterFunding = simulatePortfolio(applyTopUp(cross, isolated[0].amount), (symbol) => progress * moves(symbol));
    assert.equal(afterFunding.cross.breached, false);
    assert.equal(afterFunding.isolated[0].breached, false);
  }
  const safetyMoves = (symbol) => .95 * (1 + moves(symbol)) - 1;
  const atSafetyPrices = simulatePortfolio(applyTopUp(cross, isolated[0].amount), safetyMoves);
  assert.equal(atSafetyPrices.cross.breached, false);
  assert.equal(atSafetyPrices.isolated[0].breached, false);
  const atBoundary = simulatePortfolio(applyTopUp(cross - .01, isolated[0].amount - .01), safetyMoves);
  assert.equal(atBoundary.cross.breached, true);
  assert.equal(atBoundary.isolated[0].breached, true);
});

test('covers an adverse intermediate target even when the safety decline helps a short', () => {
  const portfolio = buildPortfolio(100, [position(0, { side: 'short', pnl: '200' })]);
  assert.equal(simulatePortfolio(portfolio, () => .045).cross.breached, false);
  assert.equal(simulatePortfolio(portfolio, () => .1).cross.breached, true);
  assert.equal(portfolioTopUp(portfolio, () => .1).total, 99.81);
});

test('protects the current endpoint even when the target price improves', () => {
  const atLimit = buildPortfolio(18, [position(0)]);
  assert.equal(simulatePortfolio(atLimit, () => .1).cross.breached, false);
  assert.deepEqual(portfolioTopUp(atLimit, () => .1), { cross: .01, isolated: [], total: .01, atLimitNow: true });
  const aboveLimit = buildPortfolio(18.01, [position(0)]);
  assert.equal(portfolioTopUp(aboveLimit, () => .1).total, 0);
});

test('accepts a zero-price endpoint and rejects negative, overflowing or nonfinite scenarios', () => {
  const portfolio = buildPortfolio(1800, [position(0, { rate: '0' })]);
  assert.equal(portfolioTopUp(portfolio, () => -1).total, .01);
  assert.equal(portfolioTopUp(portfolio, () => -1.01), null);
  assert.equal(portfolioTopUp(portfolio, () => Infinity), null);
  assert.equal(portfolioTopUp(portfolio, () => Number.MAX_VALUE), null);
});
