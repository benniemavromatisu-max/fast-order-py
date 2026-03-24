// Content Script - Polymarket UI Injection with Shadow DOM
// Uses WebSocket for real-time price updates

(function() {
  'use strict';

  if (!window.location.hostname.includes('polymarket.com')) {
    return;
  }

  console.log('Polymarket Trading Extension: Content script loaded');

  // Global state
  let consoleContainer = null;
  let shadowRoot = null;
  let isEnabled = true;
  let currentMarket = null;
  let orderBookData = { bid: null, ask: null };
  let pendingPairs = [];
  let wsConnected = false;
  let wsLatency = 0;
  let stopLossPercent = 0;
  let positionData = null;
  let animationFrameId = null;
  let lastWsUpdate = 0;

  // Initialize
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    setTimeout(init, 1500);
  }

  function init() {
    findAndInjectConsole();

    // Auto-detect market on page load
    setTimeout(async () => {
      await autoDetectMarket();
    }, 1500);

    // MutationObserver for React re-renders
    const observer = new MutationObserver((mutations) => {
      clearTimeout(observer.timeout);
      observer.timeout = setTimeout(() => {
        if (!document.querySelector('.pm-trading-console')) {
          findAndInjectConsole();
        }
        // Also try to auto-detect on navigation
        autoDetectMarket();
      }, 800);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Listen for URL changes (SPA navigation)
    let lastUrl = window.location.href;
    const urlObserver = new MutationObserver(() => {
      if (window.location.href !== lastUrl) {
        lastUrl = window.location.href;
        console.log('[URL Change] New URL:', lastUrl);
        setTimeout(() => autoDetectMarket(), 1000);
      }
    });
    urlObserver.observe(document.body, { childList: true, subtree: true });

    // Start update loop
    startUIUpdateLoop();

    // Keyboard listeners
    document.addEventListener('keydown', handleKeyDown, { capture: true });

    // Request initial status
    requestStatus();
  }

  function findAndInjectConsole() {
    // Create floating console on the right side
    createConsole();
  }

  function createConsole() {
    const existing = document.querySelector('.pm-trading-console');
    if (existing) existing.remove();

    consoleContainer = document.createElement('div');
    consoleContainer.className = 'pm-trading-console';
    // Set initial position
    consoleContainer.style.cssText = 'position: fixed; top: 100px; right: 20px; z-index: 999999;';
    shadowRoot = consoleContainer.attachShadow({ mode: 'closed' });

    shadowRoot.innerHTML = `
      <style>
        :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
        * { box-sizing: border-box; }

        .console {
          width: 280px;
          min-width: 200px;
          min-height: 200px;
          background: rgba(15, 15, 15, 0.95);
          backdrop-filter: blur(12px);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 16px;
          padding: 18px;
          color: #e5e5e5;
          font-size: 13px;
          box-shadow: 0 8px 40px rgba(0, 0, 0, 0.6);
          resize: both;
          overflow: auto;
        }

        .header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 16px;
          padding-bottom: 12px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
          cursor: move;
          user-select: none;
        }

        .header:active {
          cursor: grabbing;
        }

        .title {
          font-weight: 600;
          font-size: 15px;
          color: #fff;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .drag-hint {
          font-size: 9px;
          color: #444;
          margin-left: 8px;
        }

        .status-indicator {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 11px;
          color: #666;
        }

        .status-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #ef4444;
        }

        .status-dot.connected {
          background: #22c55e;
          box-shadow: 0 0 8px rgba(34, 197, 94, 0.5);
        }

        .latency {
          font-family: 'SF Mono', Monaco, monospace;
          font-size: 10px;
          color: #22c55e;
        }

        .toggle-switch {
          position: relative;
          width: 44px;
          height: 24px;
          background: #2a2a2a;
          border-radius: 12px;
          cursor: pointer;
          transition: background 0.2s;
        }

        .toggle-switch.active {
          background: #22c55e;
        }

        .toggle-switch::after {
          content: '';
          position: absolute;
          top: 2px;
          left: 2px;
          width: 20px;
          height: 20px;
          background: #fff;
          border-radius: 50%;
          transition: transform 0.2s;
        }

        .toggle-switch.active::after {
          transform: translateX(20px);
        }

        .section {
          margin-bottom: 16px;
        }

        .section:last-child { margin-bottom: 0; }

        .section-title {
          font-size: 10px;
          font-weight: 600;
          color: #555;
          text-transform: uppercase;
          letter-spacing: 0.8px;
          margin-bottom: 10px;
        }

        .price-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 8px;
        }

        .price-card {
          background: rgba(255, 255, 255, 0.04);
          border-radius: 10px;
          padding: 12px;
          text-align: center;
        }

        .price-label {
          font-size: 11px;
          color: #666;
          margin-bottom: 4px;
        }

        .price-value {
          font-weight: 700;
          font-family: 'SF Mono', Monaco, monospace;
          font-size: 16px;
        }

        .price-value.bid { color: #22c55e; }
        .price-value.ask { color: #ef4444; }
        .price-value.spread { color: #f59e0b; font-size: 12px; }

        .position-card {
          background: rgba(99, 102, 241, 0.1);
          border: 1px solid rgba(99, 102, 241, 0.2);
          border-radius: 10px;
          padding: 12px;
        }

        .position-row {
          display: flex;
          justify-content: space-between;
          font-size: 12px;
          margin-bottom: 6px;
        }

        .position-row:last-child { margin-bottom: 0; }

        .position-label { color: #888; }
        .position-value { color: #fff; font-weight: 500; }
        .position-value.profit { color: #22c55e; }
        .position-value.loss { color: #ef4444; }

        .pair-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 12px;
          background: rgba(255, 255, 255, 0.04);
          border-radius: 8px;
          margin-bottom: 6px;
        }

        .pair-type {
          font-weight: 600;
          font-size: 12px;
        }

        .pair-type.yes, .pair-type.up { color: #22c55e; }
        .pair-type.no, .pair-type.down { color: #ef4444; }

        .pair-prices {
          font-family: monospace;
          font-size: 11px;
          color: #888;
        }

        .pair-status {
          padding: 3px 8px;
          border-radius: 4px;
          font-size: 10px;
          font-weight: 600;
        }

        .pair-status.pending { background: rgba(251, 191, 36, 0.15); color: #fbbf24; }
        .pair-status.filled { background: rgba(34, 197, 94, 0.15); color: #22c55e; }

        .input-row {
          display: flex;
          gap: 8px;
          align-items: center;
          margin-bottom: 10px;
        }

        .input-row label {
          flex: 1;
          font-size: 12px;
          color: #888;
        }

        .input-row input {
          width: 70px;
          padding: 8px 10px;
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.1);
          border-radius: 6px;
          color: #fff;
          font-size: 12px;
          font-family: monospace;
        }

        .input-row input:focus {
          outline: none;
          border-color: #6366f1;
        }

        .shortcut-hint {
          display: flex;
          gap: 8px;
        }

        .shortcut {
          display: flex;
          align-items: center;
          gap: 4px;
        }

        .key {
          display: inline-block;
          padding: 4px 10px;
          background: rgba(255, 255, 255, 0.08);
          border: 1px solid rgba(255, 255, 255, 0.15);
          border-radius: 6px;
          font-family: monospace;
          font-size: 11px;
          color: #aaa;
        }

        .hint-text {
          color: #666;
          font-size: 11px;
        }

        .empty-state {
          color: #444;
          font-size: 12px;
          text-align: center;
          padding: 16px;
        }

        .market-info {
          font-size: 11px;
          color: #666;
          word-break: break-all;
          margin-bottom: 12px;
          padding: 8px 10px;
          background: rgba(255, 255, 255, 0.03);
          border-radius: 6px;
        }

        .market-info-label {
          color: #6366f1;
          font-weight: 600;
        }

        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.6; }
        }

        .updating { animation: pulse 0.2s ease-in-out; }
      </style>

      <div class="console">
        <div class="header">
          <span class="title">
            ⚡ Quick Trade
            <span class="drag-hint">⋮⋮</span>
            <div class="status-indicator">
              <div class="status-dot ${wsConnected ? 'connected' : ''}" id="wsDot"></div>
              <span class="latency" id="latency">${wsLatency}ms</span>
            </div>
          </span>
          <div class="toggle-switch active" id="toggle"></div>
        </div>

        <div class="market-info" id="marketInfo">
          <span class="market-info-label">Market:</span> Detecting...
        </div>

        <div class="section">
          <div class="section-title">Order Book (Real-time)</div>
          <div class="price-grid">
            <div class="price-card">
              <div class="price-label">Best Bid</div>
              <div class="price-value bid" id="bestBid">--</div>
            </div>
            <div class="price-card">
              <div class="price-label">Best Ask</div>
              <div class="price-value ask" id="bestAsk">--</div>
            </div>
          </div>
          <div style="margin-top: 8px; text-align: center;">
            <div class="price-value spread" id="spread">Spread: --</div>
          </div>
        </div>

        <div class="section" id="positionSection">
          <div class="section-title">Position</div>
          <div class="position-card" id="positionCard">
            <div class="empty-state">No open position</div>
          </div>
        </div>

        <div class="section">
          <div class="section-title">Stop-Loss</div>
          <div class="input-row">
            <label>Threshold (%)</label>
            <input type="number" id="stopLossInput" value="0" min="0" max="50" step="0.5" placeholder="0=off">
          </div>
        </div>

        <div class="section">
          <div class="section-title">Pending Pairs</div>
          <div id="pairsList">
            <div class="empty-state">No active orders</div>
          </div>
        </div>

        <div class="section">
          <div class="section-title">Shortcuts</div>
          <div class="shortcut-hint">
            <div class="shortcut"><span class="key">Space</span><span class="hint-text">Up</span></div>
            <div class="shortcut"><span class="key">Enter</span><span class="hint-text">Down</span></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(consoleContainer);

    // Drag functionality
    let isDragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    const header = shadowRoot.querySelector('.header');
    const consoleEl = shadowRoot.querySelector('.console');

    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('.toggle-switch')) return;
      e.preventDefault();
      isDragging = true;
      const rect = consoleContainer.getBoundingClientRect();
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      header.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const x = e.clientX - dragOffsetX;
      const y = e.clientY - dragOffsetY;
      consoleContainer.style.left = x + 'px';
      consoleContainer.style.top = y + 'px';
      consoleContainer.style.right = 'auto';
    });

    document.addEventListener('mouseup', () => {
      if (isDragging) {
        isDragging = false;
        header.style.cursor = 'move';
        document.body.style.userSelect = '';
      }
    });

    // Event listeners
    const toggle = shadowRoot.getElementById('toggle');
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      isEnabled = !isEnabled;
      toggle.classList.toggle('active', isEnabled);
    });

    const stopLossInput = shadowRoot.getElementById('stopLossInput');
    stopLossInput.addEventListener('change', async (e) => {
      const value = parseFloat(e.target.value) || 0;
      stopLossPercent = value;
      await chrome.runtime.sendMessage({
        type: 'SET_SETTINGS',
        data: { stopLossPercent: value }
      });
    });

    // Load current settings
    loadSettings();

    console.log('Console injected');
  }

  async function loadSettings() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (response?.settings) {
        stopLossPercent = response.settings.stopLossPercent || 0;
        const stopLossInput = shadowRoot?.getElementById('stopLossInput');
        if (stopLossInput) {
          stopLossInput.value = stopLossPercent;
        }
      }
    } catch (e) {}
  }

  async function requestStatus() {
    try {
      const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (status) {
        wsConnected = status.wsConnected || false;
        wsLatency = status.wsLatency || 0;
        updateConnectionStatus();
      }
    } catch (e) {}
  }

  function updateConnectionStatus() {
    if (!shadowRoot) return;
    const dot = shadowRoot.getElementById('wsDot');
    const latency = shadowRoot.getElementById('latency');
    if (dot) dot.classList.toggle('connected', wsConnected);
    if (latency) latency.textContent = `${wsLatency}ms`;
  }

  // High-performance update loop
  let lastRoundCheck = 0;
  const ROUND_CHECK_INTERVAL = 10000; // Check for new round every 10 seconds

  function startUIUpdateLoop() {
    console.log('[UI] startUIUpdateLoop called');
    const updateUI = async () => {
      if (!shadowRoot) {
        animationFrameId = requestAnimationFrame(updateUI);
        return;
      }

      const now = Date.now();
      console.log('[UI] updateUI running...');

      try {
        // Periodically check for new round (new market ID) even if slug hasn't changed
        // This is critical for 5-minute Bitcoin markets where conditionId changes each round
        if (now - lastRoundCheck > ROUND_CHECK_INTERVAL) {
          lastRoundCheck = now;
          // Force refresh to check if market ID changed
          await autoDetectMarket(true);
        }

        // Get market data based on current time
        const market = await getCurrentMarketData();
        if (market) {
          if (!currentMarket || currentMarket.yesTokenId !== market.yesTokenId) {
            currentMarket = market;
            updateMarketInfo();
          }
        }

        // Get real-time prices from background (via API)
        // Use yesTokenId to get the price
        if (currentMarket?.yesTokenId) {
          console.log('[Content] Getting price for yesTokenId:', currentMarket.yesTokenId?.substring(0, 20));
          const price = await chrome.runtime.sendMessage({
            type: 'GET_MARKET_PRICE',
            data: { conditionId: currentMarket.yesTokenId }
          });
          console.log('[Content] Price result:', price, 'orderBookData:', orderBookData);

          const bidChanged = price?.bid != orderBookData?.bid; // != to handle null vs number
          const askChanged = price?.ask != orderBookData?.ask;
          console.log('[Content] Price check - bidChanged:', bidChanged, 'askChanged:', askChanged);

          if (price && (bidChanged || askChanged)) {
            orderBookData.bid = price.bid;
            orderBookData.ask = price.ask;
            console.log('[Content] Calling updatePriceDisplay, bid:', orderBookData.bid);
            updatePriceDisplay();
          } else {
            console.log('[Content] Price unchanged, skipping update');
          }
        }

        // Update connection status periodically
        if (now - lastWsUpdate > 5000) {
          await requestStatus();
          lastWsUpdate = now;
        }

        // Get pending pairs
        await fetchPendingPairs();

        // Get position info
        await fetchPosition();

      } catch (error) {
        console.log('[UI] Error in update loop:', error);
      }

      animationFrameId = requestAnimationFrame(updateUI);
    };

    animationFrameId = requestAnimationFrame(updateUI);
  }

  function updatePriceDisplay() {
    console.log('[UI] updatePriceDisplay called, orderBookData:', orderBookData);
    if (!shadowRoot) {
      console.log('[UI] updatePriceDisplay: no shadowRoot');
      return;
    }

    const bestBidEl = shadowRoot.getElementById('bestBid');
    const bestAskEl = shadowRoot.getElementById('bestAsk');
    const spreadEl = shadowRoot.getElementById('spread');

    console.log('[UI] updatePriceDisplay: bestBidEl:', !!bestBidEl, 'bestAskEl:', !!bestAskEl);

    if (bestBidEl) {
      bestBidEl.textContent = orderBookData.bid ? `$${orderBookData.bid.toFixed(2)}` : '--';
      console.log('[UI] Set bestBidEl text to:', bestBidEl.textContent);
      bestBidEl.classList.add('updating');
      setTimeout(() => bestBidEl.classList.remove('updating'), 100);
    }

    if (bestAskEl) {
      bestAskEl.textContent = orderBookData.ask ? `$${orderBookData.ask.toFixed(2)}` : '--';
      bestAskEl.classList.add('updating');
      setTimeout(() => bestAskEl.classList.remove('updating'), 100);
    }

    if (spreadEl && orderBookData.bid && orderBookData.ask) {
      const spread = ((orderBookData.ask - orderBookData.bid) / orderBookData.bid * 100).toFixed(2);
      spreadEl.textContent = `Spread: ${spread}%`;
    }
  }

  async function fetchPendingPairs() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_PENDING_PAIRS' });
      if (response?.pairs) {
        pendingPairs = response.pairs;
        updatePairsDisplay();
      }
    } catch (e) {}
  }

  async function fetchPosition() {
    try {
      const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (status?.orderManager?.positions) {
        positionData = status.orderManager.positions[0];
        updatePositionDisplay();
      }
    } catch (e) {}
  }

  function updatePositionDisplay() {
    if (!shadowRoot) return;
    const card = shadowRoot.getElementById('positionCard');

    if (!positionData || positionData.closed) {
      card.innerHTML = '<div class="empty-state">No open position</div>';
      return;
    }

    const entryPrice = positionData.entryPrice || 0;
    const currentBid = orderBookData.bid || 0;
    const pnl = currentBid && entryPrice ? ((currentBid - entryPrice) / entryPrice * 100) : 0;
    const pnlClass = pnl >= 0 ? 'profit' : 'loss';
    const pnlSign = pnl >= 0 ? '+' : '';

    card.innerHTML = `
      <div class="position-row">
        <span class="position-label">Side</span>
        <span class="position-value ${positionData.outcome === 'yes' ? 'profit' : 'loss'}">${positionData.outcome === 'yes' ? 'UP' : 'DOWN'}</span>
      </div>
      <div class="position-row">
        <span class="position-label">Size</span>
        <span class="position-value">$${positionData.size}</span>
      </div>
      <div class="position-row">
        <span class="position-label">Entry</span>
        <span class="position-value">$${entryPrice.toFixed(2)}</span>
      </div>
      <div class="position-row">
        <span class="position-label">Current</span>
        <span class="position-value">$${currentBid.toFixed(2)}</span>
      </div>
      <div class="position-row">
        <span class="position-label">P&L</span>
        <span class="position-value ${pnlClass}">${pnlSign}${pnl.toFixed(2)}%</span>
      </div>
    `;
  }

  function updatePairsDisplay() {
    if (!shadowRoot) return;
    const list = shadowRoot.getElementById('pairsList');

    if (!pendingPairs?.length) {
      list.innerHTML = '<div class="empty-state">No active orders</div>';
      return;
    }

    list.innerHTML = pendingPairs.map(pair => `
      <div class="pair-item">
        <div>
          <div class="pair-type ${pair.outcome}">${pair.outcome === 'yes' || pair.outcome === 'up' ? 'UP' : 'DOWN'}</div>
          <div class="pair-prices">$${pair.buyPrice?.toFixed(2)} → $${pair.sellPrice?.toFixed(2)}</div>
        </div>
        <span class="pair-status ${pair.status}">${pair.status}</span>
      </div>
    `).join('');
  }

  // Keyboard handling
  function handleKeyDown(event) {
    if (!isEnabled) return;
    if (isInputField(event.target)) return;

    if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      triggerOrder('up');
      return;
    }

    if (event.code === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      triggerOrder('down');
      return;
    }
  }

  function isInputField(element) {
    const tag = element.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || (tag === 'div' && element.isContentEditable);
  }

  async function triggerOrder(direction) {
    console.log('[Content] triggerOrder called, direction:', direction);

    // Always get fresh market data based on current time
    console.log('[Content] Getting current market data...');
    const marketData = await getCurrentMarketData();

    if (!marketData || !marketData.yesTokenId) {
      showNotification('No market detected. Please try again.', 'error');
      return;
    }

    autoDetectedMarket = marketData;
    const outcome = direction === 'up' ? 'yes' : 'no';
    const tokenId = direction === 'up' ? marketData.yesTokenId : marketData.noTokenId;

    console.log('[Content] tokenId:', tokenId);
    console.log('[Content] marketName:', marketData.marketName);

    const finalTokenId = direction === 'up' ? autoDetectedMarket?.yesTokenId : autoDetectedMarket?.noTokenId;
    console.log('[Content] finalTokenId:', finalTokenId);

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'PLACE_ORDER_DIRECT',
        data: {
          tokenId: finalTokenId,
          outcome: outcome,
          marketUrl: window.location.href
        }
      });

      if (response.error) {
        showNotification(response.error, 'error');
      } else {
        const symbol = direction === 'up' ? 'UP' : 'DOWN';
        showNotification(
          `${direction === 'up' ? '📈' : '📉'} ${symbol} Order Created\n` +
          `Buy: $${response.buyPrice?.toFixed(2)} | Sell: $${response.sellPrice?.toFixed(2)}`,
          'success'
        );
      }
    } catch (error) {
      showNotification('Failed: ' + error.message, 'error');
    }
  }

  async function getCurrentMarket() {
    const url = window.location.href;
    let match = url.match(/\/event\/([a-zA-Z0-9-]+)/);

    if (match) {
      const slug = match[1];
      const marketData = await resolveSlugToMarket(slug);
      if (marketData) {
        return { ...marketData, slug, url };
      }
      return { slug, url };
    }

    match = url.match(/\/condition\/([a-f0-9-]+)/);
    if (match) {
      return { conditionId: match[1], url };
    }

    const conditionId = await findConditionIdFromPage();
    if (conditionId) return { conditionId, url };

    return null;
  }

  // Auto-detect market from URL and configure tokens
  let autoDetectedMarket = null;
  let lastDetectedSlug = null;
  let lastMarketRefresh = 0;
  const MARKET_REFRESH_INTERVAL = 15000; // Refresh market ID every 15 seconds for real-time updates (was 30s)

  // Configurable market base slug
  let marketBaseSlug = 'btc-updown-5m';  // Default market

  // Calculate the current 5-minute interval timestamp
  function getCurrent5MinTimestamp() {
    const now = new Date();
    // Round down to nearest 5 minutes
    const minutes = Math.floor(now.getMinutes() / 5) * 5;
    now.setMinutes(minutes, 0, 0);
    // Return Unix timestamp in seconds
    return Math.floor(now.getTime() / 1000);
  }

  // Generate the correct slug for current time
  function getCurrentSlug() {
    const timestamp = getCurrent5MinTimestamp();
    const slug = `${marketBaseSlug}-${timestamp}`;
    console.log('[Auto-detect] Current slug:', slug, 'timestamp:', timestamp);
    return slug;
  }

  // Get current market data directly from API
  async function getCurrentMarketData() {
    const slug = getCurrentSlug();
    console.log('[Auto-detect] Fetching market data for:', slug);

    try {
      const response = await fetch(`https://gamma-api.polymarket.com/events/slug/${slug}`);

      if (!response.ok) {
        console.log('[Auto-detect] API response not OK:', response.status);
        return null;
      }

      const data = await response.json();
      console.log('[Auto-detect] API response:', data.title || data.question);

      // Extract token IDs - log the raw data for debugging
      console.log('[Auto-detect] Raw clobTokenIds:', data.clobTokenIds);
      console.log('[Auto-detect] Raw data:', JSON.stringify(data).substring(0, 500));

      let clobTokenIds = data.clobTokenIds;

      // Handle different formats
      if (typeof clobTokenIds === 'string') {
        try { clobTokenIds = JSON.parse(clobTokenIds); } catch (e) {}
      }

      // If still not an array, try to get from nested markets
      if (!Array.isArray(clobTokenIds) || clobTokenIds.length < 2) {
        console.log('[Auto-detect] Trying nested markets...');
        if (data.markets && data.markets[0]) {
          clobTokenIds = data.markets[0].clobTokenIds;
          if (typeof clobTokenIds === 'string') {
            try { clobTokenIds = JSON.parse(clobTokenIds); } catch (e) {}
          }
        }
      }

      console.log('[Auto-detect] Parsed clobTokenIds:', clobTokenIds, 'type:', typeof clobTokenIds);

      if (!clobTokenIds || !Array.isArray(clobTokenIds) || clobTokenIds.length < 2) {
        console.log('[Auto-detect] No token IDs found');
        return null;
      }

      const yesTokenId = String(clobTokenIds[0]);
      const noTokenId = String(clobTokenIds[1]);
      const marketName = data.title || data.question || slug;
      const conditionId = data.conditionId || (data.markets && data.markets[0]?.conditionId);

      console.log('[Auto-detect] Success! yesTokenId:', yesTokenId?.substring(0, 20), 'noTokenId:', noTokenId?.substring(0, 20));

      // Configure in background
      await chrome.runtime.sendMessage({
        type: 'SET_TOKEN_IDS',
        data: { yesTokenId, noTokenId, marketName, slug, isNewRound: true }
      });

      return {
        yesTokenId,
        noTokenId,
        marketName,
        slug,
        conditionId
      };
    } catch (e) {
      console.log('[Auto-detect] Error:', e.message);
      return null;
    }
  }

  async function autoDetectMarket(forceRefresh = false) {
    const url = window.location.href;
    console.log('[Auto-detect] Current URL:', url);

    // Handle different URL patterns: /event/slug, /zh/event/slug, etc.
    // Matches: /event/btc-updown-5m-1774338900
    const slugMatch = url.match(/\/(?:zh|en|ja|ko|fr|de|es|pt|ru|ar)?event\/([a-zA-Z0-9-]+)/);

    let slug = slugMatch ? slugMatch[1] : null;

    // If no slug in URL, try to get current market based on time
    if (!slug && !lastDetectedSlug) {
      console.log('[Auto-detect] No slug in URL, getting current market from time...');
      const currentMarket = await getCurrentMarketData();
      if (currentMarket) {
        autoDetectedMarket = currentMarket;
        lastDetectedSlug = currentMarket.slug;
        lastMarketRefresh = Date.now();
        updateMarketInfo(autoDetectedMarket);
        showNotification(`✓ Auto-detected: ${currentMarket.marketName}`, 'success');
        return autoDetectedMarket;
      }
    }

    if (!slug) {
      console.log('[Auto-detect] No event slug found in URL, trying to find from page...');
      return await autoDetectFromPage();
    }

    console.log('[Auto-detect] Extracted slug:', slug);

    // Also check if slug contains timestamp and extract the base slug
    // For slug like "btc-updown-5m-1774338900", we need to try both the full slug and the base
    const slugWithTimestamp = slug;
    // Try to extract base slug (remove timestamp if present)
    const baseSlugMatch = slug.match(/^([a-zA-Z]+-[a-zA-Z]+-[0-9]+m)(?:-\d+)?$/);
    const baseSlug = baseSlugMatch ? baseSlugMatch[1] : slug;
    console.log('[Auto-detect] Base slug:', baseSlug);

    const now = Date.now();
    const timeSinceLastRefresh = now - lastMarketRefresh;

    // Always refresh if forceRefresh is true or interval elapsed
    // For 5-minute markets, we need to refresh to get the new conditionId/tokenId each round
    if (slug === lastDetectedSlug && autoDetectedMarket?.yesTokenId && !forceRefresh && timeSinceLastRefresh < MARKET_REFRESH_INTERVAL) {
      console.log('[Auto-detect] Skipping - cached (forceRefresh:', forceRefresh, 'interval:', timeSinceLastRefresh, ')');
      return autoDetectedMarket;
    }

    // Track if the market ID actually changed
    const previousYesTokenId = autoDetectedMarket?.yesTokenId;
    const previousNoTokenId = autoDetectedMarket?.noTokenId;
    const previousConditionId = autoDetectedMarket?.conditionId;

    console.log('[Auto-detect] === Fetching market data ===');
    console.log('[Auto-detect] slug:', slug);
    console.log('[Auto-detect] baseSlug:', baseSlug);
    console.log('[Auto-detect] forceRefresh:', forceRefresh);
    console.log('[Auto-detect] previousYesTokenId:', previousYesTokenId);
    console.log('[Auto-detect] previousConditionId:', previousConditionId);

    // Try with full slug first, then base slug
    let data = null;
    let usedSlug = slug;

    try {
      console.log('[Auto-detect] Trying API with slug:', slug);
      const response = await fetch(`https://gamma-api.polymarket.com/events/slug/${slug}`);

      if (!response.ok) {
        console.log('[Auto-detect] API response not OK:', response.status);
      } else {
        data = await response.json();
        console.log('[Auto-detect] API response received:', data ? 'yes' : 'no');
      }
    } catch (e) {
      console.log('[Auto-detect] API error:', e.message);
    }

    // If no data, try base slug
    if (!data && baseSlug !== slug) {
      console.log('[Auto-detect] Trying API with baseSlug:', baseSlug);
      try {
        const response = await fetch(`https://gamma-api.polymarket.com/events/slug/${baseSlug}`);
        if (response.ok) {
          data = await response.json();
          usedSlug = baseSlug;
          console.log('[Auto-detect] Base slug API succeeded');
        }
      } catch (e) {
        console.log('[Auto-detect] Base slug API error:', e.message);
      }
    }

    if (!data) {
      console.log('[Auto-detect] No data from Gamma API, trying CLOB API...');
      return await autoDetectViaCLOB(slug);
    }

    try {
      // Parse clobTokenIds - it might be a JSON string
      let clobTokenIds = data.clobTokenIds;
      if (typeof clobTokenIds === 'string') {
        try {
          clobTokenIds = JSON.parse(clobTokenIds);
        } catch (e) {
          console.log('[Auto-detect] Failed to parse clobTokenIds');
        }
      }

      // Try alternative: check nested markets array
      if ((!clobTokenIds || !Array.isArray(clobTokenIds) || clobTokenIds.length < 2) && data.markets) {
        const market = data.markets[0];
        if (market?.clobTokenIds) {
          clobTokenIds = typeof market.clobTokenIds === 'string'
            ? JSON.parse(market.clobTokenIds)
            : market.clobTokenIds;
        }
      }

      if (!clobTokenIds || !Array.isArray(clobTokenIds) || clobTokenIds.length < 2) {
        console.log('[Auto-detect] No token IDs found in gamma API, trying CLOB API...');
        // Try alternative: use CLOB API directly
        return await autoDetectViaCLOB(slug);
      }

      const yesTokenId = clobTokenIds[0];
      const noTokenId = clobTokenIds[1];
      const marketName = data.title || data.question || slug;

      // Get conditionId from nested markets array (for 5-minute markets)
      const newConditionId = data.conditionId || (data.markets && data.markets[0]?.conditionId);

      console.log('[Auto-detect] Found market:', { yesTokenId, noTokenId, marketName, conditionId: newConditionId });

      // Check if this is a new round (different token IDs or conditionId)
      const isNewRound = (previousYesTokenId && previousNoTokenId &&
        (yesTokenId !== previousYesTokenId || noTokenId !== previousNoTokenId)) ||
        (previousConditionId && newConditionId && newConditionId !== previousConditionId);

      console.log('[Auto-detect] Token comparison:', {
        prevYes: previousYesTokenId?.substring(0, 10),
        currYes: yesTokenId?.substring(0, 10),
        prevNo: previousNoTokenId?.substring(0, 10),
        currNo: noTokenId?.substring(0, 10),
        prevCond: previousConditionId,
        currCond: newConditionId,
        isNewRound
      });

      if (isNewRound) {
        console.log('[Auto-detect] New round detected! Previous:', previousYesTokenId?.substring(0, 20), 'New:', yesTokenId?.substring(0, 20));
        showNotification('🔄 New round detected, updating market ID...', 'success');
      }

      // Configure tokens in background
      await chrome.runtime.sendMessage({
        type: 'SET_TOKEN_IDS',
        data: { yesTokenId, noTokenId, marketName, slug, isNewRound }
      });

      lastDetectedSlug = slug;
      lastMarketRefresh = now;
      autoDetectedMarket = {
        yesTokenId,
        noTokenId,
        marketName,
        slug,
        conditionId: newConditionId
      };

      // Update UI
      updateMarketInfo(autoDetectedMarket);

      // Show notification
      showNotification(`✓ Auto-detected: ${marketName}`, 'success');

      return autoDetectedMarket;
    } catch (error) {
      console.log('[Auto-detect] Error:', error.message);
      return null;
    }
  }

  // Update market info display (handles both auto-detected and manual)
  function updateMarketInfo(market) {
    if (!shadowRoot) {
      console.log('[updateMarketInfo] shadowRoot not ready');
      return;
    }

    const el = shadowRoot.getElementById('marketInfo');
    if (!el) {
      console.log('[updateMarketInfo] marketInfo element not found');
      return;
    }

    try {
      const name = market?.marketName || market?.slug || currentMarket?.slug || currentMarket?.conditionId?.substring(0, 12) || 'Unknown';
      const autoBadge = market?.yesTokenId ? ' ✓ Auto' : '';
      el.innerHTML = `<span class="market-info-label">Market:</span> ${name}${autoBadge}`;
    } catch (e) {
      console.log('[updateMarketInfo] Error:', e.message);
    }
  }

  // Try to detect market from page HTML
  async function autoDetectFromPage() {
    console.log('[Auto-detect-from-page] Trying to detect from page...');

    try {
      // Look for token IDs in the page HTML or scripts
      const html = document.body.innerHTML;

      // Try to find clobTokenIds in the HTML
      const tokenMatch = html.match(/"clobTokenIds":\s*\[([^\]]+)\]/);
      if (tokenMatch) {
        console.log('[Auto-detect-from-page] Found token IDs in HTML');
        const tokens = tokenMatch[1].match(/"([^"]+)"/g);
        if (tokens && tokens.length >= 2) {
          const yesTokenId = tokens[0].replace(/"/g, '');
          const noTokenId = tokens[1].replace(/"/g, '');

          // Try to find conditionId
          const condMatch = html.match(/"conditionId":\s*"([^"]+)"/);
          const conditionId = condMatch ? condMatch[1] : null;

          console.log('[Auto-detect-from-page] Found:', { yesTokenId, noTokenId, conditionId });

          // Configure in background
          await chrome.runtime.sendMessage({
            type: 'SET_TOKEN_IDS',
            data: { yesTokenId, noTokenId, conditionId, marketName: 'From Page' }
          });

          return { yesTokenId, noTokenId, conditionId, marketName: 'From Page' };
        }
      }

      // Try to find from window.__NEXT_DATA__ or similar
      const scriptMatch = html.match(/window\.__NEXT_DATA__\s*=\s*({[^}]+})/);
      if (scriptMatch) {
        try {
          const nextData = JSON.parse(scriptMatch[1]);
          console.log('[Auto-detect-from-page] Found NEXT_DATA');
          // Try to extract from props
        } catch (e) {}
      }

    } catch (e) {
      console.log('[Auto-detect-from-page] Error:', e.message);
    }

    console.log('[Auto-detect-from-page] Could not detect from page');
    return null;
  }

  async function findConditionIdFromPage() {
    try {
      // Check HTML
      const match = document.body.innerHTML.match(/"conditionId":\s*"([^"]+)"/);
      if (match) return match[1];

      // Check scripts
      const scripts = document.querySelectorAll('script');
      for (const script of scripts) {
        const content = script.textContent || '';
        const condMatch = content.match(/conditionId["']?\s*:\s*["']?([a-f0-9]{32,})/i);
        if (condMatch) return condMatch[1];
      }

      // Try API
      const urlMatch = window.location.href.match(/\/event\/([a-zA-Z0-9-]+)/);
      if (urlMatch) {
        return await resolveSlugToConditionId(urlMatch[1]);
      }
    } catch (e) {}
    return null;
  }

  async function resolveSlugToConditionId(slug) {
    try {
      const response = await fetch(`https://clob.polymarket.com/markets?slug=${slug}`);
      if (response.ok) {
        const data = await response.json();
        return data?.conditionId || data?.[0]?.conditionId;
      }
    } catch (e) {}
    return null;
  }

  // Resolve slug to full market data including token IDs
  async function resolveSlugToMarket(slug) {
    try {
      const response = await fetch(`https://gamma-api.polymarket.com/events/slug/${slug}`);
      if (response.ok) {
        const data = await response.json();

        // Handle both top-level and nested markets format
        const conditionId = data.conditionId || (data.markets && data.markets[0]?.conditionId);

        // Get clobTokenIds - may be at top level or in markets array
        let clobTokenIds = data.clobTokenIds;
        if (typeof clobTokenIds === 'string') {
          try {
            clobTokenIds = JSON.parse(clobTokenIds);
          } catch (e) {}
        }
        // Try nested markets array if not at top level
        if ((!clobTokenIds || !Array.isArray(clobTokenIds) || clobTokenIds.length < 2) && data.markets) {
          clobTokenIds = data.markets[0]?.clobTokenIds;
          if (typeof clobTokenIds === 'string') {
            clobTokenIds = JSON.parse(clobTokenIds);
          }
        }

        if (clobTokenIds && Array.isArray(clobTokenIds) && clobTokenIds.length >= 2) {
          return {
            conditionId: conditionId,
            yesTokenId: clobTokenIds[0],
            noTokenId: clobTokenIds[1],
            marketName: data.title || data.question || slug
          };
        }
      }
    } catch (e) {
      console.log('[resolveSlugToMarket] Error:', e);
    }
    return null;
  }

  // Fallback: try to get token IDs via CLOB API
  async function autoDetectViaCLOB(slug) {
    try {
      console.log('[Auto-detect-CLOB] Fetching via CLOB API');
      const response = await fetch(`https://clob.polymarket.com/markets?slug=${slug}`);

      if (!response.ok) {
        console.log('[Auto-detect-CLOB] API failed');
        return null;
      }

      const data = await response.json();
      const market = Array.isArray(data) ? data[0] : data;

      if (!market) {
        console.log('[Auto-detect-CLOB] No market data');
        return null;
      }

      const yesTokenId = market.clobTokenIds?.[0];
      const noTokenId = market.clobTokenIds?.[1];

      if (!yesTokenId || !noTokenId) {
        console.log('[Auto-detect-CLOB] No token IDs in response');
        return null;
      }

      const marketName = market.question || market.title || slug;
      console.log('[Auto-detect-CLOB] Found:', { yesTokenId: yesTokenId?.substring(0, 20), noTokenId: noTokenId?.substring(0, 20), marketName });

      // Configure tokens in background
      await chrome.runtime.sendMessage({
        type: 'SET_TOKEN_IDS',
        data: { yesTokenId, noTokenId, marketName, slug }
      });

      lastDetectedSlug = slug;
      autoDetectedMarket = {
        yesTokenId,
        noTokenId,
        marketName,
        slug
      };

      updateMarketInfo(autoDetectedMarket);

      return autoDetectedMarket;

    } catch (error) {
      console.log('[Auto-detect-CLOB] Error:', error.message);
      return null;
    }
  }

  function showNotification(message, type) {
    const n = document.createElement('div');
    n.textContent = message;
    n.style.cssText = `
      position: fixed; top: 20px; right: 320px; z-index: 999999;
      padding: 16px 24px; border-radius: 8px;
      font-family: -apple-system, sans-serif; font-size: 14px;
      box-shadow: 0 4px 20px rgba(0,0,0,0.3);
      animation: pm-slide-in 0.3s ease-out;
      max-width: 320px; white-space: pre-wrap;
      background: ${type === 'success' ? '#10b981' : '#ef4444'}; color: white;
    `;
    document.body.appendChild(n);
    setTimeout(() => { n.style.animation = 'pm-slide-out 0.3s'; setTimeout(() => n.remove(), 300); }, 4000);
  }

  // Animation styles
  const style = document.createElement('style');
  style.textContent = `
    @keyframes pm-slide-in { from { transform: translateX(100%); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
    @keyframes pm-slide-out { from { transform: translateX(0); opacity: 1; } to { transform: translateX(100%); opacity: 0; } }
  `;
  document.head.appendChild(style);
})();
