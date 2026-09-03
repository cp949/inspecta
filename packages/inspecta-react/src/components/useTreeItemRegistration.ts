import { useEffect, useRef, type RefObject } from 'react';
import type { TreeInteractionModel } from '../interaction/treeInteractionModel.js';
import type { ItemId } from '../visibleTree/types.js';
import type { FocusRecovery } from './JsonViewer.js';

/**
 * follow-up implementation 통합 리뷰 fix: `model.register()` 호출을 한 곳에 모아 "identity(mount/unmount)"
 * effect와 "필드 갱신" effect가 항상 동일한 인자로 호출하게 한다. `register()`는 이미
 * 등록된 (kind, rawId) 조합이면 parent/siblingIndex/label만 갱신하고 active 상태는
 * 건드리지 않는다(`treeInteractionModel.ts`의 JSDoc) — 아래 두 effect의 분리가 성립하는
 * 이유가 바로 이 계약이다.
 *
 * review 7차 재검토 fix(PIT-004 재발): `model.register()`의 반환값(직전 unregister로
 * active에서 밀려났던 이 item의 active 상태를 방금 복구했는지)을 그대로 전달한다 —
 * identity effect의 setup이 이 값을 보고 실제 DOM focus도 되돌려야 하는지 판단한다.
 */
function registerTreeItem(
  model: TreeInteractionModel,
  itemId: ItemId,
  parent: ItemId | null,
  siblingIndex: number,
  label: string,
): boolean {
  return model.register({ ...itemId, parent, siblingIndex, label });
}

/**
 * 구현 작업 C: item unregister(삭제로 인한 unmount, array-group 재청킹으로 인한
 * unmount 등) 이후 model이 계산한 "현재" active item의 실제 DOM으로 focus를 옮긴다.
 * `model.unregister`가 이미 activeNode를 가장 가까운 생존 조상(또는 root, 그마저 없으면
 * null)으로 옮겨둔 뒤이므로, 여기서는 그 결과를 그대로 DOM에 반영하기만 하면 된다.
 *
 * review 10차 재검토 fix(Critical C-1/C-2 — 8~9차의 `document.activeElement` 사후
 * 스냅샷 추론 방식을 폐기), 13차 재검토 fix(Important, 이름을 `treeOwnsFocus`에서
 * 개명): 이 함수는 PIT-004 복구 전용이므로(register 성공 시의 복구도 같은 성격 —
 * `useTreeItemRegistration`의 identity effect 참고), 실제 DOM focus를 옮기기 전에
 * `canRecoverFocusNow()`(JsonViewer.tsx의 함수 docstring 참고 — "지금 이 순간 실제로
 * DOM focus를 이 트리 쪽으로 이동시켜도 되는가")를 반드시 먼저 확인한다 — 그래야 (a) 이
 * 트리가 애초에 focus를 가진 적이 없거나(다른 viewer가 focus 중이었거나, 아무 것도
 * focus되지 않은 상태) 이미 트리 밖으로 focus가 옮겨간 상태에서 무관하게 focus를
 * 훔쳐오지 않고, (b) 트리 안 다른 곳(예: 방금 사용자가 누른 toggle 버튼)에 이미 진짜
 * focus가 있는 상태에서 그 focus를 강제로 빼앗지 않는다(13차 재검토 Important — 12차의
 * `treeOwnsFocus`는 (b)를 "소유권 유지"로만 다루고 이동 승인 여부와 혼동해 이 경우도
 * focus를 옮겨버렸다).
 */
export function focusRecoveredActiveItem(
  model: TreeInteractionModel,
  focusNode: (rawId: string) => void,
  canRecoverFocusNow: () => boolean,
): ItemId | null {
  if (!canRecoverFocusNow()) {
    return null;
  }
  const active = model.getActiveItem();
  if (active !== null) {
    focusNode(active.rawId);
  }
  return active;
}

/**
 * `DocumentNode`와 `DocumentArrayGroup`이 각각 따로 유지하던 tree registration
 * identity/field-sync effect 쌍을 공유한다. 두
 * 컴포넌트의 유일한 실제 차이는 `onUnregistered` 여부다 — `DocumentNode`는 remove
 * transaction의 accepted-settlement lifecycle hook(`explicitlyRemovedPrune`)과 연결하려고
 * 넘기고, `DocumentArrayGroup`은 생략한다(array-group 자신을 지우는 별도 action이 없다).
 *
 * - identity effect(deps: model/itemId/focusNode/focusRecovery) — 진짜 mount/unmount에서만
 *   register/unregister를 실행한다. parent/siblingIndex/label 변경으로는 이 effect가
 *   전혀 재실행되지 않으므로 unregister가 호출되지 않고, active/tabIndex도 그대로
 *   유지된다.
 * - field-sync effect(deps에 parent/siblingIndex/label 포함) — `registerTreeItem()`을
 *   다시 호출해 parent/siblingIndex/label만 갱신한다. cleanup이 없으므로 unregister를
 *   유발하지 않는다. 이 경로는 `groupArraysAfterLength` 변경처럼 컴포넌트 key는 그대로
 *   유지된 채 필드만 바뀌는 rerender에서 실행된다(회귀 테스트:
 *   roving-focus.test.tsx의 "groupArraysAfterLength 변경으로 group 0의 key는 유지된
 *   채..." 케이스).
 *
 * `isMountedRef`는 identity effect의 cleanup이 진짜 unmount에서만 실행되므로 사실상
 * 항상 `false`로 관측되지만(review 9차 재검토 fix), 이중 안전장치로 유지한다 — 죽은
 * 코드 정리는 이 추출과 별개 변경으로 미룬다.
 */
export function useTreeItemRegistration(
  model: TreeInteractionModel,
  itemId: ItemId,
  parentItemId: ItemId | null,
  siblingIndex: number,
  label: string,
  focusNode: (rawId: string) => void,
  itemRef: RefObject<HTMLElement | null>,
  focusRecovery: FocusRecovery,
  onUnregistered?: () => void,
): void {
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const survivingAncestorBeforeRegister = model.getParent(itemId);
    const activeBeforeRegister = model.getActiveItem();
    const restoredActive = registerTreeItem(
      model,
      itemId,
      parentItemId,
      siblingIndex,
      label,
    );
    if (restoredActive) {
      focusRecovery.restoreDisplacedItem(
        itemId,
        activeBeforeRegister,
        survivingAncestorBeforeRegister,
        itemRef.current,
      );
    }
    return () => {
      const wasActive = model.isActiveItem(itemId);
      model.unregister(itemId);
      if (isMountedRef.current) {
        return;
      }
      onUnregistered?.();
      if (wasActive) {
        const recoveredTo = focusRecoveredActiveItem(
          model,
          focusNode,
          focusRecovery.canRecoverFocusNow,
        );
        focusRecovery.recordDisplacement(itemId, recoveredTo);
      }
    };
    // 의도적으로 parentItemId/siblingIndex/label을 deps에서 제외한다. 이 effect는
    // "mount 시점의 값으로 1회 register, 진짜 unmount에서만 unregister"만 담당하고, 그
    // 값들이 이후 바뀔 때의 갱신은 바로 아래 field-sync effect가 전담한다(위 주석 참고) —
    // 여기에 포함시키면 desync 버그가 재발한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, itemId, focusNode, focusRecovery]);

  useEffect(() => {
    registerTreeItem(model, itemId, parentItemId, siblingIndex, label);
  }, [model, itemId, parentItemId, siblingIndex, label]);
}
