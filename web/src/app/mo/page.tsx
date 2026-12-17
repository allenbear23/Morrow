'use client';

import { MoPaste } from '../../components/MoPaste';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';

export default function MoPage() {
  return (
    <main>
      <PageHead
        title="Mo 助理"
        sub="貼上老師公告、截圖或 PDF 聯絡簿，自動整理成課表事項"
      />
      <div className="page-body">
        <StatusLine />
        <MoPaste standalone />
      </div>
    </main>
  );
}
