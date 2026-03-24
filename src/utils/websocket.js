// WebSocket Connection Manager for Polymarket
// Handles real-time price updates with millisecond latency

export class WebSocketManager {
  constructor() {
    this.ws = null;
    this.subscriptions = new Map(); // market -> callback
    this reconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
    this.reconnectDelay = 1000;
    this.heartbeatInterval = null;
    this.isConnected = false;
    this.messageQueue = [];
    this.lastPong = 0;
    this.latency = 0;
  }

  // Connect to Polymarket WebSocket
  connect() {
    return new Promise((resolve, reject) => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }

      try {
        this.ws = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');

        this.ws.onopen = () => {
          console.log('[WS] Connected to Polymarket');
          this.isConnected = true;
          this.reconnectAttempts = 0;
          this.startHeartbeat();
          this.flushQueue();
          resolve();
        };

        this.ws.onmessage = (event) => {
          this.handleMessage(event.data);
        };

        this.ws.onerror = (error) => {
          console.error('[WS] Error:', error);
        };

        this.ws.onclose = () => {
          console.log('[WS] Disconnected');
          this.isConnected = false;
          this.stopHeartbeat();
          this.reconnect();
        };

      } catch (error) {
        reject(error);
      }
    });
  }

  // Reconnect with exponential backoff
  reconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[WS] Max reconnect attempts reached');
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts - 1);

    console.log(`[WS] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    setTimeout(() => this.connect(), delay);
  }

  // Heartbeat to keep connection alive
  startHeartbeat() {
    this.heartbeatInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const pingTime = Date.now();
        this.ws.send(JSON.stringify({ type: 'ping' }));

        // Calculate latency
        this.latency = Date.now() - pingTime;
      }
    }, 30000); // Ping every 30 seconds
  }

  stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  // Subscribe to market updates
  subscribe(tokenId, callback) {
    this.subscriptions.set(tokenId, callback);

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSubscribe(tokenId);
    } else {
      // Queue subscription until connected
      this.messageQueue.push({ type: 'subscribe', tokenId });
    }
  }

  // Unsubscribe from market
  unsubscribe(tokenId) {
    this.subscriptions.delete(tokenId);

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'unsubscribe',
        channel: 'market',
        market: tokenId
      }));
    }
  }

  // Send subscription message
  sendSubscribe(tokenId) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    this.ws.send(JSON.stringify({
      type: 'subscribe',
      channel: 'market',
      market: tokenId
    }));

    console.log(`[WS] Subscribed to ${tokenId}`);
  }

  // Flush queued messages
  flushQueue() {
    const queue = [...this.messageQueue];
    this.messageQueue = [];

    for (const msg of queue) {
      if (msg.type === 'subscribe') {
        this.sendSubscribe(msg.tokenId);
      }
    }
  }

  // Handle incoming messages
  handleMessage(data) {
    try {
      const message = JSON.parse(data);

      // Handle pong
      if (message.type === 'pong') {
        this.lastPong = Date.now();
        return;
      }

      // Handle market data
      if (message.channel === 'market' || message.data) {
        const marketData = message.data || message;
        const tokenId = marketData.market || marketData.tokenId;

        if (tokenId && this.subscriptions.has(tokenId)) {
          const callback = this.subscriptions.get(tokenId);
          callback(marketData);
        }
      }

      // Handle orderbook updates
      if (message.orderBook || message.bids || message.asks) {
        // This is an orderbook update
        const tokenId = message.market || message.tokenId;
        if (tokenId && this.subscriptions.has(tokenId)) {
          const callback = this.subscriptions.get(tokenId);
          callback(message);
        }
      }

    } catch (error) {
      console.error('[WS] Failed to parse message:', error);
    }
  }

  // Get current connection latency
  getLatency() {
    return this.latency;
  }

  // Check if connected
  isAlive() {
    return this.isConnected && this.ws?.readyState === WebSocket.OPEN;
  }

  // Disconnect
  disconnect() {
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.subscriptions.clear();
  }
}

// Singleton instance
export const wsManager = new WebSocketManager();
