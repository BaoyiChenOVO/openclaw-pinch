
import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS_DIR, WORKSPACE_ROOT } from './config.mjs';
import { execFileAsync, safeResolve, writeJsonAtomic } from './utils.mjs';

export const UPLOAD_ID_RE = /^up-\d+-[a-z0-9]{4,12}$/;
const TEXT_FILE_EXT_RE = /\.(txt|md|markdown|json|jsonl|yaml|yml|toml|ini|cfg|conf|env|csv|tsv|xml|html|htm|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|java|kt|go|rs|c|cpp|h|hpp|sh|bash|zsh|sql|log|svg|gradle|properties)$/i;

function sanitizeUploadFilename(name) {
  const base = path.basename(String(name || 'file')).replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').trim();
  return (base || 'file').slice(0, 120);
}

function guessUploadExt(filename, mimeType) {
  const ext = path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, '');
  if (ext && ext.length <= 12) return ext;
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'application/json': '.json',
    'text/csv': '.csv',
  };
  return map[String(mimeType || '').toLowerCase()] || '';
}

async function extractTextFromUpload(filePath, buf, name, mimeType) {
  const lowerMime = String(mimeType || '').toLowerCase();
  const ext = path.extname(name).toLowerCase();
  if (lowerMime.startsWith('image/')) return '';

  const isTextLike =
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    lowerMime === 'application/javascript' ||
    lowerMime === 'application/x-yaml' ||
    TEXT_FILE_EXT_RE.test(name);

  if (isTextLike) {
    try {
      const sample = buf.subarray(0, Math.min(buf.length, 256 * 1024));
      if (!sample.includes(0)) {
        return sample.toString('utf8').replace(/\r\n?/g, '\n').trim().slice(0, 12_000);
      }
    } catch {}
    return '';
  }

  if (ext === '.docx' || lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    try {
      const pyScript = [
        'import sys, zipfile, xml.etree.ElementTree as ET',
        'with zipfile.ZipFile(sys.argv[1]) as z:',
        '  data = z.read("word/document.xml")',
        'root = ET.fromstring(data)',
        'ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"',
        'paras = []',
        'for p in root.iter(ns + "p"):',
        '  t = "".join(x.text for x in p.iter(ns + "t") if x.text)',
        '  if t.strip(): paras.append(t)',
        'print("\\n".join(paras))',
      ].join('\n');
      const { stdout } = await execFileAsync('python3', ['-c', pyScript, filePath], {
        timeout: 4000,
        maxBuffer: 1024 * 1024,
      });
      return String(stdout || '').trim().slice(0, 12_000);
    } catch {
      return '';
    }
  }

  if (ext === '.pdf' || lowerMime === 'application/pdf') {
    try {
      const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', filePath, '-'], {
        timeout: 4000,
        maxBuffer: 1024 * 1024,
      });
      return String(stdout || '').trim().slice(0, 12_000);
    } catch {
      return '';
    }
  }

  return '';
}

export async function saveUploadFile({ name, mimeType, dataBase64 }) {
  const cleanName = sanitizeUploadFilename(name);
  const rawB64 = String(dataBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
  if (!rawB64) {
    throw Object.assign(new Error('empty upload data'), { status: 400 });
  }
  const buf = Buffer.from(rawB64, 'base64');
  if (buf.length === 0) {
    throw Object.assign(new Error('invalid base64 payload'), { status: 400 });
  }
  if (buf.length > 12 * 1024 * 1024) {
    throw Object.assign(new Error('file exceeds 12MB limit'), { status: 413 });
  }
  const mime = String(mimeType || 'application/octet-stream').trim().slice(0, 120) || 'application/octet-stream';
  const ext = guessUploadExt(cleanName, mime);
  const rand = Math.random().toString(36).slice(2, 8);
  const id = `up-${Date.now()}-${rand}`;
  const storedName = `${id}${ext}`;
  const filePath = safeResolve(UPLOADS_DIR, storedName);
  const metaPath = safeResolve(UPLOADS_DIR, `${id}.meta.json`);
  await fs.writeFile(filePath, buf);
  const extractedText = await extractTextFromUpload(filePath, buf, cleanName, mime);
  const kind = mime.toLowerCase().startsWith('image/') ? 'image' : 'file';
  const meta = {
    id,
    name: cleanName,
    storedName,
    mimeType: mime,
    size: buf.length,
    kind,
    createdAt: Date.now(),
  };
  await writeJsonAtomic(metaPath, meta);
  const relWorkspacePath = path.relative(WORKSPACE_ROOT, filePath);
  const workspacePath = relWorkspacePath && !relWorkspacePath.startsWith('..')
    ? `~/.openclaw/workspace/${relWorkspacePath}`
    : filePath;
  return {
    id,
    name: cleanName,
    mimeType: mime,
    size: buf.length,
    kind,
    workspacePath,
    previewPath: `/api/uploads/${id}`,
    ...(extractedText ? { extractedText } : {}),
  };
}
