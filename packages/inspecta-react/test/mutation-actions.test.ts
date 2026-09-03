import { describe, expect, it, vi } from 'vitest';
import type { DocumentActionsApi } from '../src/context/JsonViewProviders.js';
import {
  applyInsertProperty,
  applyValueReplacement,
  resolveEditFormat,
  submitArrayAppend,
} from '../src/changeTransactions/mutationActions.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';
import type { DocumentPath } from '../src/valueAdapters/types.js';

const countPath: DocumentPath = [{ kind: 'property', key: 'count', label: 'count' }];

/** 테스트에 필요한 최소 actions만 채운다 — mutationActions.ts는 `Pick`으로 필요한 필드만 요구한다. */
function fakeActions(
  overrides: Partial<Pick<DocumentActionsApi, 'mutationPending' | 'defaultValue'>> = {},
) {
  return {
    mutationPending: false,
    defaultValue: null as DocumentActionsApi['defaultValue'],
    flushDiagnostics: vi.fn(),
    submit: vi.fn(),
    ...overrides,
  };
}

describe('resolveEditFormat', () => {
  it('mutation이 진행 중이면 codec을 호출하지 않고 null을 반환한다', () => {
    const actions = fakeActions({ mutationPending: true });
    const snapshot = createValueSnapshot({ count: 1 }, []);
    const node = snapshot.resolvePath(countPath)!;

    expect(resolveEditFormat(actions, snapshot, node)).toBeNull();
    expect(actions.flushDiagnostics).not.toHaveBeenCalled();
  });

  it('편집 가능한 노드는 codec이 포맷한 문자열을 반환하고 diagnostics를 flush한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({ count: 1 }, []);
    const node = snapshot.resolvePath(countPath)!;

    expect(resolveEditFormat(actions, snapshot, node)).toBe('1');
    expect(actions.flushDiagnostics).toHaveBeenCalledTimes(1);
  });

  it('codec이 없는(읽기 전용) 노드는 null을 반환한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({ box: new Map() }, []);
    const node = snapshot.resolvePath([{ kind: 'property', key: 'box', label: 'box' }])!;

    expect(resolveEditFormat(actions, snapshot, node)).toBeNull();
  });
});

describe('applyValueReplacement', () => {
  it('INVALID_INPUT이면 제출하지 않고 에러 메시지를 반환한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({ count: 1 }, []);

    const result = applyValueReplacement(actions, snapshot, countPath, 'not-a-number');

    expect(result.errorMessage).not.toBeNull();
    expect(actions.submit).not.toHaveBeenCalled();
    expect(actions.flushDiagnostics).toHaveBeenCalledTimes(1);
  });

  it('유효한 입력이면 origin form으로 제출하고 에러가 없다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({ count: 1 }, []);

    const result = applyValueReplacement(actions, snapshot, countPath, '2');

    expect(result.errorMessage).toBeNull();
    expect(actions.submit).toHaveBeenCalledTimes(1);
    expect(actions.submit).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, kind: 'replace' }),
      { origin: 'form' },
    );
  });

  it('INVALID_INPUT이 아닌 실패(STALE_SNAPSHOT)는 에러 없이 그대로 제출한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({}, []);
    const missingPath: DocumentPath = [{ kind: 'property', key: 'missing', label: 'missing' }];

    const result = applyValueReplacement(actions, snapshot, missingPath, '1');

    expect(result.errorMessage).toBeNull();
    expect(actions.submit).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, code: 'STALE_SNAPSHOT' }),
      { origin: 'form' },
    );
  });
});

describe('submitArrayAppend', () => {
  it('defaultValue를 값으로 삼아 옵션 없이 제출한다', () => {
    const actions = fakeActions({ defaultValue: 'seed' });
    const snapshot = createValueSnapshot([1, 2], []);

    submitArrayAppend(actions, snapshot, []);

    expect(actions.submit).toHaveBeenCalledTimes(1);
    expect(actions.submit).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, kind: 'insert', nextValue: 'seed' }),
    );
    expect(actions.submit.mock.calls[0]?.[1]).toBeUndefined();
  });
});

describe('applyInsertProperty', () => {
  it('mutation이 진행 중이면 제출하지 않고 false를 반환한다', () => {
    const actions = fakeActions({ mutationPending: true });
    const snapshot = createValueSnapshot({}, []);

    expect(applyInsertProperty(actions, snapshot, [], 'a', false)).toBe(false);
    expect(actions.submit).not.toHaveBeenCalled();
  });

  it('key가 비어 있으면 제출하지 않고 false를 반환한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({}, []);

    expect(applyInsertProperty(actions, snapshot, [], '', false)).toBe(false);
    expect(actions.submit).not.toHaveBeenCalled();
  });

  it('key가 중복이면 제출하지 않고 false를 반환한다', () => {
    const actions = fakeActions();
    const snapshot = createValueSnapshot({}, []);

    expect(applyInsertProperty(actions, snapshot, [], 'a', true)).toBe(false);
    expect(actions.submit).not.toHaveBeenCalled();
  });

  it('유효하면 origin form으로 제출하고 true를 반환한다', () => {
    const actions = fakeActions({ defaultValue: 1 });
    const snapshot = createValueSnapshot({}, []);

    expect(applyInsertProperty(actions, snapshot, [], 'a', false)).toBe(true);
    expect(actions.submit).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, kind: 'insert', nextValue: 1 }),
      { origin: 'form' },
    );
  });
});
