import type {
  ExcerptDetail,
  ExpectedChordSpan,
  ExpectedNote,
  LeadSheetDetail,
} from '../db/types';

export const MAX_RAW_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB
export const MAX_XML_BYTES = 10 * 1024 * 1024; // 10 MB uncompressed XML
export const MAX_ZIP_ENTRIES = 64;
export const MAX_COMPRESSION_RATIO = 120;
export const MAX_MEASURES = 400;
export const MAX_NOTES = 12_000;

const TICKS_PER_QUARTER = 480;

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const KIND_SPECS: Record<string, { suffix: string; intervals: number[] }> = {
  major: { suffix: '', intervals: [0, 4, 7] },
  minor: { suffix: 'm', intervals: [0, 3, 7] },
  augmented: { suffix: 'aug', intervals: [0, 4, 8] },
  diminished: { suffix: 'dim', intervals: [0, 3, 6] },
  dominant: { suffix: '7', intervals: [0, 4, 7, 10] },
  'major-seventh': { suffix: 'maj7', intervals: [0, 4, 7, 11] },
  'minor-seventh': { suffix: 'm7', intervals: [0, 3, 7, 10] },
  'diminished-seventh': { suffix: 'dim7', intervals: [0, 3, 6, 9] },
  'augmented-seventh': { suffix: 'aug7', intervals: [0, 4, 8, 10] },
  'half-diminished': { suffix: 'm7b5', intervals: [0, 3, 6, 10] },
  'major-minor': { suffix: 'm(maj7)', intervals: [0, 3, 7, 11] },
  'major-sixth': { suffix: '6', intervals: [0, 4, 7, 9] },
  'minor-sixth': { suffix: 'm6', intervals: [0, 3, 7, 9] },
  'dominant-ninth': { suffix: '9', intervals: [0, 4, 7, 10, 2] },
  'major-ninth': { suffix: 'maj9', intervals: [0, 4, 7, 11, 2] },
  'minor-ninth': { suffix: 'm9', intervals: [0, 3, 7, 10, 2] },
  'dominant-11th': { suffix: '11', intervals: [0, 4, 7, 10, 5] },
  'minor-11th': { suffix: 'm11', intervals: [0, 3, 7, 10, 5] },
  'dominant-13th': { suffix: '13', intervals: [0, 4, 7, 10, 9] },
  'suspended-second': { suffix: 'sus2', intervals: [0, 2, 7] },
  'suspended-fourth': { suffix: 'sus4', intervals: [0, 5, 7] },
  power: { suffix: '5', intervals: [0, 7] },
};

export type ImportTargetMode = 'sight_reading' | 'lead_sheet';

export interface ParsedUserMusicXml {
  suggestedTitle: string;
  suggestedComposer: string;
  suggestedEra: string;
  recommendedMode: ImportTargetMode;
  canImportSightReading: boolean;
  canImportLeadSheet: boolean;
  measureCount: number;
  noteCount: number;
  chordCount: number;
  chordSymbols: string[];
  keyFifths: number;
  mode: string;
  timeSigNum: number;
  timeSigDen: number;
  suggestedBpm: number;
  difficultyRating: number;
  gradeBand: number;
  skillTags: string[];
  sanitizedXmlBytes: Uint8Array;
  scoreEvents: ExpectedNote[];
  melodyEvents: ExpectedNote[];
  chordEvents: ExpectedChordSpan[];
  warnings: string[];
}

export class MusicXmlImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MusicXmlImportError';
  }
}

function isSafeZipPath(entryName: string): boolean {
  if (!entryName || entryName.length > 512) return false;
  if (entryName.includes('\0') || entryName.includes('\\')) return false;
  if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName)) return false;
  const parts = entryName.split('/');
  return !parts.some((seg) => seg === '..' || seg === '.');
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new MusicXmlImportError(
      'This browser does not support .mxl decompression. Please export as uncompressed .musicxml or .xml.',
    );
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => {
      // Errors surface via reader.read()
    });

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new MusicXmlImportError(
            'Compressed .mxl file expands beyond the 10 MB safety limit.',
          );
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    if (err instanceof MusicXmlImportError) throw err;
    throw new MusicXmlImportError('Corrupted or unreadable .mxl archive.');
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

interface ZipEntryMeta {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipDirectory(bytes: Uint8Array): ZipEntryMeta[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory signature (0x06054b50) within last 66KB
  const searchStart = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new MusicXmlImportError('Invalid .mxl file: ZIP directory not found.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (entryCount === 0 || entryCount > MAX_ZIP_ENTRIES) {
    throw new MusicXmlImportError(
      `Invalid .mxl archive: expected 1–${MAX_ZIP_ENTRIES} entries, found ${entryCount}.`,
    );
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new MusicXmlImportError('Invalid .mxl archive: truncated central directory.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipEntryMeta[] = [];
  let pos = cdOffset;

  for (let idx = 0; idx < entryCount; idx++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new MusicXmlImportError('Invalid .mxl archive: corrupted entry header.');
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > bytes.byteLength) {
      throw new MusicXmlImportError('Invalid .mxl archive: truncated filename.');
    }
    const name = decoder.decode(bytes.subarray(pos + 46, nameEnd));
    if (!isSafeZipPath(name)) {
      throw new MusicXmlImportError('Rejected .mxl archive with unsafe file path.');
    }
    if (uncompressedSize > MAX_XML_BYTES) {
      throw new MusicXmlImportError('Score inside .mxl exceeds the 10 MB uncompressed size limit.');
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO) {
      throw new MusicXmlImportError('Rejected .mxl archive: suspicious compression ratio.');
    }

    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos = nameEnd + extraLen + commentLen;
  }

  return entries;
}

async function readZipEntryBytes(bytes: Uint8Array, entry: ZipEntryMeta): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localHeaderOffset;
  if (off + 30 > bytes.byteLength || view.getUint32(off, true) !== 0x04034b50) {
    throw new MusicXmlImportError('Invalid .mxl archive: bad local file header.');
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new MusicXmlImportError('Invalid .mxl archive: truncated file payload.');
  }
  const slice = bytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (slice.byteLength > MAX_XML_BYTES) {
      throw new MusicXmlImportError('Uncompressed score exceeds the 10 MB safety limit.');
    }
    return slice;
  }
  if (entry.method === 8) {
    return inflateRawBounded(slice, MAX_XML_BYTES);
  }
  throw new MusicXmlImportError(
    `Unsupported ZIP compression method (${entry.method}) in .mxl file.`,
  );
}

export async function extractMusicXmlText(rawBytes: Uint8Array): Promise<string> {
  if (rawBytes.byteLength === 0) {
    throw new MusicXmlImportError('The selected file is empty.');
  }
  if (rawBytes.byteLength > MAX_RAW_UPLOAD_BYTES) {
    throw new MusicXmlImportError(
      `File is too large (${(rawBytes.byteLength / (1024 * 1024)).toFixed(1)} MB). Maximum upload size is 4 MB.`,
    );
  }

  const isZip =
    rawBytes.byteLength >= 4 &&
    rawBytes[0] === 0x50 &&
    rawBytes[1] === 0x4b &&
    rawBytes[2] === 0x03 &&
    rawBytes[3] === 0x04;

  const decoder = new TextDecoder('utf-8', { fatal: false });

  if (!isZip) {
    const text = decoder.decode(rawBytes).replace(/^\uFEFF/, '').trim();
    if (!text.startsWith('<')) {
      throw new MusicXmlImportError(
        'Unrecognized file format. Please select a valid .mxl, .musicxml, or .xml MusicXML file.',
      );
    }
    return text;
  }

  const entries = parseZipDirectory(rawBytes);
  let targetPath: string | null = null;

  const containerEntry = entries.find((e) => e.name.toLowerCase() === 'meta-inf/container.xml');
  if (containerEntry) {
    const containerBytes = await readZipEntryBytes(rawBytes, containerEntry);
    const containerXml = decoder.decode(containerBytes);
    const m = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i);
    if (m && isSafeZipPath(m[1])) {
      targetPath = m[1];
    }
  }

  const scoreEntry =
    (targetPath ? entries.find((e) => e.name === targetPath) : null) ??
    entries.find(
      (e) =>
        !e.name.toLowerCase().startsWith('meta-inf/') &&
        /\.(musicxml|xml)$/i.test(e.name),
    );

  if (!scoreEntry) {
    throw new MusicXmlImportError('No MusicXML score found inside this .mxl archive.');
  }

  const scoreBytes = await readZipEntryBytes(rawBytes, scoreEntry);
  const xmlText = decoder.decode(scoreBytes).replace(/^\uFEFF/, '').trim();
  if (!xmlText.startsWith('<')) {
    throw new MusicXmlImportError('The score inside this .mxl archive is not valid XML.');
  }
  return xmlText;
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const FORBIDDEN_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed']);

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&amp;/g, '&');
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;');
}

function parseXmlTree(xml: string): XmlNode {
  // Remove comments and XML processing instructions (<?xml ...?>)
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .trim();

  const tagRegex = /<\/?([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const textChunk = cleaned.slice(lastIndex, match.index);
    if (textChunk && stack.length > 0) {
      stack[stack.length - 1].text += decodeXmlEntities(textChunk);
    }
    lastIndex = tagRegex.lastIndex;

    const fullMatch = match[0];
    const isClosing = fullMatch.startsWith('</');
    const rawTag = match[1];
    const localTag = rawTag.includes(':') ? rawTag.split(':').pop() ?? rawTag : rawTag;
    const attrString = match[2] ?? '';
    const isSelfClosing = match[3] === '/';

    if (isClosing) {
      if (stack.length === 0 || stack[stack.length - 1].tag !== localTag) {
        throw new MusicXmlImportError(
          `Malformed MusicXML file: unexpected closing tag </${rawTag}>.`,
        );
      }
      stack.pop();
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(attrString)) !== null) {
      const aName = attrMatch[1];
      const aVal = decodeXmlEntities(attrMatch[2] ?? attrMatch[3] ?? '');
      if (
        aName.toLowerCase().startsWith('on') ||
        aVal.trim().toLowerCase().startsWith('javascript:')
      ) {
        continue;
      }
      attrs[aName] = aVal;
    }

    const node: XmlNode = { tag: localTag, attrs, children: [], text: '' };
    const isForbidden = FORBIDDEN_TAGS.has(localTag.toLowerCase());

    if (stack.length === 0) {
      if (root !== null) {
        throw new MusicXmlImportError('Malformed MusicXML file: multiple root elements.');
      }
      root = node;
    } else if (!isForbidden) {
      stack[stack.length - 1].children.push(node);
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0 || !root) {
    throw new MusicXmlImportError(
      'Malformed MusicXML file — XML syntax could not be parsed cleanly.',
    );
  }
  return root;
}

function serializeXmlNode(node: XmlNode): string {
  const attrsStr = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`)
    .join('');
  if (node.children.length === 0 && !node.text) {
    return `<${node.tag}${attrsStr}/>`;
  }
  const inner =
    node.children.length > 0
      ? node.children.map((c) => serializeXmlNode(c)).join('')
      : escapeXmlText(node.text);
  return `<${node.tag}${attrsStr}>${inner}</${node.tag}>`;
}

function sanitizeAndParseXml(xmlText: string): { root: XmlNode; sanitizedXml: string } {
  if (/<!\s*ENTITY\b/i.test(xmlText)) {
    throw new MusicXmlImportError(
      'Rejected XML file containing custom <!ENTITY> declarations for security.',
    );
  }
  if (/<!\s*DOCTYPE[^>[]*\[/i.test(xmlText)) {
    throw new MusicXmlImportError(
      'Rejected XML file containing an internal DOCTYPE subset for security.',
    );
  }

  // Strip harmless external DOCTYPE reference (standard Recordare MusicXML DTD header)
  const withoutDoctype = xmlText.replace(/<!\s*DOCTYPE[^>]*>/gi, '');
  const root = parseXmlTree(withoutDoctype);

  const rootName = root.tag.toLowerCase();
  if (rootName === 'score-timewise') {
    throw new MusicXmlImportError(
      'Timewise MusicXML is not supported yet. Please re-export as standard Partwise MusicXML (.musicxml / .mxl).',
    );
  }
  if (rootName !== 'score-partwise') {
    throw new MusicXmlImportError(
      `Not a MusicXML score (found root element <${rootName || 'unknown'}> instead of <score-partwise>).`,
    );
  }

  const sanitizedXml = `<?xml version="1.0" encoding="UTF-8"?>\n${serializeXmlNode(root)}`;
  return { root, sanitizedXml };
}

function childText(parent: XmlNode | null | undefined, tagName: string): string {
  if (!parent) return '';
  for (let i = 0; i < parent.children.length; i++) {
    const ch = parent.children[i];
    if (ch.tag === tagName) {
      return ch.text.trim();
    }
  }
  return '';
}

function directChildren(parent: XmlNode, tagName: string): XmlNode[] {
  return parent.children.filter((ch) => ch.tag === tagName);
}

function formatPitchLetter(step: string, alter: number): string {
  const base = step.toUpperCase();
  if (alter === 1) return `${base}#`;
  if (alter === -1) return `${base}b`;
  if (alter === 2) return `${base}##`;
  if (alter === -2) return `${base}bb`;
  return base;
}

function parseHarmonyElement(
  harmonyEl: XmlNode,
): { symbol: string; rootPc: number; bassPc: number; chordPcs: number[] } | null {
  const rootEl = directChildren(harmonyEl, 'root')[0];
  if (!rootEl) return null;
  const rootStep = childText(rootEl, 'root-step').toUpperCase();
  const baseSemi = STEP_TO_SEMITONE[rootStep];
  if (baseSemi === undefined) return null;
  const rootAlter = Number.parseInt(childText(rootEl, 'root-alter') || '0', 10) || 0;
  const rootPc = (((baseSemi + rootAlter) % 12) + 12) % 12;

  const kindEl = directChildren(harmonyEl, 'kind')[0];
  const kindValue = (kindEl?.text ?? 'major').trim().toLowerCase() || 'major';
  const kindTextAttr = (kindEl?.attrs.text ?? '').trim();
  const spec = KIND_SPECS[kindValue] ?? KIND_SPECS.major;

  const chordPcSet = new Set<number>(spec.intervals.map((iv) => (rootPc + iv) % 12));

  let bassPc = rootPc;
  let bassSuffix = '';
  const bassEl = directChildren(harmonyEl, 'bass')[0];
  if (bassEl) {
    const bassStep = childText(bassEl, 'bass-step').toUpperCase();
    const bassSemi = STEP_TO_SEMITONE[bassStep];
    if (bassSemi !== undefined) {
      const bassAlter = Number.parseInt(childText(bassEl, 'bass-alter') || '0', 10) || 0;
      bassPc = (((bassSemi + bassAlter) % 12) + 12) % 12;
      chordPcSet.add(bassPc);
      bassSuffix = `/${formatPitchLetter(bassStep, bassAlter)}`;
    }
  }

  const rootLabel = formatPitchLetter(rootStep, rootAlter);
  const qualityLabel = kindTextAttr || spec.suffix;
  const symbol = `${rootLabel}${qualityLabel}${bassSuffix}`;

  return {
    symbol,
    rootPc,
    bassPc,
    chordPcs: Array.from(chordPcSet).sort((a, b) => a - b),
  };
}

function ratingToGradeBand(rating: number): number {
  if (rating < 750) return 1;
  if (rating < 925) return 2;
  if (rating < 1100) return 3;
  if (rating < 1275) return 4;
  if (rating < 1475) return 5;
  if (rating < 1675) return 6;
  if (rating < 1900) return 7;
  return 8;
}

function humanizeFilename(filename: string): string {
  const withoutExt = filename.replace(/\.(mxl|musicxml|xml)$/i, '');
  const cleaned = withoutExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'My Imported Score';
}

export async function parseUserMusicXmlFile(
  rawBytes: Uint8Array,
  filename: string,
): Promise<ParsedUserMusicXml> {
  const xmlText = await extractMusicXmlText(rawBytes);
  const { root, sanitizedXml } = sanitizeAndParseXml(xmlText);

  const parts = directChildren(root, 'part');
  if (parts.length === 0) {
    throw new MusicXmlImportError('This MusicXML file does not contain any musical parts.');
  }

  const warnings: string[] = [];
  if (parts.length > 2) {
    warnings.push(
      `This score has ${parts.length} parts — importing the first 2 parts for piano playback.`,
    );
  }
  const activeParts = parts.slice(0, 2);

  // Extract metadata
  const workEl = directChildren(root, 'work')[0];
  const movementTitle = childText(root, 'movement-title');
  const workTitle = childText(workEl, 'work-title');
  let composer = '';
  const identEl = directChildren(root, 'identification')[0];
  if (identEl) {
    const creators = directChildren(identEl, 'creator');
    const compEl =
      creators.find((c) => (c.attrs.type ?? '').toLowerCase() === 'composer') ?? creators[0];
    composer = (compEl?.text ?? '').trim();
  }
  const suggestedTitle =
    (workTitle || movementTitle || humanizeFilename(filename)).slice(0, 96);
  const suggestedComposer = (composer || 'My Uploads').slice(0, 80);

  let keyFifths = 0;
  let mode = 'major';
  let timeSigNum = 4;
  let timeSigDen = 4;
  let sawKey = false;
  let sawTime = false;

  const scoreEvents: ExpectedNote[] = [];
  const rawChords: Array<{
    measureIndex: number;
    onsetBeats: number;
    symbol: string;
    rootPc: number;
    bassPc: number;
    chordPcs: number[];
  }> = [];
  const seenNoteIds = new Map<string, number>();

  let totalMeasures = 0;
  let maxCumulativeBeats = 0;
  let accidentalCount = 0;

  for (let pIdx = 0; pIdx < activeParts.length; pIdx++) {
    const partEl = activeParts[pIdx];
    const measures = directChildren(partEl, 'measure');
    if (measures.length > MAX_MEASURES) {
      throw new MusicXmlImportError(
        `Score has ${measures.length} measures (maximum supported for in-app import is ${MAX_MEASURES}).`,
      );
    }
    totalMeasures = Math.max(totalMeasures, measures.length);

    let divisions = 1;
    let curTimeNum = 4;
    let curTimeDen = 4;
    let cumulativeBeats = 0;

    for (let mIdx = 0; mIdx < measures.length; mIdx++) {
      const mEl = measures[mIdx];
      let cursorDivs = 0;
      let lastNoteOnsetDivs = 0;
      let maxCursorDivs = 0;

      for (let cIdx = 0; cIdx < mEl.children.length; cIdx++) {
        const el = mEl.children[cIdx];
        const tag = el.tag;

        if (tag === 'attributes') {
          const divStr = childText(el, 'divisions');
          if (divStr) {
            const parsedDiv = Number.parseFloat(divStr);
            if (Number.isFinite(parsedDiv) && parsedDiv > 0) {
              divisions = parsedDiv;
            }
          }
          const keyEl = directChildren(el, 'key')[0];
          if (keyEl && !sawKey) {
            const fifthsVal = Number.parseInt(childText(keyEl, 'fifths') || '0', 10);
            if (Number.isFinite(fifthsVal)) {
              keyFifths = Math.max(-7, Math.min(7, fifthsVal));
            }
            const mStr = childText(keyEl, 'mode').toLowerCase();
            if (mStr === 'minor' || mStr === 'major') {
              mode = mStr;
            }
            sawKey = true;
          }
          const timeEl = directChildren(el, 'time')[0];
          if (timeEl) {
            const b = Number.parseInt(childText(timeEl, 'beats') || '4', 10);
            const bt = Number.parseInt(childText(timeEl, 'beat-type') || '4', 10);
            if (b > 0 && bt > 0) {
              curTimeNum = b;
              curTimeDen = bt;
              if (!sawTime) {
                timeSigNum = b;
                timeSigDen = bt;
                sawTime = true;
              }
            }
          }
        } else if (tag === 'backup') {
          const dur = Number.parseFloat(childText(el, 'duration') || '0') || 0;
          cursorDivs = Math.max(0, cursorDivs - dur);
        } else if (tag === 'forward') {
          const dur = Number.parseFloat(childText(el, 'duration') || '0') || 0;
          cursorDivs += dur;
          if (cursorDivs > maxCursorDivs) maxCursorDivs = cursorDivs;
        } else if (tag === 'harmony' && pIdx === 0) {
          const parsedHarmony = parseHarmonyElement(el);
          if (parsedHarmony) {
            const onsetInMeasureQ = cursorDivs / divisions;
            rawChords.push({
              measureIndex: mIdx,
              onsetBeats: Number((cumulativeBeats + onsetInMeasureQ).toFixed(4)),
              symbol: parsedHarmony.symbol,
              rootPc: parsedHarmony.rootPc,
              bassPc: parsedHarmony.bassPc,
              chordPcs: parsedHarmony.chordPcs,
            });
          }
        } else if (tag === 'note') {
          // Skip grace notes and cue notes
          if (
            directChildren(el, 'grace').length > 0 ||
            directChildren(el, 'cue').length > 0
          ) {
            continue;
          }
          const isChord = directChildren(el, 'chord').length > 0;
          const isRest = directChildren(el, 'rest').length > 0;
          const durDivs = Number.parseFloat(childText(el, 'duration') || '0') || 0;

          const noteOnsetDivs = isChord ? lastNoteOnsetDivs : cursorDivs;
          if (!isChord) {
            lastNoteOnsetDivs = cursorDivs;
            cursorDivs += durDivs;
            if (cursorDivs > maxCursorDivs) maxCursorDivs = cursorDivs;
          }

          if (isRest || durDivs <= 0) continue;

          const pitchEl = directChildren(el, 'pitch')[0];
          if (!pitchEl) continue;

          const step = childText(pitchEl, 'step').toUpperCase();
          const baseSemi = STEP_TO_SEMITONE[step];
          const octave = Number.parseInt(childText(pitchEl, 'octave') || '', 10);
          if (baseSemi === undefined || !Number.isFinite(octave)) continue;
          const alter = Number.parseInt(childText(pitchEl, 'alter') || '0', 10) || 0;
          const midiPitch = (octave + 1) * 12 + baseSemi + alter;
          if (midiPitch < 21 || midiPitch > 108) continue;

          if (directChildren(el, 'accidental').length > 0) {
            accidentalCount += 1;
          }

          const staffText = childText(el, 'staff');
          let staffNum: 1 | 2;
          if (activeParts.length === 1) {
            staffNum = staffText === '2' ? 2 : 1;
          } else {
            staffNum = pIdx === 0 ? 1 : 2;
          }

          const tieEls = directChildren(el, 'tie');
          const hasTieStop = tieEls.some(
            (t) => (t.attrs.type ?? '').toLowerCase() === 'stop',
          );

          const onsetInMeasureQ = noteOnsetDivs / divisions;
          const durationBeats = Math.max(0.0625, Number((durDivs / divisions).toFixed(4)));
          const onsetTicks = Math.round(onsetInMeasureQ * TICKS_PER_QUARTER);
          const baseId = `m${mIdx}_s${staffNum}_b${onsetTicks}_p${midiPitch}`;
          const occ = seenNoteIds.get(baseId) ?? 0;
          seenNoteIds.set(baseId, occ + 1);
          const noteId = occ === 0 ? baseId : `${baseId}_v${occ + 1}`;

          scoreEvents.push({
            note_id: noteId,
            measure_index: mIdx,
            staff: staffNum,
            midi_pitch: midiPitch,
            onset_beats: Number((cumulativeBeats + onsetInMeasureQ).toFixed(4)),
            duration_beats: durationBeats,
            is_tied_continuation: hasTieStop,
            skill_tags: ['user_upload'],
          });

          if (scoreEvents.length > MAX_NOTES) {
            throw new MusicXmlImportError(
              `Score exceeds the maximum of ${MAX_NOTES} notes for in-app import.`,
            );
          }
        }
      }

      const nominalBarQuarters = (curTimeNum * 4) / curTimeDen;
      const measuredQuarters = maxCursorDivs > 0 ? maxCursorDivs / divisions : nominalBarQuarters;
      // Use nominal bar length unless pickup / explicit shorter bar
      const barQuarters =
        measuredQuarters > 0 && measuredQuarters < nominalBarQuarters * 0.9
          ? measuredQuarters
          : nominalBarQuarters;
      cumulativeBeats += barQuarters;
    }

    maxCumulativeBeats = Math.max(maxCumulativeBeats, cumulativeBeats);
  }

  if (totalMeasures === 0 || scoreEvents.length < 4) {
    throw new MusicXmlImportError(
      'This score does not have enough playable notes (minimum 4 piano notes required).',
    );
  }

  scoreEvents.sort((a, b) => a.onset_beats - b.onset_beats || a.midi_pitch - b.midi_pitch);

  // Build deduplicated melody events (top note per staff-1 onset) for Fake Book mode
  const staff1Events = scoreEvents.filter((ev) => ev.staff === 1);
  const melodyByOnset = new Map<number, ExpectedNote>();
  for (const ev of staff1Events) {
    const bucket = Math.round(ev.onset_beats * 48);
    const prev = melodyByOnset.get(bucket);
    if (!prev || ev.midi_pitch > prev.midi_pitch) {
      melodyByOnset.set(bucket, { ...ev, skill_tags: ['lead_sheet', 'user_upload'] });
    }
  }
  const melodyEvents = Array.from(melodyByOnset.values()).sort(
    (a, b) => a.onset_beats - b.onset_beats,
  );

  // Deduplicate & build chord spans
  rawChords.sort((a, b) => a.onsetBeats - b.onsetBeats);
  const dedupedChords: typeof rawChords = [];
  for (const ch of rawChords) {
    if (
      dedupedChords.length > 0 &&
      Math.abs(dedupedChords[dedupedChords.length - 1].onsetBeats - ch.onsetBeats) < 0.05
    ) {
      dedupedChords[dedupedChords.length - 1] = ch;
    } else {
      dedupedChords.push(ch);
    }
  }

  const chordEvents: ExpectedChordSpan[] = dedupedChords.map((ch, idx) => {
    const nextOnset =
      idx + 1 < dedupedChords.length ? dedupedChords[idx + 1].onsetBeats : maxCumulativeBeats;
    return {
      chord_id: `c${idx}_m${ch.measureIndex}_b${Math.round(ch.onsetBeats * TICKS_PER_QUARTER)}`,
      symbol: ch.symbol,
      measure_index: ch.measureIndex,
      onset_beats: ch.onsetBeats,
      duration_beats: Math.max(0.5, Number((nextOnset - ch.onsetBeats).toFixed(4))),
      root_pc: ch.rootPc,
      bass_pc: ch.bassPc,
      chord_pcs: ch.chordPcs,
    };
  });

  const chordSymbols = Array.from(new Set(chordEvents.map((c) => c.symbol)));

  const hasStaff1 = scoreEvents.some((e) => e.staff === 1);
  const hasStaff2 = scoreEvents.some((e) => e.staff === 2);
  const skillTags = ['user_upload'];
  if (hasStaff1 && !hasStaff2) skillTags.push('rh_only');
  if (hasStaff2 && !hasStaff1) skillTags.push('lh_only');
  if (accidentalCount / Math.max(scoreEvents.length, 1) > 0.08) skillTags.push('accidentals');

  const canImportLeadSheet = melodyEvents.length >= 4 && chordEvents.length >= 3;
  const canImportSightReading = scoreEvents.length >= 4;
  const recommendedMode: ImportTargetMode =
    canImportLeadSheet && !hasStaff2 ? 'lead_sheet' : 'sight_reading';

  // Estimate difficulty & sight-reading tempo
  const notesPerBeat = scoreEvents.length / Math.max(maxCumulativeBeats, 1);
  const rawDifficulty =
    540 +
    Math.abs(keyFifths) * 65 +
    notesPerBeat * 135 +
    (hasStaff1 && hasStaff2 ? 140 : 0) +
    (accidentalCount / Math.max(scoreEvents.length, 1)) * 280;
  const difficultyRating = Number(Math.max(480, Math.min(2050, rawDifficulty)).toFixed(1));
  const gradeBand = ratingToGradeBand(difficultyRating);

  const baseBpm =
    timeSigNum === 3 && timeSigDen === 4
      ? 84 - notesPerBeat * 6
      : timeSigNum === 6 && timeSigDen === 8
        ? 68 - notesPerBeat * 4
        : 80 - notesPerBeat * 6;
  const suggestedBpm = Math.round(Math.max(52, Math.min(92, baseBpm)) / 2) * 2;

  const sanitizedXmlBytes = new TextEncoder().encode(sanitizedXml);

  return {
    suggestedTitle,
    suggestedComposer,
    suggestedEra: recommendedMode === 'lead_sheet' ? 'Broadway / Custom' : 'My Uploads',
    recommendedMode,
    canImportSightReading,
    canImportLeadSheet,
    measureCount: totalMeasures,
    noteCount: scoreEvents.length,
    chordCount: chordEvents.length,
    chordSymbols,
    keyFifths,
    mode,
    timeSigNum,
    timeSigDen,
    suggestedBpm,
    difficultyRating,
    gradeBand,
    skillTags,
    sanitizedXmlBytes,
    scoreEvents,
    melodyEvents,
    chordEvents,
    warnings,
  };
}

function makeUploadId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function buildUserExcerptDetail(
  parsed: ParsedUserMusicXml,
  overrides: { title: string; composer: string; era: string },
): ExcerptDetail {
  const id = makeUploadId('user_ex');
  return {
    excerptId: id,
    workId: id,
    title: overrides.title.trim() || parsed.suggestedTitle,
    composer: overrides.composer.trim() || parsed.suggestedComposer,
    source: 'My Uploads',
    sourceLicense: 'Personal File',
    era: overrides.era.trim() || 'My Uploads',
    measureStart: 1,
    measureEnd: parsed.measureCount,
    measureCount: parsed.measureCount,
    isFullWork: true,
    keyFifths: parsed.keyFifths,
    mode: parsed.mode,
    timeSigNum: parsed.timeSigNum,
    timeSigDen: parsed.timeSigDen,
    suggestedBpm: parsed.suggestedBpm,
    noteCount: parsed.scoreEvents.length,
    difficultyRating: parsed.difficultyRating,
    gradeBand: parsed.gradeBand,
    skillTags: parsed.skillTags,
    mxlBlob: parsed.sanitizedXmlBytes,
    scoreEvents: parsed.scoreEvents,
  };
}

export function buildUserLeadSheetDetail(
  parsed: ParsedUserMusicXml,
  overrides: { title: string; composer: string; era: string },
): LeadSheetDetail {
  const id = makeUploadId('user_ls');
  return {
    leadSheetId: id,
    title: overrides.title.trim() || parsed.suggestedTitle,
    composer: overrides.composer.trim() || parsed.suggestedComposer,
    era: overrides.era.trim() || 'Broadway / Custom',
    source: 'My Uploads',
    sourceLicense: 'Personal File',
    measureCount: parsed.measureCount,
    keyFifths: parsed.keyFifths,
    mode: parsed.mode,
    timeSigNum: parsed.timeSigNum,
    timeSigDen: parsed.timeSigDen,
    suggestedBpm: parsed.suggestedBpm,
    difficultyRating: parsed.difficultyRating,
    gradeBand: parsed.gradeBand,
    chordSymbols: parsed.chordSymbols,
    mxlBlob: parsed.sanitizedXmlBytes,
    melodyEvents: parsed.melodyEvents,
    chordEvents: parsed.chordEvents,
  };
}
