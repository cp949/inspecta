import { createRoot, type Root } from 'react-dom/client';
import Inspecta from '../../src/index.js';

declare global {
  interface Window {
    __removeX?: () => void;
  }
}

/**
 * review 12차 재검토 fix(Critical, browser-test 커버리지): P6-shadow(shadow DOM 안에서
 * 트리 밖(light DOM)으로 진짜 이동한 focus를 shadow 안 트리가 훔쳐오는 회귀) 시나리오를
 * 실제 Chromium에서 고정한다. `dynamic.tsx`(light DOM 전용)와 달리 Inspecta를 shadow
 * root 안에 마운트하고, `empty-area`/`outside-input`은 shadow 밖(light DOM)에 그대로
 * 둔다. React state 대신 `window.__removeX()`가 shadow 안 React root를 직접 다시
 * render해 "x 제거"를 흉내낸다(버튼 클릭이 그 버튼 자신으로 focus를 옮기는 부수효과를
 * 피하는 이유는 `dynamic.tsx`의 docstring과 동일).
 */
function renderValue(root: Root, hasX: boolean): void {
  const value = hasX ? { x: { y: 1 }, other: { v: 2 } } : { other: { v: 2 } };
  root.render(<Inspecta value={value} onChange={() => {}} />);
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('root element not found');
}

const emptyArea = document.createElement('div');
emptyArea.dataset.testid = 'empty-area';
emptyArea.textContent = '빈 영역(비-focusable)';
container.appendChild(emptyArea);

const outsideInput = document.createElement('input');
outsideInput.dataset.testid = 'outside-input';
outsideInput.setAttribute('aria-label', 'outside-input');
container.appendChild(outsideInput);

const shadowHost = document.createElement('div');
container.appendChild(shadowHost);
const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
const mountPoint = document.createElement('div');
shadowRoot.appendChild(mountPoint);

const shadowReactRoot = createRoot(mountPoint);
renderValue(shadowReactRoot, true);

window.__removeX = () => {
  renderValue(shadowReactRoot, false);
};
