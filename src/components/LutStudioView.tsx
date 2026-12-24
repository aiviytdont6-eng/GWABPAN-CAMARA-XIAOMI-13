import { useEffect, useRef, useState } from "react";
import { Download, Heart, Palette, Trash2, Upload } from "lucide-react";
import type {
  CubeLut,
  GalleryItem,
  GradingState,
  ReferenceAnalysisResult,
  SavedPreset,
} from "../types/camera";
import { parseCubeLut, serializeCubeLutToFileText } from "../imaging/lutParser";
import { createCalibrationChartCanvas } from "../imaging/colorGradingPipeline";
import { WebGlLutRenderer } from "../imaging/webglLutRenderer";
import {
  analyzeReferenceImage,
  buildLutFromReferenceAnalysis,
} from "../ai/referenceColorAnalyzer";
import { blobToImageElement, downloadBlob } from "../camera/mediaHelpers";

interface LutStudioViewProps {
  luts: CubeLut[];
  activeLutId: string | null;
  lutIntensity: number;
  presets: SavedPreset[];
  referenceItem: GalleryItem | null;
  onSelectLut: (id: string | null) => void;
  onLutIntensityChange: (val: number) => void;
  onAddLut: (lut: CubeLut) => void;
  onToggleFavoriteLut: (id: string) => void;
  onDeleteLut: (id: string) => void;
  onSavePreset: (preset: SavedPreset) => void;
  onImportPresets: (presets: SavedPreset[]) => void;
  onApplyGradingInEditor: (grading: GradingState) => void;
}

export function LutStudioView({
  luts,
  activeLutId,
  lutIntensity,
  presets,
  referenceItem,
  onSelectLut,
  onLutIntensityChange,
  onAddLut,
  onToggleFavoriteLut,
  onDeleteLut,
  onSavePreset,
  onImportPresets,
  onApplyGradingInEditor,
}: LutStudioViewProps) {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cubeInputRef = useRef<HTMLInputElement | null>(null);
  const refInputRef = useRef<HTMLInputElement | null>(null);
  const sampleInputRef = useRef<HTMLInputElement | null>(null);
  const packInputRef = useRef<HTMLInputElement | null>(null);

  const [sampleCanvas, setSampleCanvas] = useState<HTMLCanvasElement>(() =>
    createCalibrationChartCanvas(1200, 800)
  );
  const [splitPos, setSplitPos] = useState(50);
  const [parseMessage, setParseMessage] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  // Reference Color Match state
  const [refImgUrl, setRefImgUrl] = useState<string | null>(null);
  const [refImgEl, setRefImgEl] = useState<HTMLImageElement | null>(null);
  const [skinProtect, setSkinProtect] = useState(60);
  const [matchStrength, setMatchStrength] = useState(85);
  const [refName, setRefName] = useState("Matched Look");
  const [analysis, setAnalysis] = useState<ReferenceAnalysisResult | null>(null);

  const activeLut = luts.find((l) => l.id === activeLutId) ?? luts[1] ?? luts[0] ?? null;

  useEffect(() => {
    const glCanvas = glCanvasRef.current;
    if (!glCanvas || !activeLut) return;
    let renderer: WebGlLutRenderer | null = null;
    try {
      renderer = new WebGlLutRenderer(glCanvas);
      renderer.render(sampleCanvas, {
        lut: activeLut,
        enabled: true,
        intensity: lutIntensity / 100,
        mirror: false,
        split: splitPos / 100,
      });
    } catch {
      // Fallback 2D draw if WebGL unavailable
      const ctx = glCanvas.getContext("2d");
      if (ctx) {
        glCanvas.width = sampleCanvas.width;
        glCanvas.height = sampleCanvas.height;
        ctx.drawImage(sampleCanvas, 0, 0);
      }
    }
    return () => renderer?.dispose();
  }, [activeLut, lutIntensity, sampleCanvas, splitPos]);

  useEffect(() => {
    if (!referenceItem) return;
    let cancelled = false;
    const url = URL.createObjectURL(referenceItem.blob);
    blobToImageElement(referenceItem.blob)
      .then((img) => {
        if (cancelled) return;
        setRefImgUrl(url);
        setRefImgEl(img);
        setRefName(`${referenceItem.name.slice(0, 20)} Look`);
        setAnalysis(analyzeReferenceImage(img, skinProtect / 100));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referenceItem]);

  useEffect(() => {
    if (!refImgEl) return;
    setAnalysis(analyzeReferenceImage(refImgEl, skinProtect / 100));
  }, [refImgEl, skinProtect]);

  const handleCubeUpload = async (file: File) => {
    const text = await file.text();
    const res = parseCubeLut(text, file.name);
    if (!res.lut) {
      setParseMessage({ kind: "err", text: res.errors.join(" ") });
      return;
    }
    onAddLut(res.lut);
    onSelectLut(res.lut.id);
    setParseMessage({
      kind: res.warnings.length ? "warn" : "ok",
      text: `Loaded "${res.lut.name}" (${res.lut.size}³)${res.warnings.length ? ` · ${res.warnings[0]}` : ""}`,
    });
  };

  const handleExportPresetPack = () => {
    const blob = new Blob([JSON.stringify({ version: 1, presets }, null, 2)], {
      type: "application/json",
    });
    downloadBlob(blob, "abhi_camera_preset_pack.json");
  };

  const handleImportPresetPack = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as { presets?: SavedPreset[] };
      if (!Array.isArray(parsed.presets)) throw new Error("Missing presets array.");
      onImportPresets(parsed.presets);
      setParseMessage({ kind: "ok", text: `Imported ${parsed.presets.length} presets.` });
    } catch (err) {
      setParseMessage({
        kind: "err",
        text: err instanceof Error ? err.message : "Invalid preset pack JSON.",
      });
    }
  };

  return (
    <div className="flex-1 overflow-y-auto studio-scroll bg-[#030304] px-4 sm:px-8 py-6">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              LUT Studio & Reference Match
            </h1>
            <p className="text-sm text-zinc-400 mt-1">
              Import and validate <code className="font-mono text-zinc-300">.cube</code> 3D LUTs, preview live on WebGL, or extract looks locally from a reference image.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              ref={cubeInputRef}
              type="file"
              accept=".cube,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleCubeUpload(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => cubeInputRef.current?.click()}
              className="px-4 py-2 rounded-lg bg-[#00f0ff] hover:bg-[#5ff7ff] text-[#09090b] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" /> Import .cube LUT
            </button>
            <input
              ref={packInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportPresetPack(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => packInputRef.current?.click()}
              className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-zinc-200 hover:border-[#00f0ff] cursor-pointer"
            >
              Import Pack
            </button>
            <button
              type="button"
              onClick={handleExportPresetPack}
              disabled={presets.length === 0}
              className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-zinc-200 hover:border-[#00f0ff] disabled:opacity-40 cursor-pointer"
            >
              Export Pack
            </button>
          </div>
        </div>

        {parseMessage && (
          <div
            className={`rounded-md border px-4 py-2 text-xs ${
              parseMessage.kind === "err"
                ? "border-red-500/40 bg-red-500/10 text-red-300"
                : parseMessage.kind === "warn"
                ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            {parseMessage.text}
          </div>
        )}

        {/* WebGL Live Preview + Library */}
        <div className="grid lg:grid-cols-[1fr_340px] gap-6 items-start">
          <div className="space-y-3">
            <div className="relative rounded-lg border border-white/10 bg-[#0b0b0e] overflow-hidden">
              <canvas ref={glCanvasRef} className="block w-full h-auto" />
              <div
                className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-[#00f0ff]"
                style={{ left: `${splitPos}%` }}
              />
              <span className="pointer-events-none absolute top-3 left-3 bg-black/75 px-2 py-0.5 rounded font-mono text-[10px] text-zinc-200">
                Original
              </span>
              <span className="pointer-events-none absolute top-3 right-3 bg-black/75 px-2 py-0.5 rounded font-mono text-[10px] text-[#00f0ff]">
                {activeLut?.name ?? "None"} · {lutIntensity}%
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-zinc-400">
              <div className="flex items-center gap-3 flex-1 min-w-[200px]">
                <span className="whitespace-nowrap">Before / After</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={splitPos}
                  onChange={(e) => setSplitPos(Number(e.target.value))}
                  className="cam-slider flex-1"
                />
              </div>
              <div className="flex items-center gap-3 flex-1 min-w-[200px]">
                <span className="whitespace-nowrap">Intensity</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={lutIntensity}
                  onChange={(e) => onLutIntensityChange(Number(e.target.value))}
                  className="cam-slider flex-1"
                />
              </div>
              <input
                ref={sampleInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const img = await blobToImageElement(f);
                  const c = document.createElement("canvas");
                  const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight, 1));
                  c.width = Math.round(img.naturalWidth * scale);
                  c.height = Math.round(img.naturalHeight * scale);
                  c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
                  setSampleCanvas(c);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => sampleInputRef.current?.click()}
                className="px-3 py-1.5 rounded border border-white/15 text-zinc-200 hover:border-[#00f0ff] cursor-pointer whitespace-nowrap"
              >
                Test Own Photo
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-white/10 bg-[#121216] p-4 space-y-3 max-h-[540px] overflow-y-auto studio-scroll">
            <h2 className="text-sm font-semibold text-white">3D LUT Library ({luts.length})</h2>
            <div className="space-y-2">
              {luts.map((lut) => {
                const selected = activeLut?.id === lut.id;
                return (
                  <div
                    key={lut.id}
                    className={`rounded-md border p-3 transition-colors ${
                      selected ? "border-[#00f0ff] bg-[#00f0ff]/8" : "border-white/10 bg-[#141418]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectLut(lut.id)}
                        className="text-left flex-1 cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-zinc-100">{lut.name}</div>
                        <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                          {lut.size}³ · {lut.builtin ? "Built-in" : "Imported / Custom"}
                        </div>
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onToggleFavoriteLut(lut.id)}
                          aria-label="Favorite LUT"
                          className="p-1 text-zinc-400 hover:text-[#00f0ff] cursor-pointer"
                        >
                          <Heart className={`h-3.5 w-3.5 ${lut.favorite ? "fill-[#00f0ff] text-[#00f0ff]" : ""}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const txt = serializeCubeLutToFileText(lut);
                            downloadBlob(new Blob([txt], { type: "text/plain" }), `${lut.name.replace(/\s+/g, "_")}.cube`);
                          }}
                          aria-label="Export .cube"
                          className="p-1 text-zinc-400 hover:text-white cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        {!lut.builtin && (
                          <button
                            type="button"
                            onClick={() => onDeleteLut(lut.id)}
                            aria-label="Delete custom LUT"
                            className="p-1 text-zinc-400 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {lut.description && (
                      <p className="text-[11px] text-zinc-400 mt-1.5 leading-snug">{lut.description}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Local On-Device Reference Image Color Match */}
        <section className="border-t border-white/10 pt-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-white flex items-center gap-2">
                <Palette className="h-5 w-5 text-[#00f0ff]" />
                On-Device Reference Color Match
              </h2>
              <p className="text-sm text-zinc-400 mt-1">
                Extracts palette, tonal distribution, white balance, and shadow/highlight hues locally in your browser. Zero upload required.
              </p>
            </div>
            <input
              ref={refInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const url = URL.createObjectURL(f);
                const img = await blobToImageElement(f);
                setRefImgUrl(url);
                setRefImgEl(img);
                setRefName(`${f.name.replace(/\.[^.]+$/, "").slice(0, 20)} Look`);
                setAnalysis(analyzeReferenceImage(img, skinProtect / 100));
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => refInputRef.current?.click()}
              className="px-4 py-2 rounded-lg border border-white/15 hover:border-[#00f0ff] text-xs font-medium text-zinc-100 flex items-center gap-2 cursor-pointer self-start"
            >
              <Upload className="h-3.5 w-3.5" /> Choose Reference Image
            </button>
          </div>

          {analysis && refImgUrl ? (
            <div className="grid md:grid-cols-[280px_1fr] gap-6 rounded-xl border border-white/10 bg-[#121216] p-5">
              <div className="space-y-3">
                <img
                  src={refImgUrl}
                  alt="Reference look source"
                  className="w-full rounded-lg border border-white/10 object-cover max-h-64"
                />
                <div className="grid grid-cols-6 gap-1">
                  {analysis.palette.map((sw, i) => (
                    <div key={i} className="space-y-1 text-center">
                      <div
                        className="h-8 rounded border border-white/10"
                        style={{ backgroundColor: sw.hex }}
                        title={`${sw.hex} (${Math.round(sw.weight * 100)}%)`}
                      />
                      <span className="block font-mono text-[9px] text-zinc-500">
                        {sw.hex.slice(1, 5)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 font-mono text-xs tabular-nums border-b border-white/10 pb-4">
                  <div>
                    <div className="text-zinc-500">Shadows</div>
                    <div className="text-zinc-100 text-sm mt-0.5">{Math.round(analysis.shadowLuma * 100)}%</div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Midtones</div>
                    <div className="text-zinc-100 text-sm mt-0.5">{Math.round(analysis.midtoneLuma * 100)}%</div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Highlights</div>
                    <div className="text-zinc-100 text-sm mt-0.5">{Math.round(analysis.highlightLuma * 100)}%</div>
                  </div>
                  <div>
                    <div className="text-zinc-500">Skin-tone risk</div>
                    <div className="text-zinc-100 text-sm mt-0.5 capitalize">{analysis.skinToneRisk}</div>
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-zinc-300">
                      <span>Match strength</span>
                      <span className="font-mono tabular-nums">{matchStrength}%</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={130}
                      value={matchStrength}
                      onChange={(e) => setMatchStrength(Number(e.target.value))}
                      className="cam-slider"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-zinc-300">
                      <span>Skin-tone protection</span>
                      <span className="font-mono tabular-nums">{skinProtect}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={skinProtect}
                      onChange={(e) => setSkinProtect(Number(e.target.value))}
                      className="cam-slider"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <input
                    type="text"
                    value={refName}
                    onChange={(e) => setRefName(e.target.value)}
                    className="rounded border border-white/12 bg-[#141418] px-3 py-2 text-xs text-zinc-100 min-w-[180px]"
                    placeholder="Look name"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const lut = buildLutFromReferenceAnalysis(
                        refName.trim() || "Matched Look",
                        analysis,
                        matchStrength / 100
                      );
                      onAddLut(lut);
                      onSelectLut(lut.id);
                      setParseMessage({ kind: "ok", text: `Generated 3D LUT "${lut.name}" and loaded it live.` });
                    }}
                    className="px-4 py-2 rounded-lg bg-[#00f0ff] text-[#09090b] text-xs font-semibold cursor-pointer"
                  >
                    Generate 3D LUT
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const g = structuredClone(analysis.suggestedGrading);
                      const m = matchStrength / 100;
                      g.exposure = Number((g.exposure * m).toFixed(2));
                      g.contrast = Math.round(g.contrast * m);
                      g.temperature = Math.round(g.temperature * m);
                      g.tint = Math.round(g.tint * m);
                      g.saturation = Math.round(g.saturation * m);
                      onSavePreset({
                        id: `refpre-${Date.now()}`,
                        name: refName.trim() || "Matched Look",
                        createdAt: new Date().toISOString(),
                        source: "reference",
                        grading: g,
                      });
                      onApplyGradingInEditor(g);
                    }}
                    className="px-4 py-2 rounded-lg border border-white/15 text-xs text-zinc-100 hover:border-[#00f0ff] cursor-pointer"
                  >
                    Save & Apply in Editor
                  </button>
                </div>

                <p className="text-[11px] text-zinc-500">
                  Lighting, camera sensors, and subject matter differ across scenes — treat matched grades as a starting point and refine manually if needed.
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-[#0b0b0e] px-6 py-10 text-center text-sm text-zinc-400">
              Select a reference photo from disk or open any Gallery shot and click “Match Color Look in LUT Studio”.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
