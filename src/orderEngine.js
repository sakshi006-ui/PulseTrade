import crypto from 'node:crypto';
import EventEmitter from 'node:events';

const DEFAULT_WINDOW_MS = 60_000;

// O(1) lookup by symbol: Map<Symbol, Order[]>
const orderBook = new Map();

// Sliding-window tick history per symbol: Map<Symbol, Array<{ price, timestamp }>>
const priceWindows = new Map();

// Track seen idempotencyKeys so duplicate submissions never create duplicate rules
const rulesByIdempotencyKey = new Map();

// Event bus for downstream consumers (logs, WebSocket notifications, etc.)
export const orderEvents = new EventEmitter();

/**
 * Normalize and validate a rule, returning a stored Order/Alert object.
 * If an identical idempotencyKey was already registered, returns the existing rule.
 */
export function addRule(input) {
  const symbol = String(input.symbol || '').toUpperCase();
  if (!symbol) throw new Error('Rule requires a symbol');

  const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
  if (rulesByIdempotencyKey.has(idempotencyKey)) {
    return rulesByIdempotencyKey.get(idempotencyKey);
  }

  const baseRule = {
    id: crypto.randomUUID(),
    idempotencyKey,
    type: input.type,
    symbol,
    status: 'ACTIVE',
    createdAt: Date.now(),
    executedAt: null,
    executedPrice: null,
  };

  let rule;
  if (input.type === 'LIMIT_ORDER') {
    const side = String(input.side || '').toUpperCase();
    if (side !== 'BUY' && side !== 'SELL') {
      throw new Error(`Invalid LIMIT_ORDER side: ${input.side}`);
    }
    if (typeof input.quantity !== 'number' || input.quantity <= 0) {
      throw new Error(`Invalid LIMIT_ORDER quantity: ${input.quantity}`);
    }
    if (typeof input.targetPrice !== 'number' || input.targetPrice <= 0) {
      throw new Error(`Invalid LIMIT_ORDER targetPrice: ${input.targetPrice}`);
    }
    rule = {
      ...baseRule,
      side,
      quantity: input.quantity,
      targetPrice: input.targetPrice,
    };
  } else if (input.type === 'VOLATILITY_ALERT') {
    if (typeof input.thresholdPercent !== 'number' || input.thresholdPercent <= 0) {
      throw new Error(`Invalid VOLATILITY_ALERT thresholdPercent: ${input.thresholdPercent}`);
    }
    rule = {
      ...baseRule,
      thresholdPercent: input.thresholdPercent,
      windowMs: input.windowMs ?? DEFAULT_WINDOW_MS,
    };
  } else {
    throw new Error(`Unsupported rule type: ${input.type}`);
  }

  const bucket = orderBook.get(symbol) ?? [];
  bucket.push(rule);
  orderBook.set(symbol, bucket);
  rulesByIdempotencyKey.set(idempotencyKey, rule);
  orderEvents.emit('changed');

  return rule;
}

/**
 * Append the new tick to the symbol's sliding window and evict ticks older than 60s.
 * Returns the oldest tick still in the window (or null if empty).
 */
function updateSlidingWindow(symbol, price, now, windowMs = DEFAULT_WINDOW_MS) {
  const queue = priceWindows.get(symbol) ?? [];

  // Evict entries older than the 60-second sliding window
  while (queue.length > 0 && now - queue[0].timestamp > windowMs) {
    queue.shift();
  }

  queue.push({ price, timestamp: now });
  priceWindows.set(symbol, queue);

  return queue[0];
}

/**
 * Evaluate whether a single rule's trigger condition is satisfied for the current tick.
 */
function checkCondition(rule, price, windowMovePercent) {
  if (rule.type === 'LIMIT_ORDER') {
    return rule.side === 'BUY'
      ? price <= rule.targetPrice
      : price >= rule.targetPrice;
  }

  if (rule.type === 'VOLATILITY_ALERT') {
    return Math.abs(windowMovePercent) > rule.thresholdPercent;
  }

  return false;
}

/**
 * Evaluate an incoming price tick against all active rules for that symbol.
 * Marks matching rules EXECUTED synchronously before emitting events for idempotency.
 */
export function evaluateTick(tick) {
  const symbol = String(tick.symbol).toUpperCase();
  const now = tick.timestamp ?? Date.now();
  const price = tick.price;

  // Update the 60s sliding-window queue for every tick, even if no alert is active yet
  const oldestTick = updateSlidingWindow(symbol, price, now, DEFAULT_WINDOW_MS);
  const windowMovePercent = oldestTick && oldestTick.price > 0
    ? ((price - oldestTick.price) / oldestTick.price) * 100
    : 0;

  // O(1) lookup of rules registered for this symbol
  const rules = orderBook.get(symbol);
  if (!rules || rules.length === 0) return [];

  const executions = [];

  for (const rule of rules) {
    // Guard against re-execution (idempotency check)
    if (rule.status !== 'ACTIVE') continue;

    // For custom windowMs on alerts, check against the current queue's oldest valid tick
    let movePct = windowMovePercent;
    if (rule.type === 'VOLATILITY_ALERT' && rule.windowMs !== DEFAULT_WINDOW_MS) {
      const queue = priceWindows.get(symbol) ?? [];
      const firstInRuleWindow = queue.find((entry) => now - entry.timestamp <= rule.windowMs);
      movePct = firstInRuleWindow && firstInRuleWindow.price > 0
        ? ((price - firstInRuleWindow.price) / firstInRuleWindow.price) * 100
        : 0;
    }

    if (!checkCondition(rule, price, movePct)) continue;

    // Atomic synchronous state transition BEFORE emitting any event
    rule.status = 'EXECUTED';
    rule.executedAt = now;
    rule.executedPrice = price;

    const event = {
      type: 'EXECUTED',
      ruleId: rule.id,
      idempotencyKey: rule.idempotencyKey,
      ruleType: rule.type,
      symbol: rule.symbol,
      executedPrice: price,
      executedAt: now,
      ...(rule.type === 'LIMIT_ORDER'
        ? { side: rule.side, quantity: rule.quantity, targetPrice: rule.targetPrice }
        : { thresholdPercent: rule.thresholdPercent, movePercent: Number(movePct.toFixed(2)) }),
    };

    executions.push(event);
    orderEvents.emit('executed', event);
  }

  return executions;
}

/**
 * Inspect rules in the order book (optionally filtered by symbol).
 */
export function getRules(symbol) {
  if (symbol) {
    return [...(orderBook.get(String(symbol).toUpperCase()) ?? [])];
  }
  return Array.from(orderBook.values()).flat();
}

/**
 * Return only rules still waiting to trigger.
 */
export function getActiveRules() {
  return getRules().filter((rule) => rule.status === 'ACTIVE');
}

/**
 * Find a single rule by its id.
 */
export function getRuleById(id) {
  for (const rules of orderBook.values()) {
    const match = rules.find((rule) => rule.id === id);
    if (match) return match;
  }
  return null;
}

/**
 * Cancel an ACTIVE rule so it will no longer evaluate on incoming ticks.
 */
export function cancelRule(id) {
  const rule = getRuleById(id);
  if (!rule) return { status: 'NOT_FOUND' };
  if (rule.status !== 'ACTIVE') return { status: 'NOT_ACTIVE', rule };

  rule.status = 'CANCELLED';
  rule.cancelledAt = Date.now();
  orderEvents.emit('changed');
  return { status: 'CANCELLED', rule };
}

/**
 * Mark an order as REJECTED (e.g. insufficient funds or shares during settlement).
 */
export function markRejected(id, reason) {
  const rule = getRuleById(id);
  if (!rule) return null;
  rule.status = 'REJECTED';
  rule.rejectionReason = reason;
  return rule;
}

/**
 * Inspect the current sliding-window queue for a symbol.
 */
export function getPriceWindow(symbol) {
  return [...(priceWindows.get(String(symbol).toUpperCase()) ?? [])];
}

/**
 * Re-hydrate ACTIVE rules from a persisted snapshot without re-emitting 'changed'.
 */
export function restoreRules(savedRules = []) {
  if (!Array.isArray(savedRules)) return 0;

  let restored = 0;
  for (const item of savedRules) {
    if (!item || item.status !== 'ACTIVE' || !item.symbol || !item.id) continue;
    const key = item.idempotencyKey || item.id;
    if (rulesByIdempotencyKey.has(key)) continue;

    const symbol = String(item.symbol).toUpperCase();
    const rule = { ...item, symbol, idempotencyKey: key };
    const bucket = orderBook.get(symbol) ?? [];
    bucket.push(rule);
    orderBook.set(symbol, bucket);
    rulesByIdempotencyKey.set(key, rule);
    restored += 1;
  }
  return restored;
}

/**
 * Clear all rules and price windows (handy for tests and demos).
 */
export function resetEngine() {
  orderBook.clear();
  priceWindows.clear();
  rulesByIdempotencyKey.clear();
}

export const orderEngine = {
  addRule,
  evaluateTick,
  getRules,
  getActiveRules,
  getRuleById,
  cancelRule,
  markRejected,
  restoreRules,
  getPriceWindow,
  resetEngine,
  events: orderEvents,
};
