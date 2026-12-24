import { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FlipHorizontal,
  FlipVertical,
  Grid,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import type {
  CubeLut,
  GalleryItem,
  GradingState,
  MaskAdjustment,
  SavedPreset,
} from "../types/camera";
import {
  applyGradingToCanvas,
  computeHistogram,
  createCalibrationChartCanvas,
  createDefaultGradingState,
  renderTransformedCanvas,
  type HistogramData,
} from "../imaging/colorGradingPipeline";
import {
  blobToImageElement,
  canvasToBlob,
  createThumbnailDataUrl,
  downloadBlob,
} from "../camera/mediaHelpers";
import { HistogramCanvas } from "./HistogramCanvas";
import { CurveEditor } from "./CurveEditor";
import { ColorWheelControl } from "./ColorWheelControl";

interface EditorViewProps {
  sourceItem: GalleryItem | null;
  sourceFile: File | null;
  externalGrading: GradingState | null;
  onClearExternalGrading: () => void;
  luts: CubeLut[];
  presets: SavedPreset[];
  onSavePreset: (preset: SavedPreset) => void;
  onSaveCopyToGallery: (item: GalleryItem) => Promise<void>;
}

type EditorTab = "light" | "color" | "curves" | "wheels" | "lut" | "masks" | "transform" | "detail";

export function EditorView({
  sourceItem,
  sourceFile,
  externalGrading,
  onClearExternalGrading,
  luts,
  presets,
  onSavePreset,
  onSaveCopyToGallery,
}: EditorViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>("24-Patch ColorChecker");
  const [origDims, setOrigDims] = useState<{ w: number; h: number }>({ w: 1200, h: 800 });

  const [history, setHistory] = useState<GradingState[]>([createDefaultGradingState()]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [draft, setDraft] = useState<GradingState>(createDefaultGradingState());
  const [tab, setTab] = useState<EditorTab>("light");
  const [curveChannel, setCurveChannel] = useState<"master" | "r" | "g" | "b">("master");
  const [compareSplit, setCompareSplit] = useState(false);
  const [splitPos, setSplitPos] = useState(50);
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");
  const [exportFormat, setExportFormat] = useState<"image/jpeg" | "image/png" | "image/webp">("image/jpeg");
  const [exportQuality, setExportQuality] = useState(0.92);
  const [exportMaxEdge, setExportMaxEdge] = useState<number>(0); // 0 = source native size

  const beforeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const loadCanvasFromImage = (img: HTMLImageElement | HTMLCanvasElement, label: string) => {
    const w = img instanceof HTMLImageElement ? img.naturalWidth || img.width : img.width;
    const h = img instanceof HTMLImageElement ? img.naturalHeight || img.height : img.height;
    const full = document.createElement("canvas");
    full.width = w;
    full.height = h;
    full.getContext("2d")?.drawImage(img, 0, 0, w, h);
    setSourceCanvas(full);
    setSourceLabel(label);
    setOrigDims({ w, h });
  };

  // Load initial chart if nothing selected
  useEffect(() => {
    if (!sourceItem && !sourceFile && !sourceCanvas) {
      loadCanvasFromImage(createCalibrationChartCanvas(1200, 800), "24-Patch ColorChecker");
    }
  }, [sourceCanvas, sourceFile, sourceItem]);

  useEffect(() => {
    if (!sourceItem) return;
    let cancelled = false;
    blobToImageElement(sourceItem.blob)
      .then((img) => {
        if (cancelled) return;
        loadCanvasFromImage(img, sourceItem.name);
        const init = sourceItem.gradingState ? structuredClone(sourceItem.gradingState) : createDefaultGradingState();
        setDraft(init);
        setHistory([init]);
        setHistoryIdx(0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sourceItem]);

  useEffect(() => {
    if (!sourceFile) return;
    let cancelled = false;
    blobToImageElement(sourceFile)
      .then((img) => {
        if (cancelled) return;
        loadCanvasFromImage(img, sourceFile.name.replace(/\.[^.]+$/, ""));
        const init = createDefaultGradingState();
        setDraft(init);
        setHistory([init]);
        setHistoryIdx(0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sourceFile]);

  useEffect(() => {
    if (!externalGrading) return;
    const next = structuredClone(externalGrading);
    setDraft(next);
    setHistory((h) => [...h.slice(0, historyIdx + 1), next]);
    setHistoryIdx((i) => i + 1);
    onClearExternalGrading();
    setNotice("Applied incoming look preset to editor.");
  }, [externalGrading, historyIdx, onClearExternalGrading]);

  const activeLut = useMemo(
    () => luts.find((l) => l.id === draft.lutId) ?? null,
    [draft.lutId, luts]
  );

  // Render preview (capped at 960px longest edge for responsive interactive grading)
  useEffect(() => {
    if (!sourceCanvas || !previewCanvasRef.current) return;
    const transformed = renderTransformedCanvas(sourceCanvas, draft.transform, 960);
    const graded = applyGradingToCanvas(transformed, draft, activeLut);

    const pCanvas = previewCanvasRef.current;
    pCanvas.width = graded.width;
    pCanvas.height = graded.height;
    const ctx = pCanvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(graded, 0, 0);
      if (compareSplit && beforeCanvasRef.current) {
        const b = beforeCanvasRef.current;
        b.width = transformed.width;
        b.height = transformed.height;
        b.getContext("2d")?.drawImage(transformed, 0, 0);
      }
      const d = ctx.getImageData(0, 0, Math.min(graded.width, 256), Math.min(graded.height, 256)).data;
      setHistogram(computeHistogram(d));
    }
  }, [activeLut, compareSplit, draft, sourceCanvas]);

  const commitChange = (updater: (prev: GradingState) => GradingState) => {
    setDraft((prev) => {
      const next = updater(prev);
      const sliced = history.slice(0, historyIdx + 1);
      setHistory([...sliced, next].slice(-30));
      setHistoryIdx(Math.min(sliced.length, 29));
      return next;
    });
  };

  const undo = () => {
    if (historyIdx <= 0) return;
    const idx = historyIdx - 1;
    setHistoryIdx(idx);
    setDraft(structuredClone(history[idx]));
  };

  const redo = () => {
    if (historyIdx >= history.length - 1) return;
    const idx = historyIdx + 1;
    setHistoryIdx(idx);
    setDraft(structuredClone(history[idx]));
  };

  const renderFullResolution = (): HTMLCanvasElement | null => {
    if (!sourceCanvas) return null;
    const maxDim = exportMaxEdge > 0 ? exportMaxEdge : undefined;
    const transformed = renderTransformedCanvas(sourceCanvas, draft.transform, maxDim);
    return applyGradingToCanvas(transformed, draft, activeLut);
  };

  const handleSaveCopy = async () => {
    const full = renderFullResolution();
    if (!full) return;
    const blob = await canvasToBlob(full, exportFormat, exportQuality);
    const item: GalleryItem = {
      id: `edt-${Date.now()}`,
      kind: "photo",
      name: `${sourceLabel}_edited`,
      mimeType: exportFormat,
      width: full.width,
      height: full.height,
      sizeBytes: blob.size,
      createdAt: new Date().toISOString(),
      blob,
      thumbnailDataUrl: createThumbnailDataUrl(full, 320),
      favorite: false,
      edited: true,
      parentId: sourceItem?.id,
      lutName: draft.lutEnabled && activeLut ? activeLut.name : undefined,
      sourceNote: `Non-destructive edited copy · Source ${origDims.w}×${origDims.h} → Export ${full.width}×${full.height}`,
      gradingState: structuredClone(draft),
    };
    await onSaveCopyToGallery(item);
    setNotice("Saved edited copy to Gallery (original preserved).");
    setTimeout(() => setNotice(null), 2800);
  };

  const handleExportDownload = async () => {
    const full = renderFullResolution();
    if (!full) return;
    const blob = await canvasToBlob(full, exportFormat, exportQuality);
    const ext = exportFormat === "image/png" ? "png" : exportFormat === "image/webp" ? "webp" : "jpg";
    downloadBlob(blob, `${sourceLabel}_abhi_edit.${ext}`);
    setNotice(`Exported ${full.width}×${full.height} ${ext.toUpperCase()}`);
    setTimeout(() => setNotice(null), 2400);
  };

  const SliderRow = ({
    label,
    value,
    min,
    max,
    step = 1,
    suffix = "",
    onChange,
  }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    suffix?: string;
    onChange: (v: number) => void;
  }) => (
    <div className="space-y-0.5">
      <div className="flex justify-between text-xs">
        <span className="text-zinc-300">{label}</span>
        <span className="font-mono tabular-nums text-zinc-400">
          {value > 0 && min < 0 ? `+${value}` : value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="cam-slider"
      />
    </div>
  );

  return (
    <div className="flex flex-1 min-h-0 flex-col lg:flex-row bg-[#080809]">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const img = await blobToImageElement(f);
          loadCanvasFromImage(img, f.name.replace(/\.[^.]+$/, ""));
          const init = createDefaultGradingState();
          setDraft(init);
          setHistory([init]);
          setHistoryIdx(0);
          e.target.value = "";
        }}
      />

      {/* Canvas Stage */}
      <div className="flex-1 min-h-[360px] flex flex-col bg-[#050506] p-3 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="text-xs text-zinc-400 truncate max-w-md">
            <span className="text-zinc-100 font-medium">{sourceLabel}</span> ·{" "}
            <span className="font-mono tabular-nums">
              {origDims.w}×{origDims.h}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1.5 rounded border border-white/12 text-xs text-zinc-200 hover:border-[#f2b705] flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" /> Open
            </button>
            <button
              type="button"
              onClick={() => {
                loadCanvasFromImage(createCalibrationChartCanvas(1200, 800), "24-Patch ColorChecker");
                const init = createDefaultGradingState();
                setDraft(init);
                setHistory([init]);
                setHistoryIdx(0);
              }}
              className="px-2.5 py-1.5 rounded border border-white/12 text-xs text-zinc-200 hover:border-[#f2b705] flex items-center gap-1.5 cursor-pointer"
            >
              <Grid className="h-3.5 w-3.5" /> Chart
            </button>
            <button
              type="button"
              onClick={undo}
              disabled={historyIdx <= 0}
              className="p-1.5 rounded border border-white/12 text-zinc-200 disabled:opacity-35 cursor-pointer"
              aria-label="Undo"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={redo}
              disabled={historyIdx >= history.length - 1}
              className="p-1.5 rounded border border-white/12 text-zinc-200 disabled:opacity-35 cursor-pointer"
              aria-label="Redo"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCompareSplit((v) => !v)}
              className={`px-2.5 py-1.5 rounded border text-xs cursor-pointer ${
                compareSplit
                  ? "border-[#f2b705] bg-[#f2b705]/15 text-[#f2b705]"
                  : "border-white/12 text-zinc-200"
              }`}
            >
              Compare
            </button>
          </div>
        </div>

        <div className="relative flex-1 flex items-center justify-center rounded-lg border border-white/10 bg-[#0b0b0e] overflow-hidden p-2">
          <div className="relative max-w-full max-h-[65vh] lg:max-h-full">
            <canvas
              ref={previewCanvasRef}
              className="block max-w-full max-h-[65vh] lg:max-h-[calc(100vh-190px)] w-auto h-auto rounded"
            />
            {compareSplit && (
              <>
                <canvas
                  ref={beforeCanvasRef}
                  className="pointer-events-none absolute inset-0 w-full h-full object-contain rounded"
                  style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
                />
                <div
                  className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-[#f2b705]"
                  style={{ left: `${splitPos}%` }}
                />
              </>
            )}
          </div>
          {notice && (
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 bg-black/85 border border-white/15 px-3 py-1.5 rounded text-xs text-zinc-100 whitespace-nowrap">
              {notice}
            </div>
          )}
        </div>

        {compareSplit && (
          <div className="mt-2 flex items-center gap-3 text-xs text-zinc-400">
            <span>Original</span>
            <input
              type="range"
              min={0}
              max={100}
              value={splitPos}
              onChange={(e) => setSplitPos(Number(e.target.value))}
              className="cam-slider flex-1"
            />
            <span>Edited</span>
          </div>
        )}
      </div>

      {/* Editor Inspector Sidebar */}
      <aside className="w-full lg:w-[356px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 bg-[#111114] flex flex-col max-h-[55vh] lg:max-h-full">
        <div className="p-3 border-b border-white/10">
          <HistogramCanvas histogram={histogram} width={320} height={62} className="w-full" />
        </div>

        {/* Tool Tabs */}
        <div className="flex overflow-x-auto border-b border-white/10 px-2 py-1.5 gap-1 studio-scroll">
          {(
            [
              ["light", "Light"],
              ["color", "Color"],
              ["curves", "Curves"],
              ["wheels", "Wheels"],
              ["lut", "LUT"],
              ["masks", "Masks"],
              ["transform", "Crop"],
              ["detail", "Detail"],
            ] as Array<[EditorTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap cursor-pointer ${
                tab === id
                  ? "bg-[#f2b705] text-[#09090b] font-semibold"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Active Panel */}
        <div className="flex-1 overflow-y-auto studio-scroll p-4 space-y-4">
          {tab === "light" && (
            <>
              <SliderRow
                label="Exposure"
                value={draft.exposure}
                min={-2}
                max={2}
                step={0.05}
                suffix=" EV"
                onChange={(v) => commitChange((p) => ({ ...p, exposure: v }))}
              />
              <SliderRow
                label="Contrast"
                value={draft.contrast}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, contrast: v }))}
              />
              <SliderRow
                label="Highlights"
                value={draft.highlights}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, highlights: v }))}
              />
              <SliderRow
                label="Shadows"
                value={draft.shadows}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, shadows: v }))}
              />
              <SliderRow
                label="Whites"
                value={draft.whites}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, whites: v }))}
              />
              <SliderRow
                label="Blacks"
                value={draft.blacks}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, blacks: v }))}
              />
            </>
          )}

          {tab === "color" && (
            <>
              <SliderRow
                label="Temperature"
                value={draft.temperature}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, temperature: v }))}
              />
              <SliderRow
                label="Tint"
                value={draft.tint}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, tint: v }))}
              />
              <SliderRow
                label="Vibrance"
                value={draft.vibrance}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, vibrance: v }))}
              />
              <SliderRow
                label="Saturation"
                value={draft.saturation}
                min={-100}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, saturation: v }))}
              />
              <div className="border-t border-white/10 pt-3 space-y-3">
                <span className="text-xs font-medium text-zinc-400">Split Toning</span>
                <SliderRow
                  label="Shadow Hue"
                  value={draft.splitShadowHue}
                  min={0}
                  max={360}
                  suffix="°"
                  onChange={(v) => commitChange((p) => ({ ...p, splitShadowHue: v }))}
                />
                <SliderRow
                  label="Shadow Amount"
                  value={draft.splitShadowSat}
                  min={0}
                  max={100}
                  onChange={(v) => commitChange((p) => ({ ...p, splitShadowSat: v }))}
                />
                <SliderRow
                  label="Highlight Hue"
                  value={draft.splitHighlightHue}
                  min={0}
                  max={360}
                  suffix="°"
                  onChange={(v) => commitChange((p) => ({ ...p, splitHighlightHue: v }))}
                />
                <SliderRow
                  label="Highlight Amount"
                  value={draft.splitHighlightSat}
                  min={0}
                  max={100}
                  onChange={(v) => commitChange((p) => ({ ...p, splitHighlightSat: v }))}
                />
              </div>
            </>
          )}

          {tab === "curves" && (
            <div className="space-y-3">
              <div className="grid grid-cols-4 gap-1 bg-[#18181d] p-1 rounded">
                {(["master", "r", "g", "b"] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setCurveChannel(ch)}
                    className={`py-1 rounded text-xs font-mono uppercase cursor-pointer ${
                      curveChannel === ch ? "bg-white text-[#09090b] font-semibold" : "text-zinc-300"
                    }`}
                  >
                    {ch === "master" ? "RGB" : ch}
                  </button>
                ))}
              </div>
              <CurveEditor
                points={draft.curve[curveChannel]}
                channel={curveChannel}
                onChange={(pts) =>
                  commitChange((p) => ({
                    ...p,
                    curve: { ...p.curve, [curveChannel]: pts },
                  }))
                }
                onReset={() =>
                  commitChange((p) => ({
                    ...p,
                    curve: {
                      ...p.curve,
                      [curveChannel]: [
                        { x: 0, y: 0 },
                        { x: 1, y: 1 },
                      ],
                    },
                  }))
                }
              />
            </div>
          )}

          {tab === "wheels" && (
            <div className="grid grid-cols-1 gap-5">
              <ColorWheelControl
                label="Shadows"
                value={draft.wheels.shadows}
                onChange={(w) => commitChange((p) => ({ ...p, wheels: { ...p.wheels, shadows: w } }))}
              />
              <ColorWheelControl
                label="Midtones"
                value={draft.wheels.midtones}
                onChange={(w) => commitChange((p) => ({ ...p, wheels: { ...p.wheels, midtones: w } }))}
              />
              <ColorWheelControl
                label="Highlights"
                value={draft.wheels.highlights}
                onChange={(w) => commitChange((p) => ({ ...p, wheels: { ...p.wheels, highlights: w } }))}
              />
            </div>
          )}

          {tab === "lut" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-300 font-medium">3D LUT</span>
                  <button
                    type="button"
                    onClick={() => commitChange((p) => ({ ...p, lutEnabled: !p.lutEnabled }))}
                    className="font-mono text-[#f2b705] cursor-pointer"
                  >
                    {draft.lutEnabled ? "ON" : "BYPASS"}
                  </button>
                </div>
                <select
                  value={draft.lutId ?? ""}
                  onChange={(e) => commitChange((p) => ({ ...p, lutId: e.target.value || null }))}
                  className="w-full rounded border border-white/12 bg-[#18181d] px-3 py-2 text-xs text-zinc-100"
                >
                  <option value="">None</option>
                  {luts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.size}³)
                    </option>
                  ))}
                </select>
              </div>
              <SliderRow
                label="LUT Intensity"
                value={draft.lutIntensity}
                min={0}
                max={100}
                suffix="%"
                onChange={(v) => commitChange((p) => ({ ...p, lutIntensity: v }))}
              />
              {presets.length > 0 && (
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <span className="text-xs font-medium text-zinc-400">Saved Presets</span>
                  <div className="space-y-1.5">
                    {presets.map((pr) => (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() =>
                          commitChange((p) => ({
                            ...structuredClone(pr.grading),
                            transform: p.transform,
                          }))
                        }
                        className="w-full text-left px-3 py-2 rounded border border-white/10 hover:border-[#f2b705] text-xs flex justify-between cursor-pointer"
                      >
                        <span className="text-zinc-100">{pr.name}</span>
                        <span className="text-zinc-500 capitalize">{pr.source}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="border-t border-white/10 pt-3 space-y-2">
                <span className="text-xs font-medium text-zinc-400">Save current look as preset</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="Preset name…"
                    className="flex-1 rounded border border-white/12 bg-[#18181d] px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!presetName.trim()) return;
                      onSavePreset({
                        id: `pre-${Date.now()}`,
                        name: presetName.trim(),
                        createdAt: new Date().toISOString(),
                        source: "manual",
                        grading: structuredClone(draft),
                      });
                      setPresetName("");
                      setNotice("Preset saved.");
                    }}
                    className="px-3 py-1.5 rounded bg-[#f2b705] text-[#09090b] text-xs font-semibold cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "masks" && (
            <div className="space-y-4">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const m: MaskAdjustment = {
                      id: `msk-${Date.now()}`,
                      type: "radial",
                      label: `Radial ${draft.masks.length + 1}`,
                      enabled: true,
                      x: 0.5,
                      y: 0.5,
                      angle: 0,
                      radius: 0.35,
                      feather: 0.3,
                      exposure: 0.3,
                      saturation: 0,
                      contrast: 0,
                      invert: false,
                    };
                    commitChange((p) => ({ ...p, masks: [...p.masks, m] }));
                  }}
                  className="flex-1 py-2 rounded border border-white/15 hover:border-[#f2b705] text-xs text-zinc-200 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Radial Mask
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const m: MaskAdjustment = {
                      id: `msk-${Date.now()}`,
                      type: "linear",
                      label: `Linear ${draft.masks.length + 1}`,
                      enabled: true,
                      x: 0.5,
                      y: 0.45,
                      angle: -90,
                      radius: 0.3,
                      feather: 0.45,
                      exposure: -0.45,
                      saturation: 10,
                      contrast: 10,
                      invert: false,
                    };
                    commitChange((p) => ({ ...p, masks: [...p.masks, m] }));
                  }}
                  className="flex-1 py-2 rounded border border-white/15 hover:border-[#f2b705] text-xs text-zinc-200 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Linear Mask
                </button>
              </div>
              {draft.masks.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  Add a radial spotlight or linear sky/horizon gradient mask for selective non-destructive edits.
                </p>
              ) : (
                draft.masks.map((m) => {
                  const updateMask = (patch: Partial<MaskAdjustment>) =>
                    commitChange((p) => ({
                      ...p,
                      masks: p.masks.map((x) => (x.id === m.id ? { ...x, ...patch } : x)),
                    }));
                  return (
                    <div key={m.id} className="rounded border border-white/10 bg-[#18181d] p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <label className="flex items-center gap-2 text-zinc-100 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={m.enabled}
                            onChange={(e) => updateMask({ enabled: e.target.checked })}
                            className="accent-[#f2b705]"
                          />
                          {m.label}
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            commitChange((p) => ({
                              ...p,
                              masks: p.masks.filter((x) => x.id !== m.id),
                            }))
                          }
                          className="text-zinc-500 hover:text-red-400 cursor-pointer"
                          aria-label="Delete mask"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <SliderRow label="Exposure" value={m.exposure} min={-1.5} max={1.5} step={0.05} suffix=" EV" onChange={(v) => updateMask({ exposure: v })} />
                      <SliderRow label="Contrast" value={m.contrast} min={-80} max={80} onChange={(v) => updateMask({ contrast: v })} />
                      <SliderRow label="Saturation" value={m.saturation} min={-80} max={80} onChange={(v) => updateMask({ saturation: v })} />
                      <SliderRow label="Feather" value={Math.round(m.feather * 100)} min={5} max={100} suffix="%" onChange={(v) => updateMask({ feather: v / 100 })} />
                      {m.type === "radial" ? (
                        <SliderRow label="Radius" value={Math.round(m.radius * 100)} min={10} max={90} suffix="%" onChange={(v) => updateMask({ radius: v / 100 })} />
                      ) : (
                        <SliderRow label="Angle" value={m.angle} min={-180} max={180} suffix="°" onChange={(v) => updateMask({ angle: v })} />
                      )}
                      <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(m.invert)}
                          onChange={(e) => updateMask({ invert: e.target.checked })}
                          className="accent-[#f2b705]"
                        />
                        Invert mask
                      </label>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === "transform" && (
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    commitChange((p) => ({
                      ...p,
                      transform: { ...p.transform, rotate90: (p.transform.rotate90 + 3) % 4 },
                    }))
                  }
                  className="py-2 rounded border border-white/12 flex items-center justify-center text-zinc-200 hover:border-[#f2b705] cursor-pointer"
                  aria-label="Rotate left"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    commitChange((p) => ({
                      ...p,
                      transform: { ...p.transform, rotate90: (p.transform.rotate90 + 1) % 4 },
                    }))
                  }
                  className="py-2 rounded border border-white/12 flex items-center justify-center text-zinc-200 hover:border-[#f2b705] cursor-pointer"
                  aria-label="Rotate right"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    commitChange((p) => ({
                      ...p,
                      transform: { ...p.transform, flipH: !p.transform.flipH },
                    }))
                  }
                  className={`py-2 rounded border flex items-center justify-center cursor-pointer ${
                    draft.transform.flipH ? "border-[#f2b705] text-[#f2b705]" : "border-white/12 text-zinc-200"
                  }`}
                  aria-label="Flip horizontal"
                >
                  <FlipHorizontal className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    commitChange((p) => ({
                      ...p,
                      transform: { ...p.transform, flipV: !p.transform.flipV },
                    }))
                  }
                  className={`py-2 rounded border flex items-center justify-center cursor-pointer ${
                    draft.transform.flipV ? "border-[#f2b705] text-[#f2b705]" : "border-white/12 text-zinc-200"
                  }`}
                  aria-label="Flip vertical"
                >
                  <FlipVertical className="h-4 w-4" />
                </button>
              </div>
              <SliderRow
                label="Straighten"
                value={draft.transform.straighten}
                min={-30}
                max={30}
                step={0.5}
                suffix="°"
                onChange={(v) => commitChange((p) => ({ ...p, transform: { ...p.transform, straighten: v } }))}
              />
              <div className="space-y-1.5">
                <span className="text-xs text-zinc-400">Crop ratio</span>
                <div className="grid grid-cols-5 gap-1 bg-[#18181d] p-1 rounded">
                  {(["free", "4:3", "3:2", "16:9", "1:1"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => commitChange((p) => ({ ...p, transform: { ...p.transform, cropAspect: r } }))}
                      className={`py-1 rounded text-[11px] font-mono cursor-pointer ${
                        draft.transform.cropAspect === r
                          ? "bg-[#f2b705] text-[#09090b] font-semibold"
                          : "text-zinc-300"
                      }`}
                    >
                      {r === "free" ? "Free" : r}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === "detail" && (
            <>
              <SliderRow
                label="Sharpen"
                value={draft.sharpen}
                min={0}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, sharpen: v }))}
              />
              <SliderRow
                label="Vignette"
                value={draft.vignette}
                min={0}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, vignette: v }))}
              />
              <SliderRow
                label="Film Grain"
                value={draft.grain}
                min={0}
                max={100}
                onChange={(v) => commitChange((p) => ({ ...p, grain: v }))}
              />
            </>
          )}
        </div>

        {/* Export Footer */}
        <div className="border-t border-white/10 p-3.5 space-y-2.5 bg-[#0e0e12]">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <select
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as "image/jpeg" | "image/png" | "image/webp")}
              className="rounded border border-white/12 bg-[#18181d] px-2 py-1.5 text-zinc-200"
            >
              <option value="image/jpeg">JPEG</option>
              <option value="image/png">PNG (Lossless)</option>
              <option value="image/webp">WebP</option>
            </select>
            <select
              value={exportMaxEdge}
              onChange={(e) => setExportMaxEdge(Number(e.target.value))}
              className="rounded border border-white/12 bg-[#18181d] px-2 py-1.5 text-zinc-200"
            >
              <option value={0}>Source ({origDims.w}×{origDims.h})</option>
              <option value={2048}>Max 2048px</option>
              <option value={1280}>Max 1280px</option>
            </select>
          </div>
          {exportFormat !== "image/png" && (
            <div className="flex items-center gap-2 text-[11px] text-zinc-400">
              <span>Quality</span>
              <input
                type="range"
                min={0.5}
                max={1}
                step={0.02}
                value={exportQuality}
                onChange={(e) => setExportQuality(Number(e.target.value))}
                className="cam-slider flex-1"
              />
              <span className="font-mono tabular-nums">{Math.round(exportQuality * 100)}%</span>
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleSaveCopy()}
              className="flex-1 py-2 rounded-lg bg-[#f2b705] hover:bg-[#f7c733] text-[#09090b] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" /> Save Copy
            </button>
            <button
              type="button"
              onClick={() => void handleExportDownload()}
              className="px-3.5 py-2 rounded-lg border border-white/15 hover:border-white/30 text-xs font-medium text-zinc-100 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" /> Export
            </button>
            <button
              type="button"
              onClick={() => commitChange(() => createDefaultGradingState())}
              className="px-3 py-2 rounded-lg border border-white/10 text-xs text-zinc-400 hover:text-white cursor-pointer"
            >
              Reset
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
