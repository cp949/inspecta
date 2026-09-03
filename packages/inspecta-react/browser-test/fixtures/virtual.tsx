import { createRef, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Inspecta, {
  type InspectaHandle,
  useJsonSearch,
} from '../../src/index.js';

declare global {
  interface Window {
    __INSPECTA_VIRTUAL_TEST__: {
      readonly selectionCount: number;
      readonly focusCount: number;
      /** 이 fixture 최상위 컴포넌트(`VirtualFixture`) 자신의 commit
       * (useLayoutEffect) 발생 횟수다. mount는 한 번만 일어나므로 browser validation 성능
       * harness는 이 값을 "초기 렌더가 commit됐는지" 판정에만 쓴다 — scroll이
       * 유발하는 내부 가상 목록 re-render는 이 컴포넌트를 다시 렌더하지 않으므로
       * scroll commit 판정에는 쓸 수 없다(그 판정은
       * `browser-test/virtualization-performance.spec.ts`가 실제 DOM
       * `MutationObserver`로 한다). */
      readonly commitCount: number;
      navigateTo(index: number): void;
    };
  }
}

// browser validation 성능 harness가 "초기 script 실행 시작"을 anchor로 잡는 mark다. 첫 commit
// mark와의 measure로 초기 렌더 latency를 계측한다.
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
