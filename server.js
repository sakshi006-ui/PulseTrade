import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { broadcast, getFeedMode, startMarketFeed, triggerShock } from './src/marketFeed.js';
import { orderEngine } from './src/orderEngine.js';
import { portfolio } from './src/portfolio.js';

// Resolve __dirname safely in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- REST API ---

// Health check for cloud deployments (Render, Railway, Fly.io)
app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// Snapshot of portfolio balances, active orders/alerts, and executed trades
app.get('/api/state', (_req, res) => {
  const { portfolio: portfolioSnapshot, executedTrades } = portfolio.getState();
  res.json({
    portfolio: portfolioSnapshot,
    activeOrders: orderEngine.getActiveRules(),
    executedTrades,
    feedMode: getFeedMode(),
  });
});

// Create a LIMIT_ORDER or VOLATILITY_ALERT rule
app.post('/api/orders', (req, res) => {
  try {
    const body = req.body ?? {};
    const payload = {
      ...body,
      ...(body.quantity !== undefined ? { quantity: Number(body.quantity) } : {}),
      ...(body.targetPrice !== undefined ? { targetPrice: Number(body.targetPrice) } : {}),
      ...(body.thresholdPercent !== undefined ? { thresholdPercent: Number(body.thresholdPercent) } : {}),
      ...(body.windowMs !== undefined ? { windowMs: Number(body.windowMs) } : {}),
    };

    const rule = orderEngine.addRule(payload);
    res.status(201).json(rule);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Cancel a pending (ACTIVE) order or alert
app.delete('/api/orders/:id', (req, res) => {
  const result = orderEngine.cancelRule(req.params.id);

  if (result.status === 'NOT_FOUND') {
    return res.status(404).json({ error: 'Order not found' });
  }
  if (result.status === 'NOT_ACTIVE') {
    return res.status(409).json({ error: `Cannot cancel rule in status ${result.rule.status}` });
  }

  res.json({ cancelled: true, order: result.rule });
});

// Trigger a simulated price spike or drop for live demos
app.post('/api/shock', (req, res) => {
  try {
    const { symbol, percentChange } = req.body ?? {};
    const tick = triggerShock(symbol, Number(percentChange));
    res.json({ tick });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- HTTP + WebSocket Server ---

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (socket, req) => {
  console.log(`[WS] Client connected from ${req.socket.remoteAddress} (total: ${wss.clients.size})`);

  socket.on('close', () => {
    console.log(`[WS] Client disconnected (total: ${wss.clients.size})`);
  });

  socket.on('error', (err) => {
    console.error('[WS] Socket error:', err.message);
  });
});

// Settle triggered orders in portfolio and broadcast execution/alert events over WS
orderEngine.events.on('executed', (event) => {
  if (event.ruleType === 'VOLATILITY_ALERT') {
    portfolio.saveSnapshot();
    const payload = { ...event, type: 'ALERT_TRIGGERED' };
    console.log('[ALERT TRIGGERED]', payload);
    broadcast(payload);
    return;
  }

  const outcome = portfolio.settleOrder(event);
  if (outcome.status === 'EXECUTED') {
    const payload = { ...event, type: 'ORDER_EXECUTED', trade: outcome.trade };
    console.log('[ORDER EXECUTED]', payload);
    broadcast(payload);
  } else {
    const payload = { ...event, type: 'ORDER_REJECTED', reason: outcome.reason };
    console.log('[ORDER REJECTED]', payload);
    broadcast(payload);
  }
});

// Restore persisted portfolio + active rules before starting the market feed
await portfolio.loadSnapshot();

// Start hybrid market feed (5s Yahoo Finance NSE polling + 500ms ticks/fallback)
const stopMarketFeed = startMarketFeed(wss, 500);

server.listen(PORT, () => {
  console.log(`PulseTrade server running at http://localhost:${PORT}`);
  console.log(`WebSocket feed listening at ws://localhost:${PORT}`);
});

// Cleanly close timers, sockets, and flush pending snapshot writes on exit
async function shutdown() {
  stopMarketFeed();
  wss.close();
  await portfolio.flushSnapshot();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
