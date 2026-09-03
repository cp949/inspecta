import type { ThemeObject } from '../types.js';

const THEME_KEYS = Object.freeze([
  'base00',
  'base01',
  'base02',
  'base03',
  'base04',
  'base05',
  'base06',
  'base07',
  'base08',
  'base09',
  'base0A',
  'base0B',
  'base0C',
  'base0D',
  'base0E',
  'base0F',
] as const);

/** base-16 theme 객체를 Proxy trap까지 포함해 fail-closed로 검증한다. */
export function isTheme(theme: unknown): theme is ThemeObject {
  if (typeof theme !== 'object' || theme === null) {
    return false;
  }
  try {
    return !Array.isArray(theme) && THEME_KEYS.every((key) => key in theme);
  } catch {
    return false;
  }
}
