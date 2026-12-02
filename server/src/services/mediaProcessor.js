import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

const execFileAsync = promisify(execFile);
const ffprobePath = ffprobeStatic.path;

function parseFrameRate(rateStr) {
  if (!rateStr || !rateStr.includes('/')) return Number(rateStr) || 0;
  const [num, den] = rateStr.split('/').map(Number);
  return den ? Number((num / den).toFixed(2)) : 0;
}

/**
 * Probes container metadata, video stream, and audio stream via ffprobe.
 */
export async function probeMedia(filePath) {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath
  ]);

  const parsed = JSON.parse(stdout);
  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationSec = Number(parsed.format?.duration || videoStream?.duration || audioStream?.duration || 0);

  if (!durationSec || durationSec <= 0) {
    throw new Error('Could not determine recording duration. The file may be corrupted or unsupported.');
  }

  return {
    durationSec: Number(durationSec.toFixed(2)),
    sizeBytes: Number(parsed.format?.size || 0),
    formatName: parsed.format?.format_name || 'unknown',
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    video: videoStream
      ? {
          codec: videoStream.codec_name,
          width: videoStream.width,
          height: videoStream.height,
          fps: parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate)
        }
      : null,
    audio: audioStream
      ? {
          codec: audioStream.codec_name,
          sampleRate: Number(audioStream.sample_rate || 0),
          channels: Number(audioStream.channels || 0)
        }
      : null
  };
}

/**
 * Extracts acoustic-analysis WAV and optional compact AI audio in one source decode.
 */
export async function extractAudioArtifacts(filePath, outWavPath, outMp3Path = null) {
  const args = ['-y', '-i', filePath];

  if (outMp3Path) {
    args.push(
      '-filter_complex',
      '[0:a:0]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono,asplit=2[pcm][compressed]',
      '-map',
      '[pcm]',
      '-c:a',
      'pcm_s16le',
      '-f',
      'wav',
      outWavPath,
      '-map',
      '[compressed]',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '24k',
      outMp3Path
    );
  } else {
    args.push('-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', '-acodec', 'pcm_s16le', outWavPath);
  }

  await execFileAsync(ffmpegPath, args, { maxBuffer: 10 * 1024 * 1024 });
  return { wavPath: outWavPath, compactAudioPath: outMp3Path };
}

/**
 * Generates strategic timestamps across opening (rapport/setup), middle (teaching), and closing (wrap-up/HW).
 */
export function buildKeyframeTimestamps(durationSec, count = 6) {
  if (durationSec <= 15) {
    return Array.from({ length: Math.min(4, count) }, (_, i) =>
      Number((((i + 0.5) / Math.min(4, count)) * durationSec).toFixed(1))
    );
  }
  const ratios = [0.015, 0.045, 0.09, 0.18, 0.28, 0.4, 0.52, 0.64, 0.76, 0.86, 0.93, 0.97];
  const selectedCount = Math.min(count, ratios.length);
  const selected =
    selectedCount <= 1
      ? [ratios[Math.floor(ratios.length / 2)]]
      : Array.from({ length: selectedCount }, (_, index) =>
          ratios[Math.round((index * (ratios.length - 1)) / (selectedCount - 1))]
        );
  return selected.map((r) => Number(Math.min(durationSec - 0.5, Math.max(0.5, durationSec * r)).toFixed(1)));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runner() {
    while (nextIdx < items.length) {
      const current = nextIdx++;
      results[current] = await worker(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
  return results;
}

/**
 * Extracts keyframes and low-res PPM motion samples using fast `-ss` input seeking
 * so even 60-90 minute 1080p MP4s complete in seconds.
 */
export async function extractVisualArtifacts(filePath, workDir, durationSec, options = {}) {
  const keyframeCount = options.keyframeCount ?? 6;
  const motionSampleCount = options.motionSampleCount ?? 8;

  const keyframesDir = path.join(workDir, 'keyframes');
  const motionDir = path.join(workDir, 'motion');
  await fs.mkdir(keyframesDir, { recursive: true });
  await fs.mkdir(motionDir, { recursive: true });

  const kfTimestamps = buildKeyframeTimestamps(durationSec, keyframeCount);
  const keyframes = (
    await runWithConcurrency(kfTimestamps, 4, async (ts, idx) => {
      const outPath = path.join(keyframesDir, `kf_${String(idx + 1).padStart(3, '0')}.jpg`);
      await execFileAsync(ffmpegPath, [
        '-y',
        '-ss',
        String(ts),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=640:-2',
        '-q:v',
        '4',
        outPath
      ]);
      const buf = await fs.readFile(outPath);
      return {
        index: idx + 1,
        timestampSec: ts,
        timestampLabel: formatTimestamp(ts),
        mimeType: 'image/jpeg',
        base64: buf.toString('base64')
      };
    })
  ).filter(Boolean);

  const motionTimestamps = Array.from({ length: motionSampleCount }, (_, i) =>
    Number(Math.min(durationSec - 0.5, Math.max(0.5, ((i + 0.5) / motionSampleCount) * durationSec)).toFixed(1))
  );

  const motionFrames = (
    await runWithConcurrency(motionTimestamps, 4, async (ts, idx) => {
      const outPath = path.join(motionDir, `m_${String(idx + 1).padStart(3, '0')}.ppm`);
      await execFileAsync(ffmpegPath, [
        '-y',
        '-ss',
        String(ts),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=64:36',
        outPath
      ]);
      const buf = await fs.readFile(outPath);
      return {
        timestampSec: ts,
        pixels: parsePpmPixels(buf)
      };
    })
  ).filter(Boolean);

  return { keyframes, motionFrames };
}

/**
 * Parses binary PPM (P6) image header to return raw RGB pixel bytes.
 */
export function parsePpmPixels(buffer) {
  let offset = 0;
  let tokens = 0;
  while (offset < buffer.length && tokens < 4) {
    while (
      offset < buffer.length &&
      (buffer[offset] === 0x20 || buffer[offset] === 0x0a || buffer[offset] === 0x0d || buffer[offset] === 0x09)
    ) {
      offset++;
    }
    if (buffer[offset] === 0x23) {
      while (offset < buffer.length && buffer[offset] !== 0x0a) offset++;
      continue;
    }
    while (offset < buffer.length && buffer[offset] > 0x20) {
      offset++;
    }
    tokens++;
  }
  if (offset < buffer.length) offset++;
  return buffer.subarray(offset);
}

export function formatTimestamp(seconds) {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
