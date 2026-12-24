import type {
  AppSettings,
  CubeLut,
  GalleryItem,
  SavedPreset,
  SerializedCubeLut,
} from "../types/camera";
import { deserializeLutFromStorage, serializeLutForStorage } from "../imaging/lutParser";

const DB_NAME = "abhi_ai_camera_db";
const DB_VERSION = 1;
const STORE_MEDIA = "media";

const SETTINGS_KEY = "abhi_cam_settings_v1";
const PRESETS_KEY = "abhi_cam_presets_v1";
const LUTS_KEY = "abhi_cam_custom_luts_v1";

export const DEFAULT_SETTINGS: AppSettings = {
  defaultGrid: "thirds",
  defaultFramingMask: "none",
  framingMaskOpacity: 0.72,
  showHorizon: true,
  showHistogram: true,
  showZebras: false,
  showPeaking: false,
  mirrorFrontCamera: true,
  defaultExportFormat: "image/jpeg",
  defaultExportQuality: 0.92,
  aiQuality: "balanced",
  cloudAiConsentGiven: false,
  targetDeviceNote: "Browser Camera (Web MediaDevices API)",
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        const store = db.createObjectStore(STORE_MEDIA, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listGalleryItems(): Promise<GalleryItem[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, "readonly");
      const store = tx.objectStore(STORE_MEDIA);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as GalleryItem[]) ?? [];
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveGalleryItem(item: GalleryItem): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readwrite");
    tx.objectStore(STORE_MEDIA).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteGalleryItem(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readwrite");
    tx.objectStore(STORE_MEDIA).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearGallery(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readwrite");
    tx.objectStore(STORE_MEDIA).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadPresets(): SavedPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    return raw ? (JSON.parse(raw) as SavedPreset[]) : [];
  } catch {
    return [];
  }
}

export function savePresets(presets: SavedPreset[]): void {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Ignore quota issues
  }
}

export function loadCustomLuts(): CubeLut[] {
  try {
    const raw = localStorage.getItem(LUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SerializedCubeLut[];
    return parsed.map(deserializeLutFromStorage);
  } catch {
    return [];
  }
}

export function saveCustomLuts(luts: CubeLut[]): void {
  try {
    const customOnly = luts.filter((l) => !l.builtin);
    // Guard localStorage size: persist up to 33^3 LUTs compactly
    const serialized = customOnly
      .filter((l) => l.size <= 33)
      .map(serializeLutForStorage);
    localStorage.setItem(LUTS_KEY, JSON.stringify(serialized));
  } catch {
    // Quota exceeded gracefully ignored; user still has LUT in session memory
  }
}
