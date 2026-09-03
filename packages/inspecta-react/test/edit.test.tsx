import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import Inspecta, {
  type ChangeDecision,
  type ChangeHandler,
  type ChangeTransactionContext,
  valueAdapter,
} from '../src/index.js';

const aPath = [{ kind: 'property', key: 'a', label: 'a' }] as const;

function replaceA(screen: ReturnType<typeof render>, input = '2') {
  fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
  fireEvent.change(screen.getByRole('textbox', { name: /a value/ }), {
    target: { value: input },
  });
  fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('공개 편집 event', () => {
  it('virtual row에서 parse 실패 후 type을 전환하면 이전 type 기준 error banner를 지운다', () => {
    const screen = render(
      <Inspecta value={{ a: null }} onChange={() => {}} virtualization={{ height: 480 }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
    fireEvent.change(screen.getByRole('combobox', { name: /a type/ }), {
      target: { value: 'number' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /a value/ }), {
      target: { value: 'not-a-number' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();

    fireEvent.change(screen.getByRole('combobox', { name: /a type/ }), {
      target: { value: 'string' },
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('virtual row도 편집, 삭제, 추가 action 계약을 유지한다', () => {
    const onEdit = vi.fn();
    const editView = render(
      <Inspecta
        value={{ a: 1 }}
        onChange={onEdit}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(editView.getByRole('button', { name: /Edit a value/ }));
    fireEvent.change(editView.getByRole('textbox', { name: /a value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(editView.getByRole('button', { name: /Apply edit/ }));
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'replace', path: aPath, nextRoot: { a: 2 } }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    editView.unmount();

    const onRemove = vi.fn();
    const removeView = render(
      <Inspecta
        value={[1, 2]}
        onChange={onRemove}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(removeView.getByRole('button', { name: /Delete 0/ }));
    expect(onRemove).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'remove', nextRoot: [2] }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    removeView.unmount();

    const onInsert = vi.fn();
    const insertView = render(
      <Inspecta
        value={{ a: 1 }}
        defaultValue={false}
        onChange={onInsert}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(insertView.getByRole('button', { name: /Add item to root/ }));
    fireEvent.change(insertView.getByRole('textbox', { name: /New key/ }), {
      target: { value: 'added' },
    });
    fireEvent.click(insertView.getByRole('button', { name: /Apply add/ }));
    expect(onInsert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'insert', nextRoot: { a: 1, added: false } }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it.each(['edit', 'add'] as const)(
    '외부 value 교체는 열린 virtual %s draft를 버린다',
    (mode) => {
      const onChange = vi.fn();
      const screen = render(
        <Inspecta
          value={{ a: 1 }}
          onChange={onChange}
          virtualization={{ height: 480 }}
        />,
      );

      if (mode === 'edit') {
        fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /a value/ }), {
          target: { value: '7' },
        });
      } else {
        fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /New key/ }), {
          target: { value: 'stale' },
        });
      }

      screen.rerender(
        <Inspecta
          value={{ a: 99 }}
          onChange={onChange}
          virtualization={{ height: 480 }}
        />,
      );

      expect(
        screen.queryByRole('textbox', { name: mode === 'edit' ? /a value/ : /New key/ }),
      ).not.toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it('onChange가 제거되면 열린 virtual 추가 폼을 버린다', () => {
    const value = { a: 1 };
    const screen = render(
      <Inspecta
        value={value}
        onChange={() => {}}
        virtualization={{ height: 480 }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /New key/ }), {
      target: { value: 'stale' },
    });

    screen.rerender(
      <Inspecta value={value} virtualization={{ height: 480 }} />,
    );

    expect(screen.queryByRole('textbox', { name: /New key/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply add/ })).not.toBeInTheDocument();
  });

  it('public index의 sync/async ChangeHandler 계약을 보장한다', () => {
    const syncHandler: ChangeHandler<{ a: number }> = (event, context) => {
      context satisfies ChangeTransactionContext;
      return event.nextRoot.a > 0 ? undefined : false;
    };
    const asyncHandler: ChangeHandler<{ a: number }> = async (event, context) => {
      context satisfies ChangeTransactionContext;
      return event.nextRoot.a > 0
        ? ({ status: 'accepted' } satisfies ChangeDecision)
        : ({ status: 'rejected', message: 'positive only' } satisfies ChangeDecision);
    };

    // @ts-expect-error ChangeHandler는 bare boolean async result를 허용하지 않는다.
    const invalidAsyncHandler: ChangeHandler<{ a: number }> = async () => true;

    expect(syncHandler).toBeTypeOf('function');
    expect(asyncHandler).toBeTypeOf('function');
    expect(invalidAsyncHandler).toBeTypeOf('function');
  });

  it('scalar root도 빈 Document Path로 편집한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={1} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit root value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /root value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'replace',
        path: [],
        previousRoot: 1,
        nextRoot: 2,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('값 교체를 하나의 onChange event로 전달한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    replaceA(screen);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(
      {
        kind: 'replace',
        path: aPath,
        adapterId: 'inspecta.number',
        previousRoot: { a: 1 },
        nextRoot: { a: 2 },
        previousValue: 1,
        nextValue: 2,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('JSON Object 추가와 Array 삭제가 같은 onChange 계약을 사용한다', () => {
    const onObjectChange = vi.fn();
    const objectScreen = render(
      <Inspecta value={{ a: 1 }} defaultValue={false} onChange={onObjectChange} />,
    );
    fireEvent.click(objectScreen.getByRole('button', { name: /Add item to root/ }));
    fireEvent.change(objectScreen.getByRole('textbox', { name: /New key/ }), {
      target: { value: 'added' },
    });
    fireEvent.click(objectScreen.getByRole('button', { name: /Apply add/ }));
    expect(onObjectChange).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'insert',
        path: [],
        adapterId: 'inspecta.object',
        previousRoot: { a: 1 },
        nextRoot: { a: 1, added: false },
        nextValue: false,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const onArrayChange = vi.fn();
    const arrayScreen = render(<Inspecta value={[1, 2]} onChange={onArrayChange} />);
    fireEvent.click(arrayScreen.getByRole('button', { name: /Delete 0/ }));
    expect(onArrayChange).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'remove',
        path: [{ kind: 'index', index: 0, label: '0' }],
        previousRoot: [1, 2],
        nextRoot: [2],
        previousValue: 1,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('Array 추가는 모달 없이 defaultValue를 끝에 추가한다', () => {
    const onChange = vi.fn();
    const screen = render(
      <Inspecta value={{ list: [1, 2] }} defaultValue="new" onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Add item to list/ }));

    expect(screen.queryByRole('textbox', { name: /New key/ })).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'insert',
        path: [{ kind: 'property', key: 'list', label: 'list' }],
        nextRoot: { list: [1, 2, 'new'] },
        nextValue: 'new',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('중복 Object 키는 추가 적용을 허용하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /New key/ }), {
      target: { value: 'a' },
    });

    expect(screen.queryByRole('button', { name: /Apply add/ })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('false 거부는 root banner 없이 origin alert와 명시적 dismiss를 제공한다', () => {
    const screen = render(
      <Inspecta value={{ a: 1 }} onChange={() => false} validationMessage="커스텀 오류" />,
    );

    replaceA(screen);

    expect(screen.container.querySelector('.validation-failure')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('커스텀 오류');
    fireEvent.click(screen.getByRole('button', { name: /Dismiss edit error/ }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('codec parse 실패는 editor에 남고 onChange를 호출하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ count: 1n }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit count value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /count value/ }), {
      target: { value: '1.2n' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
    expect(screen.getByRole('textbox', { name: /count value/ })).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Promise onChange를 pending으로 받아 두 번째 mutation을 호출하지 않는다', async () => {
    const gate = deferred<ChangeDecision>();
    const onChange = vi.fn(() => gate.promise);
    const onAdapterDiagnostic = vi.fn();
    const screen = render(
      <Inspecta
        value={{ a: 1, b: 2 }}
        onChange={onChange}
        onAdapterDiagnostic={onAdapterDiagnostic}
      />,
    );

    replaceA(screen);
    fireEvent.click(screen.getByRole('button', { name: /Delete b/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve({ status: 'accepted' }));
    expect(onAdapterDiagnostic).not.toHaveBeenCalled();
  });

  // production break: pending mutation이 origin 이외의 mutation button을 계속 활성화하면
  // 서로 다른 nextRoot 제안이 같은 controlled snapshot에서 동시에 시작될 수 있다.
  it('remove pending 동안 모든 mutation만 잠그고 copy/select는 유지한다', () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta value={{ a: 1, b: 2 }} onChange={onChange} onSelect={onSelect} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));

    expect(screen.container.querySelector('.inspecta-react')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /^Delete b/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Copy b/ })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /^Select b value/ })).not.toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');
    fireEvent.click(screen.getByRole('button', { name: /^Delete b/ }));
    expect(onChange).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Cancel change/ }));
    expect(signal.aborted).toBe(true);
  });

  // production break: immediate array insert가 form 전용 상태 표시를 재사용하지 못하면
  // rejection의 origin, retry, dismiss를 사용자가 관찰하거나 제어할 수 없다.
  it('array append rejection은 parent origin에 남고 새 submission이 기존 오류를 지운다', async () => {
    const first = deferred<ChangeDecision>();
    const second = deferred<ChangeDecision>();
    const onChange = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const screen = render(<Inspecta value={{ list: [1] }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /^Add item to list/ }));
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');

    await act(async () => first.resolve({ status: 'rejected', message: '배열 저장 거부' }));

    const error = screen.getByRole('alert');
    expect(error).toHaveClass('document-transaction-error');
    expect(error).toHaveTextContent('배열 저장 거부');
    fireEvent.click(screen.getByRole('button', { name: /^Add item to list/ }));

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['viewer', 'external'] as const)(
    '숨은 nested immediate remove reject는 ancestry와 origin alert를 복구하고 %s focus ownership을 지킨다',
    async (focusOwner) => {
      const gate = deferred<ChangeDecision>();
      const screen = render(
        <>
          <input aria-label="외부 입력" />
          <Inspecta value={{ nested: { child: 1 }, sibling: 2 }} onChange={() => gate.promise} />
        </>,
      );
      const child = screen.getByRole('treeitem', { name: /^child Number 1/ });
      child.focus();
      fireEvent.pointerDown(child);
      fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
      fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
      const outside = screen.getByRole('textbox', { name: '외부 입력' });
      if (focusOwner === 'external') outside.focus();

      await act(async () => gate.resolve({ status: 'rejected', message: '삭제 거부' }));

      expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute('aria-expanded', 'true');
      const restoredChild = screen.getByRole('treeitem', { name: /^child Number 1/ });
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('삭제 거부');
      expect(alert.closest('[role="treeitem"]')).toBe(restoredChild);
      if (focusOwner === 'viewer') expect(restoredChild).toHaveFocus();
      else expect(outside).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: /Dismiss change error/ }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('숨은 nested array insert unexpected failure은 예외를 노출하지 않고 parent origin을 다시 펼쳐 포커스한다', async () => {
    const gate = deferred<ChangeDecision>();
    const failure = new Error('internal array persistence detail');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const screen = render(
        <Inspecta
          value={{ nested: { list: [1] }, sibling: 2 }}
          defaultValue={0}
          onChange={() => gate.promise}
          validationMessage="안전한 배열 저장 오류"
        />,
      );
      const list = screen.getByRole('treeitem', { name: /^list Array/ });
      list.focus();
      fireEvent.pointerDown(list);
      fireEvent.click(screen.getByRole('button', { name: /^Add item to list/ }));
      fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
      await act(async () => gate.reject(failure));

      expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('treeitem', { name: /^list Array/ })).toHaveFocus();
      expect(screen.getByRole('alert')).toHaveTextContent('안전한 배열 저장 오류');
      expect(screen.queryByText('internal array persistence detail')).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(failure);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('synthetic array group 안의 immediate remove reject는 group과 origin을 다시 펼친다', async () => {
    const gate = deferred<ChangeDecision>();
    const screen = render(
      <Inspecta value={{ list: [0, 1, 2] }} groupArraysAfterLength={2} onChange={() => gate.promise} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Index 0-1 expand/ }));
    const item0 = screen.getByRole('treeitem', { name: /^0 Number 0/ });
    item0.focus();
    fireEvent.pointerDown(item0);
    fireEvent.click(screen.getByRole('button', { name: /^Delete 0/ }));
    fireEvent.click(screen.getByRole('button', { name: /Index 0-1 collapse/ }));
    await act(async () => gate.resolve({ status: 'rejected', message: '그룹 삭제 거부' }));

    expect(screen.getByRole('treeitem', { name: /Index 0-1/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('treeitem', { name: /^0 Number 0/ })).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('그룹 삭제 거부');
  });

  it.each(['rejected', 'failed'] as const)(
    'edit(%s)는 Change 접두사로 delete/add와 구분된다',
    async (outcome) => {
      const gate = deferred<ChangeDecision>();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const screen = render(<Inspecta value={{ a: 1 }} onChange={() => gate.promise} />);
        replaceA(screen, '2');
        if (outcome === 'rejected') {
          await act(async () => gate.resolve({ status: 'rejected', message: '편집 거부' }));
          expect(screen.getByRole('alert')).toHaveTextContent('Change rejected: 편집 거부');
        } else {
          await act(async () => gate.reject(new Error('boom')));
          expect(screen.getByRole('alert')).toHaveTextContent('Change failed: Validation Error');
        }
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it.each(['rejected', 'failed'] as const)(
    'object property add(%s)는 Add 접두사를 쓴다',
    async (outcome) => {
      const gate = deferred<ChangeDecision>();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const screen = render(<Inspecta value={{ a: 1 }} onChange={() => gate.promise} />);
        fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /New key/ }), {
          target: { value: 'added' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Apply add/ }));
        if (outcome === 'rejected') {
          await act(async () => gate.resolve({ status: 'rejected', message: '추가 거부' }));
          expect(screen.getByRole('alert')).toHaveTextContent('Add rejected: 추가 거부');
        } else {
          await act(async () => gate.reject(new Error('boom')));
          expect(screen.getByRole('alert')).toHaveTextContent('Add failed: Validation Error');
        }
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it.each(['rejected', 'failed'] as const)(
    'array item delete(%s)는 Delete 접두사를 쓴다',
    async (outcome) => {
      const gate = deferred<ChangeDecision>();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const screen = render(<Inspecta value={[1, 2]} onChange={() => gate.promise} />);
        fireEvent.click(screen.getByRole('button', { name: /Delete 0/ }));
        if (outcome === 'rejected') {
          await act(async () => gate.resolve({ status: 'rejected', message: '삭제 거부' }));
          expect(screen.getByRole('alert')).toHaveTextContent('Delete rejected: 삭제 거부');
        } else {
          await act(async () => gate.reject(new Error('boom')));
          expect(screen.getByRole('alert')).toHaveTextContent('Delete failed: Validation Error');
        }
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it.each(['rejected', 'failed'] as const)(
    'expected remove echo가 origin을 없앤 뒤 %s면 tree 밖 terminal fallback 하나를 제공한다',
    async (outcome) => {
      const initial = { nested: { child: 1 }, sibling: 2 };
      const gate = deferred<ChangeDecision>();
      const failure = new Error('internal persistence detail');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        function ControlledViewer() {
          const [value, setValue] = useState(initial);
          return (
            <Inspecta
              value={value}
              validationMessage="안전한 저장 오류"
              onChange={(event) => {
                setValue(event.nextRoot);
                return gate.promise;
              }}
            />
          );
        }
        const screen = render(<ControlledViewer />);
        fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
        expect(screen.queryByRole('treeitem', { name: /^child/ })).not.toBeInTheDocument();

        await act(async () => {
          if (outcome === 'rejected') {
            gate.resolve({ status: 'rejected', message: '안전한 삭제 거부' });
          } else {
            gate.reject(failure);
          }
        });

        const alerts = screen.container.querySelectorAll('[role="alert"]');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]!.closest('[role="tree"]')).toBeNull();
        expect(alerts[0]).toHaveTextContent(
          outcome === 'rejected' ? '안전한 삭제 거부' : '안전한 저장 오류',
        );
        expect(screen.queryByText('internal persistence detail')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss change error' }));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it('terminal fallback의 origin이 같은 generation에서 remount되면 inline alert로 중복 없이 전이한다', async () => {
    const initial = { nested: { child: 1 }, sibling: 2 };
    const gate = deferred<ChangeDecision>();
    let restoreInitial!: () => void;
    function ControlledViewer() {
      const [value, setValue] = useState(initial);
      restoreInitial = () => setValue(initial);
      return (
        <Inspecta
          value={value}
          onChange={(event) => {
            setValue(event.nextRoot);
            return gate.promise;
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    await act(async () => gate.resolve({ status: 'rejected', message: '삭제 재확인' }));
    expect(screen.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(screen.getByRole('alert').closest('[role="tree"]')).toBeNull();

    act(() => restoreInitial());

    const alerts = screen.container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.closest('[role="treeitem"]')).toBe(
      screen.getByRole('treeitem', { name: /^child Number 1/ }),
    );
  });

  it('immediate array insert expected echo는 collection path의 inline terminal owner를 유지한다', async () => {
    const initial = { list: [1] };
    const gate = deferred<ChangeDecision>();
    function ControlledViewer() {
      const [value, setValue] = useState(initial);
      return (
        <Inspecta
          value={value}
          defaultValue={2}
          onChange={(event) => {
            setValue(event.nextRoot);
            return gate.promise;
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to list/ }));
    await act(async () => gate.resolve({ status: 'rejected', message: '배열 추가 거부' }));

    const alerts = screen.container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.closest('[role="treeitem"]')).toBe(
      screen.getByRole('treeitem', { name: /^list Array/ }),
    );
    expect(alerts[0]).toHaveTextContent('배열 추가 거부');
  });

  // production break: render 뒤 array shape가 바뀌어 remove proposal이 실패해도 adapter를
  // 호출하면 invalid nextRoot를 외부 persistence seam으로 보낸다.
  it('remove proposal failure는 adapter를 건너뛰고 origin 오류로 남는다', () => {
    let currentLength = 1;
    const value = new Proxy([1], {
      get(target, key, receiver) {
        if (key === 'length') {
          return currentLength;
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const onChange = vi.fn();
    const screen = render(<Inspecta value={value} onChange={onChange} />);

    currentLength = 0;
    fireEvent.click(screen.getByRole('button', { name: /^Delete 0/ }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveClass('document-transaction-error');
  });

  // production break: submit 직후 editMode를 닫아 pending draft를 잃거나, rejected outcome을
  // 전역 오류로만 처리하면 read-only 전환·draft 보존·재시도가 모두 깨진다.
  it('edit pending은 draft를 read-only로 유지하고 reject 후 같은 입력으로 재시도한다', async () => {
    const first = deferred<ChangeDecision>();
    const onChange = vi.fn().mockReturnValueOnce(first.promise).mockReturnValue(undefined);
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    replaceA(screen, '2');
    const input = screen.getByRole('textbox', { name: /a value/ });
    expect(input).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    const pendingStatus = screen.getByRole('status');
    expect(pendingStatus).toHaveAttribute('aria-live', 'polite');
    expect(pendingStatus).toHaveTextContent('Saving edit…');
    expect(pendingStatus).toHaveClass('document-transaction-status');
    expect(pendingStatus.closest('.document-edit-form')).not.toBeNull();

    await act(async () => first.resolve({ status: 'rejected', message: '저장 거부' }));

    expect(input).toHaveValue('2');
    expect(input).not.toHaveAttribute('readonly');
    expect(screen.getByRole('alert')).toHaveTextContent('저장 거부');
    expect(input).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('조상 collapse 중 pending edit DOM을 보존하고 reject 시 같은 draft를 다시 연다', async () => {
    const gate = deferred<ChangeDecision>();
    const screen = render(
      <Inspecta value={{ nested: { a: 1 }, sibling: 2 }} onChange={() => gate.promise} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const input = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));

    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('7');
    expect(input).toHaveAttribute('readonly');
    expect(input.closest('[hidden]')).not.toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    const fallback = screen.getByRole('button', { name: 'Cancel change' });
    expect(fallback.closest('[role="tree"]')).toBeNull();
    expect(
      screen.container.querySelectorAll('[role="tree"] [role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);

    await act(async () => gate.resolve({ status: 'rejected', message: '다시 확인' }));

    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('textbox', { name: /^a value/ })).toBe(input);
    expect(input).toHaveValue('7');
    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('다시 확인');
  });

  it.each(['collapsed', 'shouldCollapse'] as const)(
    '안정적 value/handler에서 %s 기본값이 pending form의 조상을 접으면 focus/tab owner를 즉시 회수한다',
    (mode) => {
      const gate = deferred<ChangeDecision>();
      const value = { nested: { a: 1 }, sibling: 2 };
      const onChange = () => gate.promise;
      let collapseNested = false;
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const viewer = (collapsed: boolean | number) => (
          <Inspecta
            value={value}
            onChange={onChange}
            collapsed={mode === 'collapsed' ? collapsed : false}
            shouldCollapse={
              mode === 'shouldCollapse'
                ? ({ name }) => collapseNested && name === 'nested'
                : undefined
            }
          />
        );
        const screen = render(viewer(false));
        fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
        const input = screen.getByRole('textbox', { name: /^a value/ });
        fireEvent.change(input, { target: { value: '7' } });
        fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

        collapseNested = true;
        screen.rerender(viewer(mode === 'collapsed' ? 1 : false));

        const nested = screen.getByRole('treeitem', { name: /^nested/ });
        expect(nested).toHaveAttribute('aria-expanded', 'false');
        expect(nested).toHaveFocus();
        expect(nested).toHaveAttribute('tabindex', '0');
        expect(input).toBeInTheDocument();
        expect(input.closest('[hidden]')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Cancel change' })).toBeInTheDocument();
        expect(
          Array.from(screen.container.querySelectorAll<HTMLElement>(
            '[role="tree"] [role="treeitem"][tabindex="0"]',
          )).filter((item) => item.closest('[hidden]') === null),
        ).toEqual([nested]);
        expect(consoleError).not.toHaveBeenCalled();
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it('prop-derived collapse가 pending immediate origin을 숨길 때 visible tab owner를 조상으로 회수한다', () => {
    const gate = deferred<ChangeDecision>();
    const value = { nested: { child: 1 }, sibling: 2 };
    const onChange = () => gate.promise;
    const screen = render(<Inspecta value={value} onChange={onChange} collapsed={false} />);
    const child = screen.getByRole('treeitem', { name: /^child Number 1/ });
    child.focus();
    fireEvent.pointerDown(child);
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    screen.rerender(<Inspecta value={value} onChange={onChange} collapsed={1} />);

    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    expect(nested).toHaveAttribute('aria-expanded', 'false');
    expect(nested).toHaveFocus();
    expect(child).toBeInTheDocument();
    expect(child.closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('status').closest('[role="tree"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel change' }).closest('[role="tree"]')).toBeNull();
    expect(
      Array.from(screen.container.querySelectorAll<HTMLElement>(
        '[role="tree"] [role="treeitem"][tabindex="0"]',
      )).filter((item) => item.closest('[hidden]') === null),
    ).toEqual([nested]);
  });

  it('숨은 pending edit reject는 외부 focus를 훔치지 않고 ancestry와 draft만 복구한다', async () => {
    const gate = deferred<ChangeDecision>();
    const screen = render(
      <>
        <input aria-label="외부 입력" />
        <Inspecta value={{ nested: { a: 1 } }} onChange={() => gate.promise} />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const input = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
    const outside = screen.getByRole('textbox', { name: '외부 입력' });
    outside.focus();

    await act(async () => gate.resolve({ status: 'rejected', message: '다시 확인' }));

    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('textbox', { name: /^a value/ })).toBe(input);
    expect(input).toHaveValue('7');
    expect(outside).toHaveFocus();
  });

  it('숨은 pending object-add도 같은 input DOM을 보존하고 reject 시 ancestry를 다시 연다', async () => {
    const gate = deferred<ChangeDecision>();
    const screen = render(
      <Inspecta value={{ nested: { a: 1 } }} onChange={() => gate.promise} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Add item to nested/ }));
    const input = screen.getByRole('textbox', { name: 'New key' });
    fireEvent.change(input, { target: { value: 'added' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply add/ }));
    fireEvent.click(screen.getByRole('button', { name: /^root.*collapse/ }));

    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('added');
    expect(input).toHaveAttribute('readonly');
    expect(input.closest('[hidden]')).not.toBeNull();

    await act(async () => gate.resolve({ status: 'rejected', message: '키 재확인' }));

    expect(screen.getByRole('treeitem', { name: /^root/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('textbox', { name: 'New key' })).toBe(input);
    expect(input).toHaveValue('added');
    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveFocus();
  });

  it.each(['replace', 'object-add'] as const)(
    '숨은 pending %s persistence fail도 같은 draft와 origin error를 복구한다',
    async (mode) => {
      const gate = deferred<ChangeDecision>();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const screen = render(
          <Inspecta value={{ nested: { a: 1 } }} onChange={() => gate.promise} />,
        );
        let input: HTMLElement;
        if (mode === 'replace') {
          fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
          input = screen.getByRole('textbox', { name: /^a value/ });
          fireEvent.change(input, { target: { value: '7' } });
          fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
          fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
        } else {
          fireEvent.click(screen.getByRole('button', { name: /^Add item to nested/ }));
          input = screen.getByRole('textbox', { name: 'New key' });
          fireEvent.change(input, { target: { value: 'added' } });
          fireEvent.click(screen.getByRole('button', { name: /Apply add/ }));
          fireEvent.click(screen.getByRole('button', { name: /^root.*collapse/ }));
        }

        await act(async () => gate.reject(new Error('persistence failed')));

        expect(screen.getByRole('textbox', { name: mode === 'replace' ? /^a value/ : 'New key' })).toBe(
          input,
        );
        expect(input).toHaveValue(mode === 'replace' ? '7' : 'added');
        expect(input).not.toHaveAttribute('readonly');
        expect(input).toHaveFocus();
        expect(screen.getByRole('alert')).toHaveTextContent('Validation Error');
        expect(
          screen.getByRole('treeitem', { name: mode === 'replace' ? /^nested/ : /^root/ }),
        ).toHaveAttribute('aria-expanded', 'true');
        expect(consoleError).toHaveBeenCalledWith(expect.any(Error));
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it('숨은 pending form과 무관한 branch의 expansion/navigation/copy/select는 계속 동작한다', async () => {
    const gate = deferred<ChangeDecision>();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        value={{ pending: { a: 1 }, other: { b: 2 } }}
        onChange={() => gate.promise}
        onSelect={onSelect}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^a value/ }), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^pending.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: /^other.*collapse/ }));
    const other = screen.getByRole('treeitem', { name: /^other/ });
    fireEvent.pointerDown(other);
    other.focus();

    fireEvent.keyDown(other, { key: 'ArrowRight' });
    await act(async () => {});
    fireEvent.keyDown(other, { key: 'ArrowDown' });

    const itemB = screen.getByRole('treeitem', { name: /^b Number 2/ });
    expect(itemB).toHaveFocus();
    expect(screen.getByRole('button', { name: /^Copy b/ })).toBeEnabled();
    const select = screen.getByRole('button', { name: /^Select b value/ });
    expect(select).toBeEnabled();
    fireEvent.click(select);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('숨은 form fallback cancel은 한 번 abort하고 draft를 버린 채 collapse를 유지한다', async () => {
    const gate = deferred<ChangeDecision>();
    const abort = vi.fn();
    const screen = render(
      <Inspecta
        value={{ nested: { a: 1 } }}
        onChange={(_event, { signal }) => {
          signal.addEventListener('abort', abort);
          return gate.promise;
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const input = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));

    expect(abort).toHaveBeenCalledTimes(1);
    expect(input).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.container.querySelector('.inspecta-react')).not.toHaveAttribute(
      'aria-busy',
      'true',
    );

    await act(async () => gate.resolve({ status: 'rejected', message: '늦은 거부' }));
    expect(abort).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('숨은 pending edit accept는 draft를 폐기하되 ancestry를 다시 열거나 focus하지 않는다', async () => {
    const gate = deferred<ChangeDecision>();
    const screen = render(
      <>
        <input aria-label="외부 입력" />
        <Inspecta value={{ nested: { a: 1 } }} onChange={() => gate.promise} />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const input = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
    const outside = screen.getByRole('textbox', { name: '외부 입력' });
    outside.focus();

    await act(async () => gate.resolve({ status: 'accepted' }));

    expect(input).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(outside).toHaveFocus();
  });

  // production break: expected nextRoot echo를 일반 external snapshot 교체처럼 취급하면
  // transaction은 계속 pending인데 originating draft와 status UI만 먼저 사라진다.
  it('pending expected echo는 settlement 전까지 edit draft와 busy 상태를 유지한다', async () => {
    const gate = deferred<ChangeDecision>();
    function ControlledViewer() {
      const [value, setValue] = useState({ a: 1 });
      return (
        <Inspecta
          value={value}
          onChange={(event) => {
            setValue(event.nextRoot);
            return gate.promise;
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);

    replaceA(screen, '2');

    const input = screen.getByRole('textbox', { name: /a value/ });
    expect(input).toHaveValue('2');
    expect(input).toHaveAttribute('readonly');
    expect(screen.container.querySelector('.inspecta-react')).toHaveAttribute('aria-busy', 'true');

    await act(async () => gate.resolve({ status: 'accepted' }));

    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /^a Number 2/ })).toBeInTheDocument();
  });

  it('pending 중 adapters identity 교체는 abort하고 stale draft와 late settlement를 버린다', async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    const value = { a: 1 };
    const firstAdapters = Object.freeze([]);
    const secondAdapters = Object.freeze([]);
    const screen = render(
      <Inspecta value={value} adapters={firstAdapters} onChange={onChange} />,
    );
    replaceA(screen, '2');

    screen.rerender(
      <Inspecta value={value} adapters={secondAdapters} onChange={onChange} />,
    );

    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
    await act(async () => gate.resolve({ status: 'rejected', message: '늦은 거부' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('expected echo와 adapters 교체가 같은 render면 adapters supersession이 form을 닫는다', () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const initial = { a: 1 };
    const firstAdapters = Object.freeze([]);
    const secondAdapters = Object.freeze([]);
    const onChange = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    const screen = render(
      <Inspecta value={initial} adapters={firstAdapters} onChange={onChange} />,
    );
    replaceA(screen, '2');
    const nextRoot = (onChange.mock.calls[0]![0] as { nextRoot: typeof initial }).nextRoot;

    screen.rerender(
      <Inspecta value={nextRoot} adapters={secondAdapters} onChange={onChange} />,
    );

    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
  });

  it('pending 중 onChange 제거는 abort하고 late accept를 무시한다', async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const value = { a: 1 };
    const onChange = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    const screen = render(<Inspecta value={value} onChange={onChange} />);
    replaceA(screen, '2');

    screen.rerender(<Inspecta value={value} />);

    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
    await act(async () => gate.resolve({ status: 'accepted' }));
    expect(screen.getByRole('treeitem', { name: /^a Number 1/ })).toBeInTheDocument();
  });

  it('pending 중 inline handler identity 교체는 기존 generation과 draft를 유지한다', async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const value = { a: 1 };
    const first = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    const second = vi.fn(() => false as const);
    const screen = render(<Inspecta value={value} onChange={first} />);
    replaceA(screen, '2');

    screen.rerender(<Inspecta value={value} onChange={second} />);

    expect(signal.aborted).toBe(false);
    expect(screen.getByRole('textbox', { name: /a value/ })).toHaveValue('2');
    expect(screen.getByRole('textbox', { name: /a value/ })).toHaveAttribute('readonly');
    await act(async () => gate.resolve({ status: 'accepted' }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
  });

  it('StrictMode unmount는 pending을 abort하고 late rejection을 warning 없이 consume한다', async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onChange = vi.fn((_event, context: ChangeTransactionContext) => {
      signal = context.signal;
      return gate.promise;
    });
    try {
      const screen = render(
        <StrictMode>
          <Inspecta value={{ a: 1 }} onChange={onChange} />
        </StrictMode>,
      );
      replaceA(screen, '2');

      screen.unmount();
      await act(async () => gate.reject(new Error('late persistence failure')));

      expect(signal.aborted).toBe(true);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  // production break: object-add submit이 곧바로 addMode를 닫으면 async rejection 뒤에
  // 사용자가 같은 key로 다시 제출할 수 없고, 해당 form 밖의 dismiss가 오류를 소비한다.
  it('object-add pending은 key draft와 path-local rejection을 보존하고 dismiss한다', async () => {
    const first = deferred<ChangeDecision>();
    const onChange = vi.fn().mockReturnValueOnce(first.promise);
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    const input = screen.getByRole('textbox', { name: 'New key' });
    fireEvent.change(input, { target: { value: 'added' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply add/ }));

    expect(input).toHaveValue('added');
    expect(input).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    const pendingStatus = screen.getByRole('status');
    expect(pendingStatus).toHaveAttribute('aria-live', 'polite');
    expect(pendingStatus).toHaveTextContent('Saving item…');
    expect(pendingStatus).toHaveClass('document-transaction-status');
    expect(pendingStatus.closest('.document-add-form')).not.toBeNull();

    await act(async () => first.resolve({ status: 'rejected', message: '키 저장 거부' }));

    expect(input).toHaveValue('added');
    expect(input).not.toHaveAttribute('readonly');
    expect(screen.getByRole('alert')).toHaveTextContent('키 저장 거부');
    expect(input).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss add error' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).toHaveValue('added');
  });

  // production break: 다른 path의 rejected transaction이 남은 상태에서 열린 add form을
  // 취소할 때 전역 dismiss를 호출하면 a의 path-local rejection까지 사라진다.
  it('non-owning object-add cancel은 다른 node의 rejection을 dismiss하지 않는다', () => {
    const onChange = vi.fn(() => false as const);
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    replaceA(screen, '2');
    expect(screen.getByRole('alert')).toHaveTextContent('Validation Error');

    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cancel add/ }));

    expect(screen.getByRole('textbox', { name: /a value/ })).toHaveValue('2');
    expect(screen.getByRole('alert')).toHaveTextContent('Validation Error');
  });

  // production break: persistence exception text를 form에 노출하거나 form을 닫으면
  // 안전한 validation fallback과 실패 후 수동 재시도 경로가 사라진다.
  it('edit unexpected failure은 validationMessage를 표시하고 draft를 보존한다', () => {
    const failure = new Error('internal persistence detail');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onChange = vi.fn(() => {
      throw failure;
    });
    try {
      const screen = render(
        <Inspecta value={{ a: 1 }} onChange={onChange} validationMessage="안전한 저장 오류" />,
      );

      replaceA(screen, '2');

      expect(screen.getByRole('textbox', { name: /a value/ })).toHaveValue('2');
      expect(screen.getByRole('alert')).toHaveTextContent('안전한 저장 오류');
      expect(screen.queryByText('internal persistence detail')).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(failure);
    } finally {
      consoleError.mockRestore();
    }
  });

  // production break: user cancellation이 transaction generation을 취소하지 않으면
  // 늦은 resolve가 닫힌 form을 다시 변경하거나 abort signal을 전달하지 못한다.
  it('edit user cancel은 pending transaction을 abort하고 draft form을 닫는다', () => {
    const gate = deferred<ChangeDecision>();
    let signal: AbortSignal | undefined;
    const onChange = vi.fn((_event, context) => {
      signal = context.signal;
      return gate.promise;
    });
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    replaceA(screen, '2');
    fireEvent.click(screen.getByRole('button', { name: /Cancel edit/ }));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
  });

  // production break: object-add cancel이 owning pending generation을 cancel하지 않으면
  // AbortSignal이 남고 draft가 닫힌 뒤에도 늦은 transaction이 viewer state를 점유한다.
  it('object-add user cancel은 pending transaction을 abort하고 draft form을 닫는다', () => {
    const gate = deferred<ChangeDecision>();
    let signal: AbortSignal | undefined;
    const onChange = vi.fn((_event, context) => {
      signal = context.signal;
      return gate.promise;
    });
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = screen.getByRole('treeitem', { name: /^root Object 1/ });

    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New key' }), {
      target: { value: 'added' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply add/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cancel add/ }));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'New key' })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
  });

  it('onChange 결과의 throwing then getter를 transaction failure로 격리한다', () => {
    const failure = new Error('then inspection failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onAdapterDiagnostic = vi.fn();
    const onChange = vi.fn(
      () =>
        Object.defineProperty({}, 'then', {
          get() {
            throw failure;
          },
        }) as never,
    );
    try {
      const screen = render(
        <Inspecta
          value={{ a: 1 }}
          onChange={onChange}
          onAdapterDiagnostic={onAdapterDiagnostic}
        />,
      );

      replaceA(screen);

      expect(screen.getByRole('alert')).toHaveTextContent('Validation Error');
      expect(onAdapterDiagnostic).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(failure);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('값 선택은 Document Path와 semantic presentation 및 raw availability를 전달한다', () => {
    const hidden = valueAdapter('hidden')
      .when((value): value is string => typeof value === 'string')
      .scalar((value) => ({
        kind: 'secret',
        typeLabel: 'Secret',
        summary: value,
      }))
      .hideRawSelection()
      .build();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        value={{ visible: 1, hidden: 'secret' }}
        adapters={[hidden]}
        onSelect={onSelect}
      />,
    );

    fireEvent.click(screen.container.querySelector('.document-value-number')!);
    fireEvent.click(screen.container.querySelector('.document-value-secret')!);

    expect(onSelect).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        path: [{ kind: 'property', key: 'visible', label: 'visible' }],
        adapterId: 'inspecta.number',
        presentation: expect.objectContaining({
          typeLabel: 'Number',
          summary: '1',
        }),
        raw: { available: true, value: 1 },
      }),
    );
    expect(onSelect).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        path: [{ kind: 'property', key: 'hidden', label: 'hidden' }],
        adapterId: 'hidden',
        raw: { available: false },
      }),
    );
  });

  it('action-time edit parse diagnostic을 즉시 전달하고 hidden raw failure 상태를 선택한다', () => {
    const adapter = valueAdapter('hidden-action-parse')
      .when((value): value is number => typeof value === 'number')
      .scalar(() => ({
        kind: 'secret-number',
        typeLabel: 'Secret',
        summary: 'hidden',
      }))
      .edit({
        format: String,
        parse: () => {
          throw new Error('parse failed');
        },
      })
      .hideRawSelection()
      .build();
    const onAdapterDiagnostic = vi.fn();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        value={1}
        adapters={[adapter]}
        onChange={() => {}}
        onSelect={onSelect}
        onAdapterDiagnostic={onAdapterDiagnostic}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit root value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /root value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'hidden-action-parse',
        phase: 'edit-parse',
        code: 'ADAPTER_THROW',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'hidden-action-parse',
        presentation: expect.objectContaining({ status: 'opaque' }),
        raw: { available: false },
      }),
    );
  });

  it('편집을 시작할 때 발생한 edit-format 실패는 Opaque DOM으로 전환하고 stale 편집 action을 남기지 않는다', async () => {
    const adapter = valueAdapter('edit-format-dom-transition')
      .when((value): value is number => typeof value === 'number')
      .scalar(() => ({
        kind: 'secret-number',
        typeLabel: 'Secret',
        summary: 'ready',
      }))
      .edit({
        format: () => {
          throw new Error('format failed');
        },
        parse: (input) => ({ ok: true, value: Number(input) }),
      })
      .build();
    const onAdapterDiagnostic = vi.fn();
    const screen = render(
      <Inspecta
        value={1}
        adapters={[adapter]}
        onChange={() => {}}
        onAdapterDiagnostic={onAdapterDiagnostic}
      />,
    );

    // 편집을 시작하기 전에는 presentation이 유지되고 codec.format이 실행되지 않는다.
    expect(screen.getByRole('treeitem', { name: 'root Secret ready' })).toBeInTheDocument();
    expect(onAdapterDiagnostic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Edit root value/ }));

    await waitFor(() =>
      expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
        'document-node-opaque',
      ),
    );
    expect(screen.queryByRole('textbox', { name: /root value/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit root value/ })).not.toBeInTheDocument();
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'edit-format-dom-transition',
        phase: 'edit-format',
        code: 'ADAPTER_THROW',
      }),
    );
  });

  it('접힌 parent를 펼쳐 나중에 mount된 노드의 edit-format 실패도 Opaque DOM으로 전환한다', async () => {
    const adapter = valueAdapter('late-edit-format-dom-transition')
      .when((value): value is number => typeof value === 'number')
      .scalar(() => ({
        kind: 'secret-number',
        typeLabel: 'Secret',
        summary: 'ready',
      }))
      .edit({
        format: () => {
          throw new Error('late format failed');
        },
        parse: (input) => ({ ok: true, value: Number(input) }),
      })
      .build();
    const onAdapterDiagnostic = vi.fn();
    const screen = render(
      <Inspecta
        value={{ child: 1 }}
        adapters={[adapter]}
        collapsed
        onChange={() => {}}
        onAdapterDiagnostic={onAdapterDiagnostic}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /root Object 1 expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /Edit child value/ }));

    await waitFor(() =>
      expect(screen.getByRole('treeitem', { name: 'child Opaque Unavailable' })).toHaveClass(
        'document-node-opaque',
      ),
    );
    expect(screen.queryByRole('button', { name: /Edit child value/ })).not.toBeInTheDocument();
    expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'late-edit-format-dom-transition',
        phase: 'edit-format',
        code: 'ADAPTER_THROW',
      }),
    );
  });

  it('edit-parse 실패로 Opaque가 된 노드에 편집 폼을 남기지 않는다', async () => {
    const adapter = valueAdapter('parse-throw-transition')
      .when((value): value is number => typeof value === 'number')
      .scalar(() => ({ kind: 'secret-number', typeLabel: 'Secret', summary: 'ready' }))
      .edit({
        format: (value) => String(value),
        parse: () => {
          throw new Error('parse failed');
        },
      })
      .build();
    const screen = render(
      <Inspecta value={1} adapters={[adapter]} onChange={() => {}} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit root value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /root value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    await waitFor(() =>
      expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
        'document-node-opaque',
      ),
    );
    // Opaque로 전이된 occurrence는 편집 불가이므로 열린 폼이 남으면 UI가 거짓이 된다.
    expect(screen.queryByRole('textbox', { name: /root value/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply edit/ })).not.toBeInTheDocument();
  });

  it('편집 도중 value가 교체되면 열린 편집 폼을 버려 최신 값을 보호한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
    expect(screen.getByRole('textbox', { name: /a value/ })).toBeInTheDocument();

    screen.rerender(<Inspecta value={{ a: 99 }} onChange={onChange} />);

    // stale 입력으로 최신 root를 덮어쓸 수 없어야 한다.
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  // production break: controlled editor가 global mutationPending을 읽으면 다른 row의
  // immediate transaction 동안 origin이 아닌 기존 draft까지 readOnly가 된다.
  it.each([undefined, false] as const)(
    'virtualization=%s에서 다른 row pending은 열린 편집 draft를 잠그지 않는다',
    (virtualization) => {
      const gate = deferred<ChangeDecision>();
      const screen = render(
        <Inspecta
          value={{ a: 1, b: 2 }}
          onChange={() => gate.promise}
          virtualization={virtualization}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
      const editor = screen.getByRole('textbox', { name: /a value/ });

      fireEvent.click(screen.getByRole('button', { name: /Delete b/ }));

      expect(editor).not.toHaveAttribute('readonly');
      fireEvent.change(editor, { target: { value: 'still editable' } });
      expect(editor).toHaveValue('still editable');
    },
  );

  it('같은 value에서 adapter가 교체되면 이전 codec의 편집 폼을 버린다', () => {
    const editable = valueAdapter('editable-number')
      .when((value): value is number => typeof value === 'number')
      .scalar((value) => ({ kind: 'number', typeLabel: 'Number', summary: String(value) }))
      .edit({
        format: (value) => String(value),
        parse: (input) => ({ ok: true, value: Number(input) }),
      })
      .build();
    const readonly = valueAdapter('readonly-number')
      .when((value): value is number => typeof value === 'number')
      .scalar((value) => ({ kind: 'number', typeLabel: 'Number', summary: String(value) }))
      .build();
    const onChange = vi.fn();
    const screen = render(
      <Inspecta value={1} adapters={[editable]} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Edit root value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /root value/ }), {
      target: { value: '2' },
    });

    screen.rerender(
      <Inspecta value={1} adapters={[readonly]} onChange={onChange} />,
    );

    expect(screen.queryByRole('textbox', { name: /root value/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply edit/ })).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('onChange가 제거되면 열린 추가 폼을 버린다', () => {
    const value = { a: 1 };
    const screen = render(<Inspecta value={value} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Add item to root/ }));
    expect(screen.getByRole('textbox', { name: /New key/ })).toBeInTheDocument();

    screen.rerender(<Inspecta value={value} />);

    expect(screen.queryByRole('textbox', { name: /New key/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply add/ })).not.toBeInTheDocument();
  });

  it('교체 불가능한 조상 아래에는 삭제/추가 버튼을 렌더링하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(
      <Inspecta value={new Map([['obj', { a: 1 }]])} onChange={onChange} />,
    );

    // Map entry에는 replacement가 없으므로 그 아래 mutation 어포던스는 나타나지 않는다.
    expect(screen.queryByRole('button', { name: 'Delete a' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add item to obj' })).not.toBeInTheDocument();
  });

  it('교체 가능한 조상 아래에는 삭제/추가 버튼을 유지한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} onChange={onChange} />);

    expect(screen.getByRole('button', { name: 'Delete a' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add item to nested' })).toBeInTheDocument();
  });
});
