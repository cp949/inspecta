import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import Inspecta, { type ThemeObject, valueAdapter } from '../src/index.js';
import { contrastRatio, hasTransparentAlpha } from '../src/themes/contrast.js';
import Theme, { getThemeTokens } from '../src/themes/getStyle.js';
import { inspecta_grey } from '../src/themes/base16/inspecta-themes.js';

const BUILT_IN_THEMES = ['inspecta-default', 'monokai', 'ocean', 'solarized', 'twilight'] as const;

const customTheme: ThemeObject = {
  base00: '#111111',
  base01: '#222222',
  base02: '#333333',
  base03: '#444444',
  base04: '#555555',
  base05: '#666666',
  base06: '#777777',
  base07: '#888888',
  base08: '#999999',
  base09: '#aaaaaa',
  base0A: '#bbbbbb',
  base0B: '#cccccc',
  base0C: '#dddddd',
  base0D: '#eeeeee',
  base0E: '#ffffff',
  base0F: '#000000',
};

const darkCustomTheme: ThemeObject = {
  ...customTheme,
  base00: '#101114',
  base05: '#d7dce2',
  base06: '#eef2f7',
  base07: '#ffffff',
  base09: '#f6bd60',
  base0B: '#8bd450',
  base0D: '#70a5fd',
  base0E: '#c792ea',
};

const lowContrastOpaqueTheme: ThemeObject = {
  ...customTheme,
  base00: '#111111',
  base01: '#222222',
  base02: '#222222',
  base03: '#222222',
  base04: '#222222',
  base05: '#222222',
  base06: '#222222',
  base07: '#ffffff',
  base08: '#222222',
  base09: '#222222',
  base0A: '#222222',
  base0B: '#222222',
  base0C: '#222222',
  base0D: '#222222',
  base0E: '#222222',
  base0F: '#222222',
};

describe('테마 / 클립보드', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('문자열 및 커스텀 base16 테마를 value interface에 적용한다', () => {
    const { container: monokai } = render(<Inspecta value={{ a: 1 }} theme="monokai" />);
    const { container: custom } = render(<Inspecta value={{ a: 1 }} theme={customTheme} />);

    expect((monokai.querySelector('.inspecta-react') as HTMLElement).style.backgroundColor).toBe(
      'rgb(39, 40, 34)',
    );
    expect((custom.querySelector('.inspecta-react') as HTMLElement).style.backgroundColor).toBe(
      'rgb(17, 17, 17)',
    );
  });

  it('어두운 테마에서도 key와 type label은 밝은 색상으로 표시한다', () => {
    const { container } = render(<Inspecta value={{ a: 1 }} theme="monokai" />);
    const key = container.querySelector('.document-node-label') as HTMLElement;
    const type = container.querySelector('.data-type-label') as HTMLElement;

    expect(key.style.color).toBe('rgb(249, 248, 245)');
    expect(type.style.color).toBe('rgb(248, 248, 242)');
  });

  it('monokai와 dark custom theme의 root token은 읽기 가능한 key/type/value/control 색상을 제공한다', () => {
    for (const theme of ['monokai', darkCustomTheme] as const) {
      const { container, unmount } = render(<Inspecta value={{ a: 1 }} theme={theme} />);
      const root = container.querySelector('.inspecta-react') as HTMLElement;
      const background = root.style.getPropertyValue('--inspecta-background');

      expect(
        contrastRatio(root.style.getPropertyValue('--inspecta-key'), background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(root.style.getPropertyValue('--inspecta-type'), background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(root.style.getPropertyValue('--inspecta-value'), background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(root.style.getPropertyValue('--inspecta-control'), background),
      ).toBeGreaterThanOrEqual(4.5);
      unmount();
    }
  });

  it('collection-size 배지 배경은 실제로 렌더링되는 텍스트 색상(foreground — .object-size는 Theme()가 spread되지 않아 muted가 아니라 상속된 foreground로 그려진다)과 충돌하지 않고 실제 대비를 만족한다(object-size 회귀 방지, 실브라우저 evidence로 발견: monokai/ocean/solarized/twilight에서 배경·글자색이 동일해 배지가 안 보였다)', () => {
    for (const theme of BUILT_IN_THEMES) {
      const tokens = getThemeTokens(theme);
      expect(tokens.objectSizeBackground).not.toBe(tokens.foreground);
      expect(hasTransparentAlpha(tokens.objectSizeBackground)).toBe(false);
      // inspecta-default의 foreground는 'inherit' 리터럴이라(`--inspecta-background`가
      // 투명인 분기) 이 helper로는 대비를 주장할 수 없다 — 배경 칩 자체가 foreground와
      // 겹치지 않는 별도의 불투명 값이라는 것만 확인한다(위 assertion).
      if (!hasTransparentAlpha(tokens.foreground) && tokens.foreground !== 'inherit') {
        expect(
          contrastRatio(tokens.foreground, tokens.objectSizeBackground),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('object-size의 --inspecta-object-size-bg CSS 변수가 root에 실제로 배선된다', () => {
    const { container } = render(<Inspecta value={{ a: 1 }} theme="monokai" />);
    const root = container.querySelector('.inspecta-react') as HTMLElement;

    expect(root.style.getPropertyValue('--inspecta-object-size-bg')).toBe(
      getThemeTokens('monokai').objectSizeBackground,
    );
  });

  it('transaction-error 텍스트/닫기 아이콘 색상은 danger 배경 위에서 항상 불투명하고 읽기 가능하다(fontColor/iconColor 투명 회귀 방지, 실브라우저 evidence로 발견: inspecta-default는 background 토큰이 투명이라 에러 문구가 완전히 안 보였다)', () => {
    for (const theme of [...BUILT_IN_THEMES, darkCustomTheme] as const) {
      const tokens = getThemeTokens(theme);
      expect(hasTransparentAlpha(tokens.dangerForeground)).toBe(false);
      expect(contrastRatio(tokens.dangerForeground, tokens.danger)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('편집 적용 버튼(.document-edit-apply) 텍스트/체크 아이콘 색상은 control 배경 위에서 항상 불투명하다(실브라우저 evidence로 발견: inspecta-default는 background 토큰을 재사용해 텍스트가 완전히 투명했다)', () => {
    for (const theme of [...BUILT_IN_THEMES, darkCustomTheme] as const) {
      const tokens = getThemeTokens(theme);
      expect(hasTransparentAlpha(tokens.controlForeground)).toBe(false);
      // control이 'inherit'인 분기(투명 배경 테마)는 --inspecta-control이 CSS 폴백
      // #6a45f0(styles.css .document-edit-apply)로 렌더링되므로 그 폴백 기준으로 검증한다.
      const backgroundForContrast = tokens.control === 'inherit' ? '#6a45f0' : tokens.control;
      expect(contrastRatio(tokens.controlForeground, backgroundForContrast)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('모든 built-in 테마에서 border와 focus 토큰이 서로 다른 값으로 렌더링된다(포커스 시 input border-color가 실제로 바뀌어야 함 — solarized는 border/focus candidate가 각각 4.5:1을 통과 못해 동일한 foreground fallback(#fdf6e3)으로 수렴해 포커스 시 border-color 변화가 사라졌다)', () => {
    for (const theme of BUILT_IN_THEMES) {
      const tokens = getThemeTokens(theme);
      expect(tokens.border).not.toBe(tokens.focus);
    }
  });

  it('border/focus 토큰은 실제 base16 후보가 4.5:1 텍스트 기준을 통과 못해도 3:1(WCAG 1.4.11 non-text contrast) 이상이면 foreground로 fallback하지 않고 그 후보를 그대로 쓴다', () => {
    const tokens = getThemeTokens('solarized');
    // solarized의 border 후보(base03 #657b83)와 focus 후보(base0E #6c71c4)는 각각
    // 3.37/3.43으로 3:1은 통과하지만 4.5:1은 통과하지 못한다.
    expect(tokens.border).toBe('#657b83');
    expect(tokens.focus).toBe('#6c71c4');
    expect(contrastRatio(tokens.border, '#002b36')).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(tokens.focus, '#002b36')).toBeGreaterThanOrEqual(3);
  });

  it('document-edit-apply/cancel/multiline-toggle 버튼은 DOM 순서가 아니라 명시적 클래스로 스타일이 결정된다(구조 selector 회귀 방지, 실브라우저 evidence로 발견: string 타입 편집에서 여러 줄 토글 버튼이 첫 번째라 편집 적용 대신 accent-fill과 체크 아이콘을 가져갔다)', () => {
    const { container } = render(
      <Inspecta value={{ a: 'x' }} theme="monokai" onChange={() => undefined} />,
    );
    fireEvent.click(container.querySelector('[aria-label="Edit a value"]') as HTMLButtonElement);

    expect(container.querySelector('.document-edit-multiline-toggle')).not.toBeNull();
    expect(container.querySelector('.document-edit-apply')).not.toBeNull();
    expect(container.querySelector('.document-edit-cancel')).not.toBeNull();
  });

  it('consumer가 라이브러리 UI label과 접근성 label을 부분 override할 수 있다', () => {
    const { container } = render(
      <Inspecta
        value={{ a: 'x' }}
        copy={{}}
        onChange={() => undefined}
        labels={{
          ui: {
            copy: (label) => `복사 ${label}`,
            copyTitle: '클립보드로 복사',
            edit: (label) => `${label} 편집`,
            multilineEdit: '여러 줄 편집',
            valueType: (label) => `${label} 형식`,
            typeOption: (type) =>
              ({ string: '문자열', number: '숫자', boolean: '불리언', null: '널' })[type],
          },
          typeLabels: { string: '문자열' },
        }}
      />,
    );

    expect(container.querySelector('[aria-label="복사 a"]')).not.toBeNull();
    expect(container.querySelector('[title="클립보드로 복사"]')).not.toBeNull();
    expect(container.querySelector('.document-node-string .data-type-label')?.textContent).toBe(
      '문자열',
    );
    fireEvent.click(container.querySelector('[aria-label="a 편집"]') as HTMLButtonElement);
    expect(container.querySelector('[aria-label="여러 줄 편집"]')).not.toBeNull();
  });

  it('consumer style continues to override the themed root style', () => {
    const { container } = render(
      <Inspecta value={{ a: 1 }} theme="monokai" style={{ backgroundColor: '#123456' }} />,
    );

    expect((container.querySelector('.inspecta-react') as HTMLElement).style.backgroundColor).toBe(
      'rgb(18, 52, 86)',
    );
  });

  it.each([
    ['inspecta-default', 'inspecta-default', '#002b36', 'rgb(0, 43, 54)'],
    ['inspecta-grey', inspecta_grey, 'rgba(1, 1, 1, 0.7)', 'rgba(1, 1, 1, 0.7)'],
  ] as const)(
    '%s keeps backdrop-dependent root inheritance on light and dark consumer surfaces',
    (_name, theme, expectedTokenKey, expectedRenderedKey) => {
      for (const surface of [
        { backgroundColor: '#ffffff', color: '#111827' },
        { backgroundColor: '#111827', color: '#f8fafc' },
      ]) {
        const { container, unmount } = render(
          <div style={surface}>
            <Inspecta value={{ a: 1 }} theme={theme} />
          </div>,
        );
        const root = container.querySelector('.inspecta-react') as HTMLElement;
        const key = container.querySelector('.document-node-label') as HTMLElement;

        expect(root.style.getPropertyValue('--inspecta-foreground')).toBe('inherit');
        expect(root.style.getPropertyValue('--inspecta-control')).toBe('inherit');
        expect(root.style.getPropertyValue('--inspecta-key')).toBe(expectedTokenKey);
        expect(key.style.color).toBe(expectedRenderedKey);
        unmount();
      }
    },
  );

  it('opaque low-contrast palettes render readable disclosure icons and ellipses', () => {
    const { container, unmount } = render(
      <Inspecta value={{ nested: { value: 1 } }} theme={lowContrastOpaqueTheme} />,
    );
    const expandedIcon = container.querySelector('.expanded-icon svg') as SVGElement;

    expect(contrastRatio(expandedIcon.style.color, '#111111')).toBeGreaterThanOrEqual(3);
    unmount();

    const { container: collapsed } = render(
      <Inspecta value={{ nested: { value: 1 } }} theme={lowContrastOpaqueTheme} collapsed />,
    );
    const collapsedIcon = collapsed.querySelector('.collapsed-icon svg') as SVGElement;
    const { container: ellipsis } = render(
      <span {...Theme(lowContrastOpaqueTheme, 'ellipsis')}>…</span>,
    );

    expect(contrastRatio(collapsedIcon.style.color, '#111111')).toBeGreaterThanOrEqual(3);
    expect(
      contrastRatio((ellipsis.firstChild as HTMLElement).style.color, '#111111'),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('installs derived hover and focus-shadow tokens on the root boundary', () => {
    const { container } = render(<Inspecta value={{ a: 1 }} theme={lowContrastOpaqueTheme} />);
    const root = container.querySelector('.inspecta-react') as HTMLElement;

    expect(root.style.getPropertyValue('--inspecta-hover')).toMatch(/^rgba\(/);
    expect(root.style.getPropertyValue('--inspecta-focus-shadow')).toMatch(/^rgba\(/);
  });

  it('개발 환경에서는 대비 후보가 전부 부족한 opaque theme을 한 번만 진단한다', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unreadableTheme: ThemeObject = {
      ...customTheme,
      base00: '#111111',
      base01: '#222222',
      base02: '#222222',
      base03: '#222222',
      base04: '#222222',
      base05: '#222222',
      base06: '#222222',
      base07: '#222222',
      base08: '#222222',
      base09: '#222222',
      base0A: '#222222',
      base0B: '#222222',
      base0C: '#222222',
      base0D: '#222222',
      base0E: '#222222',
      base0F: '#222222',
    };

    try {
      render(<Inspecta value={{ a: 1 }} theme={unreadableTheme} />);
      render(<Inspecta value={{ b: 2 }} theme={unreadableTheme} />);

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        'inspecta-react error:',
        'theme contrast is invalid; using readable semantic color fallbacks.',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('revoked Proxy theme은 render를 중단하지 않고 기본 theme으로 fallback한다', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { proxy, revoke } = Proxy.revocable(customTheme, {});
    revoke();

    try {
      expect(() => render(<Inspecta value={{ value: 1 }} theme={proxy} />)).not.toThrow();
      expect(errorSpy).toHaveBeenCalledWith(
        'inspecta-react error:',
        'theme prop must be a theme name or valid base-16 theme object.',
        'defaulting to "inspecta-default" theme',
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('strict JSON CopyResult text만 DOM clipboard fallback에 전달한다', () => {
    document.execCommand = vi.fn(() => true);
    const onCopy = vi.fn();
    const screen = render(
      <Inspecta value={{ a: 1 }} copy={{ defaultFormat: 'strict-json', onCopy }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(onCopy).toHaveBeenCalledWith({
      ok: true,
      format: 'strict-json',
      path: [],
      text: '{\n  "a": 1\n}',
    });
    expect(document.querySelector('textarea')).not.toBeInTheDocument();
    expect(screen.getByText('Copied')).toBeInTheDocument();
  });

  it('strict JSON 실패 시 clipboard에 쓰지 않고 readable 선택지를 표시한다', () => {
    document.execCommand = vi.fn(() => true);
    const onCopy = vi.fn();
    const screen = render(
      <Inspecta
        value={42n}
        copy={{
          defaultFormat: 'strict-json',
          allowAlternateFormat: true,
          onCopy,
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(document.execCommand).not.toHaveBeenCalled();
    expect(onCopy).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        format: 'strict-json',
        code: 'NON_JSON_VALUE',
      }),
    );
    expect(screen.getByRole('button', { name: /Copy as readable/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Copy as readable/ }));
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(onCopy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ok: true,
        format: 'readable',
        text: '[BigInt 42n]',
      }),
    );
  });

  it('negative zero를 strict JSON number 0으로 clipboard에 쓴다', () => {
    document.execCommand = vi.fn(() => true);
    const onCopy = vi.fn();
    const screen = render(<Inspecta value={-0} copy={{ defaultFormat: 'strict-json', onCopy }} />);

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(onCopy).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        format: 'strict-json',
        path: [],
        text: '0',
      }),
    );
  });

  it('action-time strictJson 실패는 clipboard 없이 diagnostic과 Opaque DOM 전환을 전달한다', async () => {
    const adapter = valueAdapter('hidden-copy-action')
      .when((value): value is string => typeof value === 'string')
      .scalar(() => ({
        kind: 'secret',
        typeLabel: 'Secret',
        summary: 'hidden',
      }))
      .strictJson(() => {
        throw new Error('copy failed');
      })
      .hideRawSelection()
      .build();
    const onAdapterDiagnostic = vi.fn();
    const onSelect = vi.fn();
    document.execCommand = vi.fn(() => true);
    const screen = render(
      <Inspecta
        value="raw secret"
        adapters={[adapter]}
        onAdapterDiagnostic={onAdapterDiagnostic}
        onSelect={onSelect}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(document.execCommand).not.toHaveBeenCalled();
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'hidden-copy-action',
        phase: 'copy',
        code: 'ADAPTER_THROW',
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
        'document-node-opaque',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'hidden-copy-action',
        presentation: expect.objectContaining({ status: 'opaque' }),
        raw: { available: false },
      }),
    );
  });

  it('copy=false면 복사 control을 렌더링하지 않는다', () => {
    const screen = render(<Inspecta value={{ a: 1 }} copy={false} />);

    expect(screen.queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument();
  });

  it('복사 성공 시 텍스트 대신 아이콘에 pulse class가 붙고 일정 시간 후 사라진다', () => {
    vi.useFakeTimers();
    document.execCommand = vi.fn(() => true);
    const screen = render(<Inspecta value={{ a: 1 }} copy={{ defaultFormat: 'strict-json' }} />);

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(document.querySelector('.copy-icon--copied')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1200);
    });

    expect(document.querySelector('.copy-icon--copied')).not.toBeInTheDocument();
  });

  it('복사 성공은 시각적으로 숨겨진 aria-live 영역을 통해 스크린리더에 전달된다', () => {
    document.execCommand = vi.fn(() => true);
    const screen = render(<Inspecta value={{ a: 1 }} copy={{ defaultFormat: 'strict-json' }} />);

    const liveRegion = document.querySelector('[aria-live="polite"]');
    expect(liveRegion).toBeInTheDocument();
    expect(liveRegion).toHaveTextContent('');

    fireEvent.click(screen.getByRole('button', { name: /Copy root/ }));

    expect(liveRegion).toHaveTextContent('Copied');
  });
});
