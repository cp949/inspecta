import type { DocumentActionsApi } from '../context/JsonViewProviders.js';
import {
  formatEditableValue,
  proposeInsert,
  proposeValueReplacement,
} from '../valueAdapters/edit.js';
import type { ResolvedNode, ValueSnapshot } from '../valueAdapters/internalTypes.js';
import type { BuiltInScalarType } from '../valueAdapters/builtins.js';
import type { DocumentPath } from '../valueAdapters/types.js';

/**
 * `DocumentNode`(비-가상 트리)와 `ProjectedDocumentRow`(가상 트리 행)가 각각의 편집 UI
 * 상태(local `useState` vs `useLogicalInteractionState` store)와 무관하게 공유하는 proposal
 * 생성·제출 로직이다. 삭제 후 정리(legacy `treeInteractionModel` prune vs virtual
 * `projection.ts` eviction)처럼 렌더 모드마다 소유권이 다른 lifecycle 계약은 의도적으로
 * 다루지 않는다 — 호출자가 그대로 소유한다.
 */

/** 편집을 시작할 수 있으면 codec이 포맷한 초기 입력값을, 아니면 null을 반환한다. */
export function resolveEditFormat(
  actions: Pick<DocumentActionsApi, 'mutationPending' | 'flushDiagnostics'>,
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
): string | null {
  if (actions.mutationPending) {
    return null;
  }
  const formatted = formatEditableValue(snapshot, node);
  actions.flushDiagnostics();
  return formatted.ok ? formatted.value : null;
}

/**
 * 편집 입력을 제출한다. `INVALID_INPUT`만 제출 없이 되돌리고, 그 외 실패(`READ_ONLY` 등)와
 * 성공은 항상 제출한다 — `proposeValueReplacement`가 이미 그 구분을 encode하고 있다.
 */
export function applyValueReplacement(
  actions: Pick<DocumentActionsApi, 'flushDiagnostics' | 'submit'>,
  snapshot: ValueSnapshot<unknown>,
  path: DocumentPath,
  editInput: string,
  selectedBuiltInType?: BuiltInScalarType,
): { readonly errorMessage: string | null } {
  const proposal = proposeValueReplacement(snapshot, path, editInput, selectedBuiltInType);
  actions.flushDiagnostics();
  if (!proposal.ok && proposal.code === 'INVALID_INPUT') {
    return { errorMessage: proposal.message };
  }
  actions.submit(proposal, { origin: 'form' });
  return { errorMessage: null };
}

/** array 자식 추가의 즉시 제출 경로. 호출자가 mutation 종류(array)와 `mutationPending`을 이미 판별했다고 가정한다. */
export function submitArrayAppend(
  actions: Pick<DocumentActionsApi, 'defaultValue' | 'flushDiagnostics' | 'submit'>,
  snapshot: ValueSnapshot<unknown>,
  path: DocumentPath,
): void {
  const proposal = proposeInsert(snapshot, path, null, actions.defaultValue ?? null);
  actions.flushDiagnostics();
  actions.submit(proposal);
}

/** object 자식 추가 폼을 제출한다. 진행 중이거나 key가 비었거나 중복이면 아무 것도 하지 않고 false를 반환한다. */
export function applyInsertProperty(
  actions: Pick<
    DocumentActionsApi,
    'mutationPending' | 'defaultValue' | 'flushDiagnostics' | 'submit'
  >,
  snapshot: ValueSnapshot<unknown>,
  path: DocumentPath,
  newKey: string,
  duplicateKey: boolean,
): boolean {
  if (actions.mutationPending || newKey === '' || duplicateKey) {
    return false;
  }
  const proposal = proposeInsert(snapshot, path, newKey, actions.defaultValue ?? null);
  actions.flushDiagnostics();
  actions.submit(proposal, { origin: 'form' });
  return true;
}
