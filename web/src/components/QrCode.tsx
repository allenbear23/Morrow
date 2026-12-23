'use client';

import { useMemo } from 'react';
import { encodeQrSvgPath } from '../lib/qr';

export function QrCode({
  value,
  size = 112,
  label,
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const qr = useMemo(() => {
    try {
      return encodeQrSvgPath(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!qr) return null;
  const quiet = 2;
  const vb = qr.size + quiet * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${vb} ${vb}`}
      className="qr-svg"
      role="img"
      aria-label={label || `QR Code: ${value}`}
      shapeRendering="crispEdges"
    >
      <rect x={-quiet} y={-quiet} width={vb} height={vb} fill="#ffffff" rx={2} />
      <path d={qr.path} fill="#141413" />
    </svg>
  );
}
