import { useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import type {
  AiQualityPreset,
  AppSettings,
  FramingMaskType,
  GridOverlayType,
} from "../types/camera";
import type { CameraStreamState } from "../camera/useCameraStream";
import { probeWebGlCapabilities } from "../imaging/webglLutRenderer";
import { formatBytes } from "../camera/mediaHelpers";

interface SettingsViewProps {
  camera: CameraStreamState;
  settings: AppSettings;
  galleryCount: number;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onClearGallery: () => Promise<void>;
}

export function SettingsView({
  camera,
  settings,
  galleryCount,
  onUpdateSettings,
  onClearGallery,
}: SettingsViewProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const webgl = useMemo(() => probeWebGlCapabilities(), []);

  useEffect(() => {
    if (navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((e) => setStorage({ usage: e.usage ?? 0, quota: e.quota ?? 0 }))
        .catch(() => {});
    }
  }, [galleryCount]);

  const supportsOrientation = typeof window !== "undefined" && "DeviceOrientationEvent" in window;
  const supportsMediaRecorder = typeof MediaRecorder !== "undefined";
  const caps = camera.capabilities;

  const matrixRows: Array<{ feature: string; status: "Supported" | "Limited" | "Unsupported"; detail: string }> = [
    {
      feature: "Live Camera Preview & Photo Capture",
      status:
        typeof navigator !== "undefined" &&
        navigator.mediaDevices &&
        "getUserMedia" in navigator.mediaDevices
          ? "Supported"
          : "Unsupported",
      detail: "Browser MediaDevices API (camera permission required).",
    },
    {
      feature: "WebGL 3D LUT Real-Time Pipeline",
      status: webgl.webglSupported ? "Supported" : "Unsupported",
      detail: webgl.webglSupported
        ? `Active GPU: ${webgl.renderer} · Max tex ${webgl.maxTextureSize}px`
        : "WebGL context unavailable; falls back to 2D canvas.",
    },
    {
      feature: "Video Recording (MediaRecorder)",
      status: supportsMediaRecorder ? "Supported" : "Unsupported",
      detail: supportsMediaRecorder ? "Saves WebM/MP4 clips directly to IndexedDB." : "MediaRecorder unavailable.",
    },
    {
      feature: "Hardware Zoom / Torch",
      status:
        camera.status !== "active"
          ? "Limited"
          : caps.zoom || caps.torch
          ? "Supported"
          : "Unsupported",
      detail:
        camera.status !== "active"
          ? "Start camera to inspect active lens capabilities."
          : `Zoom: ${caps.zoom ? `${caps.zoom.min}–${caps.zoom.max}×` : "No"} · Torch: ${caps.torch ? "Yes" : "No"}`,
    },
    {
      feature: "Manual ISO / Shutter / Focus Distance",
      status:
        camera.status !== "active"
          ? "Limited"
          : caps.iso || caps.exposureTime || caps.focusDistance
          ? "Supported"
          : "Unsupported",
      detail:
        camera.status !== "active"
          ? "Start camera to inspect active lens capabilities."
          : `ISO: ${caps.iso ? "Yes" : "No"} · Shutter: ${caps.exposureTime ? "Yes" : "No"} · Focus: ${caps.focusDistance ? "Yes" : "No"}`,
    },
    {
      feature: "RAW / DNG Sensor Capture",
      status: "Unsupported",
      detail: "Requires native Android Camera2 RAW_SENSOR API; unavailable to web browsers.",
    },
    {
      feature: "True Sensor LOG Video Profile",
      status: "Unsupported",
      detail: "Unavailable in WebRTC; use Flat Look Preview LUT for flat-look grading workflow.",
    },
    {
      feature: "Horizon Level Sensor",
      status: supportsOrientation ? "Limited" : "Unsupported",
      detail: supportsOrientation
        ? "Available on mobile devices exposing DeviceOrientationEvent."
        : "Not exposed on this desktop browser.",
    },
    {
      feature: "ML Kit Face / Object Tracking",
      status: "Limited",
      detail: "Native ML Kit is Android-only; browser Camera provides a local luminance motion-box tracker.",
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto studio-scroll bg-[#030304] px-4 sm:px-8 py-6">
      <div className="mx-auto max-w-5xl space-y-8">
        <div className="border-b border-white/10 pb-5">
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
            Settings & Hardware Capabilities
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Runtime inspection of real browser and device camera support — no fabricated capabilities.
          </p>
        </div>

        {/* Camera & App Preferences */}
        <section className="grid md:grid-cols-2 gap-5">
          <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Camera Defaults</h2>

            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Default grid overlay</label>
              <select
                value={settings.defaultGrid}
                onChange={(e) => onUpdateSettings({ defaultGrid: e.target.value as GridOverlayType })}
                className="w-full rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="none">None</option>
                <option value="thirds">3×3 Grid (Rule of Thirds)</option>
                <option value="golden">Golden Ratio (Phi + Spiral)</option>
                <option value="diagonal">Diagonals</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Default aspect framing mask</label>
              <select
                value={settings.defaultFramingMask}
                onChange={(e) =>
                  onUpdateSettings({ defaultFramingMask: e.target.value as FramingMaskType })
                }
                className="w-full rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="none">None (Full Frame)</option>
                <option value="2.39:1">Anamorphic 2.39:1 Scope</option>
                <option value="1.85:1">Cinema 1.85:1 Flat</option>
                <option value="16:9">16:9 Widescreen</option>
                <option value="4:3">4:3 Classic</option>
                <option value="1:1">1:1 Square</option>
              </select>
            </div>

            <div className="space-y-0.5">
              <div className="flex justify-between text-xs text-zinc-400">
                <span>Framing mask bar dimming</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {Math.round(settings.framingMaskOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.25}
                max={0.95}
                step={0.05}
                value={settings.framingMaskOpacity}
                onChange={(e) =>
                  onUpdateSettings({ framingMaskOpacity: Number(e.target.value) })
                }
                className="cam-slider"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Analysis performance budget</label>
              <select
                value={settings.aiQuality}
                onChange={(e) => onUpdateSettings({ aiQuality: e.target.value as AiQualityPreset })}
                className="w-full rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="battery">Battery Saver (Low overlay refresh)</option>
                <option value="balanced">Balanced (Default)</option>
                <option value="high">High Performance (Fastest histogram/peaking)</option>
              </select>
            </div>

            <div className="space-y-2.5 pt-1 text-xs text-zinc-200">
              <label className="flex items-center justify-between cursor-pointer">
                <span>Mirror front camera preview & capture</span>
                <input
                  type="checkbox"
                  checked={settings.mirrorFrontCamera}
                  onChange={(e) => onUpdateSettings({ mirrorFrontCamera: e.target.checked })}
                  className="accent-[#00f0ff] h-4 w-4"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Show live histogram by default</span>
                <input
                  type="checkbox"
                  checked={settings.showHistogram}
                  onChange={(e) => onUpdateSettings({ showHistogram: e.target.checked })}
                  className="accent-[#00f0ff] h-4 w-4"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Show horizon sensor when available</span>
                <input
                  type="checkbox"
                  checked={settings.showHorizon}
                  onChange={(e) => onUpdateSettings({ showHorizon: e.target.checked })}
                  className="accent-[#00f0ff] h-4 w-4"
                />
              </label>
            </div>
          </div>

          <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Capture & Storage</h2>

            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Default still capture format</label>
              <select
                value={settings.defaultExportFormat}
                onChange={(e) =>
                  onUpdateSettings({
                    defaultExportFormat: e.target.value as "image/jpeg" | "image/png" | "image/webp",
                  })
                }
                className="w-full rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="image/jpeg">JPEG</option>
                <option value="image/png">PNG (Lossless)</option>
                <option value="image/webp">WebP</option>
              </select>
            </div>

            <div className="space-y-0.5">
              <div className="flex justify-between text-xs text-zinc-400">
                <span>Default capture quality</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {Math.round(settings.defaultExportQuality * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.6}
                max={1}
                step={0.02}
                value={settings.defaultExportQuality}
                onChange={(e) => onUpdateSettings({ defaultExportQuality: Number(e.target.value) })}
                className="cam-slider"
              />
            </div>

            <div className="border-t border-white/10 pt-3 text-xs text-zinc-400 space-y-1.5">
              <div className="flex justify-between font-mono tabular-nums">
                <span>Saved gallery items</span>
                <span className="text-zinc-200">{galleryCount}</span>
              </div>
              {storage && (
                <div className="flex justify-between font-mono tabular-nums">
                  <span>IndexedDB usage</span>
                  <span className="text-zinc-200">
                    {formatBytes(storage.usage)} / {formatBytes(storage.quota)}
                  </span>
                </div>
              )}
              <div className="pt-2">
                {confirmClear ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await onClearGallery();
                        setConfirmClear(false);
                      }}
                      className="flex-1 py-2 rounded bg-red-600 text-white font-semibold cursor-pointer"
                    >
                      Confirm Clear All
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="px-3 py-2 rounded border border-white/15 text-zinc-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={galleryCount === 0}
                    onClick={() => setConfirmClear(true)}
                    className="w-full py-2 rounded border border-white/12 text-red-400 hover:bg-red-500/10 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Clear Local Gallery
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Runtime Capability Matrix */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-xl font-semibold text-white">
              Device & Browser Capability Report
            </h2>
            <span className="text-xs text-zinc-400">
              Detected cameras: <strong className="font-mono text-zinc-200">{camera.devices.length}</strong>
            </span>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#121216]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-zinc-400">
                  <th className="px-4 py-3 font-medium">Capability</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {matrixRows.map((row) => (
                  <tr key={row.feature}>
                    <td className="px-4 py-3 text-zinc-100 font-medium whitespace-nowrap">
                      {row.feature}
                    </td>
                    <td
                      className={`px-4 py-3 font-mono whitespace-nowrap ${
                        row.status === "Supported"
                          ? "text-emerald-400"
                          : row.status === "Limited"
                          ? "text-amber-300"
                          : "text-zinc-500"
                      }`}
                    >
                      {row.status}
                    </td>
                    <td className="px-4 py-3 text-zinc-400">{row.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
