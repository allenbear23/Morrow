'use client';

import type { PresentationMode, PresentationSession, PresentationSingleResponse, PresentationStatus } from '@shared/contracts';
import { useState } from 'react';
import { InlineError } from '../Controls';
import { SetRow, Switch } from '../Group';
import { Sheet } from '../Sheet';
import { api } from '../../lib/api';
import { isoToTaipeiInput, SUBJECT_PRESETS, taipeiInputToIso } from '../../lib/slides';

export function ReportEditor({
  initial,
  onClose,
  onSaved,
}: {
  initial: PresentationSession | null;
  onClose: () => void;
  onSaved: (p: PresentationSession) => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const [mode, setMode] = useState<PresentationMode>(initial?.mode ?? 'individual');
  const [presentationDate, setPresentationDate] = useState(initial?.presentationDate ?? '');
  const [dueLocal, setDueLocal] = useState(isoToTaipeiInput(initial?.dueAt));
  const [allowLate, setAllowLate] = useState(initial?.allowLate ?? true);
  const [status, setStatus] = useState<PresentationStatus>(initial?.status ?? 'open');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = {
        title: title.trim(),
        subject: subject.trim(),
        description: description.trim(),
        mode,
        presentationDate: presentationDate.trim() || null,
        dueAt: taipeiInputToIso(dueLocal),
        allowLate,
        status,
      };
      const res = initial
        ? await api<PresentationSingleResponse>(`/api/presentations/${initial.id}`, {
            method: 'PUT',
            body: payload,
          })
        : await api<PresentationSingleResponse>('/api/presentations', {
            method: 'POST',
            body: payload,
          });
      onSaved(res.data);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title={initial ? '編輯上傳區' : '開新上傳區'} onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="input"
          aria-label="上傳區名稱"
          placeholder="上傳區名稱"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          autoFocus
          required
        />
        <div className="segmented" role="radiogroup" aria-label="怎麼交">
          <button type="button" role="radio" aria-checked={mode === 'individual'} onClick={() => setMode('individual')}>
            {'一人一份'}
          </button>
          <button type="button" role="radio" aria-checked={mode === 'group'} onClick={() => setMode('group')}>
            {'一組一份'}
          </button>
        </div>
        <div>
          <SetRow name="科目">
            <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={60} list="slide-subject-presets" placeholder="可不填" />
          </SetRow>
          <datalist id="slide-subject-presets">
            {SUBJECT_PRESETS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <SetRow name="哪天報告">
            <input className="input" type="date" value={presentationDate} onChange={(e) => setPresentationDate(e.target.value)} />
          </SetRow>
          <SetRow name="截止">
            <input className="input" type="datetime-local" value={dueLocal} onChange={(e) => setDueLocal(e.target.value)} />
          </SetRow>
          <SetRow name="可以補交">
            <Switch on={allowLate} onChange={setAllowLate} />
          </SetRow>
          {initial && (
            <SetRow name="開放繳交">
              <Switch on={status === 'open'} onChange={(on) => setStatus(on ? 'open' : 'closed')} />
            </SetRow>
          )}
        </div>
        <textarea
          className="input"
          aria-label="要注意什麼"
          placeholder="要注意什麼，可不填"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={1000}
        />
        {error && <InlineError message={error} />}
        <button type="submit" className="key is-main is-big" disabled={!title.trim() || busy}>
          {busy ? '儲存中…' : '存好'}
        </button>
      </form>
    </Sheet>
  );
}
