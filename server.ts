import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";

app.use(express.json({ limit: "15mb" }));

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(getGeminiClient()),
  });
});

interface AnalyzeBody {
  imageBase64?: unknown;
  mimeType?: unknown;
  mode?: unknown;
  notes?: unknown;
}

const SCHEMAS = {
  scene: {
    type: "object",
    properties: {
      scene: {
        type: "string",
        description:
          "Primary scene classification: Portrait, Landscape, Night, Sunset / Sunrise, Food, Pet / Animal, Architecture, Document / Text, Sports / Action, Beach / Sky, Night Sky, or Indoor / General.",
      },
      confidenceNote: {
        type: "string",
        description: "Honest brief note about scene certainty and visual cues.",
      },
      lighting: {
        type: "string",
        description: "Assessment of light direction, hardness, contrast, and color temperature.",
      },
      compositionHints: {
        type: "array",
        items: { type: "string" },
        description: "2 to 4 concise, practical composition suggestions as assistive heuristics.",
      },
      cameraSuggestions: {
        type: "object",
        properties: {
          shutterAdvice: { type: "string" },
          isoAdvice: { type: "string" },
          exposureCompEV: { type: "number" },
          framingAdvice: { type: "string" },
        },
        required: ["shutterAdvice", "isoAdvice", "exposureCompEV", "framingAdvice"],
      },
      warnings: {
        type: "array",
        items: { type: "string" },
        description: "Practical warnings such as clipped highlights, motion blur risk, or low-light noise.",
      },
    },
    required: ["scene", "confidenceNote", "lighting", "compositionHints", "cameraSuggestions", "warnings"],
  },
  look: {
    type: "object",
    properties: {
      lookName: { type: "string" },
      moodSummary: { type: "string" },
      lightingProfile: { type: "string" },
      paletteNotes: { type: "string" },
      skinToneProtectionAdvice: { type: "string" },
      adjustments: {
        type: "object",
        properties: {
          exposure: { type: "number", description: "-1.5 to 1.5 EV" },
          contrast: { type: "number", description: "-60 to 60" },
          highlights: { type: "number", description: "-80 to 80" },
          shadows: { type: "number", description: "-80 to 80" },
          whites: { type: "number", description: "-60 to 60" },
          blacks: { type: "number", description: "-60 to 60" },
          temperature: { type: "number", description: "-60 to 60" },
          tint: { type: "number", description: "-50 to 50" },
          saturation: { type: "number", description: "-60 to 60" },
          vibrance: { type: "number", description: "-60 to 60" },
          grain: { type: "number", description: "0 to 50" },
          vignette: { type: "number", description: "0 to 50" },
          splitShadowHue: { type: "number", description: "0 to 360" },
          splitShadowSat: { type: "number", description: "0 to 40" },
          splitHighlightHue: { type: "number", description: "0 to 360" },
          splitHighlightSat: { type: "number", description: "0 to 40" },
        },
        required: [
          "exposure",
          "contrast",
          "highlights",
          "shadows",
          "whites",
          "blacks",
          "temperature",
          "tint",
          "saturation",
          "vibrance",
          "grain",
          "vignette",
          "splitShadowHue",
          "splitShadowSat",
          "splitHighlightHue",
          "splitHighlightSat",
        ],
      },
      caveat: {
        type: "string",
        description: "Honest reminder that color matching adapts differently across lighting and cameras.",
      },
    },
    required: [
      "lookName",
      "moodSummary",
      "lightingProfile",
      "paletteNotes",
      "skinToneProtectionAdvice",
      "adjustments",
      "caveat",
    ],
  },
  critique: {
    type: "object",
    properties: {
      summary: { type: "string" },
      sharpnessFocus: { type: "string" },
      exposureDynamicRange: { type: "string" },
      colorBalance: { type: "string" },
      framingNotes: { type: "string" },
      nextSteps: {
        type: "array",
        items: { type: "string" },
        description: "2 to 4 actionable improvements in camera or editor.",
      },
    },
    required: [
      "summary",
      "sharpnessFocus",
      "exposureDynamicRange",
      "colorBalance",
      "framingNotes",
      "nextSteps",
    ],
  },
} as const;

const PROMPTS = {
  scene:
    "Inspect this single photograph as a candid, technical photography assistant. Classify the primary scene honestly, describe the lighting, provide assistive (non-objective) composition hints, and suggest practical camera settings. Never claim astronomical detail or hardware certainty beyond what is visible.",
  look:
    "Analyze the color grading, tonal distribution, shadow/highlight bias, white balance, contrast, saturation, film grain, and vignette of this reference image. Propose a realistic starting-point color grading preset inside the specified numeric ranges. Be honest that lighting and camera sensors vary, and include skin-tone protection advice.",
  critique:
    "Review this single photograph constructively for sharpness/focus, exposure and dynamic range, color balance, and framing. Avoid arbitrary numeric quality scores; give clear, practical next steps for shooting or non-destructive editing.",
} as const;

app.post("/api/ai/analyze", async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        "Cloud AI analysis is not configured. Add GEMINI_API_KEY in Settings > Secrets to enable opt-in image analysis.",
    });
    return;
  }

  const body = (req.body ?? {}) as AnalyzeBody;
  const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.trim() : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType.trim() : "image/jpeg";
  const mode =
    body.mode === "scene" || body.mode === "look" || body.mode === "critique"
      ? body.mode
      : null;
  const notes = typeof body.notes === "string" ? body.notes.slice(0, 400).trim() : "";

  if (!mode) {
    res.status(400).json({ error: "Invalid analysis mode. Use 'scene', 'look', or 'critique'." });
    return;
  }
  if (!imageBase64 || imageBase64.length < 32) {
    res.status(400).json({ error: "Missing image data." });
    return;
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    res.status(400).json({ error: "Unsupported image MIME type. Use JPEG, PNG, or WebP." });
    return;
  }

  const cleanedBase64 = imageBase64.includes(",")
    ? imageBase64.slice(imageBase64.indexOf(",") + 1)
    : imageBase64;

  const userPrompt = notes ? `${PROMPTS[mode]}\nUser note: ${notes}` : PROMPTS[mode];

  try {
    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      system_instruction:
        "You are a grounded, honest photography and color-grading assistant inside ABHI AI CAMERA. Return strictly structured JSON matching the provided schema. Avoid marketing fluff, fabricated EXIF numbers, or objective numeric scores.",
      input: [
        {
          type: "image",
          mime_type: mimeType,
          data: cleanedBase64,
        },
        {
          type: "text",
          text: userPrompt,
        },
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: SCHEMAS[mode],
      },
      generation_config: {
        thinking_level: "low",
      },
      store: false,
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: "The model returned an empty response." });
      return;
    }

    const parsed = JSON.parse(rawText);
    res.json({
      mode,
      model: "gemini-helium",
      analyzedAt: new Date().toISOString(),
      result: parsed,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to complete cloud image analysis.";
    const status =
      /API_KEY_INVALID|PERMISSION_DENIED/i.test(message)
        ? 403
        : /RESOURCE_EXHAUSTED|429/i.test(message)
        ? 429
        : 500;
    res.status(status).json({ error: message });
  }
});

async function start() {
  if (!isProd) {
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ABHI AI CAMERA server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
