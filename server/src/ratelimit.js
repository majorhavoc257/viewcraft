'use strict';
// Token buckets keyed by IP address or device ID.

class RateLimiter {
  // rate: tokens added per second; burst: bucket size.
  constructor({ rate, burst, now = Date.now }) {
    this.rate = rate;
    this.burst = burst;
    this.now = now;
    this.buckets = new Map();
  }

  take(key, cost = 1) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.burst, t };
      this.buckets.set(key, b);
    }
    b.tokens = Math.min(this.burst, b.tokens + ((t - b.t) / 1000) * this.rate);
    b.t = t;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  // Forget full buckets so the map doesn't grow forever.
  sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((t - b.t) / 1000) * this.rate >= this.burst) this.buckets.delete(k);
    }
  }
}

module.exports = { RateLimiter };
