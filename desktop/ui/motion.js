(function () {
  const MODE_COLORS = {
    default: [129, 140, 248],
    auto: [52, 211, 153],
    turbo: [110, 231, 183],
  };

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  class KineticMotionEngine {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.running = false;
      this.rafId = 0;
      this.t = 0;
      this.mode = 'auto';
      this.accent = [...MODE_COLORS.auto];
      this.addWave = new Float32Array(72);
      this.delWave = new Float32Array(72);
      this.particles = [];
      this.pulses = [];
      this.callouts = [];
      this.sampleAccum = 0;
      this.lastTime = 0;

      this.resize = this.resize.bind(this);
      this.tick = this.tick.bind(this);
      this.onVisibility = this.onVisibility.bind(this);

      window.addEventListener('resize', this.resize);
      document.addEventListener('visibilitychange', this.onVisibility);
      this.resize();
      this.start();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = rect.width;
      this.height = rect.height;
      this.canvas.width = Math.round(rect.width * this.dpr);
      this.canvas.height = Math.round(rect.height * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }

    setMode(mode) {
      this.mode = MODE_COLORS[mode] ? mode : 'auto';
      this.pulses.push({
        x: this.width * 0.5,
        y: this.height * 0.52,
        r: 8,
        maxR: Math.max(this.width, this.height) * 0.58,
        alpha: 0.42,
        color: MODE_COLORS[this.mode],
      });
    }

    seedFromEvents(events) {
      if (!Array.isArray(events) || events.length === 0) return;
      this.addWave.fill(0);
      this.delWave.fill(0);
      const recent = events.slice(0, 72).reverse();
      const offset = 72 - recent.length;
      for (let i = 0; i < recent.length; i++) {
        const ev = recent[i];
        const added = Number(ev.linesAdded || 0);
        const removed = Number(ev.linesRemoved || 0);
        this.addWave[offset + i] = Math.min(1, added / 40 + (ev.status === 'ok' ? 0.08 : 0.02));
        this.delWave[offset + i] = Math.min(1, removed / 40);
      }
    }

    spawnCallout(x, y, text, color) {
      this.callouts.push({
        x,
        y,
        text,
        color,
        life: 1,
        vy: -34,
      });
      if (this.callouts.length > 8) this.callouts.shift();
    }

    triggerEvent(ev) {
      const added = Number(ev.linesAdded || 0);
      const removed = Number(ev.linesRemoved || 0);
      const isEdit = ev.tool === 'write_file' || ev.tool === 'edit_file';

      this.shiftWaves(
        Math.min(1, added / 30 + (isEdit ? 0.28 : 0.14)),
        Math.min(1, removed / 30)
      );

      const cx = this.width * (0.28 + Math.random() * 0.44);
      const cy = this.height * 0.52;

      if (isEdit && ev.status === 'ok') {
        const addCount = Math.min(34, Math.max(7, Math.ceil(added * 0.85)));
        for (let i = 0; i < addCount; i++) {
          this.particles.push({
            x: cx + (Math.random() - 0.5) * 60,
            y: cy,
            vx: (Math.random() - 0.5) * 145,
            vy: -(48 + Math.random() * 130),
            r: 1.5 + Math.random() * 2.8,
            life: 1,
            decay: 0.55 + Math.random() * 0.5,
            color: [52, 211, 153],
          });
        }
        const delCount = Math.min(28, Math.ceil(removed * 0.9));
        for (let i = 0; i < delCount; i++) {
          this.particles.push({
            x: cx + (Math.random() - 0.5) * 60,
            y: cy,
            vx: (Math.random() - 0.5) * 125,
            vy: 35 + Math.random() * 110,
            r: 1.5 + Math.random() * 2.5,
            life: 1,
            decay: 0.55 + Math.random() * 0.5,
            color: [129, 140, 248],
          });
        }
        this.pulses.push({ x: cx, y: cy, r: 4, maxR: 138, alpha: 0.72, color: [52, 211, 153] });
        if (added > 0) this.spawnCallout(cx - 14, cy - 18, `+${added}`, [110, 231, 183]);
        if (removed > 0) this.spawnCallout(cx + 22, cy - 4, `−${removed}`, [199, 210, 254]);
      } else {
        const color =
          ev.status === 'error' || ev.status === 'denied'
            ? [129, 140, 248]
            : ev.tool === 'run_command'
              ? [129, 140, 248]
              : [129, 140, 248];
        this.pulses.push({ x: cx, y: cy, r: 4, maxR: 105, alpha: 0.58, color });
        for (let i = 0; i < 8; i++) {
          const angle = (Math.PI * 2 * i) / 8 + Math.random() * 0.3;
          const speed = 42 + Math.random() * 56;
          this.particles.push({
            x: cx,
            y: cy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            r: 1.4 + Math.random() * 1.9,
            life: 1,
            decay: 0.9,
            color,
          });
        }
      }
    }

    shiftWaves(addVal, delVal) {
      for (let i = 0; i < this.addWave.length - 1; i++) {
        this.addWave[i] = this.addWave[i + 1];
        this.delWave[i] = this.delWave[i + 1];
      }
      this.addWave[this.addWave.length - 1] = addVal;
      this.delWave[this.delWave.length - 1] = delVal;
    }

    onVisibility() {
      if (document.hidden) {
        this.stop();
      } else {
        this.lastTime = 0;
        this.start();
      }
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.rafId = requestAnimationFrame(this.tick);
    }

    stop() {
      this.running = false;
      cancelAnimationFrame(this.rafId);
    }

    tick(now) {
      if (!this.running) return;
      const dt = this.lastTime ? Math.min(0.05, (now - this.lastTime) / 1000) : 0.016;
      this.lastTime = now;
      this.t += dt;

      if (this.width === 0 || this.height === 0) {
        this.resize();
      }

      const target = MODE_COLORS[this.mode] || MODE_COLORS.auto;
      for (let i = 0; i < 3; i++) {
        this.accent[i] = lerp(this.accent[i], target[i], Math.min(1, dt * 4));
      }

      this.sampleAccum += dt;
      if (this.sampleAccum >= 0.14) {
        this.sampleAccum = 0;
        const speed = this.mode === 'turbo' ? 1.85 : 1;
        const ambient = 0.045 + 0.028 * Math.sin(this.t * 2.1 * speed);
        this.shiftWaves(ambient, 0);
      }

      this.draw(dt);
      this.rafId = requestAnimationFrame(this.tick);
    }

    buildSplinePoints(arr, dir, midY, amp) {
      const len = arr.length;
      const stepX = this.width / (len - 1);
      const pts = new Array(len);
      for (let i = 0; i < len; i++) {
        const ripple = Math.sin(this.t * 2.4 + i * 0.26) * 2.2;
        pts[i] = {
          x: i * stepX,
          y: midY + dir * (arr[i] * amp + Math.abs(ripple)),
        };
      }
      return pts;
    }

    traceCubicSpline(ctx, pts) {
      if (pts.length < 2) return;
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i === 0 ? i : i - 1];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
      }
    }

    drawWave(arr, dir, rgb, midY, amp) {
      const ctx = this.ctx;
      const pts = this.buildSplinePoints(arr, dir, midY, amp);

      // Filled gradient ribbon
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(pts[0].x, pts[0].y);
      this.traceCubicSpline(ctx, pts);
      ctx.lineTo(this.width, midY);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, midY, 0, midY + dir * amp);
      grad.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.34)`);
      grad.addColorStop(0.65, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.08)`);
      grad.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.01)`);
      ctx.fillStyle = grad;
      ctx.fill();

      // Soft outer glow pass
      ctx.beginPath();
      this.traceCubicSpline(ctx, pts);
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.28)`;
      ctx.lineWidth = 4.6;
      ctx.stroke();

      // Crisp luminous core stroke
      ctx.beginPath();
      this.traceCubicSpline(ctx, pts);
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.92)`;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    draw(dt) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      if (!w || !h) return;

      ctx.clearRect(0, 0, w, h);

      // Subtle horizon grid
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
      ctx.lineWidth = 1;
      for (let y = 32; y < h; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(w, y + 0.5);
        ctx.stroke();
      }

      // Soft mode aura glow
      const [ar, ag, ab] = this.accent.map(Math.round);
      const aura = ctx.createRadialGradient(w * 0.5, h * 0.52, 8, w * 0.5, h * 0.52, w * 0.52);
      aura.addColorStop(0, `rgba(${ar},${ag},${ab},0.17)`);
      aura.addColorStop(0.6, `rgba(${ar},${ag},${ab},0.05)`);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, w, h);

      const midY = h * 0.54;
      const amp = h * 0.34;

      // Center baseline
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();

      // Dual-channel cubic spline ribbons
      this.drawWave(this.addWave, -1, [52, 211, 153], midY, amp);
      this.drawWave(this.delWave, 1, [129, 140, 248], midY, amp * 0.85);

      // Expanding pulse rings
      for (let i = this.pulses.length - 1; i >= 0; i--) {
        const p = this.pulses[i];
        p.r += (p.maxR - p.r) * Math.min(1, dt * 4.5) + dt * 26;
        p.alpha -= dt * 0.88;
        if (p.alpha <= 0.01) {
          this.pulses.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${p.color[0]},${p.color[1]},${p.color[2]},${p.alpha.toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Physics spark particles
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= p.decay * dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.96;
        p.vy *= 0.96;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.color[0]},${p.color[1]},${p.color[2]},${(p.life * 0.95).toFixed(3)})`;
        ctx.fill();
      }

      // Floating +N / -M delta callouts
      ctx.font = '700 12px ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, monospace';
      ctx.textAlign = 'center';
      for (let i = this.callouts.length - 1; i >= 0; i--) {
        const c = this.callouts[i];
        c.life -= dt * 0.72;
        if (c.life <= 0) {
          this.callouts.splice(i, 1);
          continue;
        }
        c.y += c.vy * dt;
        c.vy *= 0.97;
        ctx.fillStyle = `rgba(${c.color[0]},${c.color[1]},${c.color[2]},${Math.min(1, c.life * 1.4).toFixed(3)})`;
        ctx.fillText(c.text, c.x, c.y);
      }
      ctx.textAlign = 'left';
    }
  }

  function animateNumber(el, target, prefix = '', duration = 420) {
    if (!el) return;
    const from = Number(el.dataset.val || 0);
    el.dataset.val = String(target);
    if (from === target) {
      el.textContent = `${prefix}${target}`;
      return;
    }
    const start = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const current = Math.round(from + (target - from) * eased);
      el.textContent = `${prefix}${current}`;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  window.MCPMotion = { KineticMotionEngine, animateNumber };
})();
