import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { getAvailableProviders } from '../services/aiEvaluator.js';
import { assessRecordingFile } from '../services/assessPipeline.js';
import { extractProviderOverrides } from '../services/providerHeaders.js';
import { downloadMediaFromUrl } from '../services/urlDownloader.js';

const router = express.Router();

const maxUploadMb = Number(process.env.MAX_UPLOAD_MB || 600);
const maxUploadBytes = maxUploadMb * 1024 * 1024;

const upload = multer({
  dest: path.join(os.tmpdir(), 'classpulse-uploads'),
  limits: { fileSize: maxUploadBytes }
});

router.get('/providers', (_req, res) => {
  res.json({
    ...getAvailableProviders(),
    maxUploadMb
  });
});

const uploadFields = upload.fields([
  { name: 'recording', maxCount: 1 },
  { name: 'transcript', maxCount: 1 }
]);

router.post('/assess', uploadFields, async (req, res, next) => {
  let tempDir = null;
  const recordingFile = req.files?.recording?.[0] || null;
  const transcriptFile = req.files?.transcript?.[0] || null;
  const uploadedPath = recordingFile?.path || null;
  const transcriptPath = transcriptFile?.path || null;

  try {
    const videoUrl = req.body?.videoUrl?.trim();
    const providerOverrides = extractProviderOverrides(req);

    let transcriptText = req.body?.transcriptText?.toString() || '';
    if (transcriptPath) {
      transcriptText = await fs.readFile(transcriptPath, 'utf8');
    }

    let targetPath = uploadedPath;
    let sourceName = recordingFile?.originalname || 'uploaded_recording';

    if (!targetPath) {
      if (!videoUrl) {
        return res.status(400).json({
          error: 'Please upload a class recording file or provide a recording URL.'
        });
      }
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'classpulse-url-'));
      const downloaded = await downloadMediaFromUrl(videoUrl, tempDir, maxUploadBytes);
      targetPath = downloaded.filePath;
      sourceName = videoUrl;
    }

    const result = await assessRecordingFile(targetPath, {
      sourceName,
      transcriptText,
      providerOverrides
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  } finally {
    if (uploadedPath) {
      await fs.unlink(uploadedPath).catch(() => {});
    }
    if (transcriptPath) {
      await fs.unlink(transcriptPath).catch(() => {});
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

export default router;
