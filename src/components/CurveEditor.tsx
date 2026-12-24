import { useEffect, useRef, useState } from "react";
import type { CurvePoint } from "../types/camera";
import { buildCurveLut256 } from "../imaging/colorGradingPipeline";

interface CurveEditorProps {
  points: CurvePoint[];
  channel: "master" | "r" | "g" | "b";
  onChange: (points: CurvePoint[]) => void;
  onReset: () => void;
}

const CHANNEL_COLOR: Record<CurveEditorProps["channel"], string> = {
  master: "#f4f4f5",
  r: "#f87171",
  g: "#4ade80",
  b: "#60a5fa",
};

export function CurveEditor({ points, channel, onChange, onReset }: CurveEditorProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const size = 220;

  const lut = buildCurveLut256(points);
  const pathParts: string[] = [];
  for (let i = 0; i < 256; i += 2) {
    const x = (i / 255) * size;
    const y = (1 - lut[i]) * size;
    pathParts.push(`${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  pathParts.push(`L ${size} ${((1 - lut[255]) * size).toFixed(1)}`);

  const toNorm = (clientX: number, clientY: number): CurvePoint => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0.5, y: 0.5 };
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    return { x, y };
  };

  useEffect(() => {
    if (dragIdx === null) return;
    const onMove = (e: PointerEvent) => {
      const pt = toNorm(e.clientX, e.clientY);
      const next = [...points];
      const sorted = [...next].sort((a, b) => a.x - b.x);
      const isFirst = dragIdx === points.indexOf(sorted[0]);
      const isLast = dragIdx === points.indexOf(sorted[sorted.length - 1]);
      next[dragIdx] = {
        x: isFirst ? 0 : isLast ? 1 : Math.max(0.03, Math.min(0.97, pt.x)),
        y: pt.y,
      };
      onChange(next.sort((a, b) => a.x - b.x));
    };
    const onUp = () => setDragIdx(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragIdx, onChange, points]);

  const handleSvgClick = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).getAttribute("data-handle")) return;
    const pt = toNorm(e.clientX, e.clientY);
    if (points.length >= 7) return;
    onChange([...points, pt].sort((a, b) => a.x - b.x));
  };

  return (
    <div className="space-y-2">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${size} ${size}`}
        className="w-full max-w-[260px] aspect-square rounded border border-white/10 bg-[#0b0b0e] touch-none cursor-crosshair select-none"
        onPointerDown={handleSvgClick}
      >
        {[0.25, 0.5, 0.75].map((t) => (
          <g key={t}>
            <line
              x1={t * size}
              y1={0}
              x2={t * size}
              y2={size}
              stroke="rgba(255,255,255,0.08)"
              strokeWidth={1}
            />
            <line
              x1={0}
              y1={t * size}
              x2={size}
              y2={t * size}
              stroke="rgba(255,255,255,0.08)"
              strokeWidth={1}
            />
          </g>
        ))}
        <line
          x1={0}
          y1={size}
          x2={size}
          y2={0}
          stroke="rgba(255,255,255,0.16)"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        <path
          d={pathParts.join(" ")}
          fill="none"
          stroke={CHANNEL_COLOR[channel]}
          strokeWidth={2}
        />
        {points.map((p, idx) => (
          <circle
            key={idx}
            data-handle="true"
            cx={p.x * size}
            cy={(1 - p.y) * size}
            r={6}
            fill="#080809"
            stroke="#f2b705"
            strokeWidth={2}
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.stopPropagation();
              setDragIdx(idx);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (points.length <= 2 || idx === 0 || idx === points.length - 1) return;
              onChange(points.filter((_, i) => i !== idx));
            }}
          />
        ))}
      </svg>
      <div className="flex items-center justify-between text-[11px] text-zinc-400">
        <span>Click to add · Double-click point to remove</span>
        <button
          type="button"
          onClick={onReset}
          className="text-zinc-300 hover:text-[#f2b705] transition-colors cursor-pointer"
        >
          Reset
        </button>
      </div>
    </div>
  );
}
