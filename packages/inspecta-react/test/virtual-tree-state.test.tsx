import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Suspense, createRef, startTransition, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import Inspecta from '../src/index.js';
import type { InspectaHandle } from '../src/index.js';
import { createLogicalInteractionState } from '../src/visibleTree/interactionState.js';
import {
  createIndexedProjection,
  createPinnedProjectionHarness,
  createProjectionFor,
  createProjectionInputs,
} from './support/virtualization.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe('가상 트리 interaction state', () => {
  // production break: normal row constructor가 detached를 생략하면 renderer가
  // window row와 interaction pin row를 명시적으로 구분할 수 없다.
  it('normal projection row는 detached=false를 명시한다', () => {
    expect(
      createIndexedProjection(100)
        .read()
        .rows.every((row) => row.detached === false),
    ).toBe(true);
  });

  // production break: edit draft와 editor DOM을 row-local state에만 두면 조상 collapse가
  // row를 unmount해 draft/identity를 잃고 focus도 surviving owner로 복구되지 않는다.
  it('collapse 뒤 DOM identity와 draft를 숨겨 보존하고 focus를 owner로 복구한다', () => {
    const view = render(
      <Inspecta
        value={{ items: { a: 1 } }}
        onChange={() => new Promise(() => {})}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(view.getByRole('button', { name: /Edit a value/ }));
    const editor = view.getByRole('textbox', { name: /a value/ });
    fireEvent.change(editor, { target: { value: 'draft' } });
    editor.focus();

    fireEvent.click(view.getByRole('button', { name: /^items.*collapse/ }));

    const owner = view.getByRole('treeitem', { name: /^items/ });
    expect(view.getByRole('textbox', { hidden: true })).toBe(editor);
    expect(editor).toHaveValue('draft');
    expect(editor.closest('[hidden]')).not.toBeNull();
    expect(editor.closest('[role="treeitem"]')).toHaveAttribute('aria-hidden', 'true');
    expect(owner).toHaveFocus();
    expect(owner).toHaveAttribute('tabindex', '0');
    expect(editor.closest('[role="treeitem"]')).toHaveAttribute('tabindex', '-1');
    expect(view.container.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
  });

  it('viewport 밖으로 이동해도 open edit node와 draft를 보존한다', () => {
    const view = render(
      <Inspecta
        value={Array.from({ length: 5_000 }, (_, index) => index)}
        groupArraysAfterLength={10_000}
        onChange={() => new Promise(() => {})}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(view.getByRole('button', { name: /^Edit 5 value/ }));
    const editor = view.getByRole('textbox', { name: /^5 value/ });
    fireEvent.change(editor, { target: { value: 'draft' } });
    const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);

    expect(editor).toBeInTheDocument();
    expect(editor).toHaveValue('draft');
  });

  it('pending과 terminal error origin을 settlement 정책까지 pin한다', async () => {
    const decision = deferred<{ status: 'rejected'; message: string }>();
    const view = render(
      <Inspecta
        value={Array.from({ length: 5_000 }, (_, index) => index)}
        groupArraysAfterLength={10_000}
        onChange={() => decision.promise}
        virtualization={{ height: 480 }}
      />,
    );
    const origin = view.getByRole('treeitem', { name: /^5 Number/ });
    fireEvent.click(view.getByRole('button', { name: /^Delete 5/ }));
    const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);
    await waitFor(() => {
      expect(view.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
    });
    expect(origin).toBeInTheDocument();

    await act(async () => {
      decision.resolve({ status: 'rejected', message: 'denied' });
      await decision.promise;
    });
    expect(view.getByRole('alert')).toHaveTextContent('denied');
    fireEvent.click(view.getByRole('button', { name: 'Dismiss change error' }));
    await waitFor(() => expect(origin).not.toBeInTheDocument());
  });

  // production break: transaction bridge가 commit 뒤 effect에서만 동작하면 consumer가
  // onChange 안에서 재진입 scroll할 때 immediate origin DOM이 pin 전에 unmount된다.
  it('재진입 onChange scroll 전에 immediate transaction origin을 pin한다', async () => {
    let viewport: HTMLElement | null = null;
    const view = render(
      <Inspecta
        value={Array.from({ length: 5_000 }, (_, index) => index)}
        groupArraysAfterLength={10_000}
        onChange={() => {
          if (viewport === null) throw new Error('virtual viewport가 필요하다.');
          viewport.scrollTop = 100_000;
          viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
          return { status: 'accepted' };
        }}
        virtualization={{ height: 480 }}
      />,
    );
    viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    const origin = view.getByRole('treeitem', { name: /^5 Number/ });

    fireEvent.click(view.getByRole('button', { name: /^Delete 5/ }));
    await act(async () => Promise.resolve());

    expect(origin).toBeInTheDocument();
  });

  // production break: replace-inputs가 shape 변화만으로 pin과 row cache를 비우면
  // consumer가 inline shouldCollapse를 넘기는 흔한 패턴에서 매 렌더마다 pending
  // transaction origin과 terminal error origin이 detached 상태로 사라진다.
  it('shape-only rerender를 반복해도 detached transaction과 terminal error origin을 유지한다', async () => {
    const decision = deferred<{ status: 'rejected'; message: string }>();
    const value = { items: { a: 1, b: 2 } };
    function Harness() {
      const [tick, setTick] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setTick((current) => current + 1)}>
            shape 갱신
          </button>
          <span>{tick}</span>
          <Inspecta
            value={value}
            shouldCollapse={() => false}
            onChange={() => decision.promise}
            virtualization={{ height: 480 }}
          />
        </>
      );
    }
    const view = render(<Harness />);
    const origin = view.getByRole('treeitem', { name: /^a Number/ });
    fireEvent.click(view.getByRole('button', { name: /^Delete a/ }));
    fireEvent.click(view.getByRole('button', { name: /^items.*collapse/ }));
    expect(origin).toHaveAttribute('hidden');

    for (let round = 0; round < 3; round += 1) {
      fireEvent.click(view.getByRole('button', { name: 'shape 갱신' }));
    }
    expect(origin).toBeInTheDocument();

    await act(async () => {
      decision.resolve({ status: 'rejected', message: 'denied' });
      await decision.promise;
    });
    expect(origin).toHaveTextContent('denied');

    for (let round = 0; round < 3; round += 1) {
      fireEvent.click(view.getByRole('button', { name: 'shape 갱신' }));
    }
    expect(origin).toBeInTheDocument();
    expect(origin).toHaveTextContent('denied');
  });

  // production break: 같은 wipe가 form pin도 지우면 collapse된 열린 editor row가
  // unmount→remount되어 draft는 남아도 DOM identity와 focus를 잃는다.
  it('shape-only rerender를 반복해도 collapse된 열린 form의 DOM identity를 유지한다', () => {
    const value = { items: { a: 1 } };
    function Harness() {
      const [tick, setTick] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setTick((current) => current + 1)}>
            shape 갱신
          </button>
          <span>{tick}</span>
          <Inspecta
            value={value}
            shouldCollapse={() => false}
            onChange={() => new Promise(() => {})}
            virtualization={{ height: 480 }}
          />
        </>
      );
    }
    const view = render(<Harness />);
    fireEvent.click(view.getByRole('button', { name: /Edit a value/ }));
    const editor = view.getByRole('textbox', { name: /a value/ });
    fireEvent.change(editor, { target: { value: 'draft' } });
    fireEvent.click(view.getByRole('button', { name: /^items.*collapse/ }));
    expect(view.getByRole('textbox', { hidden: true })).toBe(editor);

    for (let round = 0; round < 3; round += 1) {
      fireEvent.click(view.getByRole('button', { name: 'shape 갱신' }));
    }

    expect(view.getByRole('textbox', { hidden: true })).toBe(editor);
    expect(editor).toHaveValue('draft');
    expect(editor.closest('[role="treeitem"]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('collapse된 pin frame은 detached inactive row 하나를 포함한다', () => {
    const projection = createProjectionFor({ parent: { leaf: 1 } });
    const parent = projection.read().rows.find((row) => row.label === 'parent')!;
    const leaf = projection.read().rows.find((row) => row.label === 'leaf')!;
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });
    projection.send({
      type: 'intent',
      intent: { type: 'expand', id: parent.id, expanded: false },
    });

    const detached = projection.read().rows.filter((row) => row.detached);
    expect(detached).toHaveLength(1);
    expect(detached[0]).toMatchObject({
      active: false,
      ariaPosInSet: undefined,
      ariaSetSize: undefined,
    });
  });

  it('깊은 detached form 하나는 실제 64-row DOM 밖에 hidden treeitem 하나만 추가한다', async () => {
    const ref = createRef<InspectaHandle>();
    let nested: unknown = { leaf: 1 };
    const path = Array.from({ length: 100 }, (_, index) => ({
      kind: 'property' as const,
      key: `level-${index}`,
      label: `level-${index}`,
    }));
    for (let index = 99; index >= 0; index -= 1) {
      nested = { [`level-${index}`]: nested };
    }
    const value = {
      ...Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`padding-${index}`, index])),
      owner: nested,
    };
    const view = render(
      <>
        <button type="button">viewer 밖</button>
        <Inspecta
          ref={ref}
          value={value}
          onChange={() => new Promise(() => {})}
          virtualization={{ height: 768 }}
        />
      </>,
    );
    act(() => {
      ref.current?.expandAndFocusPath([
        { kind: 'property', key: 'owner', label: 'owner' },
        ...path,
        { kind: 'property', key: 'leaf', label: 'leaf' },
      ]);
    });
    const leaf = await view.findByRole('treeitem', { name: /^leaf Number 1/ });
    fireEvent.click(view.getByRole('button', { name: /^Edit leaf value/ }));
    expect(view.getByRole('textbox', { name: /^leaf value/ })).toBeInTheDocument();

    act(() => {
      ref.current?.expandAndFocusPath([
        { kind: 'property', key: 'owner', label: 'owner' },
      ]);
    });
    const owner = await view.findByRole('treeitem', { name: /^owner Object/ });
    expect(owner).toHaveFocus();
    fireEvent.click(view.getByRole('button', { name: /^owner.*collapse/ }));
    view.getByRole('button', { name: 'viewer 밖' }).focus();
    const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);

    await waitFor(() => {
      expect(view.container.querySelectorAll('[role="treeitem"]')).toHaveLength(65);
    });
    expect(view.container.querySelectorAll('[role="treeitem"][hidden]')).toHaveLength(1);
    expect(leaf).toHaveAttribute('hidden');
  });

  it('reason release는 다른 interaction pin을 해제하지 않는다', () => {
    const projection = createProjectionFor({ parent: { leaf: 1 } });
    const parent = projection.read().rows.find((row) => row.label === 'parent')!;
    const leaf = projection.read().rows.find((row) => row.label === 'leaf')!;
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });
    projection.send({
      type: 'pin',
      id: leaf.id,
      reason: 'transaction',
      pinned: true,
    });
    projection.send({
      type: 'intent',
      intent: { type: 'expand', id: parent.id, expanded: false },
    });
    projection.send({
      type: 'pin',
      id: leaf.id,
      reason: 'form',
      pinned: false,
    });
    projection.send({
      type: 'pin',
      id: leaf.id,
      reason: 'form',
      pinned: false,
    });
    expect(projection.read().rows.filter((row) => row.detached)).toHaveLength(1);

    projection.send({
      type: 'pin',
      id: leaf.id,
      reason: 'transaction',
      pinned: false,
    });
    expect(projection.read().rows.filter((row) => row.detached)).toHaveLength(0);
  });

  it('included row의 final pin release는 projection cache entry를 제거한다', () => {
    const projection = createProjectionFor({ parent: { leaf: 1 } });
    const parent = projection.read().rows.find((row) => row.label === 'parent')!;
    const leaf = projection.read().rows.find((row) => row.label === 'leaf')!;
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });
    projection.send({
      type: 'pin',
      id: leaf.id,
      reason: 'form',
      pinned: false,
    });
    projection.send({
      type: 'intent',
      intent: { type: 'expand', id: parent.id, expanded: false },
    });
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });

    expect(projection.read().rows.filter((row) => row.detached)).toHaveLength(0);
  });

  it('final detached pin release는 projection cache entry를 제거한다', () => {
    const harness = createPinnedProjectionHarness({ depth: 3 });
    harness.pinLeaf('form');
    harness.collapseRootOwner();
    expect(harness.projection.read().rows.filter(harness.isLeaf)).toHaveLength(1);

    harness.releaseLeaf('form');
    expect(harness.projection.read().rows.filter(harness.isLeaf)).toHaveLength(0);

    harness.pinLeaf('form');
    expect(harness.projection.read().rows.filter(harness.isLeaf)).toHaveLength(0);
  });

  it('실제 rejected→retry→accepted lifecycle은 detached origin을 마지막에 해제한다', async () => {
    const first = deferred<{ status: 'rejected'; message: string }>();
    const second = deferred<{ status: 'accepted' }>();
    const onChange = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const view = render(
      <Inspecta
        value={Array.from({ length: 5_000 }, (_, index) => index)}
        groupArraysAfterLength={10_000}
        onChange={onChange}
        virtualization={{ height: 480 }}
      />,
    );
    const origin = view.getByRole('treeitem', { name: /^5 Number/ });
    fireEvent.click(view.getByRole('button', { name: /^Delete 5/ }));
    const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);
    await waitFor(() => {
      expect(view.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
    });
    expect(origin).toBeInTheDocument();

    await act(async () => first.resolve({ status: 'rejected', message: 'denied' }));
    expect(view.getByRole('alert')).toHaveTextContent('denied');
    expect(origin).toBeInTheDocument();

    fireEvent.click(view.getByRole('button', { name: /^Delete 5/, hidden: true }));
    expect(view.getByRole('status')).toHaveTextContent('Saving change…');
    expect(view.queryByRole('alert')).not.toBeInTheDocument();
    expect(origin).toBeInTheDocument();

    await act(async () => second.resolve({ status: 'accepted' }));
    await waitFor(() => expect(origin).not.toBeInTheDocument());
  });

  it.each(['accepted', 'cancel', 'superseded', 'snapshot-replaced'] as const)(
    '실제 %s terminal은 유일한 transaction pin을 해제한다',
    async (terminal) => {
      const decision = deferred<{ status: 'accepted' }>();
      const value = Array.from({ length: 5_000 }, (_, index) => index);
      const onChange = () => decision.promise;
      const view = render(
        <Inspecta
          value={value}
          groupArraysAfterLength={10_000}
          onChange={onChange}
          virtualization={{ height: 480 }}
        />,
      );
      const origin = view.getByRole('treeitem', { name: /^5 Number/ });
      fireEvent.click(view.getByRole('button', { name: /^Delete 5/ }));
      const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
      if (viewport === null) throw new Error('virtual viewport가 필요하다.');
      viewport.scrollTop = 100_000;
      fireEvent.scroll(viewport);
      await waitFor(() => {
        expect(view.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
      });
      expect(origin).toBeInTheDocument();

      if (terminal === 'accepted') {
        await act(async () => decision.resolve({ status: 'accepted' }));
      } else if (terminal === 'cancel') {
        fireEvent.click(view.getByRole('button', { name: 'Cancel change' }));
      } else if (terminal === 'superseded') {
        view.rerender(
          <Inspecta
            value={value}
            groupArraysAfterLength={10_000}
            virtualization={{ height: 480 }}
          />,
        );
      } else {
        view.rerender(
          <Inspecta
            value={[...value]}
            groupArraysAfterLength={10_000}
            onChange={onChange}
            virtualization={{ height: 480 }}
          />,
        );
      }

      await waitFor(() => expect(origin).not.toBeInTheDocument());
    },
  );

  it('실제 failed→dismiss lifecycle은 terminal-error origin을 해제한다', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(
      <Inspecta
        value={Array.from({ length: 5_000 }, (_, index) => index)}
        groupArraysAfterLength={10_000}
        onChange={() => {
          throw new Error('consumer failed');
        }}
        virtualization={{ height: 480 }}
      />,
    );
    const origin = view.getByRole('treeitem', { name: /^5 Number/ });
    fireEvent.click(view.getByRole('button', { name: /^Delete 5/ }));
    const viewport = view.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);
    await waitFor(() => {
      expect(view.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
    });

    expect(view.getByRole('alert')).toHaveTextContent('Validation Error');
    expect(origin).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Dismiss change error' }));
    await waitFor(() => expect(origin).not.toBeInTheDocument());
    consoleError.mockRestore();
  });

  it('source replacement는 projection pin과 row cache를 비운다', () => {
    const projection = createProjectionFor({ parent: { leaf: 1 } });
    const leaf = projection.read().rows.find((row) => row.label === 'leaf')!;
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });
    projection.send({
      type: 'replace-inputs',
      inputs: createProjectionInputs({ replacement: 1 }),
    });
    projection.send({ type: 'pin', id: leaf.id, reason: 'form', pinned: true });

    expect(projection.read().rows.filter((row) => row.detached)).toHaveLength(0);
  });

  it('외부 snapshot replacement는 열린 virtual draft를 닫는다', () => {
    const onChange = () => undefined;
    const view = render(
      <Inspecta
        value={{ a: 1 }}
        onChange={onChange}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(view.getByRole('button', { name: /Edit a value/ }));
    fireEvent.change(view.getByRole('textbox', { name: /a value/ }), {
      target: { value: 'draft' },
    });

    view.rerender(
      <Inspecta
        value={{ a: 2 }}
        onChange={onChange}
        virtualization={{ height: 480 }}
      />,
    );

    expect(view.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
  });

  // production break: 새 generation render 중 store를 즉시 교체하면 그 render가
  // suspend/abandon된 뒤에도 committed editor record가 사라져 draft 갱신이 멈춘다.
  it('중단된 snapshot render는 committed virtual draft를 폐기하지 않는다', () => {
    const pending = new Promise<never>(() => {});
    function Suspender(): never {
      throw pending;
    }
    function Harness() {
      const [value, setValue] = useState({ a: 1 });
      const [blocked, setBlocked] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              startTransition(() => {
                setValue({ a: 2 });
                setBlocked(true);
              });
            }}
          >
            snapshot 교체
          </button>
          <Suspense fallback={<span>대기 중</span>}>
            <Inspecta
              value={value}
              onChange={() => undefined}
              virtualization={{ height: 480 }}
            />
            {blocked ? <Suspender /> : null}
          </Suspense>
        </>
      );
    }
    const view = render(<Harness />);
    fireEvent.click(view.getByRole('button', { name: /Edit a value/ }));
    const editor = view.getByRole('textbox', { name: /a value/ });
    fireEvent.change(editor, { target: { value: 'draft' } });

    fireEvent.click(view.getByRole('button', { name: 'snapshot 교체' }));
    fireEvent.change(editor, { target: { value: 'continued draft' } });

    expect(editor).toHaveValue('continued draft');
  });

  it('snapshot/adapters/change capability 교체는 path-keyed draft generation을 비운다', () => {
    const first = Symbol('first');
    const firstAdapters = Object.freeze([]);
    const secondAdapters = Object.freeze([]);
    const state = createLogicalInteractionState(first, firstAdapters, true);
    const path = [{ kind: 'property' as const, key: 'a', label: 'a' }];
    state.open(path, 'edit', 'draft');
    expect(state.read(path)?.draft).toBe('draft');

    state.replaceGeneration(first, secondAdapters, true);
    expect(state.read(path)).toBeUndefined();

    state.open(path, 'edit', 'adapter draft');
    state.replaceGeneration(first, secondAdapters, false);
    expect(state.read(path)).toBeUndefined();

    state.open(path, 'edit', 'capability draft');
    state.replaceGeneration(Symbol('second'), secondAdapters, false);
    expect(state.read(path)).toBeUndefined();
  });
});
