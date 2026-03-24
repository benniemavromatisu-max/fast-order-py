// Polymarket CLOB API Client
import { CryptoUtils } from '../utils/crypto.js';

const API_BASE = 'https://clob.polymarket.com';
const MARKETS_API = 'https://clob.polymarket.com/markets';

export class PolymarketAPI {
  constructor(apiKey, apiSecret) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.requestCount = 0;
    this.lastRequestTime = Date.now();
  }

  // Get orderbook for a market
  async getOrderBook(conditionId) {
    const url = `${API_BASE}/orderbook?conditionId=${conditionId}`;
    const response = await this.fetchWithRateLimit(url);
    return response.json();
  }

  // Get current price (best bid/ask)
  async getCurrentPrice(conditionId, outcome = 'Yes') {
    const orderbook = await this.getOrderBook(conditionId);
    const side = outcome === 'Yes' ? 'bids' : 'asks';
    const orders = orderbook[side] || [];
    if (orders.length === 0) return null;
    return parseFloat(orders[0][0]); // Best price
  }

  // Get user's orders
  async getOrders(conditionId = null) {
    let url = `${API_BASE}/orders?`;
    if (conditionId) {
      url += `conditionId=${conditionId}&`;
    }
    url += `address=${this.apiKey}`;
    const response = await this.fetchWithRateLimit(url);
    return response.json();
  }

  // Get user's positions
  async getPositions() {
    const url = `${API_BASE}/positions?address=${this.apiKey}`;
    const response = await this.fetchWithRateLimit(url);
    return response.json();
  }

  // Create an order with EIP-712 signature
  async createOrder(orderData) {
    const {
      conditionId,
      outcome,
      side,
      price,
      size,
      nonce = Date.now(),
      fillOrKill = false
    } = orderData;

    const signature = await this.signOrder({
      maker: this.apiKey,
      signer: this.apiKey,
      receiver: this.apiKey,
      makerToken: outcome === 'Yes'
        ? '0x3b122d07479c0d6aa27dd1b9f1d52e5ea7a5a2b2' // Yes token
        : '0x53852dc4c60a3a84c5b3d3d6e1f0602e8e8c0c1d', // No token
      takerToken: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', // USDC
      makerAmount: side === 'buy' ? size * price * 1e6 : size * 1e6,
      takerAmount: side === 'buy' ? size * 1e6 : size * price * 1e6,
      salt: nonce,
      expiration: Math.floor(Date.now() / 1000) + 3600,
      feeRecipient: '0x0000000000000000000000000000000000000000',
      pair: [conditionId, outcome].join('/'),
      conditionId,
      side,
      price
    });

    const order = {
      asset: outcome === 'Yes'
        ? '0x3b122d07479c0d6aa27dd1b9f1d52e5ea7a5a2b2'
        : '0x53852dc4c60a3a84c5b3d3d6e1f0602e8e8c0c1d',
      maker: this.apiKey,
      side,
      price: price.toFixed(2),
      size: size.toString(),
      nonce: nonce.toString(),
      signature,
      // FOK (Fill-Or-Kill) for taker orders
      ...(fillOrKill && { timeInForce: 'FOK', orderType: 'FOK' })
    };

    const response = await this.fetch(`${API_BASE}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(order)
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.message || 'Order failed');
    }

    return response.json();
  }

  // Cancel an order
  async cancelOrder(orderId) {
    const response = await this.fetch(`${API_BASE}/orders/${orderId}`, {
      method: 'DELETE'
    });
    return response.json();
  }

  // Cancel all orders
  async cancelAllOrders(conditionId = null) {
    const orders = await this.getOrders(conditionId);
    const results = [];

    for (const order of orders) {
      try {
        await this.cancelOrder(order.orderID);
        results.push({ orderId: order.orderID, success: true });
      } catch (e) {
        results.push({ orderId: order.orderID, success: false, error: e.message });
      }
    }

    return results;
  }

  // Get market info
  async getMarket(conditionId) {
    const url = `${MARKETS_API}?conditionId=${conditionId}`;
    const response = await this.fetchWithRateLimit(url);
    return response.json();
  }

  // Sign order data with EIP-712
  async signOrder(orderData) {
    const domain = {
      name: 'Polymarket',
      version: '1',
      chainId: 1,
      verifyingContract: '0x4bFb41d5Bfc8B3B7C2a2b0a2E5bF5b7E3C9d1e2F'
    };

    const types = {
      Order: [
        { name: 'maker', type: 'address' },
        { name: 'signer', type: 'address' },
        { name: 'receiver', type: 'address' },
        { name: 'makerToken', type: 'address' },
        { name: 'takerToken', type: 'address' },
        { name: 'makerAmount', type: 'uint256' },
        { name: 'takerAmount', type: 'uint256' },
        { name: 'expiration', type: 'uint256' },
        { name: 'salt', type: 'uint256' },
        { name: 'feeRecipient', type: 'address' }
      ]
    };

    const message = {
      maker: orderData.maker,
      signer: orderData.signer,
      receiver: orderData.receiver,
      makerToken: orderData.makerToken,
      takerToken: orderData.takerToken,
      makerAmount: orderData.makerAmount.toString(),
      takerAmount: orderData.takerAmount.toString(),
      expiration: orderData.expiration.toString(),
      salt: orderData.salt.toString(),
      feeRecipient: orderData.feeRecipient
    };

    // For browser environment, we'll use a simplified signature
    // In production, this would use ethers.js for proper EIP-712 signing
    return CryptoUtils.signMessage(message, this.apiSecret);
  }

  // Rate limiting
  async fetchWithRateLimit(url) {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    // Simple rate limiting: max 10 requests per second
    if (timeSinceLastRequest < 100 && this.requestCount >= 10) {
      await new Promise(resolve => setTimeout(resolve, 100 - timeSinceLastRequest));
    }

    this.requestCount++;
    this.lastRequestTime = Date.now();

    return this.fetch(url);
  }

  async fetch(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Accept': 'application/json',
        ...options.headers
      }
    });

    if (response.status === 429) {
      throw new Error('Rate limited');
    }

    return response;
  }

  // Get API latency
  async ping() {
    const start = Date.now();
    await fetch(`${API_BASE}/health`);
    return Date.now() - start;
  }
}
