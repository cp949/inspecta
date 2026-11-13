import type { ReactNode } from 'react';

export type IconName =
  | 'braces'
  | 'spark'
  | 'search'
  | 'palette'
  | 'layers'
  | 'arrow'
  | 'chevron'
  | 'check'
  | 'code'
  | 'pencil';

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  const paths: Record<IconName, ReactNode> = {
    braces: (
      <>
        <path d="M8 3H6.8A1.8 1.8 0 0 0 5 4.8v4A3.2 3.2 0 0 1 2.8 12 3.2 3.2 0 0 1 5 15.2v4A1.8 1.8 0 0 0 6.8 21H8M16 3h1.2A1.8 1.8 0 0 1 19 4.8v4a3.2 3.2 0 0 0 2.2 3.2 3.2 3.2 0 0 0-2.2 3.2v4a1.8 1.8 0 0 1-1.8 1.8H16" />
        <path d="M10 8h4M10 12h4M10 16h4" />
      </>
    ),
    spark: (
      <>
        <path d="m12 3 1.3 4.7L18 9l-4.7 1.3L12 15l-1.3-4.7L6 9l4.7-1.3Z" />
        <path d="m19 15 .6 2.4L22 18l-2.4.6L19 21l-.6-2.4L16 18l2.4-.6Z" />
      </>
    ),
    search: (
      <>
        <circle cx="10.8" cy="10.8" r="6.8" />
        <path d="m16 16 5 5" />
      </>
    ),
    palette: (
      <>
        <path d="M12 3a9 9 0 0 0 0 18h1.1a1.9 1.9 0 0 0 1.3-3.3 1.9 1.9 0 0 1 1.3-3.3H18a3 3 0 0 0 3-3A8.4 8.4 0 0 0 12 3Z" />
        <path d="M7.5 10h.1M9 6.8h.1M14 6.5h.1M17 9h.1" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 9 5-9 5-9-5Z" />
        <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
      </>
    ),
    arrow: (
      <>
        <path d="M5 12h14M13 6l6 6-6 6" />
      </>
    ),
    chevron: <path d="m9 18 6-6-6-6" />,
    check: <path d="m5 12 4 4L19 6" />,
    code: (
      <>
        <path d="m9 6-6 6 6 6" />
        <path d="m15 6 6 6-6 6" />
      </>
    ),
    pencil: (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </>
    ),
  };
  return <svg {...common}>{paths[name]}</svg>;
}
