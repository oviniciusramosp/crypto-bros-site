import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const coinMetricsUrl = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics' +
  '?assets=btc&metrics=CapMVRVCur,PriceUSD&frequency=1d&start_time=2010-07-01&page_size=10000';
const siteAsset = 'https://crypto-bros.com/data/charts/btc-realized-price.json';
const output = new URL('../data/charts/btc-realized-price.json', import.meta.url);

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function fetchObservations() {
  const { data } = await getJson(coinMetricsUrl);
  const byDate = new Map();
  for (const row of data ?? []) {
    const t = Date.parse(String(row.time).slice(0, 10));
    const mvrv = Number(row.CapMVRVCur);
    const v = Math.round(Number(row.PriceUSD) / mvrv * 100) / 100;
    if (Number.isFinite(t) && mvrv > 0 && Number.isFinite(v) && v > 0) {
      byDate.set(t, v);
    }
  }
  return [...byDate].sort(([a], [b]) => a - b).map(([t, v]) => ({ t, v }));
}

async function loadHistory() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const history = await fetchObservations();
      if (history.length < 4000) throw new Error('Incomplete BTC history');
      return history;
    } catch (error) {
      console.warn(`CoinMetrics attempt ${attempt}: ${error.message}`);
      if (attempt < 3) await delay(attempt * 1000);
    }
  }
  const { history } = await getJson(siteAsset);
  if (!Array.isArray(history) || history.length < 4000) throw new Error('No published BTC history to preserve');
  return history;
}

const history = await loadHistory();
await writeFile(output, JSON.stringify({ history }));
console.log(`Bundled ${history.length} BTC observations through ${new Date(history.at(-1).t).toISOString().slice(0, 10)}.`);
