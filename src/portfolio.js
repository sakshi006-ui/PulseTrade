import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orderEngine } from './orderEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SNAPSHOT_PATH = path.resolve(__dirname, '../data/snapshot.json');

const INITIAL_CASH = 100_000; // ₹1,00,000 starting capital

// In-memory portfolio state
const state = {
  cashBalance: INITIAL_CASH,
  holdings: {},
  executedTrades: [],
};

// Serialize async disk writes so rapid ticks never interleave or corrupt JSON
let writeQueue = Promise.resolve();
let persistenceListenerAttached = false;

function getSnapshotPath() {
  return process.env.SNAPSHOT_PATH
    ? path.resolve(process.env.SNAPSHOT_PATH)
    : DEFAULT_SNAPSHOT_PATH;
}

function roundCurrency(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Asynchronously persist { portfolio, activeOrders, executedTrades } to data/snapshot.json
 * using an atomic temp-file write + rename.
 */
export function saveSnapshot() {
  const snapshotPath = getSnapshotPath();
  const payload = JSON.stringify(
    {
      portfolio: {
        cashBalance: state.cashBalance,
        holdings: { ...state.holdings },
      },
      activeOrders: orderEngine.getActiveRules(),
      executedTrades: [...state.executedTrades],
      savedAt: Date.now(),
    },
    null,
    2
  );

  writeQueue = writeQueue
    .then(async () => {
      await fs.mkdir(path.dirname(snapshotPath), { recursive: true });
      const tmpPath = `${snapshotPath}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf8');
      await fs.rename(tmpPath, snapshotPath);
    })
    .catch((err) => {
      console.error('[PERSISTENCE] Failed to write snapshot:', err.message);
    });

  return writeQueue;
}

/**
 * Wait for any queued async snapshot writes to finish (used on graceful shutdown).
 */
export function flushSnapshot() {
  return writeQueue;
}

/**
 * Load persisted portfolio and active rules from data/snapshot.json on server startup,
 * and subscribe to future order-book changes for automatic async persistence.
 */
export async function loadSnapshot() {
  const snapshotPath = getSnapshotPath();

  try {
    const raw = await fs.readFile(snapshotPath, 'utf8');
    const saved = JSON.parse(raw);

    if (typeof saved?.portfolio?.cashBalance === 'number' && Number.isFinite(saved.portfolio.cashBalance)) {
      state.cashBalance = saved.portfolio.cashBalance;
    }
    if (saved?.portfolio?.holdings && typeof saved.portfolio.holdings === 'object') {
      state.holdings = { ...saved.portfolio.holdings };
    }
    if (Array.isArray(saved?.executedTrades)) {
      state.executedTrades = [...saved.executedTrades];
    }

    const restoredCount = orderEngine.restoreRules(saved?.activeOrders);
    console.log(
      `[PERSISTENCE] Restored snapshot: ₹${state.cashBalance}, ${restoredCount} active rule(s), ${state.executedTrades.length} trade(s)`
    );
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('[PERSISTENCE] Could not restore snapshot, starting fresh:', err.message);
    }
  }

  if (!persistenceListenerAttached) {
    orderEngine.events.on('changed', () => {
      saveSnapshot();
    });
    persistenceListenerAttached = true;
  }
}

/**
 * Settle a triggered LIMIT_ORDER against cashBalance and holdings,
 * then persist the updated snapshot asynchronously.
 */
export function settleOrder(executionEvent) {
  const { ruleId, symbol, side, quantity, executedPrice, executedAt } = executionEvent;
  const orderValue = roundCurrency(quantity * executedPrice);

  if (side === 'BUY') {
    if (state.cashBalance < orderValue) {
      const reason = `Insufficient funds: need ₹${orderValue}, have ₹${state.cashBalance}`;
      orderEngine.markRejected(ruleId, reason);
      saveSnapshot();
      return { status: 'REJECTED', reason };
    }

    state.cashBalance = roundCurrency(state.cashBalance - orderValue);
    state.holdings[symbol] = (state.holdings[symbol] ?? 0) + quantity;
  } else if (side === 'SELL') {
    const owned = state.holdings[symbol] ?? 0;
    if (owned < quantity) {
      const reason = `Insufficient shares: need ${quantity} ${symbol}, hold ${owned}`;
      orderEngine.markRejected(ruleId, reason);
      saveSnapshot();
      return { status: 'REJECTED', reason };
    }

    state.cashBalance = roundCurrency(state.cashBalance + orderValue);
    const remaining = owned - quantity;
    if (remaining === 0) {
      delete state.holdings[symbol];
    } else {
      state.holdings[symbol] = remaining;
    }
  } else {
    const reason = `Unsupported order side: ${side}`;
    orderEngine.markRejected(ruleId, reason);
    saveSnapshot();
    return { status: 'REJECTED', reason };
  }

  const trade = {
    ruleId,
    symbol,
    side,
    quantity,
    price: executedPrice,
    total: orderValue,
    timestamp: executedAt,
  };
  state.executedTrades.push(trade);
  saveSnapshot();

  return { status: 'EXECUTED', trade };
}

/**
 * Return a safe snapshot of cashBalance, holdings, and executedTrades.
 */
export function getState() {
  return {
    portfolio: {
      cashBalance: state.cashBalance,
      holdings: { ...state.holdings },
    },
    executedTrades: [...state.executedTrades],
  };
}

/**
 * Reset portfolio back to initial ₹1,00,000 cash (useful for tests/demos).
 */
export function resetPortfolio() {
  state.cashBalance = INITIAL_CASH;
  state.holdings = {};
  state.executedTrades = [];
}

export const portfolio = {
  settleOrder,
  getState,
  resetPortfolio,
  loadSnapshot,
  saveSnapshot,
  flushSnapshot,
};
