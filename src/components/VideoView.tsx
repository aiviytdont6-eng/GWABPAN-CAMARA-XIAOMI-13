import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioWaveform,
  Circle,
  Compass,
  Grid3X3,
  Mic,
  MicOff,
  Sliders,
  Sparkles,
  Square,
  Video,
} from "lucide-react";
import type {
  AppSettings,
  AudioBitrateTarget,
  AudioEnhanceOptions,
  AudioEnhanceProfile,
  AudioSampleRateTarget,
  CubeLut,
  FramingMaskType,
  GalleryItem,
  GridOverlayType,
  LiveFxMode,
  LiveFxOptions,
  StabilityMode,
  StabilityOptions,
  VideoEnhanceOptions,
  VideoEnhancePreset,
} from "../types/camera";
import type { CameraStreamState } from "../camera/useCameraStream";
import { WebGlLutRenderer } from "../imaging/webglLutRenderer";
import { AudioEnhanceEngine, type AudioMeterSnapshot } from "../audio/audioEnhanceEngine";
import { ProVideoStabilizer } from "../video/proStabilizer";
import { createThumbnailDataUrl, formatBytes } from "../camera/mediaHelpers";
import { ViewfinderGuidesOverlay } from "./ViewfinderGuidesOverlay";

interface VideoViewProps {
  camera: CameraStreamState;
  luts: CubeLut[];
  activeLutId: string | null;
  lutEnabled: boolean;
  lutIntensity: number;
  settings: AppSettings;
  onSaveVideo: (item: GalleryItem) => Promise<void>;
}

type DeckTab = "capture" | "enhance" | "stability" | "audio";

const CANDIDATE_CODECS = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm",
  "video/mp4",
];

const ENHANCE_PRESETS: Record<VideoEnhancePreset, Omit<VideoEnhanceOptions, "enabled" | "preset">> = {
  off: { detail: 0, shadowLift: 0, denoise: 0, vibrance: 0 },
  natural: { detail: 36, shadowLift: 24, denoise: 20, vibrance: 22 },
  lowlight: { detail: 28, shadowLift: 58, denoise: 62, vibrance: 18 },
  cinema: { detail: 48, shadowLift: 32, denoise: 28, vibrance: 34 },
};

const AUDIO_PROFILES: Record<
  AudioEnhanceProfile,
  { label: string; clarity: number; noiseCut: number; compression: number; gainDb: number }
> = {
  off: { label: "Bypass (Raw)", clarity: 0, noiseCut: 0, compression: 0, gainDb: 0 },
  voice: { label: "Voice Clarity", clarity: 68, noiseCut: 55, compression: 50, gainDb: 2 },
  broadcast: { label: "Broadcast Studio", clarity: 78, noiseCut: 65, compression: 75, gainDb: 3 },
  wind_cut: { label: "Outdoor Wind Cut", clarity: 50, noiseCut: 90, compression: 55, gainDb: 1.5 },
  studio_hires: { label: "4K/8K Studio Master", clarity: 42, noiseCut: 35, compression: 38, gainDb: 1 },
};

export function VideoView({
  camera,
  luts,
  activeLutId,
  lutEnabled,
  lutIntensity,
  settings,
  onSaveVideo,
}: VideoViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const audioEngineRef = useRef<AudioEnhanceEngine | null>(null);
  const stabilizerRef = useRef<ProVideoStabilizer | null>(null);

  const supportedCodecs = useMemo(() => {
    if (typeof MediaRecorder === "undefined") return [];
    return CANDIDATE_CODECS.filter((m) => MediaRecorder.isTypeSupported(m));
  }, []);

  const [deckTab, setDeckTab] = useState<DeckTab>("capture");
  const [selectedCodec, setSelectedCodec] = useState<string>(supportedCodecs[0] ?? "");
  const [resolution, setResolution] = useState<"720p" | "1080p" | "4k">("1080p");
  const [targetFps, setTargetFps] = useState<24 | 30 | 60>(30);
  const [videoBitrateMbps, setVideoBitrateMbps] = useState<8 | 16 | 35 | 60>(16);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [bakePipeline, setBakePipeline] = useState(true);
  const [gridGuide, setGridGuide] = useState<GridOverlayType>(settings.defaultGrid);
  const [framingMask, setFramingMask] = useState<FramingMaskType>(
    settings.defaultFramingMask === "none" ? "2.39:1" : settings.defaultFramingMask
  );
  const [showCenterMark, setShowCenterMark] = useState(true);
  const [splitCompare, setSplitCompare] = useState(false);

  const [enhance, setEnhance] = useState<VideoEnhanceOptions>({
    enabled: false,
    preset: "natural",
    ...ENHANCE_PRESETS.natural,
  });

  const [stability, setStability] = useState<StabilityOptions>({
    mode: "off",
    targetResolution: "1080p",
    horizonLock: true,
    damping: 0.74,
  });

  const [audioOpts, setAudioOpts] = useState<AudioEnhanceOptions>({
    enabled: true,
    profile: "voice",
    sampleRateTarget: 96000,
    bitrateTarget: 320000,
    clarity: AUDIO_PROFILES.voice.clarity,
    noiseCut: AUDIO_PROFILES.voice.noiseCut,
    compression: AUDIO_PROFILES.voice.compression,
    gainDb: AUDIO_PROFILES.voice.gainDb,
  });

  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [meter, setMeter] = useState<AudioMeterSnapshot>({
    inputLevel: 0,
    outputLevel: 0,
    inputDb: -60,
    outputDb: -60,
    actualSampleRate: 48000,
  });
  const [stabTelemetry, setStabTelemetry] = useState<{
    jitter: number;
    rollDeg: number;
    cropPct: number;
  }>({ jitter: 0, rollDeg: 0, cropPct: 0 });
  const [storageInfo, setStorageInfo] = useState<{ usage: number; quota: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [liveFx, setLiveFx] = useState<LiveFxOptions>({ mode: "none", intensity: 85 });

  const enhanceRef = useRef(enhance);
  enhanceRef.current = enhance;
  const liveFxRef = useRef(liveFx);
  liveFxRef.current = liveFx;
  const stabilityRef = useRef(stability);
  stabilityRef.current = stability;
  const splitRef = useRef(splitCompare);
  splitRef.current = splitCompare;

  const activeLut = luts.find((l) => l.id === activeLutId) ?? null;
  const shouldMirror = camera.facingMode === "user" && settings.mirrorFrontCamera;

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2800);
  }, []);

  useEffect(() => {
    if (navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((est) => setStorageInfo({ usage: est.usage ?? 0, quota: est.quota ?? 0 }))
        .catch(() => {});
    }
  }, [recording]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (camera.stream) {
      v.srcObject = camera.stream;
      v.play().catch(() => {});
    } else {
      v.srcObject = null;
    }
  }, [camera.stream]);

  // Real-time WebGL Render Loop (LUT + Live Video Enhance + Pro Stabilization + Duplicate-Frame Skip)
  useEffect(() => {
    const glCanvas = glCanvasRef.current;
    if (!glCanvas) return;

    let renderer: WebGlLutRenderer | null = null;
    try {
      renderer = new WebGlLutRenderer(glCanvas);
    } catch {
      return;
    }
    const stab = new ProVideoStabilizer();
    stabilizerRef.current = stab;

    let raf = 0;
    let lastFrameTime = -1;
    let lastTelemetryTs = 0;

    const tick = (now: number) => {
      const v = videoRef.current;
      if (v && v.readyState >= 2 && v.videoWidth > 0 && renderer) {
        const isNewFrame = v.currentTime !== lastFrameTime;
        const curStab = stabilityRef.current;
        const curEnh = enhanceRef.current;

        if (isNewFrame) {
          lastFrameTime = v.currentTime;
          const stabVec = stab.update(v, curStab.mode, curStab.horizonLock, curStab.damping);
          renderer.render(v, {
            lut: activeLut,
            enabled: lutEnabled,
            intensity: lutIntensity / 100,
            mirror: shouldMirror,
            split: splitRef.current ? 0.5 : 0,
            enhance: curEnh,
            stability: stabVec,
            liveFx: liveFxRef.current,
            skipDuplicateVideoFrame: false,
          });

          if (now - lastTelemetryTs > 120) {
            lastTelemetryTs = now;
            setStabTelemetry({
              jitter: stabVec.jitterMagnitude,
              rollDeg: (stabVec.rollRad * 180) / Math.PI,
              cropPct: curStab.mode === "pro" ? 14 : curStab.mode === "standard" ? 7 : 0,
            });
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      stab.dispose();
      stabilizerRef.current = null;
      renderer?.dispose();
    };
  }, [activeLut, lutEnabled, lutIntensity, shouldMirror]);

  // Real-time Web Audio DSP Engine (AI Audio Enhance + 48/96/192 kHz)
  useEffect(() => {
    const audioTracks = camera.stream?.getAudioTracks() ?? [];
    if (!camera.stream || audioTracks.length === 0 || !includeAudio) {
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
      setMeter((m) => ({ ...m, inputLevel: 0, outputLevel: 0, inputDb: -60, outputDb: -60 }));
      return;
    }

    let engine: AudioEnhanceEngine | null = null;
    try {
      engine = new AudioEnhanceEngine(camera.stream, audioOpts.sampleRateTarget);
      engine.applyOptions(audioOpts);
      audioEngineRef.current = engine;
    } catch {
      return;
    }

    let raf = 0;
    let lastSample = 0;
    const poll = (now: number) => {
      if (engine && now - lastSample > 55) {
        lastSample = now;
        setMeter(engine.sampleMeter());
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);

    return () => {
      cancelAnimationFrame(raf);
      engine?.dispose();
      if (audioEngineRef.current === engine) {
        audioEngineRef.current = null;
      }
    };
    // Re-create AudioContext only when stream, mic toggle, or target sample rate changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.stream, includeAudio, audioOpts.sampleRateTarget]);

  // Update DSP filter parameters smoothly without rebuilding AudioContext
  useEffect(() => {
    audioEngineRef.current?.applyOptions(audioOpts);
  }, [audioOpts]);

  const applyVideoPreset = async (
    res: "720p" | "1080p" | "4k",
    fps: 24 | 30 | 60,
    audioSampleRate = audioOpts.sampleRateTarget
  ) => {
    setResolution(res);
    setTargetFps(fps);
    const dims = res === "4k" ? [3840, 2160] : res === "720p" ? [1280, 720] : [1920, 1080];
    await camera.startCamera({
      deviceId: camera.activeDeviceId ?? undefined,
      width: dims[0],
      height: dims[1],
      frameRate: fps,
      audio: includeAudio,
      audioSampleRate,
      rawAudioForDsp: audioOpts.enabled,
    });
    showNotice(`Requested ${res.toUpperCase()} · ${fps} fps · ${(audioSampleRate / 1000).toFixed(0)} kHz audio`);
  };

  const activateProStabilityPreset = async (target: "1080p" | "4k") => {
    setStability((s) => ({
      ...s,
      mode: "pro",
      targetResolution: target,
      horizonLock: true,
    }));
    stabilizerRef.current?.reset();
    await applyVideoPreset(target, targetFps);
    showNotice(`Pro Stability (${target.toUpperCase()}) active · 14% overscan EIS`);
  };

  const stopRecording = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRecording(false);
  }, []);

  const startRecording = async () => {
    if (!camera.stream) {
      await camera.startCamera({
        width: resolution === "4k" ? 3840 : resolution === "720p" ? 1280 : 1920,
        height: resolution === "4k" ? 2160 : resolution === "720p" ? 720 : 1080,
        frameRate: targetFps,
        audio: includeAudio,
        audioSampleRate: audioOpts.sampleRateTarget,
        rawAudioForDsp: audioOpts.enabled,
      });
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      showNotice("MediaRecorder API is not supported in this browser.");
      return;
    }

    const glCanvas = glCanvasRef.current;
    const useCanvasStream =
      bakePipeline && glCanvas && glCanvas.width > 0 && typeof glCanvas.captureStream === "function";

    const videoTracks = useCanvasStream
      ? glCanvas.captureStream(targetFps).getVideoTracks()
      : camera.stream.getVideoTracks();

    const sourceStream = new MediaStream(videoTracks);

    if (includeAudio) {
      const processedAudio =
        audioOpts.enabled && audioEngineRef.current
          ? audioEngineRef.current.processedStream.getAudioTracks()
          : camera.stream.getAudioTracks();
      processedAudio.forEach((t) => sourceStream.addTrack(t));
    }

    chunksRef.current = [];
    const mime = selectedCodec || supportedCodecs[0] || "";
    const options: MediaRecorderOptions = {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: videoBitrateMbps * 1_000_000,
      audioBitsPerSecond: audioOpts.bitrateTarget,
    };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(sourceStream, options);
    } catch {
      recorder = new MediaRecorder(sourceStream);
    }

    const startedAt = Date.now();
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = async () => {
      const actualMime = recorder.mimeType || mime || "video/webm";
      const blob = new Blob(chunksRef.current, { type: actualMime });
      const durationSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
      const thumb =
        glCanvas && glCanvas.width > 0
          ? createThumbnailDataUrl(glCanvas, 320)
          : videoRef.current
          ? createThumbnailDataUrl(videoRef.current, 320)
          : "";

      const tags = [
        `${durationSec.toFixed(1)}s`,
        stability.mode !== "off" ? `Stability: ${stability.mode.toUpperCase()}` : null,
        enhance.enabled && enhance.preset !== "off" ? `Enhance: ${enhance.preset}` : null,
        liveFx.mode !== "none" ? `FX: ${liveFx.mode}` : null,
        includeAudio
          ? `Audio ${(meter.actualSampleRate / 1000).toFixed(1)}kHz @ ${Math.round(audioOpts.bitrateTarget / 1000)}kbps`
          : "Silent",
      ]
        .filter(Boolean)
        .join(" · ");

      const item: GalleryItem = {
        id: `vid-${Date.now()}`,
        kind: "video",
        name: `ABHI_CINEMA_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`,
        mimeType: actualMime,
        width: camera.settings.width ?? glCanvas?.width ?? 0,
        height: camera.settings.height ?? glCanvas?.height ?? 0,
        sizeBytes: blob.size,
        createdAt: new Date().toISOString(),
        blob,
        thumbnailDataUrl: thumb,
        durationSec,
        favorite: false,
        edited: false,
        deviceLabel: camera.activeDeviceLabel,
        lutName: bakePipeline && lutEnabled && activeLut ? activeLut.name : undefined,
        sourceNote: tags,
      };
      await onSaveVideo(item);
      showNotice(`Saved cinema clip (${formatBytes(blob.size)}) to Gallery`);
      setElapsedSec(0);
    };

    recorderRef.current = recorder;
    recorder.start(250);
    setElapsedSec(0);
    setRecording(true);
    timerRef.current = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, []);

  const fmtTime = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

  const actualW = camera.settings.width ?? 0;
  const actualH = camera.settings.height ?? 0;
  const resTag = actualW >= 3800 ? "4K UHD" : actualW >= 1900 ? "1080p FHD" : actualW > 0 ? `${actualW}×${actualH}` : "—";

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row bg-[#030304]">
      <video ref={videoRef} playsInline muted className="hidden" />

      {/* Cinema Monitor Stage */}
      <div className="relative flex-1 min-h-[360px] flex flex-col bg-[#050506] p-3 sm:p-4 gap-3">
        {/* Top Cinema Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-zinc-300">
            <span className="text-white font-semibold">{resTag}</span>
            <span className="text-zinc-500">·</span>
            <span>{camera.settings.frameRate ? `${Math.round(camera.settings.frameRate)} fps` : `${targetFps} fps target`}</span>
            <span className="text-zinc-500">·</span>
            <span className={stability.mode !== "off" ? "text-[#00f0ff]" : "text-zinc-400"}>
              {stability.mode === "pro"
                ? `Pro Stability (${stability.targetResolution.toUpperCase()})`
                : stability.mode === "standard"
                ? "Standard EIS"
                : "Stabilizer Off"}
            </span>
            <span className="text-zinc-500">·</span>
            <span className={enhance.enabled && enhance.preset !== "off" ? "text-[#00f0ff]" : "text-zinc-400"}>
              {enhance.enabled && enhance.preset !== "off" ? `Enhance: ${enhance.preset}` : "Raw Video"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSplitCompare((v) => !v)}
              disabled={camera.status !== "active"}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                splitCompare
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                  : "border-white/12 text-zinc-300 hover:border-white/25"
              }`}
            >
              Split Compare
            </button>
            <button
              type="button"
              onClick={() => {
                const order: GridOverlayType[] = ["none", "thirds", "golden", "diagonal"];
                setGridGuide(order[(order.indexOf(gridGuide) + 1) % order.length]);
              }}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                gridGuide !== "none"
                  ? "border-white/25 bg-white/8 text-white"
                  : "border-white/10 text-zinc-400"
              }`}
            >
              <Grid3X3 className="h-3 w-3" />
              <span>
                {gridGuide === "thirds"
                  ? "3×3 Grid"
                  : gridGuide === "golden"
                  ? "Golden Ratio"
                  : gridGuide === "diagonal"
                  ? "Diagonals"
                  : "Grid Off"}
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                setFramingMask((m) => (m === "2.39:1" ? "1.85:1" : m === "1.85:1" ? "none" : "2.39:1"))
              }
              className={`px-2.5 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                framingMask !== "none"
                  ? "border-[#00f0ff]/60 bg-[#00f0ff]/10 text-[#00f0ff]"
                  : "border-white/10 text-zinc-400"
              }`}
            >
              {framingMask === "none" ? "Mask Off" : framingMask}
            </button>
          </div>
        </div>

        {/* Viewfinder Frame */}
        <div className="relative flex-1 flex items-center justify-center min-h-0">
          <div className="relative w-full max-w-5xl aspect-video max-h-full overflow-hidden rounded-lg border border-white/12 bg-[#0b0b0e]">
            <canvas
              ref={glCanvasRef}
              className={`w-full h-full object-cover ${camera.status === "active" ? "block" : "hidden"}`}
            />

            {/* Cinema Guides & Anamorphic Framing Masks */}
            {camera.status === "active" && (
              <>
                <ViewfinderGuidesOverlay
                  grid={gridGuide}
                  framingMask={framingMask}
                  maskOpacity={settings.framingMaskOpacity}
                  showCenterMark={showCenterMark}
                />
                {stability.mode !== "off" && (
                  <div className="pointer-events-none absolute top-3 left-3 bg-black/75 border border-white/10 px-2 py-1 rounded font-mono text-[10px] tabular-nums text-zinc-300">
                    EIS Crop {stabTelemetry.cropPct}% · Roll {stabTelemetry.rollDeg.toFixed(1)}°
                  </div>
                )}
              </>
            )}

            {/* Split wipe marker */}
            {camera.status === "active" && splitCompare && (
              <div className="pointer-events-none absolute inset-y-0 left-1/2 w-[1.5px] bg-[#00f0ff]">
                <span className="absolute top-3 -translate-x-[calc(100%+8px)] whitespace-nowrap text-[10px] font-mono bg-black/80 px-1.5 py-0.5 rounded text-zinc-200">
                  Original
                </span>
                <span className="absolute top-3 translate-x-2 whitespace-nowrap text-[10px] font-mono bg-black/80 px-1.5 py-0.5 rounded text-[#00f0ff]">
                  Enhanced
                </span>
              </div>
            )}

            {/* REC Indicator */}
            {camera.status === "active" && recording && (
              <div className="pointer-events-none absolute top-3 right-3 bg-red-600/95 px-2.5 py-1 rounded font-mono text-[11px] font-semibold tabular-nums text-white flex items-center gap-1.5">
                <Circle className="h-2.5 w-2.5 fill-white" />
                REC {fmtTime(elapsedSec)}
              </div>
            )}

            {/* Live Dual Audio Monitor inside viewfinder bottom-right */}
            {camera.status === "active" && includeAudio && (
              <div className="pointer-events-none absolute bottom-3 right-3 bg-black/75 border border-white/10 px-2.5 py-1.5 rounded space-y-1 min-w-[148px]">
                <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-300">
                  <span>{(meter.actualSampleRate / 1000).toFixed(1)} kHz</span>
                  <span>{Math.round(audioOpts.bitrateTarget / 1000)} kbps</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[9px] text-zinc-500 w-5">IN</span>
                  <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-zinc-400 transition-all duration-75"
                      style={{ width: `${Math.round(meter.inputLevel * 100)}%` }}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[9px] text-[#00f0ff] w-5">DSP</span>
                  <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-75 ${
                        meter.outputLevel > 0.88 ? "bg-red-500" : "bg-[#00f0ff]"
                      }`}
                      style={{ width: `${Math.round(meter.outputLevel * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Idle Screen */}
            {camera.status !== "active" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-[#0b0b0e]">
                <Video className="h-9 w-9 text-[#00f0ff] mb-4" />
                <h2 className="font-display text-2xl font-semibold text-white mb-2">
                  Pro Cinema Video & Audio Studio
                </h2>
                <p className="text-sm text-zinc-400 max-w-md mb-6">
                  Single-pass GPU live video enhance, 1080p & 4K Pro Stability EIS, and real-time Web Audio DSP up to 192 kHz / 510 kbps for 4K/8K workflows.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void camera.startCamera({
                      width: resolution === "4k" ? 3840 : 1920,
                      height: resolution === "4k" ? 2160 : 1080,
                      frameRate: targetFps,
                      audio: includeAudio,
                      audioSampleRate: audioOpts.sampleRateTarget,
                      rawAudioForDsp: audioOpts.enabled,
                    })
                  }
                  className="px-5 py-2.5 rounded-lg bg-[#00f0ff] hover:bg-[#5ff7ff] text-[#030304] font-semibold text-sm cursor-pointer"
                >
                  Enable Cinema Camera & Mic
                </button>
              </div>
            )}

            {notice && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 bg-black/85 border border-white/15 px-3 py-1.5 rounded text-xs text-zinc-100 whitespace-nowrap">
                {notice}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Professional 4-Tab Video Control Deck */}
      <aside className="w-full lg:w-[356px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 bg-[#0b0b0e] flex flex-col">
        {/* Record Transport Header */}
        <div className="p-4 border-b border-white/10 flex items-center justify-between gap-4">
          <div>
            <div className="font-mono text-xs tabular-nums text-white font-semibold">
              {recording ? `REC ${fmtTime(elapsedSec)}` : camera.status === "active" ? "STANDBY" : "OFFLINE"}
            </div>
            <div className="text-[11px] text-zinc-400 truncate max-w-[190px]">
              {camera.activeDeviceLabel}
            </div>
          </div>

          <button
            type="button"
            onClick={recording ? stopRecording : startRecording}
            aria-label={recording ? "Stop recording" : "Start recording"}
            className="h-14 w-14 rounded-full border-[3px] border-white p-1.5 transition-transform active:scale-95 cursor-pointer shrink-0"
          >
            {recording ? (
              <span className="flex h-full w-full items-center justify-center rounded-full bg-red-600/20">
                <Square className="h-5 w-5 fill-red-500 text-red-500" />
              </span>
            ) : (
              <span className="block h-full w-full rounded-full bg-red-500 hover:bg-red-400 transition-colors" />
            )}
          </button>
        </div>

        {/* Deck Section Tabs */}
        <div className="grid grid-cols-4 border-b border-white/10 bg-[#0d0d10] p-1 gap-1">
          {(
            [
              { id: "capture", label: "Capture", icon: Sliders },
              { id: "enhance", label: "Enhance", icon: Sparkles },
              { id: "stability", label: "Stability", icon: Compass },
              { id: "audio", label: "Audio", icon: AudioWaveform },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = deckTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setDeckTab(t.id)}
                className={`py-2 px-1 rounded text-[11px] font-medium flex flex-col items-center gap-1 cursor-pointer transition-colors ${
                  active
                    ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto studio-scroll p-4 space-y-5">
          {deckTab === "capture" && (
            <>
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-300 font-medium">Resolution target</span>
                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                    Actual: {actualW || "—"}×{actualH || "—"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-md">
                  {(["720p", "1080p", "4k"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      disabled={recording}
                      onClick={() => void applyVideoPreset(r, targetFps)}
                      className={`py-2 rounded text-xs font-mono cursor-pointer disabled:opacity-40 ${
                        resolution === r ? "bg-[#00f0ff] text-[#09090b] font-semibold" : "text-zinc-300"
                      }`}
                    >
                      {r.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-md">
                  {([24, 30, 60] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={recording}
                      onClick={() => void applyVideoPreset(resolution, f)}
                      className={`py-1.5 rounded text-xs font-mono cursor-pointer disabled:opacity-40 ${
                        targetFps === f ? "bg-white text-[#09090b] font-semibold" : "text-zinc-300"
                      }`}
                    >
                      {f} fps
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-white/8 pt-4">
                <span className="block text-xs font-medium text-zinc-300">Video encoding bitrate</span>
                <div className="grid grid-cols-4 gap-1 bg-[#141418] p-1 rounded-md">
                  {([8, 16, 35, 60] as const).map((mbps) => (
                    <button
                      key={mbps}
                      type="button"
                      disabled={recording}
                      onClick={() => setVideoBitrateMbps(mbps)}
                      className={`py-1.5 rounded text-[11px] font-mono cursor-pointer disabled:opacity-40 ${
                        videoBitrateMbps === mbps
                          ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {mbps}M
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-white/8 pt-4">
                <label className="block text-xs font-medium text-zinc-300">Container & codec</label>
                {supportedCodecs.length > 0 ? (
                  <select
                    value={selectedCodec}
                    disabled={recording}
                    onChange={(e) => setSelectedCodec(e.target.value)}
                    className="w-full rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs font-mono text-zinc-100"
                  >
                    {supportedCodecs.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-xs text-red-400">No MediaRecorder video MIME types supported.</p>
                )}
              </div>

              <div className="space-y-2 border-t border-white/8 pt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-300">Viewfinder guides & framing mask</span>
                  <button
                    type="button"
                    onClick={() => setShowCenterMark((v) => !v)}
                    className={`font-mono text-[11px] cursor-pointer ${
                      showCenterMark ? "text-[#00f0ff]" : "text-zinc-500"
                    }`}
                  >
                    Crosshair {showCenterMark ? "ON" : "OFF"}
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
                      onClick={() => setGridGuide(id)}
                      className={`py-1 rounded text-[11px] font-mono cursor-pointer ${
                        gridGuide === id
                          ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                          : "text-zinc-300"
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
                          ? "bg-white text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between text-xs text-zinc-200 border-t border-white/8 pt-4 cursor-pointer">
                <span>Bake LUT, Enhance & EIS into recording</span>
                <input
                  type="checkbox"
                  checked={bakePipeline}
                  disabled={recording}
                  onChange={(e) => setBakePipeline(e.target.checked)}
                  className="accent-[#00f0ff] h-4 w-4"
                />
              </label>

              {storageInfo && storageInfo.quota > 0 && (
                <div className="text-[11px] text-zinc-400 flex justify-between font-mono tabular-nums border-t border-white/8 pt-3">
                  <span>Free storage</span>
                  <span>{formatBytes(storageInfo.quota - storageInfo.usage)}</span>
                </div>
              )}
            </>
          )}

          {deckTab === "enhance" && (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-semibold text-white">Live Video Enhance</div>
                  <div className="text-[11px] text-zinc-400">Single-pass GPU shader DSP</div>
                </div>
                <button
                  type="button"
                  onClick={() => setEnhance((e) => ({ ...e, enabled: !e.enabled }))}
                  className={`px-3 py-1.5 rounded text-xs font-mono font-semibold cursor-pointer ${
                    enhance.enabled
                      ? "bg-[#00f0ff] text-[#09090b]"
                      : "border border-white/15 text-zinc-300"
                  }`}
                >
                  {enhance.enabled ? "ACTIVE" : "OFF"}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["natural", "Natural"],
                    ["lowlight", "Low-Light Boost"],
                    ["cinema", "Cinema Crisp"],
                    ["off", "Bypass"],
                  ] as Array<[VideoEnhancePreset, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() =>
                      setEnhance({
                        enabled: id !== "off",
                        preset: id,
                        ...ENHANCE_PRESETS[id],
                      })
                    }
                    className={`py-2 px-3 rounded border text-xs font-medium cursor-pointer text-left ${
                      enhance.preset === id && (id === "off" ? !enhance.enabled : enhance.enabled)
                        ? "border-[#00f0ff] bg-[#00f0ff]/12 text-[#00f0ff]"
                        : "border-white/10 bg-[#141418] text-zinc-300 hover:border-white/25"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="space-y-3 border-t border-white/8 pt-4">
                {[
                  { key: "detail", label: "Micro-Contrast & Detail" },
                  { key: "shadowLift", label: "Dynamic Shadow Lift" },
                  { key: "denoise", label: "Low-Light Denoise" },
                  { key: "vibrance", label: "Skin-Safe Vibrance" },
                ].map((s) => {
                  const k = s.key as "detail" | "shadowLift" | "denoise" | "vibrance";
                  return (
                    <div key={s.key} className="space-y-0.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-zinc-300">{s.label}</span>
                        <span className="font-mono tabular-nums text-zinc-400">{enhance[k]}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={enhance[k]}
                        onChange={(e) =>
                          setEnhance((prev) => ({
                            ...prev,
                            enabled: true,
                            [k]: Number(e.target.value),
                          }))
                        }
                        className="cam-slider"
                      />
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-300">B&W & Subtle Neon Shader</span>
                  <span className="font-mono text-[10px] text-[#00f0ff] tabular-nums">
                    {liveFx.mode === "none" ? "OFF" : `${liveFx.intensity}%`}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1 bg-[#141418] p-1 rounded-md border border-white/8">
                  {(
                    [
                      ["none", "Color"],
                      ["bw_classic", "B&W"],
                      ["bw_noir", "Noir"],
                      ["neon_edge", "Neon"],
                      ["cyber_noir", "B&W+Neon"],
                    ] as Array<[LiveFxMode, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setLiveFx((prev) => ({ ...prev, mode: id }))}
                      className={`py-1.5 rounded text-[10px] font-mono cursor-pointer ${
                        liveFx.mode === id
                          ? "bg-white text-[#030304] font-semibold"
                          : "text-zinc-300 hover:text-white"
                      }`}
                    >
                      {label}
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
            </>
          )}

          {deckTab === "stability" && (
            <>
              <div className="space-y-2">
                <div className="text-sm font-semibold text-white">Pro Stability Mode</div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Real-time GPU optical shake compensation with overscan cropping so borders never show. Choose 1080p or 4K stability preset:
                </p>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={recording}
                    onClick={() => void activateProStabilityPreset("1080p")}
                    className={`py-2.5 px-3 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-40 ${
                      stability.mode === "pro" && stability.targetResolution === "1080p"
                        ? "border-[#00f0ff] bg-[#00f0ff] text-[#09090b]"
                        : "border-white/15 bg-[#141418] text-zinc-100 hover:border-[#00f0ff]"
                    }`}
                  >
                    1080p Pro Stable
                  </button>
                  <button
                    type="button"
                    disabled={recording}
                    onClick={() => void activateProStabilityPreset("4k")}
                    className={`py-2.5 px-3 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-40 ${
                      stability.mode === "pro" && stability.targetResolution === "4k"
                        ? "border-[#00f0ff] bg-[#00f0ff] text-[#09090b]"
                        : "border-white/15 bg-[#141418] text-zinc-100 hover:border-[#00f0ff]"
                    }`}
                  >
                    4K Pro Stable
                  </button>
                </div>
              </div>

              <div className="space-y-2 border-t border-white/8 pt-4">
                <span className="block text-xs font-medium text-zinc-300">Stabilizer intensity</span>
                <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-md">
                  {(
                    [
                      ["off", "Off"],
                      ["standard", "Standard 7%"],
                      ["pro", "Pro 14%"],
                    ] as Array<[StabilityMode, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setStability((s) => ({ ...s, mode: id }));
                        stabilizerRef.current?.reset();
                      }}
                      className={`py-1.5 rounded text-[11px] font-medium cursor-pointer ${
                        stability.mode === id
                          ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between text-xs text-zinc-200 cursor-pointer">
                <span>Gyroscope Horizon Lock (±8°)</span>
                <input
                  type="checkbox"
                  checked={stability.horizonLock}
                  onChange={(e) => setStability((s) => ({ ...s, horizonLock: e.target.checked }))}
                  className="accent-[#00f0ff] h-4 w-4"
                />
              </label>

              <div className="space-y-0.5">
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-300">Smoothness damping</span>
                  <span className="font-mono tabular-nums text-zinc-400">
                    {Math.round(stability.damping * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.3}
                  max={0.92}
                  step={0.02}
                  value={stability.damping}
                  onChange={(e) => setStability((s) => ({ ...s, damping: Number(e.target.value) }))}
                  className="cam-slider"
                />
              </div>

              <div className="rounded border border-white/10 bg-[#141418] p-3 space-y-2 text-xs">
                <div className="flex justify-between font-mono tabular-nums">
                  <span className="text-zinc-400">Live shake compensation</span>
                  <span className="text-[#00f0ff]">{Math.round(stabTelemetry.jitter * 100)}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-[#00f0ff] transition-all duration-100"
                    style={{ width: `${Math.round(stabTelemetry.jitter * 100)}%` }}
                  />
                </div>
                <div className="text-[11px] text-zinc-500">
                  Note: If your hardware webcam caps at 1080p, requesting 4K runs at the sensor’s maximum supported resolution.
                </div>
              </div>
            </>
          )}

          {deckTab === "audio" && (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-semibold text-white">AI Audio Enhance DSP</div>
                  <div className="text-[11px] text-zinc-400">Real-time Web Audio filter & dynamics</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={recording}
                    onClick={() => {
                      const next = !includeAudio;
                      setIncludeAudio(next);
                      if (camera.status === "active") {
                        void camera.startCamera({
                          deviceId: camera.activeDeviceId ?? undefined,
                          width: resolution === "4k" ? 3840 : resolution === "720p" ? 1280 : 1920,
                          height: resolution === "4k" ? 2160 : resolution === "720p" ? 720 : 1080,
                          frameRate: targetFps,
                          audio: next,
                          audioSampleRate: audioOpts.sampleRateTarget,
                          rawAudioForDsp: audioOpts.enabled,
                        });
                      }
                    }}
                    className="p-2 rounded border border-white/15 text-zinc-200 hover:border-[#00f0ff] cursor-pointer disabled:opacity-40"
                    aria-label="Toggle microphone"
                  >
                    {includeAudio ? <Mic className="h-4 w-4 text-[#00f0ff]" /> : <MicOff className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioOpts((a) => ({ ...a, enabled: !a.enabled }))}
                    className={`px-3 py-1.5 rounded text-xs font-mono font-semibold cursor-pointer ${
                      audioOpts.enabled
                        ? "bg-[#00f0ff] text-[#09090b]"
                        : "border border-white/15 text-zinc-300"
                    }`}
                  >
                    {audioOpts.enabled ? "DSP ON" : "RAW"}
                  </button>
                </div>
              </div>

              {/* Profiles */}
              <div className="grid grid-cols-2 gap-1.5">
                {(Object.keys(AUDIO_PROFILES) as AudioEnhanceProfile[]).map((pKey) => {
                  const p = AUDIO_PROFILES[pKey];
                  const active = audioOpts.profile === pKey && (pKey === "off" ? !audioOpts.enabled : audioOpts.enabled);
                  return (
                    <button
                      key={pKey}
                      type="button"
                      onClick={() =>
                        setAudioOpts((prev) => ({
                          ...prev,
                          enabled: pKey !== "off",
                          profile: pKey,
                          clarity: p.clarity,
                          noiseCut: p.noiseCut,
                          compression: p.compression,
                          gainDb: p.gainDb,
                        }))
                      }
                      className={`py-2 px-2.5 rounded border text-xs text-left cursor-pointer ${
                        active
                          ? "border-[#00f0ff] bg-[#00f0ff]/12 text-[#00f0ff] font-medium"
                          : "border-white/10 bg-[#141418] text-zinc-300 hover:border-white/25"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              {/* 4K/8K Studio Audio Sample Rate & Bitrate */}
              <div className="space-y-2 border-t border-white/8 pt-4">
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-300">Sample rate (4K / 8K master)</span>
                  <span className="font-mono text-[11px] text-[#00f0ff] tabular-nums">
                    {(meter.actualSampleRate / 1000).toFixed(1)} kHz live
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-[#141418] p-1 rounded-md">
                  {([48000, 96000, 192000] as AudioSampleRateTarget[]).map((sr) => (
                    <button
                      key={sr}
                      type="button"
                      disabled={recording}
                      onClick={() => {
                        setAudioOpts((a) => ({ ...a, sampleRateTarget: sr }));
                        if (camera.status === "active" && includeAudio) {
                          void applyVideoPreset(resolution, targetFps, sr);
                        }
                      }}
                      className={`py-1.5 rounded text-[11px] font-mono cursor-pointer disabled:opacity-40 ${
                        audioOpts.sampleRateTarget === sr
                          ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {sr / 1000} kHz
                    </button>
                  ))}
                </div>

                <span className="block text-xs font-medium text-zinc-300 pt-1">
                  4K / 8K audio encoding bitrate
                </span>
                <div className="grid grid-cols-4 gap-1 bg-[#141418] p-1 rounded-md">
                  {([128000, 256000, 320000, 510000] as AudioBitrateTarget[]).map((br) => (
                    <button
                      key={br}
                      type="button"
                      disabled={recording}
                      onClick={() => setAudioOpts((a) => ({ ...a, bitrateTarget: br }))}
                      className={`py-1.5 rounded text-[11px] font-mono cursor-pointer disabled:opacity-40 ${
                        audioOpts.bitrateTarget === br
                          ? "bg-white text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {br / 1000}k
                    </button>
                  ))}
                </div>
              </div>

              {/* DSP Sliders */}
              <div className="space-y-3 border-t border-white/8 pt-4">
                {[
                  { key: "clarity", label: "Voice & Air Clarity", min: 0, max: 100, suffix: "%" },
                  { key: "noiseCut", label: "Rumble & Wind Cut", min: 0, max: 100, suffix: "%" },
                  { key: "compression", label: "Studio Dynamics Leveling", min: 0, max: 100, suffix: "%" },
                  { key: "gainDb", label: "Output Gain", min: -6, max: 12, suffix: " dB" },
                ].map((ctrl) => {
                  const k = ctrl.key as "clarity" | "noiseCut" | "compression" | "gainDb";
                  return (
                    <div key={ctrl.key} className="space-y-0.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-zinc-300">{ctrl.label}</span>
                        <span className="font-mono tabular-nums text-zinc-400">
                          {audioOpts[k]}
                          {ctrl.suffix}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={ctrl.min}
                        max={ctrl.max}
                        step={k === "gainDb" ? 0.5 : 1}
                        value={audioOpts[k]}
                        onChange={(e) =>
                          setAudioOpts((a) => ({ ...a, enabled: true, [k]: Number(e.target.value) }))
                        }
                        className="cam-slider"
                      />
                    </div>
                  );
                })}
              </div>

              {/* Live dBFS Telemetry */}
              <div className="rounded border border-white/10 bg-[#141418] p-3 space-y-2 text-[11px] font-mono tabular-nums">
                <div className="flex justify-between text-zinc-400">
                  <span>Mic Input</span>
                  <span>{meter.inputDb.toFixed(1)} dBFS</span>
                </div>
                <div className="flex justify-between text-[#00f0ff]">
                  <span>Enhanced Output</span>
                  <span>{meter.outputDb.toFixed(1)} dBFS</span>
                </div>
                <p className="font-sans text-[11px] text-zinc-500 pt-1">
                  Browser OS/DAC negotiates final PCM sample rate ({(meter.actualSampleRate / 1000).toFixed(1)} kHz active).
                </p>
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
