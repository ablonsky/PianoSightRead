import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openInMemoryUserRepo } from '../src/adapters/db/userDb';
import { openWebCorpusFromBytes } from '../src/adapters/db/webSqlite';
import {
  syncImportsFolder,
  type InboxEntry,
  type InboxFsAdapter,
} from '../src/adapters/musicxml/inboxSync';
import {
  buildUserExcerptDetail,
  buildUserLeadSheetDetail,
  MAX_RAW_UPLOAD_BYTES,
  MusicXmlImportError,
  parseUserMusicXmlFile,
} from '../src/adapters/musicxml/userImporter';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(here, '../public/corpus_dev.db');
const sqlWasmPath = resolve(here, '../node_modules/sql.js/dist/sql-wasm.wasm');

const SAMPLE_LEAD_SHEET_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>My Personal Showtune</work-title></work>
  <identification><creator type="composer">Test Composer</creator></identification>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      <harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
    <measure number="2">
      <harmony><root><root-step>F</root-step></root><kind>major</kind></harmony>
      <note><pitch><step>F</step><octave>5</octave></pitch><duration>2</duration></note>
      <note><pitch><step>A</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
    <measure number="3">
      <harmony>
        <root><root-step>G</root-step></root>
        <kind>dominant</kind>
        <bass><bass-step>B</bass-step></bass>
      </harmony>
      <note><pitch><step>G</step><octave>5</octave></pitch><duration>2</duration></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration></note>
    </measure>
    <measure number="4">
      <harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration></note>
    </measure>
  </part>
</score-partwise>`;

function buildSingleEntryStoreZip(entryName: string, content: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(entryName);
  const localLen = 30 + nameBytes.byteLength + content.byteLength;
  const cdLen = 46 + nameBytes.byteLength;
  const totalLen = localLen + cdLen + 22;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, 0, true); // STORE
  view.setUint32(18, content.byteLength, true);
  view.setUint32(22, content.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  buf.set(nameBytes, 30);
  buf.set(content, 30 + nameBytes.byteLength);

  // Central directory header
  const cdOff = localLen;
  view.setUint32(cdOff, 0x02014b50, true);
  view.setUint16(cdOff + 4, 20, true);
  view.setUint16(cdOff + 6, 20, true);
  view.setUint16(cdOff + 10, 0, true); // STORE
  view.setUint32(cdOff + 20, content.byteLength, true);
  view.setUint32(cdOff + 24, content.byteLength, true);
  view.setUint16(cdOff + 28, nameBytes.byteLength, true);
  view.setUint32(cdOff + 42, 0, true);
  buf.set(nameBytes, cdOff + 46);

  // End of central directory
  const eocdOff = cdOff + cdLen;
  view.setUint32(eocdOff, 0x06054b50, true);
  view.setUint16(eocdOff + 8, 1, true);
  view.setUint16(eocdOff + 10, 1, true);
  view.setUint32(eocdOff + 12, cdLen, true);
  view.setUint32(eocdOff + 16, cdOff, true);
  return buf;
}

describe('Secure client-side MusicXML user importer', () => {
  it('parses an uncompressed lead-sheet MusicXML with chord symbols and slash chords', async () => {
    const bytes = new TextEncoder().encode(SAMPLE_LEAD_SHEET_XML);
    const parsed = await parseUserMusicXmlFile(bytes, 'showtune.musicxml');

    expect(parsed.suggestedTitle).toBe('My Personal Showtune');
    expect(parsed.suggestedComposer).toBe('Test Composer');
    expect(parsed.recommendedMode).toBe('lead_sheet');
    expect(parsed.canImportLeadSheet).toBe(true);
    expect(parsed.canImportSightReading).toBe(true);
    expect(parsed.measureCount).toBe(4);
    expect(parsed.melodyEvents.length).toBe(7);
    expect(parsed.chordEvents.length).toBe(4);
    expect(parsed.chordSymbols).toEqual(['C', 'F', 'G7/B']);
    expect(parsed.chordEvents[2].bass_pc).toBe(11); // B
  });

  it('decompresses and parses a real compressed .mxl archive from corpus_dev.db', async () => {
    const corpus = await openWebCorpusFromBytes(new Uint8Array(readFileSync(dbPath)), sqlWasmPath);
    try {
      const excerpts = await corpus.listExcerpts();
      const first = await corpus.getExcerpt(excerpts[0].excerptId);
      expect(first).not.toBeNull();

      const parsed = await parseUserMusicXmlFile(first!.mxlBlob, 'real_score.mxl');
      expect(parsed.canImportSightReading).toBe(true);
      expect(parsed.measureCount).toBeGreaterThanOrEqual(4);
      expect(parsed.scoreEvents.length).toBeGreaterThanOrEqual(8);
      expect(parsed.scoreEvents[0].note_id).toMatch(/^m\d+_s[12]_b\d+_p\d+$/);
    } finally {
      corpus.close();
    }
  });

  it('rejects XXE <!ENTITY>, internal DOCTYPE subsets, oversized files, and ZIP path traversal', async () => {
    const xxeXml = `<?xml version="1.0"?><!DOCTYPE score-partwise [<!ENTITY lol "lol">]><score-partwise/>`;
    await expect(
      parseUserMusicXmlFile(new TextEncoder().encode(xxeXml), 'evil.xml'),
    ).rejects.toThrow(MusicXmlImportError);

    const htmlDoc = `<html><body><script>alert(1)</script></body></html>`;
    await expect(
      parseUserMusicXmlFile(new TextEncoder().encode(htmlDoc), 'fake.xml'),
    ).rejects.toThrow(MusicXmlImportError);

    const oversized = new Uint8Array(MAX_RAW_UPLOAD_BYTES + 1);
    await expect(parseUserMusicXmlFile(oversized, 'huge.mxl')).rejects.toThrow(MusicXmlImportError);

    const zipSlip = buildSingleEntryStoreZip(
      '../escape.xml',
      new TextEncoder().encode(SAMPLE_LEAD_SHEET_XML),
    );
    await expect(parseUserMusicXmlFile(zipSlip, 'slip.mxl')).rejects.toThrow(MusicXmlImportError);
  });

  it('strips injected <script> tags and on* attributes from sanitized XML output', async () => {
    const tainted = SAMPLE_LEAD_SHEET_XML.replace(
      '<part id="P1">',
      '<part id="P1" onload="alert(1)"><script>alert(1)</script>',
    );
    const parsed = await parseUserMusicXmlFile(new TextEncoder().encode(tainted), 'tainted.xml');
    const cleanText = new TextDecoder().decode(parsed.sanitizedXmlBytes);
    expect(cleanText.toLowerCase()).not.toContain('<script');
    expect(cleanText.toLowerCase()).not.toContain('onload=');
  });

  it('persists and deletes user excerpts and user lead sheets cleanly in user.db', async () => {
    const userRepo = await openInMemoryUserRepo(sqlWasmPath);
    try {
      const parsed = await parseUserMusicXmlFile(
        new TextEncoder().encode(SAMPLE_LEAD_SHEET_XML),
        'showtune.musicxml',
      );

      const exDetail = buildUserExcerptDetail(parsed, {
        title: 'Custom Piano Excerpt',
        composer: 'Me',
        era: 'Broadway',
      });
      await userRepo.saveUserExcerpt(exDetail);

      const listedEx = await userRepo.listUserExcerpts();
      expect(listedEx).toHaveLength(1);
      expect(listedEx[0].title).toBe('Custom Piano Excerpt');
      const loadedEx = await userRepo.getUserExcerpt(exDetail.excerptId);
      expect(loadedEx?.scoreEvents.length).toBe(exDetail.scoreEvents.length);

      await userRepo.deleteUserExcerpt(exDetail.excerptId);
      expect(await userRepo.listUserExcerpts()).toHaveLength(0);

      const lsDetail = buildUserLeadSheetDetail(parsed, {
        title: 'Custom Showtune Chart',
        composer: 'Me',
        era: 'Broadway',
      });
      await userRepo.saveUserLeadSheet(lsDetail);

      const listedLs = await userRepo.listUserLeadSheets();
      expect(listedLs).toHaveLength(1);
      expect(listedLs[0].chordSymbols).toEqual(['C', 'F', 'G7/B']);
      const loadedLs = await userRepo.getUserLeadSheet(lsDetail.leadSheetId);
      expect(loadedLs?.chordEvents.length).toBe(4);

      await userRepo.deleteUserLeadSheet(lsDetail.leadSheetId);
      expect(await userRepo.listUserLeadSheets()).toHaveLength(0);
    } finally {
      userRepo.close();
    }
  });

  it('syncs Documents/Imports/ subfolders through the same validator and quarantines invalid files', async () => {
    const files = new Map<string, Uint8Array>();
    const dirs = new Set<string>(['Imports', 'Imports/Broadway', 'Imports/SightReading']);

    const enc = new TextEncoder();
    files.set('Imports/Broadway/Showtune.musicxml', enc.encode(SAMPLE_LEAD_SHEET_XML));
    files.set('Imports/SightReading/Study.musicxml', enc.encode(SAMPLE_LEAD_SHEET_XML));
    files.set(
      'Imports/Broadway/BadEntity.xml',
      enc.encode('<!DOCTYPE score-partwise [<!ENTITY x "y">]><score-partwise/>'),
    );

    const memFs: InboxFsAdapter = {
      async mkdir(p) {
        dirs.add(p);
      },
      async readdir(p) {
        const prefix = p.endsWith('/') ? p : `${p}/`;
        const entries = new Map<string, InboxEntry>();
        for (const d of dirs) {
          if (d.startsWith(prefix)) {
            const rest = d.slice(prefix.length);
            if (rest && !rest.includes('/')) {
              entries.set(rest, { name: rest, type: 'directory' });
            }
          }
        }
        for (const f of files.keys()) {
          if (f.startsWith(prefix)) {
            const rest = f.slice(prefix.length);
            if (rest && !rest.includes('/')) {
              entries.set(rest, { name: rest, type: 'file' });
            }
          }
        }
        return Array.from(entries.values());
      },
      async readBytes(p) {
        const data = files.get(p);
        if (!data) throw new Error(`Missing ${p}`);
        return data;
      },
      async writeText(p, text) {
        files.set(p, enc.encode(text));
      },
      async move(from, to) {
        const data = files.get(from);
        if (!data) throw new Error(`Missing ${from}`);
        files.delete(from);
        files.set(to, data);
      },
    };

    const userRepo = await openInMemoryUserRepo(sqlWasmPath);
    try {
      const res = await syncImportsFolder(userRepo, memFs);
      expect(res.importedLeadSheets).toHaveLength(1);
      expect(res.importedLeadSheets[0].era).toBe('Broadway');
      expect(res.importedExcerpts).toHaveLength(1);
      expect(res.importedExcerpts[0].era).toBe('SightReading');
      expect(res.failed).toHaveLength(1);
      expect(res.failed[0].filename).toBe('BadEntity.xml');

      // Valid files moved to Imports/Imported/... and invalid file quarantined with .error.txt
      expect(files.has('Imports/Imported/Broadway/Showtune.musicxml')).toBe(true);
      expect(files.has('Imports/Imported/SightReading/Study.musicxml')).toBe(true);
      expect(files.has('Imports/Failed/BadEntity.xml')).toBe(true);
      expect(files.has('Imports/Failed/BadEntity.xml.error.txt')).toBe(true);

      // Re-running sync is idempotent (0 new files)
      const res2 = await syncImportsFolder(userRepo, memFs);
      expect(res2.importedLeadSheets).toHaveLength(0);
      expect(res2.importedExcerpts).toHaveLength(0);
      expect(res2.failed).toHaveLength(0);
    } finally {
      userRepo.close();
    }
  });
});
