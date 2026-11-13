import { describe, expect, it, vi } from 'vitest';
import { createTreeInteractionModel } from '../src/interaction/treeInteractionModel.js';
import type { ItemId } from '../src/visibleTree/types.js';

function doc(rawId: string): ItemId {
  return { kind: 'document', rawId };
}

function syn(rawId: string): ItemId {
  return { kind: 'array-group', rawId };
}

/** root -> [child-a -> [grandchild-a1, grandchild-a2], child-b] 형태의 샘플 트리를 등록한다. */
function registerSample(model: ReturnType<typeof createTreeInteractionModel>): void {
  model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
  model.register({ ...doc('child-b'), parent: doc('root'), siblingIndex: 1, label: 'child-b' });
  model.register({ ...doc('child-a'), parent: doc('root'), siblingIndex: 0, label: 'child-a' });
  model.register({
    ...doc('grandchild-a2'),
    parent: doc('child-a'),
    siblingIndex: 1,
    label: 'grandchild-a2',
  });
  model.register({
    ...doc('grandchild-a1'),
    parent: doc('child-a'),
    siblingIndex: 0,
    label: 'grandchild-a1',
  });
}

describe('tree interaction model', () => {
  describe('중첩 visible order와 처음/마지막 경계', () => {
    it('형제 순서와 DFS pre-order로 visible order를 계산한다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      expect(model.getVisibleOrder()).toEqual([
        doc('root'),
        doc('child-a'),
        doc('grandchild-a1'),
        doc('grandchild-a2'),
        doc('child-b'),
      ]);
    });

    it('unregister된 항목은 visible order에서 제외된다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.unregister(doc('child'));

      expect(model.getVisibleOrder()).toEqual([doc('root')]);
    });

    it('접힌 조상의 mounted 자손은 visible order에서 제외하고 active를 조상으로 회수한다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);
      model.setActiveItem(doc('grandchild-a1'));

      model.setExpanded(doc('child-a'), false);

      expect(model.getVisibleOrder()).toEqual([doc('root'), doc('child-a'), doc('child-b')]);
      expect(model.getActiveItem()).toEqual(doc('child-a'));
      expect(model.getFirstChild(doc('child-a'))).toBeNull();
    });

    it('기본값 재계산으로 펼침이 바뀌어도 active를 회수하고 visible 구독자에 한 번씩 통지한다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);
      model.setActiveItem(doc('grandchild-a1'));
      const visibilityChanged = vi.fn();
      model.subscribeVisibility(visibilityChanged);

      model.setExpanded(doc('child-a'), false, { explicit: false });

      expect(model.getActiveItem()).toEqual(doc('child-a'));
      expect(model.getVisibleOrder()).toEqual([doc('root'), doc('child-a'), doc('child-b')]);
      expect(visibilityChanged).toHaveBeenCalledTimes(1);

      model.setExpanded(doc('child-a'), true, { explicit: false });

      expect(model.getVisibleOrder()).toEqual([
        doc('root'),
        doc('child-a'),
        doc('grandchild-a1'),
        doc('grandchild-a2'),
        doc('child-b'),
      ]);
      expect(visibilityChanged).toHaveBeenCalledTimes(2);
      expect(model.getExplicitExpansion(doc('child-a'))).toBeUndefined();
    });

    it('synthetic group의 기본값 전이도 숨은 active를 group으로 회수한다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...syn('group'), parent: doc('root'), siblingIndex: 0, label: '0-1' });
      model.register({ ...doc('item'), parent: syn('group'), siblingIndex: 0, label: '0' });
      model.setExpanded(syn('group'), true, { explicit: false });
      model.setActiveItem(doc('item'));
      const visibilityChanged = vi.fn();
      model.subscribeVisibility(visibilityChanged);

      model.setExpanded(syn('group'), false, { explicit: false });

      expect(model.getActiveItem()).toEqual(syn('group'));
      expect(model.getVisibleOrder()).toEqual([doc('root'), syn('group')]);
      expect(visibilityChanged).toHaveBeenCalledTimes(1);
    });

    it('Home은 항상 첫 item, End는 항상 마지막 item으로 이동한다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      expect(model.moveEnd()).toEqual(doc('child-b'));
      expect(model.moveHome()).toEqual(doc('root'));
      expect(model.moveEnd()).toEqual(doc('child-b'));
    });

    it('Down은 DFS 순서를 정확히 따라가고 마지막 item에서 더 이동하지 않는다(clamp)', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      // 최초 등록된 root가 초기 active item이다.
      expect(model.getActiveItem()).toEqual(doc('root'));
      expect(model.moveDown()).toEqual(doc('child-a'));
      expect(model.moveDown()).toEqual(doc('grandchild-a1'));
      expect(model.moveDown()).toEqual(doc('grandchild-a2'));
      expect(model.moveDown()).toEqual(doc('child-b'));
      // 마지막 item에서 Down을 눌러도 그대로 유지된다(순환이 아니라 clamp).
      expect(model.moveDown()).toEqual(doc('child-b'));
    });

    it('Up은 첫 item에서 더 이동하지 않는다(clamp)', () => {
      const model = createTreeInteractionModel();
      registerSample(model);
      model.moveEnd();

      expect(model.moveUp()).toEqual(doc('grandchild-a2'));
      expect(model.moveUp()).toEqual(doc('grandchild-a1'));
      expect(model.moveUp()).toEqual(doc('child-a'));
      expect(model.moveUp()).toEqual(doc('root'));
      // 첫 item에서 Up을 눌러도 그대로 유지된다(마지막으로 wrap하지 않는다).
      expect(model.moveUp()).toEqual(doc('root'));
    });
  });

  describe('순환 type-ahead, 연속 입력 buffer, Unicode 정규화', () => {
    it('label을 NFKC로 정규화하고 대소문자를 무시해 매칭한다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('zebra'), parent: null, siblingIndex: 0, label: 'Zebra' });
      // 전각(fullwidth) 'Ａ' + 'pple' — NFKC 정규화하면 반각 'a'와 동일해진다.
      model.register({ ...doc('fullwidth'), parent: null, siblingIndex: 1, label: 'Ａpple' });
      model.register({ ...doc('banana'), parent: null, siblingIndex: 2, label: 'Banana' });

      // 반각 소문자 'a' 입력으로도 전각 'Ａ'로 시작하는 라벨과 매칭된다.
      expect(model.typeAhead('a')).toEqual(doc('fullwidth'));

      model.resetTypeAheadBuffer();
      // 대문자로 시작하는 라벨도 소문자 입력으로 매칭된다(대소문자 무시).
      expect(model.typeAhead('b')).toEqual(doc('banana'));
    });

    it('여러 문자를 연속 입력하면 buffer가 누적되어 더 긴 prefix로 좁혀진다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('zebra'), parent: null, siblingIndex: 0, label: 'Zebra' });
      model.register({ ...doc('alpha'), parent: null, siblingIndex: 1, label: 'Alpha' });
      model.register({ ...doc('apple'), parent: null, siblingIndex: 2, label: 'Apple' });

      expect(model.typeAhead('a')).toEqual(doc('alpha'));
      // buffer가 "ap"로 누적되면 "alpha"는 더 이상 후보가 아니고 "apple"로 좁혀진다.
      expect(model.typeAhead('p')).toEqual(doc('apple'));
    });

    it('buffer를 리셋하지 않고 같은 문자를 반복 입력하면 다음 후보로 순환한다(표준 select type-ahead 동작)', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('apple'), parent: null, siblingIndex: 0, label: 'Apple' });
      model.register({ ...doc('avocado'), parent: null, siblingIndex: 1, label: 'Avocado' });
      model.register({ ...doc('banana'), parent: null, siblingIndex: 2, label: 'Banana' });
      model.register({ ...doc('apricot'), parent: null, siblingIndex: 3, label: 'Apricot' });

      expect(model.getActiveItem()).toEqual(doc('apple'));

      // 'a'를 리셋 없이 반복 입력한다 — buffer는 "a" -> "aa" -> "aaa"로 누적되지만
      // "동일 문자 반복"으로 인식되어 매번 단일 문자 'a' 패턴으로 취급되고
      // "현재 active item 다음의 a-후보"로 순환한다.
      expect(model.typeAhead('a')).toEqual(doc('avocado'));
      expect(model.typeAhead('a')).toEqual(doc('apricot'));
      expect(model.typeAhead('a')).toEqual(doc('apple')); // wrap
    });

    it('순환 type-ahead: 끝까지 가면 처음으로 wrap한다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('banana'), parent: null, siblingIndex: 0, label: 'Banana' });
      model.register({ ...doc('berry'), parent: null, siblingIndex: 1, label: 'Berry' });
      model.register({ ...doc('broccoli'), parent: null, siblingIndex: 2, label: 'Broccoli' });

      expect(model.getActiveItem()).toEqual(doc('banana'));
      expect(model.typeAhead('b')).toEqual(doc('berry'));
      model.resetTypeAheadBuffer();
      expect(model.typeAhead('b')).toEqual(doc('broccoli'));
      model.resetTypeAheadBuffer();
      expect(model.typeAhead('b')).toEqual(doc('banana')); // wrap
    });

    it('매칭 후보가 하나도 없으면 active item을 바꾸지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('apple'), parent: null, siblingIndex: 0, label: 'Apple' });
      model.register({ ...doc('banana'), parent: null, siblingIndex: 1, label: 'Banana' });

      expect(model.typeAhead('z')).toEqual(doc('apple'));
      expect(model.getActiveItem()).toEqual(doc('apple'));
    });
  });

  describe('synthetic identity 충돌과 active item 등록 해제', () => {
    it('document와 synthetic이 같은 rawId를 써도 서로 다른 item으로 취급된다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('n1'), parent: null, siblingIndex: 0, label: 'document-n1' });
      model.register({ ...syn('n1'), parent: doc('n1'), siblingIndex: 0, label: 'synthetic-n1' });

      expect(model.getVisibleOrder()).toEqual([doc('n1'), syn('n1')]);

      model.setActiveItem(syn('n1'));
      expect(model.isActiveItem(syn('n1'))).toBe(true);
      expect(model.isActiveItem(doc('n1'))).toBe(false);

      // synthetic n1을 해제해도 document n1은 영향받지 않고, active는 조상(document n1)으로 복구된다.
      model.unregister(syn('n1'));
      expect(model.getVisibleOrder()).toEqual([doc('n1')]);
      expect(model.getActiveItem()).toEqual(doc('n1'));
    });

    it('active item이 unregister되면 가장 가까운 생존 조상으로 active가 복구된다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.register({
        ...doc('grandchild'),
        parent: doc('child'),
        siblingIndex: 0,
        label: 'grandchild',
      });

      model.setActiveItem(doc('grandchild'));
      model.unregister(doc('grandchild'));

      expect(model.getActiveItem()).toEqual(doc('child'));
    });

    it('중간 조상이 먼저 unregister된 상태에서도 아직 등록된 가장 가까운 조상을 건너뛰지 않고 찾는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.register({
        ...doc('grandchild'),
        parent: doc('child'),
        siblingIndex: 0,
        label: 'grandchild',
      });

      model.setActiveItem(doc('grandchild'));
      // child를 먼저 unregister한다 — active item은 grandchild이므로 아직 영향이 없다.
      model.unregister(doc('child'));
      expect(model.getActiveItem()).toEqual(doc('grandchild'));

      // 이제 grandchild를 unregister하면 child는 이미 사라졌으므로 root까지 건너뛰어 복구되어야 한다.
      model.unregister(doc('grandchild'));
      expect(model.getActiveItem()).toEqual(doc('root'));
    });

    it('active가 아닌 item을 unregister해도 active item은 바뀌지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('sibling'), parent: null, siblingIndex: 1, label: 'sibling' });

      expect(model.getActiveItem()).toEqual(doc('root'));
      model.unregister(doc('sibling'));
      expect(model.getActiveItem()).toEqual(doc('root'));
    });

    it('마지막 남은 root까지 unregister되면 active item이 없는 상태를 표현한다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      expect(model.getActiveItem()).toEqual(doc('root'));
      model.unregister(doc('root'));

      expect(model.getActiveItem()).toBeNull();
      expect(model.getVisibleOrder()).toEqual([]);
    });
  });

  describe('PIT-004 재발 방지: 제거 후 즉시 재등록만 active를 복구한다(review 7~8차 재검토)', () => {
    it('제거 후 곧바로 재등록하면 register()가 true를 반환하고 active가 복구된다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.setActiveItem(doc('child'));

      model.unregister(doc('child'));
      expect(model.getActiveItem()).toEqual(doc('root'));

      const restored = model.register({
        ...doc('child'),
        parent: doc('root'),
        siblingIndex: 0,
        label: 'child',
      });

      expect(restored).toBe(true);
      expect(model.getActiveItem()).toEqual(doc('child'));
    });

    it('(P1 회귀) 제거 후 다른 model 연산(moveDown→moveUp)이 개입해 activeNode가 우연히 recoveredTo로 되돌아와도 복구하지 않는다', () => {
      // 8차 재검토 Critical: activeNode 동일성만으로는 "그 사이 아무 일도 없었다"를
      // 보장하지 못한다 — d가 밀려나 active가 p가 된 뒤, moveDown으로 q로 옮겼다가
      // moveUp으로 다시 p로 돌아오면(우연히 recoveredTo와 같아짐) 이후 d가 재등록될 때
      // 잘못 복구되면 안 된다.
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('p'), parent: doc('root'), siblingIndex: 0, label: 'p' });
      model.register({ ...doc('d'), parent: doc('p'), siblingIndex: 0, label: 'd' });
      model.register({ ...doc('q'), parent: doc('p'), siblingIndex: 1, label: 'q' });
      model.setActiveItem(doc('d'));

      model.unregister(doc('d'));
      expect(model.getActiveItem()).toEqual(doc('p'));

      expect(model.moveDown()).toEqual(doc('q'));
      expect(model.moveUp()).toEqual(doc('p'));

      const restored = model.register({
        ...doc('d'),
        parent: doc('p'),
        siblingIndex: 0,
        label: 'd',
      });

      expect(restored).toBe(false);
      expect(model.getActiveItem()).toEqual(doc('p'));
    });

    it('제거 후 setExpanded로 펼침 상태가 실제로 바뀌면(조상을 펼치는 것 자체) 복구하지 않는다', () => {
      // R5 회귀: 데이터 변경으로 p가 접혀 active였던 d가 p로 복구된 뒤, 사용자가 단순히
      // p를 펼치기만 해도(ArrowRight/toggle 클릭에 해당) d가 재등록되며 focus가 튀면
      // 안 된다.
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('p'), parent: doc('root'), siblingIndex: 0, label: 'p' });
      model.register({ ...doc('d'), parent: doc('p'), siblingIndex: 0, label: 'd' });
      model.setActiveItem(doc('d'));

      model.unregister(doc('d'));
      expect(model.getActiveItem()).toEqual(doc('p'));

      model.setExpanded(doc('p'), true);

      const restored = model.register({
        ...doc('d'),
        parent: doc('p'),
        siblingIndex: 0,
        label: 'd',
      });

      expect(restored).toBe(false);
      expect(model.getActiveItem()).toEqual(doc('p'));
    });

    it('같은 값으로 다시 호출하는 setExpanded(변경 없음)는 복구 자격을 무효화하지 않는다', () => {
      // setExpanded는 "실제로 값이 바뀔 때만" 무효화 신호를 보낸다 — React StrictMode가
      // 같은 값으로 setExpanded를 두 번 호출하는 등 redundant 호출까지 무효화 신호로
      // 세면 IMP-7-1(StrictMode 이중 mount) fix가 다시 깨진다.
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('p'), parent: doc('root'), siblingIndex: 0, label: 'p' });
      model.setExpanded(doc('p'), true);
      model.register({ ...doc('d'), parent: doc('p'), siblingIndex: 0, label: 'd' });
      model.setActiveItem(doc('d'));

      model.unregister(doc('d'));
      expect(model.getActiveItem()).toEqual(doc('p'));

      // p는 이미 true이므로 이 호출은 값 변경이 없다(redundant, StrictMode 이중 호출 재현).
      model.setExpanded(doc('p'), true);

      const restored = model.register({
        ...doc('d'),
        parent: doc('p'),
        siblingIndex: 0,
        label: 'd',
      });

      expect(restored).toBe(true);
      expect(model.getActiveItem()).toEqual(doc('d'));
    });

    it('진짜 unmount(pruneUnregistered로 완전 제거)된 뒤 같은 rawId로 새로 등록해도 복구하지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('a'), parent: doc('root'), siblingIndex: 0, label: 'a' });
      model.setActiveItem(doc('a'));

      model.unregister(doc('a'));
      expect(model.getActiveItem()).toEqual(doc('root'));

      // 완전 삭제 — 내부 InternalNode 객체 자체가 사라진다.
      model.pruneUnregistered(doc('a'));

      // 같은 rawId로 다시 register하면 새 InternalNode가 만들어지므로(ensureNode가 lookup
      // 실패 시 새로 생성) pendingActiveRestoration.displaced(이전 객체)와 identity가
      // 다르다 — "다른 노드로 대체"와 동일하게 취급돼야 한다.
      const restored = model.register({
        ...doc('a'),
        parent: doc('root'),
        siblingIndex: 0,
        label: 'a',
      });

      expect(restored).toBe(false);
      expect(model.getActiveItem()).toEqual(doc('root'));
    });
  });

  describe('item-scoped subscription', () => {
    it('active 상태가 실제로 바뀐 item의 구독자만 통지받는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('a'), parent: null, siblingIndex: 0, label: 'a' });
      model.register({ ...doc('b'), parent: null, siblingIndex: 1, label: 'b' });
      model.register({ ...doc('c'), parent: null, siblingIndex: 2, label: 'c' });

      const callsA: boolean[] = [];
      const callsB: boolean[] = [];
      const callsC: boolean[] = [];
      model.subscribeItem(doc('a'), (isActive) => callsA.push(isActive));
      model.subscribeItem(doc('b'), (isActive) => callsB.push(isActive));
      model.subscribeItem(doc('c'), (isActive) => callsC.push(isActive));

      model.moveDown(); // a -> b

      expect(callsA).toEqual([false]);
      expect(callsB).toEqual([true]);
      // c는 이번 전환과 무관하므로 통지받지 않는다(전체 tree 재통지 금지).
      expect(callsC).toEqual([]);
    });

    it('구독 해제 후에는 통지받지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('a'), parent: null, siblingIndex: 0, label: 'a' });
      model.register({ ...doc('b'), parent: null, siblingIndex: 1, label: 'b' });

      const calls: boolean[] = [];
      const unsubscribe = model.subscribeItem(doc('a'), (isActive) => calls.push(isActive));
      unsubscribe();
      model.moveDown();

      expect(calls).toEqual([]);
    });
  });

  describe('등록 순서와 무관하게 activeNode가 null로 남지 않는다 (fix round 1)', () => {
    it('부모보다 자식이 먼저 register돼도 첫 등록 item이 즉시 active가 된다', () => {
      const model = createTreeInteractionModel();
      // React effect는 자식 mount effect가 부모보다 먼저 실행될 수 있으므로,
      // root보다 child가 먼저 register되는 순서를 재현한다.
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });

      // "활성 item은 항상 정확히 하나"(ruling 5) — root 여부와 무관하게 첫 등록 item이 active가 되어야 한다.
      expect(model.getActiveItem()).toEqual(doc('child'));
      expect(model.getVisibleOrder()).toEqual([doc('child')]);

      // 이후 root가 register돼도 기존 active(child)는 그대로 유지된다 —
      // active를 root로 강제 재조정하는 것은 이번 fix 범위가 아니다.
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      expect(model.getActiveItem()).toEqual(doc('child'));
      expect(model.getVisibleOrder()).toEqual([doc('root'), doc('child')]);
    });

    it('최초 등록된 root가 여전히 초기 active item이 된다(회귀 확인)', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      expect(model.getActiveItem()).toEqual(doc('root'));
    });
  });

  describe('pruneUnregistered: unregister soft-delete 메모리 회수 (fix round 1)', () => {
    it('등록된 자손이 있으면 절대 제거하지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.register({
        ...doc('grandchild'),
        parent: doc('child'),
        siblingIndex: 0,
        label: 'grandchild',
      });

      model.unregister(doc('child')); // grandchild는 여전히 등록된 상태로 남는다.
      const removed = model.pruneUnregistered(doc('child'));

      expect(removed).toBe(0);

      // child의 조상 체인 정보가 여전히 보존되어, grandchild unregister 시 조상 복구가 그대로 동작해야 한다.
      model.setActiveItem(doc('grandchild'));
      model.unregister(doc('grandchild'));
      expect(model.getActiveItem()).toEqual(doc('root'));
    });

    it('등록된 자손이 없으면 unregister된 조상 체인을 따라 연쇄적으로 제거하되, 등록된 노드에서 멈춘다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      model.register({ ...doc('child'), parent: doc('root'), siblingIndex: 0, label: 'child' });
      model.register({
        ...doc('grandchild'),
        parent: doc('child'),
        siblingIndex: 0,
        label: 'grandchild',
      });

      model.setActiveItem(doc('grandchild'));
      model.unregister(doc('grandchild')); // active -> child로 복구
      model.unregister(doc('child')); // active -> root로 복구, child는 이제 등록된 자손이 없다.

      // grandchild부터 시작해 조상 체인(child)까지 제거되지만, 등록 상태인 root는 제거되지 않는다.
      const removed = model.pruneUnregistered(doc('grandchild'));
      expect(removed).toBe(2);

      expect(model.getActiveItem()).toEqual(doc('root'));
      expect(model.getVisibleOrder()).toEqual([doc('root')]);

      // 제거된 id를 다시 register하면 완전히 새 item으로 정상 동작해야 한다.
      model.register({
        ...doc('child'),
        parent: doc('root'),
        siblingIndex: 0,
        label: 'child-재등록',
      });
      expect(model.getVisibleOrder()).toEqual([doc('root'), doc('child')]);
    });

    it('등록되지 않았거나 이미 register 상태인 item에 대해서는 아무것도 제거하지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      // 등록된 상태인 item은 절대 제거하지 않는다.
      expect(model.pruneUnregistered(doc('root'))).toBe(0);
      expect(model.getVisibleOrder()).toEqual([doc('root')]);

      // 한 번도 register된 적 없는 id는 안전하게 아무 일도 하지 않는다.
      expect(model.pruneUnregistered(doc('never-registered'))).toBe(0);
    });
  });

  describe('expansion: collection/synthetic array-group 펼침 상태 (구현 작업 A)', () => {
    it('한 번도 설정된 적 없으면 getExpanded/getExplicitExpansion 모두 undefined다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      expect(model.getExpanded(doc('root'))).toBeUndefined();
      expect(model.getExplicitExpansion(doc('root'))).toBeUndefined();
    });

    it('setExpanded는 live 값을 갱신하고 기본적으로 explicit 기록도 함께 남긴다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      model.setExpanded(doc('root'), true);

      expect(model.getExpanded(doc('root'))).toBe(true);
      expect(model.getExplicitExpansion(doc('root'))).toBe(true);
    });

    it('{ explicit: false }는 live 값만 갱신하고 explicit 기록은 건드리지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      model.setExpanded(doc('root'), true, { explicit: false });

      expect(model.getExpanded(doc('root'))).toBe(true);
      expect(model.getExplicitExpansion(doc('root'))).toBeUndefined();
    });

    it('explicit 기록이 있으면 이후 { explicit: false } 호출도 그 기록을 지우지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });

      model.setExpanded(doc('root'), true); // 명시적 true
      model.setExpanded(doc('root'), false, { explicit: false }); // 재계산 결과만 반영

      expect(model.getExpanded(doc('root'))).toBe(false);
      expect(model.getExplicitExpansion(doc('root'))).toBe(true);
    });

    it('실제로 값이 바뀔 때만 subscribeExpansion 구독자에게 통지한다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      const calls: boolean[] = [];
      model.subscribeExpansion(doc('root'), (isExpanded) => calls.push(isExpanded));

      model.setExpanded(doc('root'), true);
      model.setExpanded(doc('root'), true); // 동일 값 — 통지 없음
      model.setExpanded(doc('root'), false);

      expect(calls).toEqual([true, false]);
    });

    it('구독 해제 후에는 펼침 상태 변경을 통지받지 않는다', () => {
      const model = createTreeInteractionModel();
      model.register({ ...doc('root'), parent: null, siblingIndex: 0, label: 'root' });
      const calls: boolean[] = [];
      const unsubscribe = model.subscribeExpansion(doc('root'), (isExpanded) =>
        calls.push(isExpanded),
      );
      unsubscribe();

      model.setExpanded(doc('root'), true);

      expect(calls).toEqual([]);
    });
  });

  describe('getParent/getFirstChild (구현 작업 A: Right/Left keyboard 이동)', () => {
    it('getParent는 등록된 parent identity를 반환하고, root/미등록 item은 null이다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      expect(model.getParent(doc('grandchild-a1'))).toEqual(doc('child-a'));
      expect(model.getParent(doc('child-a'))).toEqual(doc('root'));
      expect(model.getParent(doc('root'))).toBeNull();
      expect(model.getParent(doc('never-registered'))).toBeNull();
    });

    it('getParent는 unregister된 중간 조상을 건너뛰고 가장 가까운 등록된 조상을 찾는다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);
      model.unregister(doc('child-a'));

      expect(model.getParent(doc('grandchild-a1'))).toEqual(doc('root'));
    });

    it('getFirstChild는 형제 순서가 가장 앞선 등록된 자식을 반환한다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      // child-a는 grandchild-a1(siblingIndex 0), grandchild-a2(siblingIndex 1) 순서로 등록됐다.
      expect(model.getFirstChild(doc('child-a'))).toEqual(doc('grandchild-a1'));
      expect(model.getFirstChild(doc('root'))).toEqual(doc('child-a'));
    });

    it('등록된 자식이 없으면 getFirstChild는 null이다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);

      expect(model.getFirstChild(doc('grandchild-a1'))).toBeNull();
      expect(model.getFirstChild(doc('never-registered'))).toBeNull();
    });

    it('unregister된 자식은 getFirstChild 후보에서 제외된다', () => {
      const model = createTreeInteractionModel();
      registerSample(model);
      model.unregister(doc('grandchild-a1'));

      expect(model.getFirstChild(doc('child-a'))).toEqual(doc('grandchild-a2'));
    });
  });
});
