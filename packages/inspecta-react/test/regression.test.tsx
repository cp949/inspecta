import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import Inspecta from '../src/index.js';

describe('major value interface 회귀', () => {
  it('collapsed prop을 런타임에 바꾸면 펼침 상태에 즉시 반영된다', () => {
    const value = { a: 1, b: 2 };
    const screen = render(<Inspecta value={value} collapsed />);
    expect(screen.queryByRole('treeitem', { name: /a Number/ })).not.toBeInTheDocument();

    screen.rerender(<Inspecta value={value} collapsed={false} />);
    expect(screen.getByRole('treeitem', { name: /a Number/ })).toBeInTheDocument();
  });

  it('shouldCollapse prop을 런타임에 바꾸면 펼침 상태에 즉시 반영된다', () => {
    const value = { a: 1 };
    const screen = render(<Inspecta value={value} shouldCollapse={() => true} />);
    expect(screen.queryByRole('treeitem', { name: /a Number/ })).not.toBeInTheDocument();

    screen.rerender(<Inspecta value={value} shouldCollapse={() => false} />);
    expect(screen.getByRole('treeitem', { name: /a Number/ })).toBeInTheDocument();
  });

  it('사용자가 수동으로 펼친 Document Path는 immutable value 교체 후에도 유지된다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} collapsed={1} />);
    fireEvent.click(screen.getByRole('button', { name: /nested.*expand/ }));
    expect(screen.getByRole('treeitem', { name: /a Number/ })).toBeInTheDocument();

    screen.rerender(<Inspecta value={{ nested: { b: 2 } }} collapsed={1} />);
    expect(screen.getByRole('treeitem', { name: /b Number/ })).toBeInTheDocument();
  });

  it('rejected edit은 같은 origin에서 dismiss한 뒤 cancel할 수 있다', () => {
    const onChange = vi.fn(() => false as const);
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Validation Error');

    fireEvent.click(screen.getByRole('button', { name: /Dismiss edit error/ }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /a value/ })).toHaveValue('1');
    fireEvent.click(screen.getByRole('button', { name: /Cancel edit/ }));
    expect(screen.queryByRole('textbox', { name: /a value/ })).not.toBeInTheDocument();
  });

  it('루트와 중첩 노드의 기존 theme style 경계를 유지한다', () => {
    const { container } = render(<Inspecta value={{ nested: { a: 1 } }} />);
    const [root, nested] = container.querySelectorAll<HTMLElement>('.document-node');

    expect(root!.style.borderLeft).toBe('');
    expect(nested!.style.borderLeft).not.toBe('');
  });
});
