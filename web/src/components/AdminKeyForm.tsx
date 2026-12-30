'use client';

import { QrLoginCard } from './QrLoginCard';
import type { User } from '../lib/auth';
import { useApp } from '../lib/store';

/** Signs an administrator in on a computer by scanning a QR code with a logged-in mobile admin. */
export function AdminKeyForm({ onSuccess }: { onSuccess?: (user: User) => void } = {}) {
  const app = useApp();

  return (
    <QrLoginCard
      target="admin"
      onApproved={({ user }) => {
        if (user) {
          app.setUser(user, true);
          onSuccess?.(user);
        } else {
          window.location.reload();
        }
      }}
    />
  );
}
