import type { StabilityMode } from "../types/camera";

export interface StabilizerVector {
  offsetX: number; // normalized UV offset (-0.1..0.1)
  offsetY: number; // normalized UV offset (-0.1..0.1)
  rollRad: number; // roll compensation in radians
  zoom: number; // 1.0 = off, 1.07 = standard, 1.14 = pro
  jitterMagnitude: number; // 0..1 UI meter
}

/**
 * Lightweight optical-jitter + device-horizon Pro Video Stabilizer.
 * Uses a tiny 48x27 luma buffer (<1.3KB) with zero per-frame allocations.
 */
export class ProVideoStabilizer {
  private readonly w = 48;
  private readonly h = 27;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private prevGray: Uint8Array | null = null;
  private curGray: Uint8Array;

  private smoothX = 0;
  private smoothY = 0;
  private smoothRoll = 0;
  private gyroRoll = 0;
  private gyroListener: ((e: DeviceOrientationEvent) => void) | null = null;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.curGray = new Uint8Array(this.w * this.h);

    if (typeof window !== "undefined" && "DeviceOrientationEvent" in window) {
      this.gyroListener = (e: DeviceOrientationEvent) => {
        if (typeof e.gamma === "number" && Number.isFinite(e.gamma)) {
          // Clamp tilt horizon compensation to +/- 8 degrees
          const clamped = Math.max(-8, Math.min(8, e.gamma));
          this.gyroRoll = (-clamped * Math.PI) / 180;
        }
      };
      window.addEventListener("deviceorientation", this.gyroListener);
    }
  }

  reset(): void {
    this.prevGray = null;
    this.smoothX = 0;
    this.smoothY = 0;
    this.smoothRoll = 0;
  }

  update(
    video: HTMLVideoElement,
    mode: StabilityMode,
    horizonLock: boolean,
    damping = 0.72
  ): StabilizerVector {
    if (mode === "off" || !this.ctx || video.readyState < 2 || video.videoWidth <= 0) {
      this.smoothX *= 0.7;
      this.smoothY *= 0.7;
      this.smoothRoll *= 0.7;
      return { offsetX: 0, offsetY: 0, rollRad: 0, zoom: 1, jitterMagnitude: 0 };
    }

    const zoom = mode === "pro" ? 1.14 : 1.07;
    const maxShift = (zoom - 1) / (2 * zoom) * 0.85; // keep safely inside overscan margin

    this.ctx.drawImage(video, 0, 0, this.w, this.h);
    const data = this.ctx.getImageData(0, 0, this.w, this.h).data;
    for (let i = 0; i < this.w * this.h; i++) {
      const p = i * 4;
      this.curGray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
    }

    let bestDx = 0;
    let bestDy = 0;

    if (this.prevGray) {
      // Fast +/- 3px block search over central region (step 2)
      const prev = this.prevGray;
      const cur = this.curGray;
      let bestSad = Infinity;
      const pad = 4;

      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          let sad = 0;
          for (let y = pad; y < this.h - pad; y += 2) {
            const row = y * this.w;
            const prevRow = (y + dy) * this.w;
            for (let x = pad; x < this.w - pad; x += 2) {
              sad += Math.abs(cur[row + x] - prev[prevRow + x + dx]);
            }
          }
          if (sad < bestSad) {
            bestSad = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
    } else {
      this.prevGray = new Uint8Array(this.w * this.h);
    }
    this.prevGray.set(this.curGray);

    // Compensate high-frequency shake while decaying back to center so panning remains smooth
    const normDx = bestDx / this.w;
    const normDy = bestDy / this.h;
    const gain = mode === "pro" ? 0.65 : 0.45;
    this.smoothX = this.smoothX * damping - normDx * gain;
    this.smoothY = this.smoothY * damping - normDy * gain;

    const clampedX = Math.max(-maxShift, Math.min(maxShift, this.smoothX));
    const clampedY = Math.max(-maxShift, Math.min(maxShift, this.smoothY));
    this.smoothX = clampedX;
    this.smoothY = clampedY;

    const targetRoll = mode === "pro" && horizonLock ? this.gyroRoll : 0;
    this.smoothRoll = this.smoothRoll * 0.8 + targetRoll * 0.2;

    const jitterMagnitude = Math.min(
      1,
      (Math.abs(clampedX) + Math.abs(clampedY)) / Math.max(0.01, maxShift * 1.4)
    );

    return {
      offsetX: clampedX,
      offsetY: clampedY,
      rollRad: this.smoothRoll,
      zoom,
      jitterMagnitude,
    };
  }

  dispose(): void {
    if (this.gyroListener && typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", this.gyroListener);
      this.gyroListener = null;
    }
  }
}
