import { formatTimestamp } from './mediaProcessor.js';

function parseCueTime(str) {
  const cleaned = str.trim().replace(',', '.').split(' ')[0];
  const parts = cleaned.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

/**
 * Parses WebVTT (.vtt) or SubRip (.srt) transcript content into speaker-diarized
 * turn metrics and sampled opening/middle/closing excerpts.
 */
export function parseTranscriptFile(rawText) {
  if (!rawText || !rawText.trim()) return null;

  const blocks = rawText.replace(/^\uFEFF/, '').split(/\r?\n\r?\n/);
  const cues = [];
  const speakers = new Map();

  let firstSpeechSec = null;
  let maxGapSec = 0;
  let prevEndSec = null;
  let totalWords = 0;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tsIdx = lines.findIndex((l) => l.includes('-->'));
    if (tsIdx === -1) continue;

    const [startRaw, endRaw] = lines[tsIdx].split('-->');
    const startSec = parseCueTime(startRaw);
    const endSec = parseCueTime(endRaw);

    if (firstSpeechSec === null) firstSpeechSec = startSec;
    if (prevEndSec !== null && startSec - prevEndSec > maxGapSec) {
      maxGapSec = startSec - prevEndSec;
    }
    prevEndSec = Math.max(prevEndSec ?? 0, endSec);

    const body = lines.slice(tsIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (!body) continue;

    const speakerMatch = body.match(/^([^:]{1,42}):\s*(.+)$/);
    const speaker = speakerMatch ? speakerMatch[1].trim() : 'Speaker';
    const text = speakerMatch ? speakerMatch[2].trim() : body;
    const words = text.split(/\s+/).filter(Boolean).length;

    totalWords += words;
    cues.push({
      startSec,
      endSec,
      timestamp: formatTimestamp(startSec),
      speaker,
      text
    });

    const stats = speakers.get(speaker) || { cues: 0, words: 0 };
    stats.cues += 1;
    stats.words += words;
    speakers.set(speaker, stats);
  }

  if (!cues.length) return null;

  const sortedSpeakers = [...speakers.entries()].sort((a, b) => b[1].words - a[1].words);
  const primarySpeaker = sortedSpeakers[0];
  const studentCount = Math.max(0, sortedSpeakers.length - 1);
  const teacherSharePct = primarySpeaker
    ? Math.round((primarySpeaker[1].words / Math.max(1, totalWords)) * 100)
    : 100;

  // Build anonymized or clean excerpts from opening, middle, and closing
  const speakerAlias = new Map();
  sortedSpeakers.forEach(([name], idx) => {
    speakerAlias.set(name, idx === 0 ? 'Tutor' : `Student ${idx}`);
  });

  const formatCue = (c) => `[${c.timestamp}] ${speakerAlias.get(c.speaker) || c.speaker}: ${c.text}`;
  const opening = cues.slice(0, 18).map(formatCue).join('\n');
  const midStart = Math.max(18, Math.floor(cues.length * 0.45));
  const middle = cues.slice(midStart, midStart + 16).map(formatCue).join('\n');
  const closing = cues.slice(Math.max(0, cues.length - 16)).map(formatCue).join('\n');

  return {
    cueCount: cues.length,
    speakerCount: sortedSpeakers.length,
    distinctStudents: studentCount,
    teacherSharePct,
    firstSpeechSec: Math.round(firstSpeechSec ?? 0),
    maxGapSec: Math.round(maxGapSec),
    sampledPromptText: `OPENING EXCERPT:\n${opening}\n\nMID-CLASS EXCERPT:\n${middle}\n\nCLOSING EXCERPT:\n${closing}`
  };
}
