import { useEffect, useRef, useState } from "react";
import type { FramingMaskType, GridOverlayType } from "../types/camera";

interface ViewfinderGuidesOverlayProps {
  grid: GridOverlayType;
  framingMask: FramingMaskType;
  maskOpacity?: number;
  showCenterMark?: boolean;
}

const MASK_RATIOS: Record<Exclude<FramingMaskType, "none">, number> = {
  "2.39:1": 2.39,
  "1.85:1": 1.85,
  "16:9": 16 / 9,
  "4:3": 4 / 3,
  "1:1": 1,
};

const MASK_LABELS: Record<Exclude<FramingMaskType, "none">, string> = {
  "2.39:1": "2.39:1 ANAMORPHIC",
  "1.85:1": "1.85:1 CINEMA",
  "16:9": "16:9 HD",
  "4:3": "4:3 CLASSIC",
  "1:1": "1:1 SQUARE",
};

export function ViewfinderGuidesOverlay({
  grid,
  framingMask,
  maskOpacity = 0.72,
  showCenterMark = false,
}: ViewfinderGuidesOverlayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 1600, h: 900 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute active framing aperture inside container
  let apLeft = 0;
  let apTop = 0;
  let apWidth = 100;
  let apHeight = 100;

  if (framingMask !== "none") {
    const targetRatio = MASK_RATIOS[framingMask];
    const containerRatio = boxSize.w / Math.max(1, boxSize.h);
    if (containerRatio > targetRatio) {
      // Pillarbox (bars left/right)
      apWidth = (targetRatio / containerRatio) * 100;
      apLeft = (100 - apWidth) / 2;
    } else {
      // Letterbox (bars top/bottom)
      apHeight = (containerRatio / targetRatio) * 100;
      apTop = (100 - apHeight) / 2;
    }
  }

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 overflow-hidden">
      {/* Aspect Ratio Framing Mask Bars */}
      {framingMask !== "none" && (
        <>
          {apTop > 0.05 && (
            <>
              <div
                className="absolute inset-x-0 top-0"
                style={{
                  height: `${apTop}%`,
                  backgroundColor: `rgba(5, 5, 7, ${maskOpacity})`,
                }}
              />
              <div
                className="absolute inset-x-0 bottom-0"
                style={{
                  height: `${apTop}%`,
                  backgroundColor: `rgba(5, 5, 7, ${maskOpacity})`,
                }}
              />
            </>
          )}
          {apLeft > 0.05 && (
            <>
              <div
                className="absolute inset-y-0 left-0"
                style={{
                  width: `${apLeft}%`,
                  backgroundColor: `rgba(5, 5, 7, ${maskOpacity})`,
                }}
              />
              <div
                className="absolute inset-y-0 right-0"
                style={{
                  width: `${apLeft}%`,
                  backgroundColor: `rgba(5, 5, 7, ${maskOpacity})`,
                }}
              />
            </>
          )}

          {/* Crisp framing border + corner brackets inside aperture */}
          <div
            className="absolute border border-white/45"
            style={{
              left: `${apLeft}%`,
              top: `${apTop}%`,
              width: `${apWidth}%`,
              height: `${apHeight}%`,
            }}
          >
            <div className="absolute top-0 left-0 h-3.5 w-3.5 border-t-2 border-l-2 border-[#00f0ff]" />
            <div className="absolute top-0 right-0 h-3.5 w-3.5 border-t-2 border-r-2 border-[#00f0ff]" />
            <div className="absolute bottom-0 left-0 h-3.5 w-3.5 border-b-2 border-l-2 border-[#00f0ff]" />
            <div className="absolute bottom-0 right-0 h-3.5 w-3.5 border-b-2 border-r-2 border-[#00f0ff]" />
            <span className="absolute bottom-1.5 left-2 font-mono text-[9px] tracking-wider text-white bg-black/75 border border-white/15 px-1.5 py-0.5 rounded">
              {MASK_LABELS[framingMask]}
            </span>
          </div>
        </>
      )}

      {/* Composition Grid clipped cleanly inside active framing aperture */}
      {(grid !== "none" || showCenterMark) && (
        <svg
          className="absolute"
          style={{
            left: `${apLeft}%`,
            top: `${apTop}%`,
            width: `${apWidth}%`,
            height: `${apHeight}%`,
          }}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {grid === "thirds" && (
            <>
              <line x1="33.333" y1="0" x2="33.333" y2="100" stroke="rgba(255,255,255,0.34)" strokeWidth="0.28" />
              <line x1="66.667" y1="0" x2="66.667" y2="100" stroke="rgba(255,255,255,0.34)" strokeWidth="0.28" />
              <line x1="0" y1="33.333" x2="100" y2="33.333" stroke="rgba(255,255,255,0.34)" strokeWidth="0.28" />
              <line x1="0" y1="66.667" x2="100" y2="66.667" stroke="rgba(255,255,255,0.34)" strokeWidth="0.28" />
              {/* Intersection ticks */}
              {[33.333, 66.667].map((x) =>
                [33.333, 66.667].map((y) => (
                  <circle
                    key={`${x}-${y}`}
                    cx={x}
                    cy={y}
                    r="0.7"
                    fill="rgba(0,240,255,0.65)"
                  />
                ))
              )}
            </>
          )}

          {grid === "golden" && (
            <>
              {/* Phi grid (38.2% / 61.8%) */}
              <line x1="38.197" y1="0" x2="38.197" y2="100" stroke="rgba(255,255,255,0.4)" strokeWidth="0.28" />
              <line x1="61.803" y1="0" x2="61.803" y2="100" stroke="rgba(255,255,255,0.4)" strokeWidth="0.28" />
              <line x1="0" y1="38.197" x2="100" y2="38.197" stroke="rgba(255,255,255,0.4)" strokeWidth="0.28" />
              <line x1="0" y1="61.803" x2="100" y2="61.803" stroke="rgba(255,255,255,0.4)" strokeWidth="0.28" />
              {/* Fibonacci Golden Spiral arc */}
              <path
                d="M 0 100 A 61.8 61.8 0 0 1 61.8 0 A 38.2 38.2 0 0 1 100 38.2 A 23.6 23.6 0 0 1 76.4 61.8 A 14.6 14.6 0 0 1 61.8 47.2 A 9.0 9.0 0 0 1 70.8 38.2 A 5.6 5.6 0 0 1 76.4 43.8"
                fill="none"
                stroke="rgba(0,240,255,0.62)"
                strokeWidth="0.38"
                strokeDasharray="1.2 0.8"
              />
            </>
          )}

          {grid === "diagonal" && (
            <>
              <line x1="0" y1="0" x2="100" y2="100" stroke="rgba(255,255,255,0.28)" strokeWidth="0.28" />
              <line x1="100" y1="0" x2="0" y2="100" stroke="rgba(255,255,255,0.28)" strokeWidth="0.28" />
              <line x1="0" y1="100" x2="38.2" y2="0" stroke="rgba(255,255,255,0.16)" strokeWidth="0.22" />
              <line x1="100" y1="0" x2="61.8" y2="100" stroke="rgba(255,255,255,0.16)" strokeWidth="0.22" />
            </>
          )}

          {showCenterMark && (
            <>
              <line x1="48" y1="50" x2="52" y2="50" stroke="rgba(255,255,255,0.6)" strokeWidth="0.35" />
              <line x1="50" y1="47.5" x2="50" y2="52.5" stroke="rgba(255,255,255,0.6)" strokeWidth="0.35" />
            </>
          )}
        </svg>
      )}
    </div>
  );
}
