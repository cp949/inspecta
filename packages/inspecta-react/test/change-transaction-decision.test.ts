import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { normalizeChangeDecision } from '../src/changeTransactions/decision.js';
import type { ChangeDecision, ChangeHandler, InspectaProps } from '../src/index.js';

describe('변경 transaction decision', () => {
  it('기존 1-인자 동기 handler와 Promise<void> handler를 ChangeHandler로 받는다', () => {
    const sync: ChangeHandler<{ a: number }> = (event) => void event.nextRoot;
    const asyncHandler: ChangeHandler<{ a: number }> = async (_event, { signal }) => {
      if (signal.aborted) return false;
    };

    expectTypeOf(sync).toMatchTypeOf<ChangeHandler<{ a: number }>>();
    expectTypeOf(asyncHandler).toMatchTypeOf<ChangeHandler<{ a: number }>>();

    const props: InspectaProps<{ a: number }> = {
      value: { a: 1 },
      onChange: asyncHandler,
    };
    expectTypeOf(props.onChange).toMatchTypeOf<ChangeHandler<{ a: number }> | undefined>();
  });

  it.each([
    [undefined, { status: 'accepted' }],
    [false, { status: 'rejected' }],
    [{ status: 'accepted' }, { status: 'accepted' }],
    [
      { status: 'rejected', message: 'denied' },
      { status: 'rejected', message: 'denied' },
    ],
  ])('decision %o를 정규화한다', (input, expected) => {
    expect(normalizeChangeDecision(input)).toEqual(expected);
  });

  it('public rejected decision의 own undefined message를 생략한 message처럼 정규화한다', () => {
    const decision = {
      status: 'rejected',
      message: undefined,
    } satisfies ChangeDecision;

    expect(normalizeChangeDecision(decision)).toEqual({ status: 'rejected' });
  });

  it.each([true, null, 'accepted', 1, {}, { status: 'rejected', message: 1 }])(
    'type-invalid 결과 %o를 fail closed한다',
    (input) => expect(() => normalizeChangeDecision(input)).toThrow(TypeError),
  );

  it('상속된 status와 accessor message를 읽지 않고 fail closed한다', () => {
    const messageGetter = vi.fn(() => 'raw secret');
    const inheritedStatus = Object.create({ status: 'accepted' });
    const accessorMessage = Object.defineProperty({ status: 'rejected' }, 'message', {
      get: messageGetter,
    });

    expect(() => normalizeChangeDecision(inheritedStatus)).toThrow(TypeError);
    expect(() => normalizeChangeDecision(accessorMessage)).toThrow(TypeError);
    expect(messageGetter).not.toHaveBeenCalled();
  });

  it('accepted와 rejected의 허용 own property 집합 밖 결과를 fail closed한다', () => {
    const acceptedMessageGetter = vi.fn(() => 'raw secret');
    const acceptedAccessor = Object.defineProperty({ status: 'accepted' }, 'message', {
      get: acceptedMessageGetter,
    });

    expect(() => normalizeChangeDecision({ status: 'accepted', message: 1 })).toThrow(TypeError);
    expect(() => normalizeChangeDecision(acceptedAccessor)).toThrow(TypeError);
    expect(() => normalizeChangeDecision({ status: 'accepted', extra: true })).toThrow(TypeError);
    expect(() =>
      normalizeChangeDecision({ status: 'rejected', message: 'denied', extra: true }),
    ).toThrow(TypeError);
    expect(acceptedMessageGetter).not.toHaveBeenCalled();
  });

  it('descriptor trap의 raw cause를 전파하지 않고 fail closed한다', () => {
    const rawCause = new Error('raw proxy secret');
    const descriptorTrap = vi.fn(() => {
      throw rawCause;
    });
    const ownKeys = vi.fn(() => ['status']);
    const hostile = new Proxy(
      { status: 'accepted' },
      {
        ownKeys,
        getOwnPropertyDescriptor: descriptorTrap,
      },
    );

    let caught: unknown;
    try {
      normalizeChangeDecision(hostile);
    } catch (cause) {
      caught = cause;
    }

    expect(ownKeys).toHaveBeenCalledTimes(1);
    expect(descriptorTrap).toHaveBeenCalledTimes(1);
    expect(caught).toBeInstanceOf(TypeError);
    expect(caught).not.toBe(rawCause);
    expect(caught).toMatchObject({ message: 'Invalid change decision' });
  });
});
