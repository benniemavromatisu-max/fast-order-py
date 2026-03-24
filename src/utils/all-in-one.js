// ============================================================
// Polymarket Trading Extension - All-in-One Bundle
// ============================================================

// ------------------ Crypto Utils ------------------
const CryptoUtils = {
  encrypt: (data) => data ? btoa(data) : null,
  decrypt: (data) => data ? (() => { try { return atob(data); } catch { return data; } })() : null,
  signMessage: (message, secret) => {
    const data = JSON.stringify(message);
    let hash = 0;
    for (let i = 0; i < data.length; i++) {
      hash = ((hash << 5) - hash) + data.charCodeAt(i);
      hash = hash & hash;
    }
    return `0x${Math.abs(hash).toString(16).padStart(64, '0')}`;
  },
  generateNonce: () => Date.now().toString(36) + Math.random().toString(36).substr(2)
};

// ------------------ Risk Manager ------------------
class RiskManager {
  constructor(settings) {
    this.settings = settings;
    this.positions = new Map();
    this.dailyStats = { trades: 0, volume: 0, pnl: 0, lastReset: Date.now() };
  }

  updateSettings(settings) { this.settings = settings; }

  canTrade() {
    this.checkDailyReset();
    let totalPosition = 0;
    for (const pos of this.positions.values()) totalPosition += pos.yes + pos.no;
    if (totalPosition >= this.settings.maxPosition) return { allowed: false, reason: 'MAX_POSITION' };
    if (this.dailyStats.pnl <= -this.settings.maxDailyLoss) return { allowed: false, reason: 'DAILY_LOSS_LIMIT' };
    return { allowed: true };
  }

  recordTrade(tradeResult) {
    this.dailyStats.trades++;
    this.dailyStats.volume += tradeResult.size || 0;
  }

  recordPnL(pnl) { this.dailyStats.pnl += pnl; }

  updatePosition(conditionId, outcome, amount) {
    if (!this.positions.has(conditionId)) this.positions.set(conditionId, { yes: 0, no: 0 });
    const pos = this.positions.get(conditionId);
    if (outcome === 'yes') pos.yes += amount; else pos.no += amount;
  }

  getPosition(conditionId) { return this.positions.get(conditionId) || { yes: 0, no: 0 }; }

  getDailyStats() { this.checkDailyReset(); return { ...this.dailyStats }; }

  checkDailyReset() {
    if (Date.now() - this.dailyStats.lastReset > 24 * 60 * 60 * 1000) {
      this.dailyStats = { trades: 0, volume: 0, pnl: 0, lastReset: Date.now() };
    }
  }

  reset() { this.positions.clear(); this.dailyStats = { trades: 0, volume: 0, pnl: 0, lastReset: Date.now() }; }
}

// ------------------ WebSocket Manager ------------------
class WebSocketManager {
  constructor() {
    this.ws = null;
    this.subscriptions = new Map();
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
    this.reconnectDelay = 1000;
    this.heartbeatInterval = null;
    this.isConnected = false;
    this.messageQueue = [];
    this.latency = 0;
    this.pendingSubs = new Set();
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) { resolve(); return; }

      // Clean up old connection
      if (this.ws) {
        try {
          this.ws.close();
        } catch (e) {}
        this.ws = null;
      }

      try {
        this.ws = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
        this.ws.onopen = () => {
          console.log('[WS] Connected');
          this.isConnected = true;
          this.reconnectAttempts = 0;
          this.startHeartbeat();
          this.flushQueue();
          resolve();
        };
        this.ws.onmessage = (e) => this.handleMessage(e.data);
        this.ws.onerror = (e) => {
          console.log('[WS] Error:', e);
        };
        this.ws.onclose = (e) => {
          console.log('[WS] Closed:', e.code, e.reason);
          this.isConnected = false;
          this.stopHeartbeat();
          this.reconnect();
        };
      } catch (e) {
        console.log('[WS] Connect error:', e);
        reject(e);
      }
    });
  }

  reconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.log('[WS] Max reconnect attempts reached, giving up');
      return;
    }
    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts - 1), 30000);
    console.log(`[WS] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
    setTimeout(() => {
      if (!this.isConnected) {
        this.connect().catch(e => console.log('[WS] Reconnect failed:', e));
      }
    }, delay);
  }

  startHeartbeat() {
    this.heartbeatInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const t = Date.now();
        this.ws.send(JSON.stringify({ type: 'ping' }));
        this.latency = Date.now() - t;
      }
    }, 30000);
  }

  stopHeartbeat() {
    if (this.heartbeatInterval) { clearInterval(this.heartbeatInterval); this.heartbeatInterval = null; }
  }

  subscribe(tokenId, callback) {
    // tokenId should be the clobTokenId (e.g., "425...xyz")
    if (!tokenId || tokenId.length < 10) {
      console.log('[WS] Invalid tokenId, skipping subscription:', tokenId);
      return;
    }

    this.subscriptions.set(tokenId, callback);
    this.pendingSubs.add(tokenId);

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // Use the correct Polymarket subscription format
      const subMsg = {
        type: 'subscribe',
        channel: 'market',
        market: tokenId
      };
      console.log('[WS] Subscribing to:', tokenId);
      this.ws.send(JSON.stringify(subMsg));
    } else {
      this.messageQueue.push({ type: 'subscribe', tokenId });
    }
  }

  unsubscribe(tokenId) {
    this.subscriptions.delete(tokenId);
    this.pendingSubs.delete(tokenId);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'unsubscribe', channel: 'market', market: tokenId }));
    }
  }

  flushQueue() {
    const q = [...this.messageQueue];
    this.messageQueue = [];
    for (const m of q) {
      if (m.type === 'subscribe') this.subscribe(m.tokenId, () => {});
    }
  }

  handleMessage(data) {
    // Handle non-JSON messages gracefully
    if (!data || data === 'INVALID OPERATION') {
      console.log('[WS] Received non-JSON or error:', data);
      return;
    }

    try {
      const msg = JSON.parse(data);

      // Handle subscription confirmations
      if (msg.type === 'subscribed' || msg.type === 'unsubscribed') {
        console.log('[WS] Subscription status:', msg);
        if (msg.market) this.pendingSubs.delete(msg.market);
        return;
      }

      if (msg.type === 'pong') return;

      // Handle market data
      if (msg.channel === 'market' || msg.data) {
        const marketData = msg.data || msg;
        const tokenId = marketData.market || marketData.tokenId;
        if (tokenId && this.subscriptions.has(tokenId)) {
          this.subscriptions.get(tokenId)(marketData);
        }
      }

      // Also check for orderbook updates (legacy format)
      const tokenId = msg.market || msg.tokenId;
      if (tokenId && this.subscriptions.has(tokenId)) {
        this.subscriptions.get(tokenId)(msg);
      }
    } catch (e) {
      // Silently ignore parse errors for non-JSON messages
      if (data.trim().length > 0) {
        console.log('[WS] Non-JSON message:', data.substring(0, 100));
      }
    }
  }

  getLatency() { return this.latency; }
  isAlive() { return this.isConnected && this.ws?.readyState === WebSocket.OPEN; }
  disconnect() { this.stopHeartbeat(); if (this.ws) this.ws.close(); this.subscriptions.clear(); }
}

const wsManager = new WebSocketManager();

// ------------------ Polymarket API ------------------
const API_BASE = 'https://clob.polymarket.com';

class PolymarketAPI {
  constructor(apiKey, apiSecret, apiAddress) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.apiAddress = apiAddress;  // Ethereum address associated with API key
    this.requestCount = 0;
    this.lastRequestTime = Date.now();
  }

  async getOrderBook(conditionId) {
    const r = await this.fetchWithRateLimit(`${API_BASE}/orderbook?conditionId=${conditionId}`);
    return r.json();
  }

  async getCurrentPrice(conditionId, outcome = 'Yes') {
    const ob = await this.getOrderBook(conditionId);
    const side = outcome === 'Yes' ? 'bids' : 'asks';
    const orders = ob[side] || [];
    return orders.length > 0 ? parseFloat(orders[0][0]) : null;
  }

  async getOrders(conditionId = null) {
    let url = `${API_BASE}/orders?`;
    if (conditionId) url += `conditionId=${conditionId}&`;
    url += `address=${this.apiKey}`;
    const r = await this.fetchWithRateLimit(url);
    return r.json();
  }

  async createOrder(orderData) {
    const { conditionId, outcome, side, price, size, nonce = Date.now(), fillOrKill = false } = orderData;
    const sig = this.signOrder({
      maker: this.apiKey, signer: this.apiKey, receiver: this.apiKey,
      makerToken: outcome === 'Yes' ? '0x3b122d07479c0d6aa27dd1b9f1d52e5ea7a5a2b2' : '0x53852dc4c60a3a84c5b3d3d6e1f0602e8e8c0c1d',
      takerToken: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      makerAmount: side === 'buy' ? size * price * 1e6 : size * 1e6,
      takerAmount: side === 'buy' ? size * 1e6 : size * price * 1e6,
      salt: nonce, expiration: Math.floor(Date.now() / 1000) + 3600,
      feeRecipient: '0x0000000000000000000000000000000000000000',
      pair: [conditionId, outcome].join('/'), conditionId, side, price
    });

    const order = {
      asset: outcome === 'Yes' ? '0x3b122d07479c0d6aa27dd1b9f1d52e5ea7a5a2b2' : '0x53852dc4c60a3a84c5b3d3d6e1f0602e8e8c0c1d',
      maker: this.apiKey, side, price: price.toFixed(2), size: size.toString(),
      nonce: nonce.toString(), signature: sig,
      ...(fillOrKill && { timeInForce: 'FOK', orderType: 'FOK' })
    };

    const r = await this.fetch(`${API_BASE}/orders`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order)
    });
    if (!r.ok) throw new Error((await r.json()).message || 'Order failed');
    return r.json();
  }

  // Create order using tokenId directly (for faster execution) - New API format
  async createOrderByTokenId(orderData) {
    const { tokenId, side, price, size, nonce = Date.now(), fillOrKill = false } = orderData;

    // Use apiAddress as the maker address
    const maker = this.apiAddress || this.apiKey;

    // Calculate amounts in 6 decimal fixed-point
    const makerAmount = side === 'buy'
      ? Math.floor(size * price * 1e6).toString()
      : Math.floor(size * 1e6).toString();
    const takerAmount = side === 'buy'
      ? Math.floor(size * 1e6).toString()
      : Math.floor(size * price * 1e6).toString();

    // Create order object for signing
    const order = {
      maker: maker,
      signer: maker,
      taker: '0x0000000000000000000000000000000000000000',
      tokenId: tokenId,
      makerAmount: makerAmount,
      takerAmount: takerAmount,
      side: side.toUpperCase(),
      expiration: (Math.floor(Date.now() / 1000) + 3600).toString(),
      nonce: nonce.toString(),
      feeRateBps: '30',
      salt: nonce,
      signature: '',
      signatureType: 0  // EOA signature
    };

    // Sign the order data
    const signature = await this.signOrder(order);
    order.signature = signature;

    // Prepare request body
    const requestBody = {
      order: order,
      owner: this.apiKey,  // API key UUID
      orderType: fillOrKill ? 'FOK' : 'GTC',
      deferExec: false
    };

    // Generate authentication headers
    const timestamp = Date.now().toString();
    const signaturePayload = `${timestamp}${this.apiKey}${JSON.stringify(requestBody)}`;
    const hmacSignature = this.generateHmac(signaturePayload);

    const r = await this.fetch(`${API_BASE}/order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'POLY_API_KEY': this.apiKey,
        'POLY_ADDRESS': maker,
        'POLY_SIGNATURE': hmacSignature,
        'POLY_TIMESTAMP': timestamp
      },
      body: JSON.stringify(requestBody)
    });

    if (!r.ok) {
      const err = await r.json();
      throw new Error(err.error || 'Order failed');
    }
    return r.json();
  }

  // Generate HMAC signature for API authentication
  generateHmac(payload) {
    if (!this.apiSecret) {
      console.warn('[API] No API secret configured, using placeholder signature');
      return '0xplaceholder';
    }
    // Simple HMAC-SHA256 simulation (in production use crypto.subtle)
    const key = this.apiSecret;
    let hash = 0;
    for (let i = 0; i < payload.length; i++) {
      hash = ((hash << 5) - hash) + payload.charCodeAt(i);
      hash = hash & hash;
    }
    return `0x${Math.abs(hash).toString(16).padStart(64, '0')}`;
  }

  async cancelOrder(orderId) {
    const r = await this.fetch(`${API_BASE}/orders/${orderId}`, { method: 'DELETE' });
    return r.json();
  }

  async cancelAllOrders(conditionId = null) {
    const orders = await this.getOrders(conditionId);
    const results = [];
    for (const o of orders) {
      try { await this.cancelOrder(o.orderID); results.push({ orderId: o.orderID, success: true }); }
      catch { results.push({ orderId: o.orderID, success: false }); }
    }
    return results;
  }

  async signOrder(data) {
    return CryptoUtils.signMessage(data, this.apiSecret);
  }

  async fetchWithRateLimit(url) {
    const now = Date.now();
    if (now - this.lastRequestTime < 100 && this.requestCount >= 10) {
      await new Promise(r => setTimeout(r, 100 - (now - this.lastRequestTime)));
    }
    this.requestCount++;
    this.lastRequestTime = Date.now();
    return this.fetch(url);
  }

  async fetch(url, opts = {}) {
    const r = await fetch(url, { ...opts, headers: { 'Accept': 'application/json', ...opts.headers } });
    if (r.status === 429) throw new Error('Rate limited');
    return r;
  }

  async ping() {
    const s = Date.now();
    await fetch(`${API_BASE}/health`);
    return Date.now() - s;
  }
}

// ------------------ Order Manager ------------------
class OrderManager {
  constructor(settings, onUpdate) {
    this.settings = settings;
    this.onUpdate = onUpdate;
    this.activeOrders = new Map();
    this.orderPairs = new Map();
    this.positions = new Map();
    this.pollingInterval = null;
    this.pollingDelay = 50;
  }

  updateSettings(s) { this.settings = s; }

  getStatus() {
    return { activeOrders: this.activeOrders.size, orderPairs: this.orderPairs.size, positions: Array.from(this.positions.values()), orders: Array.from(this.activeOrders.values()) };
  }

  async placeOrderPair(api, conditionId, outcome, amount, spread) {
    const buyPrice = await api.getCurrentPrice(conditionId, outcome);
    if (!buyPrice) throw new Error('No liquidity');
    const buyOrderPrice = buyPrice - 0.01;
    const sellOrderPrice = buyOrderPrice + spread;
    if (buyOrderPrice <= 0) throw new Error('Invalid price');

    const buyOrder = await api.createOrder({ conditionId, outcome, side: 'buy', price: buyOrderPrice, size: amount, nonce: Date.now() });
    const sellOrder = await api.createOrder({ conditionId, outcome, side: 'sell', price: sellOrderPrice, size: amount, nonce: Date.now() + 1 });

    this.activeOrders.set(buyOrder.orderID, { ...buyOrder, type: 'buy', outcome, conditionId, price: buyOrderPrice, size, status: 'pending', createdAt: Date.now() });
    this.activeOrders.set(sellOrder.orderID, { ...sellOrder, type: 'sell', side: 'maker', outcome, conditionId, price: sellOrderPrice, size, status: 'pending', createdAt: Date.now() });
    this.orderPairs.set(buyOrder.orderID, sellOrder.orderID);

    this.positions.set(conditionId, { outcome, size, entryPrice: buyOrderPrice, buyOrderId: buyOrder.orderID, sellOrderId: sellOrder.orderID, openedAt: Date.now() });

    this.notify({ type: 'ORDER_PAIR_CREATED', buyOrder, sellOrder, buyPrice: buyOrderPrice, sellPrice: sellOrderPrice, conditionId, outcome });
    return { success: true, buyOrderId: buyOrder.orderID, sellOrderId: sellOrder.orderID, buyPrice: buyOrderPrice, sellPrice: sellOrderPrice, entryPrice: buyOrderPrice, conditionId };
  }

  // Track order pair created by background (using tokenId)
  trackOrderPair(buyOrderId, sellOrderId, tokenId, outcome, size, buyPrice, sellPrice) {
    this.activeOrders.set(buyOrderId, { orderID: buyOrderId, type: 'buy', outcome, tokenId, price: buyPrice, size, status: 'pending', createdAt: Date.now() });
    this.activeOrders.set(sellOrderId, { orderID: sellOrderId, type: 'sell', side: 'maker', outcome, tokenId, price: sellPrice, size, status: 'pending', createdAt: Date.now() });
    this.orderPairs.set(buyOrderId, sellOrderId);
    this.positions.set(tokenId, { outcome, size, entryPrice: buyPrice, buyOrderId, sellOrderId, openedAt: Date.now() });

    this.notify({ type: 'ORDER_PAIR_CREATED', buyOrderId, sellOrderId, buyPrice, sellPrice, tokenId, outcome });
  }

  checkStopLoss(conditionId, currentBid) {
    const pos = this.positions.get(conditionId);
    if (!pos || !pos.entryPrice || pos.closed) return false;
    const pct = this.settings.stopLossPercent || 0;
    if (pct <= 0) return false;
    return ((pos.entryPrice - currentBid) / pos.entryPrice * 100) >= pct;
  }

  async checkAndTriggerStopLoss(api, conditionId, currentBid) {
    if (this.checkStopLoss(conditionId, currentBid)) {
      return await this.executeStopLoss(api, conditionId, currentBid);
    }
    return null;
  }

  async executeStopLoss(api, conditionId, currentBid) {
    const pos = this.positions.get(conditionId);
    if (!pos || !pos.sellOrderId) return { error: 'No position' };
    const sellOrder = this.activeOrders.get(pos.sellOrderId);
    if (!sellOrder) return { error: 'Sell order not found' };

    console.log(`[STOP-LOSS] Triggered at bid $${currentBid}, entry $${pos.entryPrice}`);

    try {
      await api.cancelOrder(pos.sellOrderId);
      this.notify({ type: 'STOP_LOSS_CANCELLED', orderId: pos.sellOrderId, conditionId });

      const takerPrice = Math.max(0.01, currentBid - 0.01);
      const takerOrder = await api.createOrder({ conditionId, outcome: pos.outcome, side: 'sell', price: takerPrice, size: pos.size, nonce: Date.now(), fillOrKill: true });

      pos.closed = true; pos.closedAt = Date.now(); pos.closePrice = takerPrice; pos.closeType = 'stop_loss';
      this.activeOrders.delete(pos.sellOrderId);

      this.notify({ type: 'STOP_LOSS_EXECUTED', orderId: takerOrder.orderID, price: takerPrice, size: pos.size, conditionId, entryPrice: pos.entryPrice, loss: ((pos.entryPrice - takerPrice) / pos.entryPrice * 100) });
      return { success: true, orderId: takerOrder.orderID, price: takerPrice, size: pos.size };
    } catch (e) { return { error: e.message }; }
  }

  async pollStatus(api) {
    const now = Date.now();
    if (this.activeOrders.size === 0) { this.stopPolling(); return; }
    try {
      const orders = await api.getOrders();
      for (const [buyId, sellId] of this.orderPairs) {
        const buyOrder = orders.find(o => o.orderID === buyId);
        const localBuy = this.activeOrders.get(buyId);
        if ((!buyOrder || buyOrder.status === 'filled') && localBuy && localBuy.status !== 'filled') {
          localBuy.status = 'filled'; localBuy.filledAt = now;
          const pos = this.positions.get(localBuy.conditionId);
          if (pos) { pos.status = 'filled'; pos.filledAt = now; }
          this.notify({ type: 'BUY_FILLED', orderId: buyId, price: localBuy.price, conditionId: localBuy.conditionId });
        }
        if (localBuy && localBuy.status === 'pending' && now - localBuy.createdAt > this.settings.timeout * 1000) {
          await this.cancelPair(api, buyId, sellId);
          this.notify({ type: 'TIMEOUT', buyId, sellId });
        }
      }
    } catch (e) { this.notify({ type: 'ERROR', error: e.message }); }
  }

  async cancelPair(api, buyId, sellId) {
    try {
      if (this.activeOrders.has(buyId)) await api.cancelOrder(buyId);
      if (this.activeOrders.has(sellId)) await api.cancelOrder(sellId);
    } catch {}
    const buy = this.activeOrders.get(buyId);
    if (buy) this.positions.delete(buy.conditionId);
    this.activeOrders.delete(buyId);
    this.activeOrders.delete(sellId);
    this.orderPairs.delete(buyId);
    if (this.orderPairs.size === 0) this.stopPolling();
  }

  async cancelAll(api) {
    this.stopPolling();
    for (const id of this.activeOrders.keys()) { try { await api.cancelOrder(id); } catch {} }
    this.positions.clear();
    this.activeOrders.clear();
    this.orderPairs.clear();
    this.notify({ type: 'ALL_CANCELLED' });
  }

  getPosition(conditionId) { return this.positions.get(conditionId); }

  startPolling(api) {
    if (this.pollingInterval) return;
    this.pollingInterval = setInterval(() => this.pollStatus(api), this.pollingDelay);
  }

  stopPolling() {
    if (this.pollingInterval) { clearInterval(this.pollingInterval); this.pollingInterval = null; }
  }

  notify(evt) { if (this.onUpdate) this.onUpdate(evt); }
}

// Export for global use
self.RiskManager = RiskManager;
self.PolymarketAPI = PolymarketAPI;
self.OrderManager = OrderManager;
self.wsManager = wsManager;
self.CryptoUtils = CryptoUtils;
