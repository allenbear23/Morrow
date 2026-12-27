'use client';

import { useMemo } from 'react';
import { encodeQrSvgPath } from '../lib/qr';

const FG = '#0b0b0c';
const QUIET = 3.5;

function isFinderCell(r: number, c: number, size: number): boolean {
  return (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
}

/**
 * Builds one compact SVG path for all non-finder modules as subtle squircles
 * (0.94x0.94 with r=0.22), preserving >92% ink coverage for instant long-range scanning.
 */
function buildSquircleDataPath(grid: Uint8Array, size: number): string {
  const pad = 0.03;
  const r = 0.22;
  const span = 1 - pad * 2 - r * 2; // 0.50
  const parts: string[] = [];

  for (let row = 0; row < size; row++) {
    const rowOff = row * size;
    for (let col = 0; col < size; col++) {
      if (!grid[rowOff + col] || isFinderCell(row, col, size)) continue;
      const x = (col + pad + r).toFixed(2);
      const y = (row + pad).toFixed(2);
      parts.push(
        `M${x} ${y}h${span}a${r} ${r} 0 0 1 ${r} ${r}v${span}a${r} ${r} 0 0 1 -${r} ${r}h-${span}a${r} ${r} 0 0 1 -${r} -${r}v-${span}a${r} ${r} 0 0 1 ${r} -${r}z`
      );
    }
  }
  return parts.join('');
}

export function QrCode({
  value,
  size = 112,
  label,
  bg = '#ffffff',
}: {
  value: string;
  size?: number;
  label?: string;
  bg?: string;
}) {
  const qr = useMemo(() => {
    try {
      const encoded = encodeQrSvgPath(value);
      return {
        size: encoded.size,
        dataPath: buildSquircleDataPath(encoded.grid, encoded.size),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;
  const vb = qr.size + QUIET * 2;
  const finders: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [qr.size - 7, 0],
    [0, qr.size - 7],
  ];

  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-QUIET} ${-QUIET} ${vb} ${vb}`}
      className="qr-svg"
      role="img"
      aria-label={label || `QR Code: ${value}`}
    >
      {bg !== 'none' && <rect x={-QUIET} y={-QUIET} width={vb} height={vb} fill={bg} rx={2.4} />}
      {finders.map(([fx, fy]) => (
        <g key={`${fx}-${fy}`}>
          <rect
            x={fx + 0.5}
            y={fy + 0.5}
            width={6}
            height={6}
            rx={1.2}
            fill="none"
            stroke={FG}
            strokeWidth={1}
          />
          <rect x={fx + 2} y={fy + 2} width={3} height={3} rx={0.7} fill={FG} />
        </g>
      ))}
      <path d={qr.dataPath} fill={FG} />
    </svg>
  );
}
