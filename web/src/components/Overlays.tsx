'use client';

import { useEffect, useRef, useState } from 'react';
import { nextSchoolDay, schoolDayOf, weekOf } from '../lib/dates';
import { OTHER_PERIOD, type Day } from '../lib/school';
import { useApp } from '../lib/store';
import { Icon } from './Icon';
import { Sheet, useSheetClose } from './Sheet';
import { SlotSheet } from './SlotSheet';

/** A button that closes the sheet with the same exit animation as the close icon. */
function SheetDismissButton({ children }: { children: string }) {
  const close = useSheetClose();
  return (
    <button type="button" className="button" onClick={close}>
      {children}
    </button>
  );
}

/** The one sheet that can be open at a time, chosen by the app state. */
export function Sheets() {
  const app = useApp();
  const sheet = app.sheet;
  if (!sheet) return null;

  if (sheet.kind === 'login') {
    return (
      <Sheet title={sheet.auto ? '用 LINE 登入 Morrow' : '先登入 LINE'} onClose={() => app.openSheet(null)}>
        <p className="sheet-sub">{sheet.reason}</p>
        <p className="hint">{'班級課表、事項與值日資料只開放給已登入的班級成員查看；登入後才能新增事項、勾選完成與使用 Mo 助理。'}</p>
        <div className="button-row">
          <SheetDismissButton>{'稍後再說'}</SheetDismissButton>
          <button type="button" className="button primary" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        </div>
      </Sheet>
    );
  }

  if (sheet.kind === 'pick') {
    const next = nextSchoolDay(new Date());
    const day: Day = weekOf(next) === sheet.week ? (schoolDayOf(next) ?? 1) : 1;
    const week = sheet.week;
    return <SlotSheet key="pick" slot={{ week, day, period: OTHER_PERIOD }} picking mode={sheet.mode} />;
  }

  const { week, day, period } = sheet.slot;
  return <SlotSheet key={`${week}-${day}-${period}`} slot={sheet.slot} picking={false} mode={sheet.mode} />;
}

/** "Deleted, undo" bar; stays until used, closed, or replaced. */
export function UndoBar() {
  const { undo, setUndo } = useApp();
  const [busy, setBusy] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const shown = undo !== null;

  // A manual popover puts the undo bar in the top layer, above an open slot
  // sheet (z-index cannot cross a modal dialog's top layer). Without popover
  // support the class/z-index fallback keeps the old behaviour.
  useEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar || typeof bar.showPopover !== 'function') return;
    try {
      bar.showPopover();
    } catch {
      /* already showing or unsupported */
    }
  }, [shown, undo]);

  if (!undo) return null;
  const restore = async () => {
    setBusy(true);
    await undo.restore();
    setBusy(false);
    setUndo(null);
  };
  return (
    <div ref={barRef} className="toast glass" role="status" popover="manual">
      <span className="toast-text">{undo.label}</span>
      <button type="button" className="link-button" onClick={() => void restore()} disabled={busy}>
        {'復原'}
      </button>
      <button type="button" className="icon-button small" onClick={() => setUndo(null)} aria-label="關閉">
        <Icon name="close" />
      </button>
    </div>
  );
}

/** One line under the title when offline or items failed to load. */
export function StatusLine() {
  const { itemsState, itemsError, reloadItems, online, user, sessionReady } = useApp();
  if (!sessionReady || !user) return null;
  if (!online) {
    return (
      <p className="status-line">
        <Icon name="cloud" />
        <span>{'目前離線，顯示的是上次的資料。'}</span>
      </p>
    );
  }
  if (itemsState === 'error') {
    return (
      <p className="status-line is-error" role="alert">
        <Icon name="warning" />
        <span>{itemsError || '讀不到課表事項。'}</span>
        <button type="button" className="link-button" onClick={() => void reloadItems()}>
          {'再試一次'}
        </button>
      </p>
    );
  }
  return null;
}
