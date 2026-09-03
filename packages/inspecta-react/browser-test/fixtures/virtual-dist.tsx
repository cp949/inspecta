import { createRef, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Inspecta, {
  type InspectaHandle,
  useJsonSearch,
  // Chrome83(Podman) floor validation은 `tsup.config.ts`의
  // `target: 'chrome75'`로 실제 다운레벨된 `dist/index.js`를 로드해야 의미가
  // 있다(vite dev server로 `../../src/index.js`를 서빙하면 esbuild가 최신
  // Chromium 기준으로 즉석 트랜스파일해 다운레벨 여부를 전혀 증명하지 못한다 —
  // `docs/virtualization-compatibility.md` "Chrome 83 (Podman) floor
  // validation" 절 참고). 그래서 이 fixture만 `virtual.tsx`와 달리
  // `../../dist/index.js`를 직접 import한다. `virtual.tsx`와 로직을
  // 의도적으로 동일하게 유지해(단 import 대상만 dist로 교체) 두 fixture 간
  // 동작 차이가 생기지 않게 한다 — 공유 모듈로 합치지 않은 이유도 이 import
  // 경로 차이 자체가 검증 대상이기 때문이다.
} from '../../dist/index.js';
// `tsup.config.ts`의 `injectStyle: false` 때문에 `dist/index.js`는 CSS를
// 자동 주입하지 않는다(소스를 직접 import하는 `virtual.tsx`는 vite dev
// server가 `src`의 `import './styles.css'`를 자동 주입해줘서 이 import가
// 없어도 됐다) — 실제 소비자처럼 `dist/index.css`를 명시적으로 import해야
// row 높이 등 실제 레이아웃이 적용된다(`package.json`의
// `exports["./index.css"]`와 동일한 진입점).
import '../../dist/index.css';

declare global {
  interface Window {
    __INSPECTA_VIRTUAL_TEST__: {
      readonly selectionCount: number;
      readonly focusCount: number;
      readonly commitCount: number;
      navigateTo(index: number): void;
    };
  }
}

performance.mark('inspecta-script-start');

const rootElement = document.getElementById('root');
if (rootElement === null) throw new Error('root element not found');
const root: HTMLElement = rootElement;

const mode = new URLSearchParams(location.search).get('mode') ?? 'virtual';
const value = new Uint32Array(100_000);
value[90_000] = 90_000;
const sharedReferenceTarget = { marker: 'reference-target' };
const referenceValue: Record<string, unknown> = { canonical: sharedReferenceTarget };
for (let index = 0; index < 64; index += 1) {
  referenceValue[`filler-${index}`] = index;
}
referenceValue.reference = sharedReferenceTarget;
const renderedValue =
  mode === 'omitted' || mode === 'false'
    ? new Uint32Array(8)
    : mode === 'reference'
      ? referenceValue
      : value;
const viewerRef = createRef<InspectaHandle>();
let selectionCount = 0;
let focusCount = 0;
let commitCount = 0;

if (mode === 'short' || mode === 'anchor') {
  document.documentElement.dataset.rowFixture = mode;
}
const shortStyle = document.createElement('style');
shortStyle.textContent = `
  [data-row-fixture="short"] [role="treeitem"] {
    height: 2px !important;
    min-height: 1px !important;
    line-height: 1px !important;
  }
  [data-row-fixture="anchor"][data-anchor-grown="true"]
    [role="treeitem"][data-anchor-grow-target="true"] {
    height: 120px !important;
    min-height: 120px !important;
  }
`;
document.head.append(shortStyle);

function navigateTo(index: number): void {
  viewerRef.current?.expandAndFocusPath([
    { kind: 'index', index, label: String(index) },
  ]);
}

function VirtualFixture() {
  const search = useJsonSearch(
    renderedValue,
    undefined,
    viewerRef,
    mode === 'search' ? '90000' : '',
  );
  const goToSearch = search.goTo;

  useLayoutEffect(() => {
    commitCount += 1;
    const commitMark = `inspecta-commit-${commitCount}`;
    performance.mark(commitMark);
    if (commitCount === 1) {
      try {
        performance.measure('inspecta-initial-render', 'inspecta-script-start', commitMark);
      } catch {
        // 'inspecta-script-start' mark가 없는 재실행(HMR 등)에서는 조용히 건너뛴다.
      }
    }
  });

  useEffect(() => {
    const navigateButton = document.getElementById('navigate-90000');
    const searchButton = document.getElementById('search-90000');
    const referenceButton = document.getElementById('reference-target');
    const growAnchorButton = document.getElementById('grow-anchor-row');
    const navigate = () => navigateTo(90_000);
    const navigateSearch = () => goToSearch(0);
    const navigateReference = () => {
      if (mode !== 'reference') return;
      const viewport = document.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
      if (viewport === null) return;
      viewport.scrollTop = viewport.scrollHeight;
      viewport.dispatchEvent(new Event('scroll'));
      const clickMountedReference = () => {
        const target = document.querySelector<HTMLButtonElement>('.document-reference');
        if (target === null) {
          requestAnimationFrame(clickMountedReference);
          return;
        }
        target.click();
      };
      requestAnimationFrame(clickMountedReference);
    };
    const growAnchorRow = () => {
      if (mode === 'anchor') document.documentElement.dataset.anchorGrown = 'true';
    };
    const recordFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const item = event.target.closest<HTMLElement>('[role="treeitem"]');
      if (item === null || event.target !== item) return;
      focusCount += 1;
    };
    navigateButton?.addEventListener('click', navigate);
    searchButton?.addEventListener('click', navigateSearch);
    referenceButton?.addEventListener('click', navigateReference);
    growAnchorButton?.addEventListener('click', growAnchorRow);
    root.addEventListener('focusin', recordFocus);
    return () => {
      navigateButton?.removeEventListener('click', navigate);
      searchButton?.removeEventListener('click', navigateSearch);
      referenceButton?.removeEventListener('click', navigateReference);
      growAnchorButton?.removeEventListener('click', growAnchorRow);
      root.removeEventListener('focusin', recordFocus);
    };
  }, [goToSearch]);

  const common = {
    ref: viewerRef,
    value: renderedValue,
    onSelect: () => {
      selectionCount += 1;
    },
  };
  return mode === 'omitted' ? (
    <Inspecta {...common} />
  ) : mode === 'false' ? (
    <Inspecta {...common} virtualization={false} />
  ) : (
    <Inspecta {...common} virtualization={{ height: 480 }} />
  );
}

createRoot(root).render(<VirtualFixture />);

window.__INSPECTA_VIRTUAL_TEST__ = {
  get selectionCount() {
    return selectionCount;
  },
  get focusCount() {
    return focusCount;
  },
  get commitCount() {
    return commitCount;
  },
  navigateTo,
};
