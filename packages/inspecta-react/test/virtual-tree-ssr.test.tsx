import { useInsertionEffect, type ReactNode } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Inspecta from '../src/index.js';

const fixture = { document: { leaf: 1 }, list: [0, 10, 20, 30, 40] };
let container: HTMLDivElement;

function HydrationCommitMarker({
  onCommit,
  children,
}: {
  readonly onCommit: () => void;
  readonly children: ReactNode;
}) {
  useInsertionEffect(onCommit, [onCommit]);
  return children;
}

function hydrationMismatchCalls(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.filter((args: unknown[]) =>
    args
      .map(String)
      .join(' ')
      .match(/hydration|did not match|server html/i),
  );
}

describe('가상 트리 SSR과 hydration', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('server frame와 first client frame이 일치한다', async () => {
    const html = renderToString(
      <Inspecta value={fixture} virtualization={{ height: 480 }} />,
    );
    container.innerHTML = html;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <Inspecta value={fixture} virtualization={{ height: 480 }} />,
          { onRecoverableError: (error) => console.error(error) },
        );
      });
      expect(hydrationMismatchCalls(errors)).toEqual([]);
    } finally {
      if (root !== undefined) await act(async () => root?.unmount());
      errors.mockRestore();
    }
  });

  it('server render는 browser viewport와 ResizeObserver를 관찰하지 않는다', () => {
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get');
    const resizeObserver = vi.fn();
    vi.stubGlobal('ResizeObserver', resizeObserver);

    renderToString(
      <Inspecta value={fixture} virtualization={{ height: 480 }} />,
    );

    expect(clientHeight).not.toHaveBeenCalled();
    expect(resizeObserver).not.toHaveBeenCalled();
  });

  it('browser viewport와 ResizeObserver 관찰은 hydration commit 뒤 시작한다', async () => {
    let committed = false;
    let observedBeforeCommit = false;
    const onCommit = () => {
      committed = true;
    };
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => {
        if (!committed) observedBeforeCommit = true;
        return 0;
      });
    const observe = vi.fn();
    const disconnect = vi.fn();
    const unobserve = vi.fn();
    class ResizeObserverFixture {
      constructor() {
        if (!committed) observedBeforeCommit = true;
      }

      observe = observe;
      disconnect = disconnect;
      unobserve = unobserve;
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverFixture);
    const view = (
      <HydrationCommitMarker onCommit={onCommit}>
        <Inspecta value={fixture} virtualization={{ height: 480 }} />
      </HydrationCommitMarker>
    );
    container.innerHTML = renderToString(view);
    let root: ReturnType<typeof hydrateRoot> | undefined;

    try {
      await act(async () => {
        root = hydrateRoot(container, view);
      });

      expect(committed).toBe(true);
      expect(observedBeforeCommit).toBe(false);
      expect(clientHeight).toHaveBeenCalled();
      expect(observe).toHaveBeenCalled();
    } finally {
      if (root !== undefined) await act(async () => root?.unmount());
    }
  });
});

describe('가상 트리 ARIA', () => {
  it('flat tree row에 exact level, position, size, expansion을 제공한다', () => {
    const screen = render(
      <Inspecta
        value={fixture}
        groupArraysAfterLength={2}
        virtualization={{ height: 480 }}
      />,
    );
    const tree = screen.getByRole('tree');
    const rootRow = screen.getByRole('treeitem', { name: /^root/ });
    const documentRow = screen.getByRole('treeitem', { name: /^document/ });
    const listRow = screen.getByRole('treeitem', { name: /^list/ });
    const groupRow = screen.getByRole('treeitem', { name: /Index 0-1/ });
    const leafRow = screen.getByRole('treeitem', { name: /^leaf/ });
    expect(tree).toBeInTheDocument();
    const cases = [
      ['root', rootRow, { level: '1', pos: '1', size: '1', expanded: 'true' }],
      [
        'document',
        documentRow,
        { level: '2', pos: '1', size: '2', expanded: 'true' },
      ],
      ['list', listRow, { level: '2', pos: '2', size: '2', expanded: 'true' }],
      [
        'array-group',
        groupRow,
        { level: '3', pos: '1', size: '3', expanded: 'false' },
      ],
    ] as const;
    for (const [name, row, expected] of cases) {
      expect(row, name).toHaveAttribute('aria-level', expected.level);
      expect(row, name).toHaveAttribute('aria-posinset', expected.pos);
      expect(row, name).toHaveAttribute('aria-setsize', expected.size);
      expect(row, name).toHaveAttribute('aria-expanded', expected.expanded);
    }
    expect(leafRow).not.toHaveAttribute('aria-expanded');
    expect(
      screen.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
  });

  it('sequential seek busy 중 현재 focus와 roving owner를 유지한다', () => {
    vi.useFakeTimers();
    const value = new Map<number, number>();
    for (let index = 0; index < 1_000; index += 1) value.set(index, index);
    const screen = render(
      <Inspecta value={value} virtualization={{ height: 48 }} />,
    );
    const tree = screen.getByRole('tree');
    const first = screen.getByRole('treeitem', { name: /^0 Number 0/ });
    fireEvent.pointerDown(first);
    first.focus();
    const activeBeforeBusy = document.activeElement;

    fireEvent.keyDown(first, { key: 'End' });

    expect(tree).toHaveAttribute('aria-busy', 'true');
    expect(document.activeElement).toBe(activeBeforeBusy);
    expect(
      screen.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
  });
});
