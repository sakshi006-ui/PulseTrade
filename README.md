# PulseTrade — Real-Time Trading Engine & Volatility Simulator

A minimal, event-driven Node.js trading simulator built with `express` and `ws`.

## Quick Start

```bash
npm install
npm start
```

Open `http://localhost:3000`. Use the **-3% Crash** / **+3% Spike** buttons (or `POST /api/shock`) to trigger limit orders and volatility alerts live.

---

## Core Architecture (Interview Notes)

### 1. O(1) In-Memory Order Book (`src/orderEngine.js`)
- Active rules (`LIMIT_ORDER` and `VOLATILITY_ALERT`) are stored in `orderBook: Map<Symbol, Order[]>`.
- When a market tick arrives for a symbol, `evaluateTick(tick)` performs an **O(1) hash lookup** (`orderBook.get(symbol)`) and scans only the rules registered for that symbol—avoiding full scans over unrelated tickers.

### 2. 60-Second Sliding-Window Volatility Queue (`src/orderEngine.js`)
- `priceWindows: Map<Symbol, Array<{ price, timestamp }>>` maintains a chronological queue of recent ticks per symbol.
- On every incoming tick (`now = tick.timestamp`), stale entries with `now - entry.timestamp > 60_000` are evicted from the front (`queue.shift()`).
- The percentage move is computed from the **oldest valid tick remaining in the 60s window** to the current tick price:
  $$\text{move\%} = \frac{P_{\text{current}} - P_{\text{oldest}}}{P_{\text{oldest}}} \times 100$$
  If `|move%| > thresholdPercent`, the `VOLATILITY_ALERT` fires.

### 3. Idempotent Atomic Execution (`src/orderEngine.js` & `src/portfolio.js`)
- **Rule registration idempotency**: Each rule carries a unique `id` and `idempotencyKey`. Submitting the same `idempotencyKey` via `rulesByIdempotencyKey` returns the existing rule instead of creating duplicates.
- **Execution atomicity**: Before emitting `orderEvents.emit('executed', event)`, `evaluateTick` checks `rule.status === 'ACTIVE'` and **synchronously** mutates:
  - `rule.status = 'EXECUTED'`
  - `rule.executedAt = now`
  - `rule.executedPrice = price`
  Even if a rapid or re-entrant tick arrives milliseconds later (or inside an event listener), the rule cannot fire twice.
- **Portfolio settlement**: `portfolio.settleOrder()` verifies `cashBalance >= qty * price` for `BUY` (or `holdings[symbol] >= qty` for `SELL`). If funds or holdings are insufficient, the rule is marked `REJECTED` without mutating balances.

---

## REST API & WebSocket Events

- `GET /api/state` — `{ portfolio, activeOrders, executedTrades }`
- `POST /api/orders` — Create a `LIMIT_ORDER` or `VOLATILITY_ALERT`
- `DELETE /api/orders/:id` — Cancel an `ACTIVE` rule
- `POST /api/shock` — `{ symbol, percentChange }` to simulate a sudden spike or crash
- **WebSocket (`ws://localhost:3000`)** broadcasts `TICK`, `ORDER_EXECUTED`, `ORDER_REJECTED`, and `ALERT_TRIGGERED`.
