import { useEffect, useRef } from "react";

/** Compact peak waveform drawn on a DPI-aware canvas. */
export function MiniWaveform({ peaks, color, progress }: { peaks?: number[]; color: string; progress?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const mid = h / 2;
      if (!peaks || peaks.length === 0) {
        ctx.fillStyle = "rgba(155,170,188,0.25)";
        ctx.fillRect(0, mid - 0.5, w, 1);
        return;
      }
      const bar = 2;
      const gap = 1;
      const n = Math.floor(w / (bar + gap));
      const playedX = progress !== undefined ? progress * w : -1;
      for (let i = 0; i < n; i++) {
        const from = Math.floor((i / n) * peaks.length);
        const to = Math.max(from + 1, Math.floor(((i + 1) / n) * peaks.length));
        let p = 0;
        for (let k = from; k < to; k++) p = Math.max(p, peaks[k]);
        const bh = Math.max(1, p * (h - 2));
        const x = i * (bar + gap);
        ctx.fillStyle = playedX >= 0 && x <= playedX ? "#F2F5FA" : color;
        ctx.globalAlpha = playedX >= 0 && x > playedX ? 0.55 : 0.9;
        ctx.fillRect(x, mid - bh / 2, bar, bh);
      }
      ctx.globalAlpha = 1;
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [peaks, color, progress]);

  return <canvas ref={ref} className="mini-wave" aria-hidden />;
}
