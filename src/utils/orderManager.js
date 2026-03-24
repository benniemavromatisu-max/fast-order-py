// Order Manager - handles order pairs, status polling, and stop-loss

export class OrderManager {
  constructor(settings, onUpdate) {
    this.settings = settings;
    this.onUpdate = onUpdate;
    this.activeOrders = new Map(); // orderId -> orderData
    this.orderPairs = new Map();   // buyOrderId -> sellOrderId
    this.positions = new Map();     // conditionId -> { outcome, size, entryPrice, timestamp }
    this.pollingInterval = null;
    this.pollingDelay = 50; // ms
    this.maxRetries = 3;
    this.stopLossCallbacks = new Map(); // conditionId -> callback
  }

  updateSettings(settings) {
    this.settings = settings;
  }

  getStatus() {
    return {
      activeOrders: this.activeOrders.size,
      orderPairs: this.orderPairs.size,
      positions: Array.from(this.positions.values()),
      orders: Array.from(this.activeOrders.values())
    };
  }

  // Set stop-loss callback
  onStopLoss(callback) {
    // Can be called with conditionId or globally
  }

  // Register stop-loss trigger callback
  setStopLossCallback(conditionId, callback) {
    this.stopLossCallbacks.set(conditionId, callback);
  }

  // Place a buy-sell order pair
  async placeOrderPair(api, conditionId, outcome, amount, spread) {
    const buyPrice = await api.getCurrentPrice(conditionId, outcome);
    if (!buyPrice) {
      throw new Error('No liquidity available');
    }

    const buyOrderPrice = buyPrice - 0.01;
    const sellOrderPrice = buyOrderPrice + spread;

    if (buyOrderPrice <= 0) {
      throw new Error('Invalid buy price');
    }

    // Create buy order
    const buyOrder = await api.createOrder({
      conditionId,
      outcome,
      side: 'buy',
      price: buyOrderPrice,
      size: amount,
      nonce: Date.now()
    });

    // Create sell order (maker)
    const sellOrder = await api.createOrder({
      conditionId,
      outcome,
      side: 'sell',
      price: sellOrderPrice,
      size: amount,
      nonce: Date.now() + 1
    });

    // Track orders
    this.activeOrders.set(buyOrder.orderID, {
      ...buyOrder,
      type: 'buy',
      outcome,
      conditionId,
      price: buyOrderPrice,
      size: amount,
      status: 'pending',
      createdAt: Date.now()
    });

    this.activeOrders.set(sellOrder.orderID, {
      ...sellOrder,
      type: 'sell',
      side: 'maker', // Explicitly mark as maker order
      outcome,
      conditionId,
      price: sellOrderPrice,
      size: amount,
      status: 'pending',
      createdAt: Date.now()
    });

    this.orderPairs.set(buyOrder.orderID, sellOrder.orderID);

    // Track position with entry price
    this.positions.set(conditionId, {
      outcome,
      size: amount,
      entryPrice: buyOrderPrice,
      buyOrderId: buyOrder.orderID,
      sellOrderId: sellOrder.orderID,
      openedAt: Date.now()
    });

    this.notify({
      type: 'ORDER_PAIR_CREATED',
      buyOrder,
      sellOrder,
      buyPrice: buyOrderPrice,
      sellPrice: sellOrderPrice,
      conditionId,
      outcome
    });

    return {
      success: true,
      buyOrderId: buyOrder.orderID,
      sellOrderId: sellOrder.orderID,
      buyPrice: buyOrderPrice,
      sellPrice: sellOrderPrice,
      entryPrice: buyOrderPrice,
      conditionId
    };
  }

  // Check stop-loss condition
  // Returns true if stop-loss should be triggered
  checkStopLoss(conditionId, currentBid) {
    const position = this.positions.get(conditionId);
    if (!position || !position.entryPrice || position.closed) {
      return false;
    }

    const stopLossPercent = this.settings.stopLossPercent || 0;
    if (stopLossPercent <= 0) {
      return false;
    }

    // Calculate loss percentage
    const lossPercent = (position.entryPrice - currentBid) / position.entryPrice * 100;

    return lossPercent >= stopLossPercent;
  }

  // Execute stop-loss: cancel maker and place taker sell
  async executeStopLoss(api, conditionId, currentBid) {
    const position = this.positions.get(conditionId);
    if (!position || !position.sellOrderId) {
      return { error: 'No position to close' };
    }

    const sellOrder = this.activeOrders.get(position.sellOrderId);
    if (!sellOrder) {
      return { error: 'Sell order not found' };
    }

    console.log(`[STOP-LOSS] Triggered for ${conditionId} at bid $${currentBid}, entry $${position.entryPrice}`);

    try {
      // Step 1: Cancel the maker sell order
      await api.cancelOrder(position.sellOrderId);

      this.notify({
        type: 'STOP_LOSS_CANCELLED',
        orderId: position.sellOrderId,
        conditionId
      });

      // Step 2: Immediately place taker sell order (FOK/IOC)
      // Set price slightly below current bid to ensure immediate fill
      const takerPrice = Math.max(0.01, currentBid - 0.01);

      const takerOrder = await api.createOrder({
        conditionId,
        outcome: position.outcome,
        side: 'sell',
        price: takerPrice,
        size: position.size,
        nonce: Date.now(),
        orderType: 'FOK', // Fill-Or-Kill
        fillOrKill: true
      });

      // Update position status
      position.closed = true;
      position.closedAt = Date.now();
      position.closePrice = takerPrice;
      position.closeType = 'stop_loss';

      // Remove from active orders
      this.activeOrders.delete(position.sellOrderId);

      this.notify({
        type: 'STOP_LOSS_EXECUTED',
        orderId: takerOrder.orderID,
        price: takerPrice,
        size: position.size,
        conditionId,
        entryPrice: position.entryPrice,
        loss: (position.entryPrice - takerPrice) / position.entryPrice * 100
      });

      return {
        success: true,
        orderId: takerOrder.orderID,
        price: takerPrice,
        size: position.size,
        loss: (position.entryPrice - takerPrice) / position.entryPrice * 100
      };

    } catch (error) {
      console.error('[STOP-LOSS] Failed:', error);
      return { error: error.message };
    }
  }

  // Update position entry price (when buy order fills)
  updatePositionOnFill(buyOrderId) {
    const buyOrder = this.activeOrders.get(buyOrderId);
    if (!buyOrder) return;

    const position = this.positions.get(buyOrder.conditionId);
    if (position && position.buyOrderId === buyOrderId) {
      position.status = 'filled';
      position.filledAt = Date.now();

      this.notify({
        type: 'POSITION_OPENED',
        conditionId: buyOrder.conditionId,
        outcome: buyOrder.outcome,
        size: buyOrder.size,
        entryPrice: buyOrder.price
      });
    }
  }

  // Poll order status
  async pollStatus(api) {
    const now = Date.now();
    const orderIds = Array.from(this.activeOrders.keys());

    if (orderIds.length === 0) {
      this.stopPolling();
      return;
    }

    try {
      const orders = await api.getOrders();

      for (const [buyOrderId, sellOrderId] of this.orderPairs) {
        const buyOrder = orders.find(o => o.orderID === buyOrderId);
        const sellOrder = orders.find(o => o.orderID === sellOrderId);

        // Check buy order status
        if (buyOrder) {
          const localBuy = this.activeOrders.get(buyOrderId);
          if (buyOrder.status === 'filled' && localBuy.status !== 'filled') {
            localBuy.status = 'filled';
            localBuy.filledAt = now;
            this.updatePositionOnFill(buyOrderId);

            this.notify({
              type: 'BUY_FILLED',
              orderId: buyOrderId,
              price: localBuy.price,
              conditionId: localBuy.conditionId
            });
          }
        } else {
          // Buy order no longer exists - assumed filled
          const localBuy = this.activeOrders.get(buyOrderId);
          if (localBuy && localBuy.status === 'pending') {
            localBuy.status = 'filled';
            localBuy.filledAt = now;
            this.updatePositionOnFill(buyOrderId);

            this.notify({
              type: 'BUY_FILLED',
              orderId: buyOrderId,
              price: localBuy.price,
              conditionId: localBuy.conditionId
            });
          }
        }

        // Check for timeout on pending orders
        if (buyOrder || sellOrder) {
          const localBuy = this.activeOrders.get(buyOrderId);
          if (localBuy && localBuy.status === 'pending') {
            if (now - localBuy.createdAt > this.settings.timeout * 1000) {
              await this.cancelPair(api, buyOrderId, sellOrderId);
              this.notify({
                type: 'TIMEOUT',
                buyOrderId,
                sellOrderId
              });
            }
          }
        }
      }
    } catch (error) {
      this.notify({
        type: 'ERROR',
        error: error.message
      });
    }
  }

  // Check and trigger stop-loss based on current market price
  async checkAndTriggerStopLoss(api, conditionId, currentBid) {
    if (this.checkStopLoss(conditionId, currentBid)) {
      return await this.executeStopLoss(api, conditionId, currentBid);
    }
    return null;
  }

  async cancelPair(api, buyOrderId, sellOrderId) {
    try {
      if (this.activeOrders.has(buyOrderId)) {
        await api.cancelOrder(buyOrderId);
      }
      if (this.activeOrders.has(sellOrderId)) {
        await api.cancelOrder(sellOrderId);
      }
    } catch (e) {
      // Ignore cancel errors
    }

    // Clear position if exists
    const buyOrder = this.activeOrders.get(buyOrderId);
    if (buyOrder) {
      this.positions.delete(buyOrder.conditionId);
    }

    this.activeOrders.delete(buyOrderId);
    this.activeOrders.delete(sellOrderId);
    this.orderPairs.delete(buyOrderId);

    if (this.orderPairs.size === 0) {
      this.stopPolling();
    }
  }

  async cancelAll(api) {
    this.stopPolling();

    // Cancel all active orders
    for (const orderId of this.activeOrders.keys()) {
      try {
        await api.cancelOrder(orderId);
      } catch (e) {
        // Ignore
      }
    }

    // Close all positions
    this.positions.clear();
    this.activeOrders.clear();
    this.orderPairs.clear();

    this.notify({ type: 'ALL_CANCELLED' });
  }

  // Get position for a market
  getPosition(conditionId) {
    return this.positions.get(conditionId);
  }

  // Close position manually
  async closePosition(api, conditionId) {
    const position = this.positions.get(conditionId);
    if (!position) {
      return { error: 'No position found' };
    }

    // Cancel any active orders
    if (position.sellOrderId && this.activeOrders.has(position.sellOrderId)) {
      try {
        await api.cancelOrder(position.sellOrderId);
      } catch (e) {}
    }

    // Place market sell to close
    const currentBid = await api.getCurrentPrice(conditionId, position.outcome);
    if (!currentBid) {
      return { error: 'No liquidity' };
    }

    const closeOrder = await api.createOrder({
      conditionId,
      outcome: position.outcome,
      side: 'sell',
      price: Math.max(0.01, currentBid - 0.01),
      size: position.size,
      nonce: Date.now(),
      fillOrKill: true
    });

    position.closed = true;
    position.closedAt = Date.now();
    position.closePrice = closeOrder.price;

    this.notify({
      type: 'POSITION_CLOSED',
      conditionId,
      price: closeOrder.price
    });

    return { success: true, orderId: closeOrder.orderID, price: closeOrder.price };
  }

  startPolling(api) {
    if (this.pollingInterval) return;

    const poll = async () => {
      await this.pollStatus(api);
    };

    this.pollingInterval = setInterval(poll, this.pollingDelay);
  }

  stopPolling() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  notify(event) {
    if (this.onUpdate) {
      this.onUpdate(event);
    }
  }
}
