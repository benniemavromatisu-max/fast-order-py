// Polymarket Trading Extension - Background Service Worker
// Using bundled utilities

// Import bundled code
importScripts('../utils/all-in-one.js');

// Global state
let api = null;
let riskManager = null;
let orderManager = null;
let settings = {
  amount: 100,
  spread: 0.05,
  markets: [],
  yesTokenId: null,
  noTokenId: null,
  maxPosition: 1000,
  maxDailyLoss: 500,
  timeout: 30,
  stopLossPercent: 0,
  wsEnabled: true
};

// Cached orderbook data for fast access
let orderbookCache = {
  yes: { bid: null, ask: null },
  no: { bid: null, ask: null }
};

let marketPrices = new Map();
let initialized = false;

// Initialize on install or startup
async function initialize() {
  if (initialized) return;
  initialized = true;

  console.log('Polymarket Trading Extension initializing...');
  await loadSettings();
  initManagers();
  initWebSocket();

  // Preload orderbooks if tokens are configured
  if (settings.yesTokenId || settings.noTokenId) {
    await preloadOrderbooks();
  }

  console.log('Initialization complete');
}

// Initialize on install
chrome.runtime.onInstalled.addListener(async () => {
  await initialize();
});

// Also initialize on startup (when extension is enabled)
chrome.runtime.onStartup.addListener(async () => {
  await initialize();
});

// Also try to initialize immediately (for page refreshes)
initialize();

// Initialize managers
function initManagers() {
  riskManager = new RiskManager(settings);
  orderManager = new OrderManager(settings, handleOrderUpdate);
}

async function initWebSocket() {
  try {
    await wsManager.connect();
    console.log('[Background] WebSocket connected');

    // Subscribe to markets using tokenId
    for (const market of settings.markets) {
      if (market.tokenId) {
        wsManager.subscribe(market.tokenId, handlePriceUpdate);
      } else if (market.conditionId) {
        // Try to resolve conditionId to tokenId
        const tokenId = await resolveConditionIdToTokenId(market.conditionId);
        if (tokenId) {
          market.tokenId = tokenId;
          wsManager.subscribe(tokenId, handlePriceUpdate);
        }
      }
    }
  } catch (error) {
    console.error('[Background] WebSocket failed:', error);
  }
}

// Resolve conditionId to tokenId via API
async function resolveConditionIdToTokenId(conditionId) {
  try {
    const response = await fetch(`https://clob.polymarket.com/markets?conditionId=${conditionId}`);
    if (response.ok) {
      const data = await response.json();
      if (data && data.clobTokenIds && data.clobTokenIds.length > 0) {
        return data.clobTokenIds[0];
      }
      if (data && data.clobTokenId) {
        return data.clobTokenId;
      }
    }
  } catch (e) {
    console.log('[Background] Failed to resolve tokenId:', e.message);
  }
  return null;
}

function handlePriceUpdate(data) {
  const bids = data.bids || data.orderBook?.bids || [];
  const asks = data.asks || data.orderBook?.asks || [];
  const bestBid = bids.length > 0 ? parseFloat(bids[0][0]) : null;
  const bestAsk = asks.length > 0 ? parseFloat(asks[0][0]) : null;
  const tokenId = data.tokenId || data.market;

  if (tokenId) {
    // Also map to conditionId if available
    const market = settings.markets.find(m => m.tokenId === tokenId || m.conditionId === tokenId);
    const conditionId = market?.conditionId || tokenId;

    marketPrices.set(conditionId, { bid: bestBid, ask: bestAsk, timestamp: Date.now() });
    marketPrices.set(tokenId, { bid: bestBid, ask: bestAsk, timestamp: Date.now() });

    if (orderManager && bestBid && settings.stopLossPercent > 0) {
      const position = orderManager.getPosition(conditionId);
      if (position && !position.closed) {
        setTimeout(async () => {
          const result = await orderManager.checkAndTriggerStopLoss(api, conditionId, bestBid);
          if (result && !result.error) {
            console.log('[Background] Stop-loss executed:', result);
          }
        }, 0);
      }
    }
  }
}

// Fallback: fetch price via REST API
async function fetchPriceViaREST(conditionId, outcome) {
  if (!api) return null;
  try {
    const price = await api.getCurrentPrice(conditionId, outcome);
    return price;
  } catch (e) {
    console.log('[Background] REST price fetch failed:', e.message);
    return null;
  }
}

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(['apiKey', 'apiSecret', 'apiAddress', 'settings']);
    console.log('Loading settings, keys found:', Object.keys(stored));

    if (stored.settings) {
      settings = { ...settings, ...stored.settings };
      console.log('Settings loaded:', settings);
    }

    if (stored.apiKey && stored.apiAddress) {
      const decryptedSecret = stored.apiSecret ? CryptoUtils.decrypt(stored.apiSecret) : null;
      console.log('API Key found, initializing API client');
      api = new PolymarketAPI(stored.apiKey, decryptedSecret, stored.apiAddress);
    } else {
      console.log('No credentials found in storage');
    }
  } catch (error) {
    console.error('Error loading settings:', error);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Background] Received message:', message.type);
  handleMessage(message).then((result) => {
    console.log('[Background] Sending response:', result);
    sendResponse(result);
  }).catch((error) => {
    console.error('[Background] Error:', error);
    sendResponse({ error: error.message });
  });
  return true;
});

async function handleMessage(message) {
  console.log('[Background] Handling message:', message.type);
  switch (message.type) {
    case 'SET_CREDENTIALS': return await setCredentials(message.data);
    case 'SET_SETTINGS': return await setSettings(message.data);
    case 'GET_STATUS': return getStatus();
    case 'PLACE_BULLISH': return await placeOrder('yes', message.data?.conditionId);
    case 'PLACE_BEARISH': return await placeOrder('no', message.data?.conditionId);
    case 'PLACE_ORDER_DIRECT': return await placeOrderDirect(message.data);
    case 'CANCEL_ALL': return await cancelAllOrders();
    case 'GET_SETTINGS': return { settings };
    case 'SET_TOKEN_IDS': return await setTokenIds(message.data);
    case 'ADD_MARKET': return await addMarket(message.data);
    case 'REMOVE_MARKET': return await removeMarket(message.data);
    case 'GET_PENDING_PAIRS': return getPendingPairs();
    case 'GET_MARKET_PRICE': return getMarketPrice(message.data?.conditionId);
    case 'GET_WS_STATUS': return { connected: wsManager.isAlive(), latency: wsManager.getLatency() };
    case 'CLOSE_POSITION': return await closePosition(message.data?.conditionId);
    default: return { error: 'Unknown message type' };
  }
}

async function setCredentials(data) {
  try {
    console.log('Saving credentials for key:', data.key?.substring(0, 10) + '...');
    const encrypted = data.secret ? CryptoUtils.encrypt(data.secret) : null;
    await chrome.storage.local.set({
      apiKey: data.key,
      apiSecret: encrypted,
      apiAddress: data.address  // Save the associated Ethereum address
    });
    console.log('Credentials saved to storage');
    console.log('API Address:', data.address);

    api = new PolymarketAPI(data.key, encrypted, data.address);
    console.log('API client initialized');

    return { success: true };
  } catch (error) {
    console.error('Error saving credentials:', error);
    return { error: error.message };
  }
}

async function setSettings(newSettings) {
  console.log('Saving settings:', newSettings);
  settings = { ...settings, ...newSettings };
  await chrome.storage.local.set({ settings });
  console.log('Settings saved, stopLossPercent:', settings.stopLossPercent);

  if (riskManager) riskManager.updateSettings(settings);
  if (orderManager) orderManager.updateSettings(settings);

  if (newSettings.markets || newSettings.wsEnabled !== undefined) {
    if (settings.wsEnabled) {
      wsManager.disconnect();
      await initWebSocket();
    }
  }
  return { success: true };
}

function getStatus() {
  return {
    connected: api !== null,
    wsConnected: wsManager.isAlive(),
    wsLatency: wsManager.getLatency(),
    settings,
    orderManager: orderManager?.getStatus() || null
  };
}

async function getMarketPrice(conditionIdOrTokenId) {
  console.log('[Background] getMarketPrice called with:', conditionIdOrTokenId);
  console.log('[Background] Current settings - yesTokenId:', settings.yesTokenId, 'noTokenId:', settings.noTokenId);
  console.log('[Background] yesTokenId length:', settings.yesTokenId?.length, 'noTokenId length:', settings.noTokenId?.length);

  // First try to get from cached orderbooks (yes/no token)
  if (conditionIdOrTokenId === settings.yesTokenId && orderbookCache.yes.bid) {
    console.log('[Background] Using cached yes price:', orderbookCache.yes);
    return orderbookCache.yes;
  }
  if (conditionIdOrTokenId === settings.noTokenId && orderbookCache.no.bid) {
    console.log('[Background] Using cached no price:', orderbookCache.no);
    return orderbookCache.no;
  }

  // Try WebSocket cache
  let price = marketPrices.get(conditionIdOrTokenId);
  if (price && price.bid) {
    console.log('[Background] Using WebSocket cached price:', price);
    return price;
  }

  // Find tokenId from settings
  const tokenId = conditionIdOrTokenId || settings.yesTokenId;
  if (tokenId) {
    // Fetch bid and ask separately
    try {
      console.log('[Background] Fetching fresh price for tokenId:', tokenId);

      // Fetch bid using yesTokenId (BUY side = best bid)
      const bidResponse = await fetch(`https://clob.polymarket.com/prices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ token_id: tokenId, side: 'BUY' }])
      });

      let bid = null;
      if (bidResponse.ok) {
        const bidData = await bidResponse.json();
        console.log('[Background] Bid API response:', bidData);
        const bidPrice = bidData[tokenId];
        if (bidPrice?.BUY) {
          bid = parseFloat(bidPrice.BUY);
        }
      }

      // For ask, try noTokenId first (noTokenId's bid = yesTokenId's ask)
      // In Polymarket, the YES price + NO price ≈ 1
      const noTokenId = settings.noTokenId;
      console.log('[Background] noTokenId for ask:', noTokenId, 'length:', noTokenId?.length);
      let ask = null;

      if (noTokenId) {
        console.log('[Background] Fetching ask via noTokenId:', noTokenId);
        const askResponse = await fetch(`https://clob.polymarket.com/prices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify([{ token_id: noTokenId, side: 'BUY' }])
        });

        console.log('[Background] Ask response status:', askResponse.status);
        if (askResponse.ok) {
          const askData = await askResponse.json();
          console.log('[Background] Ask (via noTokenId) API response:', askData);
          const askPrice = askData[noTokenId];
          console.log('[Background] Ask price data:', askPrice);
          if (askPrice?.BUY) {
            ask = parseFloat(askPrice.BUY);
            console.log('[Background] Ask set via noTokenId:', ask);
          }
        }
      } else {
        console.log('[Background] No noTokenId, trying SELL side fallback');
      }

      // Fallback: try SELL side of yesTokenId
      if (!ask) {
        console.log('[Background] Trying SELL side fallback for yesTokenId');
        const sellResponse = await fetch(`https://clob.polymarket.com/prices`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify([{ token_id: tokenId, side: 'SELL' }])
        });

        console.log('[Background] SELL response status:', sellResponse.status);
        if (sellResponse.ok) {
          const sellData = await sellResponse.json();
          console.log('[Background] Ask (via SELL) API response:', sellData);
          const sellPrice = sellData[tokenId];
          console.log('[Background] SELL price data:', sellPrice);
          if (sellPrice?.SELL) {
            ask = parseFloat(sellPrice.SELL);
            console.log('[Background] Ask set via SELL:', ask);
          }
        }
      }

      console.log('[Background] Price result (separate queries):', { bid, ask });
      return { bid, ask };
    } catch (e) {
      console.log('[Background] Error fetching price:', e);
    }
  }

  console.log('[Background] No price available');
  return { bid: null, ask: null };
}

async function addMarket(marketData) {
  const existing = settings.markets.find(m => m.conditionId === marketData.conditionId || m.tokenId === marketData.tokenId);
  if (!existing) {
    // Try to resolve tokenId if we only have conditionId
    if (marketData.conditionId && !marketData.tokenId) {
      const tokenId = await resolveConditionIdToTokenId(marketData.conditionId);
      if (tokenId) {
        marketData.tokenId = tokenId;
      }
    }

    settings.markets.push(marketData);
    await chrome.storage.local.set({ settings });

    if (wsManager.isAlive() && marketData.tokenId) {
      wsManager.subscribe(marketData.tokenId, handlePriceUpdate);
    } else if (wsManager.isAlive() && marketData.conditionId) {
      wsManager.subscribe(marketData.conditionId, handlePriceUpdate);
    }
  }
  return { success: true };
}

async function removeMarket(conditionId) {
  const market = settings.markets.find(m => m.conditionId === conditionId);
  settings.markets = settings.markets.filter(m => m.conditionId !== conditionId);
  await chrome.storage.local.set({ settings });

  if (market?.tokenId) {
    wsManager.unsubscribe(market.tokenId);
  } else {
    wsManager.unsubscribe(conditionId);
  }
  return { success: true };
}

async function placeOrder(outcome, conditionId = null) {
  if (!api) return { error: 'API not configured' };

  // Check risk limits
  if (riskManager) {
    const canTrade = riskManager.canTrade();
    if (!canTrade.allowed) return { error: `Risk limit: ${canTrade.reason}` };
  }

  // Determine which token to use
  const tokenId = outcome === 'yes' ? settings.yesTokenId : settings.noTokenId;
  if (!tokenId) {
    return { error: outcome === 'yes' ? 'Yes Token ID not configured' : 'No Token ID not configured' };
  }

  // Use cached orderbook data for fastest response (preloaded)
  const cached = outcome === 'yes' ? orderbookCache.yes : orderbookCache.no;
  let currentPrice = cached?.bid;

  // If no cached price, try to get from REST API immediately
  if (!currentPrice) {
    try {
      currentPrice = await fetchPriceViaTokenId(tokenId);
    } catch (e) {
      return { error: 'Failed to get price: ' + e.message };
    }
  }

  if (!currentPrice) return { error: 'No liquidity available' };

  const buyOrderPrice = currentPrice - 0.01;
  const sellOrderPrice = buyOrderPrice + settings.spread;

  if (buyOrderPrice <= 0) return { error: 'Invalid price' };

  try {
    // Create buy order using tokenId directly
    const buyOrder = await api.createOrderByTokenId({
      tokenId: tokenId,
      side: 'buy',
      price: buyOrderPrice,
      size: settings.amount,
      nonce: Date.now()
    });

    // Create sell order (maker)
    const sellOrder = await api.createOrderByTokenId({
      tokenId: tokenId,
      side: 'sell',
      price: sellOrderPrice,
      size: settings.amount,
      nonce: Date.now() + 1
    });

    // Track the order pair
    if (orderManager) {
      orderManager.trackOrderPair(buyOrder.orderID, sellOrder.orderID, tokenId, outcome, settings.amount, buyOrderPrice, sellOrderPrice);
      orderManager.startPolling(api);
    }

    // Record trade
    if (riskManager) riskManager.recordTrade({ size: settings.amount });

    return {
      success: true,
      buyOrderId: buyOrder.orderID,
      sellOrderId: sellOrder.orderID,
      buyPrice: buyOrderPrice,
      sellPrice: sellOrderPrice,
      tokenId: tokenId,
      outcome: outcome
    };
  } catch (error) {
    return { error: error.message };
  }
}

// Place order directly with tokenId (for auto-detected markets)
async function placeOrderDirect(data) {
  const { tokenId, outcome } = data;

  console.log('[Background] placeOrderDirect called with:', { tokenId, outcome });

  if (!api) return { error: 'API not configured' };
  if (!tokenId) return { error: 'Token ID not provided - please visit a Polymarket event page first' };

  // Check risk limits
  if (riskManager) {
    const canTrade = riskManager.canTrade();
    if (!canTrade.allowed) return { error: `Risk limit: ${canTrade.reason}` };
  }

  // Get current price
  console.log('[Background] Fetching price for tokenId:', tokenId);
  let currentPrice = await fetchPriceViaTokenId(tokenId);
  console.log('[Background] Current price:', currentPrice);
  if (!currentPrice) return { error: 'No liquidity available - the market may not be active' };

  const buyOrderPrice = currentPrice - 0.01;
  const sellOrderPrice = buyOrderPrice + settings.spread;

  if (buyOrderPrice <= 0) return { error: 'Invalid price' };

  try {
    // Create buy order
    const buyOrder = await api.createOrderByTokenId({
      tokenId: tokenId,
      side: 'buy',
      price: buyOrderPrice,
      size: settings.amount,
      nonce: Date.now()
    });

    // Create sell order (maker)
    const sellOrder = await api.createOrderByTokenId({
      tokenId: tokenId,
      side: 'sell',
      price: sellOrderPrice,
      size: settings.amount,
      nonce: Date.now() + 1
    });

    // Track the order pair
    if (orderManager) {
      orderManager.trackOrderPair(buyOrder.orderID, sellOrder.orderID, tokenId, outcome, settings.amount, buyOrderPrice, sellOrderPrice);
      orderManager.startPolling(api);
    }

    // Record trade
    if (riskManager) riskManager.recordTrade({ size: settings.amount });

    // Also update cached tokens
    if (outcome === 'yes') {
      settings.yesTokenId = tokenId;
    } else {
      settings.noTokenId = tokenId;
    }

    return {
      success: true,
      buyOrderId: buyOrder.orderID,
      sellOrderId: sellOrder.orderID,
      buyPrice: buyOrderPrice,
      sellPrice: sellOrderPrice,
      tokenId: tokenId,
      outcome: outcome
    };
  } catch (error) {
    return { error: error.message };
  }
}

// Fetch price using tokenId
async function fetchPriceViaTokenId(tokenId) {
  try {
    console.log('[Background] Fetching price for tokenId:', tokenId);

    // Use the new prices API
    const response = await fetch(`https://clob.polymarket.com/prices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { token_id: tokenId, side: 'BUY' }
      ])
    });

    console.log('[Background] Response status:', response.status);

    if (response.ok) {
      const data = await response.json();
      console.log('[Background] Price data:', JSON.stringify(data));

      // The response is a map: { tokenId: { BUY: price, SELL: price } }
      const tokenPrices = data[tokenId];
      if (tokenPrices) {
        const price = tokenPrices.BUY || tokenPrices.SELL;
        console.log('[Background] Price:', price);
        return price ? parseFloat(price) : null;
      }
    } else {
      const error = await response.json();
      console.log('[Background] Price API error:', error);
    }
  } catch (e) {
    console.log('[Background] Failed to fetch price:', e);
  }
  return null;
}

// Set token IDs and preload orderbooks
async function setTokenIds(data) {
  const isNewRound = data.isNewRound;
  const oldYesTokenId = settings.yesTokenId;
  const oldNoTokenId = settings.noTokenId;

  settings.yesTokenId = data.yesTokenId;
  settings.noTokenId = data.noTokenId;
  settings.marketName = data.marketName || settings.marketName;
  settings.slug = data.slug || settings.slug;

  // Save to storage
  await chrome.storage.local.set({ settings });
  console.log('[Background] === Token IDs saved ===');
  console.log('[Background] yesTokenId:', data.yesTokenId);
  console.log('[Background] noTokenId:', data.noTokenId);
  console.log('[Background] oldYesTokenId:', oldYesTokenId);
  console.log('[Background] oldNoTokenId:', oldNoTokenId);
  console.log('[Background] market:', data.marketName, 'isNewRound:', isNewRound);

  // If this is a new round, unsubscribe from old tokens and resubscribe
  if (isNewRound && (oldYesTokenId || oldNoTokenId)) {
    console.log('[Background] New round detected - resubscribing to new tokens');

    // Unsubscribe from old tokens (safe - will fail silently if disconnected)
    try {
      if (oldYesTokenId) {
        wsManager.unsubscribe(oldYesTokenId);
      }
      if (oldNoTokenId) {
        wsManager.unsubscribe(oldNoTokenId);
      }
    } catch (e) {
      console.log('[Background] Unsubscribe error (non-fatal):', e);
    }
  }

  // Ensure WebSocket is connected before subscribing
  if (!wsManager.isAlive()) {
    console.log('[Background] WS not alive, connecting...');
    try {
      await wsManager.connect();
    } catch (e) {
      console.log('[Background] WS connection failed, will use polling:', e);
    }
  }

  // Preload orderbooks immediately
  await preloadOrderbooks();

  return { success: true, marketName: data.marketName, isNewRound };
}

// Preload orderbooks for both tokens
async function preloadOrderbooks() {
  console.log('[Background] Preloading orderbooks...');

  const wsAlive = wsManager.isAlive();

  if (settings.yesTokenId) {
    const yesPrice = await fetchPriceViaTokenId(settings.yesTokenId);
    orderbookCache.yes.bid = yesPrice;
    console.log('[Background] Yes token bid:', yesPrice);

    // Also fetch ask via noTokenId (noTokenId's bid = yesTokenId's ask, since YES + NO ≈ 1)
    if (settings.noTokenId) {
      const yesAsk = await fetchPriceViaTokenId(settings.noTokenId);
      orderbookCache.yes.ask = yesAsk;
      console.log('[Background] Yes token ask (via noTokenId):', yesAsk);
    }

    // Subscribe to WebSocket for real-time updates
    if (wsAlive) {
      wsManager.subscribe(settings.yesTokenId, (data) => {
        const bids = data.bids || [];
        const asks = data.asks || [];
        orderbookCache.yes.bid = bids.length > 0 ? parseFloat(bids[0][0]) : null;
        orderbookCache.yes.ask = asks.length > 0 ? parseFloat(asks[0][0]) : null;
      });
    } else {
      // Queue subscription for when connection is restored
      console.log('[Background] WS not alive, queuing subscription');
    }
  }

  if (settings.noTokenId) {
    const noPrice = await fetchPriceViaTokenId(settings.noTokenId);
    orderbookCache.no.bid = noPrice;
    console.log('[Background] No token bid:', noPrice);

    // Also fetch ask via yesTokenId (yesTokenId's bid = noTokenId's ask)
    if (settings.yesTokenId) {
      const noAsk = await fetchPriceViaTokenId(settings.yesTokenId);
      orderbookCache.no.ask = noAsk;
      console.log('[Background] No token ask (via yesTokenId):', noAsk);
    }

    if (wsAlive) {
      wsManager.subscribe(settings.noTokenId, (data) => {
        const bids = data.bids || [];
        const asks = data.asks || [];
        orderbookCache.no.bid = bids.length > 0 ? parseFloat(bids[0][0]) : null;
        orderbookCache.no.ask = asks.length > 0 ? parseFloat(asks[0][0]) : null;
      });
    }
  }

  console.log('[Background] Orderbooks preloaded:', orderbookCache);
}

async function closePosition(conditionId) {
  if (!api) return { error: 'API not configured' };
  if (!orderManager) return { error: 'Order manager not initialized' };
  try { return await orderManager.closePosition(api, conditionId); }
  catch (error) { return { error: error.message }; }
}

async function cancelAllOrders() {
  if (!api) return { error: 'API not configured' };
  try { await orderManager.cancelAll(api); return { success: true }; }
  catch (error) { return { error: error.message }; }
}

function getPendingPairs() {
  if (!orderManager) return { pairs: [] };
  const status = orderManager.getStatus();
  const orders = status.orders || [];
  const pairs = [];
  const processed = new Set();
  for (const order of orders) {
    if (processed.has(order.orderID)) continue;
    if (order.type === 'buy') {
      const sellOrder = orders.find(o => o.type === 'sell' && o.conditionId === order.conditionId && o.size === order.size && !processed.has(o.orderID));
      if (sellOrder) {
        processed.add(order.orderID);
        processed.add(sellOrder.orderID);
        pairs.push({ buyOrderId: order.orderID, sellOrderId: sellOrder.orderID, outcome: order.outcome, buyPrice: order.price, sellPrice: sellOrder.price, size: order.size, status: order.status });
      }
    }
  }
  return { pairs };
}

function handleOrderUpdate(event) {
  chrome.runtime.sendMessage({ type: 'ORDER_UPDATE', data: event });
}
