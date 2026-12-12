// Playback clock for the visual player. The clock only advances while the feed
// is open; it can slow down or catch up, but it never invents fabric. All
// visible growth is driven by parsed wefts, so a stopped feed leaves the
// picture static after at most one settling frame.

export class PlaybackClock {
  constructor({ onFrame = null, now = () => performance.now() } = {}) {
    this.onFrame = onFrame;
    this.now = now;
    this.playing = false;
    this.rafId = 0;
    this.lastTick = 0;
    this.accumMs = 0;
    this.intervalMs = 16;
    this.frameCount = 0;
    this._loop = this._loop.bind(this);
  }

  start() {
    if (this.playing) return;
    this.playing = true;
    this.lastTick = this.now();
    this.rafId = requestAnimationFrame(this._loop);
  }

  stop() {
    this.playing = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  setInterval(ms) {
    this.intervalMs = Math.max(8, Math.min(1000, ms));
  }

  _loop(timestamp) {
    if (!this.playing) return;
    const t = typeof timestamp === 'number' ? timestamp : this.now();
    this.accumMs += t - this.lastTick;
    this.lastTick = t;

    let budget = 4;
    while (this.accumMs >= this.intervalMs && budget > 0) {
      this.accumMs -= this.intervalMs;
      budget -= 1;
      if (this.onFrame && this.onFrame(this.frameCount) === false) {
        this.accumMs = 0;
        break;
      }
      this.frameCount += 1;
    }
    if (this.accumMs > this.intervalMs * 8) this.accumMs = this.intervalMs;

    this.rafId = requestAnimationFrame(this._loop);
  }
}
