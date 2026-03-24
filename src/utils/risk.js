// Risk Manager - handles position limits and daily loss caps

export class RiskManager {
  constructor(settings) {
    this.settings = settings;
    this.positions = new Map(); // conditionId -> { yes, no }
    this.dailyStats = {
      trades: 0,
      volume: 0,
      pnl: 0,
      lastReset: Date.now()
    };
  }

  updateSettings(settings) {
    this.settings = settings;
  }

  canTrade() {
    this.checkDailyReset();

    // Check max position
    let totalPosition = 0;
    for (const pos of this.positions.values()) {
      totalPosition += pos.yes + pos.no;
    }
    if (totalPosition >= this.settings.maxPosition) {
      return { allowed: false, reason: 'MAX_POSITION' };
    }

    // Check daily loss
    if (this.dailyStats.pnl <= -this.settings.maxDailyLoss) {
      return { allowed: false, reason: 'DAILY_LOSS_LIMIT' };
    }

    return { allowed: true };
  }

  recordTrade(tradeResult) {
    this.dailyStats.trades++;
    this.dailyStats.volume += tradeResult.size || 0;
  }

  recordPnL(pnl) {
    this.dailyStats.pnl += pnl;
  }

  updatePosition(conditionId, outcome, amount) {
    if (!this.positions.has(conditionId)) {
      this.positions.set(conditionId, { yes: 0, no: 0 });
    }

    const pos = this.positions.get(conditionId);
    if (outcome === 'yes') {
      pos.yes += amount;
    } else {
      pos.no += amount;
    }
  }

  getPosition(conditionId) {
    return this.positions.get(conditionId) || { yes: 0, no: 0 };
  }

  getDailyStats() {
    this.checkDailyReset();
    return { ...this.dailyStats };
  }

  checkDailyReset() {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    if (now - this.dailyStats.lastReset > dayMs) {
      this.dailyStats = {
        trades: 0,
        volume: 0,
        pnl: 0,
        lastReset: now
      };
    }
  }

  reset() {
    this.positions.clear();
    this.dailyStats = {
      trades: 0,
      volume: 0,
      pnl: 0,
      lastReset: Date.now()
    };
  }
}
