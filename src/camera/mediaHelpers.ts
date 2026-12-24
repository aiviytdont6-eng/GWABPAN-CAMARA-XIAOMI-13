import type { AspectRatioOption, GalleryItem } from "../types/camera";

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob> {
  return await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error("Failed to encode image."));
      },
      mimeType,
      quality
    );
  });
}

export function createThumbnailDataUrl(
  source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement,
  maxWidth = 320
): string {
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;
  if (!sw || !sh) return "";
  const scale = Math.min(1, maxWidth / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(source, 0, 0, w, h);
  return c.toDataURL("image/jpeg", 0.78);
}

export async function blobToImageElement(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Unable to decode image."));
      el.src = url;
    });
    return img;
  } finally {
    // Wait a tick to ensure image stays decoded in browsers before revoking
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function blobToBase64(blob: Blob, maxDimension = 1280): Promise<{ base64: string; mimeType: string }> {
  const img = await blobToImageElement(blob);
  const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.drawImage(img, 0, 0, w, h);
  const dataUrl = c.toDataURL("image/jpeg", 0.85);
  return { base64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg" };
}

export function cropCanvasToAspect(
  src: HTMLCanvasElement,
  aspect: AspectRatioOption
): HTMLCanvasElement {
  if (aspect === "sensor") return src;
  const ratioMap: Record<Exclude<AspectRatioOption, "sensor">, number> = {
    "4:3": 4 / 3,
    "16:9": 16 / 9,
    "1:1": 1,
    "3:2": 3 / 2,
    "2.39:1": 2.39,
  };
  const target = ratioMap[aspect];
  const sw = src.width;
  const sh = src.height;
  const cur = sw / Math.max(1, sh);
  let cw = sw;
  let ch = sh;
  let sx = 0;
  let sy = 0;
  if (cur > target) {
    cw = Math.round(sh * target);
    sx = Math.round((sw - cw) / 2);
  } else {
    ch = Math.round(sw / target);
    sy = Math.round((sh - ch) / 2);
  }
  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  const ctx = out.getContext("2d");
  if (!ctx) return src;
  ctx.drawImage(src, sx, sy, cw, ch, 0, 0, cw, ch);
  return out;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatExposureTime(val?: number): string {
  if (val === undefined || val <= 0) return "Auto";
  // Web ImageCapture exposureTime is typically in 100µs units or seconds depending on browser.
  // Display raw numeric precision clearly so we never fabricate units inaccurately.
  if (val >= 100) {
    const sec = val / 10000;
    if (sec >= 0.5) return `${sec.toFixed(1)}s`;
    return `1/${Math.max(1, Math.round(1 / sec))}`;
  }
  if (val >= 0.5) return `${val.toFixed(2)}s`;
  return `1/${Math.max(1, Math.round(1 / val))}`;
}

export function buildPhotoFilename(item: Pick<GalleryItem, "name" | "mimeType">): string {
  const ext =
    item.mimeType === "image/png"
      ? "png"
      : item.mimeType === "image/webp"
      ? "webp"
      : item.mimeType.startsWith("video/mp4")
      ? "mp4"
      : item.mimeType.startsWith("video/")
      ? "webm"
      : "jpg";
  const safe = item.name.replace(/[^a-zA-Z0-9_-]+/g, "_");
  return safe.toLowerCase().endsWith(`.${ext}`) ? safe : `${safe}.${ext}`;
}
