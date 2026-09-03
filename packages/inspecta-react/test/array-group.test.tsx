import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import Inspecta from '../src/index.js';

describe('그룹 배열', () => {
  it('virtual mode는 synthetic array-group을 flat treeitem으로 렌더링한다', () => {
    const { container, getAllByRole } = render(
      <Inspecta
        value={{ list: Array.from({ length: 5 }, (_, index) => index) }}
        groupArraysAfterLength={2}
        virtualization={{ height: 480 }}
      />,
    );

    expect(getAllByRole('treeitem', { name: /Index/ })).toHaveLength(3);
    expect(container.querySelector('[role="group"]')).toBeNull();
  });

  it('groupArraysAfterLength를 넘는 배열은 실제 index 범위 그룹으로 표시한다', () => {
    const items = Array.from({ length: 5 }, (_, index) => index * 10);
    const screen = render(
      <Inspecta value={{ list: items }} groupArraysAfterLength={2} />,
    );

    expect(screen.getAllByRole('button', { name: /Index .* expand/ })).toHaveLength(3);
    expect(screen.queryByRole('treeitem', { name: /2 Number 20/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Index 2-3 expand/ }));
    expect(screen.getByRole('treeitem', { name: /2 Number 20/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /3 Number 30/ })).toBeInTheDocument();
  });

  it('그룹 안 편집과 삭제도 표시 offset이 아니라 실제 Document index를 전달한다', () => {
    const items = Array.from({ length: 5 }, (_, index) => index * 10);
    const onChange = vi.fn();
    const screen = render(
      <Inspecta value={{ list: items }} groupArraysAfterLength={2} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Index 2-3 expand/ }));

    fireEvent.click(screen.getByRole('button', { name: /Edit 2 value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /2 value/ }), {
      target: { value: '999' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'replace',
        path: [
          { kind: 'property', key: 'list', label: 'list' },
          { kind: 'index', index: 2, label: '2' },
        ],
        nextRoot: { list: [0, 10, 999, 30, 40] },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Delete 2/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'remove',
        path: [
          { kind: 'property', key: 'list', label: 'list' },
          { kind: 'index', index: 2, label: '2' },
        ],
        nextRoot: { list: [0, 10, 30, 40] },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
