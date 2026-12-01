import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import assessRoutes from './routes/assess.js';
import classesRoutes from './routes/classes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function isAuthorized(authHeader, expectedPassword) {
  const match = authHeader.match(/^Basic\s+(.+)$/i);
  if (!match) return false;

  const credentials = Buffer.from(match[1], 'base64').toString('utf8');
  const separator = credentials.indexOf(':');
  if (separator < 0) return false;

  const supplied = Buffer.from(credentials.slice(separator + 1), 'utf8');
  const expected = Buffer.from(expectedPassword, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

export function createApp({ accessPassword = process.env.APP_ACCESS_PASSWORD } = {}) {
  const password = accessPassword?.trim() || '';
  if (process.env.NODE_ENV === 'production' && !password) {
    throw new Error('APP_ACCESS_PASSWORD must be configured in production.');
  }

  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'class-quality-assessor' });
  });

  if (password) {
    app.use((req, res, next) => {
      if (isAuthorized(req.get('authorization') || '', password)) return next();

      res.set('WWW-Authenticate', 'Basic realm="ClassPulse AI", charset="UTF-8"');
      return res.status(401).send('Authentication required.');
    });
  }

  app.use('/api', assessRoutes);
  app.use('/api/classes', classesRoutes);

  // Serve built React frontend in production if present
  const clientDistDir = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      return res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  // Centralized error handler
  app.use((err, _req, res, _next) => {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : err.status || 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Uploaded file exceeds the ${process.env.MAX_UPLOAD_MB || 600} MB limit.`
        : err.message || 'Failed to assess recording.';
    res.status(status).json({ error: message });
  });

  return app;
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const port = Number(process.env.PORT || 4001);
  const app = createApp();
  app.listen(port, () => {
    console.log(`ClassPulse AI backend listening on http://localhost:${port}`);
  });
}
