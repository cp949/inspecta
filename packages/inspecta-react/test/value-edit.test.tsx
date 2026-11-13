import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import Inspecta from '../src/index.js';

describe('typed scalar editor', () => {
  it('현재 built-in type을 선택하고 명시적인 type 변경을 proposal에 전달한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: null }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));

    const selector = screen.getByRole('combobox', { name: /value type/ });
    expect(selector).toHaveValue('null');
    fireEvent.change(selector, { target: { value: 'number' } });
    fireEvent.change(screen.getByRole('textbox', { name: /value value/ }), {
      target: { value: '42' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ nextRoot: { value: 42 }, nextValue: 42 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('명시적인 여러 줄 편집은 textarea와 aria-expanded를 사용한다', () => {
    const screen = render(<Inspecta value={{ value: 'one line' }} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    const toggle = screen.getByRole('button', { name: /Multiline edit/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('textbox', { name: /value value/ }).tagName).toBe('INPUT');

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: /value value/ }).tagName).toBe('TEXTAREA');
  });

  it('문자열 multiline editor는 비문자열 type을 선택하면 single-line input으로 정규화한다', () => {
    const screen = render(<Inspecta value={{ value: 'one line' }} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    fireEvent.click(screen.getByRole('button', { name: /Multiline edit/ }));
    expect(screen.getByRole('textbox', { name: /value value/ }).tagName).toBe('TEXTAREA');

    fireEvent.change(screen.getByRole('combobox', { name: /value type/ }), {
      target: { value: 'number' },
    });

    expect(screen.getByRole('textbox', { name: /value value/ }).tagName).toBe('INPUT');
    expect(screen.queryByRole('button', { name: /Multiline edit/ })).not.toBeInTheDocument();
  });

  it('Ctrl+Enter는 적용하고 Escape는 draft를 취소한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: 'before' }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    const input = screen.getByRole('textbox', { name: /value value/ });
    fireEvent.change(input, { target: { value: 'after' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ nextRoot: { value: 'after' } }),
      expect.anything(),
    );

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: /value value/ })).not.toBeInTheDocument();
  });

  it('일반 Enter는 single-line 편집을 적용한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: 'before' }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    const input = screen.getByRole('textbox', { name: /value value/ });
    fireEvent.change(input, { target: { value: 'after' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ nextRoot: { value: 'after' } }),
      expect.anything(),
    );
  });

  it('String multiline에서는 일반 Enter가 편집을 적용하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: 'before' }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    fireEvent.click(screen.getByRole('button', { name: /Multiline edit/ }));
    const input = screen.getByRole('textbox', { name: /value value/ });
    expect(input.tagName).toBe('TEXTAREA');
    fireEvent.change(input, { target: { value: 'after' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /value value/ })).toBeInTheDocument();
  });

  it('IME composition 중 Enter는 편집을 적용하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: 'before' }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    const input = screen.getByRole('textbox', { name: /value value/ });
    fireEvent.change(input, { target: { value: '한글' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /value value/ })).toBeInTheDocument();
  });

  it('pending origin은 type과 draft를 잠그되 취소 button을 유지한다', () => {
    let resolve!: (value: undefined) => void;
    const gate = new Promise<undefined>((done) => {
      resolve = done;
    });
    const screen = render(<Inspecta value={{ value: null }} onChange={() => gate} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(screen.getByRole('combobox', { name: /value type/ })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /value value/ })).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: /Cancel edit/ })).toBeEnabled();
    resolve(undefined);
  });

  it('선택한 타입의 parse 실패는 draft와 input focus를 보존한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ value: null }} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    fireEvent.change(screen.getByRole('combobox', { name: /value type/ }), {
      target: { value: 'number' },
    });
    const input = screen.getByRole('textbox', { name: /value value/ });
    input.focus();
    fireEvent.change(input, { target: { value: 'not-a-number' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));

    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
    expect(input).toHaveValue('not-a-number');
    expect(input).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('parse 실패 후 type을 전환하면 이전 type 기준 error banner를 지운다', () => {
    const screen = render(<Inspecta value={{ value: null }} onChange={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit value value/ }));
    fireEvent.change(screen.getByRole('combobox', { name: /value type/ }), {
      target: { value: 'number' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /value value/ }), {
      target: { value: 'not-a-number' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();

    fireEvent.change(screen.getByRole('combobox', { name: /value type/ }), {
      target: { value: 'string' },
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('virtual editor 측정은 open, multiline, error, pending, close마다 후속 row offset과 spacer height를 갱신한다', () => {
    const observers: Array<{ emit: (element: Element, height: number) => void }> = [];
    const animationFrames = new Map<number, FrameRequestCallback>();
    let nextAnimationFrame = 1;
    class MeasuredResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {
        observers.push({
          emit: (element, height) =>
            this.callback(
              [
                {
                  target: element,
                  contentRect: { height },
                  borderBoxSize: [{ blockSize: height }],
                } as unknown as ResizeObserverEntry,
              ],
              this as unknown as ResizeObserver,
            ),
        });
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', MeasuredResizeObserver);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextAnimationFrame;
      nextAnimationFrame += 1;
      animationFrames.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => animationFrames.delete(id));

    try {
      const screen = render(
        <Inspecta
          value={{ a: 'one line', b: 1 }}
          onChange={() => new Promise<undefined>(() => {})}
          virtualization={{ height: 480 }}
        />,
      );
      const row = () => screen.getByRole('treeitem', { name: 'a String one line' });
      const b = () => screen.getByRole('treeitem', { name: 'b Number 1' });
      const measure = (height: number) =>
        act(() => {
          for (const observer of observers) observer.emit(row(), height);
          for (const [id, callback] of animationFrames) {
            animationFrames.delete(id);
            callback(0);
          }
        });

      fireEvent.click(screen.getByRole('button', { name: /Edit a value/ }));
      measure(90);
      expect(b()).toHaveStyle({ transform: 'translateY(114px)' });
      expect(screen.container.querySelector('[data-inspecta-virtual-spacer]')).toHaveStyle({
        height: '138px',
      });

      fireEvent.click(screen.getByRole('button', { name: /Multiline edit/ }));
      measure(140);
      expect(b()).toHaveStyle({ transform: 'translateY(164px)' });
      expect(screen.container.querySelector('[data-inspecta-virtual-spacer]')).toHaveStyle({
        height: '188px',
      });

      fireEvent.change(screen.getByRole('combobox', { name: /a type/ }), {
        target: { value: 'number' },
      });
      expect(screen.getByRole('textbox', { name: /a value/ }).tagName).toBe('INPUT');
      fireEvent.change(screen.getByRole('textbox', { name: /a value/ }), {
        target: { value: 'bad' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
      measure(110);
      expect(b()).toHaveStyle({ transform: 'translateY(134px)' });
      expect(screen.container.querySelector('[data-inspecta-virtual-spacer]')).toHaveStyle({
        height: '158px',
      });

      fireEvent.change(screen.getByRole('textbox', { name: /a value/ }), {
        target: { value: '5' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
      expect(screen.getByRole('combobox', { name: /a type/ })).toBeDisabled();
      measure(100);
      expect(b()).toHaveStyle({ transform: 'translateY(124px)' });
      expect(screen.container.querySelector('[data-inspecta-virtual-spacer]')).toHaveStyle({
        height: '148px',
      });

      fireEvent.click(screen.getByRole('button', { name: /Cancel edit/ }));
      measure(24);
      expect(b()).toHaveStyle({ transform: 'translateY(48px)' });
      expect(screen.container.querySelector('[data-inspecta-virtual-spacer]')).toHaveStyle({
        height: '72px',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
