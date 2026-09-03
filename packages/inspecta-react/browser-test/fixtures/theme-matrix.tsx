import { useState } from 'react';
import { createRoot } from 'react-dom/client';
// 기본 테마와 임의의 Base16 ThemeObject를 같은 브라우저 테스트에서 검증하는 fixture.
// 배포 빌드의 동작과 CSS 레이어까지 확인할 수 있도록 dist 산출물을 import한다.
import Inspecta, { type ThemeKeys, type ThemeObject } from '../../dist/index.js';
import '../../dist/index.css';

const customDarkTheme: ThemeObject = {
  base00: '#101114',
  base01: '#1c1e22',
  base02: '#282b30',
  base03: '#3a3e44',
  base04: '#565c64',
  base05: '#d7dce2',
  base06: '#eef2f7',
  base07: '#ffffff',
  base08: '#ff6b6b',
  base09: '#f6bd60',
  base0A: '#ffd166',
  base0B: '#8bd450',
  base0C: '#4ecdc4',
  base0D: '#70a5fd',
  base0E: '#c792ea',
  base0F: '#e08fb0',
};

const customLightTheme: ThemeObject = {
  base00: '#ffffff',
  base01: '#f5f6f8',
  base02: '#e7e9ee',
  base03: '#d3d7de',
  base04: '#9aa1ab',
  base05: '#3d4451',
  base06: '#20242c',
  base07: '#0b0d10',
  base08: '#c0392b',
  base09: '#b0620a',
  base0A: '#a67c00',
  base0B: '#2f7a3c',
  base0C: '#1f8a8a',
  base0D: '#2457c5',
  base0E: '#7a3fae',
  base0F: '#a34a72',
};

const THEMES: Record<string, ThemeObject> = {
  'custom-dark': customDarkTheme,
  'custom-light': customLightTheme,
};

// query string이 custom 테마가 아니면 built-in 테마 이름으로 해석한다.
// 같은 fixture를 사용자 정의 테마와 built-in 테마 검증에 함께 사용할 수 있다.
const mode = new URLSearchParams(location.search).get('theme') ?? 'custom-dark';
const theme: ThemeKeys | ThemeObject = THEMES[mode] ?? (mode as ThemeKeys);

const sharedTarget = { label: 'one object, two paths' };
const initialValue = { left: sharedTarget, right: sharedTarget };

function waitFor300ms(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = window.setTimeout(finish, 300);
    const onAbort = () => {
      window.clearTimeout(timer);
      finish();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function ThemeMatrixFixture() {
  const [value] = useState<typeof initialValue>(initialValue);

  return (
    <Inspecta
      value={value}
      theme={theme}
      validationMessage="fixture 거부"
      onChange={(_event, { signal }) =>
        waitFor300ms(signal).then(() =>
          signal.aborted
            ? { status: 'rejected' as const }
            : { status: 'rejected' as const, message: 'theme-matrix fixture: 항상 거부' },
        )
      }
    />
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('root element not found');
createRoot(root).render(<ThemeMatrixFixture />);
