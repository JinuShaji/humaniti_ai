import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  analyzePcmSamples,
  analyzeVisualMotion,
  extractPcmSamplesFromWav
} from '../src/services/signalAnalyzer.js';
import { isPrivateIp, normalizeMediaUrl } from '../src/services/urlDownloader.js';
import { normalizeAssessment } from '../src/services/aiEvaluator.js';
import { parseTranscriptFile } from '../src/services/vttParser.js';
import { buildKeyframeTimestamps, extractAudioArtifacts } from '../src/services/mediaProcessor.js';
import { AssessmentStore } from '../src/services/assessmentStore.js';
import { createApp } from '../src/index.js';

function createSyntheticWav(samples, sampleRate = 16000) {
  const dataSize = samples.length * 2;
  // Include an extra LIST chunk before data to test chunk-skipping logic
  const listPayload = Buffer.from('INFOtest');
  const buf = Buffer.alloc(12 + 24 + 8 + listPayload.length + 8 + dataSize);
  let off = 0;

  buf.write('RIFF', off); off += 4;
  buf.writeUInt32LE(buf.length - 8, off); off += 4;
  buf.write('WAVE', off); off += 4;

  // fmt chunk
  buf.write('fmt ', off); off += 4;
  buf.writeUInt32LE(16, off); off += 4;
  buf.writeUInt16LE(1, off); off += 2; // PCM
  buf.writeUInt16LE(1, off); off += 2; // mono
  buf.writeUInt32LE(sampleRate, off); off += 4;
  buf.writeUInt32LE(sampleRate * 2, off); off += 4;
  buf.writeUInt16LE(2, off); off += 2;
  buf.writeUInt16LE(16, off); off += 2;

  // LIST chunk
  buf.write('LIST', off); off += 4;
  buf.writeUInt32LE(listPayload.length, off); off += 4;
  listPayload.copy(buf, off); off += listPayload.length;

  // data chunk
  buf.write('data', off); off += 4;
  buf.writeUInt32LE(dataSize, off); off += 4;
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], off + i * 2);
  }
  return buf;
}

test('extractPcmSamplesFromWav skips metadata chunks and extracts PCM', () => {
  const input = new Int16Array([1000, -1000, 2500, -2500]);
  const wav = createSyntheticWav(input);
  const parsed = extractPcmSamplesFromWav(wav);
  assert.equal(parsed.sampleRate, 16000);
  assert.equal(parsed.samples.length, 4);
  assert.equal(parsed.samples[2], 2500);
});

test('extractAudioArtifacts creates analysis WAV and compact AI audio from one input', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-audio-'));
  try {
    const sourcePath = path.join(tmpDir, 'source.wav');
    const wavPath = path.join(tmpDir, 'analysis.wav');
    const mp3Path = path.join(tmpDir, 'compact.mp3');
    await fs.writeFile(sourcePath, createSyntheticWav(new Int16Array(16000).fill(1000)));

    await extractAudioArtifacts(sourcePath, wavPath, mp3Path);

    const wav = await fs.readFile(wavPath);
    const parsed = extractPcmSamplesFromWav(wav);
    assert.equal(parsed.sampleRate, 16000);
    assert.equal(parsed.channels, 1);
    assert.ok(parsed.samples.length >= 15900);
    assert.ok((await fs.stat(mp3Path)).size > 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('analyzePcmSamples distinguishes wait-time pauses from dead-air gaps', () => {
  const sr = 16000;
  const totalSec = 16;
  const samples = new Int16Array(sr * totalSec);

  // 0-3s: speech, 3-5s: 2s wait-time pause, 5-8s: speech, 8-15s: 7s dead-air, 15-16s: speech
  for (let i = 0; i < samples.length; i++) {
    const t = i / sr;
    const isTalking = (t >= 0 && t < 3) || (t >= 5 && t < 8) || (t >= 15 && t < 16);
    samples[i] = isTalking ? Math.round(Math.sin(i * 0.1) * 9000) : 20;
  }

  const metrics = analyzePcmSamples(samples, sr);
  assert.equal(metrics.waitTimePauses, 1);
  assert.equal(metrics.deadAirSegments.length, 1);
  assert.equal(metrics.deadAirSegments[0].durationSec, 7);
  assert.ok(metrics.speechRatio > 0.35 && metrics.speechRatio < 0.55);
});

test('analyzeVisualMotion detects frozen vs transitioning frames', () => {
  const frameA = Buffer.alloc(64 * 36 * 3, 20);
  const frameB = Buffer.alloc(64 * 36 * 3, 20); // identical -> static
  const frameC = Buffer.alloc(64 * 36 * 3, 200); // major slide change

  const vis = analyzeVisualMotion(
    [
      { timestampSec: 1, pixels: frameA },
      { timestampSec: 10, pixels: frameB },
      { timestampSec: 20, pixels: frameC }
    ],
    30
  );

  assert.equal(vis.sceneTransitions, 1);
  assert.equal(vis.screenFreezeRatio, 0.5);
});

test('normalizeMediaUrl converts Google Drive and Dropbox links', () => {
  assert.equal(
    normalizeMediaUrl('https://drive.google.com/file/d/abc123XYZ/view?usp=sharing'),
    'https://drive.google.com/uc?export=download&id=abc123XYZ'
  );
  assert.equal(
    normalizeMediaUrl('https://www.dropbox.com/s/test/class.mp4?dl=0'),
    'https://www.dropbox.com/s/test/class.mp4?dl=1'
  );
});

test('isPrivateIp blocks loopback and RFC1918 addresses', () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('10.0.0.5'), true);
  assert.equal(isPrivateIp('192.168.1.10'), true);
  assert.equal(isPrivateIp('8.8.8.8'), false);
});

test('normalizeAssessment validates five rubric dimensions and keeps tier aligned with score', () => {
  const assessment = {
    classification: 'Good',
    overallScore: 78.6,
    confidence: 'High',
    executiveSummary: 'Clear explanations with steady vocal pacing and interactive prompts.',
    rubric: [
      { dimension: 'Teaching Quality', score: 85.4, evidence: 'Step-by-step example at 01:10.' },
      { dimension: 'Student Engagement', score: 72, evidence: 'Student responds at 02:05.' },
      { dimension: 'Communication', score: 80, evidence: 'Wait-time pauses observed.' },
      { dimension: 'Audio Quality', score: 80, evidence: 'Speech is audible.' },
      { dimension: 'Class Structure', score: 76, evidence: 'The lesson has a clear opening.' }
    ],
    strengths: ['Clear worked example'],
    weaknesses: ['Could involve quiet students more'],
    limitations: ['Sampled 12 keyframes'],
    observations: [
      { timestamp: '01:10', modality: 'Pedagogy', sentiment: 'positive', observation: 'Guided example.' },
      { timestamp: '02:05', modality: 'Audio', sentiment: 'positive', observation: 'Healthy pause.' }
    ]
  };
  const validated = normalizeAssessment(assessment);

  assert.equal(validated.overallScore, 79);
  assert.equal(validated.rubric[0].score, 85);
  assert.equal(validated.classification, 'Good');
  assert.equal(validated.strengths.length, 1);
  assert.equal(validated.limitations.length, 1);

  const scoreBoundaries = [
    [49, 'Poor'],
    [50, 'Average'],
    [74, 'Average'],
    [75, 'Good'],
    [89, 'Good'],
    [90, 'Excellent']
  ];
  for (const [score, expectedClassification] of scoreBoundaries) {
    const result = normalizeAssessment({
      ...assessment,
      classification: 'Poor',
      overallScore: score
    });
    assert.equal(result.classification, expectedClassification, `score ${score}`);
  }
});

test('AssessmentStore saves, strips raw image dataUrls, lists history, and deletes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-store-'));
  try {
    const store = new AssessmentStore(path.join(tmpDir, 'assessments.json'));
    await store.save({
      id: 'job-1',
      createdAt: '2026-12-01T10:00:00.000Z',
      sourceName: 'class_a.mp4',
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      metadata: { durationSec: 1200 },
      keyframes: [{ index: 1, timestampSec: 10, timestampLabel: '00:10', dataUrl: 'data:image/jpeg;base64,secret' }],
      assessment: { classification: 'Excellent', overallScore: 91, confidence: 'High' }
    });

    const history = await store.listHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].classification, 'Excellent');

    const loaded = await store.getById('job-1');
    assert.equal(loaded.keyframes[0].dataUrl, undefined);

    const deleted = await store.deleteById('job-1');
    assert.equal(deleted, true);
    assert.equal((await store.listHistory()).length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('REST /api/classes routes handle upload validation, history, and 404s', async () => {
  const app = createApp();
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const histRes = await fetch(`${base}/api/classes/history`);
    assert.equal(histRes.status, 200);
    const histJson = await histRes.json();
    assert.ok(Array.isArray(histJson.items));

    const emptyUpload = await fetch(`${base}/api/classes/upload`, { method: 'POST' });
    assert.equal(emptyUpload.status, 400);

    const missingStatus = await fetch(`${base}/api/classes/nonexistent-id/status`);
    assert.equal(missingStatus.status, 404);
  } finally {
    srv.close();
  }
});

test('configured access password protects application routes while keeping health checks public', async () => {
  const app = createApp({ accessPassword: 'local-test-password' });
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);

    const denied = await fetch(`${base}/api/classes/history`);
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('www-authenticate'), /Basic/);

    const credentials = Buffer.from('reviewer:local-test-password').toString('base64');
    const allowed = await fetch(`${base}/api/classes/history`, {
      headers: { Authorization: `Basic ${credentials}` }
    });
    assert.equal(allowed.status, 200);
  } finally {
    srv.close();
  }
});

test('parseTranscriptFile extracts speaker balance and opening latency from WebVTT', () => {
  const sampleVtt = `WEBVTT

1
00:00:22.000 --> 00:00:25.000
Ayswarya: Hello everyone, how are you today?

2
00:00:26.000 --> 00:00:28.000
Gautam: I am good ma'am!

3
00:00:30.000 --> 00:00:34.000
Ayswarya: Great, let us welcome our new friend first.`;

  const parsed = parseTranscriptFile(sampleVtt);
  assert.equal(parsed.cueCount, 3);
  assert.equal(parsed.distinctStudents, 1);
  assert.equal(parsed.firstSpeechSec, 22);
  assert.ok(parsed.teacherSharePct > 60);
  assert.match(parsed.sampledPromptText, /OPENING EXCERPT:/);
});

test('buildKeyframeTimestamps covers opening, middle, and closing of long classes', () => {
  const stamps = buildKeyframeTimestamps(3600, 12);
  assert.equal(stamps.length, 12);
  assert.ok(stamps[0] < 120);
  assert.ok(stamps[stamps.length - 1] > 3300);

  const fastStamps = buildKeyframeTimestamps(3600);
  assert.equal(fastStamps.length, 6);
  assert.ok(fastStamps[0] < 120);
  assert.ok(fastStamps[2] > 500);
  assert.ok(fastStamps[fastStamps.length - 1] > 3300);
});
