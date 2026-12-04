import { orderEngine } from './orderEngine.js';

const INITIAL_CASH = 100_000; // ₹1,00,000 starting capital

// In-memory portfolio state
const state = {
  cashBalance: INITIAL_CASH,
  holdings: {},
  executedTrades: [],
};

function roundCurrency(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Settle a triggered LIMIT_ORDER against cashBalance and holdings.
 * Marks the rule REJECTED if funds or shares are insufficient.
 */
export function settleOrder(executionEvent) {
  const { ruleId, symbol, side, quantity, executedPrice, executedAt } = executionEvent;
  const orderValue = roundCurrency(quantity * executedPrice);

  if (side === 'BUY') {
    if (state.cashBalance < orderValue) {
      const reason = `Insufficient funds: need ₹${orderValue}, have ₹${state.cashBalance}`;
      orderEngine.markRejected(ruleId, reason);
      return { status: 'REJECTED', reason };
    }

    state.cashBalance = roundCurrency(state.cashBalance - orderValue);
    state.holdings[symbol] = (state.holdings[symbol] ?? 0) + quantity;
  } else if (side === 'SELL') {
    const owned = state.holdings[symbol] ?? 0;
    if (owned < quantity) {
      const reason = `Insufficient shares: need ${quantity} ${symbol}, hold ${owned}`;
      orderEngine.markRejected(ruleId, reason);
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
};
