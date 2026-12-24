import { useEffect, useRef } from "react";
import type { HistogramData } from "../imaging/colorGradingPipeline";

interface HistogramCanvasProps {
  histogram: HistogramData | null;
  width?: number;
  height?: number;
  showClipStats?: boolean;
  className?: string;
}

export function HistogramCanvas({
  histogram,
  width = 192,
  height = 76,
  showClipStats = true,
  className = "",
}: HistogramCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(8, 8, 10, 0.78)";
    ctx.fillRect(0, 0, width, height);

    // Subtle quarter grid lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const x = Math.round((width / 4) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    if (!histogram) return;

    let maxVal = 1;
    for (let i = 2; i < 254; i++) {
      if (histogram.r[i] > maxVal) maxVal = histogram.r[i];
      if (histogram.g[i] > maxVal) maxVal = histogram.g[i];
      if (histogram.b[i] > maxVal) maxVal = histogram.b[i];
      if (histogram.luma[i] > maxVal) maxVal = histogram.luma[i];
    }

    const drawChannel = (arr: Uint32Array, fill: string, stroke: string) => {
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * width;
        const norm = Math.min(1, arr[i] / maxVal);
        const y = height - norm * (height - 6);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    ctx.globalCompositeOperation = "screen";
    drawChannel(histogram.r, "rgba(239, 68, 68, 0.24)", "rgba(239, 68, 68, 0.72)");
    drawChannel(histogram.g, "rgba(34, 197, 94, 0.22)", "rgba(34, 197, 94, 0.72)");
    drawChannel(histogram.b, "rgba(59, 130, 246, 0.24)", "rgba(59, 130, 246, 0.78)");
    ctx.globalCompositeOperation = "source-over";
    drawChannel(histogram.luma, "rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.68)");
  }, [histogram, width, height]);

  return (
    <div className={`select-none ${className}`}>
      <canvas
        ref={ref}
        width={width}
        height={height}
        className="block rounded border border-white/10"
        aria-label="Live RGB and luminance histogram"
      />
      {showClipStats && histogram && (
        <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-400">
          <span className={histogram.shadowClipPct > 5 ? "text-amber-400" : ""}>
            SH {histogram.shadowClipPct.toFixed(1)}%
          </span>
          <span className={histogram.highlightClipPct > 2 ? "text-red-400" : ""}>
            HI {histogram.highlightClipPct.toFixed(1)}%
          </span>
        </div>
      )}
    </div>
  );
}
