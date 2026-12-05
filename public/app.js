const SYMBOLS = ['INFY', 'TCS', 'RELIANCE', 'HDFCBANK'];
const previousPrices = new Map();
const cardRefs = new Map();
let currentHoldings = {};

// DOM references
const cashEl = document.getElementById('cash-balance');
const activeCountEl = document.getElementById('active-rules-count');
const holdingsEl = document.getElementById('holdings-summary');
const wsDot = document.getElementById('ws-dot');
const wsStatus = document.getElementById('ws-status');
const feedModeDot = document.getElementById('feed-mode-dot');
const feedModeText = document.getElementById('feed-mode-text');
const marketGrid = document.getElementById('market-grid');
const ruleForm = document.getElementById('rule-form');
const ruleTypeSelect = document.getElementById('rule-type');
const limitFields = document.getElementById('limit-fields');
const volatilityFields = document.getElementById('volatility-fields');
const qtyInput = document.getElementById('quantity');
const targetInput = document.getElementById('target-price');
const thresholdInput = document.getElementById('threshold-percent');
const activeRulesList = document.getElementById('active-rules-list');
const ledgerBody = document.getElementById('ledger-body');
const toastContainer = document.getElementById('toast-container');

function formatINR(value) {
  return `₹${Number(value).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function showToast(title, message, variant = 'info') {
  const styles = {
    success: 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200',
    alert: 'border-amber-500/40 bg-amber-950/90 text-amber-200',
    error: 'border-rose-500/40 bg-rose-950/90 text-rose-200',
    info: 'border-sky-500/40 bg-slate-900/95 text-slate-200',
  };

  const toast = document.createElement('div');
  toast.className = `rounded-lg border px-4 py-3 text-xs shadow-lg backdrop-blur transition-opacity duration-300 ${styles[variant] || styles.info}`;
  toast.innerHTML = `
    <div class="font-semibold">${title}</div>
    <div class="mt-0.5 opacity-90">${message}</div>
  `;
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// --- Market Watch Cards ---

function buildMarketCards() {
  for (const symbol of SYMBOLS) {
    const card = document.createElement('article');
    card.className = 'rounded-xl border border-slate-800 bg-slate-900/70 p-4 transition-colors duration-200';
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="text-base font-bold text-white">${symbol}</span>
          <span data-role="holding" class="hidden rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300"></span>
        </div>
        <span data-role="change" class="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-400">0.00%</span>
      </div>
      <div data-role="price" class="mt-3 font-mono text-2xl font-bold text-slate-100">--.--</div>
      <div class="mt-3 flex gap-2">
        <button type="button" data-shock="-3"
          class="flex-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20">
          -3% Crash
        </button>
        <button type="button" data-shock="3"
          class="flex-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20">
          +3% Spike
        </button>
      </div>
    `;

    card.querySelectorAll('button[data-shock]').forEach((btn) => {
      btn.addEventListener('click', () => triggerShock(symbol, Number(btn.dataset.shock)));
    });

    marketGrid.appendChild(card);
    cardRefs.set(symbol, {
      card,
      priceEl: card.querySelector('[data-role="price"]'),
      changeEl: card.querySelector('[data-role="change"]'),
      holdingEl: card.querySelector('[data-role="holding"]'),
      flashTimer: null,
    });
  }
}

function flashCard(refs, direction) {
  clearTimeout(refs.flashTimer);
  refs.card.classList.remove('border-emerald-500/70', 'bg-emerald-950/30', 'border-rose-500/70', 'bg-rose-950/30');

  if (direction === 'up') {
    refs.card.classList.add('border-emerald-500/70', 'bg-emerald-950/30');
  } else if (direction === 'down') {
    refs.card.classList.add('border-rose-500/70', 'bg-rose-950/30');
  }

  refs.flashTimer = setTimeout(() => {
    refs.card.classList.remove('border-emerald-500/70', 'bg-emerald-950/30', 'border-rose-500/70', 'bg-rose-950/30');
  }, 260);
}

function updateMarketTick({ symbol, price }) {
  const refs = cardRefs.get(symbol);
  if (!refs) return;

  const prev = previousPrices.get(symbol);
  previousPrices.set(symbol, price);
  refs.priceEl.textContent = formatINR(price);

  if (prev === undefined || price === prev) {
    refs.changeEl.textContent = '0.00%';
    refs.changeEl.className = 'rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-400';
    return;
  }

  const pct = ((price - prev) / prev) * 100;
  const isUp = price > prev;
  refs.changeEl.textContent = `${isUp ? '+' : ''}${pct.toFixed(2)}%`;
  refs.changeEl.className = isUp
    ? 'rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-xs text-emerald-400'
    : 'rounded bg-rose-500/15 px-2 py-0.5 font-mono text-xs text-rose-400';
  refs.priceEl.className = isUp
    ? 'mt-3 font-mono text-2xl font-bold text-emerald-400'
    : 'mt-3 font-mono text-2xl font-bold text-rose-400';

  flashCard(refs, isUp ? 'up' : 'down');
}

// --- REST Actions ---

async function triggerShock(symbol, percentChange) {
  try {
    const res = await fetch('/api/shock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, percentChange }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Shock failed');
  } catch (err) {
    showToast('Shock Error', err.message, 'error');
  }
}

async function cancelRule(id) {
  try {
    const res = await fetch(`/api/orders/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to cancel rule');
    showToast('Rule Cancelled', `${data.order.symbol} rule removed.`, 'info');
    await refreshState();
  } catch (err) {
    showToast('Cancel Failed', err.message, 'error');
  }
}

function renderActiveRules(rules) {
  activeCountEl.textContent = String(rules.length);

  if (rules.length === 0) {
    activeRulesList.innerHTML = '<p class="py-6 text-center text-sm text-slate-500">No active rules. Create a limit order or volatility alert to begin.</p>';
    return;
  }

  activeRulesList.innerHTML = '';
  for (const rule of rules) {
    const row = document.createElement('div');
    row.className = 'flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/80 px-3.5 py-2.5';

    const badgeClass = rule.type === 'LIMIT_ORDER'
      ? (rule.side === 'BUY' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400')
      : 'bg-amber-500/15 text-amber-400';

    const condition = rule.type === 'LIMIT_ORDER'
      ? `${rule.side} ${rule.quantity} ${rule.symbol} if price ${rule.side === 'BUY' ? '≤' : '≥'} ${formatINR(rule.targetPrice)}`
      : `ALERT if ${rule.symbol} moves > ${rule.thresholdPercent}% in 60s`;

    row.innerHTML = `
      <div class="flex items-center gap-2.5">
        <span class="rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass}">${rule.type === 'LIMIT_ORDER' ? rule.side : 'ALERT'}</span>
        <span class="text-sm text-slate-200">${condition}</span>
      </div>
      <button type="button" class="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 transition hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-300">
        Cancel
      </button>
    `;
    row.querySelector('button').addEventListener('click', () => cancelRule(rule.id));
    activeRulesList.appendChild(row);
  }
}

function renderPortfolio({ cashBalance, holdings }) {
  cashEl.textContent = formatINR(cashBalance);
  currentHoldings = holdings || {};

  const entries = Object.entries(currentHoldings);
  holdingsEl.textContent = entries.length > 0
    ? `Holdings: ${entries.map(([sym, qty]) => `${sym} (${qty})`).join(' • ')}`
    : 'Holdings: None';

  for (const symbol of SYMBOLS) {
    const refs = cardRefs.get(symbol);
    const qty = currentHoldings[symbol] || 0;
    if (qty > 0) {
      refs.holdingEl.textContent = `${qty} sh`;
      refs.holdingEl.classList.remove('hidden');
    } else {
      refs.holdingEl.classList.add('hidden');
    }
  }
}

function appendLedgerRow({ timestamp, badge, badgeClass, symbol, details, price }) {
  const emptyRow = document.getElementById('ledger-empty');
  if (emptyRow) emptyRow.remove();

  const tr = document.createElement('tr');
  tr.className = 'hover:bg-slate-800/30';
  tr.innerHTML = `
    <td class="py-2.5 pr-4 font-mono text-xs text-slate-400">${new Date(timestamp).toLocaleTimeString()}</td>
    <td class="py-2.5 pr-4"><span class="rounded px-2 py-0.5 text-[11px] font-semibold ${badgeClass}">${badge}</span></td>
    <td class="py-2.5 pr-4 font-semibold text-white">${symbol}</td>
    <td class="py-2.5 pr-4 text-slate-300">${details}</td>
    <td class="py-2.5 text-right font-mono text-slate-200">${formatINR(price)}</td>
  `;
  ledgerBody.prepend(tr);
}

async function refreshState({ hydrateLedger = false } = {}) {
  const res = await fetch('/api/state');
  const data = await res.json();
  renderPortfolio(data.portfolio);
  renderActiveRules(data.activeOrders);
  if (data.feedMode) setFeedMode(data.feedMode);

  if (hydrateLedger && data.executedTrades.length > 0) {
    for (const trade of data.executedTrades) {
      appendLedgerRow({
        timestamp: trade.timestamp,
        badge: `TRADE ${trade.side}`,
        badgeClass: trade.side === 'BUY' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-sky-500/15 text-sky-400',
        symbol: trade.symbol,
        details: `${trade.quantity} shares • Total ${formatINR(trade.total)}`,
        price: trade.price,
      });
    }
  }
}

// --- Rule Form Handling ---

function syncRuleFormFields() {
  const isLimit = ruleTypeSelect.value === 'LIMIT_ORDER';
  limitFields.classList.toggle('hidden', !isLimit);
  volatilityFields.classList.toggle('hidden', isLimit);

  qtyInput.required = isLimit;
  targetInput.required = isLimit;
  thresholdInput.required = !isLimit;
}

ruleTypeSelect.addEventListener('change', syncRuleFormFields);

ruleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(ruleForm);
  const type = formData.get('type');

  const payload = type === 'LIMIT_ORDER'
    ? {
        type,
        symbol: formData.get('symbol'),
        side: formData.get('side'),
        quantity: Number(formData.get('quantity')),
        targetPrice: Number(formData.get('targetPrice')),
      }
    : {
        type,
        symbol: formData.get('symbol'),
        thresholdPercent: Number(formData.get('thresholdPercent')),
      };

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create rule');

    showToast('Rule Created', `${data.symbol} ${data.type === 'LIMIT_ORDER' ? `${data.side} @ ${formatINR(data.targetPrice)}` : `> ${data.thresholdPercent}% alert`} is active.`, 'info');
    if (type === 'LIMIT_ORDER') targetInput.value = '';
    await refreshState();
  } catch (err) {
    showToast('Order Error', err.message, 'error');
  }
});

// --- WebSocket Connection ---

function setFeedMode(mode) {
  const isLive = mode === 'LIVE YAHOO';
  feedModeDot.className = isLive
    ? 'h-2 w-2 rounded-full bg-sky-400 animate-pulse'
    : 'h-2 w-2 rounded-full bg-amber-400';
  feedModeText.className = isLive
    ? 'tracking-wide text-sky-300'
    : 'tracking-wide text-amber-300';
  feedModeText.textContent = mode || 'SIMULATION';
}

function setWsStatus(state) {
  if (state === 'open') {
    wsDot.className = 'h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse';
    wsStatus.textContent = 'WS Connected';
  } else if (state === 'closed') {
    wsDot.className = 'h-2.5 w-2.5 rounded-full bg-rose-500';
    wsStatus.textContent = 'Disconnected';
  } else {
    wsDot.className = 'h-2.5 w-2.5 rounded-full bg-amber-400';
    wsStatus.textContent = 'Connecting...';
  }
}

function connectWebSocket() {
  setWsStatus('connecting');
  const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${wsProtocol}//${location.host}`);

  socket.addEventListener('open', () => setWsStatus('open'));

  socket.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);

    if (msg.type === 'FEED_MODE') {
      setFeedMode(msg.mode);
      return;
    }

    if (msg.type === 'TICK') {
      if (msg.feedMode) setFeedMode(msg.feedMode);
      updateMarketTick(msg);
      return;
    }

    if (msg.type === 'ORDER_EXECUTED') {
      appendLedgerRow({
        timestamp: msg.executedAt,
        badge: `EXECUTED ${msg.side}`,
        badgeClass: msg.side === 'BUY' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-sky-500/15 text-sky-400',
        symbol: msg.symbol,
        details: `${msg.quantity} shares • Total ${formatINR(msg.trade.total)}`,
        price: msg.executedPrice,
      });
      showToast('Order Executed', `${msg.side} ${msg.quantity} ${msg.symbol} @ ${formatINR(msg.executedPrice)}`, 'success');
      refreshState();
      return;
    }

    if (msg.type === 'ALERT_TRIGGERED') {
      const sign = msg.movePercent > 0 ? '+' : '';
      appendLedgerRow({
        timestamp: msg.executedAt,
        badge: 'ALERT',
        badgeClass: 'bg-amber-500/15 text-amber-400',
        symbol: msg.symbol,
        details: `Moved ${sign}${msg.movePercent}% within 60s (threshold > ${msg.thresholdPercent}%)`,
        price: msg.executedPrice,
      });
      showToast('Volatility Alert', `${msg.symbol} moved ${sign}${msg.movePercent}%!`, 'alert');
      refreshState();
      return;
    }

    if (msg.type === 'ORDER_REJECTED') {
      appendLedgerRow({
        timestamp: msg.executedAt,
        badge: 'REJECTED',
        badgeClass: 'bg-rose-500/15 text-rose-400',
        symbol: msg.symbol,
        details: msg.reason,
        price: msg.executedPrice,
      });
      showToast('Order Rejected', msg.reason, 'error');
      refreshState();
    }
  });

  socket.addEventListener('close', () => {
    setWsStatus('closed');
    setTimeout(connectWebSocket, 2000);
  });

  socket.addEventListener('error', () => socket.close());
}

// --- Boot ---
buildMarketCards();
syncRuleFormFields();
refreshState({ hydrateLedger: true });
connectWebSocket();
