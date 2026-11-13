interface RgbColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

const NORMAL_TEXT_CONTRAST = 4.5;
/** WCAG 1.4.11(Non-text Contrast) 기준 — 텍스트가 아닌 UI 컴포넌트 경계선(예: input border, focus indicator)에 적용한다. */
export const NON_TEXT_CONTRAST = 3;

function clampChannel(channel: number): number {
  return Math.min(255, Math.max(0, channel));
}

function parseColor(color: string): RgbColor | null {
  const hex = /^#([\da-f]{6})$/i.exec(color.trim());
  if (hex !== null) {
    const value = hex[1] ?? '';
    return {
      red: Number.parseInt(value.slice(0, 2), 16),
      green: Number.parseInt(value.slice(2, 4), 16),
      blue: Number.parseInt(value.slice(4, 6), 16),
      alpha: 1,
    };
  }

  const rgb =
    /^rgba?\(\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))\s*,\s*(-?(?:\d+\.?\d*|\.\d+))(?:\s*,\s*(-?(?:\d+\.?\d*|\.\d+)))?\s*\)$/i.exec(
      color.trim(),
    );
  if (rgb === null) {
    return null;
  }
  return {
    red: clampChannel(Number(rgb[1] ?? '')),
    green: clampChannel(Number(rgb[2] ?? '')),
    blue: clampChannel(Number(rgb[3] ?? '')),
    alpha: Math.min(1, Math.max(0, Number(rgb[4] ?? '1'))),
  };
}

/** True when a CSS color requires an unknown consumer backdrop to render faithfully. */
export function hasTransparentAlpha(color: string): boolean {
  const parsed = parseColor(color);
  return parsed !== null && parsed.alpha < 1;
}

/** Returns an rgba representation for a fully opaque supported color. */
export function withAlpha(color: string, alpha: number): string | null {
  const parsed = parseColor(color);
  if (parsed === null || parsed.alpha < 1) {
    return null;
  }
  return `rgba(${parsed.red}, ${parsed.green}, ${parsed.blue}, ${Math.min(1, Math.max(0, alpha))})`;
}

function relativeLuminance(color: RgbColor): number {
  const channel = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
}

/** WCAG relative-luminance contrast ratio. Unsupported CSS colors deterministically return 0. */
export function contrastRatio(foreground: string, background: string): number {
  const foregroundColor = parseColor(foreground);
  const backgroundColor = parseColor(background);
  if (
    foregroundColor === null ||
    backgroundColor === null ||
    foregroundColor.alpha < 1 ||
    backgroundColor.alpha < 1
  ) {
    return 0;
  }
  const lighter = Math.max(relativeLuminance(foregroundColor), relativeLuminance(backgroundColor));
  const darker = Math.min(relativeLuminance(foregroundColor), relativeLuminance(backgroundColor));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Composites an opaque tint of `foreground` over an opaque `background` at `ratio` (0-1) and
 * returns the resulting opaque rgb string. Returns null for either translucent input, since a
 * composite over an unknown backdrop cannot be claimed as opaque.
 */
export function mixOpaque(foreground: string, background: string, ratio: number): string | null {
  const foregroundColor = parseColor(foreground);
  const backgroundColor = parseColor(background);
  if (
    foregroundColor === null ||
    backgroundColor === null ||
    foregroundColor.alpha < 1 ||
    backgroundColor.alpha < 1
  ) {
    return null;
  }
  const clampedRatio = Math.min(1, Math.max(0, ratio));
  const mixChannel = (backgroundChannel: number, foregroundChannel: number) =>
    Math.round(backgroundChannel * (1 - clampedRatio) + foregroundChannel * clampedRatio);
  return `rgb(${mixChannel(backgroundColor.red, foregroundColor.red)}, ${mixChannel(backgroundColor.green, foregroundColor.green)}, ${mixChannel(backgroundColor.blue, foregroundColor.blue)})`;
}

/** Returns the first normal-text-readable candidate, preserving the caller's semantic priority. */
export function selectReadableColor(
  candidates: readonly string[],
  background: string,
  fallback: string,
  minimumContrast = NORMAL_TEXT_CONTRAST,
): string {
  return (
    candidates.find((candidate) => contrastRatio(candidate, background) >= minimumContrast) ??
    fallback
  );
}
