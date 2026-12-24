import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  FlipHorizontal2,
  Zap,
  ZapOff,
  Grid3X3,
  Timer,
  Focus,
  Image as ImageIcon,
  Layers,
  Upload,
  Check,
  X,
  Activity,
} from "lucide-react";
import type {
  AppSettings,
  AspectRatioOption,
  CubeLut,
  GalleryItem,
  GridOverlayType,
} from "../types/camera";
import type { CameraStreamState } from "../camera/useCameraStream";
import { WebGlLutRenderer } from "../imaging/webglLutRenderer";
import {
  computeHistogram,
  computeSharpnessScore,
  type HistogramData,
} from "../imaging/colorGradingPipeline";
import {
  canvasToBlob,
  createThumbnailDataUrl,
  cropCanvasToAspect,
} from "../camera/mediaHelpers";
import { HistogramCanvas } from "./HistogramCanvas";

interface CameraViewProps {
  camera: CameraStreamState;
  luts: CubeLut[];
  activeLutId: string | null;
  lutEnabled: boolean;
  lutIntensity: number;
  onSelectLut: (id: string | null) => void;
  onToggleLut: (enabled: boolean) => void;
  onLutIntensityChange: (val: number) => void;
  settings: AppSettings;
  lastCaptured: GalleryItem | null;
  onCaptureSaved: (item: GalleryItem) => Promise<void>;
  onOpenGallery: () => void;
  onOpenEditorWithFile: (file: File) => void;
}

interface BurstFrame {
  id: string;
  canvas: HTMLCanvasElement;
  previewUrl: string;
  sharpness: number;
}

interface FocusMarker {
  xPct: number;
  yPct: number;
  status: "scanning" | "applied" | "unsupported";
}

export function CameraView({
  camera,
  luts,
  activeLutId,
  lutEnabled,
  lutIntensity,
  onSelectLut,
  onToggleLut,
  onLutIntensityChange,
  settings,
  lastCaptured,
  onCaptureSaved,
  onOpenGallery,
  onOpenEditorWithFile,
}: CameraViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevGrayRef = useRef<Uint8Array | null>(null);
  const rendererRef = useRef<WebGlLutRenderer | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [grid, setGrid] = useState<GridOverlayType>(settings.defaultGrid);
  const [aspect, setAspect] = useState<AspectRatioOption>("sensor");
  const [timerSec, setTimerSec] = useState<0 | 3 | 5 | 10>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [showHistogram, setShowHistogram] = useState(settings.showHistogram);
  const [showPeaking, setShowPeaking] = useState(settings.showPeaking);
  const [showZebras, setShowZebras] = useState(settings.showZebras);
  const [showMotionBox, setShowMotionBox] = useState(false);
  const [showHorizon, setShowHorizon] = useState(settings.showHorizon);
  const [splitCompare, setSplitCompare] = useState(false);
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const [flashPulse, setFlashPulse] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [focusMarker, setFocusMarker] = useState<FocusMarker | null>(null);
  const [levelAngle, setLevelAngle] = useState<number | null>(null);
  const [webglReady, setWebglReady] = useState(true);
  const [burstMode, setBurstMode] = useState<1 | 3 | 5>(1);
  const [burstResults, setBurstResults] = useState<BurstFrame[] | null>(null);
  const [capturing, setCapturing] = useState(false);

  const activeLut = luts.find((l) => l.id === activeLutId) ?? null;
  const shouldMirror = camera.facingMode === "user" && settings.mirrorFrontCamera;

  // Bind live MediaStream to hidden/source video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (camera.stream) {
      video.srcObject = camera.stream;
      video.play().catch(() => {});
    } else {
      video.srcObject = null;
    }
  }, [camera.stream]);

  // Listen to real device orientation when supported (mobile phones/tablets)
  useEffect(() => {
    if (!showHorizon || typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      setLevelAngle(null);
      return;
    }
    const handler = (e: DeviceOrientationEvent) => {
      if (typeof e.gamma === "number" && Number.isFinite(e.gamma)) {
        setLevelAngle(Math.max(-45, Math.min(45, e.gamma)));
      }
    };
    window.addEventListener("deviceorientation", handler);
    return () => window.removeEventListener("deviceorientation", handler);
  }, [showHorizon]);

  // WebGL render loop + throttled histogram/peaking/zebra/motion-box analysis
  useEffect(() => {
    const glCanvas = glCanvasRef.current;
    if (!glCanvas) return;

    let renderer: WebGlLutRenderer | null = null;
    try {
      renderer = new WebGlLutRenderer(glCanvas);
      rendererRef.current = renderer;
      setWebglReady(true);
    } catch {
      setWebglReady(false);
    }

    let rafId = 0;
    let lastAnalysisTs = 0;
    const analysisIntervalMs =
      settings.aiQuality === "high" ? 90 : settings.aiQuality === "battery" ? 320 : 180;

    const tick = (now: number) => {
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        if (renderer) {
          renderer.render(video, {
            lut: activeLut,
            enabled: lutEnabled,
            intensity: lutIntensity / 100,
            mirror: shouldMirror,
            split: splitCompare && lutEnabled && activeLut ? 0.5 : 0,
            skipDuplicateVideoFrame: true,
          });
        }

        const needAnalysis = showHistogram || showPeaking || showZebras || showMotionBox;
        if (needAnalysis && now - lastAnalysisTs >= analysisIntervalMs) {
          lastAnalysisTs = now;
          const aCanvas = analysisCanvasRef.current;
          const oCanvas = overlayCanvasRef.current;
          if (aCanvas) {
            const aw = 192;
            const ah = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * aw));
            if (aCanvas.width !== aw || aCanvas.height !== ah) {
              aCanvas.width = aw;
              aCanvas.height = ah;
            }
            const aCtx = aCanvas.getContext("2d", { willReadFrequently: true });
            if (aCtx) {
              aCtx.save();
              if (shouldMirror) {
                aCtx.translate(aw, 0);
                aCtx.scale(-1, 1);
              }
              aCtx.drawImage(renderer ? glCanvas : video, 0, 0, aw, ah);
              aCtx.restore();
              const frame = aCtx.getImageData(0, 0, aw, ah);
              const d = frame.data;

              if (showHistogram) {
                setHistogram(computeHistogram(d));
              }

              if (oCanvas) {
                if (oCanvas.width !== aw || oCanvas.height !== ah) {
                  oCanvas.width = aw;
                  oCanvas.height = ah;
                }
                const oCtx = oCanvas.getContext("2d");
                if (oCtx) {
                  oCtx.clearRect(0, 0, aw, ah);

                  if (showPeaking || showZebras) {
                    const over = oCtx.createImageData(aw, ah);
                    const od = over.data;
                    const gray = new Uint8Array(aw * ah);
                    for (let i = 0; i < aw * ah; i++) {
                      gray[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
                    }

                    for (let y = 1; y < ah - 1; y++) {
                      for (let x = 1; x < aw - 1; x++) {
                        const i = y * aw + x;
                        const pIdx = i * 4;
                        if (showZebras && (d[pIdx] >= 250 || d[pIdx + 1] >= 250 || d[pIdx + 2] >= 250)) {
                          if ((x + y) % 4 < 2) {
                            od[pIdx] = 239;
                            od[pIdx + 1] = 68;
                            od[pIdx + 2] = 68;
                            od[pIdx + 3] = 170;
                            continue;
                          }
                        }
                        if (showPeaking) {
                          const gx =
                            gray[i - aw + 1] + 2 * gray[i + 1] + gray[i + aw + 1] -
                            (gray[i - aw - 1] + 2 * gray[i - 1] + gray[i + aw - 1]);
                          const gy =
                            gray[i + aw - 1] + 2 * gray[i + aw] + gray[i + aw + 1] -
                            (gray[i - aw - 1] + 2 * gray[i - aw] + gray[i - aw + 1]);
                          const mag = Math.abs(gx) + Math.abs(gy);
                          if (mag > 145) {
                            od[pIdx] = 242;
                            od[pIdx + 1] = 183;
                            od[pIdx + 2] = 5;
                            od[pIdx + 3] = Math.min(230, mag);
                          }
                        }
                      }
                    }
                    oCtx.putImageData(over, 0, 0);
                  }

                  if (showMotionBox) {
                    const gray = new Uint8Array(aw * ah);
                    for (let i = 0; i < aw * ah; i++) {
                      gray[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
                    }
                    const prev = prevGrayRef.current;
                    if (prev && prev.length === gray.length) {
                      let minX = aw, minY = ah, maxX = 0, maxY = 0, hits = 0;
                      for (let y = 2; y < ah - 2; y += 2) {
                        for (let x = 2; x < aw - 2; x += 2) {
                          const i = y * aw + x;
                          if (Math.abs(gray[i] - prev[i]) > 28) {
                            if (x < minX) minX = x;
                            if (y < minY) minY = y;
                            if (x > maxX) maxX = x;
                            if (y > maxY) maxY = y;
                            hits++;
                          }
                        }
                      }
                      if (hits > 18 && maxX - minX > 12 && maxY - minY > 12) {
                        oCtx.strokeStyle = "#f2b705";
                        oCtx.lineWidth = 1.5;
                        oCtx.strokeRect(minX, minY, maxX - minX, maxY - minY);
                        oCtx.fillStyle = "rgba(8,8,9,0.72)";
                        oCtx.fillRect(minX, Math.max(0, minY - 12), 54, 11);
                        oCtx.fillStyle = "#f2b705";
                        oCtx.font = "9px monospace";
                        oCtx.fillText("MOTION", minX + 4, Math.max(9, minY - 3));
                      }
                    }
                    prevGrayRef.current = gray;
                  }
                }
              }
            }
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      renderer?.dispose();
      rendererRef.current = null;
    };
  }, [
    activeLut,
    lutEnabled,
    lutIntensity,
    settings.aiQuality,
    shouldMirror,
    showHistogram,
    showMotionBox,
    showPeaking,
    showZebras,
    splitCompare,
  ]);

  const showNotice = useCallback((msg: string) => {
    setStatusNote(msg);
    setTimeout(() => setStatusNote((prev) => (prev === msg ? null : prev)), 2800);
  }, []);

  const grabCurrentFrameCanvas = useCallback((): HTMLCanvasElement | null => {
    const video = videoRef.current;
    const glCanvas = glCanvasRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth) return null;

    const raw = document.createElement("canvas");
    raw.width = video.videoWidth;
    raw.height = video.videoHeight;
    const ctx = raw.getContext("2d");
    if (!ctx) return null;

    if (webglReady && glCanvas && glCanvas.width > 0 && lutEnabled && activeLut) {
      // Draw WebGL graded frame (already mirrored if shouldMirror)
      ctx.drawImage(glCanvas, 0, 0, raw.width, raw.height);
    } else {
      ctx.save();
      if (shouldMirror) {
        ctx.translate(raw.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, raw.width, raw.height);
      ctx.restore();
    }

    return cropCanvasToAspect(raw, aspect);
  }, [activeLut, aspect, lutEnabled, shouldMirror, webglReady]);

  const saveCanvasAsGalleryPhoto = useCallback(
    async (canvas: HTMLCanvasElement, sourceNote?: string) => {
      const mime = settings.defaultExportFormat;
      const blob = await canvasToBlob(canvas, mime, settings.defaultExportQuality);
      const item: GalleryItem = {
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: "photo",
        name: `ABHI_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`,
        mimeType: mime,
        width: canvas.width,
        height: canvas.height,
        sizeBytes: blob.size,
        createdAt: new Date().toISOString(),
        blob,
        thumbnailDataUrl: createThumbnailDataUrl(canvas, 320),
        favorite: false,
        edited: false,
        deviceLabel: camera.activeDeviceLabel,
        lutName: lutEnabled && activeLut ? activeLut.name : undefined,
        sourceNote,
        settingsSnapshot: {
          iso: camera.settings.iso,
          exposureTime: camera.settings.exposureTime,
          exposureCompensation: camera.settings.exposureCompensation,
          zoom: camera.settings.zoom,
          aspectRatio: aspect,
        },
      };
      await onCaptureSaved(item);
    },
    [
      activeLut,
      aspect,
      camera.activeDeviceLabel,
      camera.settings,
      lutEnabled,
      onCaptureSaved,
      settings.defaultExportFormat,
      settings.defaultExportQuality,
    ]
  );

  const performCapture = useCallback(async () => {
    if (camera.status !== "active" || capturing) return;
    setCapturing(true);
    try {
      if (burstMode === 1) {
        const frame = grabCurrentFrameCanvas();
        if (!frame) return;
        setFlashPulse(true);
        setTimeout(() => setFlashPulse(false), 140);
        await saveCanvasAsGalleryPhoto(frame);
        showNotice(`Saved ${frame.width}×${frame.height}`);
      } else {
        const captured: BurstFrame[] = [];
        for (let i = 0; i < burstMode; i++) {
          const frame = grabCurrentFrameCanvas();
          if (!frame) break;
          setFlashPulse(true);
          setTimeout(() => setFlashPulse(false), 90);
          captured.push({
            id: `burst-${i}-${Date.now()}`,
            canvas: frame,
            previewUrl: createThumbnailDataUrl(frame, 360),
            sharpness: computeSharpnessScore(frame),
          });
          await new Promise((r) => setTimeout(r, 150));
        }
        if (captured.length > 0) {
          captured.sort((a, b) => b.sharpness - a.sharpness);
          setBurstResults(captured);
        }
      }
    } finally {
      setCapturing(false);
    }
  }, [burstMode, camera.status, capturing, grabCurrentFrameCanvas, saveCanvasAsGalleryPhoto, showNotice]);

  const handleShutterClick = useCallback(() => {
    if (camera.status !== "active") {
      camera.startCamera();
      return;
    }
    if (countdown !== null) {
      setCountdown(null);
      return;
    }
    if (timerSec === 0) {
      void performCapture();
      return;
    }
    setCountdown(timerSec);
    let left = timerSec;
    const interval = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        window.clearInterval(interval);
        setCountdown(null);
        void performCapture();
      } else {
        setCountdown(left);
      }
    }, 1000);
  }, [camera, countdown, performCapture, timerSec]);

  const handleViewfinderTap = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (camera.status !== "active") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setFocusMarker({ xPct: nx * 100, yPct: ny * 100, status: "scanning" });

    const supportsPoi = Boolean(camera.capabilities.pointsOfInterest);
    if (supportsPoi) {
      const ok = await camera.applyConstraint({
        pointsOfInterest: [{ x: shouldMirror ? 1 - nx : nx, y: ny }],
        focusMode: "single-shot",
      });
      setFocusMarker({ xPct: nx * 100, yPct: ny * 100, status: ok ? "applied" : "unsupported" });
      showNotice(ok ? "Focus metering updated" : "Camera rejected metering point");
    } else {
      setFocusMarker({ xPct: nx * 100, yPct: ny * 100, status: "unsupported" });
      showNotice("Browser camera does not expose manual tap-to-focus metering");
    }
    window.setTimeout(() => setFocusMarker(null), 1600);
  };

  const aspectClass =
    aspect === "16:9"
      ? "aspect-video"
      : aspect === "4:3"
      ? "aspect-[4/3]"
      : aspect === "1:1"
      ? "aspect-square"
      : aspect === "3:2"
      ? "aspect-[3/2]"
      : "aspect-[16/10] lg:aspect-auto lg:h-full";

  const hasTorch = Boolean(camera.capabilities.torch);
  const torchOn = Boolean(camera.settings.torch);
  const zoomCap = camera.capabilities.zoom;

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row bg-[#080809]">
      {/* Hidden source elements */}
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas ref={analysisCanvasRef} className="hidden" />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onOpenEditorWithFile(f);
          e.target.value = "";
        }}
      />

      {/* Main Viewfinder Stage */}
      <div className="relative flex-1 min-h-[380px] flex items-center justify-center bg-[#050506] overflow-hidden p-2 sm:p-4">
        <div
          className={`relative w-full max-w-5xl max-h-[72vh] lg:max-h-full ${aspectClass} overflow-hidden rounded-lg bg-[#0d0d10] border border-white/10 select-none cursor-crosshair`}
          onClick={handleViewfinderTap}
          onDoubleClick={() => {
            if (camera.status === "active") void camera.switchFacingMode();
          }}
        >
          {/* WebGL live graded preview */}
          <canvas
            ref={glCanvasRef}
            className={`w-full h-full object-cover ${camera.status === "active" && webglReady ? "block" : "hidden"}`}
          />

          {/* Analysis overlay (focus peaking / zebras / motion box) */}
          <canvas
            ref={overlayCanvasRef}
            className={`pointer-events-none absolute inset-0 w-full h-full object-cover ${
              camera.status === "active" && (showPeaking || showZebras || showMotionBox)
                ? "block"
                : "hidden"
            }`}
          />

          {/* Composition grid */}
          {camera.status === "active" && grid !== "none" && (
            <svg
              className="pointer-events-none absolute inset-0 w-full h-full"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              {grid === "thirds" && (
                <>
                  <line x1="33.33" y1="0" x2="33.33" y2="100" stroke="rgba(255,255,255,0.28)" strokeWidth="0.25" />
                  <line x1="66.66" y1="0" x2="66.66" y2="100" stroke="rgba(255,255,255,0.28)" strokeWidth="0.25" />
                  <line x1="0" y1="33.33" x2="100" y2="33.33" stroke="rgba(255,255,255,0.28)" strokeWidth="0.25" />
                  <line x1="0" y1="66.66" x2="100" y2="66.66" stroke="rgba(255,255,255,0.28)" strokeWidth="0.25" />
                </>
              )}
              {grid === "golden" && (
                <>
                  <line x1="38.2" y1="0" x2="38.2" y2="100" stroke="rgba(242,183,5,0.34)" strokeWidth="0.25" />
                  <line x1="61.8" y1="0" x2="61.8" y2="100" stroke="rgba(242,183,5,0.34)" strokeWidth="0.25" />
                  <line x1="0" y1="38.2" x2="100" y2="38.2" stroke="rgba(242,183,5,0.34)" strokeWidth="0.25" />
                  <line x1="0" y1="61.8" x2="100" y2="61.8" stroke="rgba(242,183,5,0.34)" strokeWidth="0.25" />
                </>
              )}
              {grid === "diagonal" && (
                <>
                  <line x1="0" y1="0" x2="100" y2="100" stroke="rgba(255,255,255,0.25)" strokeWidth="0.25" />
                  <line x1="100" y1="0" x2="0" y2="100" stroke="rgba(255,255,255,0.25)" strokeWidth="0.25" />
                </>
              )}
            </svg>
          )}

          {/* Horizon level indicator (only renders angle if real sensor reports data) */}
          {camera.status === "active" && showHorizon && levelAngle !== null && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className="flex items-center gap-3"
                style={{ transform: `rotate(${-levelAngle}deg)` }}
              >
                <div
                  className={`h-[1.5px] w-16 ${Math.abs(levelAngle) < 1.5 ? "bg-[#f2b705]" : "bg-white/60"}`}
                />
                <span className="font-mono text-[10px] tabular-nums text-white bg-black/60 px-1 rounded">
                  {levelAngle.toFixed(1)}°
                </span>
                <div
                  className={`h-[1.5px] w-16 ${Math.abs(levelAngle) < 1.5 ? "bg-[#f2b705]" : "bg-white/60"}`}
                />
              </div>
            </div>
          )}

          {/* Split wipe label */}
          {camera.status === "active" && splitCompare && lutEnabled && activeLut && (
            <div className="pointer-events-none absolute inset-y-0 left-1/2 w-[1px] bg-[#f2b705]">
              <span className="absolute top-3 -translate-x-[calc(100%+8px)] whitespace-nowrap text-[11px] font-mono bg-black/70 px-1.5 py-0.5 rounded text-zinc-200">
                Original
              </span>
              <span className="absolute top-3 translate-x-2 whitespace-nowrap text-[11px] font-mono bg-black/70 px-1.5 py-0.5 rounded text-[#f2b705]">
                {activeLut.name}
              </span>
            </div>
          )}

          {/* Focus marker */}
          {focusMarker && (
            <div
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1"
              style={{ left: `${focusMarker.xPct}%`, top: `${focusMarker.yPct}%` }}
            >
              <div
                className={`h-14 w-14 rounded border-2 transition-colors ${
                  focusMarker.status === "applied"
                    ? "border-[#f2b705]"
                    : focusMarker.status === "unsupported"
                    ? "border-zinc-400 border-dashed"
                    : "border-white"
                }`}
              />
              <span className="text-[10px] font-mono bg-black/75 px-1.5 py-0.5 rounded text-zinc-200 whitespace-nowrap">
                {focusMarker.status === "applied"
                  ? "AF/AE set"
                  : focusMarker.status === "unsupported"
                  ? "Auto AF only"
                  : "Metering…"}
              </span>
            </div>
          )}

          {/* Shutter flash feedback */}
          {flashPulse && (
            <div className="pointer-events-none absolute inset-0 bg-white/75 transition-opacity duration-150" />
          )}

          {/* Countdown overlay */}
          {countdown !== null && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
              <span className="font-display text-8xl font-semibold tabular-nums text-[#f2b705]">
                {countdown}
              </span>
            </div>
          )}

          {/* Live HUD top bar inside viewfinder */}
          {camera.status === "active" && (
            <div className="pointer-events-none absolute top-3 inset-x-3 flex items-start justify-between gap-4">
              <div className="bg-black/65 backdrop-blur-sm px-2.5 py-1 rounded text-[11px] font-mono tabular-nums text-zinc-200">
                {camera.settings.width ?? "—"}×{camera.settings.height ?? "—"} ·{" "}
                {camera.settings.frameRate ? `${Math.round(camera.settings.frameRate)} fps` : "Auto fps"} ·{" "}
                {aspect.toUpperCase()}
              </div>
              {showHistogram && (
                <div className="hidden sm:block pointer-events-auto">
                  <HistogramCanvas histogram={histogram} width={156} height={58} />
                </div>
              )}
            </div>
          )}

          {/* Status notice */}
          {statusNote && (
            <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 bg-black/80 border border-white/15 px-3 py-1.5 rounded text-xs text-zinc-100 whitespace-nowrap">
              {statusNote}
            </div>
          )}

          {/* Idle / Error empty state */}
          {camera.status !== "active" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-[#0d0d10]">
              <div className="h-14 w-14 rounded-full border border-white/15 flex items-center justify-center mb-5 text-[#f2b705]">
                <Camera className="h-6 w-6" />
              </div>
              <h2 className="font-display text-2xl font-semibold tracking-tight text-white mb-2 text-balance">
                {camera.status === "requesting"
                  ? "Requesting camera access…"
                  : camera.status === "error"
                  ? "Camera preview unavailable"
                  : "Start live camera viewfinder"}
              </h2>
              <p className="max-w-md text-sm text-zinc-400 leading-relaxed mb-6">
                {camera.errorMessage ??
                  "Frames stay local on your device by default with live WebGL 3D LUT preview, histogram, focus peaking, and zebra clipping warnings."}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => void camera.startCamera()}
                  disabled={camera.status === "requesting"}
                  className="px-5 py-2.5 rounded-lg bg-[#f2b705] hover:bg-[#f7c733] text-[#09090b] font-semibold text-sm transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {camera.status === "requesting" ? "Opening…" : "Enable Camera"}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-5 py-2.5 rounded-lg border border-white/15 hover:border-white/30 text-zinc-100 font-medium text-sm flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Upload className="h-4 w-4" />
                  Open Photo in Editor
                </button>
              </div>
              <p className="mt-6 text-xs text-zinc-500 max-w-md">
                Web API note: Browser cameras do not expose native RAW/DNG, sensor LOG, or guaranteed manual shutter on all webcams. Open Settings to inspect your device’s real capabilities.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right Control Rail (Desktop) / Bottom Dock (Mobile) */}
      <aside className="w-full lg:w-[320px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 bg-[#111114] flex flex-col justify-between studio-scroll lg:overflow-y-auto">
        <div className="p-4 space-y-5">
          {/* Primary Shutter Row */}
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onOpenGallery}
              aria-label="Open Gallery"
              className="h-12 w-12 rounded-lg overflow-hidden border border-white/15 bg-[#18181d] flex items-center justify-center hover:border-[#f2b705] transition-colors cursor-pointer shrink-0"
            >
              {lastCaptured ? (
                lastCaptured.kind === "video" ? (
                  <ImageIcon className="h-5 w-5 text-[#f2b705]" />
                ) : (
                  <img
                    src={lastCaptured.thumbnailDataUrl}
                    alt="Last captured frame"
                    className="h-full w-full object-cover"
                  />
                )
              ) : (
                <ImageIcon className="h-5 w-5 text-zinc-400" />
              )}
            </button>

            <button
              type="button"
              onClick={handleShutterClick}
              disabled={capturing}
              aria-label={camera.status === "active" ? "Capture photo" : "Start camera"}
              className="relative h-18 w-18 rounded-full border-[3px] border-white p-1.5 transition-transform active:scale-95 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <span
                className={`block h-full w-full rounded-full transition-colors ${
                  camera.status === "active"
                    ? countdown !== null
                      ? "bg-[#f2b705]"
                      : "bg-white hover:bg-[#f2b705]"
                    : "bg-[#f2b705]"
                }`}
              />
            </button>

            <button
              type="button"
              onClick={() => void camera.switchFacingMode()}
              disabled={camera.status !== "active"}
              aria-label="Switch camera"
              title="Switch camera"
              className="h-12 w-12 rounded-lg border border-white/15 bg-[#18181d] flex items-center justify-center text-zinc-200 hover:border-[#f2b705] hover:text-white transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <FlipHorizontal2 className="h-5 w-5" />
            </button>
          </div>

          {/* Device / Lens Selector */}
          {camera.devices.length > 0 && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-400">Active camera</label>
              <select
                value={camera.activeDeviceId ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) void camera.startCamera({ deviceId: id });
                }}
                className="w-full rounded-md border border-white/12 bg-[#18181d] px-3 py-2 text-xs text-zinc-100 focus:border-[#f2b705] focus:outline-none"
              >
                {camera.devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Quick Controls Grid */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                if (!hasTorch) {
                  showNotice("Torch is not exposed by this camera");
                  return;
                }
                void camera.applyConstraint({ torch: !torchOn });
              }}
              className={`min-h-[42px] rounded-md border text-xs font-medium flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                torchOn
                  ? "border-[#f2b705] bg-[#f2b705]/15 text-[#f2b705]"
                  : "border-white/10 bg-[#18181d] text-zinc-300 hover:border-white/25"
              } ${!hasTorch ? "opacity-50" : ""}`}
            >
              {torchOn ? <Zap className="h-3.5 w-3.5" /> : <ZapOff className="h-3.5 w-3.5" />}
              <span>{hasTorch ? (torchOn ? "Torch On" : "Torch") : "No Torch"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const order: Array<0 | 3 | 5 | 10> = [0, 3, 5, 10];
                setTimerSec(order[(order.indexOf(timerSec) + 1) % order.length]);
              }}
              className={`min-h-[42px] rounded-md border text-xs font-medium flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                timerSec > 0
                  ? "border-[#f2b705] bg-[#f2b705]/15 text-[#f2b705]"
                  : "border-white/10 bg-[#18181d] text-zinc-300 hover:border-white/25"
              }`}
            >
              <Timer className="h-3.5 w-3.5" />
              <span className="tabular-nums">{timerSec === 0 ? "Timer" : `${timerSec}s`}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const order: Array<1 | 3 | 5> = [1, 3, 5];
                setBurstMode(order[(order.indexOf(burstMode) + 1) % order.length]);
              }}
              className={`min-h-[42px] rounded-md border text-xs font-medium flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                burstMode > 1
                  ? "border-[#f2b705] bg-[#f2b705]/15 text-[#f2b705]"
                  : "border-white/10 bg-[#18181d] text-zinc-300 hover:border-white/25"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="tabular-nums">{burstMode === 1 ? "Single" : `Burst ${burstMode}`}</span>
            </button>
          </div>

          {/* Aspect Ratio */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-400">Aspect ratio</span>
            <div className="grid grid-cols-5 gap-1 bg-[#18181d] p-1 rounded-md">
              {(["sensor", "4:3", "3:2", "16:9", "1:1"] as AspectRatioOption[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setAspect(r)}
                  className={`py-1.5 text-[11px] font-mono rounded transition-colors cursor-pointer whitespace-nowrap ${
                    aspect === r
                      ? "bg-[#f2b705] text-[#09090b] font-semibold"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {r === "sensor" ? "Full" : r}
                </button>
              ))}
            </div>
          </div>

          {/* Grid & Viewfinder Assists */}
          <div className="space-y-2 border-t border-white/8 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-400">Grid & assists</span>
              <button
                type="button"
                onClick={() => {
                  const order: GridOverlayType[] = ["none", "thirds", "golden", "diagonal"];
                  setGrid(order[(order.indexOf(grid) + 1) % order.length]);
                }}
                className="flex items-center gap-1.5 text-xs text-zinc-200 hover:text-[#f2b705] cursor-pointer"
              >
                <Grid3X3 className="h-3.5 w-3.5" />
                <span className="capitalize">{grid}</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowHistogram((v) => !v)}
                className={`px-2.5 py-2 rounded border text-xs flex items-center justify-between cursor-pointer ${
                  showHistogram
                    ? "border-[#f2b705]/60 bg-[#f2b705]/10 text-[#f2b705]"
                    : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <span>Histogram</span>
                <span className="font-mono text-[10px]">{showHistogram ? "ON" : "OFF"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPeaking((v) => !v)}
                className={`px-2.5 py-2 rounded border text-xs flex items-center justify-between cursor-pointer ${
                  showPeaking
                    ? "border-[#f2b705]/60 bg-[#f2b705]/10 text-[#f2b705]"
                    : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <span className="flex items-center gap-1">
                  <Focus className="h-3 w-3" /> Peaking
                </span>
                <span className="font-mono text-[10px]">{showPeaking ? "ON" : "OFF"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowZebras((v) => !v)}
                className={`px-2.5 py-2 rounded border text-xs flex items-center justify-between cursor-pointer ${
                  showZebras
                    ? "border-[#f2b705]/60 bg-[#f2b705]/10 text-[#f2b705]"
                    : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <span>Zebras</span>
                <span className="font-mono text-[10px]">{showZebras ? "ON" : "OFF"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMotionBox((v) => !v)}
                className={`px-2.5 py-2 rounded border text-xs flex items-center justify-between cursor-pointer ${
                  showMotionBox
                    ? "border-[#f2b705]/60 bg-[#f2b705]/10 text-[#f2b705]"
                    : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <span className="flex items-center gap-1">
                  <Activity className="h-3 w-3" /> Motion
                </span>
                <span className="font-mono text-[10px]">{showMotionBox ? "ON" : "OFF"}</span>
              </button>
            </div>
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Horizon sensor</span>
              <button
                type="button"
                onClick={() => setShowHorizon((v) => !v)}
                className="text-zinc-200 hover:text-[#f2b705] cursor-pointer"
              >
                {showHorizon ? (levelAngle !== null ? "Live" : "Waiting") : "Off"}
              </button>
            </div>
          </div>

          {/* Hardware Zoom (only enabled when device exposes zoom) */}
          <div className="space-y-1 border-t border-white/8 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-400">Hardware zoom</span>
              <span className="font-mono tabular-nums text-zinc-200">
                {zoomCap ? `${(camera.settings.zoom ?? zoomCap.min).toFixed(2)}×` : "Unsupported"}
              </span>
            </div>
            {zoomCap ? (
              <input
                type="range"
                min={zoomCap.min}
                max={zoomCap.max}
                step={zoomCap.step ?? 0.1}
                value={camera.settings.zoom ?? zoomCap.min}
                onChange={(e) => void camera.applyConstraint({ zoom: Number(e.target.value) })}
                className="cam-slider"
              />
            ) : (
              <p className="text-[11px] text-zinc-500">
                Optical/hardware zoom is not exposed by this browser camera.
              </p>
            )}
          </div>

          {/* Live 3D LUT Selector */}
          <div className="space-y-2 border-t border-white/8 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-400">Live 3D LUT</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setSplitCompare((v) => !v)}
                  disabled={!activeLut || !lutEnabled}
                  className="text-[11px] text-zinc-300 hover:text-[#f2b705] disabled:opacity-40 cursor-pointer"
                >
                  {splitCompare ? "Hide split" : "Before/After"}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleLut(!lutEnabled)}
                  className="font-mono text-[11px] text-[#f2b705] cursor-pointer"
                >
                  {lutEnabled ? "ON" : "BYPASS"}
                </button>
              </div>
            </div>
            <select
              value={activeLutId ?? ""}
              onChange={(e) => onSelectLut(e.target.value || null)}
              className="w-full rounded-md border border-white/12 bg-[#18181d] px-3 py-2 text-xs text-zinc-100 focus:border-[#f2b705] focus:outline-none"
            >
              <option value="">None (Native camera color)</option>
              {luts.map((lut) => (
                <option key={lut.id} value={lut.id}>
                  {lut.name} ({lut.size}³)
                </option>
              ))}
            </select>
            {activeLut && lutEnabled && (
              <div className="space-y-0.5">
                <div className="flex justify-between font-mono text-[10px] tabular-nums text-zinc-400">
                  <span>Intensity</span>
                  <span>{lutIntensity}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={lutIntensity}
                  onChange={(e) => onLutIntensityChange(Number(e.target.value))}
                  className="cam-slider"
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer action */}
        <div className="p-4 border-t border-white/8 text-[11px] text-zinc-500">
          On-device preview only · Tap viewfinder to attempt AF/AE · Double-tap to switch camera
        </div>
      </aside>

      {/* Burst Best-Frame Picker Modal */}
      {burstResults && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl rounded-xl border border-white/15 bg-[#121216] overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div>
                <h3 className="font-display text-lg font-semibold text-white">
                  Burst Best-Frame Selector
                </h3>
                <p className="text-xs text-zinc-400">
                  Ranked by Laplacian edge sharpness variance (highest first). Select frames to save.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBurstResults(null)}
                className="p-2 text-zinc-400 hover:text-white cursor-pointer"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[65vh] overflow-y-auto">
              {burstResults.map((bf, idx) => (
                <div
                  key={bf.id}
                  className={`rounded-lg border overflow-hidden bg-[#0a0a0d] ${
                    idx === 0 ? "border-[#f2b705]" : "border-white/10"
                  }`}
                >
                  <img
                    src={bf.previewUrl}
                    alt={`Burst frame ${idx + 1}`}
                    className="w-full aspect-[4/3] object-cover"
                  />
                  <div className="p-2.5 flex items-center justify-between gap-2">
                    <div className="font-mono text-[11px] tabular-nums text-zinc-300">
                      {idx === 0 ? "Sharpest · " : ""}
                      {bf.sharpness.toFixed(0)}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await saveCanvasAsGalleryPhoto(bf.canvas, `Burst rank #${idx + 1}`);
                        showNotice("Burst frame saved to Gallery");
                      }}
                      className="px-2.5 py-1 rounded bg-[#f2b705] text-[#09090b] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Check className="h-3 w-3" /> Save
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
