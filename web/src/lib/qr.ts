// Zero-dependency ISO/IEC 18004 QR Code (Versions 1–6, ECC-M, Byte Mode) encoder.
// Produces a compact SVG path for crisp rendering on classroom displays without external requests.

interface VersionSpec {
  version: number;
  size: number;
  blocks: number;
  dataPerBlock: number;
  ecPerBlock: number;
  align: number[];
}

// ISO/IEC 18004 Table 9 for Error Correction Level M (15% recovery)
const SPECS_M: VersionSpec[] = [
  { version: 1, size: 21, blocks: 1, dataPerBlock: 16, ecPerBlock: 10, align: [] },
  { version: 2, size: 25, blocks: 1, dataPerBlock: 28, ecPerBlock: 16, align: [6, 18] },
  { version: 3, size: 29, blocks: 1, dataPerBlock: 44, ecPerBlock: 26, align: [6, 22] },
  { version: 4, size: 33, blocks: 2, dataPerBlock: 32, ecPerBlock: 18, align: [6, 26] },
  { version: 5, size: 37, blocks: 2, dataPerBlock: 43, ecPerBlock: 24, align: [6, 30] },
  { version: 6, size: 41, blocks: 4, dataPerBlock: 27, ecPerBlock: 16, align: [6, 34] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : (x << 1) & 0xff;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function formatBitsM(mask: number): number {
  // ECC Level M = 00; 5-bit data = (00 << 3) | mask
  const data = mask & 7;
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 4; i >= 0; i--) {
    if ((rem >> (i + 10)) & 1) rem ^= gen << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(grid: Uint8Array, size: number): number {
  let score = 0;
  // Rule 1: runs of 5+ same-color modules
  for (let r = 0; r < size; r++) {
    let runColor = grid[r * size]!;
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = grid[r * size + c]!;
      if (v === runColor) runLen++;
      else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[c]!;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = grid[r * size + c]!;
      if (v === runColor) runLen++;
      else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r * size + c]!;
      if (v === grid[r * size + c + 1] && v === grid[(r + 1) * size + c] && v === grid[(r + 1) * size + c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: dark/light balance
  let dark = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i]) dark++;
  const pct = (dark * 100) / grid.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export interface QrMatrix {
  size: number;
  path: string;
  grid: Uint8Array;
}

export function encodeQrSvgPath(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  // Byte mode needs 4 (mode) + 8 (count) + 8 * len bits
  const requiredDataBytes = Math.ceil((12 + bytes.length * 8) / 8);
  const spec = SPECS_M.find((s) => s.blocks * s.dataPerBlock >= requiredDataBytes);
  if (!spec) {
    throw new Error('QR payload exceeds Version 6 ECC-M capacity');
  }

  const totalDataBytes = spec.blocks * spec.dataPerBlock;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // Character count (V1–V9)
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zeros)
  const capBits = totalDataBytes * 8;
  const term = Math.min(4, capBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    dataBytes[i] = v;
  }
  const padCycle = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < totalDataBytes; i++, p++) {
    dataBytes[i] = padCycle[p & 1]!;
  }

  // Split into RS blocks & interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataBytes.subarray(b * spec.dataPerBlock, (b + 1) * spec.dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b]![i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b]![i]!);
  }

  const size = spec.size;
  const base = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r * size + c] = dark ? 1 : 0;
    reserved[r * size + c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (reserved[ar * size + ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Dark module + reserve format info strips
  setFn(4 * spec.version + 9, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8 * size + i] = 1;
      reserved[i * size + 8] = 1;
    }
  }
  for (let i = size - 8; i < size; i++) {
    reserved[8 * size + i] = 1;
    reserved[i * size + 8] = 1;
  }

  // Place data bits in zig-zag columns
  const dataBits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) dataBits.push((cw >> b) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (reserved[r * size + c]) continue;
        base[r * size + c] = bitIdx < dataBits.length ? dataBits[bitIdx++]! : 0;
      }
    }
    upward = !upward;
  }

  // Try all 8 masks and pick the lowest penalty
  let bestGrid = base;
  let bestScore = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const grid = base.slice();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!reserved[idx] && maskCondition(mask, r, c)) {
          grid[idx]! ^= 1;
        }
      }
    }
    const fmt = formatBitsM(mask);
    // Write format info (MSB = bit 14, LSB = bit 0)
    const fmtBit = (i: number) => (fmt >> i) & 1;
    // Around top-left finder (row 8: bits 14..7; col 8: bits 6..0)
    for (let i = 0; i <= 5; i++) grid[8 * size + i] = fmtBit(14 - i);
    grid[8 * size + 7] = fmtBit(8);
    grid[8 * size + 8] = fmtBit(7);
    grid[7 * size + 8] = fmtBit(6);
    for (let i = 0; i <= 5; i++) grid[(5 - i) * size + 8] = fmtBit(5 - i);
    // Split copy (ISO/IEC 18004 Fig. 25: bottom-left col 8 = bits 14..8 bottom-up; top-right row 8 = bits 7..0 left-to-right)
    for (let i = 0; i <= 6; i++) grid[(size - 1 - i) * size + 8] = fmtBit(14 - i);
    for (let i = 0; i <= 7; i++) grid[8 * size + (size - 8 + i)] = fmtBit(7 - i);

    const score = penaltyScore(grid, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }

  // Build compact SVG path combining horizontal runs
  let path = '';
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (bestGrid[r * size + c]) {
        const start = c;
        while (c < size && bestGrid[r * size + c]) c++;
        path += `M${start} ${r}h${c - start}v1h-${c - start}z`;
      } else {
        c++;
      }
    }
  }

  return { size, path, grid: bestGrid };
}
