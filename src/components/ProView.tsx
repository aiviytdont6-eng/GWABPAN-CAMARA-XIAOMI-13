import { useRef, useState } from "react";
import { AlertTriangle, Layers, Moon, SlidersHorizontal, Upload, Zap } from "lucide-react";
import type { GalleryItem } from "../types/camera";
import type { CameraStreamState } from "../camera/useCameraStream";
import { stackFramesAverage } from "../imaging/colorGradingPipeline";
import { blobToImageElement, canvasToBlob, createThumbnailDataUrl } from "../camera/mediaHelpers";

interface ProViewProps {
  camera: CameraStreamState;
  onSavePhoto: (item: GalleryItem) => Promise<void>;
}

interface ControlSpec {
  key:
    | "exposureCompensation"
    | "iso"
    | "exposureTime"
    | "focusDistance"
    | "colorTemperature"
    | "brightness"
    | "contrast"
    | "saturation"
    | "sharpness"
    | "zoom";
  label: string;
  unit?: string;
  note: string;
}

const PRO_CONTROLS: ControlSpec[] = [
  { key: "iso", label: "ISO sensitivity", note: "Sensor gain control when exposed by hardware & browser." },
  { key: "exposureTime", label: "Shutter / exposure time", note: "Manual exposure time (browser units vary by driver)." },
  { key: "exposureCompensation", label: "Exposure compensation", unit: "EV", note: "Adjusts auto-exposure target brightness." },
  { key: "focusDistance", label: "Manual focus distance", note: "Requires manual focusMode support." },
  { key: "colorTemperature", label: "White balance temp", unit: "K", note: "Requires manual whiteBalanceMode support." },
  { key: "zoom", label: "Optical / hardware zoom", unit: "×", note: "Exposed by multi-lens mobile or PTZ cameras." },
  { key: "brightness", label: "Sensor brightness", note: "Hardware ISP brightness adjustment." },
  { key: "contrast", label: "Sensor contrast", note: "Hardware ISP contrast adjustment." },
  { key: "saturation", label: "Sensor saturation", note: "Hardware ISP color saturation." },
  { key: "sharpness", label: "Sensor sharpness", note: "Hardware ISP edge sharpening." },
];

export function ProView({ camera, onSavePhoto }: ProViewProps) {
  const [section, setSection] = useState<"manual" | "action" | "astro">("manual");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Astro multi-frame stacker state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [stackFiles, setStackFiles] = useState<File[]>([]);
  const [stackMode, setStackMode] = useState<"mean" | "sigma" | "lighten">("sigma");
  const [stacking, setStacking] = useState(false);
  const [stackedPreview, setStackedPreview] = useState<{
    canvas: HTMLCanvasElement;
    url: string;
    frameCount: number;
  } | null>(null);

  const handleApply = async (key: string, value: unknown) => {
    const ok = await camera.applyConstraint({ [key]: value });
    setStatusMsg(ok ? `Applied ${key}` : `Hardware rejected ${key} constraint`);
    setTimeout(() => setStatusMsg(null), 2200);
  };

  const runAstroStack = async () => {
    if (stackFiles.length < 2) return;
    setStacking(true);
    setStatusMsg("Aligning & stacking frames locally…");
    try {
      const imgs: HTMLImageElement[] = [];
      for (const f of stackFiles.slice(0, 12)) {
        imgs.push(await blobToImageElement(f));
      }
      const stacked = await stackFramesAverage(imgs, stackMode);
      setStackedPreview({
        canvas: stacked,
        url: stacked.toDataURL("image/jpeg", 0.9),
        frameCount: imgs.length,
      });
      setStatusMsg(`Stacked ${imgs.length} frames (${stackMode} blend).`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Stacking failed.");
    } finally {
      setStacking(false);
    }
  };

  const saveStackedFrame = async () => {
    if (!stackedPreview) return;
    const blob = await canvasToBlob(stackedPreview.canvas, "image/png", 1);
    const item: GalleryItem = {
      id: `stk-${Date.now()}`,
      kind: "stacked",
      name: `ABHI_STACK_${stackedPreview.frameCount}F_${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
      mimeType: "image/png",
      width: stackedPreview.canvas.width,
      height: stackedPreview.canvas.height,
      sizeBytes: blob.size,
      createdAt: new Date().toISOString(),
      blob,
      thumbnailDataUrl: createThumbnailDataUrl(stackedPreview.canvas, 320),
      favorite: false,
      edited: false,
      sourceNote: `${stackedPreview.frameCount}-frame ${stackMode} stack (authentic pixel merge, no AI sky replacement)`,
      settingsSnapshot: { frameCount: stackedPreview.frameCount },
    };
    await onSavePhoto(item);
    setStatusMsg("Stacked photo saved to Gallery.");
  };

  const caps = camera.capabilities;
  const sets = camera.settings;

  const supportedCount = PRO_CONTROLS.filter((c) => Boolean(caps[c.key])).length;

  return (
    <div className="flex-1 overflow-y-auto studio-scroll bg-[#030304] px-4 sm:px-8 py-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              Pro Camera & Astro
            </h1>
            <p className="text-sm text-zinc-400 mt-1">
              Truthful hardware-queried controls · {camera.status === "active" ? `${supportedCount} of ${PRO_CONTROLS.length} manual keys exposed` : "Start the camera to query live track capabilities"}
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#141418] self-start">
            {[
              { id: "manual", label: "Manual", icon: SlidersHorizontal },
              { id: "action", label: "Action", icon: Zap },
              { id: "astro", label: "Astro & Stack", icon: Moon },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSection(t.id as "manual" | "action" | "astro")}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                    section === t.id
                      ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        {statusMsg && (
          <div className="rounded-md border border-[#00f0ff]/40 bg-[#00f0ff]/10 px-4 py-2 text-xs text-[#00f0ff]">
            {statusMsg}
          </div>
        )}

        {section === "manual" && (
          <div className="space-y-6">
            {camera.status !== "active" && (
              <div className="rounded-lg border border-white/10 bg-[#121216] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-white">Camera inactive</h2>
                  <p className="text-sm text-zinc-400 mt-1">
                    Browsers only report real MediaTrackCapabilities (ISO, shutter, focus, WB) while a video track is active.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void camera.startCamera()}
                  className="px-4 py-2.5 rounded-lg bg-[#00f0ff] text-[#09090b] text-sm font-semibold cursor-pointer whitespace-nowrap"
                >
                  Enable Camera
                </button>
              </div>
            )}

            {/* Mode switches */}
            {camera.status === "active" && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  { label: "Exposure mode", key: "exposureMode", options: caps.exposureMode, current: sets.exposureMode },
                  { label: "Autofocus mode", key: "focusMode", options: caps.focusMode, current: sets.focusMode },
                  { label: "White balance mode", key: "whiteBalanceMode", options: caps.whiteBalanceMode, current: sets.whiteBalanceMode },
                ].map((m) => (
                  <div key={m.key} className="rounded-lg border border-white/10 bg-[#121216] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-zinc-300">{m.label}</span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {m.options?.length ? m.current ?? "auto" : "Unsupported"}
                      </span>
                    </div>
                    {m.options && m.options.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {m.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => void handleApply(m.key, opt)}
                            className={`px-2.5 py-1 rounded text-xs font-mono border cursor-pointer ${
                              m.current === opt
                                ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                                : "border-white/10 text-zinc-300 hover:border-white/25"
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-500">Driver does not expose selectable modes.</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Numeric sliders */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {PRO_CONTROLS.map((ctrl) => {
                const range = caps[ctrl.key];
                const curVal = sets[ctrl.key];
                return (
                  <div
                    key={ctrl.key}
                    className={`rounded-lg border p-4 space-y-2 ${
                      range
                        ? "border-white/12 bg-[#121216]"
                        : "border-white/6 bg-[#0e0e11] opacity-75"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-zinc-100">{ctrl.label}</span>
                      <span className="font-mono text-xs tabular-nums text-zinc-300">
                        {range
                          ? `${typeof curVal === "number" ? curVal.toFixed(ctrl.key === "exposureCompensation" ? 2 : 1) : "—"}${ctrl.unit ?? ""}`
                          : "Unavailable"}
                      </span>
                    </div>
                    {range ? (
                      <>
                        <input
                          type="range"
                          min={range.min}
                          max={range.max}
                          step={range.step || Math.max(0.01, (range.max - range.min) / 100)}
                          value={typeof curVal === "number" ? curVal : range.min}
                          onChange={(e) => void handleApply(ctrl.key, Number(e.target.value))}
                          className="cam-slider"
                        />
                        <div className="flex justify-between font-mono text-[10px] tabular-nums text-zinc-500">
                          <span>{range.min}</span>
                          <span>{range.max}</span>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-zinc-500">
                        Not exposed by this browser/camera. {ctrl.note}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="rounded-lg border border-white/10 bg-[#121216] p-4 text-xs text-zinc-400 space-y-1">
              <div className="font-medium text-zinc-200">RAW / DNG Still Capture</div>
              <p>
                Browser web apps cannot capture uncompressed sensor RAW/DNG files. True DNG capture requires native Android Camera2 RAW_SENSOR output on supported hardware.
              </p>
            </div>
          </div>
        )}

        {section === "action" && (
          <div className="space-y-5">
            <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-3">
              <h2 className="font-display text-lg font-semibold text-white">Fast Shutter / Sports Mode</h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Web cameras only allow shutter-speed presets when <code className="font-mono text-zinc-200">exposureTime</code> is exposed in <code className="font-mono text-zinc-200">MediaTrackCapabilities</code>. Use Burst mode (1 / 3 / 5 frames) in the Camera tab to capture rapid sequences and keep the sharpest frame via Laplacian edge-variance scoring.
              </p>
              {caps.exposureTime ? (
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  {[250, 500, 1000, 2000].map((denom) => (
                    <button
                      key={denom}
                      type="button"
                      onClick={async () => {
                        await handleApply("exposureMode", "manual");
                        await handleApply("exposureTime", Math.max(caps.exposureTime!.min, Math.min(caps.exposureTime!.max, 10000 / denom)));
                      }}
                      className="px-3 py-1.5 rounded border border-white/15 text-xs font-mono text-zinc-100 hover:border-[#00f0ff] cursor-pointer"
                    >
                      1/{denom}s
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-start gap-2.5 text-xs text-amber-300/90 pt-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    Current camera does not expose manual exposure time. Zero shutter lag cannot be guaranteed in browsers due to video-pipeline capture latency.
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {section === "astro" && (
          <div className="space-y-6">
            <div className="rounded-lg border border-amber-400/25 bg-[#141310] p-5 space-y-2">
              <div className="flex items-center gap-2 text-[#00f0ff] text-sm font-semibold">
                <AlertTriangle className="h-4 w-4" />
                Realistic Astrophotography Limitations
              </div>
              <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                Small smartphone/laptop sensors, fixed apertures, browser exposure limits, and light pollution prevent detailed deep-sky galaxy capture on most devices. This tool never generates fake stars or fabricated moon craters. Use authentic multi-frame stacking below to reduce random sensor noise.
              </p>
              <div className="grid sm:grid-cols-2 gap-3 pt-2 text-xs text-zinc-400">
                <div>
                  <span className="text-zinc-200 font-medium">Moon starting point:</span> Tripod, lowest ISO available, spot/manual exposure underexposed to protect bright surface highlights, 3–10s self-timer.
                </div>
                <div>
                  <span className="text-zinc-200 font-medium">Night sky / Milky Way:</span> Dark-sky site, sturdy tripod, widest lens, infinity focus where exposed, multiple identical frames for sigma-clip stacking.
                </div>
              </div>
            </div>

            {/* Real Multi-Frame Stacker */}
            <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
                    <Layers className="h-4 w-4 text-[#00f0ff]" />
                    Multi-Frame Astro & Noise-Reduction Stacker
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Upload 2 to 12 tripod-aligned frames to merge locally in your browser.
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    if (list.length) setStackFiles(list.slice(0, 12));
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-lg border border-white/15 text-xs font-medium text-zinc-100 hover:border-[#00f0ff] flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Select Frames ({stackFiles.length})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1 p-1 rounded-md bg-[#18181d]">
                  {(
                    [
                      { id: "sigma", label: "Sigma-Clip (Reject satellites/noise)" },
                      { id: "mean", label: "Mean Average" },
                      { id: "lighten", label: "Lighten (Star Trails)" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setStackMode(m.id)}
                      className={`px-3 py-1.5 rounded text-xs cursor-pointer ${
                        stackMode === m.id
                          ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                          : "text-zinc-300 hover:text-white"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={stackFiles.length < 2 || stacking}
                  onClick={() => void runAstroStack()}
                  className="px-4 py-2 rounded-lg bg-[#00f0ff] text-[#09090b] text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  {stacking ? "Stacking…" : "Stack Frames"}
                </button>
              </div>

              {stackedPreview && (
                <div className="space-y-3 pt-2 border-t border-white/10">
                  <img
                    src={stackedPreview.url}
                    alt="Stacked astro output"
                    className="w-full max-h-[420px] object-contain rounded-lg border border-white/10 bg-black"
                  />
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span className="font-mono tabular-nums">
                      {stackedPreview.canvas.width}×{stackedPreview.canvas.height} · {stackedPreview.frameCount} frames merged
                    </span>
                    <button
                      type="button"
                      onClick={() => void saveStackedFrame()}
                      className="px-4 py-2 rounded-lg bg-white text-[#09090b] font-semibold cursor-pointer"
                    >
                      Save PNG to Gallery
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
