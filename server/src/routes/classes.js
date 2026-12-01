import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { assessRecordingFile } from '../services/assessPipeline.js';
import { assessmentStore } from '../services/assessmentStore.js';
import { extractProviderOverrides } from '../services/providerHeaders.js';
import { downloadMediaFromUrl, normalizeMediaUrl } from '../services/urlDownloader.js';

const router = express.Router();

const ALLOWED_EXT_RX = /\.(mp4|mov|mkv|webm|avi|mp3|wav|m4a|ogg)$/i;
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 600);
const maxUploadBytes = maxUploadMb * 1024 * 1024;

const upload = multer({
  dest: path.join(os.tmpdir(), 'classpulse-uploads'),
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'transcript') {
      if (/\.(vtt|srt|txt)$/i.test(file.originalname)) return cb(null, true);
      return cb(new Error('Transcript file must be .vtt or .srt.'));
    }
    if (
      ALLOWED_EXT_RX.test(file.originalname) ||
      file.mimetype.startsWith('video/') ||
      file.mimetype.startsWith('audio/')
    ) {
      return cb(null, true);
    }
    return cb(new Error('Unsupported recording format. Allowed: MP4, MOV, WebM, MKV, MP3, WAV, M4A.'));
  }
});

// Ephemeral in-memory job registry; raw files are always deleted on completion or DELETE.
const activeJobs = new Map();

async function cleanupJobFiles(job) {
  if (!job) return;
  if (job.filePath) await fs.unlink(job.filePath).catch(() => {});
  if (job.transcriptPath) await fs.unlink(job.transcriptPath).catch(() => {});
  if (job.tempDir) await fs.rm(job.tempDir, { recursive: true, force: true }).catch(() => {});
  job.filePath = null;
  job.transcriptPath = null;
  job.tempDir = null;
}

const uploadFields = upload.fields([
  { name: 'recording', maxCount: 1 },
  { name: 'transcript', maxCount: 1 }
]);

// POST /api/classes/upload
router.post('/upload', uploadFields, async (req, res, next) => {
  const recordingFile = req.files?.recording?.[0] || null;
  const transcriptFile = req.files?.transcript?.[0] || null;

  try {
    const videoUrl = req.body?.videoUrl?.trim() || '';
    if (!recordingFile && !videoUrl) {
      return res.status(400).json({
        error: 'Please upload a class recording (MP4/MP3/WAV) or provide a recording URL.'
      });
    }

    if (videoUrl) {
      normalizeMediaUrl(videoUrl); // Validate URL format upfront
    }

    let transcriptText = req.body?.transcriptText?.toString() || '';
    if (transcriptFile) {
      transcriptText = await fs.readFile(transcriptFile.path, 'utf8');
      await fs.unlink(transcriptFile.path).catch(() => {});
    }

    const id = crypto.randomUUID();
    const job = {
      id,
      status: 'uploaded',
      progress: 5,
      step: 'Recording staged and ready for analysis',
      sourceName: recordingFile?.originalname || videoUrl,
      filePath: recordingFile?.path || null,
      videoUrl: recordingFile ? '' : videoUrl,
      transcriptText,
      tempDir: null,
      report: null,
      error: null,
      createdAt: new Date().toISOString()
    };

    activeJobs.set(id, job);

    return res.status(201).json({
      id,
      status: job.status,
      sourceName: job.sourceName,
      sizeBytes: recordingFile?.size || null
    });
  } catch (err) {
    if (recordingFile?.path) await fs.unlink(recordingFile.path).catch(() => {});
    if (transcriptFile?.path) await fs.unlink(transcriptFile.path).catch(() => {});
    return next(err);
  }
});

// POST /api/classes/:id/analyze
router.post('/:id/analyze', async (req, res) => {
  const job = activeJobs.get(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Class upload job not found or expired.' });
  }
  if (job.status === 'processing') {
    return res.status(202).json({ id: job.id, status: job.status, progress: job.progress, step: job.step });
  }

  const providerOverrides = extractProviderOverrides(req);
  job.status = 'processing';
  job.progress = 8;
  job.step = job.videoUrl ? 'Downloading recording from link' : 'Starting multimodal analysis';
  job.error = null;

  // Run pipeline asynchronously so long 45-90 min recordings never hit HTTP request timeouts
  (async () => {
    try {
      let targetPath = job.filePath;
      if (!targetPath && job.videoUrl) {
        job.tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'classpulse-url-'));
        const downloaded = await downloadMediaFromUrl(job.videoUrl, job.tempDir, maxUploadBytes);
        targetPath = downloaded.filePath;
      }

      const result = await assessRecordingFile(targetPath, {
        sourceName: job.sourceName,
        transcriptText: job.transcriptText,
        providerOverrides,
        onProgress: (progress, step) => {
          job.progress = progress;
          job.step = step;
        }
      });

      const fullReport = {
        id: job.id,
        createdAt: job.createdAt,
        ...result
      };

      await assessmentStore.save(fullReport);
      job.report = fullReport;
      job.status = 'completed';
      job.progress = 100;
      job.step = 'Assessment complete';
    } catch (err) {
      job.status = 'failed';
      job.error = err.message || 'Analysis failed.';
      job.step = 'Failed';
    } finally {
      await cleanupJobFiles(job);
    }
  })();

  return res.status(202).json({
    id: job.id,
    status: job.status,
    progress: job.progress,
    step: job.step
  });
});

// GET /api/classes/history
router.get('/history', async (_req, res, next) => {
  try {
    const history = await assessmentStore.listHistory();
    res.json({ items: history });
  } catch (err) {
    next(err);
  }
});

// GET /api/classes/:id/status
router.get('/:id/status', async (req, res, next) => {
  try {
    const job = activeJobs.get(req.params.id);
    if (job) {
      return res.json({
        id: job.id,
        status: job.status,
        progress: job.progress,
        step: job.step,
        error: job.error
      });
    }

    const saved = await assessmentStore.getById(req.params.id);
    if (saved) {
      return res.json({
        id: saved.id,
        status: 'completed',
        progress: 100,
        step: 'Assessment complete',
        error: null
      });
    }

    return res.status(404).json({ error: 'Assessment job not found.' });
  } catch (err) {
    return next(err);
  }
});

// GET /api/classes/:id/report
router.get('/:id/report', async (req, res, next) => {
  try {
    const job = activeJobs.get(req.params.id);
    if (job) {
      if (job.status === 'failed') {
        return res.status(500).json({ error: job.error || 'Analysis failed.' });
      }
      if (job.status !== 'completed' || !job.report) {
        return res.status(202).json({
          id: job.id,
          status: job.status,
          progress: job.progress,
          step: job.step
        });
      }
      return res.json(job.report);
    }

    const saved = await assessmentStore.getById(req.params.id);
    if (saved) {
      return res.json(saved);
    }

    return res.status(404).json({ error: 'Assessment report not found.' });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/classes/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const job = activeJobs.get(req.params.id);
    if (job) {
      await cleanupJobFiles(job);
      activeJobs.delete(req.params.id);
    }
    const deletedFromStore = await assessmentStore.deleteById(req.params.id);
    if (!job && !deletedFromStore) {
      return res.status(404).json({ error: 'Assessment not found.' });
    }
    return res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    return next(err);
  }
});

export default router;
