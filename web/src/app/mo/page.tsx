'use client';

import { MoPaste } from '../../components/MoPaste';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';

export default function MoPage() {
  return (
    <main>
      <PageHead
        title="Mo"
        say="老師說了什麼？"
      />
      <div className="page-body">
        <StatusLine />
        <MoPaste standalone />
      </div>
    </main>
  );
}
