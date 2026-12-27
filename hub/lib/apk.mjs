
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { APK_META_PATH, APK_PATH } from './config.mjs';
import { readJsonFile, sendJson } from './utils.mjs';

let cachedApkKey = '';
let cachedApkSha = '';

async function computeFileSha256(filePath, size, mtimeMs) {
  const key = `${size}:${mtimeMs}`;
  if (cachedApkKey === key && cachedApkSha) return cachedApkSha;
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const rs = createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', resolve);
    rs.on('error', reject);
  });
  cachedApkKey = key;
  cachedApkSha = hash.digest('hex');
  return cachedApkSha;
}

export async function getLatestAppInfo() {
  try {
    const stat = await fs.stat(APK_PATH);
    if (!stat.isFile()) return { available: false };
    const meta = await readJsonFile(APK_META_PATH, {});
    const sha256 = meta.sha256 && meta.size === stat.size
      ? String(meta.sha256)
      : await computeFileSha256(APK_PATH, stat.size, stat.mtimeMs);
    const versionName = String(meta.versionName || '1.0.0');
    const versionCode = Number(meta.versionCode || 1);
    return {
      available: true,
      versionName,
      versionCode,
      size: stat.size,
      builtAt: Number(meta.builtAt || Math.round(stat.mtimeMs)),
      sha256,
      notes: String(meta.notes || '').slice(0, 400),
      downloadPath: `/api/app/apk?v=${versionCode}&sha=${sha256.slice(0, 8)}`,
    };
  } catch {
    return { available: false };
  }
}

export function computeApkDownloadKey(token) {
  return createHmac('sha256', String(token)).update('cca-apk-dl').digest('hex').slice(0, 16);
}

export function isValidDownloadKey(provided, expected) {
  if (!provided || !expected || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export async function serveApkFile(req, res, sourceLabel) {
  try {
    const stat = await fs.stat(APK_PATH);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'apk not found' });
      return;
    }
    const meta = await readJsonFile(APK_META_PATH, {});
    const vName = String(meta.versionName || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '');
    const vCode = Number(meta.versionCode || 1);
    const shaShort = String(meta.sha256 || '').slice(0, 8);
    const totalSize = stat.size;

    let start = 0;
    let end = Math.max(0, totalSize - 1);
    let isPartial = false;
    const rangeHeader = String(req.headers.range || '').trim();
    if (rangeHeader) {
      const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (!m || (!m[1] && !m[2])) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.end();
        return;
      }
      if (m[1] === '') {
        const suffix = Number(m[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          res.statusCode = 416;
          res.setHeader('Content-Range', `bytes */${totalSize}`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.end();
          return;
        }
        start = Math.max(0, totalSize - suffix);
        end = totalSize - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? totalSize - 1 : Math.min(totalSize - 1, Number(m[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.setHeader('Accept-Ranges', 'bytes');
        res.end();
        return;
      }
      isPartial = true;
    }

    const contentLength = isPartial ? (end - start + 1) : totalSize;
    const isHead = req.method === 'HEAD';
    const rangeTag = isPartial ? ` range=${start}-${end}` : '';
    const headTag = isHead ? ' [HEAD]' : '';
    console.log(`[cca-hub] apk download (${sourceLabel})${headTag}: CCA v${vName} (${vCode}) sha=${shaShort} size=${totalSize}${rangeTag}`);

    res.statusCode = isPartial ? 206 : 200;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="CCA-${vName}-${vCode}.apk"`);
    res.setHeader('Content-Length', contentLength);
    if (isPartial) {
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('ETag', `"${shaShort || totalSize}"`);

    if (isHead) {
      res.end();
      return;
    }

    const rs = createReadStream(APK_PATH, isPartial ? { start, end } : undefined);
    rs.on('error', () => {
      if (!res.destroyed) res.destroy();
    });
    res.on('close', () => {
      if (!rs.destroyed) rs.destroy();
    });
    rs.pipe(res);
  } catch {
    sendJson(res, 404, { error: 'apk not found' });
  }
}
