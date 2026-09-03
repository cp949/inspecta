import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { NamespacePath } from '../internalTypes.js';
import { formatDocumentPathIdentity } from '../valueAdapters/documentPath.js';
import type { DocumentPath, ValueAdapter } from '../valueAdapters/types.js';
import {
  createLogicalInteractionState,
  type LogicalInteractionRecord,
  type LogicalInteractionState,
} from '../visibleTree/interactionState.js';

const DEFAULT_INTERACTION_SNAPSHOT = Symbol('node-attributes');
const DEFAULT_INTERACTION_ADAPTERS: readonly ValueAdapter[] = Object.freeze([]);
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// ---------------------------------------------------------------------------
// 노드별 영속 UI 속성 저장소 (구 ObjectAttributes의 namespace 스코프 get/set 대체)
// ---------------------------------------------------------------------------

export interface NodeAttributesApi {
  getNodeAttribute: <T>(namespace: NamespacePath, key: string, defaultValue: T) => T;
  setNodeAttribute: (namespace: NamespacePath, key: string, value: unknown) => void;
  getDocumentNodeAttribute: <T>(path: DocumentPath, key: string, defaultValue: T) => T;
  setDocumentNodeAttribute: (path: DocumentPath, key: string, value: unknown) => void;
  readonly interactionState: LogicalInteractionState;
  readonly interactionGeneration: {
    readonly snapshotId: symbol;
    readonly adapters: readonly ValueAdapter[];
    readonly canChange: boolean;
  };
}

/** Document Path의 identity만으로 UI 상태를 구분하는 안정적인 키다. */
export function formatDocumentPath(path: DocumentPath): string {
  return `document:${formatDocumentPathIdentity(path)}`;
}

/**
 * Inspecta 인스턴스당 한 번 생성되는 node attribute 저장소와 logical interaction
 * external store를 묶는다. 전자는 렌더를 유발하지 않고 후자는 구독자만 다시 렌더한다.
 */
function useNodeAttributesState(
  snapshotId: symbol,
  adapters: readonly ValueAdapter[],
  canChange: boolean,
): NodeAttributesApi {
  const storeRef = useRef<Map<string, Record<string, unknown>>>(new Map());
  const [interactionState] = useState(() =>
    createLogicalInteractionState(snapshotId, adapters, canChange),
  );
  const interactionGeneration = useMemo(
    () => ({ snapshotId, adapters, canChange }),
    [adapters, canChange, snapshotId],
  );

  const getNodeAttribute = useCallback(
    <T,>(namespace: NamespacePath, key: string, defaultValue: T): T => {
      const bucket = storeRef.current.get(namespace.join(','));
      if (!bucket || !(key in bucket)) {
        return defaultValue;
      }
      return bucket[key] as T;
    },
    [],
  );

  const setNodeAttribute = useCallback(
    (namespace: NamespacePath, key: string, value: unknown): void => {
      const namespaceKey = namespace.join(',');
      const bucket = storeRef.current.get(namespaceKey) ?? {};
      storeRef.current.set(namespaceKey, { ...bucket, [key]: value });
    },
    [],
  );

  const getDocumentNodeAttribute = useCallback(
    <T,>(path: DocumentPath, key: string, defaultValue: T): T => {
      const bucket = storeRef.current.get(formatDocumentPath(path));
      if (!bucket || !(key in bucket)) {
        return defaultValue;
      }
      return bucket[key] as T;
    },
    [],
  );

  const setDocumentNodeAttribute = useCallback(
    (path: DocumentPath, key: string, value: unknown): void => {
      const pathKey = formatDocumentPath(path);
      const bucket = storeRef.current.get(pathKey) ?? {};
      storeRef.current.set(pathKey, { ...bucket, [key]: value });
    },
    [],
  );

  return useMemo(
    () => ({
      getNodeAttribute,
      setNodeAttribute,
      getDocumentNodeAttribute,
      setDocumentNodeAttribute,
      interactionState,
      interactionGeneration,
    }),
    [
      getNodeAttribute,
      setNodeAttribute,
      getDocumentNodeAttribute,
      setDocumentNodeAttribute,
      interactionState,
      interactionGeneration,
    ],
  );
}

const NodeAttributesContext = createContext<NodeAttributesApi | null>(null);

/** 노드 속성 저장소와 render generation view를 트리에 공급한다. */
export function NodeAttributesProvider({
  snapshotId = DEFAULT_INTERACTION_SNAPSHOT,
  adapters = DEFAULT_INTERACTION_ADAPTERS,
  canChange = false,
  children,
}: {
  readonly snapshotId?: symbol;
  readonly adapters?: readonly ValueAdapter[];
  readonly canChange?: boolean;
  readonly children: ReactNode;
}) {
  const api = useNodeAttributesState(snapshotId, adapters, canChange);
  useIsomorphicLayoutEffect(() => {
    api.interactionState.replaceGeneration(snapshotId, adapters, canChange);
  }, [adapters, api.interactionState, canChange, snapshotId]);
  return (
    <NodeAttributesContext.Provider value={api}>
      {children}
    </NodeAttributesContext.Provider>
  );
}

/** 트리 내부 컴포넌트에서 노드 속성 저장소를 읽는다. Provider 밖에서 쓰면 예외를 던진다. */
export function useNodeAttributes(): NodeAttributesApi {
  const context = useContext(NodeAttributesContext);
  if (!context) {
    throw new Error(
      'useNodeAttributes can only be used inside an <Inspecta> tree.',
    );
  }
  return context;
}

export function useLogicalInteractionState(): LogicalInteractionState {
  return useNodeAttributes().interactionState;
}

export function useLogicalInteractionRecord(
  path: DocumentPath,
): LogicalInteractionRecord | undefined {
  const { interactionState: state, interactionGeneration: generation } = useNodeAttributes();
  const read = () =>
    state.matchesGeneration(
      generation.snapshotId,
      generation.adapters,
      generation.canChange,
    )
      ? state.read(path)
      : undefined;
  return useSyncExternalStore(
    state.subscribe,
    read,
    read,
  );
}
