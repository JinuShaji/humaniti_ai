import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractAudioWav, extractCompactAudio, extractVisualArtifacts, probeMedia } from './mediaProcessor.js';
import { buildTelemetryReport } from './signalAnalyzer.js';
import { runMultimodalAssessment } from './aiEvaluator.js';
import { parseTranscriptFile } from './vttParser.js';

/**
 * Full end-to-end assessment pipeline for a local recording file.
 * Reports stage progress via options.onProgress(pct, stepLabel) and deletes all temp files on exit.
 */
export async function assessRecordingFile(filePath, options = {}) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'classpulse-'));
  const notify = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  try {
    notify(10, 'Probing recording streams & duration');
    const metadata = await probeMedia(filePath);
    const transcriptSummary = options.transcriptText
      ? parseTranscriptFile(options.transcriptText)
      : null;

    notify(28, 'Extracting audio waveforms for acoustic analysis');
    let wavPath = null;
    let compactAudioPath = null;
    if (metadata.hasAudio) {
      wavPath = path.join(workDir, 'audio_16k.wav');
      if (options.telemetryOnly) {
        await extractAudioWav(filePath, wavPath);
      } else {
        compactAudioPath = path.join(workDir, 'audio_compact.mp3');
        await Promise.all([
          extractAudioWav(filePath, wavPath),
          extractCompactAudio(filePath, compactAudioPath)
        ]);
      }
    }

    notify(48, metadata.hasVideo ? 'Sampling opening, middle & closing video frames' : 'Skipping video frames (audio-only)');
    let keyframes = [];
    let motionFrames = [];
    if (metadata.hasVideo) {
      const visual = await extractVisualArtifacts(filePath, workDir, metadata.durationSec, {
        keyframeCount: options.keyframeCount ?? 12,
        motionSampleCount: options.motionSampleCount ?? 24
      });
      keyframes = visual.keyframes;
      motionFrames = visual.motionFrames;
    }

    notify(65, 'Computing vocal pacing, wait-time & visual change telemetry');
    const telemetry = await buildTelemetryReport({
      wavPath,
      motionFrames,
      durationSec: metadata.durationSec,
      hasAudio: metadata.hasAudio,
      hasVideo: metadata.hasVideo,
      transcriptSummary
    });

    if (options.telemetryOnly) {
      notify(100, 'Telemetry complete');
      return {
        analyzedAt: new Date().toISOString(),
        sourceName: options.sourceName || path.basename(filePath),
        metadata,
        telemetry
      };
    }

    notify(80, 'Running multimodal AI rubric evaluation');
    const aiResult = await runMultimodalAssessment({
      metadata,
      telemetry,
      keyframes,
      compactAudioPath,
      transcriptSummary,
      providerOverrides: options.providerOverrides
    });

    notify(100, 'Assessment complete');
    return {
      analyzedAt: new Date().toISOString(),
      sourceName: options.sourceName || path.basename(filePath),
      provider: aiResult.provider,
      model: aiResult.model,
      metadata,
      telemetry,
      keyframes: keyframes.map((k) => ({
        index: k.index,
        timestampSec: k.timestampSec,
        timestampLabel: k.timestampLabel,
        dataUrl: `data:${k.mimeType};base64,${k.base64}`
      })),
      assessment: aiResult.assessment
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
