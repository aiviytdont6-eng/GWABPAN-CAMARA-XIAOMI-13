import type { AudioEnhanceOptions } from "../types/camera";

export interface AudioMeterSnapshot {
  inputLevel: number; // 0..1
  outputLevel: number; // 0..1
  inputDb: number;
  outputDb: number;
  actualSampleRate: number;
}

/**
 * Real-time Web Audio DSP graph:
 * Mic -> InputAnalyser -> HighPass(rumble/wind) -> DeMud(260Hz) -> ClarityBell(2.9kHz)
 * -> AirShelf(10kHz) -> Compressor -> MasterGain -> OutputAnalyser -> MediaStreamDestination
 */
export class AudioEnhanceEngine {
  private ctx: AudioContext;
  private source: MediaStreamAudioSourceNode;
  private inputAnalyser: AnalyserNode;
  private outputAnalyser: AnalyserNode;
  private highpass: BiquadFilterNode;
  private deMud: BiquadFilterNode;
  private clarityBell: BiquadFilterNode;
  private airShelf: BiquadFilterNode;
  private compressor: DynamicsCompressorNode;
  private masterGain: GainNode;
  private destination: MediaStreamAudioDestinationNode;
  private inputBins: Uint8Array<ArrayBuffer>;
  private outputBins: Uint8Array<ArrayBuffer>;

  constructor(stream: MediaStream, sampleRateTarget: number) {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: sampleRateTarget, latencyHint: "interactive" });
    } catch {
      ctx = new AudioContext({ latencyHint: "interactive" });
    }
    this.ctx = ctx;

    this.source = ctx.createMediaStreamSource(stream);
    this.inputAnalyser = ctx.createAnalyser();
    this.inputAnalyser.fftSize = 256;
    this.outputAnalyser = ctx.createAnalyser();
    this.outputAnalyser.fftSize = 256;

    this.highpass = ctx.createBiquadFilter();
    this.highpass.type = "highpass";
    this.highpass.frequency.value = 85;
    this.highpass.Q.value = 0.707;

    this.deMud = ctx.createBiquadFilter();
    this.deMud.type = "peaking";
    this.deMud.frequency.value = 260;
    this.deMud.Q.value = 1.1;
    this.deMud.gain.value = 0;

    this.clarityBell = ctx.createBiquadFilter();
    this.clarityBell.type = "peaking";
    this.clarityBell.frequency.value = 2900;
    this.clarityBell.Q.value = 0.9;
    this.clarityBell.gain.value = 0;

    this.airShelf = ctx.createBiquadFilter();
    this.airShelf.type = "highshelf";
    this.airShelf.frequency.value = 9500;
    this.airShelf.gain.value = 0;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 3;
    this.compressor.attack.value = 0.008;
    this.compressor.release.value = 0.16;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 1;

    this.destination = ctx.createMediaStreamDestination();

    this.source.connect(this.inputAnalyser);
    this.inputAnalyser.connect(this.highpass);
    this.highpass.connect(this.deMud);
    this.deMud.connect(this.clarityBell);
    this.clarityBell.connect(this.airShelf);
    this.airShelf.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.outputAnalyser);
    this.outputAnalyser.connect(this.destination);

    this.inputBins = new Uint8Array(new ArrayBuffer(this.inputAnalyser.fftSize));
    this.outputBins = new Uint8Array(new ArrayBuffer(this.outputAnalyser.fftSize));
  }

  get processedStream(): MediaStream {
    return this.destination.stream;
  }

  get actualSampleRate(): number {
    return this.ctx.sampleRate;
  }

  applyOptions(opts: AudioEnhanceOptions): void {
    const t = this.ctx.currentTime;
    if (!opts.enabled || opts.profile === "off") {
      this.highpass.frequency.setTargetAtTime(20, t, 0.02);
      this.deMud.gain.setTargetAtTime(0, t, 0.02);
      this.clarityBell.gain.setTargetAtTime(0, t, 0.02);
      this.airShelf.gain.setTargetAtTime(0, t, 0.02);
      this.compressor.ratio.setTargetAtTime(1, t, 0.02);
      this.compressor.threshold.setTargetAtTime(0, t, 0.02);
      this.masterGain.gain.setTargetAtTime(1, t, 0.02);
      return;
    }

    const c = opts.clarity / 100;
    const n = opts.noiseCut / 100;
    const comp = opts.compression / 100;

    let hpFreq = 75 + n * 75;
    let mudDb = -1.5 * n;
    let presenceDb = 3.2 * c;
    let airDb = 2.0 * c;
    let threshold = -14 - comp * 14;
    let ratio = 1.5 + comp * 4.5;

    if (opts.profile === "wind_cut") {
      hpFreq = 135 + n * 65;
      mudDb = -2.8 * n;
      presenceDb = 2.2 * c;
    } else if (opts.profile === "broadcast") {
      hpFreq = 90 + n * 40;
      mudDb = -2.4;
      presenceDb = 4.2 * c;
      airDb = 2.8 * c;
      threshold = -22;
      ratio = 4.5;
    } else if (opts.profile === "studio_hires") {
      hpFreq = 45 + n * 35;
      mudDb = -1.0;
      presenceDb = 1.8 * c;
      airDb = 3.2 * c;
      threshold = -16;
      ratio = 2.2;
    }

    this.highpass.frequency.setTargetAtTime(hpFreq, t, 0.025);
    this.deMud.gain.setTargetAtTime(mudDb, t, 0.025);
    this.clarityBell.gain.setTargetAtTime(presenceDb, t, 0.025);
    this.airShelf.gain.setTargetAtTime(airDb, t, 0.025);
    this.compressor.threshold.setTargetAtTime(threshold, t, 0.025);
    this.compressor.ratio.setTargetAtTime(ratio, t, 0.025);

    const linearGain = Math.pow(10, opts.gainDb / 20);
    this.masterGain.gain.setTargetAtTime(linearGain, t, 0.025);
  }

  sampleMeter(): AudioMeterSnapshot {
    const computeRms = (analyser: AnalyserNode, buf: Uint8Array<ArrayBuffer>) => {
      analyser.getByteTimeDomainData(buf);
      let sumSq = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / buf.length);
      const db = rms > 1e-4 ? Math.max(-60, 20 * Math.log10(rms)) : -60;
      const level = Math.min(1, Math.max(0, (db + 54) / 54));
      return { rms, db, level };
    };

    const inp = computeRms(this.inputAnalyser, this.inputBins);
    const out = computeRms(this.outputAnalyser, this.outputBins);
    return {
      inputLevel: inp.level,
      outputLevel: out.level,
      inputDb: inp.db,
      outputDb: out.db,
      actualSampleRate: this.ctx.sampleRate,
    };
  }

  dispose(): void {
    try {
      this.source.disconnect();
      this.destination.disconnect();
    } catch {
      // ignore
    }
    this.ctx.close().catch(() => {});
  }
}
