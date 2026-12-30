// Zero-dependency PKZIP (STORE / method 0) archive builder with UTF-8 filenames
// for one-click classroom batch downloads of student slides.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const CRC_CHUNK_BYTES = 512 * 1024;

function crc32Step(crc: number, bytes: Uint8Array, start: number, end: number): number {
  let next = crc;
  for (let i = start; i < end; i += 1) {
    next = CRC_TABLE[(next ^ bytes[i]!) & 0xff]! ^ (next >>> 8);
  }
  return next;
}

function crc32(bytes: Uint8Array): number {
  return (crc32Step(0xffffffff, bytes, 0, bytes.length) ^ 0xffffffff) >>> 0;
}

const yieldMainThread = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function crc32Async(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
  let crc = 0xffffffff;
  for (let offset = 0; offset < bytes.length; offset += CRC_CHUNK_BYTES) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const end = Math.min(bytes.length, offset + CRC_CHUNK_BYTES);
    crc = crc32Step(crc, bytes, offset, end);
    if (end < bytes.length) await yieldMainThread();
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, Math.min(2107, safe.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((safe.getMonth() + 1) << 5) | safe.getDate();
  const dosTime = (safe.getHours() << 11) | (safe.getMinutes() << 5) | Math.floor(safe.getSeconds() / 2);
  return { time: dosTime, date: dosDate };
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  modified?: Date;
}

function buildZipHeaders(
  nameBytes: Uint8Array,
  dataLength: number,
  crc: number,
  time: number,
  date: number,
  offset: number
): { localHeader: Uint8Array; centralHeader: Uint8Array } {
  // Local file header (30 bytes + filename)
  const localHeader = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(localHeader.buffer);
  lv.setUint32(0, 0x04034b50, true); // signature
  lv.setUint16(4, 20, true); // version needed
  lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
  lv.setUint16(8, 0, true); // STORE (no compression)
  lv.setUint16(10, time, true);
  lv.setUint16(12, date, true);
  lv.setUint32(14, crc, true);
  lv.setUint32(18, dataLength, true);
  lv.setUint32(22, dataLength, true);
  lv.setUint16(26, nameBytes.length, true);
  lv.setUint16(28, 0, true);
  localHeader.set(nameBytes, 30);

  // Central directory header (46 bytes + filename)
  const centralHeader = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(centralHeader.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, 0, true);
  cv.setUint16(12, time, true);
  cv.setUint16(14, date, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, dataLength, true);
  cv.setUint32(24, dataLength, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint16(30, 0, true);
  cv.setUint16(32, 0, true);
  cv.setUint16(34, 0, true);
  cv.setUint16(36, 0, true);
  cv.setUint32(38, 0, true);
  cv.setUint32(42, offset, true);
  centralHeader.set(nameBytes, 46);

  return { localHeader, centralHeader };
}

function uniqueEntryName(rawName: string, usedNames: Set<string>): string {
  const base = rawName.replace(/^\/+/, '').replace(/\\/g, '/') || 'file';
  if (!usedNames.has(base.toLowerCase())) {
    usedNames.add(base.toLowerCase());
    return base;
  }
  const dot = base.lastIndexOf('.');
  const slash = base.lastIndexOf('/');
  const hasExt = dot > slash + 1;
  const stem = hasExt ? base.slice(0, dot) : base;
  const ext = hasExt ? base.slice(dot) : '';
  let suffix = 2;
  let candidate = `${stem}_${suffix}${ext}`;
  while (usedNames.has(candidate.toLowerCase())) {
    suffix += 1;
    candidate = `${stem}_${suffix}${ext}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function finalizeZip(localParts: Uint8Array[], centralParts: Uint8Array[], entryCount: number, offset: number): Blob {
  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entryCount, true);
  ev.setUint16(10, entryCount, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...(localParts as unknown as BlobPart[]),
    ...(centralParts as unknown as BlobPart[]),
    eocd as unknown as BlobPart,
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

export function buildZipBlob(entries: ZipEntryInput[]): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const usedNames = new Set<string>();

  let offset = 0;

  for (const entry of entries) {
    const cleanName = uniqueEntryName(entry.name, usedNames);
    const nameBytes = encoder.encode(cleanName);
    const data = entry.data;
    const crc = crc32(data);
    const { time, date } = dosDateTime(entry.modified ?? new Date());
    const { localHeader, centralHeader } = buildZipHeaders(nameBytes, data.length, crc, time, date, offset);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  return finalizeZip(localParts, centralParts, entries.length, offset);
}

/** Main-thread-friendly async ZIP builder that yields between CRC32 chunks. */
export async function buildZipBlobAsync(entries: ZipEntryInput[], signal?: AbortSignal): Promise<Blob> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const usedNames = new Set<string>();

  let offset = 0;

  for (const entry of entries) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const cleanName = uniqueEntryName(entry.name, usedNames);
    const nameBytes = encoder.encode(cleanName);
    const data = entry.data;
    const crc = await crc32Async(data, signal);
    const { time, date } = dosDateTime(entry.modified ?? new Date());
    const { localHeader, centralHeader } = buildZipHeaders(nameBytes, data.length, crc, time, date, offset);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
    await yieldMainThread();
  }

  return finalizeZip(localParts, centralParts, entries.length, offset);
}
