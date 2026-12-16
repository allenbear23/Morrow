import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Sheets, UndoBar } from '../components/Overlays';
import { TabBar } from '../components/TabBar';
import { AppProvider } from '../lib/store';
import '../styles/foundation.css';
import '../styles/fonts.css';
import '../styles/app.css';

export const metadata: Metadata = {
  title: 'Morrow',
  description: '班級的課表、作業和考試，一眼看完。',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/mo/Mo-Tab.svg', type: 'image/svg+xml' },
      { url: '/mo/tab-32.png', type: 'image/png', sizes: '32x32' },
    ],
    apple: { url: '/mo/app-180.png', sizes: '180x180' },
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f1ea' },
    { media: '(prefers-color-scheme: dark)', color: '#151311' },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-Hant-TW">
      <body className="tool">
        <AppProvider>
          <div className="app">{children}</div>
          <UndoBar />
          <TabBar />
          <Sheets />
        </AppProvider>
      </body>
    </html>
  );
}
