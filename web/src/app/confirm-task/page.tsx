'use client';

import { useEffect } from 'react';

/** Old LINE messages still link here; the confirm step now lives in the paste sheet on the home tab. */
export default function ConfirmTaskPage() {
  useEffect(() => { window.location.replace('/'); }, []);
  return <main className="article"><p>正在打開 Morrow…</p></main>;
}
