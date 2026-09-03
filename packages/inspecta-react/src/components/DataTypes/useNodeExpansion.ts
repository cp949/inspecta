import { useState } from 'react';
import type { CollapsedFieldProps } from '../../types.js';
import type { TreeNodeProps } from '../../internalTypes.js';
import { useNodeAttributes } from '../../context/nodeAttributes.js';

// expanded 재계산 트리거 판단에 쓰는 raw prop 스냅샷. src/collapsed/shouldCollapse가
// 바뀌면(참조/값 비교) expanded 기본값을 다시 계산한다 — 원본 getDerivedStateFromProps의
// 감시 대상(src/collapsed/name/namespace/inspectaId) 중, 실제로 값이 바뀔 때만 참조가 달라지는
// 항목만 추린 것. namespace는 부모가 렌더마다 새 배열 리터럴을 만들어 넘기므로(예:
// `namespace={[...namespace, variable.name]}`) 참조 비교 대상에 넣으면 무관한 형제 노드까지
// 매 렌더 재계산되어 낭비다 — 어차피 getNodeAttribute가 namespace로 조회하므로 결과에는
// 영향 없다.
interface RecalcInputs {
  src: unknown;
  collapsed: TreeNodeProps['collapsed'];
  shouldCollapse: TreeNodeProps['shouldCollapse'];
}

function computeInitialExpanded(props: TreeNodeProps, size: number): boolean {
  const { collapsed, depth, shouldCollapse } = props;
  const withinDepth = collapsed === false || (collapsed !== true && (collapsed as number) > depth);
  const passesShouldCollapse =
    !shouldCollapse ||
    shouldCollapse({
      name: (props.name ?? null) as CollapsedFieldProps['name'],
      src: props.src as object,
      type: (props.type === 'array' ? 'array' : 'object') as CollapsedFieldProps['type'],
      namespace: props.namespace as unknown as CollapsedFieldProps['namespace'],
    }) === false;
  return withinDepth && passesShouldCollapse && size !== 0;
}

export interface NodeExpansionApi {
  expanded: boolean;
  toggle: () => void;
}

/**
 * 노드의 펼침/접힘 상태를 계산·영속화·토글한다(구 InspectaObject.getDerivedStateFromProps +
 * toggleCollapsed 대체). collapsed/shouldCollapse/src가 런타임에 바뀌면(예: "모두
 * 펼치기" 버튼) 기본값을 다시 계산하되, 사용자가 이미 수동으로 토글한 노드는
 * getNodeAttribute가 저장된 값을 그대로 반환하므로 덮어쓰지 않는다. 렌더 함수 본문에서
 * 즉시 처리하는 "렌더 중 상태 조정" 패턴을 쓴다(useEffect가 아니므로 커밋 후 리렌더를
 * 낭비하지 않는다) — 과거 이 지점에서 무한 재렌더 루프 회귀가 발생했었다
 * (regression.test.tsx의 collapsed/shouldCollapse 런타임 변경 테스트가 이를 가드한다).
 */
export function useNodeExpansion(props: TreeNodeProps, size: number): NodeExpansionApi {
  const { namespace, src } = props;
  const { getNodeAttribute, setNodeAttribute } = useNodeAttributes();

  const [expanded, setExpanded] = useState(() =>
    getNodeAttribute(namespace, 'expanded', computeInitialExpanded(props, size)),
  );

  const [prevRecalcProps, setPrevRecalcProps] = useState<RecalcInputs>({
    src,
    collapsed: props.collapsed,
    shouldCollapse: props.shouldCollapse,
  });
  if (
    src !== prevRecalcProps.src ||
    props.collapsed !== prevRecalcProps.collapsed ||
    props.shouldCollapse !== prevRecalcProps.shouldCollapse
  ) {
    setPrevRecalcProps({ src, collapsed: props.collapsed, shouldCollapse: props.shouldCollapse });
    setExpanded(getNodeAttribute(namespace, 'expanded', computeInitialExpanded(props, size)));
  }

  const toggle = () => {
    setExpanded((prev) => {
      const next = !prev;
      setNodeAttribute(namespace, 'expanded', next);
      return next;
    });
  };

  return { expanded, toggle };
}
