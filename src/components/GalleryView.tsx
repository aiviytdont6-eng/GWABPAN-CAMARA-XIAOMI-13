import { useEffect, useMemo, useState } from "react";
import {
  Download,
  Film,
  Heart,
  Image as ImageIcon,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { GalleryItem } from "../types/camera";
import { buildPhotoFilename, downloadBlob, formatBytes, formatExposureTime } from "../camera/mediaHelpers";

interface GalleryViewProps {
  items: GalleryItem[];
  onToggleFavorite: (item: GalleryItem) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onOpenInEditor: (item: GalleryItem) => void;
  onUseAsReference: (item: GalleryItem) => void;
  onAnalyzeInAiLab: (item: GalleryItem) => void;
  onImportFiles: (files: FileList) => Promise<void>;
}

type GalleryFilter = "all" | "photo" | "video" | "stacked" | "favorites" | "edited";

export function GalleryView({
  items,
  onToggleFavorite,
  onDelete,
  onOpenInEditor,
  onUseAsReference,
  onAnalyzeInAiLab,
  onImportFiles,
}: GalleryViewProps) {
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [selected, setSelected] = useState<GalleryItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (filter === "all") return true;
      if (filter === "photo") return item.kind === "photo";
      if (filter === "video") return item.kind === "video";
      if (filter === "stacked") return item.kind === "stacked";
      if (filter === "favorites") return item.favorite;
      if (filter === "edited") return item.edited;
      return true;
    });
  }, [items, filter]);

  useEffect(() => {
    if (!selected) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selected.blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selected]);

  useEffect(() => {
    if (selected) {
      const updated = items.find((i) => i.id === selected.id);
      if (!updated) setSelected(null);
      else if (updated !== selected) setSelected(updated);
    }
  }, [items, selected]);

  return (
    <div className="flex-1 overflow-y-auto studio-scroll bg-[#030304] px-4 sm:px-8 py-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              Gallery
            </h1>
            <p className="text-sm text-zinc-400 mt-1 tabular-nums">
              {items.length} local item{items.length === 1 ? "" : "s"} stored in browser IndexedDB · Originals are preserved on edit
            </p>
          </div>
          <label className="px-4 py-2 rounded-lg border border-white/15 hover:border-[#00f0ff] text-xs font-medium text-zinc-100 flex items-center gap-2 cursor-pointer self-start whitespace-nowrap">
            <Upload className="h-3.5 w-3.5" />
            Import Photos
            <input
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void onImportFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#141418] w-fit">
          {(
            [
              ["all", "All"],
              ["photo", "Photos"],
              ["video", "Videos"],
              ["stacked", "Stacked"],
              ["favorites", "Favorites"],
              ["edited", "Edited"],
            ] as Array<[GalleryFilter, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                filter === id
                  ? "bg-[#00f0ff] text-[#09090b] font-semibold"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#0b0b0e] px-6 py-16 text-center">
            <ImageIcon className="h-8 w-8 text-zinc-500 mx-auto mb-3" />
            <h2 className="text-base font-medium text-zinc-200">No media in this view yet</h2>
            <p className="text-sm text-zinc-500 mt-1 max-w-md mx-auto">
              Capture photos or video clips from the Camera/Video tabs, or import local images to organize, edit, and match color grades.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {filtered.map((item) => (
              <div
                key={item.id}
                className="group rounded-lg border border-white/10 bg-[#121216] overflow-hidden hover:border-[#00f0ff]/60 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => setSelected(item)}
                  className="relative block w-full aspect-[4/3] bg-black overflow-hidden cursor-pointer"
                >
                  {item.thumbnailDataUrl ? (
                    <img
                      src={item.thumbnailDataUrl}
                      alt={item.name}
                      className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-zinc-500">
                      {item.kind === "video" ? <Film className="h-7 w-7" /> : <ImageIcon className="h-7 w-7" />}
                    </div>
                  )}
                  {item.kind === "video" && (
                    <span className="absolute bottom-2 right-2 bg-black/80 px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums text-white">
                      {item.durationSec ? `${item.durationSec.toFixed(1)}s` : "VIDEO"}
                    </span>
                  )}
                </button>
                <div className="p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-zinc-100 truncate">{item.name}</span>
                    <button
                      type="button"
                      onClick={() => void onToggleFavorite(item)}
                      aria-label="Toggle favorite"
                      className="text-zinc-400 hover:text-[#00f0ff] cursor-pointer shrink-0"
                    >
                      <Heart
                        className={`h-3.5 w-3.5 ${item.favorite ? "fill-[#00f0ff] text-[#00f0ff]" : ""}`}
                      />
                    </button>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-zinc-500 truncate">
                    {item.width}×{item.height} · {item.mimeType.split("/")[1]?.split(";")[0]?.toUpperCase()} · {formatBytes(item.sizeBytes)}
                  </div>
                  {(item.edited || item.kind === "stacked" || item.lutName) && (
                    <div className="text-[11px] text-zinc-400 truncate">
                      {[
                        item.edited ? "Edited copy" : null,
                        item.kind === "stacked" ? "Stacked" : null,
                        item.lutName ?? null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Lightbox Viewer */}
      {selected && previewUrl && (
        <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col lg:flex-row">
          <div className="flex-1 flex items-center justify-center p-4 min-h-0">
            {selected.kind === "video" ? (
              <video
                src={previewUrl}
                controls
                playsInline
                className="max-w-full max-h-[75vh] lg:max-h-full rounded-lg border border-white/10 bg-black"
              />
            ) : (
              <img
                src={previewUrl}
                alt={selected.name}
                className="max-w-full max-h-[75vh] lg:max-h-full object-contain rounded-lg border border-white/10"
              />
            )}
          </div>
          <aside className="w-full lg:w-[340px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 bg-[#0b0b0e] p-5 flex flex-col justify-between gap-6 overflow-y-auto">
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-semibold text-white truncate">
                    {selected.name}
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5 tabular-nums">
                    {new Date(selected.createdAt).toLocaleString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelected(null);
                    setConfirmDeleteId(null);
                  }}
                  className="p-1.5 text-zinc-400 hover:text-white cursor-pointer"
                  aria-label="Close viewer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <dl className="grid grid-cols-2 gap-y-2.5 gap-x-3 text-xs border-y border-white/10 py-4">
                <dt className="text-zinc-500">Dimensions</dt>
                <dd className="font-mono tabular-nums text-zinc-200">{selected.width}×{selected.height}</dd>
                <dt className="text-zinc-500">Format</dt>
                <dd className="font-mono text-zinc-200">{selected.mimeType.split(";")[0]}</dd>
                <dt className="text-zinc-500">Size</dt>
                <dd className="font-mono tabular-nums text-zinc-200">{formatBytes(selected.sizeBytes)}</dd>
                <dt className="text-zinc-500">Source</dt>
                <dd className="text-zinc-200 truncate">{selected.deviceLabel ?? "Imported file"}</dd>
                {selected.lutName && (
                  <>
                    <dt className="text-zinc-500">LUT</dt>
                    <dd className="text-[#00f0ff] truncate">{selected.lutName}</dd>
                  </>
                )}
                {selected.settingsSnapshot?.iso !== undefined && (
                  <>
                    <dt className="text-zinc-500">ISO</dt>
                    <dd className="font-mono tabular-nums text-zinc-200">{selected.settingsSnapshot.iso}</dd>
                  </>
                )}
                {selected.settingsSnapshot?.exposureTime !== undefined && (
                  <>
                    <dt className="text-zinc-500">Exposure</dt>
                    <dd className="font-mono tabular-nums text-zinc-200">
                      {formatExposureTime(selected.settingsSnapshot.exposureTime)}
                    </dd>
                  </>
                )}
              </dl>

              {selected.sourceNote && (
                <p className="text-xs text-zinc-400 leading-relaxed">{selected.sourceNote}</p>
              )}

              {selected.kind !== "video" && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenInEditor(selected);
                      setSelected(null);
                    }}
                    className="w-full py-2.5 rounded-lg bg-[#00f0ff] text-[#09090b] text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    Open in Photo Editor
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onUseAsReference(selected);
                      setSelected(null);
                    }}
                    className="w-full py-2.5 rounded-lg border border-white/15 text-zinc-100 hover:border-[#00f0ff] text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Palette className="h-3.5 w-3.5" />
                    Match Color Look in LUT Studio
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onAnalyzeInAiLab(selected);
                      setSelected(null);
                    }}
                    className="w-full py-2.5 rounded-lg border border-white/15 text-zinc-100 hover:border-[#00f0ff] text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Analyze in AI Lab (Opt-in)
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2 pt-3 border-t border-white/10">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => downloadBlob(selected.blob, buildPhotoFilename(selected))}
                  className="flex-1 py-2 rounded-lg border border-white/15 text-xs font-medium text-zinc-100 hover:border-white/30 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" /> Download
                </button>
                <button
                  type="button"
                  onClick={() => void onToggleFavorite(selected)}
                  className="px-3 py-2 rounded-lg border border-white/15 text-xs text-zinc-100 hover:border-[#00f0ff] cursor-pointer"
                  aria-label="Favorite"
                >
                  <Heart
                    className={`h-4 w-4 ${selected.favorite ? "fill-[#00f0ff] text-[#00f0ff]" : ""}`}
                  />
                </button>
              </div>
              {confirmDeleteId === selected.id ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await onDelete(selected.id);
                      setConfirmDeleteId(null);
                      setSelected(null);
                    }}
                    className="flex-1 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="px-3 py-2 rounded-lg border border-white/15 text-xs text-zinc-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(selected.id)}
                  className="w-full py-2 rounded-lg text-xs text-red-400 hover:bg-red-500/10 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete from Gallery
                </button>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
