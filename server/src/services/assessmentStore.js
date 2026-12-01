import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STORE_PATH = path.resolve(__dirname, '../../data/assessments.json');

/**
 * Lightweight JSON-backed repository for assessment reports & metadata.
 * Raw video/audio files and visual frames are NEVER persisted here to protect child privacy.
 */
export class AssessmentStore {
  constructor(storePath = DEFAULT_STORE_PATH) {
    this.storePath = storePath;
    this._writeQueue = Promise.resolve();
  }

  async _readAll() {
    try {
      const raw = await fs.readFile(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async _writeAll(records) {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true });
    const tmpPath = `${this.storePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(records, null, 2), 'utf8');
    await fs.rename(tmpPath, this.storePath);
  }

  _enqueue(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  async listHistory() {
    const records = await this._readAll();
    return records
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        sourceName: r.sourceName,
        durationSec: r.metadata?.durationSec ?? 0,
        classification: r.assessment?.classification ?? 'Unknown',
        overallScore: r.assessment?.overallScore ?? 0,
        confidence: r.assessment?.confidence ?? 'Medium',
        provider: r.provider,
        model: r.model
      }));
  }

  async getById(id) {
    const records = await this._readAll();
    return records.find((r) => r.id === id) || null;
  }

  async save(report) {
    return this._enqueue(async () => {
      const records = await this._readAll();
      // Strip base64 keyframe images before persisting to keep history lightweight & private
      const sanitized = {
        ...report,
        keyframes: (report.keyframes || []).map((k) => ({
          index: k.index,
          timestampSec: k.timestampSec,
          timestampLabel: k.timestampLabel
        }))
      };
      const idx = records.findIndex((r) => r.id === sanitized.id);
      if (idx >= 0) {
        records[idx] = sanitized;
      } else {
        records.push(sanitized);
      }
      await this._writeAll(records);
      return sanitized;
    });
  }

  async deleteById(id) {
    return this._enqueue(async () => {
      const records = await this._readAll();
      const filtered = records.filter((r) => r.id !== id);
      const removed = filtered.length !== records.length;
      if (removed) {
        await this._writeAll(filtered);
      }
      return removed;
    });
  }
}

export const assessmentStore = new AssessmentStore();
