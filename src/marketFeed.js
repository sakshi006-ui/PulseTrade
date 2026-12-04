import { WebSocket } from 'ws';
import { orderEngine } from './orderEngine.js';

// Initial base prices (in INR) for our 4 tracked equities
const BASE_PRICES = {
  INFY: 1480,
  TCS: 3890,
  RELIANCE: 2940,
  HDFCBANK: 1680,
};

// Mutable state holding the latest price per symbol
const currentPrices = new Map(Object.entries(BASE_PRICES));

// Module-level reference to the active WebSocketServer so helpers can broadcast
let activeWss = null;
let tickTimer = null;

/**
 * Round a number to 2 decimal places (standard currency precision).
 */
function roundPrice(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Compute a new price after applying a percentage change, floored at 0.01.
 */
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

/**
 * Build a standardized TICK event object.
 */
function createTick(symbol, price) {
  return {
    type: 'TICK',
    symbol,
    price,
    timestamp: Date.now(),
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

  const updatedPrice = applyPercentChange(currentPrices.get(key), percentChange);
  currentPrices.set(key, updatedPrice);

  return publishTick(key, updatedPrice);
}

/**
 * Return a plain object snapshot of current prices (useful for initial sync or debugging).
 */
export function getPrices() {
  return Object.fromEntries(currentPrices);
}

/**
 * Start the 500ms simulated market feed and attach it to a WebSocketServer.
 * Sends an initial tick per symbol to newly connected clients so the UI renders immediately.
 */
export function startMarketFeed(wss, intervalMs = 500) {
  activeWss = wss;

  // Send the latest known price for each symbol as soon as a client connects
  wss.on('connection', (socket) => {
    for (const [symbol, price] of currentPrices.entries()) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(createTick(symbol, price)));
      }
    }
  });

  // Avoid duplicate intervals if startMarketFeed is called more than once
  if (tickTimer) clearInterval(tickTimer);

  tickTimer = setInterval(() => {
    for (const [symbol, price] of currentPrices.entries()) {
      // Uniform random move between -0.3% and +0.3%
      const randomPercent = (Math.random() * 0.6) - 0.3;
      const updatedPrice = applyPercentChange(price, randomPercent);
      currentPrices.set(symbol, updatedPrice);

      publishTick(symbol, updatedPrice);
    }
  }, intervalMs);

  return () => {
    clearInterval(tickTimer);
    tickTimer = null;
    activeWss = null;
  };
}
