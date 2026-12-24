import { useCallback, useEffect, useState } from "react";
import {
  Camera,
  Grid,
  Palette,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SunMedium,
  Video,
} from "lucide-react";
import type {
  AppSettings,
  CubeLut,
  GalleryItem,
  GradingState,
  NavTab,
  SavedPreset,
} from "./types/camera";
import { useCameraStream } from "./camera/useCameraStream";
import { getBuiltinLuts } from "./imaging/lutParser";
import {
  clearGallery,
  deleteGalleryItem,
  listGalleryItems,
  loadCustomLuts,
  loadPresets,
  loadSettings,
  saveCustomLuts,
  saveGalleryItem,
  savePresets,
  saveSettings,
} from "./data/storage";
import { blobToImageElement, createThumbnailDataUrl } from "./camera/mediaHelpers";
import { CameraView } from "./components/CameraView";
import { VideoView } from "./components/VideoView";
import { ProView } from "./components/ProView";
import { GalleryView } from "./components/GalleryView";
import { EditorView } from "./components/EditorView";
import { LutStudioView } from "./components/LutStudioView";
import { AiLabView } from "./components/AiLabView";
import { SettingsView } from "./components/SettingsView";

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Camera }> = [
  { id: "camera", label: "Camera", icon: Camera },
  { id: "video", label: "Video", icon: Video },
  { id: "pro", label: "Pro", icon: SlidersHorizontal },
  { id: "gallery", label: "Gallery", icon: Grid },
  { id: "editor", label: "Editor", icon: SunMedium },
  { id: "lut", label: "LUT Studio", icon: Palette },
  { id: "ai", label: "AI Lab", icon: Sparkles },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function App() {
  const camera = useCameraStream();

  const [tab, setTab] = useState<NavTab>("camera");
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [luts, setLuts] = useState<CubeLut[]>(() => [...getBuiltinLuts(), ...loadCustomLuts()]);
  const [presets, setPresets] = useState<SavedPreset[]>(() => loadPresets());

  const [activeLutId, setActiveLutId] = useState<string | null>(null);
  const [lutEnabled, setLutEnabled] = useState(true);
  const [lutIntensity, setLutIntensity] = useState(100);

  const [editorItem, setEditorItem] = useState<GalleryItem | null>(null);
  const [editorFile, setEditorFile] = useState<File | null>(null);
  const [externalGrading, setExternalGrading] = useState<GradingState | null>(null);
  const [referenceItem, setReferenceItem] = useState<GalleryItem | null>(null);
  const [aiItem, setAiItem] = useState<GalleryItem | null>(null);

  useEffect(() => {
    listGalleryItems().then(setGallery).catch(() => {});
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const handleSaveGalleryItem = useCallback(async (item: GalleryItem) => {
    await saveGalleryItem(item);
    setGallery((prev) => [item, ...prev.filter((x) => x.id !== item.id)]);
  }, []);

  const handleToggleFavorite = useCallback(async (item: GalleryItem) => {
    const updated = { ...item, favorite: !item.favorite };
    await saveGalleryItem(updated);
    setGallery((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  }, []);

  const handleDeleteItem = useCallback(async (id: string) => {
    await deleteGalleryItem(id);
    setGallery((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const handleClearGallery = useCallback(async () => {
    await clearGallery();
    setGallery([]);
  }, []);

  const handleImportGalleryFiles = useCallback(
    async (files: FileList) => {
      for (const f of Array.from(files)) {
        const isVideo = f.type.startsWith("video/");
        let width = 0;
        let height = 0;
        let thumb = "";
        if (!isVideo) {
          try {
            const img = await blobToImageElement(f);
            width = img.naturalWidth;
            height = img.naturalHeight;
            thumb = createThumbnailDataUrl(img, 320);
          } catch {
            continue;
          }
        }
        const item: GalleryItem = {
          id: `imp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: isVideo ? "video" : "photo",
          name: f.name.replace(/\.[^.]+$/, ""),
          mimeType: f.type || (isVideo ? "video/webm" : "image/jpeg"),
          width,
          height,
          sizeBytes: f.size,
          createdAt: new Date().toISOString(),
          blob: f,
          thumbnailDataUrl: thumb,
          favorite: false,
          edited: false,
          deviceLabel: "Imported file",
        };
        await handleSaveGalleryItem(item);
      }
    },
    [handleSaveGalleryItem]
  );

  const handleAddLut = useCallback((lut: CubeLut) => {
    setLuts((prev) => {
      const next = [...prev, lut];
      saveCustomLuts(next);
      return next;
    });
  }, []);

  const handleToggleFavoriteLut = useCallback((id: string) => {
    setLuts((prev) => {
      const next = prev.map((l) => (l.id === id ? { ...l, favorite: !l.favorite } : l));
      saveCustomLuts(next);
      return next;
    });
  }, []);

  const handleDeleteLut = useCallback((id: string) => {
    setLuts((prev) => {
      const next = prev.filter((l) => l.id !== id);
      saveCustomLuts(next);
      return next;
    });
    setActiveLutId((cur) => (cur === id ? null : cur));
  }, []);

  const handleSavePreset = useCallback((preset: SavedPreset) => {
    setPresets((prev) => {
      const next = [preset, ...prev];
      savePresets(next);
      return next;
    });
  }, []);

  const handleImportPresets = useCallback((incoming: SavedPreset[]) => {
    setPresets((prev) => {
      const next = [...incoming, ...prev];
      savePresets(next);
      return next;
    });
  }, []);

  const lastCaptured = gallery[0] ?? null;

  return (
    <div className="min-h-screen h-screen flex flex-col md:flex-row bg-[#030304] text-[#fafafa] overflow-hidden">
      {/* Desktop Left Navigation Rail */}
      <nav
        aria-label="Primary navigation"
        className="hidden md:flex md:w-[202px] shrink-0 flex-col border-r border-white/10 bg-[#070709] px-3 py-5 justify-between"
      >
        <div className="space-y-6">
          <div className="px-2 pb-3 border-b border-white/10">
            <div className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap flex items-center gap-2">
              <span className="inline-block h-2 w-2 rounded-full bg-[#00f0ff] shadow-[0_0_8px_#00f0ff]" />
              ABHI AI CAMERA
            </div>
            <div className="mt-1 font-mono text-[10px] tracking-widest uppercase text-zinc-400">
              NOIR · NEON STUDIO
            </div>
          </div>

          <div className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all cursor-pointer whitespace-nowrap border ${
                    active
                      ? "bg-white text-[#030304] border-[#00f0ff]/70 font-semibold shadow-[0_0_16px_rgba(0,240,255,0.18)]"
                      : "border-transparent text-zinc-300 hover:bg-white/6 hover:text-white"
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? "text-[#030304]" : "text-zinc-400"}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-2 text-[11px] text-zinc-500 leading-snug">
          On-device monochrome & neon GPU pipeline.
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {tab === "camera" && (
          <CameraView
            camera={camera}
            luts={luts}
            activeLutId={activeLutId}
            lutEnabled={lutEnabled}
            lutIntensity={lutIntensity}
            onSelectLut={setActiveLutId}
            onToggleLut={setLutEnabled}
            onLutIntensityChange={setLutIntensity}
            settings={settings}
            lastCaptured={lastCaptured}
            onCaptureSaved={handleSaveGalleryItem}
            onOpenGallery={() => setTab("gallery")}
            onOpenEditorWithFile={(file) => {
              setEditorItem(null);
              setEditorFile(file);
              setTab("editor");
            }}
          />
        )}

        {tab === "video" && (
          <VideoView
            camera={camera}
            luts={luts}
            activeLutId={activeLutId}
            lutEnabled={lutEnabled}
            lutIntensity={lutIntensity}
            settings={settings}
            onSaveVideo={handleSaveGalleryItem}
          />
        )}

        {tab === "pro" && <ProView camera={camera} onSavePhoto={handleSaveGalleryItem} />}

        {tab === "gallery" && (
          <GalleryView
            items={gallery}
            onToggleFavorite={handleToggleFavorite}
            onDelete={handleDeleteItem}
            onOpenInEditor={(item) => {
              setEditorFile(null);
              setEditorItem(item);
              setTab("editor");
            }}
            onUseAsReference={(item) => {
              setReferenceItem(item);
              setTab("lut");
            }}
            onAnalyzeInAiLab={(item) => {
              setAiItem(item);
              setTab("ai");
            }}
            onImportFiles={handleImportGalleryFiles}
          />
        )}

        {tab === "editor" && (
          <EditorView
            sourceItem={editorItem}
            sourceFile={editorFile}
            externalGrading={externalGrading}
            onClearExternalGrading={() => setExternalGrading(null)}
            luts={luts}
            presets={presets}
            onSavePreset={handleSavePreset}
            onSaveCopyToGallery={handleSaveGalleryItem}
          />
        )}

        {tab === "lut" && (
          <LutStudioView
            luts={luts}
            activeLutId={activeLutId}
            lutIntensity={lutIntensity}
            presets={presets}
            referenceItem={referenceItem}
            onSelectLut={setActiveLutId}
            onLutIntensityChange={setLutIntensity}
            onAddLut={handleAddLut}
            onToggleFavoriteLut={handleToggleFavoriteLut}
            onDeleteLut={handleDeleteLut}
            onSavePreset={handleSavePreset}
            onImportPresets={handleImportPresets}
            onApplyGradingInEditor={(grading) => {
              setExternalGrading(grading);
              setTab("editor");
            }}
          />
        )}

        {tab === "ai" && (
          <AiLabView
            sourceItem={aiItem}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onApplyLookInEditor={(grading) => {
              setExternalGrading(grading);
              setTab("editor");
            }}
            onSavePreset={handleSavePreset}
          />
        )}

        {tab === "settings" && (
          <SettingsView
            camera={camera}
            settings={settings}
            galleryCount={gallery.length}
            onUpdateSettings={handleUpdateSettings}
            onClearGallery={handleClearGallery}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden shrink-0 border-t border-white/10 bg-[#070709] flex overflow-x-auto px-1 py-1.5 gap-0.5 studio-scroll"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-w-[64px] flex-1 min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-md px-2 text-[10px] font-medium whitespace-nowrap cursor-pointer transition-all ${
                active
                  ? "text-[#030304] bg-white font-semibold shadow-[0_0_12px_rgba(0,240,255,0.22)]"
                  : "text-zinc-400"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
