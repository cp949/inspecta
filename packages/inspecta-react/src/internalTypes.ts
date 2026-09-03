import type { InspectaAppearanceProps } from './types.js';

/** 트리에서의 위치를 나타내는 키 경로. 루트 이름을 포함한다 (예: ['root', 'a', 0]). */
export type NamespacePath = (string | number)[];

export type NodeType = 'array' | 'object' | 'array_group';

/**
 * 트리 내부 컴포넌트 간에 `{...props}`로 전파되는 값의 형태.
 * 공개 `InspectaProps`에 트리 순회 중에만 존재하는 내부 필드를 더한 것이다.
 */
export interface TreeNodeProps extends Omit<InspectaAppearanceProps, 'name'> {
  src: unknown;
  name: string | number | null | false;
  namespace: NamespacePath;
  depth: number;
  inspectaId: string;
  type?: 'array' | 'object';
  parent_type?: NodeType;
  jsvRoot?: boolean;
  index_offset?: number;
}

/** 객체/배열의 한 키-값 항목을 나타낸다 (구 JsonVariable 클래스에 대응). */
export interface JsonVariableInfo {
  name: string | number;
  value: unknown;
  type: string;
}

/** 값 수정/삭제 요청 페이로드 (구 flux 액션 VARIABLE_UPDATED/VARIABLE_REMOVED/VARIABLE_ADDED에 대응). */
export interface EditRequestPayload {
  name: string | number | null;
  namespace: NamespacePath;
  existingValue: unknown;
  newValue?: unknown;
  variableRemoved: boolean;
}
