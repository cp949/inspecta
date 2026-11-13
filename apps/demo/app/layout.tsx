import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '@cp949/inspecta-react demo',
  description: 'Interactive demo page for @cp949/inspecta-react components',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
