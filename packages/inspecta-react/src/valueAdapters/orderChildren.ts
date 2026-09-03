import type { ResolvedChild } from './internalTypes.js';

/** 렌더와 검색이 공유하는 built-in object property 표시 순서다. */
export function orderResolvedChildren(
  children: readonly ResolvedChild[],
  sortKeys: boolean,
  collectionKind: string | null | undefined,
): readonly ResolvedChild[] {
  if (!sortKeys || collectionKind !== 'object') {
    return children;
  }
  return [...children].sort((left, right) =>
    left.segment.label < right.segment.label
      ? -1
      : left.segment.label > right.segment.label
        ? 1
        : 0,
  );
}
