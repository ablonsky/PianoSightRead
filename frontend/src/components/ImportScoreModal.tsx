import { useRef, useState } from 'react';
import type { ExcerptDetail, LeadSheetDetail } from '../adapters/db/types';
import type { InboxSyncResult } from '../adapters/musicxml/inboxSync';
import {
  buildUserExcerptDetail,
  buildUserLeadSheetDetail,
  MusicXmlImportError,
  parseUserMusicXmlFile,
  type ImportTargetMode,
  type ParsedUserMusicXml,
} from '../adapters/musicxml/userImporter';
import { isNativePlatform } from '../adapters/platform';

export interface ImportScoreModalProps {
  defaultMode: ImportTargetMode;
  onImportExcerpt: (detail: ExcerptDetail, openImmediately?: boolean) => Promise<void>;
  onImportLeadSheet: (detail: LeadSheetDetail, openImmediately?: boolean) => Promise<void>;
  onSyncNativeInbox?: () => Promise<InboxSyncResult>;
  onClose: () => void;
}

const MAJOR_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_KEYS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

function formatKey(fifths: number, mode: string): string {
  const idx = Math.max(0, Math.min(14, fifths + 7));
  return mode === 'minor' ? `${MINOR_KEYS[idx]} Min` : `${MAJOR_KEYS[idx]} Maj`;
}

export function ImportScoreModal({
  defaultMode,
  onImportExcerpt,
  onImportLeadSheet,
  onSyncNativeInbox,
  onClose,
}: ImportScoreModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedUserMusicXml | null>(null);
  const [targetMode, setTargetMode] = useState<ImportTargetMode>(defaultMode);
  const [title, setTitle] = useState('');
  const [composer, setComposer] = useState('');
  const [era, setEra] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const native = isNativePlatform();

  async function handleFilesChange(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setBatchSummary(null);
    setParsed(null);

    if (fileList.length === 1) {
      const file = fileList[0];
      setFilename(file.name);
      setIsParsing(true);
      try {
        const buffer = await file.arrayBuffer();
        const result = await parseUserMusicXmlFile(new Uint8Array(buffer), file.name);
        setParsed(result);
        setTitle(result.suggestedTitle);
        setComposer(result.suggestedComposer);

        let chosenMode: ImportTargetMode = defaultMode;
        if (chosenMode === 'lead_sheet' && !result.canImportLeadSheet) {
          chosenMode = 'sight_reading';
        } else if (chosenMode === 'sight_reading' && !result.canImportSightReading) {
          chosenMode = 'lead_sheet';
        }
        setTargetMode(chosenMode);
        setEra(chosenMode === 'lead_sheet' ? 'Broadway / Custom' : 'My Uploads');
      } catch (err) {
        if (err instanceof MusicXmlImportError) {
          setError(err.message);
        } else {
          setError(err instanceof Error ? err.message : 'Could not read MusicXML file.');
        }
      } finally {
        setIsParsing(false);
      }
      return;
    }

    // Batch import multiple files through the exact same parser/validator
    setFilename(`${fileList.length} files`);
    setIsParsing(true);
    let okLeadSheets = 0;
    let okExcerpts = 0;
    const failures: string[] = [];
    try {
      for (const file of Array.from(fileList)) {
        try {
          const buffer = await file.arrayBuffer();
          const result = await parseUserMusicXmlFile(new Uint8Array(buffer), file.name);
          const useLeadSheet =
            defaultMode === 'lead_sheet'
              ? result.canImportLeadSheet
              : result.recommendedMode === 'lead_sheet';
          if (useLeadSheet) {
            const detail = buildUserLeadSheetDetail(result, {
              title: result.suggestedTitle,
              composer: result.suggestedComposer,
              era: 'Broadway / Custom',
            });
            await onImportLeadSheet(detail, false);
            okLeadSheets += 1;
          } else {
            const detail = buildUserExcerptDetail(result, {
              title: result.suggestedTitle,
              composer: result.suggestedComposer,
              era: 'My Uploads',
            });
            await onImportExcerpt(detail, false);
            okExcerpts += 1;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Invalid score';
          failures.push(`${file.name}: ${msg}`);
        }
      }
      const parts: string[] = [];
      if (okLeadSheets > 0) parts.push(`${okLeadSheets} Fake Book chart${okLeadSheets === 1 ? '' : 's'}`);
      if (okExcerpts > 0) parts.push(`${okExcerpts} Sight-Reading score${okExcerpts === 1 ? '' : 's'}`);
      setBatchSummary(
        parts.length > 0
          ? `Imported ${parts.join(' and ')} into My Uploads.`
          : 'No valid scores were imported.',
      );
      if (failures.length > 0) {
        setError(`Skipped ${failures.length} file(s): ${failures.slice(0, 3).join(' · ')}`);
      }
    } finally {
      setIsParsing(false);
    }
  }

  async function handleSyncFolder() {
    if (!onSyncNativeInbox) return;
    setError(null);
    setBatchSummary(null);
    setIsParsing(true);
    try {
      const res = await onSyncNativeInbox();
      const total = res.importedExcerpts.length + res.importedLeadSheets.length;
      if (total > 0) {
        setBatchSummary(
          `Synced ${res.importedLeadSheets.length} Fake Book chart(s) and ${res.importedExcerpts.length} Sight-Reading score(s) from Documents/Imports/.`,
        );
      } else if (res.failed.length === 0) {
        setBatchSummary(
          'No new files found in On My iPad → PianoSightRead → Imports/. Drop .mxl/.musicxml files there (or run make push-uploads over USB) and tap Sync again.',
        );
      }
      if (res.failed.length > 0) {
        setError(
          `Quarantined ${res.failed.length} invalid file(s) to Imports/Failed/: ${res.failed
            .slice(0, 2)
            .map((f) => `${f.filename} (${f.reason})`)
            .join(' · ')}`,
        );
      }
    } finally {
      setIsParsing(false);
    }
  }

  async function handleSave() {
    if (!parsed || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      if (targetMode === 'lead_sheet') {
        const detail = buildUserLeadSheetDetail(parsed, { title, composer, era });
        await onImportLeadSheet(detail, true);
      } else {
        const detail = buildUserExcerptDetail(parsed, { title, composer, era });
        await onImportExcerpt(detail, true);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save imported score.');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="import-score-modal">
      <div className="modal-card">
        <div className="modal-header">
          <h2>Import MusicXML Score</h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <section className="modal-section">
          <p className="muted-copy">
            Import one or multiple <code>.mxl</code>, <code>.musicxml</code>, or <code>.xml</code>{' '}
            scores from your device (stays 100% local &amp; private on your iPad/browser). Files
            are validated and sanitized before saving.
          </p>

          <div className="midi-row">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              data-testid="import-file-input"
              accept=".mxl,.musicxml,.xml,application/vnd.recordare.musicxml,application/xml,text/xml"
              onChange={(e) => void handleFilesChange(e.target.files)}
            />
            {native && onSyncNativeInbox && (
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                data-testid="import-sync-inbox-btn"
                disabled={isParsing}
                onClick={() => void handleSyncFolder()}
              >
                Sync iPad Imports/ Folder
              </button>
            )}
          </div>

          {native && (
            <p className="muted-copy">
              Tip: You can also drop folders like <code>Broadway/</code> or{' '}
              <code>Christmas/</code> into{' '}
              <strong>On My iPad → PianoSightRead → Imports/</strong> (via Files, AirDrop, or USB{' '}
              <code>make push-uploads</code>) — they auto-import on launch.
            </p>
          )}

          {isParsing && <p className="muted-copy">Validating MusicXML score…</p>}
          {batchSummary && (
            <p className="muted-copy" data-testid="import-batch-summary">
              <strong>✓ {batchSummary}</strong>
            </p>
          )}
          {error && (
            <p className="error-banner" data-testid="import-error-msg">
              {error}
            </p>
          )}
        </section>

        {parsed && (
          <section className="modal-section" data-testid="import-preview-section">
            <h3>Score Preview {filename ? `(${filename})` : ''}</h3>
            <div className="library-card-badges" style={{ marginBottom: '0.75rem' }}>
              <span className="badge badge-grade">Est. Grade {parsed.gradeBand}</span>
              <span className="badge">{parsed.measureCount} bars</span>
              <span className="badge">{parsed.noteCount} notes</span>
              {parsed.chordCount > 0 && (
                <span className="badge">{parsed.chordCount} chord symbols</span>
              )}
              <span className="badge">
                {parsed.timeSigNum}/{parsed.timeSigDen}
              </span>
              <span className="badge">{formatKey(parsed.keyFifths, parsed.mode)}</span>
              <span className="badge">♩ = {parsed.suggestedBpm}</span>
            </div>

            {parsed.warnings.map((w, idx) => (
              <p key={idx} className="muted-copy">
                ⚠ {w}
              </p>
            ))}

            <div className="library-chip-row" style={{ marginBottom: '0.75rem' }}>
              <button
                type="button"
                className={`filter-chip ${targetMode === 'sight_reading' ? 'chip-active' : ''}`}
                data-testid="import-mode-sight-reading"
                disabled={!parsed.canImportSightReading}
                onClick={() => {
                  setTargetMode('sight_reading');
                  if (!era || era === 'Broadway / Custom') setEra('My Uploads');
                }}
              >
                Add to Sight-Reading Library
              </button>
              <button
                type="button"
                className={`filter-chip ${targetMode === 'lead_sheet' ? 'chip-active' : ''}`}
                data-testid="import-mode-lead-sheet"
                disabled={!parsed.canImportLeadSheet}
                onClick={() => {
                  setTargetMode('lead_sheet');
                  if (!era || era === 'My Uploads') setEra('Broadway / Custom');
                }}
              >
                Add to Fake Book (Lead Sheet)
                {!parsed.canImportLeadSheet ? ' — needs ≥3 chord symbols' : ''}
              </button>
            </div>

            <div style={{ display: 'grid', gap: '0.6rem' }}>
              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span>Title</span>
                <input
                  type="text"
                  className="library-search-input"
                  data-testid="import-title-input"
                  value={title}
                  maxLength={96}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span>Composer / Arranger</span>
                <input
                  type="text"
                  className="library-search-input"
                  data-testid="import-composer-input"
                  value={composer}
                  maxLength={80}
                  onChange={(e) => setComposer(e.target.value)}
                />
              </label>

              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span>Category / Era (e.g. Broadway, Christmas, Pop, Classical)</span>
                <input
                  type="text"
                  className="library-search-input"
                  data-testid="import-era-input"
                  value={era}
                  maxLength={48}
                  onChange={(e) => setEra(e.target.value)}
                />
              </label>
            </div>

            <div className="midi-row" style={{ marginTop: '1rem', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="import-save-btn"
                disabled={isSaving || !title.trim()}
                onClick={() => void handleSave()}
              >
                {isSaving ? 'Saving…' : 'Import & Open'}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
