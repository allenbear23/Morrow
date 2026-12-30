'use client';

import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { MoPaste } from '../../components/MoPaste';
import { StatusLine } from '../../components/Overlays';
import { Scene } from '../../components/Scene';
import { useApp } from '../../lib/store';

export default function MoPage() {
  const app = useApp();
  const [say, setSay] = useState('老師說了什麼？');
  const [thinking, setThinking] = useState(false);
  const offline = !app.online;
  return (
    <main className="page">
      <Scene
        title="Mo"
        say={offline ? '沒有網路' : say}
        below={
          offline ? (
            <button type="button" className="key is-small is-sky" onClick={() => void app.reloadItems()}>
              <Icon name="refresh" />
              {'再試一次'}
            </button>
          ) : undefined
        }
        thinking={!offline && thinking}
      />
      <div className={offline ? 'ground is-narrow is-stack is-stale' : 'ground is-narrow is-stack'}>
        {!offline && <StatusLine />}
        <MoPaste onSay={setSay} onThinking={setThinking} />
      </div>
    </main>
  );
}
