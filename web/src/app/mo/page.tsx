'use client';

import { useState } from 'react';
import { MoPaste } from '../../components/MoPaste';
import { StatusLine } from '../../components/Overlays';
import { Scene } from '../../components/Scene';

export default function MoPage() {
  const [say, setSay] = useState('老師說了什麼？');
  return (
    <main className="page">
      <Scene title="Mo" say={say} />
      <div className="ground is-narrow is-stack">
        <StatusLine />
        <MoPaste onSay={setSay} />
      </div>
    </main>
  );
}
