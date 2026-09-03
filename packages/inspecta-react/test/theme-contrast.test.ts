import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  mixOpaque,
  selectReadableColor,
} from '../src/themes/contrast.js';

describe('theme contrast helpers', () => {
  it('calculates WCAG contrast for six-digit hex and rgb colors', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('rgb(119, 119, 119)', 'rgb(255, 255, 255)')).toBeCloseTo(4.48, 2);
  });

  it('clamps rgb channels before calculating luminance', () => {
    expect(contrastRatio('rgb(-20, 0, 0)', 'rgb(300, 300, 300)')).toBe(21);
  });

  it('measures opaque rgba but leaves translucent colors without a claimed contrast ratio', () => {
    expect(contrastRatio('rgba(0, 0, 0, 1)', '#ffffff')).toBe(21);
    expect(contrastRatio('rgba(0, 0, 0, 0.5)', '#ffffff')).toBe(0);
  });

  it('keeps the first readable candidate in its supplied order', () => {
    expect(
      selectReadableColor(['#777777', '#000000', '#222222'], '#ffffff', '#ffffff'),
    ).toBe('#000000');
  });

  it('uses the fallback when no candidate has normal-text contrast', () => {
    expect(selectReadableColor(['#777777', '#888888'], '#ffffff', '#000000')).toBe('#000000');
  });

  it('mixes an opaque tint of the foreground over the background at the given ratio', () => {
    expect(mixOpaque('#ffffff', '#000000', 0)).toBe('rgb(0, 0, 0)');
    expect(mixOpaque('#ffffff', '#000000', 1)).toBe('rgb(255, 255, 255)');
    expect(mixOpaque('rgb(255, 0, 0)', 'rgb(0, 0, 0)', 0.5)).toBe('rgb(128, 0, 0)');
  });

  it('refuses to mix a translucent color, returning null instead of a misleading composite', () => {
    expect(mixOpaque('rgba(255, 255, 255, 0.5)', '#000000', 0.5)).toBeNull();
    expect(mixOpaque('#ffffff', 'rgba(0, 0, 0, 0.5)', 0.5)).toBeNull();
  });
});
