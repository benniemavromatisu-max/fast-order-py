# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Chrome Extension (Manifest V3) for automated Polymarket trading with keyboard-driven order placement. The extension connects to Polymarket's CLOB API and provides real-time price updates via WebSocket.

## Architecture

```
src/
├── background/
│   └── background.js       # Service worker - API client, order management, WebSocket, message handling
├── content/
│   └── content.js          # Injected UI (Shadow DOM) - floating console, keyboard shortcuts, auto-market detection
├── popup/
│   ├── popup.html          # Extension popup UI
│   └── popup.js            # Popup logic
└── utils/
    └── all-in-one.js       # Bundled utilities: CryptoUtils, RiskManager, WebSocketManager, PolymarketAPI, OrderManager
```

## Key Components

**Background Service Worker:**
- Handles all Polymarket CLOB API communication
- Manages order pairs (buy/sell spread trading)
- Real-time price updates via WebSocket (`wss://ws-subscriptions-clob.polymarket.com/ws/market`)
- Risk management (max position, daily loss limits, stop-loss)
- Message handling between popup, content script, and extension

**Content Script:**
- Auto-detects markets from Polymarket URLs (`/event/{slug}`)
- Injects floating trading console using Shadow DOM
- Keyboard shortcuts: Space = Buy UP, Enter = Buy DOWN
- Real-time orderbook display and position tracking

**API Endpoints:**
- CLOB: `https://clob.polymarket.com`
- Gamma API: `https://gamma-api.polymarket.com`

## Common Development Tasks

### Load Extension in Chrome
1. Open `chrome://extensions/`
2. Enable "Developer mode"
3. Click "Load unpacked"
4. Select the project directory

### Test Changes
- Make changes to source files
- Click "Reload" on the extension in `chrome://extensions/`
- Refresh the target Polymarket page

### Debug
- Background worker: `chrome://extensions/` → "Service worker" link
- Content script: Open DevTools on Polymarket page
- Check console for `[WS]`, `[Background]`, `[Auto-detect]` log tags

## Message Types (Background ↔ Content)

| Type | Direction | Purpose |
|------|-----------|---------|
| `SET_CREDENTIALS` | → | Save API key/secret |
| `SET_SETTINGS` | → | Update trading settings |
| `GET_STATUS` | → | Get connection/position status |
| `PLACE_BULLISH` / `PLACE_BEARISH` | → | Place order |
| `PLACE_ORDER_DIRECT` | → | Place order with tokenId |
| `GET_MARKET_PRICE` | → | Get cached real-time price |
| `GET_PENDING_PAIRS` | → | Get active order pairs |
| `SET_TOKEN_IDS` | → | Configure market tokens |
| `ORDER_UPDATE` | ← | Order status change notification |

## Important Implementation Notes

- The extension uses tokenId-based ordering (`createOrderByTokenId`) for faster execution
- Market auto-detection polls the Gamma API and handles 5-minute markets where conditionId changes each round
- WebSocket subscriptions use `tokenId` (clobTokenId), not conditionId
- Orderbook is preloaded and cached for sub-second order placement
- Stop-loss triggers when price drops by configured percentage from entry
