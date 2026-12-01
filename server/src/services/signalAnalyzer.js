import fs from 'node:fs/promises';
import { formatTimestamp } from './mediaProcessor.js';

/**
 * Finds the PCM 'data' chunk in a WAV buffer, skipping metadata chunks safely.
 */
export function extractPcmSamplesFromWav(wavBuffer) {
  if (wavBuffer.length < 44 || wavBuffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Invalid WAV header.');
  }

  let offset = 12; // Skip 'RIFF' + size + 'WAVE'
  let sampleRate = 16000;
  let channels = 1;
  let bitsPerSample = 16;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ') {
      channels = wavBuffer.readUInt16LE(dataStart + 2);
      sampleRate = wavBuffer.readUInt32LE(dataStart + 4);
      bitsPerSample = wavBuffer.readUInt16LE(dataStart + 14);
    } else if (chunkId === 'data') {
      const dataEnd = Math.min(dataStart + chunkSize, wavBuffer.length);
      const byteCount = dataEnd - dataStart;
      const sampleCount = Math.floor(byteCount / 2);
      const samples = new Int16Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = wavBuffer.readInt16LE(dataStart + i * 2);
      }
      return { samples, sampleRate, channels, bitsPerSample };
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  throw new Error('WAV file missing PCM data chunk.');
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * Pure-JS acoustic & prosodic telemetry from 16kHz mono PCM samples.
 */
export function analyzePcmSamples(samples, sampleRate = 16000) {
  const windowSec = 0.5;
  const windowSize = Math.max(1, Math.floor(sampleRate * windowSec));
  const totalWindows = Math.floor(samples.length / windowSize);

  if (totalWindows === 0) {
    return {
      speechRatio: 0,
      silenceRatio: 1,
      avgLoudnessDb: -60,
      peakLoudnessDb: -60,
      energyDynamicRangeDb: 0,
      waitTimePauses: 0,
      deadAirSegments: [],
      turnsPerMinute: 0,
      windows: []
    };
  }

  const dbValues = [];
  for (let w = 0; w < totalWindows; w++) {
    const start = w * windowSize;
    let sumSq = 0;
    for (let i = 0; i < windowSize; i++) {
      const normalized = samples[start + i] / 32768;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / windowSize);
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -60;
    dbValues.push(Number(Math.max(-60, db).toFixed(2)));
  }

  const sortedDb = [...dbValues].sort((a, b) => a - b);
  const noiseFloorDb = Math.min(-26, Math.max(-55, percentile(sortedDb, 0.15)));
  const speechThresholdDb = Math.max(-42, Math.min(-22, noiseFloorDb + 7.5));

  const windows = dbValues.map((db, idx) => ({
    timeSec: Number((idx * windowSec).toFixed(1)),
    db,
    isSpeech: db >= speechThresholdDb
  }));

  const speechWindows = windows.filter((w) => w.isSpeech);
  const speechRatio = Number((speechWindows.length / windows.length).toFixed(3));
  const silenceRatio = Number((1 - speechRatio).toFixed(3));

  const speechSorted = speechWindows.map((w) => w.db).sort((a, b) => a - b);
  const avgLoudnessDb = speechWindows.length
    ? Number((speechWindows.reduce((acc, w) => acc + w.db, 0) / speechWindows.length).toFixed(1))
    : -60;
  const peakLoudnessDb = speechSorted.length ? Number(speechSorted[speechSorted.length - 1].toFixed(1)) : -60;
  const energyDynamicRangeDb =
    speechSorted.length >= 4
      ? Number((percentile(speechSorted, 0.9) - percentile(speechSorted, 0.2)).toFixed(1))
      : 0;

  // Segment contiguous silences to distinguish healthy wait-time (1.0-4.5s) from dead air (>=6s)
  let waitTimePauses = 0;
  const deadAirSegments = [];
  let silenceStartIdx = null;
  let transitions = 0;

  for (let i = 0; i < windows.length; i++) {
    if (i > 0 && windows[i].isSpeech !== windows[i - 1].isSpeech) {
      transitions++;
    }
    if (!windows[i].isSpeech && silenceStartIdx === null) {
      silenceStartIdx = i;
    } else if (windows[i].isSpeech && silenceStartIdx !== null) {
      const gapSec = (i - silenceStartIdx) * windowSec;
      if (gapSec >= 1.0 && gapSec <= 4.5) {
        waitTimePauses++;
      } else if (gapSec >= 6.0) {
        deadAirSegments.push({
          startSec: Number((silenceStartIdx * windowSec).toFixed(1)),
          startLabel: formatTimestamp(silenceStartIdx * windowSec),
          durationSec: Number(gapSec.toFixed(1))
        });
      }
      silenceStartIdx = null;
    }
  }

  // Handle trailing silence at end of recording
  if (silenceStartIdx !== null) {
    const gapSec = (windows.length - silenceStartIdx) * windowSec;
    if (gapSec >= 6.0) {
      deadAirSegments.push({
        startSec: Number((silenceStartIdx * windowSec).toFixed(1)),
        startLabel: formatTimestamp(silenceStartIdx * windowSec),
        durationSec: Number(gapSec.toFixed(1))
      });
    }
  }

  const durationMin = Math.max((windows.length * windowSec) / 60, 0.1);
  const turnsPerMinute = Number(((transitions / 2) / durationMin).toFixed(1));

  return {
    noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
    speechThresholdDb: Number(speechThresholdDb.toFixed(1)),
    speechRatio,
    silenceRatio,
    avgLoudnessDb,
    peakLoudnessDb,
    energyDynamicRangeDb,
    waitTimePauses,
    deadAirSegments,
    turnsPerMinute,
    windows
  };
}

/**
 * Computes frame-to-frame visual change scores from 64x36 raw RGB PPM buffers.
 */
export function analyzeVisualMotion(motionFrames, durationSec) {
  if (!motionFrames || motionFrames.length < 2) {
    return {
      avgVisualChange: 0,
      maxVisualChange: 0,
      screenFreezeRatio: 1,
      sceneTransitions: 0,
      sceneTransitionsPerMin: 0,
      samples: []
    };
  }

  const diffs = [];
  for (let i = 1; i < motionFrames.length; i++) {
    const prev = motionFrames[i - 1].pixels;
    const curr = motionFrames[i].pixels;
    const len = Math.min(prev.length, curr.length);
    if (!len) continue;

    let sumDiff = 0;
    for (let p = 0; p < len; p++) {
      sumDiff += Math.abs(curr[p] - prev[p]);
    }
    const changePct = Number(((sumDiff / (len * 255)) * 100).toFixed(2));
    diffs.push({
      timestampSec: motionFrames[i].timestampSec,
      changePct
    });
  }

  if (!diffs.length) {
    return {
      avgVisualChange: 0,
      maxVisualChange: 0,
      screenFreezeRatio: 1,
      sceneTransitions: 0,
      sceneTransitionsPerMin: 0,
      samples: []
    };
  }

  const avgVisualChange = Number(
    (diffs.reduce((a, d) => a + d.changePct, 0) / diffs.length).toFixed(2)
  );
  const maxVisualChange = Number(Math.max(...diffs.map((d) => d.changePct)).toFixed(2));
  const frozenCount = diffs.filter((d) => d.changePct < 0.8).length;
  const screenFreezeRatio = Number((frozenCount / diffs.length).toFixed(3));
  const sceneTransitions = diffs.filter((d) => d.changePct >= 10).length;
  const durationMin = Math.max(durationSec / 60, 0.1);

  return {
    avgVisualChange,
    maxVisualChange,
    screenFreezeRatio,
    sceneTransitions,
    sceneTransitionsPerMin: Number((sceneTransitions / durationMin).toFixed(1)),
    samples: diffs
  };
}

/**
 * Combines audio + visual + optional VTT transcript telemetry into timeline buckets and misleading-signal flags.
 */
export async function buildTelemetryReport({
  wavPath,
  motionFrames,
  durationSec,
  hasAudio,
  hasVideo,
  transcriptSummary = null
}) {
  let audioMetrics = {
    speechRatio: 0,
    silenceRatio: 1,
    avgLoudnessDb: -60,
    peakLoudnessDb: -60,
    energyDynamicRangeDb: 0,
    waitTimePauses: 0,
    deadAirSegments: [],
    turnsPerMinute: 0,
    windows: []
  };

  if (hasAudio && wavPath) {
    const wavBuf = await fs.readFile(wavPath);
    const { samples, sampleRate } = extractPcmSamplesFromWav(wavBuf);
    audioMetrics = analyzePcmSamples(samples, sampleRate);
  }

  const visualMetrics = hasVideo
    ? analyzeVisualMotion(motionFrames, durationSec)
    : {
        avgVisualChange: 0,
        maxVisualChange: 0,
        screenFreezeRatio: 1,
        sceneTransitions: 0,
        sceneTransitionsPerMin: 0,
        samples: []
      };

  // Downsample into 24 timeline buckets for UI visualization
  const bucketCount = 24;
  const bucketDur = Math.max(durationSec / bucketCount, 0.5);
  const timeline = [];

  for (let b = 0; b < bucketCount; b++) {
    const start = b * bucketDur;
    const end = (b + 1) * bucketDur;
    const mid = (start + end) / 2;

    const audioInBucket = audioMetrics.windows.filter((w) => w.timeSec >= start && w.timeSec < end);
    const avgDb = audioInBucket.length
      ? audioInBucket.reduce((acc, w) => acc + w.db, 0) / audioInBucket.length
      : -60;
    const energyNorm = Math.round(Math.max(0, Math.min(100, ((avgDb + 55) / 45) * 100)));
    const speechFrac = audioInBucket.length
      ? audioInBucket.filter((w) => w.isSpeech).length / audioInBucket.length
      : 0;

    const visInBucket = visualMetrics.samples.filter(
      (s) => s.timestampSec >= start && s.timestampSec < end
    );
    const visChange = visInBucket.length
      ? Math.min(100, Math.round((visInBucket.reduce((a, s) => a + s.changePct, 0) / visInBucket.length) * 3))
      : 0;

    timeline.push({
      timeSec: Number(mid.toFixed(1)),
      label: formatTimestamp(mid),
      energyNorm,
      isSpeech: speechFrac >= 0.4,
      visualChange: visChange
    });
  }

  // Misleading-signal & diagnostic flags
  const signalFlags = [];
  if (!hasAudio || audioMetrics.speechRatio < 0.08) {
    signalFlags.push({
      type: 'warning',
      signal: 'Minimal or Missing Speech',
      detail: 'Very little vocal activity detected; check microphone audio or extended silence.'
    });
  } else {
    if (audioMetrics.speechRatio > 0.86 && audioMetrics.waitTimePauses < 2) {
      signalFlags.push({
        type: 'misleading',
        signal: 'Continuous Speech Without Wait-Time',
        detail: `Speech occupies ${Math.round(audioMetrics.speechRatio * 100)}% of the class with very few 1-4.5s pauses. High fluency can mask a one-way lecture with low child participation.`
      });
    }
    if (audioMetrics.energyDynamicRangeDb < 4.5) {
      signalFlags.push({
        type: 'warning',
        signal: 'Low Vocal Dynamic Range',
        detail: `Vocal energy varies by only ${audioMetrics.energyDynamicRangeDb} dB, which may sound flat or low-energy to young learners.`
      });
    }
    if (audioMetrics.deadAirSegments.length > 0) {
      const timestamps = audioMetrics.deadAirSegments
        .slice(0, 4)
        .map((d) => `${d.startLabel} (${d.durationSec}s)`)
        .join(', ');
      signalFlags.push({
        type: 'warning',
        signal: 'Extended Dead-Air Gaps',
        detail: `Detected ${audioMetrics.deadAirSegments.length} silence(s) >= 6s at ${timestamps}.`
      });
    }
  }

  if (hasVideo) {
    if (visualMetrics.screenFreezeRatio > 0.82) {
      signalFlags.push({
        type: 'misleading',
        signal: 'Mostly Static Visual Feed',
        detail: `${Math.round(visualMetrics.screenFreezeRatio * 100)}% of sampled intervals show near-zero screen change; verify whether slides, whiteboard, or camera engagement were missing.`
      });
    } else if (visualMetrics.sceneTransitionsPerMin > 6) {
      signalFlags.push({
        type: 'misleading',
        signal: 'Rapid Screen/Slide Switching',
        detail: `${visualMetrics.sceneTransitionsPerMin} major visual transitions/min; high screen motion does not automatically mean effective visual pacing.`
      });
    }
  }

  if (transcriptSummary) {
    if (transcriptSummary.firstSpeechSec > 90) {
      signalFlags.push({
        type: 'warning',
        signal: 'Delayed Class Opening',
        detail: `First transcribed speech appears at ${formatTimestamp(transcriptSummary.firstSpeechSec)} (${transcriptSummary.firstSpeechSec}s), suggesting delayed greeting/rapport or untranscribed pre-class speech.`
      });
    }
    if (transcriptSummary.teacherSharePct > 75) {
      signalFlags.push({
        type: 'misleading',
        signal: 'Teacher-Dominated Talk Share',
        detail: `Primary speaker accounts for ${transcriptSummary.teacherSharePct}% of transcribed words across ${transcriptSummary.distinctStudents} participating student(s). Check whether all students were invited individually.`
      });
    }
    if (
      audioMetrics.speechRatio > 0.35 &&
      (transcriptSummary.firstSpeechSec > 180 || transcriptSummary.cueCount < Math.max(10, durationSec / 30))
    ) {
      signalFlags.push({
        type: 'misleading',
        signal: 'Caption Coverage Gap (Possible Non-English Speech)',
        detail: 'Acoustic speech activity is high while VTT captions are sparse or delayed. Do not penalize non-English/multilingual teaching based on incomplete auto-captions.'
      });
    }
  }

  const { windows: _omitWindows, ...audioSummary } = audioMetrics;
  const { samples: _omitSamples, ...visualSummary } = visualMetrics;
  const transcriptMetrics = transcriptSummary
    ? {
        cueCount: transcriptSummary.cueCount,
        speakerCount: transcriptSummary.speakerCount,
        distinctStudents: transcriptSummary.distinctStudents,
        teacherSharePct: transcriptSummary.teacherSharePct,
        firstSpeechSec: transcriptSummary.firstSpeechSec,
        maxGapSec: transcriptSummary.maxGapSec
      }
    : null;

  return {
    audio: audioSummary,
    visual: visualSummary,
    transcript: transcriptMetrics,
    timeline,
    signalFlags
  };
}
