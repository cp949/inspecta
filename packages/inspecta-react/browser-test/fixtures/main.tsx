import { createRoot } from 'react-dom/client';
import Inspecta from '../../src/index.js';

// 브라우저 테스트에서 소스 패키지를 마운트하는 최소 엔트리.
// 실제 소스와 styles.css를 Vite dev server에서 제공받도록 src를 직접 import한다.
const container = document.getElementById('root');
if (container === null) {
  throw new Error('root element not found');
}

// reference 이동을 두 경로(click, Enter)에서 검증할 수 있도록 동일한 객체를 두 위치에서
// 공유한다. 기존 테스트가 사용하는 `a`와 `nested`의 구조·순서는 유지하고, 얕은 경로를
// canonical occurrence로 만들기 위해 `wrapper`를 `branch`보다 앞에 둔다.
const referenceTarget = { value: 1 };

// 배열 그룹과 편집·선택 action을 브라우저에서 검증할 수 있도록 조건을 활성화한다.
// 콜백은 정적 fixture의 값을 바꾸지 않는 no-op이며, 버튼의 렌더링·가시성·키보드 포커스만
// 검증한다.
createRoot(container).render(
  <div data-testid="inspecta-main-fixture">
    <Inspecta
      value={{
        a: 1,
        nested: { b: 2 },
        wrapper: { reference: referenceTarget },
        branch: { holder: { target: referenceTarget } },
        list: [0, 10, 20, 30, 40, 50, 60],
      }}
      groupArraysAfterLength={3}
      onChange={() => {}}
      onSelect={() => {}}
    />
  </div>,
);
