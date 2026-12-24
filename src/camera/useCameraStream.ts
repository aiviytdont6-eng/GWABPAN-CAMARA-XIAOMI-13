import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ExtendedAudioSettings,
  ExtendedTrackCapabilities,
  ExtendedTrackSettings,
} from "../types/camera";

export interface VideoDeviceInfo {
  deviceId: string;
  label: string;
}

export interface CameraStreamState {
  status: "idle" | "requesting" | "active" | "error";
  errorMessage: string | null;
  stream: MediaStream | null;
  devices: VideoDeviceInfo[];
  activeDeviceId: string | null;
  activeDeviceLabel: string;
  facingMode: "user" | "environment";
  capabilities: ExtendedTrackCapabilities;
  settings: ExtendedTrackSettings;
  audioSettings: ExtendedAudioSettings;
  audioEnabled: boolean;
  startCamera: (opts?: {
    deviceId?: string;
    facingMode?: "user" | "environment";
    width?: number;
    height?: number;
    frameRate?: number;
    audio?: boolean;
    audioSampleRate?: number;
    rawAudioForDsp?: boolean;
  }) => Promise<void>;
  stopCamera: () => void;
  switchFacingMode: () => Promise<void>;
  applyConstraint: (constraint: Record<string, unknown>) => Promise<boolean>;
  refreshDevices: () => Promise<void>;
  setAudioEnabled: (enabled: boolean) => void;
}

export function useCameraStream(): CameraStreamState {
  const [status, setStatus] = useState<"idle" | "requesting" | "active" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<VideoDeviceInfo[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [activeDeviceLabel, setActiveDeviceLabel] = useState<string>("No active camera");
  const [facingMode, setFacingMode] = useState<"user" | "environment">("environment");
  const [capabilities, setCapabilities] = useState<ExtendedTrackCapabilities>({});
  const [settings, setSettings] = useState<ExtendedTrackSettings>({});
  const [audioSettings, setAudioSettings] = useState<ExtendedAudioSettings>({});
  const [audioEnabled, setAudioEnabledState] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list
        .filter((d) => d.kind === "videoinput")
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
      setDevices(cams);
    } catch {
      // ignore
    }
  }, []);

  const syncTrackMeta = useCallback(
    (videoTrack: MediaStreamTrack | undefined, audioTrack?: MediaStreamTrack | undefined) => {
      if (!videoTrack) {
        setCapabilities({});
        setSettings({});
      } else {
        const caps = (
          typeof videoTrack.getCapabilities === "function" ? videoTrack.getCapabilities() : {}
        ) as ExtendedTrackCapabilities;
        const sets = (
          typeof videoTrack.getSettings === "function" ? videoTrack.getSettings() : {}
        ) as ExtendedTrackSettings;
        setCapabilities(caps);
        setSettings(sets);
        if (sets.deviceId) setActiveDeviceId(sets.deviceId);
        setActiveDeviceLabel(videoTrack.label || "Camera");
        if (sets.facingMode === "user" || sets.facingMode === "environment") {
          setFacingMode(sets.facingMode);
        }
      }

      if (audioTrack) {
        const aSets = (
          typeof audioTrack.getSettings === "function" ? audioTrack.getSettings() : {}
        ) as ExtendedAudioSettings;
        setAudioSettings({ ...aSets, label: audioTrack.label || "Microphone" });
      } else if (streamRef.current) {
        const existingAudio = streamRef.current.getAudioTracks()[0];
        if (existingAudio) {
          const aSets = (
            typeof existingAudio.getSettings === "function" ? existingAudio.getSettings() : {}
          ) as ExtendedAudioSettings;
          setAudioSettings({ ...aSets, label: existingAudio.label || "Microphone" });
        } else {
          setAudioSettings({});
        }
      } else {
        setAudioSettings({});
      }
    },
    []
  );

  const startCamera = useCallback(
    async (opts?: {
      deviceId?: string;
      facingMode?: "user" | "environment";
      width?: number;
      height?: number;
      frameRate?: number;
      audio?: boolean;
      audioSampleRate?: number;
      rawAudioForDsp?: boolean;
    }) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setErrorMessage(
          "This browser does not expose camera capture (navigator.mediaDevices.getUserMedia is unavailable). Use HTTPS or a supported modern browser."
        );
        return;
      }

      setStatus("requesting");
      setErrorMessage(null);
      stopTracks();

      const targetFacing = opts?.facingMode ?? facingMode;
      const videoConstraints: MediaTrackConstraints = {
        width: opts?.width ? { ideal: opts.width } : { ideal: 1920 },
        height: opts?.height ? { ideal: opts.height } : { ideal: 1080 },
        ...(opts?.frameRate ? { frameRate: { ideal: opts.frameRate } } : {}),
        ...(opts?.deviceId
          ? { deviceId: { exact: opts.deviceId } }
          : { facingMode: { ideal: targetFacing } }),
      };

      const wantAudio = opts?.audio ?? false;
      const audioConstraint: boolean | MediaTrackConstraints = !wantAudio
        ? false
        : opts?.rawAudioForDsp
        ? {
            sampleRate: { ideal: opts.audioSampleRate ?? 48000 },
            channelCount: { ideal: 2 },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          }
        : {
            sampleRate: { ideal: opts?.audioSampleRate ?? 48000 },
            channelCount: { ideal: 2 },
          };

      try {
        const nextStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: audioConstraint,
        });
        streamRef.current = nextStream;
        setStream(nextStream);
        setAudioEnabledState(wantAudio && nextStream.getAudioTracks().length > 0);
        const vTrack = nextStream.getVideoTracks()[0];
        const aTrack = nextStream.getAudioTracks()[0];
        syncTrackMeta(vTrack, aTrack);
        setStatus("active");
        await refreshDevices();
      } catch (err: unknown) {
        // Fallback if exact device/resolution constraint fails
        try {
          const fallbackStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: wantAudio,
          });
          streamRef.current = fallbackStream;
          setStream(fallbackStream);
          setAudioEnabledState(wantAudio && fallbackStream.getAudioTracks().length > 0);
          syncTrackMeta(
            fallbackStream.getVideoTracks()[0],
            fallbackStream.getAudioTracks()[0]
          );
          setStatus("active");
          await refreshDevices();
        } catch (fallbackErr: unknown) {
          const msg =
            fallbackErr instanceof Error
              ? fallbackErr.name === "NotAllowedError"
                ? "Camera permission denied. Allow camera access in your browser settings to enable live preview."
                : fallbackErr.name === "NotFoundError"
                ? "No camera hardware was detected on this device. You can still upload photos into the Editor, LUT Studio, or AI Lab."
                : fallbackErr.message
              : err instanceof Error
              ? err.message
              : "Unable to start camera stream.";
          setStream(null);
          setAudioSettings({});
          setStatus("error");
          setErrorMessage(msg);
        }
      }
    },
    [facingMode, refreshDevices, stopTracks, syncTrackMeta]
  );

  const stopCamera = useCallback(() => {
    stopTracks();
    setStream(null);
    setStatus("idle");
    setCapabilities({});
    setSettings({});
    setAudioSettings({});
  }, [stopTracks]);

  const switchFacingMode = useCallback(async () => {
    const nextFacing = facingMode === "environment" ? "user" : "environment";
    // If multiple devices are available and no facingMode difference, cycle devices
    if (devices.length > 1) {
      const idx = devices.findIndex((d) => d.deviceId === activeDeviceId);
      const next = devices[(idx + 1) % devices.length];
      setFacingMode(nextFacing);
      await startCamera({ deviceId: next.deviceId, audio: audioEnabled });
      return;
    }
    setFacingMode(nextFacing);
    await startCamera({ facingMode: nextFacing, audio: audioEnabled });
  }, [activeDeviceId, audioEnabled, devices, facingMode, startCamera]);

  const applyConstraint = useCallback(
    async (constraint: Record<string, unknown>): Promise<boolean> => {
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || typeof track.applyConstraints !== "function") return false;
      try {
        await track.applyConstraints({
          advanced: [constraint as MediaTrackConstraintSet],
        });
        syncTrackMeta(track);
        return true;
      } catch {
        try {
          await track.applyConstraints(constraint as MediaTrackConstraints);
          syncTrackMeta(track);
          return true;
        } catch {
          return false;
        }
      }
    },
    [syncTrackMeta]
  );

  const setAudioEnabled = useCallback((enabled: boolean) => {
    const audioTracks = streamRef.current?.getAudioTracks() ?? [];
    for (const t of audioTracks) {
      t.enabled = enabled;
    }
    setAudioEnabledState(enabled && audioTracks.length > 0);
  }, []);

  useEffect(() => {
    refreshDevices();
    return () => {
      stopTracks();
    };
  }, [refreshDevices, stopTracks]);

  return {
    status,
    errorMessage,
    stream,
    devices,
    activeDeviceId,
    activeDeviceLabel,
    facingMode,
    capabilities,
    settings,
    audioSettings,
    audioEnabled,
    startCamera,
    stopCamera,
    switchFacingMode,
    applyConstraint,
    refreshDevices,
    setAudioEnabled,
  };
}
