import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { z } from 'zod';

const RUBRIC_DIMENSIONS = [
  'Teaching Quality',
  'Student Engagement',
  'Communication',
  'Audio Quality',
  'Class Structure'
];

export const RUBRIC_SCHEMA = z.object({
  classification: z.enum(['Poor', 'Average', 'Good', 'Excellent']),
  overallScore: z.number().min(0).max(100),
  confidence: z.enum(['Low', 'Medium', 'High']),
  executiveSummary: z.string().min(10),
  rubric: z
    .array(
      z.object({
        dimension: z.enum(RUBRIC_DIMENSIONS),
        score: z.number().min(0).max(100),
        evidence: z.string()
      })
    )
    .length(RUBRIC_DIMENSIONS.length)
    .refine(
      (items) => new Set(items.map((item) => item.dimension)).size === RUBRIC_DIMENSIONS.length,
      { message: 'Rubric must include each assessment dimension once.' }
    ),
  strengths: z.array(z.string()).default([]),
  weaknesses: z.array(z.string()).default([]),
  observations: z
    .array(
      z.object({
        timestamp: z.string(),
        modality: z.enum(['Audio', 'Visual', 'Pedagogy']),
        sentiment: z.enum(['positive', 'neutral', 'concern']),
        observation: z.string()
      })
    )
    .min(2),
  misleadingSignalsChecked: z
    .array(
      z.object({
        signal: z.string(),
        interpretation: z.string()
      })
    )
    .default([]),
  actionableImprovements: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
  transcriptHighlights: z.string().default('')
});

/**
 * Normalizes scores (including converting legacy 0-10 rubric items to 0-100 if needed).
 */
export function normalizeAssessment(raw) {
  const parsed = RUBRIC_SCHEMA.parse(raw);
  const overallScore = Math.round(parsed.overallScore);
  const classification =
    overallScore >= 90 ? 'Excellent' : overallScore >= 75 ? 'Good' : overallScore >= 50 ? 'Average' : 'Poor';

  return {
    ...parsed,
    classification,
    overallScore,
    rubric: parsed.rubric.map((r) => ({
      ...r,
      score: Math.round(r.score)
    }))
  };
}

export function resolveProviderConfig(overrides = {}) {
  const strip = (v) => (v || '').toString().trim().replace(/^['"]|['"]$/g, '').trim();
  const requested = strip(overrides.provider || process.env.AI_PROVIDER || 'auto').toLowerCase();
  const geminiKey = strip(overrides.geminiApiKey || process.env.GEMINI_API_KEY);
  const openaiKey = strip(overrides.openaiApiKey || process.env.OPENAI_API_KEY);
  const ollamaModel = strip(overrides.ollamaModel || process.env.OLLAMA_MODEL);
  const ollamaHost = strip(overrides.ollamaHost || process.env.OLLAMA_HOST || 'http://127.0.0.1:11434');

  if (requested === 'gemini' || (requested === 'auto' && geminiKey)) {
    if (!geminiKey) throw new Error('GEMINI_API_KEY is not configured.');
    return {
      provider: 'gemini',
      apiKey: geminiKey,
      model: overrides.model || process.env.GEMINI_MODEL || 'gemini-3.8-flash'
    };
  }

  if (requested === 'openai' || (requested === 'auto' && openaiKey)) {
    if (!openaiKey) throw new Error('OPENAI_API_KEY is not configured.');
    return {
      provider: 'openai',
      apiKey: openaiKey,
      model: overrides.model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
      transcribeModel: process.env.OPENAI_TRANSCRIBE_MODEL || 'whisper-1'
    };
  }

  if (requested === 'ollama' || (requested === 'auto' && ollamaModel)) {
    if (!ollamaModel) throw new Error('OLLAMA_MODEL is not configured.');
    return {
      provider: 'ollama',
      host: ollamaHost,
      model: overrides.model || ollamaModel
    };
  }

  throw new Error(
    'No AI provider configured. Set GEMINI_API_KEY, OPENAI_API_KEY, or OLLAMA_MODEL in server/.env (or configure one in API Settings).'
  );
}

export function getAvailableProviders() {
  return {
    defaultProvider: (process.env.AI_PROVIDER || 'auto').toLowerCase(),
    configured: {
      gemini: Boolean(process.env.GEMINI_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
      ollama: Boolean(process.env.OLLAMA_MODEL)
    }
  };
}

function buildSystemPrompt({ metadata, telemetry, keyframes, transcriptText }) {
  const keyframeIndexText = keyframes
    .map((k) => `- Frame ${k.index} at ${k.timestampLabel} (${k.timestampSec}s)`)
    .join('\n');

  const compactTelemetry = {
    durationSec: metadata.durationSec,
    videoResolution: metadata.video ? `${metadata.video.width}x${metadata.video.height}` : 'none',
    audio: telemetry.audio,
    visual: telemetry.visual,
    transcriptStats: telemetry.transcript || undefined,
    automatedSignalFlags: telemetry.signalFlags
  };

  return `You are an expert online K-12 education evaluator assessing an 8x8 online class recording for children.

Use available audio, transcript, telemetry, and video frames as evidence for five scoring dimensions:
- Teaching Quality: clarity, explanations, examples, and purposeful learning materials or activities.
- Student Engagement: observed questions, student responses, and inclusive turn-taking. Do not infer attention or understanding.
- Communication: intelligibility, pacing, warmth, and useful wait-time.
- Audio Quality: audibility, noise, distortion, or interruptions, only when supported by the available audio or measurements. Silence and speech ratio alone do not establish recording quality.
- Class Structure: introduction/rapport, lesson flow, transitions, conclusion, and homework.
When video is available, use visible teaching materials and tutor visibility as supporting context, not as a separate score. Note camera/background conditions objectively; branding alone does not demonstrate teaching quality. If a modality is unavailable, state that limitation instead of inventing evidence.

CALIBRATION RUBRIC (qualitative human notes; guidance only, not a statistically trained model):
- Excellent (90-100): The supplied Excellent examples describe inclusive one-to-one questioning and an 8x8 background, alongside positive rapport or purposeful lesson engagement (such as topic-related videos), and homework. Look for a strong combination of evidence; do not require every behavior in every class.
- Good (75-89): The supplied Good examples describe a good introduction, inclusion/individual questions, and a visible 8x8 background. One notes a need for more pleasant interaction; another lacks homework. A single such gap should not automatically prevent a Good rating.
- Average (50-74): The supplied Average examples retain strengths such as individual interaction, a background, or homework, but include a notable delivery or setup issue: less energetic/pleasant communication, lighting or background clarity that obscures the tutor, or a missing wrap-up/homework. Weigh severity and combinations against strengths.
- Poor (0-49; the notes call this tier "Weak"): The supplied Weak examples describe a weak opening or conclusion, little rapport or time for new joiners to introduce themselves, low-energy/less pleasant interaction, and/or moving straight into revision without rapport. Camera-off teaching is a significant concern. Judge how often and how much of the class these issues affect.
- Two additional notes are marked as known quality issues but have no explicit tier. They mention a missing background, an obscured face, or weak rapport/pleasantness. Treat these as risks to examine, not labeled examples from which to infer a class score.
- These notes are summaries, not recordings. Assess only evidence actually present in the submitted recording; never claim that a summarized behavior occurred unless you can verify it.
- Individual questions and names can indicate inclusion, but do not require every child to be called by name or repeat children's names in the report. Missing homework, a missing background, or one camera-off moment alone does not determine the overall tier.
- Keep the score and classification consistent: 0-49 Poor, 50-74 Average, 75-89 Good, and 90-100 Excellent.

CRITICAL GUARDRAILS AGAINST MISLEADING SIGNALS & OVERCLAIMING:
1. Question-asking alone can be MISLEADING: assess it alongside rapport, class flow, delivery, and visual setup. A hidden face, poor lighting, missing background, or skipped rapport can be important concerns, but weigh their severity and duration rather than treating one signal as an automatic tier.
2. High speech ratio (>85%) WITHOUT wait-time pauses is NOT good fluency — it often indicates a one-way lecture where children never speak.
3. Short silences (1.5-4.5s) right after a teacher question are POSITIVE wait-time, not dead air; extended silences (>=6s) without activity indicate stalling or disconnection.
4. Language inclusivity: classes may be taught in English, Malayalam, or bilingual code-switching. Do NOT penalize non-English instruction or accents, and remember auto-captions may miss non-English speech.
5. Scientific honesty: If student audio is absent or inaudible, explicitly note in "limitations" that student engagement could not be fully verified rather than inventing student participation. Do NOT claim to detect student attention or comprehension from facial expressions alone.
6. Base every claim ONLY on what you directly observe in the audio/transcript, keyframes, and telemetry. Cite specific MM:SS timestamps. Avoid generic praise or filler, and do not repeat children's names.

RECORDING METADATA & OBJECTIVE TELEMETRY:
${JSON.stringify(compactTelemetry, null, 2)}

KEYFRAME TIMESTAMPS PROVIDED (covering opening, middle teaching, and closing):
${keyframeIndexText || 'No video frames available (audio-only recording).'}

${transcriptText ? `TRANSCRIPT EXCERPTS / SEGMENTS:\n${transcriptText}\n` : ''}

Return ONLY valid JSON matching this exact structure (no markdown fences):
{
  "classification": "Poor" | "Average" | "Good" | "Excellent",
  "overallScore": <integer 0-100>,
  "confidence": "Low" | "Medium" | "High",
  "executiveSummary": "<2-3 specific sentences summarizing why this class earned this tier>",
  "rubric": [
    { "dimension": "Teaching Quality", "score": <integer 0-100>, "evidence": "<timestamped evidence about clarity, explanations, examples, and purposeful materials>" },
    { "dimension": "Student Engagement", "score": <integer 0-100>, "evidence": "<observed questions, responses, and participation; state what cannot be verified>" },
    { "dimension": "Communication", "score": <integer 0-100>, "evidence": "<evidence about intelligibility, pace, warmth, and wait-time>" },
    { "dimension": "Audio Quality", "score": <integer 0-100>, "evidence": "<audibility/noise evidence, or a clear limitation if audio quality cannot be assessed>" },
    { "dimension": "Class Structure", "score": <integer 0-100>, "evidence": "<evidence about opening, lesson flow, conclusion, and homework>" }
  ],
  "strengths": [
    "<specific strength observed in the class>"
  ],
  "weaknesses": [
    "<specific gap or weakness observed in the class>"
  ],
  "observations": [
    { "timestamp": "MM:SS", "modality": "Audio" | "Visual" | "Pedagogy", "sentiment": "positive" | "neutral" | "concern", "observation": "<concrete timestamped observation>" }
  ],
  "misleadingSignalsChecked": [
    { "signal": "<signal name>", "interpretation": "<how you verified whether this signal was genuinely positive or misleading>" }
  ],
  "actionableImprovements": [
    "<concrete next-step recommendation grounded in an observed moment>"
  ],
  "limitations": [
    "<honest limitation of this automated assessment, e.g. audio-only file, missing student mic audio, or sampled keyframes>"
  ],
  "transcriptHighlights": "<brief 3-5 line excerpt or summary of key teacher/student exchanges observed>"
}`;
}

function parseJsonResponse(text) {
  const trimmed = text.trim();
  const unwrapped = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unwrapped);
}

async function evaluateWithGemini({
  config,
  metadata,
  telemetry,
  keyframes,
  compactAudioPath,
  transcriptSummary
}) {
  const ai = new GoogleGenAI({ apiKey: config.apiKey });
  const prompt = buildSystemPrompt({
    metadata,
    telemetry,
    keyframes,
    transcriptText: transcriptSummary?.sampledPromptText || ''
  });

  const parts = [{ text: prompt }];

  // Attach actual audio so Gemini hears tone, enthusiasm, child responses, and audio clarity
  if (compactAudioPath && fs.existsSync(compactAudioPath)) {
    const audioStats = await fsp.stat(compactAudioPath);
    if (audioStats.size <= 18 * 1024 * 1024) {
      const audioBuf = await fsp.readFile(compactAudioPath);
      parts.push({
        inlineData: {
          mimeType: 'audio/mpeg',
          data: audioBuf.toString('base64')
        }
      });
    }
  }

  // Attach evenly spaced keyframes
  for (const kf of keyframes) {
    parts.push({ text: `Keyframe at ${kf.timestampLabel}:` });
    parts.push({
      inlineData: {
        mimeType: kf.mimeType,
        data: kf.base64
      }
    });
  }

  const response = await ai.models.generateContent({
    model: config.model,
    contents: [{ role: 'user', parts }],
    config: {
      temperature: 0.2,
      responseMimeType: 'application/json'
    }
  });

  const rawText = response.text;
  if (!rawText) {
    throw new Error('Gemini returned an empty assessment response.');
  }

  return normalizeAssessment(parseJsonResponse(rawText));
}

async function evaluateWithOpenAI({
  config,
  metadata,
  telemetry,
  keyframes,
  compactAudioPath,
  transcriptSummary
}) {
  const client = new OpenAI({ apiKey: config.apiKey });

  let transcriptText = transcriptSummary?.sampledPromptText || '';
  if (!transcriptText && compactAudioPath && fs.existsSync(compactAudioPath)) {
    const audioStats = await fsp.stat(compactAudioPath);
    if (audioStats.size <= 24 * 1024 * 1024) {
      const transcription = await client.audio.transcriptions.create({
        file: fs.createReadStream(compactAudioPath),
        model: config.transcribeModel,
        response_format: 'verbose_json',
        timestamp_granularities: ['segment']
      });

      if (Array.isArray(transcription.segments) && transcription.segments.length) {
        transcriptText = transcription.segments
          .slice(0, 140)
          .map((seg) => {
            const mins = Math.floor(seg.start / 60);
            const secs = Math.floor(seg.start % 60);
            const label = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
            return `[${label}] ${seg.text.trim()}`;
          })
          .join('\n');
      } else if (transcription.text) {
        transcriptText = transcription.text;
      }
    }
  }

  const prompt = buildSystemPrompt({ metadata, telemetry, keyframes, transcriptText });
  const content = [{ type: 'text', text: prompt }];

  for (const kf of keyframes) {
    content.push({ type: 'text', text: `Keyframe at ${kf.timestampLabel}:` });
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:${kf.mimeType};base64,${kf.base64}`,
        detail: 'low'
      }
    });
  }

  const completion = await client.chat.completions.create({
    model: config.model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content }]
  });

  const rawText = completion.choices?.[0]?.message?.content;
  if (!rawText) {
    throw new Error('OpenAI returned an empty assessment response.');
  }

  return normalizeAssessment(parseJsonResponse(rawText));
}

async function evaluateWithOllama({ config, metadata, telemetry, keyframes, transcriptSummary }) {
  const prompt = buildSystemPrompt({
    metadata,
    telemetry,
    keyframes,
    transcriptText:
      transcriptSummary?.sampledPromptText ||
      '(Local Ollama VLM mode — rely on keyframes and objective acoustic/visual telemetry)'
  });

  const res = await fetch(`${config.host.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      format: 'json',
      messages: [
        {
          role: 'user',
          content: prompt,
          images: keyframes.slice(0, 6).map((k) => k.base64)
        }
      ]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama request failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const rawText = data?.message?.content;
  if (!rawText) {
    throw new Error('Ollama returned an empty response.');
  }

  return normalizeAssessment(parseJsonResponse(rawText));
}

export async function runMultimodalAssessment({
  metadata,
  telemetry,
  keyframes,
  compactAudioPath,
  transcriptSummary = null,
  providerOverrides = {}
}) {
  const config = resolveProviderConfig(providerOverrides);

  let assessment;
  if (config.provider === 'gemini') {
    assessment = await evaluateWithGemini({
      config,
      metadata,
      telemetry,
      keyframes,
      compactAudioPath,
      transcriptSummary
    });
  } else if (config.provider === 'openai') {
    assessment = await evaluateWithOpenAI({
      config,
      metadata,
      telemetry,
      keyframes,
      compactAudioPath,
      transcriptSummary
    });
  } else {
    assessment = await evaluateWithOllama({
      config,
      metadata,
      telemetry,
      keyframes,
      transcriptSummary
    });
  }

  return {
    provider: config.provider,
    model: config.model,
    assessment
  };
}
