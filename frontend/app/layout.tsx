import type { Metadata, Viewport } from 'next';
import './globals.css';
import './community.css';

export const metadata: Metadata = {
  referrer: 'no-referrer',
  title: 'عمارة الفاروق | اللوحة المالية',
  description: 'الكشف المالي الشفاف لعمارة الفاروق',
  robots: { index: false, follow: false },
  icons: { icon: '/logo.jpg' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#10244f' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{__html:`try{document.documentElement.dataset.theme=localStorage.getItem("af-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")}catch{}`}} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
