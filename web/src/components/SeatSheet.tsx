'use client';

import { useState } from 'react';
import { InlineError } from './Controls';
import { Sheet } from './Sheet';
import { saveSeat, type User } from '../lib/auth';
import { useApp } from '../lib/store';

const HIGHEST_SEAT = 99;

/** Asks a member for the seat number. Closing it is how to skip. An empty field gives the number up. */
export function SeatSheet({ user, onClose }: { user: User; onClose: () => void }) {
  const app = useApp();
  const [seat, setSeat] = useState(user.seatNumber ? String(user.seatNumber) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const number = seat === '' ? null : Number(seat);
  const valid = number === null ? user.seatNumber != null : number >= 1 && number <= HIGHEST_SEAT;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      app.setUser(await saveSeat(user, number), app.isAdmin);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title="你是幾號？" onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="input seat-input"
          aria-label="座號"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={seat}
          onChange={(e) => {
            setSeat(e.target.value.replace(/\D/g, ''));
            setError('');
          }}
          aria-invalid={error !== ''}
          autoFocus
        />
        {error && <InlineError message={error} />}
        <button type="submit" className="key is-main is-big" disabled={!valid || busy}>
          {busy ? '儲存中…' : '存好'}
        </button>
      </form>
    </Sheet>
  );
}
