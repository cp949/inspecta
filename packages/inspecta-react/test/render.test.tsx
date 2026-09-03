import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import Inspecta from '../src/index.js';

describe('major value interface 기본 렌더링', () => {
  it('virtualization omitted와 false는 둘 다 기존 DOM을 유지한다', () => {
    const omitted = render(<Inspecta value={{ a: { b: 1 } }} />).container;
    expect(omitted.querySelector('[data-inspecta-virtual-viewport]')).toBeNull();
    const baseline = omitted.innerHTML;

    const explicit = render(<Inspecta value={{ a: { b: 1 } }} virtualization={false} />).container;
    expect(explicit.querySelector('[data-inspecta-virtual-viewport]')).toBeNull();
    expect(explicit.innerHTML).toBe(baseline);
  });

  it('virtual flat row는 logical depth를 padding에 반영한다', () => {
    const screen = render(
      <Inspecta value={{ outer: { inner: 1 } }} indentWidth={4} virtualization={{ height: 480 }} />,
    );

    expect(screen.getByRole('treeitem', { name: /outer Object/ })).toHaveStyle({
      paddingLeft: '20px',
    });
    expect(screen.getByRole('treeitem', { name: /inner Number/ })).toHaveStyle({
      paddingLeft: '40px',
    });
  });

  it('object, array 및 primitive label을 semantic tree로 렌더링한다', () => {
    const screen = render(
      <Inspecta
        value={{
          str: 'a',
          int: 1,
          float: 1.5,
          bool: true,
          nul: null,
          arr: [1],
        }}
      />,
    );

    expect(screen.getByRole('treeitem', { name: /str String a/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /int Number 1/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /float Number 1.5/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /bool Boolean true/ })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /arr Array/ })).toBeInTheDocument();
  });

  it('displayObjectSize와 displayDataTypes를 각각 숨긴다', () => {
    const { container } = render(
      <Inspecta value={{ nested: { a: 1 } }} displayObjectSize={false} displayDataTypes={false} />,
    );

    expect(container.querySelectorAll('.object-size')).toHaveLength(0);
    expect(container.querySelectorAll('.data-type-label')).toHaveLength(0);

    const visible = render(<Inspecta value={{ a: 1, b: 2 }} />);
    expect(visible.container.querySelector('.object-size')).toHaveTextContent('2');
  });

  it('quotesOnKeys와 displayArrayKey를 Document label에 반영한다', () => {
    const withoutQuotes = render(
      <Inspecta value={{ list: [{ a: 1 }] }} quotesOnKeys={false} displayArrayKey={false} />,
    );
    expect(withoutQuotes.container.querySelector('.document-node-label')?.textContent).toBe(
      'root:',
    );
    expect(withoutQuotes.container.textContent).not.toContain('0:');

    const withDefaults = render(<Inspecta value={{ a: 1, list: [2] }} />);
    expect(withDefaults.container.textContent).toContain('"a":');
    expect(withDefaults.container.textContent).toContain('0:');
  });

  it('sortKeys=true면 object property를 표시 label 순으로 정렬한다', () => {
    const { container } = render(<Inspecta value={{ z: 1, a: 2 }} sortKeys />);
    const labels = Array.from(container.querySelectorAll('.document-node-label')).map(
      (element) => element.textContent,
    );

    expect(labels.slice(1)).toEqual(['"a":', '"z":']);
  });

  it('name=false여도 scalar root를 오류 없이 렌더링한다', () => {
    const screen = render(<Inspecta value={42} name={false} />);

    expect(screen.getByRole('treeitem', { name: /Number 42/ })).toBeInTheDocument();
  });

  it('collapsed와 collapseStringsAfterLength의 기존 표시 동작을 유지한다', () => {
    const collapsed = render(<Inspecta value={{ a: 1 }} collapsed />);
    expect(collapsed.queryByRole('treeitem', { name: /a Number/ })).not.toBeInTheDocument();

    const string = render(
      <Inspecta value={{ s: 'hello world this is long' }} collapseStringsAfterLength={5} />,
    );
    const value = string.container.querySelector('.document-value-string')!;
    expect(value.textContent).toContain('hello ...');
    fireEvent.click(value);
    expect(value.textContent).toContain('hello world this is long');
  });

  it('중첩 collection toggle은 하위 occurrence를 접고 펼친다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} collapsed={1} />);
    const toggle = screen.getByRole('button', { name: /nested.*expand/ });

    expect(screen.queryByRole('treeitem', { name: /a Number/ })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByRole('treeitem', { name: /a Number/ })).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByRole('treeitem', { name: /a Number/ })).not.toBeInTheDocument();
  });
});

describe('tree grid action icon contract', () => {
  it('action buttons expose their SVG identity through a labelled minimum-hit-area control', () => {
    const screen = render(<Inspecta value={{ a: 1 }} onChange={vi.fn()} onSelect={vi.fn()} />);
    const expectations = [
      ['Copy a', 'copy'],
      ['Edit a value', 'edit'],
      ['Delete a', 'remove'],
      ['Add item to root', 'add'],
      ['Select a value', 'select'],
    ] as const;

    for (const [label, icon] of expectations) {
      const button = screen.getByRole('button', { name: label });
      expect(button).toHaveClass('inspecta-action-button', 'inspecta-hit-area');
      expect(button).toHaveAttribute('data-inspecta-icon', icon);
      expect(button).toHaveTextContent('');
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(button.querySelector('svg')).toHaveAttribute('focusable', 'false');
    }
  });

  it('tree row keeps disclosure, label, value, metadata, and actions in stable semantic areas', () => {
    const { container } = render(<Inspecta value={{ branch: { leaf: 1 } }} onChange={vi.fn()} />);
    const row = container.querySelector<HTMLElement>('[data-inspecta-row]');

    expect(row).not.toBeNull();
    expect(row?.querySelector('[data-inspecta-area="disclosure"]')).not.toBeNull();
    expect(row?.querySelector('[data-inspecta-area="label"]')).not.toBeNull();
    expect(row?.querySelector('[data-inspecta-area="value"]')).not.toBeNull();
    expect(row?.querySelector('[data-inspecta-area="metadata"]')).not.toBeNull();
    expect(row?.querySelector('[data-inspecta-area="actions"]')).not.toBeNull();
  });
});
