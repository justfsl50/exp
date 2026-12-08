import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { backup } from 'node:sqlite';
import type { DatabaseSync } from 'node:sqlite';
import type { BackupFileInfo } from '../shared/types.ts';

const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
const MAX_BACKUPS_TO_KEEP = 14;
const SAFE_RECEIPT_NAME_RE = /^[a-zA-Z0-9_-]+\.(png|jpg|webp)$/;
const SAFE_BACKUP_NAME_RE = /^ledger-\d{4}-\d{2}-\d{2}(?:-[a-zA-Z0-9_-]+)?\.db$/;

export function detectImageExtension(buf: Buffer): {
  ext: 'png' | 'jpg' | 'webp';
  mime: string;
} | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (
    buf.length >= 3 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff
  ) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export function saveReceiptDataUrl(
  dataDir: string,
  dataUrl: string
): { filename: string } {
  const match = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl.trim()
  );
  if (!match) {
    throw new Error('Receipt must be a PNG, JPEG, or WebP image.');
  }
  const buf = Buffer.from(match[1], 'base64');
  if (buf.length === 0 || buf.length > MAX_RECEIPT_BYTES) {
    throw new Error('Receipt image must be under 2 MB.');
  }
  const detected = detectImageExtension(buf);
  if (!detected) {
    throw new Error('Unsupported or invalid image file.');
  }
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const filename = `rc_${crypto.randomUUID().slice(0, 12)}.${detected.ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buf);
  return { filename };
}

export function resolveReceiptFile(
  dataDir: string,
  filename: string
): { filePath: string; mime: string } | null {
  if (!SAFE_RECEIPT_NAME_RE.test(filename)) return null;
  const uploadsDir = path.resolve(dataDir, 'uploads');
  const filePath = path.resolve(uploadsDir, filename);
  if (!filePath.startsWith(uploadsDir + path.sep)) return null;
  if (!fs.existsSync(filePath)) return null;
  const ext = path.extname(filename).toLowerCase();
  const mime =
    ext === '.png'
      ? 'image/png'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/jpeg';
  return { filePath, mime };
}

export function deleteReceiptFile(dataDir: string, filename: string | null | undefined): void {
  if (!filename || !SAFE_RECEIPT_NAME_RE.test(filename)) return;
  const resolved = resolveReceiptFile(dataDir, filename);
  if (resolved) {
    try {
      fs.unlinkSync(resolved.filePath);
    } catch {
      // Ignore cleanup failures
    }
  }
}

export function clearAllReceipts(dataDir: string): void {
  const uploadsDir = path.join(dataDir, 'uploads');
  if (!fs.existsSync(uploadsDir)) return;
  for (const entry of fs.readdirSync(uploadsDir)) {
    if (SAFE_RECEIPT_NAME_RE.test(entry)) {
      try {
        fs.unlinkSync(path.join(uploadsDir, entry));
      } catch {
        // Ignore cleanup failures
      }
    }
  }
}

export async function runDatabaseBackup(
  db: DatabaseSync,
  dataDir: string,
  tag?: string
): Promise<BackupFileInfo> {
  const backupsDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const datePart = new Date().toISOString().slice(0, 10);
  const safeTag = tag ? `-${tag.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const filename = `ledger-${datePart}${safeTag}.db`;
  const destPath = path.join(backupsDir, filename);
  const tmpPath = `${destPath}.tmp`;
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  await backup(db, tmpPath);
  fs.renameSync(tmpPath, destPath);
  pruneOldBackups(backupsDir);
  const stat = fs.statSync(destPath);
  return {
    filename,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
  };
}

function pruneOldBackups(backupsDir: string): void {
  const files = listBackupsInDir(backupsDir);
  for (const old of files.slice(MAX_BACKUPS_TO_KEEP)) {
    try {
      fs.unlinkSync(path.join(backupsDir, old.filename));
    } catch {
      // Ignore cleanup errors
    }
  }
}

function listBackupsInDir(backupsDir: string): BackupFileInfo[] {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((f) => SAFE_BACKUP_NAME_RE.test(f))
    .map((filename) => {
      const stat = fs.statSync(path.join(backupsDir, filename));
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listDatabaseBackups(dataDir: string): BackupFileInfo[] {
  return listBackupsInDir(path.join(dataDir, 'backups'));
}

export function resolveBackupFile(dataDir: string, filename: string): string | null {
  if (!SAFE_BACKUP_NAME_RE.test(filename)) return null;
  const backupsDir = path.resolve(dataDir, 'backups');
  const filePath = path.resolve(backupsDir, filename);
  if (!filePath.startsWith(backupsDir + path.sep)) return null;
  return fs.existsSync(filePath) ? filePath : null;
}

export async function ensureDailyBackup(
  db: DatabaseSync,
  dataDir: string
): Promise<void> {
  const datePart = new Date().toISOString().slice(0, 10);
  const dailyFile = path.join(dataDir, 'backups', `ledger-${datePart}.db`);
  if (!fs.existsSync(dailyFile)) {
    await runDatabaseBackup(db, dataDir);
  }
}
