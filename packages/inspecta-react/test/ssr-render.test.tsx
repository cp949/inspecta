import { act } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Inspecta from '../src/index.js';

describe('서버 사이드 렌더링(SSR)', () => {
  it('renderToString으로 프리렌더해도 getServerSnapshot 누락 에러 없이 성공한다', () => {
    // Next.js 등에서 "use client" 컴포넌트도 정적 프리렌더(SSG) 단계에서 서버 렌더를
    // 거친다. useSyncExternalStore가 getServerSnapshot(3번째 인자) 없이 2-argument로만
    // 호출되면 이 경로에서 "Missing getServerSnapshot, which is required for
    // server-rendered content" 에러가 던져진다(review gate report 재현 대상).
    expect(() => renderToString(<Inspecta value={{ a: 1, list: [1, 2] }} />)).not.toThrow();
  });

  it('서버 렌더 결과가 semantic token root와 row 영역을 포함한다', () => {
    const html = renderToString(<Inspecta value={{ a: 1, nested: { b: 2 } }} />);

    expect(html).toContain('class="inspecta-react"');
    expect(html).toContain('--inspecta-background:');
    expect(html).toContain('role="tree"');
    expect(html).toContain('role="treeitem"');
    for (const area of ['disclosure', 'label', 'value', 'metadata', 'actions']) {
      expect(html).toContain(`data-inspecta-area="${area}"`);
    }
  });

  it('동일 props로 서버 렌더 결과를 hydrate해도 mismatch를 보고하지 않는다', async () => {
    const value = { a: 1 };
    const container = document.createElement('div');
    container.innerHTML = renderToString(<Inspecta value={value} />);
    document.body.append(container);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;

    try {
      await act(async () => {
        root = hydrateRoot(container, <Inspecta value={value} />, {
          onRecoverableError: (error) => console.error(error),
        });
        await Promise.resolve();
      });

      expect(consoleError).not.toHaveBeenCalled();
      expect(container.querySelector('.inspecta-react')).not.toBeNull();
      expect(container.querySelector('[data-inspecta-area="actions"]')).not.toBeNull();
    } finally {
      if (root !== undefined) {
        await act(async () => root?.unmount());
      }
      consoleError.mockRestore();
      container.remove();
    }
  });
});
