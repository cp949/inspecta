import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  useChangeTransaction,
  type AcceptedChangeTransaction,
  type ChangeTransactionSubmitOptions,
  type ChangeTransactionState,
} from '../changeTransactions/useChangeTransaction.js';
import type { CopyConfiguration, InspectaProps, SelectionEvent } from '../types.js';
import type { ChangeProposal, ResolvedNode, ValueSnapshot } from '../valueAdapters/internalTypes.js';
import type { ValueAdapter } from '../valueAdapters/types.js';
import { NodeAttributesProvider } from './nodeAttributes.js';

const DEFAULT_COPY_CONFIGURATION: Readonly<CopyConfiguration> = Object.freeze({});

/**
 * JsonViewer.tsx의 동일 패턴 참고: `useLayoutEffect`는 서버(SSR, `renderToString`)에서
 * `useEffect`로 대체한다 — 서버에는 layout 단계가 없어 effect가 실행되지 않는 결과는
 * 같고, hydration mismatch 위험도 없다(렌더 출력이 아니라 effect 실행 시점만 바뀐다).
 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface DocumentActionsApi {
  readonly canChange: boolean;
  readonly mutationPending: boolean;
  readonly transaction: ChangeTransactionState;
  readonly acceptedTransactionRef: Readonly<{ current: AcceptedChangeTransaction | undefined }>;
  readonly subscribeTransaction: (
    listener: (state: ChangeTransactionState) => void,
  ) => () => void;
  readonly canSelect: boolean;
  readonly copy: false | CopyConfiguration;
  readonly defaultValue: InspectaProps['defaultValue'];
  /**
   * 항상 가장 최근 committed `value`를 담는 안정적인 ref다(객체 identity는 mount 내내
   * 유지되고 `.current`만 layout effect에서 갱신된다). `DocumentNode`의 unregister
   * cleanup(`useEffect`, passive)처럼 자기 자신은 다시 렌더링되지 않은 채 같은 commit에서
   * unmount되는 stale closure도, "한 commit의 모든 layout effect는 그 commit의 모든
   * passive effect보다 먼저 실행된다"는 React의 보장 덕분에 이 ref를 통해 그 commit에서
   * 실제로 committed된 최신 root를 관찰할 수 있다.
   */
  readonly latestRootRef: Readonly<{ current: unknown }>;
  submit(proposal: ChangeProposal<unknown>, options?: ChangeTransactionSubmitOptions): void;
  cancelTransaction(generation: number): void;
  dismissTransaction(generation: number): void;
  select(node: ResolvedNode): void;
  flushDiagnostics(): void;
  observeFailureRevision(): void;
}

const DocumentActionsContext = createContext<DocumentActionsApi | null>(null);
const NO_TRANSACTION: ChangeTransactionState = Object.freeze({ status: 'idle' });
const NO_DOCUMENT_ACTIONS: DocumentActionsApi = Object.freeze({
  canChange: false,
  mutationPending: false,
  transaction: NO_TRANSACTION,
  acceptedTransactionRef: Object.freeze({ current: undefined }),
  subscribeTransaction: () => () => {},
  canSelect: false,
  copy: false,
  defaultValue: null,
  latestRootRef: Object.freeze({ current: undefined }),
  submit: () => {},
  cancelTransaction: () => {},
  dismissTransaction: () => {},
  select: () => {},
  flushDiagnostics: () => {},
  observeFailureRevision: () => {},
});

export interface JsonViewProvidersProps<Root> {
  readonly value: Root;
  readonly adaptersIdentity: readonly ValueAdapter[];
  readonly snapshot: ValueSnapshot<Root>;
  readonly copy: InspectaProps<Root>['copy'];
  readonly onChange: InspectaProps<Root>['onChange'];
  readonly onSelect: InspectaProps<Root>['onSelect'];
  readonly onAdapterDiagnostic: InspectaProps<Root>['onAdapterDiagnostic'];
  readonly validationMessage: string;
  readonly defaultValue: InspectaProps<Root>['defaultValue'];
  readonly onFailureRevisionChange: () => void;
  readonly children: ReactNode;
}

function createTransactionChannel() {
  const listeners = new Set<(state: ChangeTransactionState) => void>();
  return Object.freeze({
    publish(state: ChangeTransactionState): void {
      for (const listener of listeners) listener(state);
    },
    subscribe(listener: (state: ChangeTransactionState) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}

/** Snapshot proposal, public event, selection과 validation 상태를 한 context로 연결한다. */
export function JsonViewProviders<Root>({
  value,
  adaptersIdentity,
  snapshot,
  copy,
  onChange,
  onSelect,
  onAdapterDiagnostic,
  validationMessage,
  defaultValue,
  onFailureRevisionChange,
  children,
}: JsonViewProvidersProps<Root>) {
  const [transactionChannel] = useState(createTransactionChannel);
  const {
    state: transaction,
    mutationPending,
    acceptedTransactionRef,
    submit,
    cancel: cancelTransaction,
    dismiss: dismissTransaction,
  } = useChangeTransaction({
    value,
    adaptersIdentity,
    onChange,
    validationMessage,
    onStateChange: transactionChannel.publish,
  });
  // "latest ref" 패턴: ref object 자체는 mount 내내 안정적이고 `.current`만 갱신한다.
  const latestRootRef = useRef<unknown>(value);
  useIsomorphicLayoutEffect(() => {
    latestRootRef.current = value;
  }, [value]);
  const select = useCallback(
    (node: ResolvedNode) => {
      if (onSelect === undefined) {
        return;
      }
      // match 단계에서 fail-closed된 occurrence는 어떤 adapter도 선택하지 못한 값이므로,
      // 뒤의 redaction adapter가 감췄을 수 있는 raw를 노출하지 않는다.
      const raw: SelectionEvent['raw'] =
        node.documentKind === 'reference' ||
        node.documentKind === 'invalid' ||
        node.compiledAdapter?.exposeRaw === false ||
        node.adapterFailure?.phase === 'match'
          ? { available: false }
          : { available: true, value: node.value };
      // onAdapterDiagnostic과 동일한 observer 콜백 정책: 호스트 콜백 예외가 tree
      // 상호작용을 깨뜨리지 않도록 격리하고 console.error로만 드러낸다.
      try {
        onSelect({
          path: node.path,
          adapterId: node.adapterId ?? 'inspecta.opaque',
          presentation: node.presentation,
          raw,
        });
      } catch (cause) {
        console.error(cause);
      }
    },
    [onSelect],
  );

  const observeFailureRevision = useCallback(() => {
    onFailureRevisionChange();
  }, [onFailureRevisionChange]);

  const flushDiagnostics = useCallback(() => {
    for (const diagnostic of snapshot.drainDiagnostics()) {
      try {
        onAdapterDiagnostic?.(diagnostic);
      } catch (cause) {
        console.error(cause);
      }
    }
    observeFailureRevision();
  }, [onAdapterDiagnostic, observeFailureRevision, snapshot]);

  const api = useMemo<DocumentActionsApi>(
    () => ({
      canChange: onChange !== undefined,
      mutationPending,
      transaction,
      acceptedTransactionRef,
      subscribeTransaction: transactionChannel.subscribe,
      canSelect: onSelect !== undefined,
      copy: copy === false ? false : (copy ?? DEFAULT_COPY_CONFIGURATION),
      defaultValue,
      latestRootRef,
      submit,
      cancelTransaction,
      dismissTransaction,
      select,
      flushDiagnostics,
      observeFailureRevision,
    }),
    [
      cancelTransaction,
      copy,
      defaultValue,
      dismissTransaction,
      flushDiagnostics,
      latestRootRef,
      mutationPending,
      onChange,
      onSelect,
      observeFailureRevision,
      select,
      submit,
      transaction,
      acceptedTransactionRef,
      transactionChannel,
    ],
  );

  return (
    <NodeAttributesProvider
      snapshotId={snapshot.id}
      adapters={adaptersIdentity}
      canChange={onChange !== undefined}
    >
      <DocumentActionsContext.Provider value={api}>{children}</DocumentActionsContext.Provider>
    </NodeAttributesProvider>
  );
}

export function useDocumentActions(): DocumentActionsApi {
  const context = useContext(DocumentActionsContext);
  return context ?? NO_DOCUMENT_ACTIONS;
}
