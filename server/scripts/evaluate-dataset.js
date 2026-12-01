import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assessRecordingFile } from '../src/services/assessPipeline.js';

const MEDIA_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.mp3', '.wav', '.m4a']);

function parseArgs(argv) {
  const args = { dir: '', telemetryOnly: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir' && argv[i + 1]) {
      args.dir = argv[i + 1];
      i++;
    } else if (argv[i] === '--telemetry-only') {
      args.telemetryOnly = true;
    }
  }
  return args;
}

async function collectMediaFiles(rootDir) {
  const results = [];
  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (MEDIA_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(fullPath);
      }
    }
  }
  await walk(rootDir);
  return results.sort();
}

async function findPairedTranscript(mediaFilePath) {
  const dir = path.dirname(mediaFilePath);
  const base = path.basename(mediaFilePath, path.extname(mediaFilePath)).toLowerCase();
  const token = base.split(/\s+/)[0]; // e.g. "b491" or "demo"
  const entries = await fs.readdir(dir);
  const vttFiles = entries.filter((f) => f.endsWith('.vtt') || f.endsWith('.srt'));

  const exact = vttFiles.find((f) => f.toLowerCase().includes(base.slice(0, 12)));
  const byToken =
    exact ||
    vttFiles.find((f) => {
      const lower = f.toLowerCase();
      if (token === 'demo') {
        const isMalayalam = base.includes('malayalam');
        return lower.includes('demo') && lower.includes(isMalayalam ? 'malayalam' : 'english');
      }
      return lower.startsWith(token);
    });

  if (!byToken) return '';
  return fs.readFile(path.join(dir, byToken), 'utf8');
}

async function main() {
  const { dir, telemetryOnly } = parseArgs(process.argv.slice(2));
  if (!dir) {
    console.error(
      'Usage: npm run eval -- --dir "<path-to-sample-recordings-folder>" [--telemetry-only]'
    );
    process.exit(1);
  }

  const resolvedDir = path.resolve(dir);
  const files = await collectMediaFiles(resolvedDir);
  if (!files.length) {
    console.error(`No media recordings found in: ${resolvedDir}`);
    process.exit(1);
  }

  console.log(
    `Found ${files.length} recording(s) in ${resolvedDir} (mode: ${telemetryOnly ? 'telemetry-only' : 'full-ai'})\n`
  );
  const summaryRows = [];

  for (const filePath of files) {
    const relName = path.relative(resolvedDir, filePath);
    console.log(`Evaluating: ${relName} ...`);
    try {
      const transcriptText = await findPairedTranscript(filePath);
      const res = await assessRecordingFile(filePath, {
        sourceName: relName,
        transcriptText,
        telemetryOnly
      });
      summaryRows.push({
        file: relName,
        min: Number((res.metadata.durationSec / 60).toFixed(1)),
        predicted: res.assessment?.classification || 'TELEMETRY',
        score: res.assessment?.overallScore ?? '-',
        speechPct: `${Math.round(res.telemetry.audio.speechRatio * 100)}%`,
        dynDb: res.telemetry.audio.energyDynamicRangeDb,
        waitPauses: res.telemetry.audio.waitTimePauses,
        deadAir: res.telemetry.audio.deadAirSegments.length,
        staticPct: `${Math.round(res.telemetry.visual.screenFreezeRatio * 100)}%`,
        firstSpchS: res.telemetry.transcript?.firstSpeechSec ?? '-',
        tutorPct: res.telemetry.transcript ? `${res.telemetry.transcript.teacherSharePct}%` : '-',
        students: res.telemetry.transcript?.distinctStudents ?? '-'
      });
    } catch (err) {
      summaryRows.push({
        file: relName,
        predicted: 'ERROR',
        score: '-',
        speechPct: err.message
      });
    }
  }

  console.log('\nCalibration Summary:');
  console.table(summaryRows);
}

main();
