// Popup Script - handles UI interactions

document.addEventListener('DOMContentLoaded', async () => {
  await loadStatus();
  await loadSettings();
  await loadTokenStatus();
  setupEventListeners();
  startPingLoop();
});

function setupEventListeners() {
  document.getElementById('saveCredentials').addEventListener('click', saveCredentials);
  document.getElementById('saveSettings').addEventListener('click', saveSettings);
  document.getElementById('saveRisk').addEventListener('click', saveRisk);
  document.getElementById('saveTokens').addEventListener('click', saveTokens);
  document.getElementById('panicButton').addEventListener('click', panicCancel);
}

async function sendMessage(message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('Request timeout'));
    }, 5000);

    chrome.runtime.sendMessage(message, (response) => {
      clearTimeout(timeout);
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
      } else {
        resolve(response);
      }
    });
  });
}

async function loadStatus() {
  try {
    const status = await sendMessage({ type: 'GET_STATUS' });

    const statusDot = document.getElementById('statusDot');
    if (status.connected) {
      statusDot.classList.add('connected');
    } else {
      statusDot.classList.remove('connected');
    }

    // Update stats if available
    if (status.orderManager) {
      document.getElementById('tradeCount').textContent =
        status.orderManager.activeOrders || 0;
    }
  } catch (error) {
    console.error('Failed to load status:', error);
  }
}

async function loadSettings() {
  try {
    const { settings } = await sendMessage({ type: 'GET_SETTINGS' });

    if (settings) {
      document.getElementById('amount').value = settings.amount || 100;
      document.getElementById('spread').value = settings.spread || 0.05;
      document.getElementById('timeout').value = settings.timeout || 30;
      document.getElementById('maxPosition').value = settings.maxPosition || 1000;
      document.getElementById('maxDailyLoss').value = settings.maxDailyLoss || 500;
      document.getElementById('stopLossPercent').value = settings.stopLossPercent || 0;

      // Load token IDs
      if (settings.yesTokenId) {
        document.getElementById('yesTokenId').value = settings.yesTokenId;
      }
      if (settings.noTokenId) {
        document.getElementById('noTokenId').value = settings.noTokenId;
      }
    }
  } catch (error) {
    console.error('Failed to load settings:', error);
  }
}

async function loadTokenStatus() {
  try {
    const { settings } = await sendMessage({ type: 'GET_SETTINGS' });
    const tokenStatus = document.getElementById('tokenStatus');

    if (settings?.yesTokenId && settings?.noTokenId) {
      if (tokenStatus) {
        tokenStatus.textContent = `✓ Tokens configured: Yes ${settings.yesTokenId.substring(0, 8)}... / No ${settings.noTokenId.substring(0, 8)}...`;
        tokenStatus.style.color = '#22c55e';
      }
    } else if (settings?.marketName) {
      if (tokenStatus) {
        tokenStatus.textContent = `✓ Auto-detected: ${settings.marketName}`;
        tokenStatus.style.color = '#22c55e';
      }
    } else {
      if (tokenStatus) {
        tokenStatus.textContent = 'No tokens configured. Enter manually or visit a market page.';
        tokenStatus.style.color = '#666';
      }
    }
  } catch (error) {
    console.error('Failed to load token status:', error);
  }
}

async function saveCredentials() {
  const apiKey = document.getElementById('apiKey').value.trim();
  const apiAddress = document.getElementById('apiAddress').value.trim();
  const apiSecret = document.getElementById('apiSecret').value.trim();
  const btn = document.getElementById('saveCredentials');

  if (!apiKey || !apiAddress) {
    alert('Please enter both API Key and Wallet Address');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Saving...';

  try {
    console.log('Sending credentials...');
    const response = await sendMessage({
      type: 'SET_CREDENTIALS',
      data: { key: apiKey, address: apiAddress, secret: apiSecret }
    });
    console.log('Response:', response);

    if (response.error) {
      alert('Error: ' + response.error);
    } else {
      alert('Credentials saved successfully');
      loadStatus();
    }
  } catch (error) {
    console.error('Save error:', error);
    alert('Error saving credentials: ' + error.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Credentials';
  }
}

async function saveSettings() {
  const amount = parseFloat(document.getElementById('amount').value);
  const spread = parseFloat(document.getElementById('spread').value);
  const timeout = parseInt(document.getElementById('timeout').value);

  if (amount <= 0 || spread <= 0 || timeout <= 0) {
    alert('Please enter valid values');
    return;
  }

  try {
    const response = await sendMessage({
      type: 'SET_SETTINGS',
      data: { amount, spread, timeout }
    });

    if (response.error) {
      alert('Error: ' + response.error);
    } else {
      alert('Settings saved');
    }
  } catch (error) {
    alert('Error: ' + error.message);
  }
}

async function saveRisk() {
  const maxPosition = parseFloat(document.getElementById('maxPosition').value);
  const maxDailyLoss = parseFloat(document.getElementById('maxDailyLoss').value);
  const stopLossPercent = parseFloat(document.getElementById('stopLossPercent').value) || 0;

  if (maxPosition < 0 || maxDailyLoss < 0 || stopLossPercent < 0) {
    alert('Please enter valid values');
    return;
  }

  try {
    const response = await sendMessage({
      type: 'SET_SETTINGS',
      data: { maxPosition, maxDailyLoss, stopLossPercent }
    });

    if (response.error) {
      alert('Error: ' + response.error);
    } else {
      alert('Risk settings saved');
    }
  } catch (error) {
    alert('Error: ' + error.message);
  }
}

async function saveTokens() {
  const yesTokenId = document.getElementById('yesTokenId').value.trim();
  const noTokenId = document.getElementById('noTokenId').value.trim();

  if (!yesTokenId || !noTokenId) {
    alert('Please enter both Yes and No Token IDs');
    return;
  }

  try {
    const response = await sendMessage({
      type: 'SET_TOKEN_IDS',
      data: { yesTokenId, noTokenId }
    });

    if (response.error) {
      alert('Error: ' + response.error);
    } else {
      document.getElementById('tokenStatus').textContent = '✓ Tokens saved! Preloading orderbooks...';
      setTimeout(() => {
        document.getElementById('tokenStatus').textContent = '';
      }, 3000);
    }
  } catch (error) {
    alert('Error: ' + error.message);
  }
}

async function panicCancel() {
  if (!confirm('⚠️ Are you sure you want to cancel ALL orders? This cannot be undone.')) {
    return;
  }

  try {
    const response = await sendMessage({ type: 'CANCEL_ALL' });

    if (response.error) {
      alert('Error: ' + response.error);
    } else {
      alert('All orders cancelled');
      loadStatus();
    }
  } catch (error) {
    alert('Error: ' + error.message);
  }
}

async function startPingLoop() {
  const pingDisplay = document.querySelector('.ping-value');

  const ping = async () => {
    try {
      const start = Date.now();
      await fetch('https://clob.polymarket.com/health');
      const latency = Date.now() - start;
      pingDisplay.textContent = latency;
    } catch (error) {
      pingDisplay.textContent = '--';
    }
  };

  ping();
  setInterval(ping, 10000);
}

// Listen for order updates
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'ORDER_UPDATE') {
    console.log('Order update:', message.data);
    // Could update UI here if needed
  }
});
