// frontend/app/layout.js

import { IBM_Plex_Sans } from 'next/font/google';

import './globals.css';
import SimpleNumberInput from './components/SimpleNumberInput';

const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], display: 'swap' });

export const metadata = {
  title: 'HKD ERP Suite',
  description: 'User registration and login for the ERP suite.',
  icons: {
    icon: '/HKD_LOGO.png',
    shortcut: '/HKD_LOGO.png',
    apple: '/HKD_LOGO.png',
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`min-h-screen bg-zinc-100 text-zinc-900 antialiased selection:bg-teal-700/20 ${plex.className}`}
      >
        <SimpleNumberInput />
        {children}
      </body>
    </html>
  );
}