export type NavTab =
  | "camera"
  | "video"
  | "pro"
  | "gallery"
  | "editor"
  | "lut"
  | "ai"
  | "settings";

export type GridOverlayType = "none" | "thirds" | "golden" | "diagonal";
export type FramingMaskType = "none" | "2.39:1" | "1.85:1" | "16:9" | "4:3" | "1:1";
export type AspectRatioOption = "sensor" | "4:3" | "16:9" | "1:1" | "3:2" | "2.39:1";
export type AiQualityPreset = "battery" | "balanced" | "high";

export interface NumericRange {
  min: number;
  max: number;
  step?: number;
}

export interface ExtendedTrackCapabilities {
  zoom?: NumericRange;
  torch?: boolean;
  exposureMode?: string[];
  exposureCompensation?: NumericRange;
  exposureTime?: NumericRange;
  iso?: NumericRange;
  focusMode?: string[];
  focusDistance?: NumericRange;
  whiteBalanceMode?: string[];
  colorTemperature?: NumericRange;
  brightness?: NumericRange;
  contrast?: NumericRange;
  saturation?: NumericRange;
  sharpness?: NumericRange;
  pointsOfInterest?: boolean;
  width?: NumericRange;
  height?: NumericRange;
  frameRate?: NumericRange;
  facingMode?: string[];
  aspectRatio?: NumericRange;
}

export interface ExtendedTrackSettings {
  zoom?: number;
  torch?: boolean;
  exposureMode?: string;
  exposureCompensation?: number;
  exposureTime?: number;
  iso?: number;
  focusMode?: string;
  focusDistance?: number;
  whiteBalanceMode?: string;
  colorTemperature?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  sharpness?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  facingMode?: string;
  deviceId?: string;
}

export interface ExtendedAudioSettings {
  sampleRate?: number;
  channelCount?: number;
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  deviceId?: string;
  label?: string;
}

export type VideoEnhancePreset = "off" | "natural" | "lowlight" | "cinema";

export interface VideoEnhanceOptions {
  enabled: boolean;
  preset: VideoEnhancePreset;
  detail: number; // 0..100
  shadowLift: number; // 0..100
  denoise: number; // 0..100
  vibrance: number; // 0..100
}

export type StabilityMode = "off" | "standard" | "pro";

export interface StabilityOptions {
  mode: StabilityMode;
  targetResolution: "1080p" | "4k";
  horizonLock: boolean;
  damping: number; // 0.1..0.95
}

export type AudioEnhanceProfile = "off" | "voice" | "broadcast" | "wind_cut" | "studio_hires";
export type AudioSampleRateTarget = 48000 | 96000 | 192000;
export type AudioBitrateTarget = 128000 | 256000 | 320000 | 510000;

export interface AudioEnhanceOptions {
  enabled: boolean;
  profile: AudioEnhanceProfile;
  sampleRateTarget: AudioSampleRateTarget;
  bitrateTarget: AudioBitrateTarget;
  clarity: number; // 0..100
  noiseCut: number; // 0..100
  compression: number; // 0..100
  gainDb: number; // -6..12
}

export type LiveFxMode = "none" | "bw_classic" | "bw_noir" | "neon_edge" | "cyber_noir";

export interface LiveFxOptions {
  mode: LiveFxMode;
  intensity: number; // 0..100
}

export interface TimeLapseConfig {
  intervalSec: number; // 0.5..120
  durationSec: number; // 0 = manual/unlimited, otherwise total seconds
  outputFps: 24 | 30 | 60;
  outputMode: "video" | "stills";
}

export interface CubeLut {
  id: string;
  name: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** Packed RGB float32 values length = size^3 * 3 */
  data: Float32Array;
  builtin?: boolean;
  favorite?: boolean;
  description?: string;
  warnings?: string[];
}

export interface SerializedCubeLut {
  id: string;
  name: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** Base64 or regular array for persistence */
  data: number[];
  favorite?: boolean;
  description?: string;
}

export interface CurvePoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface ColorWheelValue {
  /** Hue in degrees 0..360 */
  h: number;
  /** Strength 0..1 */
  s: number;
  /** Luminance offset -0.5..0.5 */
  l: number;
}

export interface MaskAdjustment {
  id: string;
  type: "linear" | "radial";
  label: string;
  enabled: boolean;
  /** Normalized 0..1 center/anchor */
  x: number;
  y: number;
  /** Linear angle in degrees or radial radius */
  angle: number;
  radius: number;
  feather: number;
  exposure: number;
  saturation: number;
  contrast: number;
  invert?: boolean;
}

export interface GradingState {
  exposure: number; // -2..2 EV
  contrast: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  temperature: number; // -100..100
  tint: number; // -100..100
  saturation: number; // -100..100
  vibrance: number; // -100..100
  sharpen: number; // 0..100
  vignette: number; // 0..100
  grain: number; // 0..100
  splitShadowHue: number; // 0..360
  splitShadowSat: number; // 0..100
  splitHighlightHue: number; // 0..360
  splitHighlightSat: number; // 0..100
  splitBalance: number; // -100..100
  wheels: {
    shadows: ColorWheelValue;
    midtones: ColorWheelValue;
    highlights: ColorWheelValue;
  };
  curve: {
    master: CurvePoint[];
    r: CurvePoint[];
    g: CurvePoint[];
    b: CurvePoint[];
  };
  lutId: string | null;
  lutIntensity: number; // 0..100
  lutEnabled: boolean;
  masks: MaskAdjustment[];
  transform: {
    rotate90: number; // 0,1,2,3
    straighten: number; // -45..45
    flipH: boolean;
    flipV: boolean;
    cropAspect: "free" | "4:3" | "16:9" | "1:1" | "3:2";
  };
}

export interface SavedPreset {
  id: string;
  name: string;
  createdAt: string;
  source: "manual" | "reference" | "ai";
  grading: GradingState;
}

export interface GalleryItem {
  id: string;
  kind: "photo" | "video" | "stacked";
  name: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: string;
  blob: Blob;
  thumbnailDataUrl: string;
  durationSec?: number;
  favorite: boolean;
  edited: boolean;
  parentId?: string;
  deviceLabel?: string;
  lutName?: string;
  sourceNote?: string;
  settingsSnapshot?: {
    iso?: number;
    exposureTime?: number;
    exposureCompensation?: number;
    zoom?: number;
    aspectRatio?: string;
    frameCount?: number;
  };
  gradingState?: GradingState;
}

export interface AppSettings {
  defaultGrid: GridOverlayType;
  defaultFramingMask: FramingMaskType;
  framingMaskOpacity: number; // 0.25..0.95
  showHorizon: boolean;
  showHistogram: boolean;
  showZebras: boolean;
  showPeaking: boolean;
  mirrorFrontCamera: boolean;
  defaultExportFormat: "image/jpeg" | "image/png" | "image/webp";
  defaultExportQuality: number;
  aiQuality: AiQualityPreset;
  cloudAiConsentGiven: boolean;
  targetDeviceNote: string;
}

export interface PaletteSwatch {
  hex: string;
  rgb: [number, number, number];
  weight: number;
}

export interface ReferenceAnalysisResult {
  palette: PaletteSwatch[];
  meanLuminance: number;
  shadowLuma: number;
  midtoneLuma: number;
  highlightLuma: number;
  contrastSpread: number;
  avgSaturation: number;
  whiteBalanceShift: { temp: number; tint: number };
  suggestedGrading: GradingState;
  skinToneRisk: "low" | "moderate" | "high";
}

export interface SceneAiResponse {
  scene: string;
  confidenceNote: string;
  lighting: string;
  compositionHints: string[];
  cameraSuggestions: {
    shutterAdvice: string;
    isoAdvice: string;
    exposureCompEV: number;
    framingAdvice: string;
  };
  warnings: string[];
}

export interface LookAiResponse {
  lookName: string;
  moodSummary: string;
  lightingProfile: string;
  paletteNotes: string;
  skinToneProtectionAdvice: string;
  adjustments: {
    exposure: number;
    contrast: number;
    highlights: number;
    shadows: number;
    whites: number;
    blacks: number;
    temperature: number;
    tint: number;
    saturation: number;
    vibrance: number;
    grain: number;
    vignette: number;
    splitShadowHue: number;
    splitShadowSat: number;
    splitHighlightHue: number;
    splitHighlightSat: number;
  };
  caveat: string;
}

export interface CritiqueAiResponse {
  summary: string;
  sharpnessFocus: string;
  exposureDynamicRange: string;
  colorBalance: string;
  framingNotes: string;
  nextSteps: string[];
}
