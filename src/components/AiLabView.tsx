import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ShieldCheck, Sparkles, Upload } from "lucide-react";
import type {
  AppSettings,
  CritiqueAiResponse,
  GalleryItem,
  GradingState,
  LookAiResponse,
  SavedPreset,
  SceneAiResponse,
} from "../types/camera";
import { blobToBase64 } from "../camera/mediaHelpers";
import { createDefaultGradingState } from "../imaging/colorGradingPipeline";

interface AiLabViewProps {
  sourceItem: GalleryItem | null;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onApplyLookInEditor: (grading: GradingState) => void;
  onSavePreset: (preset: SavedPreset) => void;
}

type AiMode = "scene" | "look" | "critique";

export function AiLabView({
  sourceItem,
  settings,
  onUpdateSettings,
  onApplyLookInEditor,
  onSavePreset,
}: AiLabViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [mode, setMode] = useState<AiMode>("scene");
  const [selectedBlob, setSelectedBlob] = useState<Blob | null>(null);
  const [selectedLabel, setSelectedLabel] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sceneRes, setSceneRes] = useState<SceneAiResponse | null>(null);
  const [lookRes, setLookRes] = useState<LookAiResponse | null>(null);
  const [critiqueRes, setCritiqueRes] = useState<CritiqueAiResponse | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { aiConfigured?: boolean }) => setAiConfigured(Boolean(d.aiConfigured)))
      .catch(() => setAiConfigured(false));
  }, []);

  useEffect(() => {
    if (!sourceItem) return;
    setSelectedBlob(sourceItem.blob);
    setSelectedLabel(sourceItem.name);
    setSceneRes(null);
    setLookRes(null);
    setCritiqueRes(null);
    setError(null);
  }, [sourceItem]);

  useEffect(() => {
    if (!selectedBlob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedBlob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedBlob]);

  const handleAnalyze = async () => {
    if (!selectedBlob) return;
    if (!settings.cloudAiConsentGiven) {
      setError("Please confirm the opt-in privacy consent checkbox before sending a single image for cloud analysis.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { base64, mimeType } = await blobToBase64(selectedBlob, 1280);
      const res = await fetch("/api/ai/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: base64, mimeType, mode, notes }),
      });
      const payload = (await res.json()) as {
        error?: string;
        result?: SceneAiResponse | LookAiResponse | CritiqueAiResponse;
      };
      if (!res.ok || !payload.result) {
        throw new Error(payload.error || "Cloud analysis request failed.");
      }
      if (mode === "scene") setSceneRes(payload.result as SceneAiResponse);
      if (mode === "look") setLookRes(payload.result as LookAiResponse);
      if (mode === "critique") setCritiqueRes(payload.result as CritiqueAiResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setLoading(false);
    }
  };

  const applyLookToEditor = (res: LookAiResponse) => {
    const g = createDefaultGradingState();
    const a = res.adjustments;
    g.exposure = Number(Math.max(-1.5, Math.min(1.5, a.exposure)).toFixed(2));
    g.contrast = Math.round(a.contrast);
    g.highlights = Math.round(a.highlights);
    g.shadows = Math.round(a.shadows);
    g.whites = Math.round(a.whites);
    g.blacks = Math.round(a.blacks);
    g.temperature = Math.round(a.temperature);
    g.tint = Math.round(a.tint);
    g.saturation = Math.round(a.saturation);
    g.vibrance = Math.round(a.vibrance);
    g.grain = Math.round(a.grain);
    g.vignette = Math.round(a.vignette);
    g.splitShadowHue = Math.round(a.splitShadowHue);
    g.splitShadowSat = Math.round(a.splitShadowSat);
    g.splitHighlightHue = Math.round(a.splitHighlightHue);
    g.splitHighlightSat = Math.round(a.splitHighlightSat);
    onSavePreset({
      id: `ai-pre-${Date.now()}`,
      name: res.lookName || "AI Look Preset",
      createdAt: new Date().toISOString(),
      source: "ai",
      grading: g,
    });
    onApplyLookInEditor(g);
  };

  return (
    <div className="flex-1 overflow-y-auto studio-scroll bg-[#030304] px-4 sm:px-8 py-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              AI Lab
            </h1>
            <p className="text-sm text-zinc-400 mt-1">
              Opt-in single-frame analysis. Live camera frames are never uploaded automatically.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#141418] self-start">
            {(
              [
                ["scene", "Scene Advisor"],
                ["look", "Color Look Recipe"],
                ["critique", "Photo Critique"],
              ] as Array<[AiMode, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                  mode === id
                    ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Privacy & Consent Notice */}
        <div className="rounded-lg border border-white/12 bg-[#121216] p-4 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-[#00f0ff] shrink-0 mt-0.5" />
            <div className="text-xs text-zinc-300 leading-relaxed space-y-1">
              <p className="font-medium text-white">Privacy & Cloud Processing Notice</p>
              <p>
                Only the single image you explicitly submit is sent to the server-side Gemini endpoint (<code className="font-mono text-zinc-200">store: false</code>). Live preview, histogram, focus peaking, `.cube` LUTs, and Reference Color Match remain 100% local on your device.
              </p>
            </div>
          </div>
          <label className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer pl-8">
            <input
              type="checkbox"
              checked={settings.cloudAiConsentGiven}
              onChange={(e) => onUpdateSettings({ cloudAiConsentGiven: e.target.checked })}
              className="accent-[#00f0ff] h-4 w-4"
            />
            I consent to sending the selected image for on-demand analysis.
          </label>
          {aiConfigured === false && (
            <div className="flex items-start gap-2 pl-8 text-xs text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Server reports <code className="font-mono">GEMINI_API_KEY</code> is not configured in Secrets. On-device Reference Color Match in LUT Studio works offline without it.
              </span>
            </div>
          )}
        </div>

        {/* Image selector + trigger */}
        <div className="grid md:grid-cols-[300px_1fr] gap-6 items-start">
          <div className="rounded-lg border border-white/10 bg-[#121216] p-4 space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setSelectedBlob(f);
                setSelectedLabel(f.name);
                setSceneRes(null);
                setLookRes(null);
                setCritiqueRes(null);
                setError(null);
                e.target.value = "";
              }}
            />
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Selected for AI analysis"
                className="w-full aspect-[4/3] object-cover rounded-md border border-white/10 bg-black"
              />
            ) : (
              <div className="w-full aspect-[4/3] rounded-md border border-dashed border-white/15 flex flex-col items-center justify-center text-zinc-500 text-xs p-4 text-center">
                No image selected. Upload a photo or send one from Gallery.
              </div>
            )}
            {selectedLabel && (
              <div className="text-xs text-zinc-400 truncate">{selectedLabel}</div>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-2 rounded-lg border border-white/15 hover:border-[#00f0ff] text-xs font-medium text-zinc-100 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" /> Choose Photo
            </button>
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-400">
                Optional shooting note or intent
              </label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="e.g., Aiming for a warm moody evening portrait, handheld…"
                className="w-full rounded-lg border border-white/12 bg-[#121216] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-[#00f0ff] focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={!selectedBlob || loading || !settings.cloudAiConsentGiven}
              onClick={() => void handleAnalyze()}
              className="px-5 py-2.5 rounded-lg bg-[#00f0ff] hover:bg-[#5ff7ff] text-[#09090b] text-sm font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-40"
            >
              <Sparkles className="h-4 w-4" />
              {loading
                ? "Analyzing image…"
                : mode === "scene"
                ? "Run Scene Analysis"
                : mode === "look"
                ? "Extract Color Look Recipe"
                : "Run Photo Critique"}
            </button>

            {error && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3.5 text-xs text-red-300">
                {error}
              </div>
            )}

            {/* Structured Scene Output */}
            {mode === "scene" && sceneRes && (
              <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-4 text-sm">
                <div className="border-b border-white/10 pb-3">
                  <div className="text-xs text-zinc-400">Detected scene (assistive heuristic)</div>
                  <div className="font-display text-2xl font-semibold text-[#00f0ff]">
                    {sceneRes.scene}
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">{sceneRes.confidenceNote}</p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-zinc-200 mb-1">Lighting</h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">{sceneRes.lighting}</p>
                </div>
                <div className="grid sm:grid-cols-2 gap-3 text-xs border-y border-white/10 py-3">
                  <div>
                    <span className="text-zinc-500 block">Shutter guidance</span>
                    <span className="text-zinc-200">{sceneRes.cameraSuggestions.shutterAdvice}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">ISO guidance</span>
                    <span className="text-zinc-200">{sceneRes.cameraSuggestions.isoAdvice}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">Suggested EV bias</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {sceneRes.cameraSuggestions.exposureCompEV >= 0 ? "+" : ""}
                      {sceneRes.cameraSuggestions.exposureCompEV.toFixed(1)} EV
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">Framing note</span>
                    <span className="text-zinc-200">{sceneRes.cameraSuggestions.framingAdvice}</span>
                  </div>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-zinc-200 mb-1.5">Composition hints</h3>
                  <ul className="space-y-1 text-xs text-zinc-400 list-disc pl-4">
                    {sceneRes.compositionHints.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                </div>
                {sceneRes.warnings.length > 0 && (
                  <div className="text-xs text-amber-300 space-y-1">
                    {sceneRes.warnings.map((w, i) => (
                      <p key={i}>• {w}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Structured Color Look Recipe */}
            {mode === "look" && lookRes && (
              <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-4 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
                  <div>
                    <div className="font-display text-xl font-semibold text-[#00f0ff]">
                      {lookRes.lookName}
                    </div>
                    <p className="text-zinc-400 mt-0.5">{lookRes.moodSummary}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => applyLookToEditor(lookRes)}
                    className="px-4 py-2 rounded-lg bg-[#00f0ff] text-[#09090b] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Save & Apply in Editor
                  </button>
                </div>
                <p className="text-zinc-300 leading-relaxed">{lookRes.paletteNotes}</p>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-3 font-mono tabular-nums border-y border-white/10 py-3">
                  <div><span className="text-zinc-500 block">Exp</span>{lookRes.adjustments.exposure} EV</div>
                  <div><span className="text-zinc-500 block">Contrast</span>{lookRes.adjustments.contrast}</div>
                  <div><span className="text-zinc-500 block">Highlights</span>{lookRes.adjustments.highlights}</div>
                  <div><span className="text-zinc-500 block">Shadows</span>{lookRes.adjustments.shadows}</div>
                  <div><span className="text-zinc-500 block">Temp</span>{lookRes.adjustments.temperature}</div>
                  <div><span className="text-zinc-500 block">Tint</span>{lookRes.adjustments.tint}</div>
                  <div><span className="text-zinc-500 block">Sat</span>{lookRes.adjustments.saturation}</div>
                  <div><span className="text-zinc-500 block">Vib</span>{lookRes.adjustments.vibrance}</div>
                </div>
                <p className="text-zinc-400">
                  <span className="text-zinc-200 font-medium">Skin-tone protection:</span> {lookRes.skinToneProtectionAdvice}
                </p>
                <p className="text-zinc-500">{lookRes.caveat}</p>
              </div>
            )}

            {/* Structured Photo Critique */}
            {mode === "critique" && critiqueRes && (
              <div className="rounded-lg border border-white/10 bg-[#121216] p-5 space-y-3 text-xs">
                <p className="text-sm text-zinc-100 leading-relaxed">{critiqueRes.summary}</p>
                <div className="grid sm:grid-cols-2 gap-3 border-y border-white/10 py-3 text-zinc-400">
                  <div><span className="text-zinc-200 font-medium block mb-0.5">Sharpness & Focus</span>{critiqueRes.sharpnessFocus}</div>
                  <div><span className="text-zinc-200 font-medium block mb-0.5">Exposure & Range</span>{critiqueRes.exposureDynamicRange}</div>
                  <div><span className="text-zinc-200 font-medium block mb-0.5">Color Balance</span>{critiqueRes.colorBalance}</div>
                  <div><span className="text-zinc-200 font-medium block mb-0.5">Framing</span>{critiqueRes.framingNotes}</div>
                </div>
                <div>
                  <h3 className="text-zinc-200 font-medium mb-1">Suggested next steps</h3>
                  <ul className="space-y-1 text-zinc-400 list-disc pl-4">
                    {critiqueRes.nextSteps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
