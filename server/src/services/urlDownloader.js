import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const PRIVATE_IPV4_CIDRS = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./
];

export function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    return PRIVATE_IPV4_CIDRS.some((rx) => rx.test(ip));
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    return (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.')
    );
  }
  return true;
}

/**
 * Normalizes common cloud-share links (Google Drive, Dropbox) into direct download URLs.
 */
export function normalizeMediaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format. Please provide a valid http(s) link.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// links are supported.');
  }

  // Convert Google Drive share links -> direct download endpoint
  if (parsed.hostname === 'drive.google.com') {
    const fileMatch = parsed.pathname.match(/\/file\/d\/([^/]+)/);
    const id = fileMatch?.[1] || parsed.searchParams.get('id');
    if (id) {
      return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
    }
  }

  // Convert Dropbox view links -> direct download
  if (parsed.hostname.endsWith('dropbox.com')) {
    parsed.searchParams.delete('raw');
    parsed.searchParams.set('dl', '1');
    return parsed.toString();
  }

  return parsed.toString();
}

async function assertPublicHost(urlString) {
  const { hostname } = new URL(urlString);
  if (hostname === 'localhost' || hostname.endsWith('.local')) {
    throw new Error('Local or internal hostnames are not permitted.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error('Private IP addresses are not permitted.');
    }
    return;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error('Target host resolves to a restricted private network address.');
  }
}

function extensionFromHeaders(contentType = '', finalUrl = '') {
  const lower = contentType.toLowerCase();
  if (lower.includes('mp4')) return '.mp4';
  if (lower.includes('webm')) return '.webm';
  if (lower.includes('quicktime')) return '.mov';
  if (lower.includes('x-matroska')) return '.mkv';
  if (lower.includes('mpeg') || lower.includes('mp3')) return '.mp3';
  if (lower.includes('wav')) return '.wav';
  if (lower.includes('ogg')) return '.ogg';

  try {
    const ext = path.extname(new URL(finalUrl).pathname).toLowerCase();
    if (/^\.(mp4|webm|mov|mkv|avi|mp3|wav|m4a|ogg)$/.test(ext)) {
      return ext;
    }
  } catch {
    // ignore URL parse fallback
  }
  return '.mp4';
}

/**
 * Downloads a remote recording into destDir with SSRF checks and byte-size enforcement.
 */
export async function downloadMediaFromUrl(rawUrl, destDir, maxBytes = 250 * 1024 * 1024) {
  const normalizedUrl = normalizeMediaUrl(rawUrl);
  await assertPublicHost(normalizedUrl);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);

  try {
    const response = await fetch(normalizedUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'ClassPulseAI-Assessor/1.0'
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch recording (HTTP ${response.status}).`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.toLowerCase().includes('text/html')) {
      throw new Error(
        'The URL returned an HTML webpage instead of a media file (it may require login, confirmation, or be a webpage rather than a direct recording link).'
      );
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(
        `Recording exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`
      );
    }

    if (!response.body) {
      throw new Error('Empty response body from recording URL.');
    }

    const ext = extensionFromHeaders(contentType, response.url || normalizedUrl);
    const outPath = path.join(destDir, `remote_recording${ext}`);

    let downloaded = 0;
    const reader = response.body.getReader();
    const byteCheckedStream = new Readable({
      async read() {
        try {
          const { done, value } = await reader.read();
          if (done) {
            this.push(null);
            return;
          }
          downloaded += value.byteLength;
          if (downloaded > maxBytes) {
            this.destroy(
              new Error(
                `Recording stream exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit.`
              )
            );
            return;
          }
          this.push(Buffer.from(value));
        } catch (err) {
          this.destroy(err);
        }
      }
    });

    await pipeline(byteCheckedStream, fs.createWriteStream(outPath));
    return {
      filePath: outPath,
      fileName: path.basename(outPath),
      bytes: downloaded,
      contentType
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Timed out while downloading recording from URL.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
