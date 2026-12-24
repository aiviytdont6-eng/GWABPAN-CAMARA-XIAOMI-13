import type { CubeLut, LiveFxMode, LiveFxOptions, VideoEnhanceOptions } from "../types/camera";
import type { StabilizerVector } from "../video/proStabilizer";

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Packed 2D horizontal strip 3D LUT + Live Video Enhance + Pro Stability affine UV crop
const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform sampler2D u_lut;
uniform float u_lutSize;
uniform float u_intensity;
uniform float u_enabled;
uniform float u_mirror;
uniform float u_split; // 0 = full processed, 0..1 = split wipe position

// Pro Stability UV transform
uniform vec2 u_stabOffset;
uniform float u_stabAngle;
uniform float u_stabZoom;

// Live Video Enhance uniforms
uniform float u_enhanceEnabled;
uniform float u_enhanceDetail;
uniform float u_enhanceShadowLift;
uniform float u_enhanceDenoise;
uniform float u_enhanceVibrance;
uniform vec2 u_texelSize;

// Live Monochrome & Subtle Neon FX uniforms
uniform float u_fxMode; // 0=none, 1=bw_classic, 2=bw_noir, 3=neon_edge, 4=cyber_noir
uniform float u_fxIntensity;

vec3 sampleLut3D(vec3 color) {
  float N = u_lutSize;
  float slice = clamp(color.b, 0.0, 1.0) * (N - 1.0);
  float s0 = floor(slice);
  float s1 = min(N - 1.0, s0 + 1.0);
  float f = slice - s0;

  float uR = (clamp(color.r, 0.0, 1.0) * (N - 1.0) + 0.5) / (N * N);
  float vG = (clamp(color.g, 0.0, 1.0) * (N - 1.0) + 0.5) / N;

  vec3 c0 = texture2D(u_lut, vec2(s0 / N + uR, vG)).rgb;
  vec3 c1 = texture2D(u_lut, vec2(s1 / N + uR, vG)).rgb;
  return mix(c0, c1, f);
}

vec2 computeStableUv(vec2 rawUv) {
  vec2 uv = vec2(u_mirror > 0.5 ? 1.0 - rawUv.x : rawUv.x, rawUv.y);
  if (u_stabZoom <= 1.0001 && abs(u_stabAngle) < 0.0001) {
    return uv;
  }
  vec2 centered = uv - 0.5;
  centered /= max(1.0, u_stabZoom);
  float c = cos(u_stabAngle);
  float s = sin(u_stabAngle);
  vec2 rotated = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c);
  return clamp(rotated + 0.5 + u_stabOffset, 0.0, 1.0);
}

vec3 applyVideoEnhance(vec3 col, vec2 uv) {
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);

  vec3 n1 = texture2D(u_tex, clamp(uv + dx, 0.0, 1.0)).rgb;
  vec3 n2 = texture2D(u_tex, clamp(uv - dx, 0.0, 1.0)).rgb;
  vec3 n3 = texture2D(u_tex, clamp(uv + dy, 0.0, 1.0)).rgb;
  vec3 n4 = texture2D(u_tex, clamp(uv - dy, 0.0, 1.0)).rgb;
  vec3 blur = (n1 + n2 + n3 + n4) * 0.25;

  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

  // Adaptive low-luma denoise (preserves bright edges while smoothing shadow noise)
  if (u_enhanceDenoise > 0.001) {
    float diff = length(col - blur);
    float edgeProtect = 1.0 - smoothstep(0.03, 0.16, diff);
    float shadowMask = 1.0 - smoothstep(0.08, 0.65, luma);
    col = mix(col, blur, u_enhanceDenoise * edgeProtect * (0.35 + 0.65 * shadowMask));
  }

  // Highlight-safe shadow lift & tonal contrast
  if (u_enhanceShadowLift > 0.001) {
    float shWeight = pow(1.0 - clamp(luma, 0.0, 1.0), 2.1);
    col += col * (u_enhanceShadowLift * 0.65 * shWeight);
    col = clamp(col, 0.0, 1.0);
  }

  // Micro-contrast / detail sharpening
  if (u_enhanceDetail > 0.001) {
    vec3 highPass = col - blur;
    col = clamp(col + highPass * (u_enhanceDetail * 1.45), 0.0, 1.0);
  }

  // Skin-safe vibrance
  if (u_enhanceVibrance > 0.001) {
    float y = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float sat = maxC - minC;
    float vib = u_enhanceVibrance * 0.55 * (1.0 - sat);
    col = clamp(mix(vec3(y), col, 1.0 + vib), 0.0, 1.0);
  }

  return col;
}

vec3 applyLiveFx(vec3 col, vec2 uv) {
  if (u_fxMode < 0.5 || u_fxIntensity <= 0.001) {
    return col;
  }

  vec3 orig = col;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 result = col;

  if (u_fxMode < 1.5) {
    // 1: B&W Classic (Crisp luminance monochrome with subtle S-curve)
    float s = smoothstep(0.03, 0.97, luma);
    float bw = mix(luma, s, 0.38);
    result = vec3(bw);
  } else if (u_fxMode < 2.5) {
    // 2: B&W Noir Film (Deep shadows + silver halide midtone pop)
    float noir = pow(clamp(luma, 0.0, 1.0), 1.15);
    noir = smoothstep(0.06, 0.94, noir);
    result = vec3(noir);
  } else {
    // Edge magnitude & highlight energy for subtle Neon Halation / Edge glow
    vec2 dx = vec2(u_texelSize.x * 1.5, 0.0);
    vec2 dy = vec2(0.0, u_texelSize.y * 1.5);
    float lR = dot(texture2D(u_tex, clamp(uv + dx, 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lL = dot(texture2D(u_tex, clamp(uv - dx, 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lU = dot(texture2D(u_tex, clamp(uv + dy, 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lD = dot(texture2D(u_tex, clamp(uv - dy, 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float edge = clamp((abs(lR - lL) + abs(lU - lD)) * 2.4, 0.0, 1.0);
    float hiGlow = smoothstep(0.72, 1.0, luma);
    vec3 neonTint = mix(vec3(0.0, 0.94, 1.0), vec3(1.0, 0.18, 0.58), smoothstep(0.35, 0.85, col.r - col.b + 0.5));

    if (u_fxMode < 3.5) {
      // 3: Subtle Neon Edge & Highlight Bloom over natural color
      result = clamp(col + neonTint * (edge * 0.28 + hiGlow * 0.2), 0.0, 1.0);
    } else {
      // 4: Cyber Noir (Crisp B&W Noir + subtle electric cyan/magenta neon edge/highlight accent)
      float noir = smoothstep(0.05, 0.95, pow(clamp(luma, 0.0, 1.0), 1.12));
      vec3 mono = vec3(noir * 0.94);
      result = clamp(mono + neonTint * (edge * 0.38 + hiGlow * 0.24), 0.0, 1.0);
    }
  }

  return mix(orig, result, u_fxIntensity);
}

void main() {
  vec2 uv = computeStableUv(v_uv);
  vec4 base = texture2D(u_tex, uv);

  // Split wipe shows raw unenhanced/ungraded input on the left side
  if (u_split > 0.001 && v_uv.x < u_split) {
    gl_FragColor = base;
    return;
  }

  vec3 col = base.rgb;
  if (u_enhanceEnabled > 0.5) {
    col = applyVideoEnhance(col, uv);
  }

  if (u_enabled > 0.5 && u_intensity > 0.001) {
    vec3 graded = sampleLut3D(col);
    col = mix(col, graded, u_intensity);
  }

  col = applyLiveFx(col, uv);

  gl_FragColor = vec4(col, 1.0);
}
`;

export interface WebGlLutCapabilities {
  webglSupported: boolean;
  renderer: string;
  maxTextureSize: number;
}

export function probeWebGlCapabilities(): WebGlLutCapabilities {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl") || c.getContext("experimental-webgl");
    if (!gl || !(gl instanceof WebGLRenderingContext)) {
      return { webglSupported: false, renderer: "Unavailable", maxTextureSize: 0 };
    }
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    return { webglSupported: true, renderer, maxTextureSize };
  } catch {
    return { webglSupported: false, renderer: "Unavailable", maxTextureSize: 0 };
  }
}

export class WebGlLutRenderer {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private videoTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private lutSize = 17;
  private currentLutId = "";
  private lastVideoTime = -1;
  private uniforms: {
    tex: WebGLUniformLocation | null;
    lut: WebGLUniformLocation | null;
    lutSize: WebGLUniformLocation | null;
    intensity: WebGLUniformLocation | null;
    enabled: WebGLUniformLocation | null;
    mirror: WebGLUniformLocation | null;
    split: WebGLUniformLocation | null;
    stabOffset: WebGLUniformLocation | null;
    stabAngle: WebGLUniformLocation | null;
    stabZoom: WebGLUniformLocation | null;
    enhanceEnabled: WebGLUniformLocation | null;
    enhanceDetail: WebGLUniformLocation | null;
    enhanceShadowLift: WebGLUniformLocation | null;
    enhanceDenoise: WebGLUniformLocation | null;
    enhanceVibrance: WebGLUniformLocation | null;
    texelSize: WebGLUniformLocation | null;
    fxMode: WebGLUniformLocation | null;
    fxIntensity: WebGLUniformLocation | null;
  };

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl", {
      preserveDrawingBuffer: true,
      alpha: false,
      antialias: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("WebGL is unavailable on this browser/device.");
    }
    this.gl = gl;

    const vs = this.compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const program = gl.createProgram();
    if (!program) throw new Error("Failed to create WebGL program.");
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "Shader link failed.");
    }
    this.program = program;
    gl.useProgram(program);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const vTex = gl.createTexture();
    const lTex = gl.createTexture();
    if (!vTex || !lTex) throw new Error("Failed to allocate WebGL textures.");
    this.videoTex = vTex;
    this.lutTex = lTex;

    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.uniforms = {
      tex: gl.getUniformLocation(program, "u_tex"),
      lut: gl.getUniformLocation(program, "u_lut"),
      lutSize: gl.getUniformLocation(program, "u_lutSize"),
      intensity: gl.getUniformLocation(program, "u_intensity"),
      enabled: gl.getUniformLocation(program, "u_enabled"),
      mirror: gl.getUniformLocation(program, "u_mirror"),
      split: gl.getUniformLocation(program, "u_split"),
      stabOffset: gl.getUniformLocation(program, "u_stabOffset"),
      stabAngle: gl.getUniformLocation(program, "u_stabAngle"),
      stabZoom: gl.getUniformLocation(program, "u_stabZoom"),
      enhanceEnabled: gl.getUniformLocation(program, "u_enhanceEnabled"),
      enhanceDetail: gl.getUniformLocation(program, "u_enhanceDetail"),
      enhanceShadowLift: gl.getUniformLocation(program, "u_enhanceShadowLift"),
      enhanceDenoise: gl.getUniformLocation(program, "u_enhanceDenoise"),
      enhanceVibrance: gl.getUniformLocation(program, "u_enhanceVibrance"),
      texelSize: gl.getUniformLocation(program, "u_texelSize"),
      fxMode: gl.getUniformLocation(program, "u_fxMode"),
      fxIntensity: gl.getUniformLocation(program, "u_fxIntensity"),
    };

    gl.uniform1i(this.uniforms.tex, 0);
    gl.uniform1i(this.uniforms.lut, 1);
  }

  private compile(type: number, src: string): WebGLShader {
    const sh = this.gl.createShader(type);
    if (!sh) throw new Error("Failed to create shader.");
    this.gl.shaderSource(sh, src);
    this.gl.compileShader(sh);
    if (!this.gl.getShaderParameter(sh, this.gl.COMPILE_STATUS)) {
      throw new Error(this.gl.getShaderInfoLog(sh) || "Shader compile error.");
    }
    return sh;
  }

  uploadLut(lut: CubeLut): void {
    if (this.currentLutId === lut.id) return;
    const gl = this.gl;
    const n = lut.size;
    const width = n * n;
    const height = n;
    const pixels = new Uint8Array(width * height * 4);
    for (let b = 0; b < n; b++) {
      for (let g = 0; g < n; g++) {
        for (let r = 0; r < n; r++) {
          const srcIdx = ((b * n + g) * n + r) * 3;
          const x = b * n + r;
          const y = g;
          const dstIdx = (y * width + x) * 4;
          pixels[dstIdx] = Math.round(Math.min(1, Math.max(0, lut.data[srcIdx])) * 255);
          pixels[dstIdx + 1] = Math.round(Math.min(1, Math.max(0, lut.data[srcIdx + 1])) * 255);
          pixels[dstIdx + 2] = Math.round(Math.min(1, Math.max(0, lut.data[srcIdx + 2])) * 255);
          pixels[dstIdx + 3] = 255;
        }
      }
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    this.lutSize = n;
    this.currentLutId = lut.id;
  }

  /**
   * Returns true if a new frame was uploaded/drawn.
   */
  render(
    source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement,
    options: {
      lut: CubeLut | null;
      enabled: boolean;
      intensity: number; // 0..1
      mirror: boolean;
      split?: number; // 0..1
      enhance?: VideoEnhanceOptions;
      stability?: StabilizerVector;
      liveFx?: LiveFxOptions;
      skipDuplicateVideoFrame?: boolean;
    }
  ): boolean {
    const gl = this.gl;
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
    if (!sw || !sh) return false;

    const isVideo = source instanceof HTMLVideoElement;
    if (options.skipDuplicateVideoFrame && isVideo) {
      if (source.currentTime === this.lastVideoTime && gl.canvas.width === sw && gl.canvas.height === sh) {
        return false;
      }
      this.lastVideoTime = source.currentTime;
    }

    if (gl.canvas.width !== sw || gl.canvas.height !== sh) {
      gl.canvas.width = sw;
      gl.canvas.height = sh;
    }

    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    const hasLut = Boolean(options.lut && options.enabled && options.intensity > 0.001);
    if (options.lut) {
      this.uploadLut(options.lut);
    }

    gl.uniform1f(this.uniforms.lutSize, this.lutSize);
    gl.uniform1f(this.uniforms.intensity, hasLut ? options.intensity : 0);
    gl.uniform1f(this.uniforms.enabled, hasLut ? 1 : 0);
    gl.uniform1f(this.uniforms.mirror, options.mirror ? 1 : 0);
    gl.uniform1f(this.uniforms.split, options.split ?? 0);

    const stab = options.stability;
    gl.uniform2f(this.uniforms.stabOffset, stab?.offsetX ?? 0, stab?.offsetY ?? 0);
    gl.uniform1f(this.uniforms.stabAngle, stab?.rollRad ?? 0);
    gl.uniform1f(this.uniforms.stabZoom, stab?.zoom ?? 1);

    const enh = options.enhance;
    const enhOn = Boolean(enh && enh.enabled && enh.preset !== "off");
    gl.uniform1f(this.uniforms.enhanceEnabled, enhOn ? 1 : 0);
    gl.uniform1f(this.uniforms.enhanceDetail, enhOn ? (enh?.detail ?? 0) / 100 : 0);
    gl.uniform1f(this.uniforms.enhanceShadowLift, enhOn ? (enh?.shadowLift ?? 0) / 100 : 0);
    gl.uniform1f(this.uniforms.enhanceDenoise, enhOn ? (enh?.denoise ?? 0) / 100 : 0);
    gl.uniform1f(this.uniforms.enhanceVibrance, enhOn ? (enh?.vibrance ?? 0) / 100 : 0);
    gl.uniform2f(this.uniforms.texelSize, 1 / sw, 1 / sh);

    const fxModeMap: Record<LiveFxMode, number> = {
      none: 0,
      bw_classic: 1,
      bw_noir: 2,
      neon_edge: 3,
      cyber_noir: 4,
    };
    const fx = options.liveFx;
    gl.uniform1f(this.uniforms.fxMode, fx ? fxModeMap[fx.mode] : 0);
    gl.uniform1f(this.uniforms.fxIntensity, fx && fx.mode !== "none" ? fx.intensity / 100 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }

  dispose(): void {
    this.gl.deleteTexture(this.videoTex);
    this.gl.deleteTexture(this.lutTex);
    this.gl.deleteProgram(this.program);
  }
}
