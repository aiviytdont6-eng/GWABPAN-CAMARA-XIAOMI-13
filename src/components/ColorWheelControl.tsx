import { useRef } from "react";
import type { ColorWheelValue } from "../types/camera";

interface ColorWheelControlProps {
  label: string;
  value: ColorWheelValue;
  onChange: (next: ColorWheelValue) => void;
}

export function ColorWheelControl({ label, value, onChange }: ColorWheelControlProps) {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);

  const updateFromEvent = (clientX: number, clientY: number) => {
    const rect = wheelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const rMax = rect.width / 2;
    const dist = Math.min(rMax, Math.sqrt(dx * dx + dy * dy));
    const h = (Math.atan2(dy, dx) * (180 / Math.PI) + 360) % 360;
    const s = dist / rMax;
    onChange({ ...value, h, s });
  };

  const rad = (value.h * Math.PI) / 180;
  const px = 50 + Math.cos(rad) * value.s * 46;
  const py = 50 + Math.sin(rad) * value.s * 46;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-200 font-medium">{label}</span>
        <button
          type="button"
          onClick={() => onChange({ h: 0, s: 0, l: 0 })}
          className="text-[11px] text-zinc-400 hover:text-[#f2b705] cursor-pointer"
        >
          Reset
        </button>
      </div>
      <div
        ref={wheelRef}
        role="application"
        aria-label={`${label} color wheel`}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          updateFromEvent(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          updateFromEvent(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        className="relative mx-auto aspect-square w-24 rounded-full border border-white/15 cursor-crosshair touch-none select-none overflow-hidden"
        style={{
          background:
            "radial-gradient(circle, rgba(18,18,22,0.92) 0%, rgba(18,18,22,0.35) 55%, rgba(18,18,22,0) 100%), conic-gradient(from 90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)",
        }}
      >
        <div
          className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#080809]/80 pointer-events-none"
          style={{ left: `${px}%`, top: `${py}%` }}
        />
      </div>
      <div className="space-y-0.5">
        <div className="flex justify-between font-mono text-[10px] tabular-nums text-zinc-400">
          <span>Luma</span>
          <span>{value.l >= 0 ? `+${value.l.toFixed(2)}` : value.l.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={-0.5}
          max={0.5}
          step={0.02}
          value={value.l}
          onChange={(e) => onChange({ ...value, l: Number(e.target.value) })}
          className="cam-slider"
        />
      </div>
    </div>
  );
}
