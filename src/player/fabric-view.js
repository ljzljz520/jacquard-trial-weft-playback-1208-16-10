export const COLORS = Object.freeze({
  trial: '#e8a33d',
  cloth: '#4f9dd6',
  voided: '#8a5a5a',
  trialFill: 'rgba(232,163,61,0.16)',
  clothFill: 'rgba(79,157,214,0.16)',
  voidFill: 'rgba(138,90,90,0.16)',
});

// Renders the fabric strip. Every call is a pure function of the engine's
// pending column codes, so frames cannot advance unless new bytes arrived.
export class FabricView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.columns = [];
    this.displayed = 0;
    this.maxColumns = 4096;
    this.dpr = 1;
    this.width = 0;
    this.height = 0;
  }

  resize(cssWidth, cssHeight) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
    this.width = Math.max(1, Math.floor(cssWidth));
    this.height = Math.max(1, Math.floor(cssHeight));
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.maxColumns = Math.max(64, this.width * 2);
    this._trim();
    this.render();
  }

  append(codes) {
    if (!codes || codes.length === 0) return;
    for (let i = 0; i < codes.length; i++) this.columns.push(codes[i]);
    this.displayed += codes.length;
    this._trim();
  }

  clear() {
    this.columns.length = 0;
    this.displayed = 0;
    this.render();
  }

  _trim() {
    const overflow = this.columns.length - this.maxColumns;
    if (overflow > 0) this.columns.splice(0, overflow);
  }

  render() {
    const { ctx, width, height, dpr } = this;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#10141b';
    ctx.fillRect(0, 0, width, height);

    // Faint warp lines give the strip a woven texture without implying data.
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = 0; y <= height; y += 12) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    const n = this.columns.length;
    if (n === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = '12px "NotoSC", system-ui, sans-serif';
      ctx.fillText('等待纬行…', 12, height / 2);
      return;
    }

    const colW = width / n;
    const barW = Math.max(1, colW * 0.72);
    for (let i = 0; i < n; i++) {
      const code = this.columns[i];
      const x = i * colW + (colW - barW) / 2;
      if (code === 0) {
        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, COLORS.trialFill);
        grad.addColorStop(1, 'rgba(232,163,61,0.04)');
        ctx.fillStyle = grad;
        ctx.fillRect(x, height * 0.18, barW, height * 0.64);
        ctx.fillStyle = COLORS.trial;
        ctx.fillRect(x, height * 0.18, barW, 2);
      } else if (code === 1) {
        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, COLORS.clothFill);
        grad.addColorStop(1, 'rgba(79,157,214,0.04)');
        ctx.fillStyle = grad;
        ctx.fillRect(x, 0, barW, height);
        ctx.fillStyle = COLORS.cloth;
        ctx.fillRect(x, 0, barW, 2);
        ctx.fillRect(x, height - 2, barW, 2);
      } else {
        ctx.fillStyle = COLORS.voidFill;
        ctx.fillRect(x, height * 0.35, barW, height * 0.3);
        ctx.fillStyle = COLORS.voided;
        ctx.fillRect(x, height * 0.35, barW, 2);
      }
    }

    // The committed seam: everything right of it is official cloth.
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath();
    ctx.moveTo(width - 0.5, 0);
    ctx.lineTo(width - 0.5, height);
    ctx.stroke();
  }
}
