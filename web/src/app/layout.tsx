import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Sheets, UndoBar } from '../components/Overlays';
import { Sidebar } from '../components/Sidebar';
import { TabBar } from '../components/TabBar';
import { AppProvider } from '../lib/store';
import '../styles/foundation.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/week-motion.css';
import '../styles/chrome-motion.css';

const THEME_BOOT_SCRIPT = `(function(){try{var k=localStorage.getItem('morrow_theme');var r=document.documentElement;if(k==='light'||k==='dark'){r.dataset.theme=k;}else{delete r.dataset.theme;}var d=k==='dark'||(k!=='light'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',d?'#151311':'#f6f1ea');}catch(e){}})();`;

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
  themeColor: '#f6f1ea',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-Hant-TW" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/google-sans-latin-wght-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="tool">
        <div className="ambient-backdrop" aria-hidden="true" />
        <AppProvider>
          <div className="app-shell">
            <Sidebar />
            <div className="app-main">{children}</div>
          </div>
          <UndoBar />
          <TabBar />
          <Sheets />
        </AppProvider>
      </body>
    </html>
  );
}
