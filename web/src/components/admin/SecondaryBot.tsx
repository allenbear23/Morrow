'use client';

import type { SecondaryBotStatusResponse } from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Icon } from '../Icon';
import { Panel } from './Panel';

const STATUS_LABEL: Record<SecondaryBotStatusResponse['data']['status'], { text: string; tone: string }> = {
  reserved: { text: '已預留（由倉庫擁有者對接）', tone: 'muted' },
  connected: { text: '已連線', tone: 'ok' },
  disconnected: { text: '未連線', tone: 'warn' },
  disabled: { text: '未啟用', tone: 'muted' },
};

/** Reserved boundary panel for the repository owner (Allen) to connect an external secondary LINE bot. */
export function SecondaryBotTab() {
  const [data, setData] = useState<SecondaryBotStatusResponse['data'] | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    setError('');
    api<SecondaryBotStatusResponse>('/api/secondary-bot/status')
      .then((r) => setData(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(refresh, [refresh]);

  const badge = data ? STATUS_LABEL[data.status] : { text: '查詢中…', tone: 'muted' };

  return (
    <Panel
      title="副帳號模組（預留介面）"
      note="此模組依規範保留給倉庫擁有者（Allen）外部對接與管理，不包含在 Cloudflare Workers 核心內。"
      actions={
        <button type="button" className="icon-button small" onClick={refresh} aria-label="重新查詢副帳號狀態">
          <Icon name="refresh" />
        </button>
      }
    >
      {error ? (
        <p className="inline-error">{error}</p>
      ) : !data ? (
        <p className="hint">{'正在查詢保留介面狀態…'}</p>
      ) : (
        <div className="reserved-card">
          <div className="reserved-kv">
            <span>{'模組狀態'}</span>
            <span className={`badge tone-${badge.tone}`}>{badge.text}</span>
          </div>
          <div className="reserved-kv">
            <span>{'管理方式'}</span>
            <strong>{'外部橋接（Reserved for Allen）'}</strong>
          </div>
          <div className="reserved-kv">
            <span>{'啟用開關'}</span>
            <span>{data.enabled ? '已開啟' : '未開啟'}</span>
          </div>
          <div className="reserved-kv">
            <span>{'橋接網址設定'}</span>
            <span>{data.bridgeUrlConfigured ? '已設定' : '尚未設定'}</span>
          </div>
          <div className="reserved-kv">
            <span>{'橋接憑證狀態'}</span>
            <span>{data.tokenConfigured ? '已設定' : '尚未設定'}</span>
          </div>
          <div className="reserved-kv">
            <span>{'指定群組'}</span>
            <span>{data.targetGroupId || '跟隨主推播群組'}</span>
          </div>
          <p className="hint" style={{ marginTop: 4 }}>
            {data.message || '副帳號登入與訊息發送介面已保留給倉庫擁有者自行整合。'}
          </p>
        </div>
      )}
    </Panel>
  );
}
