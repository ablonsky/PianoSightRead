import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { ExcerptDetail, LeadSheetDetail } from '../db/types';
import type { UserRepo } from '../db/userDb';
import { isNativePlatform } from '../platform';
import {
  buildUserExcerptDetail,
  buildUserLeadSheetDetail,
  MusicXmlImportError,
  parseUserMusicXmlFile,
} from './userImporter';

export const IMPORTS_DIR = 'Imports';
const IMPORTED_SUBDIR = 'Imported';
const FAILED_SUBDIR = 'Failed';
const SCORE_FILE_RE = /\.(mxl|musicxml|xml)$/i;

export interface InboxEntry {
  name: string;
  type: 'file' | 'directory';
}

export interface InboxFsAdapter {
  mkdir(path: string): Promise<void>;
  readdir(path: string): Promise<InboxEntry[]>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, text: string): Promise<void>;
  move(fromPath: string, toPath: string): Promise<void>;
}

export interface InboxSyncFailure {
  filename: string;
  reason: string;
}

export interface InboxSyncResult {
  importedExcerpts: ExcerptDetail[];
  importedLeadSheets: LeadSheetDetail[];
  failed: InboxSyncFailure[];
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function createCapacitorInboxFs(): InboxFsAdapter {
  return {
    async mkdir(path: string) {
      try {
        await Filesystem.mkdir({
          path,
          directory: Directory.Documents,
          recursive: true,
        });
      } catch {
        // Already exists
      }
    },
    async readdir(path: string) {
      const res = await Filesystem.readdir({
        path,
        directory: Directory.Documents,
      });
      return res.files.map((f) => ({
        name: f.name,
        type: f.type === 'directory' ? 'directory' : 'file',
      }));
    },
    async readBytes(path: string) {
      const res = await Filesystem.readFile({
        path,
        directory: Directory.Documents,
      });
      if (typeof res.data !== 'string') {
        const buf = await res.data.arrayBuffer();
        return new Uint8Array(buf);
      }
      return base64ToUint8(res.data);
    },
    async writeText(path: string, text: string) {
      await Filesystem.writeFile({
        path,
        data: text,
        directory: Directory.Documents,
        encoding: Encoding.UTF8,
      });
    },
    async move(fromPath: string, toPath: string) {
      try {
        await Filesystem.deleteFile({ path: toPath, directory: Directory.Documents });
      } catch {
        // Destination doesn't exist yet
      }
      await Filesystem.rename({
        from: fromPath,
        to: toPath,
        directory: Directory.Documents,
        toDirectory: Directory.Documents,
      });
    },
  };
}

function humanizeFolderEra(folderName: string): string {
  return folderName.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function shouldImportAsLeadSheet(
  folderName: string | null,
  canImportLeadSheet: boolean,
  recommendedMode: 'sight_reading' | 'lead_sheet',
): boolean {
  if (!canImportLeadSheet) return false;
  const folderLower = (folderName ?? '').toLowerCase();
  if (
    folderLower.includes('sight') ||
    folderLower.includes('piano') ||
    folderLower.includes('etude')
  ) {
    return false;
  }
  if (
    folderLower.includes('broadway') ||
    folderLower.includes('lead') ||
    folderLower.includes('fake') ||
    folderLower.includes('songbook') ||
    folderLower.includes('christmas')
  ) {
    return true;
  }
  return recommendedMode === 'lead_sheet';
}

/**
 * Scan `Documents/Imports/` (and one level of category subfolders like `Broadway/`, `Christmas/`,
 * `SightReading/`), validate every score through `parseUserMusicXmlFile`, save into `user.db`,
 * and move processed files into `Imports/Imported/` or `Imports/Failed/`.
 */
export async function syncImportsFolder(
  userRepo: UserRepo,
  fsAdapter?: InboxFsAdapter,
): Promise<InboxSyncResult> {
  if (!fsAdapter && !isNativePlatform()) {
    return { importedExcerpts: [], importedLeadSheets: [], failed: [] };
  }

  const fs = fsAdapter ?? createCapacitorInboxFs();
  await fs.mkdir(IMPORTS_DIR);

  const importedExcerpts: ExcerptDetail[] = [];
  const importedLeadSheets: LeadSheetDetail[] = [];
  const failed: InboxSyncFailure[] = [];

  const queue: Array<{ relPath: string; filename: string; folder: string | null }> = [];
  let topEntries: InboxEntry[] = [];
  try {
    topEntries = await fs.readdir(IMPORTS_DIR);
  } catch {
    return { importedExcerpts, importedLeadSheets, failed };
  }

  for (const entry of topEntries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.type === 'file' && SCORE_FILE_RE.test(entry.name)) {
      queue.push({
        relPath: `${IMPORTS_DIR}/${entry.name}`,
        filename: entry.name,
        folder: null,
      });
    } else if (
      entry.type === 'directory' &&
      entry.name !== IMPORTED_SUBDIR &&
      entry.name !== FAILED_SUBDIR
    ) {
      try {
        const subEntries = await fs.readdir(`${IMPORTS_DIR}/${entry.name}`);
        for (const sub of subEntries) {
          if (sub.name.startsWith('.')) continue;
          if (sub.type === 'file' && SCORE_FILE_RE.test(sub.name)) {
            queue.push({
              relPath: `${IMPORTS_DIR}/${entry.name}/${sub.name}`,
              filename: sub.name,
              folder: entry.name,
            });
          }
        }
      } catch {
        // Ignore unreadable subfolder
      }
    }
  }

  for (const item of queue) {
    try {
      const bytes = await fs.readBytes(item.relPath);
      const parsed = await parseUserMusicXmlFile(bytes, item.filename);
      const eraLabel = item.folder ? humanizeFolderEra(item.folder) : parsed.suggestedEra;
      const asLeadSheet = shouldImportAsLeadSheet(
        item.folder,
        parsed.canImportLeadSheet,
        parsed.recommendedMode,
      );

      if (asLeadSheet) {
        const detail = buildUserLeadSheetDetail(parsed, {
          title: parsed.suggestedTitle,
          composer: parsed.suggestedComposer,
          era: eraLabel,
        });
        await userRepo.saveUserLeadSheet(detail);
        importedLeadSheets.push(detail);
      } else {
        const detail = buildUserExcerptDetail(parsed, {
          title: parsed.suggestedTitle,
          composer: parsed.suggestedComposer,
          era: eraLabel,
        });
        await userRepo.saveUserExcerpt(detail);
        importedExcerpts.push(detail);
      }

      const destDir = item.folder
        ? `${IMPORTS_DIR}/${IMPORTED_SUBDIR}/${item.folder}`
        : `${IMPORTS_DIR}/${IMPORTED_SUBDIR}`;
      await fs.mkdir(destDir);
      await fs.move(item.relPath, `${destDir}/${item.filename}`);
    } catch (err) {
      const reason =
        err instanceof MusicXmlImportError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unknown import error';
      failed.push({ filename: item.filename, reason });

      const failDir = `${IMPORTS_DIR}/${FAILED_SUBDIR}`;
      try {
        await fs.mkdir(failDir);
        await fs.move(item.relPath, `${failDir}/${item.filename}`);
        await fs.writeText(`${failDir}/${item.filename}.error.txt`, `${reason}\n`);
      } catch {
        // Best-effort quarantine
      }
    }
  }

  return { importedExcerpts, importedLeadSheets, failed };
}
