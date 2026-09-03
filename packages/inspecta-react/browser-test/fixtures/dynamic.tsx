import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Inspecta from '../../src/index.js';

declare global {
  interface Window {
    __removeX?: () => void;
  }
}

/**
 * review 11차 재검토 fix(Critical, browser-test 커버리지): P6(트리 밖 빈 영역 클릭 → 트리
 * 밖 input focus → active item 제거) 시나리오를 실제 Chromium에서 고정하려면 데이터를
 * 동적으로 바꿀 수 있는 fixture가 필요하다 — `main.tsx`는 정적 값 하나만 렌더한다.
 *
 * `window.__removeX()`를 호출하면 `x`를 값에서 제거한다(unregister를 유발해
 * `focusRecoveredActiveItem`/`treeOwnsFocus`가 호출되게 한다). **버튼 클릭이 아니라
 * `page.evaluate`로 상태를 바꾼다** — `<button>` 클릭은 브라우저가 그 버튼 자신에게 실제
 * DOM focus를 옮기는 부수효과가 있어(relatedTarget이 명확한 버튼이 되므로), "item 제거와
 * 무관한 UI 조작이 focus를 옮기는" 오염 없이 순수하게 "데이터만 바뀐다"를 재현하려면
 * 이 방식이 필요하다.
 *
 * `empty-area`는 tabindex가 없는 평범한 div라 클릭해도 아무 것도 focus되지 않는다
 * (relatedTarget=null인 blur만 발생시킨다 — 실제 브라우저에서 item 제거로 인한 blur와
 * 이벤트 수준에서 구분되지 않는 바로 그 애매한 케이스). `outside-input`은 트리와 무관한
 * 진짜 focus 대상이다.
 */
function App() {
  const [hasX, setHasX] = useState(true);
  useEffect(() => {
    window.__removeX = () => setHasX(false);
    return () => {
      delete window.__removeX;
    };
  }, []);
  const value = hasX ? { x: { y: 1 }, other: { v: 2 } } : { other: { v: 2 } };
  return (
    <div>
      <div data-testid="empty-area">빈 영역(비-focusable)</div>
      <input data-testid="outside-input" aria-label="outside-input" />
      <Inspecta value={value} onChange={() => {}} />
    </div>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('root element not found');
}
createRoot(container).render(<App />);
