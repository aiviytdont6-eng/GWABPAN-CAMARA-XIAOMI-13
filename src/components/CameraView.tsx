import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Camera,
  Check,
  Clock,
  Compass,
  FlipHorizontal2,
  Focus,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Pause,
  Play,
  Sparkles,
  Square,
  Timer,
  Upload,
  X,
  Zap,
  ZapOff,
} from "lucide-react";
import type {
  AppSettings,
  AspectRatioOption,
  CubeLut,
  FramingMaskType,
  GalleryItem,
  GridOverlayType,
  LiveFxMode,
  LiveFxOptions,
  StabilityMode,
  StabilityOptions,
  TimeLapseConfig,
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
import { ProVideoStabilizer } from "../video/proStabilizer";
import { HistogramCanvas } from "./HistogramCanvas";
import { ViewfinderGuidesOverlay } from "./ViewfinderGuidesOverlay";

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

type ShootMode = "photo" | "burst" | "timelapse";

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

interface TimeLapseRunState {
  active: boolean;
  paused: boolean;
  compiling: boolean;
  framesCaptured: number;
  plannedFrames: number | null;
  elapsedSec: number;
  nextShotInSec: number;
}

const LIVE_FX_OPTIONS: Array<{ id: LiveFxMode; label: string; hint: string }> = [
  { id: "none", label: "Color", hint: "Native sensor color" },
  { id: "bw_classic", label: "B&W", hint: "Crisp monochrome" },
  { id: "bw_noir", label: "Noir", hint: "High-contrast silver film" },
  { id: "neon_edge", label: "Neon", hint: "Subtle cyan/magenta edge bloom" },
  { id: "cyber_noir", label: "B&W+Neon", hint: "Monochrome Noir + subtle neon glow" },
];

const TL_INTERVAL_PRESETS = [0.5, 1, 2, 5, 10, 30];
const TL_DURATION_PRESETS: Array<{ label: string; sec: number }> = [
  { label: "15s", sec: 15 },
  { label: "30s", sec: 30 },
  { label: "1m", sec: 60 },
  { label: "2m", sec: 120 },
  { label: "5m", sec: 300 },
  { label: "Manual", sec: 0 },
];

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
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
  const stabilizerRef = useRef<ProVideoStabilizer | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [shootMode, setShootMode] = useState<ShootMode>("photo");
  const [grid, setGrid] = useState<GridOverlayType>(settings.defaultGrid);
  const [framingMask, setFramingMask] = useState<FramingMaskType>(settings.defaultFramingMask);
  const [showCenterMark, setShowCenterMark] = useState(false);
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
  const [burstCount, setBurstCount] = useState<3 | 5>(3);
  const [burstResults, setBurstResults] = useState<BurstFrame[] | null>(null);
  const [capturing, setCapturing] = useState(false);

  // Camera Pro Stability state directly inside CameraView
  const [stability, setStability] = useState<StabilityOptions>({
    mode: "off",
    targetResolution: "1080p",
    horizonLock: true,
    damping: 0.76,
  });
  const [stabTelemetry, setStabTelemetry] = useState<{ rollDeg: number; cropPct: number }>({
    rollDeg: 0,
    cropPct: 0,
  });

  // Live Monochrome & Subtle Neon Shader FX
  const [liveFx, setLiveFx] = useState<LiveFxOptions>({
    mode: "none",
    intensity: 85,
  });

  // Time-Lapse Interval Mode config & runtime state
  const [tlConfig, setTlConfig] = useState<TimeLapseConfig>({
    intervalSec: 2,
    durationSec: 30,
    outputFps: 30,
    outputMode: "video",
  });
  const [tlRun, setTlRun] = useState<TimeLapseRunState>({
    active: false,
    paused: false,
    compiling: false,
    framesCaptured: 0,
    plannedFrames: null,
    elapsedSec: 0,
    nextShotInSec: 0,
  });

  // Refs synced for the RAF WebGL loop & Time-Lapse interval worker
  const stabilityRef = useRef(stability);
  stabilityRef.current = stability;
  const liveFxRef = useRef(liveFx);
  liveFxRef.current = liveFx;
  const splitRef = useRef(splitCompare);
  splitRef.current = splitCompare;

  const tlFramesRef = useRef<Blob[]>([]);
  const tlTimerRef = useRef<number | null>(null);
  const tlConfigRef = useRef(tlConfig);
  tlConfigRef.current = tlConfig;
  const tlPausedRef = useRef(false);
  const tlStartPerfRef = useRef(0);
  const tlAccumPausedMsRef = useRef(0);
  const tlPauseStartedAtRef = useRef(0);
  const tlNextShotAtRef = useRef(0);
  const tlSessionActiveRef = useRef(false);

  const activeLut = luts.find((l) => l.id === activeLutId) ?? null;
  const shouldMirror = camera.facingMode === "user" && settings.mirrorFrontCamera;

  const showNotice = useCallback((msg: string) => {
    setStatusNote(msg);
    setTimeout(() => setStatusNote((prev) => (prev === msg ? null : prev)), 2800);
  }, []);

  // Bind live MediaStream to hidden source video element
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

  // Listen to real device orientation when supported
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

  // WebGL render loop (LUT + B&W/Neon FX + Pro Stability + Analysis)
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
    const stab = new ProVideoStabilizer();
    stabilizerRef.current = stab;

    let rafId = 0;
    let lastFrameTime = -1;
    let lastAnalysisTs = 0;
    let lastStabHudTs = 0;
    const analysisIntervalMs =
      settings.aiQuality === "high" ? 90 : settings.aiQuality === "battery" ? 320 : 180;

    const tick = (now: number) => {
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const curStab = stabilityRef.current;
        const curFx = liveFxRef.current;
        const isNewFrame = video.currentTime !== lastFrameTime;

        if (renderer && isNewFrame) {
          lastFrameTime = video.currentTime;
          const stabVec = stab.update(video, curStab.mode, curStab.horizonLock, curStab.damping);
          renderer.render(video, {
            lut: activeLut,
            enabled: lutEnabled,
            intensity: lutIntensity / 100,
            mirror: shouldMirror,
            split: splitRef.current ? 0.5 : 0,
            stability: stabVec,
            liveFx: curFx,
            skipDuplicateVideoFrame: false,
          });

          if (now - lastStabHudTs > 140) {
            lastStabHudTs = now;
            setStabTelemetry({
              rollDeg: (stabVec.rollRad * 180) / Math.PI,
              cropPct: curStab.mode === "pro" ? 14 : curStab.mode === "standard" ? 7 : 0,
            });
          }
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
              if (shouldMirror && !renderer) {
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
                            od[pIdx] = 255;
                            od[pIdx + 1] = 46;
                            od[pIdx + 2] = 147;
                            od[pIdx + 3] = 175;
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
                            od[pIdx] = 0;
                            od[pIdx + 1] = 240;
                            od[pIdx + 2] = 255;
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
                        oCtx.strokeStyle = "#00f0ff";
                        oCtx.lineWidth = 1.5;
                        oCtx.strokeRect(minX, minY, maxX - minX, maxY - minY);
                        oCtx.fillStyle = "rgba(3,3,4,0.82)";
                        oCtx.fillRect(minX, Math.max(0, minY - 12), 54, 11);
                        oCtx.fillStyle = "#00f0ff";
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
      stab.dispose();
      stabilizerRef.current = null;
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
  ]);

  const grabCurrentFrameCanvas = useCallback((): HTMLCanvasElement | null => {
    const video = videoRef.current;
    const glCanvas = glCanvasRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth) return null;

    const raw = document.createElement("canvas");
    raw.width = video.videoWidth;
    raw.height = video.videoHeight;
    const ctx = raw.getContext("2d");
    if (!ctx) return null;

    const useGl =
      webglReady &&
      glCanvas &&
      glCanvas.width > 0 &&
      ((lutEnabled && Boolean(activeLut)) ||
        stabilityRef.current.mode !== "off" ||
        liveFxRef.current.mode !== "none" ||
        splitRef.current);

    if (useGl) {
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
    async (canvas: HTMLCanvasElement, sourceNote?: string, customName?: string) => {
      const mime = settings.defaultExportFormat;
      const blob = await canvasToBlob(canvas, mime, settings.defaultExportQuality);
      const item: GalleryItem = {
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: "photo",
        name: customName ?? `ABHI_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`,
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

  // Compile collected interval frame blobs into a playable WebM time-lapse clip
  const compileTimeLapseVideo = useCallback(
    async (blobs: Blob[], cfg: TimeLapseConfig) => {
      if (blobs.length === 0) return;
      if (blobs.length === 1) {
        const bmp = await createImageBitmap(blobs[0]);
        const c = document.createElement("canvas");
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext("2d")?.drawImage(bmp, 0, 0);
        bmp.close();
        await saveCanvasAsGalleryPhoto(c, `Time-lapse single frame (${cfg.intervalSec}s interval)`);
        showNotice("Saved single frame (need 2+ frames for video)");
        return;
      }

      const firstBmp = await createImageBitmap(blobs[0]);
      const width = firstBmp.width;
      const height = firstBmp.height;
      const stage = document.createElement("canvas");
      stage.width = width;
      stage.height = height;
      const sCtx = stage.getContext("2d");
      if (!sCtx || typeof MediaRecorder === "undefined") {
        firstBmp.close();
        showNotice("Video compilation unavailable; saving last frame");
        return;
      }

      const mimeOptions = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
      const mimeType = mimeOptions.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
      const stream = stage.captureStream(cfg.outputFps);
      const chunks: Blob[] = [];
      const rec = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 18_000_000 })
        : new MediaRecorder(stream);

      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: mimeType || "video/webm" }));
      });

      sCtx.drawImage(firstBmp, 0, 0, width, height);
      firstBmp.close();

      rec.start();
      const frameDelayMs = Math.max(16, Math.round(1000 / cfg.outputFps));

      for (let i = 1; i < blobs.length; i++) {
        await new Promise((r) => setTimeout(r, frameDelayMs));
        try {
          const bmp = await createImageBitmap(blobs[i]);
          sCtx.drawImage(bmp, 0, 0, width, height);
          bmp.close();
        } catch {
          // Skip corrupted frame cleanly
        }
      }
      await new Promise((r) => setTimeout(r, frameDelayMs));
      rec.stop();
      stream.getTracks().forEach((t) => t.stop());

      const videoBlob = await donePromise;
      const thumb = createThumbnailDataUrl(stage, 320);
      const durationSec = Math.max(1, Math.round(blobs.length / cfg.outputFps));

      const item: GalleryItem = {
        id: `tl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        kind: "video",
        name: `ABHI_TL_${blobs.length}F_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`,
        mimeType: mimeType || "video/webm",
        width,
        height,
        sizeBytes: videoBlob.size,
        durationSec,
        createdAt: new Date().toISOString(),
        blob: videoBlob,
        thumbnailDataUrl: thumb,
        favorite: false,
        edited: false,
        deviceLabel: camera.activeDeviceLabel,
        lutName: lutEnabled && activeLut ? activeLut.name : undefined,
        sourceNote: `Time-lapse · ${blobs.length} frames · ${cfg.intervalSec}s interval @ ${cfg.outputFps}fps`,
        settingsSnapshot: {
          aspectRatio: aspect,
          frameCount: blobs.length,
        },
      };
      await onCaptureSaved(item);
      showNotice(`Time-lapse saved (${blobs.length} frames · ${durationSec}s @ ${cfg.outputFps}fps)`);
    },
    [
      activeLut,
      aspect,
      camera.activeDeviceLabel,
      lutEnabled,
      onCaptureSaved,
      saveCanvasAsGalleryPhoto,
      showNotice,
    ]
  );

  const stopAndFinalizeTimeLapse = useCallback(async () => {
    if (!tlSessionActiveRef.current) return;
    tlSessionActiveRef.current = false;
    if (tlTimerRef.current !== null) {
      window.clearInterval(tlTimerRef.current);
      tlTimerRef.current = null;
    }

    const capturedBlobs = tlFramesRef.current;
    tlFramesRef.current = [];
    const cfg = tlConfigRef.current;

    if (cfg.outputMode === "video" && capturedBlobs.length > 0) {
      setTlRun((prev) => ({
        ...prev,
        active: false,
        paused: false,
        compiling: true,
      }));
      try {
        await compileTimeLapseVideo(capturedBlobs, cfg);
      } finally {
        setTlRun({
          active: false,
          paused: false,
          compiling: false,
          framesCaptured: 0,
          plannedFrames: null,
          elapsedSec: 0,
          nextShotInSec: 0,
        });
      }
    } else {
      setTlRun({
        active: false,
        paused: false,
        compiling: false,
        framesCaptured: 0,
        plannedFrames: null,
        elapsedSec: 0,
        nextShotInSec: 0,
      });
      showNotice("Time-lapse sequence finished");
    }
  }, [compileTimeLapseVideo, showNotice]);

  // Cleanup time-lapse timer on unmount
  useEffect(() => {
    return () => {
      if (tlTimerRef.current !== null) {
        window.clearInterval(tlTimerRef.current);
      }
    };
  }, []);

  const captureTimeLapseTick = useCallback(
    async (frameIndex: number) => {
      const frame = grabCurrentFrameCanvas();
      if (!frame) return;
      setFlashPulse(true);
      setTimeout(() => setFlashPulse(false), 75);

      const cfg = tlConfigRef.current;
      if (cfg.outputMode === "stills") {
        await saveCanvasAsGalleryPhoto(
          frame,
          `Time-lapse frame #${frameIndex} (${cfg.intervalSec}s interval)`,
          `ABHI_TL_${String(frameIndex).padStart(4, "0")}`
        );
      } else {
        const blob = await canvasToBlob(frame, "image/jpeg", 0.9);
        tlFramesRef.current.push(blob);
      }
    },
    [grabCurrentFrameCanvas, saveCanvasAsGalleryPhoto]
  );

  const startTimeLapse = useCallback(() => {
    if (camera.status !== "active") {
      void camera.startCamera();
      return;
    }
    if (tlSessionActiveRef.current || tlRun.compiling) return;

    const cfg = tlConfigRef.current;
    const intervalMs = Math.max(500, Math.round(cfg.intervalSec * 1000));
    const plannedFrames =
      cfg.durationSec > 0 ? Math.floor(cfg.durationSec / cfg.intervalSec) + 1 : null;

    tlFramesRef.current = [];
    tlSessionActiveRef.current = true;
    tlPausedRef.current = false;
    const now = performance.now();
    tlStartPerfRef.current = now;
    tlAccumPausedMsRef.current = 0;
    tlNextShotAtRef.current = now + intervalMs;

    setTlRun({
      active: true,
      paused: false,
      compiling: false,
      framesCaptured: 1,
      plannedFrames,
      elapsedSec: 0,
      nextShotInSec: cfg.intervalSec,
    });

    // Capture initial frame #1 right away
    void captureTimeLapseTick(1);

    let localCaptured = 1;
    tlTimerRef.current = window.setInterval(() => {
      if (!tlSessionActiveRef.current) return;
      if (tlPausedRef.current) return;

      const tNow = performance.now();
      const activeElapsedMs = tNow - tlStartPerfRef.current - tlAccumPausedMsRef.current;
      const activeElapsedSec = activeElapsedMs / 1000;

      if (tNow >= tlNextShotAtRef.current) {
        localCaptured += 1;
        tlNextShotAtRef.current += intervalMs;
        // Catch up cleanly if browser throttled a background tab
        if (tlNextShotAtRef.current < tNow) {
          tlNextShotAtRef.current = tNow + intervalMs;
        }
        void captureTimeLapseTick(localCaptured);
      }

      const nextIn = Math.max(0, (tlNextShotAtRef.current - tNow) / 1000);
      setTlRun({
        active: true,
        paused: false,
        compiling: false,
        framesCaptured: localCaptured,
        plannedFrames,
        elapsedSec: activeElapsedSec,
        nextShotInSec: nextIn,
      });

      if (cfg.durationSec > 0 && activeElapsedSec >= cfg.durationSec) {
        void stopAndFinalizeTimeLapse();
      }
    }, 100);
  }, [camera, captureTimeLapseTick, stopAndFinalizeTimeLapse, tlRun.compiling]);

  const toggleTimeLapsePause = useCallback(() => {
    if (!tlSessionActiveRef.current) return;
    if (!tlPausedRef.current) {
      tlPausedRef.current = true;
      tlPauseStartedAtRef.current = performance.now();
      setTlRun((prev) => ({ ...prev, paused: true }));
    } else {
      const pausedDelta = performance.now() - tlPauseStartedAtRef.current;
      tlAccumPausedMsRef.current += pausedDelta;
      tlNextShotAtRef.current += pausedDelta;
      tlPausedRef.current = false;
      setTlRun((prev) => ({ ...prev, paused: false }));
    }
  }, []);

  const performCapture = useCallback(async () => {
    if (camera.status !== "active" || capturing) return;
    setCapturing(true);
    try {
      if (shootMode === "photo") {
        const frame = grabCurrentFrameCanvas();
        if (!frame) return;
        setFlashPulse(true);
        setTimeout(() => setFlashPulse(false), 140);
        const fxTag =
          liveFxRef.current.mode !== "none" ? `FX: ${liveFxRef.current.mode}` : undefined;
        await saveCanvasAsGalleryPhoto(frame, fxTag);
        showNotice(`Saved ${frame.width}×${frame.height}`);
      } else if (shootMode === "burst") {
        const captured: BurstFrame[] = [];
        for (let i = 0; i < burstCount; i++) {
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
  }, [burstCount, camera.status, capturing, grabCurrentFrameCanvas, saveCanvasAsGalleryPhoto, shootMode, showNotice]);

  const handleShutterClick = useCallback(() => {
    if (camera.status !== "active") {
      void camera.startCamera();
      return;
    }
    if (shootMode === "timelapse") {
      if (tlRun.active) {
        void stopAndFinalizeTimeLapse();
      } else {
        startTimeLapse();
      }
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
  }, [
    camera,
    countdown,
    performCapture,
    shootMode,
    startTimeLapse,
    stopAndFinalizeTimeLapse,
    timerSec,
    tlRun.active,
  ]);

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

  const applyCameraStabilityMode = useCallback(
    async (mode: StabilityMode, targetRes: "1080p" | "4k") => {
      setStability((prev) => ({ ...prev, mode, targetResolution: targetRes }));
      if (camera.status === "active") {
        await camera.startCamera({
          width: targetRes === "4k" ? 3840 : 1920,
          height: targetRes === "4k" ? 2160 : 1080,
        });
      }
      showNotice(
        mode === "off"
          ? "Camera stabilization bypassed"
          : `${mode === "pro" ? "Pro EIS" : "Standard EIS"} active (${targetRes.toUpperCase()})`
      );
    },
    [camera, showNotice]
  );

  const aspectClass =
    aspect === "2.39:1"
      ? "aspect-[2.39/1]"
      : aspect === "16:9"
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

  const tlPlanSummary = useMemo(() => {
    const frames =
      tlConfig.durationSec > 0 ? Math.floor(tlConfig.durationSec / tlConfig.intervalSec) + 1 : null;
    const clipSec = frames ? frames / tlConfig.outputFps : null;
    return { frames, clipSec };
  }, [tlConfig]);

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row bg-[#030304]">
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
      <div className="relative flex-1 min-h-[380px] flex items-center justify-center bg-[#020203] overflow-hidden p-2 sm:p-4">
        <div
          className={`relative w-full max-w-5xl max-h-[72vh] lg:max-h-full ${aspectClass} overflow-hidden rounded-lg bg-[#08080a] border ${
            tlRun.active
              ? "border-[#00f0ff]/60 shadow-[0_0_24px_rgba(0,240,255,0.16)]"
              : "border-white/12"
          } select-none cursor-crosshair`}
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

          {/* Viewfinder Composition Grids & Aspect Framing Masks */}
          {camera.status === "active" && (
            <ViewfinderGuidesOverlay
              grid={grid}
              framingMask={framingMask}
              maskOpacity={settings.framingMaskOpacity}
              showCenterMark={showCenterMark}
            />
          )}

          {/* Horizon level indicator */}
          {camera.status === "active" && showHorizon && levelAngle !== null && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className="flex items-center gap-3"
                style={{ transform: `rotate(${-levelAngle}deg)` }}
              >
                <div
                  className={`h-[1.5px] w-16 ${Math.abs(levelAngle) < 1.5 ? "bg-[#00f0ff]" : "bg-white/65"}`}
                />
                <span className="font-mono text-[10px] tabular-nums text-white bg-black/75 border border-white/15 px-1.5 rounded">
                  {levelAngle.toFixed(1)}°
                </span>
                <div
                  className={`h-[1.5px] w-16 ${Math.abs(levelAngle) < 1.5 ? "bg-[#00f0ff]" : "bg-white/65"}`}
                />
              </div>
            </div>
          )}

          {/* Split wipe label */}
          {camera.status === "active" &&
            splitCompare &&
            ((lutEnabled && activeLut) || liveFx.mode !== "none") && (
              <div className="pointer-events-none absolute inset-y-0 left-1/2 w-[1.5px] bg-[#00f0ff] shadow-[0_0_8px_#00f0ff]">
                <span className="absolute top-3 -translate-x-[calc(100%+8px)] whitespace-nowrap text-[11px] font-mono bg-black/80 border border-white/15 px-1.5 py-0.5 rounded text-zinc-200">
                  Original
                </span>
                <span className="absolute top-3 translate-x-2 whitespace-nowrap text-[11px] font-mono bg-black/80 border border-[#00f0ff]/40 px-1.5 py-0.5 rounded text-[#00f0ff]">
                  {liveFx.mode !== "none"
                    ? LIVE_FX_OPTIONS.find((f) => f.id === liveFx.mode)?.label
                    : activeLut?.name}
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
                    ? "border-[#00f0ff] shadow-[0_0_10px_rgba(0,240,255,0.5)]"
                    : focusMarker.status === "unsupported"
                    ? "border-zinc-400 border-dashed"
                    : "border-white"
                }`}
              />
              <span className="text-[10px] font-mono bg-black/80 px-1.5 py-0.5 rounded text-zinc-100 whitespace-nowrap">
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
            <div className="pointer-events-none absolute inset-0 bg-white/70 transition-opacity duration-150" />
          )}

          {/* Countdown overlay */}
          {countdown !== null && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45">
              <span className="font-display text-8xl font-semibold tabular-nums text-white drop-shadow-[0_0_18px_rgba(0,240,255,0.6)]">
                {countdown}
              </span>
            </div>
          )}

          {/* Live HUD top bar inside viewfinder */}
          {camera.status === "active" && (
            <div className="pointer-events-none absolute top-3 inset-x-3 flex items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="bg-black/75 border border-white/15 backdrop-blur-sm px-2.5 py-1 rounded text-[11px] font-mono tabular-nums text-zinc-100 flex flex-wrap items-center gap-2">
                  <span>
                    {camera.settings.width ?? "—"}×{camera.settings.height ?? "—"}
                  </span>
                  <span className="text-zinc-500">·</span>
                  <span>
                    {camera.settings.frameRate ? `${Math.round(camera.settings.frameRate)} fps` : "Auto fps"}
                  </span>
                  <span className="text-zinc-500">·</span>
                  <span className={stability.mode !== "off" ? "text-[#00f0ff]" : "text-zinc-400"}>
                    {stability.mode === "pro"
                      ? `PRO EIS ${stabTelemetry.cropPct}%`
                      : stability.mode === "standard"
                      ? `EIS ${stabTelemetry.cropPct}%`
                      : "EIS OFF"}
                  </span>
                  {liveFx.mode !== "none" && (
                    <>
                      <span className="text-zinc-500">·</span>
                      <span className="text-[#ff2e93]">
                        {LIVE_FX_OPTIONS.find((f) => f.id === liveFx.mode)?.label.toUpperCase()}
                      </span>
                    </>
                  )}
                </div>

                {/* Active Time-Lapse Telemetry Pill */}
                {(tlRun.active || tlRun.compiling) && (
                  <div className="bg-black/85 border border-[#00f0ff]/60 px-2.5 py-1.5 rounded text-[11px] font-mono tabular-nums text-white space-y-1 max-w-xs shadow-[0_0_14px_rgba(0,240,255,0.2)]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#00f0ff] font-semibold">
                        {tlRun.compiling
                          ? "COMPILING CLIP…"
                          : tlRun.paused
                          ? "TL PAUSED"
                          : "TL RECORDING"}
                      </span>
                      <span>
                        {tlRun.framesCaptured}
                        {tlRun.plannedFrames ? `/${tlRun.plannedFrames}` : ""} F
                      </span>
                    </div>
                    {!tlRun.compiling && (
                      <div className="flex items-center justify-between text-[10px] text-zinc-300">
                        <span>Elapsed {fmtClock(tlRun.elapsedSec)}</span>
                        <span>Next {tlRun.nextShotInSec.toFixed(1)}s</span>
                      </div>
                    )}
                    {tlConfig.durationSec > 0 && !tlRun.compiling && (
                      <div className="h-1 w-full bg-white/15 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#00f0ff] transition-all duration-150"
                          style={{
                            width: `${Math.min(100, (tlRun.elapsedSec / tlConfig.durationSec) * 100)}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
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
            <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 bg-black/85 border border-white/20 px-3 py-1.5 rounded text-xs text-white whitespace-nowrap">
              {statusNote}
            </div>
          )}

          {/* Idle / Error empty state */}
          {camera.status !== "active" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-[#070709]">
              <div className="h-14 w-14 rounded-full border border-[#00f0ff]/45 bg-black flex items-center justify-center mb-5 text-[#00f0ff] shadow-[0_0_20px_rgba(0,240,255,0.18)]">
                <Camera className="h-6 w-6" />
              </div>
              <h2 className="font-display text-2xl font-semibold tracking-tight text-white mb-2 text-balance">
                {camera.status === "requesting"
                  ? "Requesting camera access…"
                  : camera.status === "error"
                  ? "Camera preview unavailable"
                  : "Start Monochrome & Neon Viewfinder"}
              </h2>
              <p className="max-w-md text-sm text-zinc-400 leading-relaxed mb-6">
                Includes real-time B&W + Neon shader FX, Pro Stability EIS (1080p & 4K), interval Time-Lapse shooting, and 3D LUT grading.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => void camera.startCamera()}
                  disabled={camera.status === "requesting"}
                  className="px-5 py-2.5 rounded-lg bg-white hover:bg-zinc-200 text-[#030304] font-semibold text-sm transition-all cursor-pointer disabled:opacity-60 whitespace-nowrap shadow-[0_0_16px_rgba(0,240,255,0.22)]"
                >
                  {camera.status === "requesting" ? "Opening…" : "Enable Camera"}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-5 py-2.5 rounded-lg border border-white/20 hover:border-[#00f0ff]/60 text-zinc-100 font-medium text-sm flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Upload className="h-4 w-4" />
                  Open Photo in Editor
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Control Rail (Desktop) / Bottom Dock (Mobile) */}
      <aside className="w-full lg:w-[336px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 bg-[#0b0b0e] flex flex-col justify-between studio-scroll lg:overflow-y-auto">
        <div className="p-4 space-y-5">
          {/* Shoot Mode Switcher: Photo / Burst / Time-Lapse */}
          <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-lg border border-white/10">
            {(
              [
                { id: "photo", label: "Photo", icon: Camera },
                { id: "burst", label: "Burst", icon: Layers },
                { id: "timelapse", label: "Time-Lapse", icon: Clock },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              const active = shootMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={tlRun.active || tlRun.compiling}
                  onClick={() => setShootMode(m.id)}
                  className={`py-2 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-all disabled:opacity-45 ${
                    active
                      ? "bg-white text-[#030304] font-semibold shadow-[0_0_12px_rgba(0,240,255,0.2)]"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* Primary Shutter Row */}
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onOpenGallery}
              aria-label="Open Gallery"
              className="h-12 w-12 rounded-lg overflow-hidden border border-white/15 bg-[#141418] flex items-center justify-center hover:border-[#00f0ff] transition-colors cursor-pointer shrink-0"
            >
              {lastCaptured ? (
                <img
                  src={lastCaptured.thumbnailDataUrl}
                  alt="Last captured frame"
                  className="h-full w-full object-cover"
                />
              ) : (
                <ImageIcon className="h-5 w-5 text-zinc-400" />
              )}
            </button>

            <div className="flex items-center gap-2">
              {shootMode === "timelapse" && tlRun.active && (
                <button
                  type="button"
                  onClick={toggleTimeLapsePause}
                  aria-label={tlRun.paused ? "Resume time-lapse" : "Pause time-lapse"}
                  className="h-10 w-10 rounded-full border border-white/25 bg-[#141418] flex items-center justify-center text-white hover:border-[#00f0ff] cursor-pointer"
                >
                  {tlRun.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                </button>
              )}

              <button
                type="button"
                onClick={handleShutterClick}
                disabled={capturing || tlRun.compiling}
                aria-label={
                  camera.status !== "active"
                    ? "Start camera"
                    : shootMode === "timelapse"
                    ? tlRun.active
                      ? "Stop and save time-lapse"
                      : "Start time-lapse"
                    : "Capture photo"
                }
                className={`relative h-18 w-18 rounded-full border-[3px] p-1.5 transition-all active:scale-95 cursor-pointer disabled:opacity-50 shrink-0 ${
                  tlRun.active
                    ? "border-[#00f0ff] shadow-[0_0_20px_rgba(0,240,255,0.45)]"
                    : "border-white hover:border-[#00f0ff]"
                }`}
              >
                {shootMode === "timelapse" && tlRun.active ? (
                  <span className="flex h-full w-full items-center justify-center rounded-full bg-[#00f0ff]/15">
                    <Square className="h-6 w-6 fill-[#00f0ff] text-[#00f0ff]" />
                  </span>
                ) : (
                  <span
                    className={`flex h-full w-full items-center justify-center rounded-full transition-colors ${
                      camera.status === "active"
                        ? shootMode === "timelapse"
                          ? "bg-[#00f0ff] hover:bg-[#5ff7ff] text-[#030304]"
                          : countdown !== null
                          ? "bg-[#00f0ff]"
                          : "bg-white hover:bg-[#00f0ff]"
                        : "bg-white"
                    }`}
                  >
                    {shootMode === "timelapse" && camera.status === "active" && (
                      <Clock className="h-5 w-5 text-[#030304]" />
                    )}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void camera.switchFacingMode()}
              disabled={camera.status !== "active" || tlRun.active}
              aria-label="Switch camera"
              title="Switch camera"
              className="h-12 w-12 rounded-lg border border-white/15 bg-[#141418] flex items-center justify-center text-zinc-200 hover:border-[#00f0ff] hover:text-white transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <FlipHorizontal2 className="h-5 w-5" />
            </button>
          </div>

          {/* Time-Lapse Interval & Total Duration Panel */}
          {shootMode === "timelapse" && (
            <div className="rounded-lg border border-[#00f0ff]/30 bg-[#070709] p-3.5 space-y-3.5 shadow-[0_0_16px_rgba(0,240,255,0.08)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-[#00f0ff]" /> Interval & Duration
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[#00f0ff]">
                  {tlPlanSummary.frames ? `${tlPlanSummary.frames} shots` : "Manual stop"}
                </span>
              </div>

              {/* Frame Interval */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">Frame interval</span>
                  <span className="font-mono tabular-nums text-white">{tlConfig.intervalSec}s</span>
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {TL_INTERVAL_PRESETS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      disabled={tlRun.active}
                      onClick={() => setTlConfig((c) => ({ ...c, intervalSec: s }))}
                      className={`py-1 rounded text-[10px] font-mono border cursor-pointer disabled:opacity-45 ${
                        tlConfig.intervalSec === s
                          ? "border-[#00f0ff] bg-white text-[#030304] font-semibold"
                          : "border-white/10 bg-[#141418] text-zinc-300"
                      }`}
                    >
                      {s}s
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={60}
                  step={0.5}
                  disabled={tlRun.active}
                  value={tlConfig.intervalSec}
                  onChange={(e) =>
                    setTlConfig((c) => ({ ...c, intervalSec: Number(e.target.value) }))
                  }
                  className="cam-slider"
                />
              </div>

              {/* Total Duration */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">Total duration</span>
                  <span className="font-mono tabular-nums text-white">
                    {tlConfig.durationSec === 0 ? "Unlimited" : fmtClock(tlConfig.durationSec)}
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {TL_DURATION_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      disabled={tlRun.active}
                      onClick={() => setTlConfig((c) => ({ ...c, durationSec: p.sec }))}
                      className={`py-1 rounded text-[10px] font-mono border cursor-pointer disabled:opacity-45 ${
                        tlConfig.durationSec === p.sec
                          ? "border-[#00f0ff] bg-white text-[#030304] font-semibold"
                          : "border-white/10 bg-[#141418] text-zinc-300"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                {tlConfig.durationSec > 0 && (
                  <input
                    type="range"
                    min={10}
                    max={600}
                    step={5}
                    disabled={tlRun.active}
                    value={tlConfig.durationSec}
                    onChange={(e) =>
                      setTlConfig((c) => ({ ...c, durationSec: Number(e.target.value) }))
                    }
                    className="cam-slider"
                  />
                )}
              </div>

              {/* Output FPS & Format */}
              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-white/10">
                <div className="space-y-1">
                  <span className="block text-[10px] text-zinc-400">Playback FPS</span>
                  <div className="grid grid-cols-3 gap-1 bg-[#141418] p-0.5 rounded">
                    {([24, 30, 60] as const).map((fps) => (
                      <button
                        key={fps}
                        type="button"
                        disabled={tlRun.active}
                        onClick={() => setTlConfig((c) => ({ ...c, outputFps: fps }))}
                        className={`py-1 rounded text-[10px] font-mono cursor-pointer ${
                          tlConfig.outputFps === fps
                            ? "bg-white text-[#030304] font-semibold"
                            : "text-zinc-300"
                        }`}
                      >
                        {fps}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="block text-[10px] text-zinc-400">Save Output</span>
                  <div className="grid grid-cols-2 gap-1 bg-[#141418] p-0.5 rounded">
                    {(
                      [
                        ["video", "Video"],
                        ["stills", "Stills"],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        disabled={tlRun.active}
                        onClick={() => setTlConfig((c) => ({ ...c, outputMode: m }))}
                        className={`py-1 rounded text-[10px] font-mono cursor-pointer ${
                          tlConfig.outputMode === m
                            ? "bg-white text-[#030304] font-semibold"
                            : "text-zinc-300"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono tabular-nums text-zinc-300 bg-black/50 border border-white/10 rounded px-2.5 py-1.5 flex items-center justify-between">
                <span>Est. final clip</span>
                <span className="text-[#00f0ff]">
                  {tlPlanSummary.clipSec
                    ? `${tlPlanSummary.clipSec.toFixed(1)}s @ ${tlConfig.outputFps}fps`
                    : "Manual stop"}
                </span>
              </div>
            </div>
          )}

          {/* Burst size selector when in Burst mode */}
          {shootMode === "burst" && (
            <div className="flex items-center justify-between bg-[#141418] border border-white/10 rounded-lg px-3 py-2 text-xs">
              <span className="text-zinc-300">Burst sequence size</span>
              <div className="flex gap-1">
                {([3, 5] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setBurstCount(n)}
                    className={`px-2.5 py-1 rounded font-mono text-xs cursor-pointer ${
                      burstCount === n ? "bg-white text-[#030304] font-semibold" : "text-zinc-300"
                    }`}
                  >
                    {n}F
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Monochrome & Subtle Neon FX */}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[#00f0ff]" /> B&W & Subtle Neon FX
              </span>
              <span className="font-mono text-[10px] text-[#00f0ff] tabular-nums">
                {liveFx.mode === "none" ? "OFF" : `${liveFx.intensity}%`}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1 bg-[#141418] p-1 rounded-md border border-white/8">
              {LIVE_FX_OPTIONS.map((fx) => (
                <button
                  key={fx.id}
                  type="button"
                  title={fx.hint}
                  onClick={() => setLiveFx((prev) => ({ ...prev, mode: fx.id }))}
                  className={`py-1.5 rounded text-[10px] font-mono cursor-pointer transition-all ${
                    liveFx.mode === fx.id
                      ? "bg-white text-[#030304] font-semibold shadow-[0_0_10px_rgba(0,240,255,0.28)]"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {fx.label}
                </button>
              ))}
            </div>
            {liveFx.mode !== "none" && (
              <input
                type="range"
                min={10}
                max={100}
                value={liveFx.intensity}
                onChange={(e) => setLiveFx((prev) => ({ ...prev, intensity: Number(e.target.value) }))}
                className="cam-slider"
              />
            )}
          </div>

          {/* Camera Stability Control directly in Camera View */}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300 flex items-center gap-1.5">
                <Compass className="h-3.5 w-3.5 text-[#00f0ff]" /> Camera Stability (EIS)
              </span>
              <button
                type="button"
                onClick={() => setStability((s) => ({ ...s, horizonLock: !s.horizonLock }))}
                className={`font-mono text-[10px] cursor-pointer ${
                  stability.horizonLock ? "text-[#00f0ff]" : "text-zinc-500"
                }`}
              >
                {stability.horizonLock ? "Horizon Lock ON" : "Horizon Lock OFF"}
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1 bg-[#141418] p-1 rounded-md border border-white/8">
              {(
                [
                  { id: "off", res: "1080p", label: "Off" },
                  { id: "standard", res: "1080p", label: "Std EIS" },
                  { id: "pro", res: "1080p", label: "Pro 1080" },
                  { id: "pro", res: "4k", label: "Pro 4K" },
                ] as const
              ).map((opt) => {
                const isActive =
                  stability.mode === opt.id &&
                  (opt.id !== "pro" || stability.targetResolution === opt.res);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => void applyCameraStabilityMode(opt.id, opt.res)}
                    className={`py-1.5 rounded text-[10px] font-mono cursor-pointer transition-all ${
                      isActive
                        ? "bg-white text-[#030304] font-semibold shadow-[0_0_10px_rgba(0,240,255,0.28)]"
                        : "text-zinc-300 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Device / Lens Selector */}
          {camera.devices.length > 0 && (
            <div className="space-y-1.5 border-t border-white/10 pt-4">
              <label className="block text-xs font-medium text-zinc-400">Active camera</label>
              <select
                value={camera.activeDeviceId ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) void camera.startCamera({ deviceId: id });
                }}
                className="w-full rounded-md border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100 focus:border-[#00f0ff] focus:outline-none"
              >
                {camera.devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Quick Controls */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                if (!hasTorch) {
                  showNotice("Torch is not exposed by this camera");
                  return;
                }
                void camera.applyConstraint({ torch: !torchOn });
              }}
              className={`min-h-[40px] rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                torchOn
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                  : "border-white/10 bg-[#141418] text-zinc-300 hover:border-white/25"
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
              className={`min-h-[40px] rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                timerSec > 0
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                  : "border-white/10 bg-[#141418] text-zinc-300 hover:border-white/25"
              }`}
            >
              <Timer className="h-3.5 w-3.5" />
              <span className="tabular-nums">{timerSec === 0 ? "Timer Off" : `Timer ${timerSec}s`}</span>
            </button>
          </div>

          {/* Aspect Ratio */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-400">Capture aspect ratio</span>
            <div className="grid grid-cols-6 gap-1 bg-[#141418] p-1 rounded-md">
              {(["sensor", "4:3", "3:2", "16:9", "2.39:1", "1:1"] as AspectRatioOption[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setAspect(r)}
                  className={`py-1.5 text-[10px] font-mono rounded transition-colors cursor-pointer whitespace-nowrap ${
                    aspect === r
                      ? "bg-white text-[#030304] font-semibold"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {r === "sensor" ? "Full" : r}
                </button>
              ))}
            </div>
          </div>

          {/* Viewfinder Guides & Framing Masks */}
          <div className="space-y-2.5 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
                <Grid3X3 className="h-3.5 w-3.5 text-[#00f0ff]" /> Viewfinder guides & masks
              </span>
              <button
                type="button"
                onClick={() => setShowCenterMark((v) => !v)}
                className={`text-[11px] font-mono cursor-pointer ${
                  showCenterMark ? "text-[#00f0ff]" : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                {showCenterMark ? "Cross + ON" : "Cross +"}
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1 bg-[#141418] p-1 rounded-md">
              {(
                [
                  ["none", "Off"],
                  ["thirds", "3×3"],
                  ["golden", "Phi"],
                  ["diagonal", "Diag"],
                ] as Array<[GridOverlayType, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setGrid(id)}
                  className={`py-1.5 rounded text-[11px] font-mono cursor-pointer ${
                    grid === id ? "bg-white text-[#030304] font-semibold" : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-md">
              {(
                [
                  ["none", "No Mask"],
                  ["2.39:1", "2.39:1"],
                  ["1.85:1", "1.85:1"],
                  ["16:9", "16:9"],
                  ["4:3", "4:3"],
                  ["1:1", "1:1"],
                ] as Array<[FramingMaskType, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFramingMask(id)}
                  className={`py-1 rounded text-[11px] font-mono cursor-pointer ${
                    framingMask === id
                      ? "bg-[#00f0ff] text-[#030304] font-semibold"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowHistogram((v) => !v)}
                className={`px-2.5 py-2 rounded border text-xs flex items-center justify-between cursor-pointer ${
                  showHistogram
                    ? "border-[#00f0ff]/60 bg-[#00f0ff]/10 text-[#00f0ff]"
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
                    ? "border-[#00f0ff]/60 bg-[#00f0ff]/10 text-[#00f0ff]"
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
                    ? "border-[#ff2e93]/70 bg-[#ff2e93]/10 text-[#ff2e93]"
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
                    ? "border-[#00f0ff]/60 bg-[#00f0ff]/10 text-[#00f0ff]"
                    : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <span className="flex items-center gap-1">
                  <Activity className="h-3 w-3" /> Motion
                </span>
                <span className="font-mono text-[10px]">{showMotionBox ? "ON" : "OFF"}</span>
              </button>
            </div>
          </div>

          {/* Hardware Zoom */}
          {zoomCap && (
            <div className="space-y-1 border-t border-white/10 pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-400">Hardware zoom</span>
                <span className="font-mono tabular-nums text-white">
                  {(camera.settings.zoom ?? zoomCap.min).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={zoomCap.min}
                max={zoomCap.max}
                step={zoomCap.step ?? 0.1}
                value={camera.settings.zoom ?? zoomCap.min}
                onChange={(e) => void camera.applyConstraint({ zoom: Number(e.target.value) })}
                className="cam-slider"
              />
            </div>
          )}

          {/* Live 3D LUT Selector */}
          <div className="space-y-2 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300">Live 3D LUT</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setSplitCompare((v) => !v)}
                  disabled={(!activeLut || !lutEnabled) && liveFx.mode === "none"}
                  className="text-[11px] text-zinc-300 hover:text-[#00f0ff] disabled:opacity-40 cursor-pointer"
                >
                  {splitCompare ? "Hide split" : "Before/After"}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleLut(!lutEnabled)}
                  className="font-mono text-[11px] text-[#00f0ff] cursor-pointer"
                >
                  {lutEnabled ? "ON" : "BYPASS"}
                </button>
              </div>
            </div>
            <select
              value={activeLutId ?? ""}
              onChange={(e) => onSelectLut(e.target.value || null)}
              className="w-full rounded-md border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100 focus:border-[#00f0ff] focus:outline-none"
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

        {/* Footer */}
        <div className="p-4 border-t border-white/10 text-[11px] text-zinc-500">
          Tap viewfinder for AF/AE · Double-tap to switch lens
        </div>
      </aside>

      {/* Burst Best-Frame Picker Modal */}
      {burstResults && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl rounded-xl border border-white/15 bg-[#0b0b0e] overflow-hidden">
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
                  className={`rounded-lg border overflow-hidden bg-[#060608] ${
                    idx === 0 ? "border-[#00f0ff]" : "border-white/10"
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
                      className="px-2.5 py-1 rounded bg-white text-[#030304] text-xs font-semibold flex items-center gap-1 cursor-pointer"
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
