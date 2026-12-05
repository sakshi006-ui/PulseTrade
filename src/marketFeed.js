import { WebSocket } from 'ws';
import { orderEngine } from './orderEngine.js';

// Initial fallback base prices (in INR) for our 4 tracked NSE equities
const BASE_PRICES = {
  INFY: 1480,
  TCS: 3890,
  RELIANCE: 2940,
  HDFCBANK: 1680,
};

const YAHOO_POLL_MS = 5_000;
const YAHOO_TIMEOUT_MS = 3_500;
// Keep manual /api/shock demo prices intact briefly before Yahoo re-anchors them
const SHOCK_COOLDOWN_MS = 10_000;

// Mutable state holding the latest price per symbol
const currentPrices = new Map(Object.entries(BASE_PRICES));
const shockCooldownUntil = new Map();

// Active feed mode: 'LIVE YAHOO' when Yahoo Finance responds, otherwise 'SIMULATION'
let feedMode = 'SIMULATION';

// Module-level references to the active WebSocketServer and timers
let activeWss = null;
let tickTimer = null;
let yahooTimer = null;
let feedRunId = 0;

function roundPrice(value) {
  return Math.round(value * 100) / 100;
}

function applyPercentChange(price, percentChange) {
  const nextPrice = price * (1 + percentChange / 100);
  return roundPrice(Math.max(0.01, nextPrice));
}

/**
 * Broadcast a JSON payload to every currently open WebSocket client.
 */
export function broadcast(payload) {
  if (!activeWss) return;

  const message = JSON.stringify(payload);
  for (const client of activeWss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function setFeedMode(nextMode) {
  if (feedMode === nextMode) return;
  feedMode = nextMode;
  console.log(`[FEED] Mode switched to ${feedMode}`);
  broadcast({ type: 'FEED_MODE', mode: feedMode });
}

export function getFeedMode() {
  return feedMode;
}

function createTick(symbol, price) {
  return {
    type: 'TICK',
    symbol,
    price,
    timestamp: Date.now(),
    feedMode,
  };
}

/**
 * Create a tick, evaluate active order/alert rules synchronously, and broadcast it.
 */
function publishTick(symbol, price) {
  const tick = createTick(symbol, price);
  orderEngine.evaluateTick(tick);
  broadcast(tick);
  return tick;
}

/**
 * Fetch a single NSE quote from Yahoo Finance's public chart endpoint.
 * Returns a rounded INR price or null if unreachable/invalid.
 */
async function fetchYahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}.NS?interval=1m&range=1d`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(YAHOO_TIMEOUT_MS),
  });
  if (!res.ok) return null;

  const data = await res.json();
  const marketPrice = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
  if (typeof marketPrice !== 'number' || !Number.isFinite(marketPrice) || marketPrice <= 0) {
    return null;
  }
  return roundPrice(marketPrice);
}

/**
 * Poll Yahoo Finance for all tracked symbols every 5s.
 * Updates live prices when reachable, or falls back cleanly to SIMULATION.
 */
export async function syncYahooQuotes() {
  const runId = feedRunId;
  const symbols = Array.from(currentPrices.keys());
  const results = await Promise.allSettled(symbols.map((sym) => fetchYahooQuote(sym)));
  if (runId !== feedRunId) return false;

  let anySuccess = false;
  const now = Date.now();

  results.forEach((result, index) => {
    if (result.status !== 'fulfilled' || result.value === null) return;
    anySuccess = true;

    const symbol = symbols[index];
    const cooldownEnd = shockCooldownUntil.get(symbol) ?? 0;
    if (now < cooldownEnd) return;

    currentPrices.set(symbol, result.value);
    publishTick(symbol, result.value);
  });

  setFeedMode(anySuccess ? 'LIVE YAHOO' : 'SIMULATION');
  return anySuccess;
}

/**
 * Simulate a sudden price spike or drop for a given symbol (e.g., +5 or -7.5).
 * Updates the internal price and immediately evaluates + broadcasts the tick.
 */
export function triggerShock(symbol, percentChange) {
  const key = String(symbol).toUpperCase();
  if (!currentPrices.has(key)) {
    throw new Error(`Unknown symbol: ${symbol}`);
  }
  if (typeof percentChange !== 'number' || !Number.isFinite(percentChange)) {
    throw new Error(`Invalid percentChange: ${percentChange}`);
  }

  shockCooldownUntil.set(key, Date.now() + SHOCK_COOLDOWN_MS);
  const updatedPrice = applyPercentChange(currentPrices.get(key), percentChange);
  currentPrices.set(key, updatedPrice);

  return publishTick(key, updatedPrice);
}

export function getPrices() {
  return Object.fromEntries(currentPrices);
}

/**
 * Start the hybrid market feed:
 * - Polls Yahoo Finance NSE quotes every 5 seconds when reachable
 * - Emits 500ms ticks (micro-blended in LIVE YAHOO mode, full simulation on fallback)
 */
export function startMarketFeed(wss, intervalMs = 500) {
  activeWss = wss;
  const runId = ++feedRunId;

  // Send current feed mode and latest known price per symbol to newly connected clients
  wss.on('connection', (socket) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'FEED_MODE', mode: feedMode }));
    }
    for (const [symbol, price] of currentPrices.entries()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(createTick(symbol, price)));
      }
    }
  });

  if (tickTimer) clearInterval(tickTimer);
  if (yahooTimer) clearInterval(yahooTimer);

  // Kick off initial Yahoo check immediately (non-blocking), then poll every 5s
  syncYahooQuotes().catch(() => setFeedMode('SIMULATION'));
  yahooTimer = setInterval(() => {
    syncYahooQuotes().catch(() => setFeedMode('SIMULATION'));
  }, YAHOO_POLL_MS);

  tickTimer = setInterval(() => {
    // Tighter micro-jitter when anchored to Yahoo; standard ±0.3% walk in simulation
    const maxStep = feedMode === 'LIVE YAHOO' ? 0.05 : 0.3;

    for (const [symbol, price] of currentPrices.entries()) {
      const randomPercent = (Math.random() * (maxStep * 2)) - maxStep;
      const updatedPrice = applyPercentChange(price, randomPercent);
      currentPrices.set(symbol, updatedPrice);

      publishTick(symbol, updatedPrice);
    }
  }, intervalMs);

  return () => {
    if (runId === feedRunId) feedRunId += 1;
    clearInterval(tickTimer);
    clearInterval(yahooTimer);
    tickTimer = null;
    yahooTimer = null;
    activeWss = null;
  };
}
