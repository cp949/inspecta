import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react';
import {
  applyInsertProperty,
  applyValueReplacement,
  resolveEditFormat,
  submitArrayAppend,
} from '../changeTransactions/mutationActions.js';
import type {
  AcceptedChangeTransaction,
  ChangeTransactionState,
} from '../changeTransactions/useChangeTransaction.js';
import { useDocumentActions } from '../context/JsonViewProviders.js';
import {
  formatDocumentPath,
  useLogicalInteractionRecord,
  useLogicalInteractionState,
} from '../context/nodeAttributes.js';
import type { TreeInteractionModel } from '../interaction/treeInteractionModel.js';
import Theme from '../themes/getStyle.js';
import { builtInTypeLabelKey, resolveLabels, resolveMessage } from '../labels.js';
import type { InspectaAppearanceProps } from '../types.js';
import type { BuiltInScalarType } from '../valueAdapters/builtins.js';
import { copyValue } from '../valueAdapters/copy.js';
import {
  formatDocumentPathIdentity,
  sameDocumentPathSegmentIdentity,
} from '../valueAdapters/documentPath.js';
import {
  canEditValue,
  canProposeInsert,
  canProposeRemove,
  getBuiltInScalarType,
  proposeRemove,
} from '../valueAdapters/edit.js';
import type { ResolvedChild, ResolvedNode, ValueSnapshot } from '../valueAdapters/internalTypes.js';
import { orderResolvedChildren } from '../valueAdapters/orderChildren.js';
import { inspectSynchronousResult } from '../valueAdapters/syncResult.js';
import type {
  DocumentPath,
  DocumentPathSegment,
  ReferencePresentation,
  SemanticPresentation,
} from '../valueAdapters/types.js';
import type { ItemId, PinReason, ProjectedRow, TreeIntent } from '../visibleTree/types.js';
import CopyToClipboard from './CopyToClipboard.js';
import DocumentValueEditor, { DocumentValuePresentation } from './DocumentValueEditor.js';
import { Add, CheckCircle, Close, Edit, Pending, RemoveCircle, Select } from './icons.js';
import type { FocusRecovery } from './JsonViewer.js';
import { CollapsedIcon, ExpandedIcon } from './ToggleIcons.js';
import { focusRecoveredActiveItem, useTreeItemRegistration } from './useTreeItemRegistration.js';

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function isStrictDescendantPath(path: DocumentPath, ancestor: DocumentPath): boolean {
  return (
    path.length > ancestor.length &&
    ancestor.every((segment, index) => sameDocumentPathSegmentIdentity(segment, path[index]!))
  );
}

function isSameOrDescendantPath(path: DocumentPath, ancestor: DocumentPath): boolean {
  return (
    path.length >= ancestor.length &&
    ancestor.every((segment, index) => sameDocumentPathSegmentIdentity(segment, path[index]!))
  );
}

function transactionRetainsDescendants(
  transaction: ChangeTransactionState,
  ancestor: DocumentPath,
): boolean {
  return (
    transaction.status !== 'idle' &&
    (transaction.status === 'pending' ||
      transaction.origin === 'form' ||
      transaction.status === 'rejected' ||
      transaction.status === 'failed') &&
    isStrictDescendantPath(transaction.path, ancestor)
  );
}

function terminalErrorTargetsDescendants(
  transaction: ChangeTransactionState,
  ancestor: DocumentPath,
): boolean {
  return (
    (transaction.status === 'rejected' || transaction.status === 'failed') &&
    isStrictDescendantPath(transaction.path, ancestor)
  );
}

export interface DocumentNodeProps {
  readonly node: ResolvedNode;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly depth: number;
  readonly rootName: string | number | null | false;
  readonly isRoot: boolean;
  readonly appearance: InspectaAppearanceProps;
  /** rawId(model item identity의 rawId)로 실제 DOM 요소를 등록한다. */
  readonly registerNode: (rawId: string, element: HTMLElement | null) => void;
  readonly requestedExpansionPaths: ReadonlySet<string>;
  readonly requestedExpansionTargetKey: string | null;
  readonly navigateReference: (target: DocumentPath) => void;
  /** 형제 중 이 노드의 순서(그룹화 전 원래 순서, array-group으로 나뉘어도 안정적이다). */
  readonly siblingIndex: number;
  /** roving-focus가 사용하는 viewer 단위 tree interaction model 인스턴스 */
  readonly model: TreeInteractionModel;
  /** rawId(=formatDocumentPath 결과)로 실제 DOM 요소에 focus를 옮긴다. */
  readonly focusNode: (rawId: string) => void;
  /**
   * 이 함수는
   * `treeOwnsFocus`에서 개명): "지금 이 순간 실제로 DOM focus를 이 트리 쪽으로
   * 이동시켜도 되는가?"에만 답한다(JsonViewer.tsx가 focusin/focusout으로 실시간
   * 추적하는 소유권 상태 + 그 순간의 실제 focus 위치를 함께 본다). PIT-004 복구
   * 경로(`focusRecoveredActiveItem`)만 이 함수로 먼저 확인한 뒤에 실제 focus를
   * 옮긴다 — 키보드 이동(`focusNode`의 다른 호출부)에는 적용하지 않는다(그 문서 참고).
   * 트리 안 다른 곳(예: toggle 버튼)에 이미 진짜
   * focus가 있으면 `false`를 반환한다 — "소유권을 잃었다"는 뜻이 아니라 "지금은
   * 그 focus를 빼앗지 마라"는 뜻이다(12차의 `treeOwnsFocus`는 이 경우도 `true`를
   * 반환해 정당한 focus를 강제로 빼앗았다 — 13차 재검토 Important, JsonViewer.tsx의
   * 함수 docstring 참고).
   */
  readonly focusRecovery: FocusRecovery;
  /** type-ahead 문자가 입력될 때마다 호출 — buffer 리셋 debounce 타이머를 소유자(JsonViewer)가 재시작한다. */
  readonly onTypeAheadInput: () => void;
  /**
   * model에 등록할 때 쓸 parent identity를 명시적으로 지정한다. 생략(undefined)하면
   * 실제 JSON 부모 경로(`node.path.slice(0, -1)`, isRoot면 null)를 그대로 쓴다.
   * array-group처럼 실제 JSON 부모가 아닌 다른 parent
   * 아래 등록돼야 하는 경우에만 `DocumentArrayGroup`이 이 값을 전달한다.
   */
  readonly parentItemId?: ItemId | null;
}

interface NodeStateInputs {
  readonly value: unknown;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly canChange: boolean;
  readonly collapsed: InspectaAppearanceProps['collapsed'];
  readonly shouldCollapse: InspectaAppearanceProps['shouldCollapse'];
  readonly documentKind: ResolvedNode['documentKind'];
}

interface RendererErrorBoundaryProps {
  readonly onError: (cause: unknown) => void;
  readonly children: ReactNode;
}

interface RendererErrorBoundaryState {
  readonly failed: boolean;
}

interface TransactionStatusProps {
  readonly theme: InspectaAppearanceProps['theme'];
  readonly children: ReactNode;
}

function TransactionStatus({ theme, children }: TransactionStatusProps) {
  return (
    <span
      className="document-transaction-status"
      role="status"
      aria-live="polite"
      {...Theme(theme, 'transaction-status')}
    >
      {children}
    </span>
  );
}

type TransactionKind = 'replace' | 'insert' | 'remove';
type TerminalTransactionStatus = 'rejected' | 'failed';

/** 상태 union을 화면에 표시할 terminal 상태로 좁힌다. */
export function toTerminalTransactionStatus(
  status: ChangeTransactionState['status'],
): TerminalTransactionStatus {
  return status === 'failed' ? 'failed' : 'rejected';
}

interface TransactionErrorProps {
  readonly theme: InspectaAppearanceProps['theme'];
  readonly kind: TransactionKind;
  readonly status: TerminalTransactionStatus;
  readonly message: string | undefined;
  readonly dismissLabel: string;
  readonly onDismiss: () => void;
  readonly labels: ReturnType<typeof resolveLabels>;
}

function TransactionError({
  theme,
  kind,
  status,
  message,
  dismissLabel,
  onDismiss,
  labels,
}: TransactionErrorProps) {
  return (
    <span
      className="document-transaction-error"
      role="alert"
      {...Theme(theme, 'transaction-error')}
    >
      <span {...Theme(theme, 'transaction-error-label')}>
        {labels.transactionError(kind, status)}:{' '}
        {message === undefined ? '' : resolveMessage(message, labels)}
      </span>
      <button
        type="button"
        aria-label={dismissLabel}
        title={labels.dismissChangeError}
        onClick={onDismiss}
        {...Theme(theme, 'transaction-error-dismiss')}
      >
        <Close />
      </button>
    </span>
  );
}

function typeLabelFor(
  node: ResolvedNode,
  semantic: SemanticPresentation,
  labels: ReturnType<typeof resolveLabels>,
): string {
  const isBuiltIn =
    node.isBuiltIn === true || node.compiledAdapter?.id.startsWith('inspecta.') === true;
  if (!isBuiltIn) return semantic.typeLabel;
  return labels.typeLabels[builtInTypeLabelKey(semantic.kind)] ?? semantic.typeLabel;
}

class RendererErrorBoundary extends Component<
  RendererErrorBoundaryProps,
  RendererErrorBoundaryState
> {
  state: RendererErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): RendererErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function getSegmentLabel(segment: DocumentPathSegment | undefined): string {
  if (segment === undefined) {
    return '';
  }
  return segment.label;
}

function getNodeLabel(
  node: ResolvedNode,
  rootName: DocumentNodeProps['rootName'],
  isRoot: boolean,
) {
  if (isRoot) {
    return rootName === false || rootName === null ? '' : String(rootName);
  }
  return getSegmentLabel(node.path[node.path.length - 1]);
}

function getDisplayLabel(
  node: ResolvedNode,
  rootName: DocumentNodeProps['rootName'],
  isRoot: boolean,
  appearance: InspectaAppearanceProps,
): string {
  const label = getNodeLabel(node, rootName, isRoot);
  const segment = node.path[node.path.length - 1];
  if (segment?.kind === 'index' && appearance.displayArrayKey === false) {
    return '';
  }
  if (segment?.kind === 'property' && appearance.quotesOnKeys !== false) {
    return JSON.stringify(label);
  }
  return label;
}

/**
 * `JsonViewer.tsx`의 reference 이동 로직과 공유하는 판별 함수다.
 */
export function isReference(node: ResolvedNode): node is ResolvedNode & {
  readonly presentation: ReferencePresentation;
} {
  return node.documentKind === 'reference';
}

function legacyNamespace(
  path: DocumentPath,
  rootName: DocumentNodeProps['rootName'],
): Array<string | null> {
  return [
    rootName === false || rootName === null ? null : String(rootName),
    ...path.map(getSegmentLabel),
  ];
}

function computeExpanded(
  node: ResolvedNode,
  depth: number,
  appearance: InspectaAppearanceProps,
  rootName: DocumentNodeProps['rootName'],
): boolean {
  if (node.documentKind !== 'collection') {
    return false;
  }
  if (appearance.collapsed === true) {
    return false;
  }
  if (typeof appearance.collapsed === 'number' && appearance.collapsed <= depth) {
    return false;
  }
  if (appearance.shouldCollapse) {
    const value = node.value;
    if (value !== null && typeof value === 'object') {
      try {
        let type: 'array' | 'object' =
          node.compiledAdapter?.builtIn?.collection === 'array' ? 'array' : 'object';
        if (node.compiledAdapter?.builtIn === undefined) {
          try {
            type = Array.isArray(value) ? 'array' : 'object';
          } catch {
            // Revoked Proxy는 기존 object fallback으로 callback 경로를 유지한다.
            type = 'object';
          }
        }
        return (
          appearance.shouldCollapse({
            name: getNodeLabel(node, rootName, node.path.length === 0) || null,
            src: value,
            type,
            namespace: legacyNamespace(node.path, rootName),
          }) === false
        );
      } catch {
        return true;
      }
    }
  }
  return true;
}

/** {@link handleTreeItemKeyDown}에 넘기는 문맥. document treeitem과 array-group treeitem이 공유한다. */
interface TreeItemKeyDownContext {
  readonly model: TreeInteractionModel;
  readonly itemId: ItemId;
  readonly focusNode: (rawId: string) => void;
  readonly onTypeAheadInput: () => void;
  /** 이 item이 collection/array-group처럼 펼침·접힘을 지원하는지. */
  readonly isExpandable: boolean;
  /** 현재 펼침 상태(isExpandable이 false면 무시된다). */
  readonly expanded: boolean;
  /** 펼침 상태를 명시적으로 바꾼다(Right/Left/Enter가 호출) — 사용자 액션이므로 explicit로 기록된다. */
  readonly setExpanded: (next: boolean) => void;
  /**
   * reference node에서 Enter를 눌렀을 때 호출할 이동 함수.
   * reference가 아니면 undefined — array-group과 non-reference document treeitem은
   * 전달하지 않는다.
   */
  readonly navigateToReference?: () => void;
  /**
   * scalar Enter와 selectable node Space가 호출하는
   * activation(`actions.select(node)`). `actions.canSelect`가 false면 undefined —
   * activation 대상 자체가 없다는 뜻이므로 이 key는 아무 것도 하지 않는다.
   */
  readonly activate?: () => void;
  /**
   * F2가 action toolbar의 첫 사용 가능 버튼으로 focus를 옮긴다.
   * 실제로 focus를 옮겼으면 true, 옮길 대상이 없으면(toolbar 자체가 없거나 렌더된
   * 버튼이 하나도 없으면) false를 반환한다 — 반환값에 따라 preventDefault 여부가 갈린다.
   * array-group처럼 toolbar가 없는 treeitem은 전달하지 않는다.
   */
  readonly focusFirstAction?: () => boolean;
}

/**
 * WAI-ARIA treeview 키보드 패턴을
 * Right/Left/collection Enter는 작업 A, scalar/reference Enter·Space activation·F2는 작업 B)을
 * document treeitem과 array-group treeitem이 동일하게 따르도록 공유하는 핸들러다.
 *
 * - ArrowRight: 접혀 있으면 펼친다. 펼쳐져 있으면 첫 자식으로 이동한다.
 * - ArrowLeft: 펼쳐져 있으면 접는다. 접혀 있거나(leaf 포함) 자식이 없으면 부모로 이동한다.
 * - Enter: collection/array-group이면 펼침을 트리거한다(이미 펼쳐져 있어도 그대로 펼친 채 유지 —
 *   접지는 않는다). collection이 아니면 reference는 target으로 이동하고(activation이 아니다),
 *   그 외(scalar/opaque 등)는 activation(`actions.select`)을 정확히 한 번 호출한다 — 이동/
 *   navigate/activate는 상호 배타적인 분기라 한 keydown에서 둘 이상 실행될 수 없다.
 * - Space: kind와 무관하게 activation을 정확히 한 번 호출한다(canSelect가 없으면 아무 것도 하지
 *   않는다) — 이동 key(Up/Down/Home/End/type-ahead)는 어떤 경우에도 activation을 호출하지 않는다.
 * - F2: action toolbar의 첫 사용 가능 버튼으로 focus를 옮긴다(toolbar/버튼이 없으면 아무 것도 하지 않는다).
 */
function handleTreeItemKeyDown(
  event: ReactKeyboardEvent<HTMLElement>,
  ctx: TreeItemKeyDownContext,
): void {
  if (event.target !== event.currentTarget) return; // 자식 button/textarea/input에서 버블링된 이벤트는 무시
  const {
    model,
    itemId,
    focusNode,
    onTypeAheadInput,
    isExpandable,
    expanded,
    setExpanded,
    navigateToReference,
    activate,
    focusFirstAction,
  } = ctx;
  switch (event.key) {
    case 'ArrowDown': {
      const next = model.moveDown();
      if (next !== null) {
        event.preventDefault();
        focusNode(next.rawId);
      }
      return;
    }
    case 'ArrowUp': {
      const next = model.moveUp();
      if (next !== null) {
        event.preventDefault();
        focusNode(next.rawId);
      }
      return;
    }
    case 'Home': {
      const next = model.moveHome();
      if (next !== null) {
        event.preventDefault();
        focusNode(next.rawId);
      }
      return;
    }
    case 'End': {
      const next = model.moveEnd();
      if (next !== null) {
        event.preventDefault();
        focusNode(next.rawId);
      }
      return;
    }
    case 'ArrowRight': {
      if (!isExpandable) return;
      if (!expanded) {
        setExpanded(true);
        event.preventDefault();
        return;
      }
      const firstChild = model.getFirstChild(itemId);
      if (firstChild !== null) {
        event.preventDefault();
        model.setActiveItem(firstChild);
        focusNode(firstChild.rawId);
      }
      return;
    }
    case 'ArrowLeft': {
      if (isExpandable && expanded) {
        setExpanded(false);
        event.preventDefault();
        return;
      }
      const parent = model.getParent(itemId);
      if (parent !== null) {
        event.preventDefault();
        model.setActiveItem(parent);
        focusNode(parent.rawId);
      }
      return;
    }
    case 'Enter': {
      if (isExpandable) {
        setExpanded(true);
        event.preventDefault();
        return;
      }
      // reference는 activation이 아니라 target으로 이동한다.
      if (navigateToReference) {
        navigateToReference();
        event.preventDefault();
        return;
      }
      // scalar/opaque 등 나머지는 activation(선택 가능한 경우에만).
      if (activate) {
        activate();
        event.preventDefault();
      }
      return;
    }
    case ' ': {
      // Space는 kind와 무관하게 activation 전용이다(펼침/이동을 절대 트리거하지 않는다).
      if (activate) {
        activate();
        event.preventDefault();
      }
      return;
    }
    case 'F2': {
      if (focusFirstAction && focusFirstAction()) {
        event.preventDefault();
      }
      return;
    }
    default: {
      // Ctrl/Cmd/Alt 모디파이어 조합(예: Ctrl+C, Ctrl+A)은 네이티브 단축키이므로
      // type-ahead 후보로 취급하지 않는다. Space(' ')는 위 별도 case에서 이미 activation
      // 전용으로 처리되어 여기 도달하지 않는다(switch가 먼저 소비한다).
      // 처리한 키에서만 기본 동작을 막아 Tab 진입 경로를 보존한다.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const next = model.typeAhead(event.key);
        onTypeAheadInput();
        if (next !== null) {
          event.preventDefault();
          focusNode(next.rawId);
        }
      }
    }
  }
}

/** legacy/virtual F2가 공유하는 실제 사용 가능 action 순서다. */
export function getEnabledActionButtons(
  container: HTMLElement | null,
): readonly HTMLButtonElement[] {
  return Array.from(container?.querySelectorAll<HTMLButtonElement>('button') ?? []).filter(
    (button) => !button.disabled,
  );
}

/** legacy/virtual action toolbar가 공유하는 roving keyboard 계약이다. */
function handleActionToolbarKeyDown(
  event: ReactKeyboardEvent<HTMLSpanElement>,
  owner: HTMLElement | null,
): void {
  const buttons = getEnabledActionButtons(event.currentTarget);
  if (buttons.length === 0) return;
  const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const base = currentIndex === -1 ? 0 : currentIndex;
  switch (event.key) {
    case 'ArrowRight':
      event.preventDefault();
      event.stopPropagation();
      buttons[(base + 1) % buttons.length]!.focus();
      return;
    case 'ArrowLeft':
      event.preventDefault();
      event.stopPropagation();
      buttons[(base - 1 + buttons.length) % buttons.length]!.focus();
      return;
    case 'Home':
      event.preventDefault();
      event.stopPropagation();
      buttons[0]!.focus();
      return;
    case 'End':
      event.preventDefault();
      event.stopPropagation();
      buttons[buttons.length - 1]!.focus();
      return;
    case 'Escape':
      event.preventDefault();
      event.stopPropagation();
      owner?.focus();
      return;
    default:
      return;
  }
}

interface DocumentSemanticRowProps {
  readonly node: ResolvedNode;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly appearance: InspectaAppearanceProps;
  readonly accessibleName: string;
  readonly actionLabel: string;
  readonly displayLabel: string;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly navigateReference: (target: DocumentPath) => void;
  readonly semantic: SemanticPresentation | undefined;
  readonly renderer: NonNullable<ResolvedNode['compiledAdapter']>['renderer'] | undefined;
  readonly customValue: ReactNode;
  readonly delimiters: readonly [string, string] | undefined;
  readonly collectionSizeSummary: string | undefined;
  readonly showExpandedCloseInline?: boolean;
  readonly editMode: boolean;
  readonly editInput: string;
  readonly setEditInput: (value: string) => void;
  readonly editTextareaRef: Ref<HTMLInputElement | HTMLTextAreaElement>;
  readonly editCurrentType: BuiltInScalarType | null;
  readonly editSelectedType: BuiltInScalarType | null;
  readonly setEditSelectedType: (type: BuiltInScalarType) => void;
  readonly editMultiline: boolean;
  readonly setEditMultiline: (multiline: boolean) => void;
  readonly formPending: boolean;
  readonly applyEdit: () => void;
  readonly cancelEdit: () => void;
  readonly editError: string | null;
  readonly formError: string | null | undefined;
  readonly formErrorStatus: 'rejected' | 'failed';
  readonly formOriginVisible: boolean;
  readonly dismissFormError: () => void;
  readonly actionsRef: Ref<HTMLSpanElement>;
  readonly handleActionsKeyDown?: (event: ReactKeyboardEvent<HTMLSpanElement>) => void;
  readonly editable: boolean;
  readonly beginEdit: () => void;
  readonly removable: boolean;
  readonly remove: () => void;
  readonly insertable: boolean;
  readonly insert: () => void;
  /** 호출자(DocumentNode/ProjectedDocumentRow)가 이미 계산한 labels — 여기서 다시 resolveLabels를 호출하지 않는다. */
  readonly labels: ReturnType<typeof resolveLabels>;
}

/** legacy/virtual row가 공유하는 semantic value와 action DOM이다. */
function DocumentSemanticRow({
  node,
  snapshot,
  appearance,
  accessibleName,
  actionLabel,
  displayLabel,
  expanded,
  toggle,
  navigateReference,
  semantic,
  renderer,
  customValue,
  delimiters,
  collectionSizeSummary,
  showExpandedCloseInline = false,
  editMode,
  editInput,
  setEditInput,
  editTextareaRef,
  editCurrentType,
  editSelectedType,
  setEditSelectedType,
  editMultiline,
  setEditMultiline,
  formPending,
  applyEdit,
  cancelEdit,
  editError,
  formError,
  formErrorStatus,
  formOriginVisible,
  dismissFormError,
  actionsRef,
  handleActionsKeyDown,
  editable,
  beginEdit,
  removable,
  remove,
  insertable,
  insert,
  labels,
}: DocumentSemanticRowProps) {
  const actions = useDocumentActions();
  const currentKind = node.documentKind;
  return (
    <>
      <div className="document-node-row" data-inspecta-row>
        <span className="document-node-disclosure" data-inspecta-area="disclosure">
          {currentKind === 'collection' ? (
            <button
              type="button"
              className="document-node-toggle inspecta-hit-area"
              tabIndex={-1}
              aria-label={
                expanded ? labels.collapse(accessibleName) : labels.expand(accessibleName)
              }
              onClick={toggle}
            >
              {expanded ? (
                <ExpandedIcon theme={appearance.theme} iconStyle={appearance.iconStyle} />
              ) : (
                <CollapsedIcon theme={appearance.theme} iconStyle={appearance.iconStyle} />
              )}
            </button>
          ) : null}
        </span>
        <span className="document-node-label-area" data-inspecta-area="label">
          {displayLabel ? (
            <span className="document-node-label" {...Theme(appearance.theme, 'object-name')}>
              {displayLabel}
              <span {...Theme(appearance.theme, 'colon')}>:</span>
            </span>
          ) : null}
        </span>
        <span className="document-node-value-area" data-inspecta-area="value">
          {isReference(node) ? (
            <button
              type="button"
              className="document-reference"
              tabIndex={-1}
              onClick={() => navigateReference(node.presentation.target)}
            >
              {node.presentation.summary}
            </button>
          ) : currentKind === 'collection' ? (
            <span className="document-collection-summary">
              {appearance.displayDataTypes === false ? null : (
                <span className="data-type-label" {...Theme(appearance.theme, 'data-type-label')}>
                  {typeLabelFor(node, semantic!, labels)}
                </span>
              )}
              <span>{delimiters?.[0] ?? '{'} </span>
              {renderer === undefined ? (
                appearance.displayObjectSize === false ? null : (
                  <span className="object-size">{collectionSizeSummary}</span>
                )
              ) : (
                customValue
              )}
              {!expanded || showExpandedCloseInline ? (
                <span className="document-collection-close-inline"> {delimiters?.[1] ?? '}'}</span>
              ) : null}
            </span>
          ) : editMode ? null : (
            <DocumentValuePresentation
              presentation={semantic!}
              typeLabel={typeLabelFor(node, semantic!, labels)}
              theme={appearance.theme}
              displayDataTypes={appearance.displayDataTypes ?? true}
              collapseStringsAfterLength={appearance.collapseStringsAfterLength}
              hasValueSlot={renderer !== undefined}
              valueSlot={customValue}
              onSelect={actions.canSelect ? () => actions.select(node) : undefined}
            />
          )}
        </span>
        <span className="document-node-metadata" data-inspecta-area="metadata" />
        <span
          className="document-node-actions"
          data-inspecta-area="actions"
          ref={actionsRef}
          onKeyDown={handleActionsKeyDown}
        >
          {actions.copy === false ? null : (
            <CopyToClipboard
              label={actionLabel}
              theme={appearance.theme}
              defaultFormat={actions.copy.defaultFormat ?? 'strict-json'}
              allowAlternateFormat={actions.copy.allowAlternateFormat ?? false}
              tabIndex={-1}
              requestCopy={(format) => {
                const result = copyValue(snapshot, node.path, format, {
                  includeExpandedDetails:
                    actions.copy === false ? false : actions.copy.includeExpandedDetails,
                });
                actions.flushDiagnostics();
                return result;
              }}
              onCopy={actions.copy.onCopy}
              labels={labels}
            />
          )}
          {editable && !editMode ? (
            <button
              type="button"
              className="inspecta-action-button inspecta-hit-area"
              tabIndex={-1}
              aria-label={labels.edit(actionLabel)}
              data-inspecta-icon="edit"
              onClick={beginEdit}
              disabled={actions.mutationPending}
            >
              <Edit />
            </button>
          ) : null}
          {removable ? (
            <button
              type="button"
              className="inspecta-action-button inspecta-hit-area"
              tabIndex={-1}
              aria-label={labels.delete(actionLabel)}
              data-inspecta-icon="remove"
              onClick={remove}
              disabled={actions.mutationPending}
            >
              <RemoveCircle />
            </button>
          ) : null}
          {insertable ? (
            <button
              type="button"
              className="inspecta-action-button inspecta-hit-area"
              tabIndex={-1}
              aria-label={labels.addItem(actionLabel)}
              data-inspecta-icon="add"
              onClick={insert}
              disabled={actions.mutationPending}
            >
              <Add />
            </button>
          ) : null}
          {actions.canSelect ? (
            <button
              type="button"
              className="inspecta-action-button inspecta-hit-area"
              tabIndex={-1}
              aria-label={labels.select(actionLabel)}
              data-inspecta-icon="select"
              onClick={() => actions.select(node)}
            >
              <Select />
            </button>
          ) : null}
        </span>
      </div>
      {editMode ? (
        <div className="document-edit-sub-row" data-inspecta-area="editor">
          <span className="document-edit-form">
            <DocumentValueEditor
              ref={editTextareaRef}
              node={node}
              draft={editInput}
              error={editError}
              pending={formPending}
              currentType={editCurrentType}
              selectedType={editSelectedType}
              multiline={editMultiline}
              onDraftChange={setEditInput}
              onSelectedTypeChange={setEditSelectedType}
              onMultilineChange={setEditMultiline}
              onSubmit={applyEdit}
              onCancel={cancelEdit}
              labels={labels}
            />
            {formPending ? (
              <TransactionStatus theme={appearance.theme}>{labels.savingEdit}</TransactionStatus>
            ) : null}
            {formError === null || !formOriginVisible ? null : (
              <TransactionError
                theme={appearance.theme}
                kind="replace"
                status={formErrorStatus}
                message={formError}
                dismissLabel={labels.dismissEditError}
                onDismiss={dismissFormError}
                labels={labels}
              />
            )}
          </span>
        </div>
      ) : null}
    </>
  );
}

/** Snapshot의 한 occurrence를 semantic tree item으로 렌더링한다. */
export default function DocumentNode({
  node,
  snapshot,
  depth,
  rootName,
  isRoot,
  appearance,
  registerNode,
  requestedExpansionPaths,
  requestedExpansionTargetKey,
  navigateReference,
  siblingIndex,
  model,
  focusNode,
  focusRecovery,
  onTypeAheadInput,
  parentItemId,
}: DocumentNodeProps) {
  const actions = useDocumentActions();
  const labels = useMemo(() => resolveLabels(appearance.labels), [appearance.labels]);
  const dismissTransaction = actions.dismissTransaction;
  const isCollection = node.documentKind === 'collection';
  /**
   * `node.path`는 `snapshot.resolve`/`children()`가
   * 매 렌더 새로 계산해 돌려주는 배열이라(같은 논리적 경로라도) 참조가 매 렌더 바뀐다.
   * 이전에는 `useMemo`의 dep이 `node.path`(배열, 참조 비교) 자체였기 때문에 `itemId`
   * 객체가 실제로 아무것도 바뀌지 않은 렌더에서도 매번 새로 생성됐고, 그 결과 아래
   * model 등록 effect(dep에 `itemId` 포함)가 "진짜 unmount가 아닌데도" 매 렌더
   * cleanup+재-setup을 반복했다 — `unregister`가 activeNode를 조상으로 옮긴 뒤
   * `register`는 activeNode가 null일 때만 복구하므로, 이 조합이 다른 어떤 폼도 열려있지
   * 않은 무관한 리렌더에서조차 active item을 조용히 다른 노드로 새게 만드는 pre-existing
   * 결함이었다(회귀 테스트로 고정: "무관한 value 교체 리렌더는 active item을 유지한다").
   * dep을 문자열(`formatDocumentPath`의 결과, 값 비교)로 바꿔 같은 논리적 경로면 `itemId`
   * 객체 참조 자체를 안정적으로 유지한다.
   */
  const itemRawId = formatDocumentPath(node.path);
  const itemId = useMemo<ItemId>(() => ({ kind: 'document', rawId: itemRawId }), [itemRawId]);
  // collection expansion의 유일한 source는 interaction model이다.
  // 이 item에 대해 model이 한 번도 펼침 값을 가져본 적 없으면(최초 mount, 또는 이전
  // mount에서 한 번도 명시적으로 펼쳐진 적 없는 새 identity) 딱 한 번만 기본값을 심는다
  // — useState의 lazy initializer는 "이 컴포넌트 인스턴스당 한 번"만 실행되므로,
  // model이 soft-delete로 유지하는 기존 값이 있으면 정확히 그 값을 보존하고(경로별
  // 수동 확장이 remount 후에도 유지되는 이유), 없으면 computeExpanded 기본값을 explicit
  // 기록 없이(재계산으로 언제든 덮어쓸 수 있게) 심는다.
  useState(() => {
    if (model.getExpanded(itemId) === undefined) {
      const initial =
        model.getExplicitExpansion(itemId) ?? computeExpanded(node, depth, appearance, rootName);
      model.setExpanded(itemId, initial, { explicit: false });
    }
    return null;
  });
  const expanded = useSyncExternalStore(
    (onStoreChange) => model.subscribeExpansion(itemId, onStoreChange),
    () => model.getExpanded(itemId) ?? false,
    // getServerSnapshot: model은 DOM/React를 모르는 순수 상태 머신이라(treeInteractionModel.ts
    // 상단 주석 참고) getExpanded도 내부 Map을 읽을 뿐 브라우저 전용 API를 쓰지 않는다 — 서버와
    // 클라이언트에서 동일한 스냅샷 함수를 그대로 재사용해도 안전하다. Next.js 등에서 "use client"
    // 컴포넌트도 정적 프리렌더 단계에서 서버 렌더를 거치므로, 이 인자가 없으면 "Missing
    // getServerSnapshot" 에러로 빌드가 하드 실패한다(review gate report 재현).
    () => model.getExpanded(itemId) ?? false,
  );
  const [previousNodeStateInputs, setPreviousNodeStateInputs] = useState<NodeStateInputs>({
    value: node.value,
    snapshot,
    canChange: actions.canChange,
    collapsed: appearance.collapsed,
    shouldCollapse: appearance.shouldCollapse,
    documentKind: node.documentKind,
  });
  const committedExpansionInputsRef = useRef({
    value: node.value,
    collapsed: appearance.collapsed,
    shouldCollapse: appearance.shouldCollapse,
    documentKind: node.documentKind,
  });
  const itemRef = useRef<HTMLDivElement>(null);
  const childrenGroupRef = useRef<HTMLDivElement>(null);
  /** action toolbar(`document-node-actions`) 컨테이너. F2/toolbar
   * 내부 Left/Right/Home/End/Escape 이동이 여기서 렌더된 button들을 DOM 순서로 찾는다. */
  const actionsRef = useRef<HTMLSpanElement>(null);
  /** editMode/addMode가 켜지면 이 ref들로 실제 DOM focus를 옮긴다. */
  const editTextareaRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const addKeyInputRef = useRef<HTMLInputElement>(null);
  const immediateCancelButtonRef = useRef<HTMLButtonElement>(null);
  const immediateCancelFocusGenerationRef = useRef<number | null>(null);
  const [immediateCancelFocusGeneration, setImmediateCancelFocusGeneration] = useState<
    number | null
  >(null);
  /**
   * `remove()`가 이 인스턴스 자신을 대상으로 눌렸는지 표시한다 —
   * unregister는 삭제뿐 아니라 collapse(자식 unmount)와 snapshot 교체로도 일어나므로,
   * "영구 삭제"만 가려내 `pruneUnregistered`를 호출하기 위한 신호다(8절 참고).
   * transaction-only rerender에서는 matching remove가 pending인 동안만 유지하고,
   * terminal 결과·snapshot/capability 교체에서는 버린다.
   */
  const explicitlyRemoved = useRef<{
    readonly snapshot: ValueSnapshot<unknown>;
    readonly canChange: boolean;
    /** accepted outcome을 한 번 관찰한 marker만 later controlled echo까지 유지한다. */
    readonly accepted: boolean;
    /**
     * `proposeRemove`가 계산한 기대 `nextRoot`. supersession이 이
     * origin을 marker-reset effect보다 먼저(같은 commit에서) unmount시키면, cleanup은
     * 이 marker만으로 "영구 삭제"를 판정할 수 없다 — `actions.latestRootRef.current`와
     * 대조해 실제로 이 remove가 accepted된 결과인지 확인한다(8절 참고).
     */
    readonly expectedNextRoot: unknown;
  } | null>(null);
  /**
   * remove proposal에만 묶인 one-shot lifecycle request다. pending echo가 origin을 먼저
   * unmount해도 transaction record의 accepted callback이 이 unregister signal과 만난
   * 뒤에만 prune한다. reject/cancel/supersede에는 accepted callback 자체가 없다.
   */
  const explicitlyRemovedPrune = useRef<{
    markUnregistered(): void;
  } | null>(null);
  /**
   * snapshot/value 교체로 열려 있던 edit/add 폼이 강제로 취소되면(아래
   * 렌더-phase 취소 블록) 이 값을 증가시켜, commit 이후(effect)에 focus를 복구하도록
   * 신호를 보낸다 — 렌더 중에는 DOM 부수효과(focus 이동)를 직접 호출할 수 없으므로 ref
   * 대신 React가 렌더 중 호출을 지원하는 state setter를 쓴다(바로 아래
   * `previousNodeStateInputs`와 동일한 패턴). 0은 "아직 한 번도 강제 취소된 적 없음"이라
   * effect가 mount 시 스스로 focus를 훔치지 않게 하는 sentinel이다.
   */
  const [formCancelFocusToken, setFormCancelFocusToken] = useState(0);
  /** accepted form outcome을 render-time state reset으로 소비한 뒤 commit 후 focus/dismiss할 generation. */
  const [acceptedFormGeneration, setAcceptedFormGeneration] = useState<number | null>(null);
  /** expected nextRoot echo 때문에 보존한 form이 이후 supersede됐는지 generation 단위로 추적한다. */
  const [preservedEchoGeneration, setPreservedEchoGeneration] = useState<number | null>(null);
  const isActive = useSyncExternalStore(
    (onStoreChange) => model.subscribeItem(itemId, () => onStoreChange()),
    () => model.isActiveItem(itemId),
    // getServerSnapshot: isActiveItem도 내부 activeNode 참조만 비교하는 순수 함수라 서버에서
    // 동일하게 안전하다(바로 위 expanded의 getServerSnapshot 주석 참고).
    () => model.isActiveItem(itemId),
  );
  // type-ahead 매칭에 쓰이는 순수 세그먼트 라벨(표시용 displayLabel이 아니다) — 아래
  // model.register() effect와 이후 accessibleName 계산이 모두 이 값을 공유한다.
  const label = getNodeLabel(node, rootName, isRoot);
  // DOM ref 등록과 별개로 tree interaction
  // model에도 register/unregister한다. pruneUnregistered는 이 작업의 범위가 아니다(opt-in).
  // *** 반드시 DOM ref 등록 useEffect보다 먼저 선언해야 한다 *** — 같은 컴포넌트의 여러
  // useEffect는 선언 순서대로 커밋되므로, 이 순서가 바뀌면 JsonViewer의 registerNode가
  // (reference pendingFocus 등에서) model.setActiveItem을 호출하는 시점에 이 item이
  // 아직 model에 register되지 않은 상태라 setActiveItem이 조용히 실패한다.
  const selfDerivedParentRawId = isRoot ? null : formatDocumentPath(node.path.slice(0, -1));
  const effectiveParentItemId = useMemo<ItemId | null>(() => {
    if (parentItemId !== undefined) return parentItemId;
    return selfDerivedParentRawId === null
      ? null
      : { kind: 'document', rawId: selfDerivedParentRawId };
  }, [parentItemId, selfDerivedParentRawId]);
  // identity/field-sync effect 쌍과 그 이유(StrictMode 이중 mount에서의 tabIndex
  // desync, PIT-004 재발 이력)는 `useTreeItemRegistration`의 doc comment 참고.
  // `onUnregistered`는 remove
  // transaction의 accepted settlement lifecycle hook과 연결한다 —
  // pruneUnregistered는 이 unmount가 remove()로 인한 "영구 삭제"일 때만 호출해야
  // 하며, collapse나 snapshot 교체로 인한 unmount에서 호출하면 "사용자가 수동으로
  // 펼친/접은 상태가 나중에도 기억된다"는 기존 계약(regression.test.tsx)을
  // 깨뜨린다).
  useTreeItemRegistration(
    model,
    itemId,
    effectiveParentItemId,
    siblingIndex,
    label,
    focusNode,
    itemRef,
    focusRecovery,
    () => explicitlyRemovedPrune.current?.markUnregistered(),
  );
  const [editMode, setEditMode] = useState(false);
  const [editInput, setEditInput] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [editSelectedType, setEditSelectedType] = useState<BuiltInScalarType | null>(null);
  const [editMultiline, setEditMultiline] = useState(false);
  const [addMode, setAddMode] = useState(false);
  const [newKey, setNewKey] = useState('');
  const transactionPathKey = formatDocumentPathIdentity(node.path);
  const ownsTransaction =
    actions.transaction.status !== 'idle' && actions.transaction.pathKey === transactionPathKey;
  const formPending = ownsTransaction && actions.transaction.status === 'pending';
  const expectedControlledEcho =
    formPending && Object.is(snapshot.rootValue, actions.transaction.expectedNextRoot);
  const formError =
    ownsTransaction &&
    (actions.transaction.status === 'rejected' || actions.transaction.status === 'failed')
      ? actions.transaction.message
      : null;
  const formErrorStatus = toTerminalTransactionStatus(
    ownsTransaction ? actions.transaction.status : 'idle',
  );
  const acceptedFormTransaction =
    ownsTransaction && actions.transaction.status === 'accepted' ? actions.transaction : null;
  const formOriginVisible =
    (formError !== null || acceptedFormTransaction !== null || acceptedFormGeneration !== null) &&
    model.isItemVisible(itemId);
  // NaN 등 자기 자신과 !==인 값이 무한 재렌더를 만들지 않도록 identity 비교는 Object.is로 한다.
  const valueChanged = !Object.is(node.value, previousNodeStateInputs.value);
  const snapshotChanged = snapshot !== previousNodeStateInputs.snapshot;
  const changeCapabilityChanged = actions.canChange !== previousNodeStateInputs.canChange;
  const expansionInputChanged =
    valueChanged ||
    appearance.collapsed !== previousNodeStateInputs.collapsed ||
    appearance.shouldCollapse !== previousNodeStateInputs.shouldCollapse ||
    node.documentKind !== previousNodeStateInputs.documentKind;
  if (expansionInputChanged || snapshotChanged || changeCapabilityChanged) {
    const classificationChanged = node.documentKind !== previousNodeStateInputs.documentKind;
    setPreviousNodeStateInputs({
      value: node.value,
      snapshot,
      canChange: actions.canChange,
      collapsed: appearance.collapsed,
      shouldCollapse: appearance.shouldCollapse,
      documentKind: node.documentKind,
    });
    const formResetByExternalChange =
      (valueChanged || classificationChanged || snapshotChanged || changeCapabilityChanged) &&
      !expectedControlledEcho;
    if (expectedControlledEcho) {
      if (preservedEchoGeneration !== actions.transaction.generation) {
        setPreservedEchoGeneration(actions.transaction.generation);
      }
    } else if (preservedEchoGeneration !== null) {
      setPreservedEchoGeneration(null);
    }
    if (formResetByExternalChange) {
      // 열린 편집/추가 폼은 이전 snapshot/codec 입력이거나 더 이상 편집할 수 없는
      // occurrence의 것이므로 최신 상태를 거짓으로 만들지 않게 버린다.
      if (editMode || addMode) {
        // 렌더 중에는 focus를 직접 옮길 수 없으므로(부수효과), "닫아야
        // 할 폼이 실제로 열려 있었다"는 사실만 남기고 실제 focus 이동은 commit 이후
        // effect(위 formCancelFocusToken)에서 수행한다.
        setFormCancelFocusToken((token) => token + 1);
      }
      setEditMode(false);
      setEditError(null);
      setAddMode(false);
    }
  }
  // expected echo와 adapters/capability supersession이 같은 commit에 오면 첫 render에서는
  // echo를 보존하지만 transaction effect가 곧 generation을 idle로 폐기한다. 그 다음
  // render에서 이 marker를 소비해 stale form이 남지 않게 한다. rejected/failed는
  // draft 보존 계약이므로 marker만 지우고 form은 유지한다.
  if (preservedEchoGeneration !== null && actions.transaction.status !== 'pending') {
    setPreservedEchoGeneration(null);
    if (actions.transaction.status === 'idle' && (editMode || addMode)) {
      setFormCancelFocusToken((token) => token + 1);
      setEditMode(false);
      setEditError(null);
      setAddMode(false);
    }
  }
  // React의 render-time state reset 규칙으로 accepted outcome을 소비한다. effect에서
  // setState를 연쇄 호출하면 React가 cascading render 경고를 내므로, 현재 render가 이미
  // 알고 있는 terminal transaction으로 폼 상태를 다음 render에 맞춘다.
  // external snapshot/capability reset이 같은 render에 발생하면 그 reset이 authoritative다.
  // accepted transaction은 그 form을 소비하거나 focus를 회복하면 안 된다.
  if (
    acceptedFormTransaction !== null &&
    !valueChanged &&
    !snapshotChanged &&
    !changeCapabilityChanged &&
    node.documentKind === previousNodeStateInputs.documentKind &&
    (editMode || addMode)
  ) {
    setAcceptedFormGeneration(acceptedFormTransaction.generation);
    setEditMode(false);
    setEditError(null);
    setAddMode(false);
  }

  useEffect(() => {
    registerNode(itemId.rawId, itemRef.current);
    return () => registerNode(itemId.rawId, null);
  }, [itemId, registerNode]);

  // prop/value에서 다시 계산한 펼침 상태는 render 중 model을 바꾸지 않고
  // layout commit에서 반영한다. 접히는 DOM이 아직 보이는 이 시점에 subtree focus를
  // owner로 먼저 옮기고 model의 active/visibility를 같은 전이로 맞춘다.
  useIsomorphicLayoutEffect(() => {
    const previous = committedExpansionInputsRef.current;
    const valueChangedSinceCommit = !Object.is(node.value, previous.value);
    const classificationChanged = node.documentKind !== previous.documentKind;
    const inputsChanged =
      valueChangedSinceCommit ||
      appearance.collapsed !== previous.collapsed ||
      appearance.shouldCollapse !== previous.shouldCollapse ||
      classificationChanged;
    if (!inputsChanged) return;
    committedExpansionInputsRef.current = {
      value: node.value,
      collapsed: appearance.collapsed,
      shouldCollapse: appearance.shouldCollapse,
      documentKind: node.documentKind,
    };
    const next = classificationChanged
      ? computeExpanded(node, depth, appearance, rootName)
      : (model.getExplicitExpansion(itemId) ?? computeExpanded(node, depth, appearance, rootName));
    const collapsesNow = !next && model.getExpanded(itemId) !== false;
    if (collapsesNow) {
      focusRecovery.focusOwnerIfFocusWithin(childrenGroupRef.current, itemRef.current);
    }
    model.setExpanded(itemId, next, { explicit: false });
    if (collapsesNow) {
      // Chromium은 pending rerender가 focused submit을 disabled로 바꾸는 순간 focus를
      // body로 돌려놓을 수 있다. 그 경우 위 subtree containment 복구는 이미 늦었지만,
      // setExpanded가 model active를 visible owner로 회수한 뒤에는 viewer의 shadow-safe
      // authorization을 거쳐 동일한 conditional recovery를 적용할 수 있다.
      focusRecoveredActiveItem(model, focusNode, focusRecovery.canRecoverFocusNow);
    }
  }, [appearance, depth, focusNode, focusRecovery, itemId, model, node, rootName]);

  useEffect(() => {
    actions.observeFailureRevision();
  });

  // 새 transaction state 자체가 만든 rerender는 remove 의도를 지우지 않는다. 이 marker가
  // 다른 snapshot/capability나 settled failure로 새면 이후 collapse를 삭제로 오인한다.
  useEffect(() => {
    const marker = explicitlyRemoved.current;
    const transaction = actions.transaction;
    const matchingRemovalContinues =
      marker !== null &&
      marker.snapshot === snapshot &&
      marker.canChange === actions.canChange &&
      transaction.status !== 'idle' &&
      transaction.kind === 'remove' &&
      formatDocumentPath(transaction.path) === itemRawId;
    if (matchingRemovalContinues) {
      if (transaction.status === 'pending') {
        return;
      }
      if (transaction.status === 'accepted') {
        if (!marker.accepted) {
          explicitlyRemoved.current = { ...marker, accepted: true };
        }
        return;
      }
    }
    // accepted remove는 canonical echo가 늦어도 origin unmount cleanup까지 marker를
    // 보존한다. rejected/failed/cancelled(idle)는 아직 accepted를 보지 못했으므로 제거한다.
    if (!(marker?.accepted && transaction.status === 'idle')) {
      explicitlyRemoved.current = null;
      explicitlyRemovedPrune.current = null;
    }
  });

  // snapshot/value 교체로 열린 폼이 강제로 닫혔으면(위 렌더-phase 취소
  // 블록이 formCancelFocusToken을 증가시킨다), commit 이후 model이 알고 있는 현재
  // active item(보통 이 노드 자신 — activation이 다른 곳으로 옮겨간 적이 없다면)의 실제
  // DOM으로 focus를 되돌린다. 0은 mount 시 sentinel이라 아무 것도 하지 않는다.
  // focus 복구에는 canRecoverFocusNow() 확인이 필요하다.
  // (위 identity effect의 동일 호출과 같은 이유).
  useEffect(() => {
    if (formCancelFocusToken > 0) {
      focusRecoveredActiveItem(model, focusNode, focusRecovery.canRecoverFocusNow);
    }
  }, [formCancelFocusToken, model, focusNode, focusRecovery]);

  // F2/버튼으로 editMode/addMode가 켜지면 새로 렌더된
  // textarea/input으로 실제 DOM focus를 옮긴다. deps가 editMode/addMode 자체이므로
  // editInput/newKey 값 변경(타이핑)마다 다시 focus를 뺏지 않는다.
  useEffect(() => {
    if (editMode) {
      editTextareaRef.current?.focus();
    }
  }, [editMode]);

  useEffect(() => {
    if (addMode) {
      addKeyInputRef.current?.focus();
    }
  }, [addMode]);

  // accepted는 `submit()` 호출 시점이 아니라 matching outcome을 render-time reset으로
  // 소비한 뒤에만 form을 닫고 focus를 회복한다. ref에 저장한 generation으로 dismiss해
  // 다른 node의 terminal state를 소비하지 않는다.
  useEffect(() => {
    if (acceptedFormGeneration === null) {
      return;
    }
    if (formOriginVisible && focusRecovery.viewerOwnsFocus()) {
      itemRef.current?.focus();
    }
    dismissTransaction(acceptedFormGeneration);
  }, [acceptedFormGeneration, dismissTransaction, focusRecovery, formOriginVisible]);

  // rejected/failed는 draft를 보존한 채 editable 상태로 돌아오므로, stale form reset과
  // 달리 원래 입력으로 focus를 복구한다.
  useEffect(() => {
    if (formError === null) {
      return;
    }
    if (!formOriginVisible || !focusRecovery.viewerOwnsFocus()) {
      return;
    }
    if (editMode) {
      editTextareaRef.current?.focus();
      return;
    }
    if (addMode) {
      addKeyInputRef.current?.focus();
    }
  }, [addMode, editMode, focusRecovery, formError, formOriginVisible]);

  // immediate action의 focused cancel button은 cancellation rerender에서 사라지므로,
  // matching generation을 one-shot으로 기록했다가 idle commit 뒤 owning treeitem으로
  // focus를 복구한다. 이미 외부 control이 focus를 가진 programmatic activation은 기록하지
  // 않고, commit 사이에 외부 focus가 생긴 경우도 canRecoverFocusNow가 이동을 차단한다.
  useEffect(() => {
    if (
      immediateCancelFocusGenerationRef.current === null ||
      immediateCancelFocusGenerationRef.current !== immediateCancelFocusGeneration ||
      actions.transaction.status !== 'idle'
    ) {
      return;
    }
    immediateCancelFocusGenerationRef.current = null;
    if (!focusRecovery.canRecoverFocusNow()) {
      return;
    }
    model.setActiveItem(itemId);
    focusNode(itemId.rawId);
  }, [
    actions.transaction.status,
    focusNode,
    focusRecovery,
    immediateCancelFocusGeneration,
    itemId,
    model,
  ]);

  const forceExpanded =
    requestedExpansionPaths.has(itemId.rawId) && itemId.rawId !== requestedExpansionTargetKey;
  // 조상 강제 펼침은 render 단계에서 model을 변경하지 않는다.
  // model을 mutate하면 React가 "다른 컴포넌트를 렌더링하는 도중 상태를 갱신했다"고
  // 판단해 콘솔 경고를 내고, 실제로 cascading 이중 렌더를 유발한다(Profiler로
  // commit 이후(useEffect)로 미뤄 React가 지원하는 "effect에서 상태를
  // 갱신해 자기 자신을 다시 렌더링한다" 패턴으로 전환한다. reference 강제 펼침 →
  // register 대기 → focus 계약(JsonViewer의 pendingFocus/requestedExpansionPaths)은
  // 이 effect가 몇 단계를 거치든(여러 조상이 동시에 열려야 하면 여러 commit 사이클로
  // 이어져도) 최종적으로 target이 mount되면 그대로 성립한다 — 이 계약은 원래도
  // "언젠가 mount되면 register 시점에 focus"라는 비동기 전제였다.
  useEffect(() => {
    if (isCollection && forceExpanded && !expanded) {
      model.setExpanded(itemId, true);
    }
  }, [model, itemId, isCollection, forceExpanded, expanded]);

  const toggle = () => {
    if (expanded) {
      focusRecovery.focusOwnerIfFocusWithin(childrenGroupRef.current, itemRef.current);
    }
    model.setExpanded(itemId, !expanded);
  };

  const displayLabel = getDisplayLabel(node, rootName, isRoot, appearance);
  const actionLabel = label || 'root';
  const semantic = isReference(node) ? undefined : (node.presentation as SemanticPresentation);
  const builtIn = node.compiledAdapter?.builtIn;
  const accessibleName = isReference(node)
    ? [label, node.presentation.summary].filter(Boolean).join(' ')
    : [
        label,
        semantic === undefined ? undefined : typeLabelFor(node, semantic, labels),
        semantic?.summary,
      ]
        .filter(Boolean)
        .join(' ');

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    handleTreeItemKeyDown(event, {
      model,
      itemId,
      focusNode,
      onTypeAheadInput,
      isExpandable: isCollection,
      expanded,
      setExpanded: (next) => model.setExpanded(itemId, next),
      navigateToReference: isReference(node)
        ? () => navigateReference(node.presentation.target)
        : undefined,
      activate: actions.canSelect ? () => actions.select(node) : undefined,
      focusFirstAction: () => {
        const firstButton = getEnabledActionButtons(actionsRef.current)[0] ?? null;
        if (firstButton === null) return false;
        firstButton.focus();
        return true;
      },
    });
  };

  /**
   * action toolbar 내부의 roving 규칙이다. ArrowLeft/Right는 순환 이동, Home/End는
   * 처음/끝, Escape는 owning treeitem(`itemRef`)으로 focus를 되돌린다. Tab을 포함해 그 외
   * key는 가로채지 않는다 — toolbar가 focus trap이 되지 않고 자연스럽게 다음 문서 요소로
   * 빠져나간다. treeitem의 `handleKeyDown`은 `event.target !== event.currentTarget` 가드로
   * 이 handler가 처리한 이벤트를 다시 처리하지 않으므로 stopPropagation은 방어적 조치다.
   */
  const handleActionsKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    handleActionToolbarKeyDown(event, itemRef.current);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // pointerdown은 keydown과 달리 target===currentTarget으로 제한하면 안 된다 — row나
    // action 버튼(자식 interactive element)을 클릭해도 owning item을 기억해야 하기
    // 때문이다. 대신 stopPropagation으로 조상 treeitem까지 이벤트가 계속 bubble돼
    // 조상의 onPointerDown이 나중에(bubble은 안쪽→바깥쪽 순서) 실행되며 owning item을
    // root로 덮어써버리는 것을 막는다. preventDefault는 호출하지 않는다 — 클릭 대상의
    // 기본 focus/click 동작을 방해하면 안 되기 때문이다.
    event.stopPropagation();
    model.setActiveItem(itemId);
  };

  const renderer =
    semantic === undefined || node.adapterFailure !== undefined
      ? undefined
      : node.compiledAdapter?.renderer;
  const [, setRendererFailed] = useState(false);
  const reportRendererFailure = useCallback(
    (cause: unknown) => {
      if (cause instanceof InvalidRendererResultError) {
        snapshot.reportAdapterFailure(node, 'render', cause.code, cause.cause);
      } else {
        snapshot.reportRenderFailure(node, cause);
      }
      setRendererFailed(true);
    },
    [node, snapshot],
  );
  const customValue =
    renderer === undefined || semantic === undefined ? null : (
      <RendererErrorBoundary onError={reportRendererFailure}>
        <RendererSlot renderer={renderer} presentation={semantic} path={node.path} />
      </RendererErrorBoundary>
    );

  const retainCollapsedChildren =
    isCollection && transactionRetainsDescendants(actions.transaction, node.path);
  const reopenForTerminalError =
    isCollection && terminalErrorTargetsDescendants(actions.transaction, node.path);
  useIsomorphicLayoutEffect(() => {
    if (reopenForTerminalError && !expanded) {
      model.setExpanded(itemId, true, { explicit: false });
    }
  }, [expanded, itemId, model, reopenForTerminalError]);
  const renderChildren = isCollection && (expanded || retainCollapsedChildren);
  const children = orderResolvedChildren(
    renderChildren ? snapshot.children(node) : [],
    appearance.sortKeys ?? false,
    builtIn?.collection,
  );
  const currentKind = node.documentKind;
  const delimiters = currentKind === 'collection' ? node.delimiters : undefined;
  // collection 크기는 presentation summary가 담당한다. 접힌 노드에서 children()을
  // 호출하면 lazy 열거 계약을 깨고 child 값의 Proxy trap을 실행하게 된다.
  const collectionSizeSummary = semantic?.summary;
  // 어포던스 판단은 codec/mutation capability와 조상 교체 가능성만 본다.
  // codec.format 호출은 사용자가 편집을 시작할 때로 미룬다.
  const editable = actions.canChange && canEditValue(snapshot, node);
  const removable = actions.canChange && !isRoot && canProposeRemove(snapshot, node.path);
  const insertable = actions.canChange && canProposeInsert(snapshot, node);

  const beginEdit = () => {
    const formatted = resolveEditFormat(actions, snapshot, node);
    if (formatted === null) {
      return;
    }
    setEditInput(formatted);
    setEditError(null);
    setEditSelectedType(getBuiltInScalarType(node));
    setEditMultiline(false);
    setEditMode(true);
  };
  const selectEditType = (type: BuiltInScalarType) => {
    setEditSelectedType(type);
    setEditError(null);
    if (type !== 'string') setEditMultiline(false);
  };
  const applyEdit = () => {
    if (actions.mutationPending) {
      return;
    }
    // validation 실패(codec parse 오류) 시 입력과 focus를 그대로
    // 보존한다 — textarea는 여전히 mount돼 있고 focus도 옮기지 않으므로 별도 처리가
    // 필요 없다(기존 editError 배너만 새로 뜬다).
    const { errorMessage } = applyValueReplacement(
      actions,
      snapshot,
      node.path,
      editInput,
      editSelectedType ?? undefined,
    );
    setEditError(errorMessage);
  };
  // Escape 및 "편집 취소" 버튼이 공유하는 취소 경로 — 입력을 버리고
  // owning treeitem으로 focus를 복귀시킨다.
  const cancelEdit = () => {
    if (ownsTransaction) {
      actions.cancelTransaction(actions.transaction.generation);
    }
    setEditMode(false);
    setEditError(null);
    itemRef.current?.focus();
  };
  const remove = () => {
    if (actions.mutationPending) {
      return;
    }
    const proposal = proposeRemove(snapshot, node.path);
    actions.flushDiagnostics();
    // 이 클릭이 이 인스턴스의 "영구 삭제" 시도임을 표시한다 — 실제
    // unregister는 이 함수가 반환된 뒤(commit이 성공해 부모가 다시 렌더링돼야) 비동기로
    // 일어나므로, unmount cleanup이 이 값을 읽을 때까지 유효해야 한다(8절 참고).
    // proposal이 실패하면(`!proposal.ok`) 이 제출로는 어떤 값도
    // 바뀌지 않아 unmount가 뒤따르지 않으므로 marker를 남기지 않는다 — `nextRoot`는
    // `proposal.ok`일 때만 존재한다.
    explicitlyRemovedPrune.current = null;
    explicitlyRemoved.current =
      !actions.mutationPending && proposal.ok
        ? {
            snapshot,
            canChange: actions.canChange,
            accepted: false,
            expectedNextRoot: proposal.nextRoot,
          }
        : null;
    if (!proposal.ok) {
      actions.submit(proposal);
      return;
    }
    const expectedNextRoot = proposal.nextRoot;
    let accepted: AcceptedChangeTransaction | undefined;
    let unregistered = false;
    let pruned = false;
    const tryPrune = () => {
      const current = actions.acceptedTransactionRef.current;
      if (
        pruned ||
        !unregistered ||
        accepted === undefined ||
        current?.generation !== accepted.generation ||
        current.kind !== 'remove' ||
        current.pathKey !== transactionPathKey ||
        !Object.is(current.nextRoot, expectedNextRoot) ||
        !Object.is(actions.latestRootRef.current, expectedNextRoot)
      ) {
        return;
      }
      pruned = true;
      model.pruneUnregistered(itemId);
    };
    explicitlyRemovedPrune.current = {
      markUnregistered: () => {
        unregistered = true;
        tryPrune();
      },
    };
    actions.submit(proposal, {
      origin: 'immediate',
      onAccepted: (result) => {
        accepted = result;
        tryPrune();
      },
    });
  };
  const insert = () => {
    if (actions.mutationPending) {
      return;
    }
    if (builtIn?.mutation === 'array') {
      submitArrayAppend(actions, snapshot, node.path);
      return;
    }
    setNewKey('');
    setAddMode(true);
  };
  const duplicateKey = hasOwnKey(node.value, newKey);
  const applyInsert = () => {
    // 조건 미충족이면 아무 일도 하지 않고 입력을 그대로 둔다(기존
    // "추가 적용" 버튼이 이 조건일 때 렌더되지 않는 것과 동일한 게이트를 Enter에도 적용).
    applyInsertProperty(actions, snapshot, node.path, newKey, duplicateKey);
  };
  const cancelAdd = () => {
    if (ownsTransaction) {
      actions.cancelTransaction(actions.transaction.generation);
    }
    setAddMode(false);
    itemRef.current?.focus();
  };
  const dismissFormError = () => {
    if (formError !== null && ownsTransaction) {
      actions.dismissTransaction(actions.transaction.generation);
    }
  };
  const immediateTransaction =
    ownsTransaction &&
    !editMode &&
    !addMode &&
    (actions.transaction.kind === 'remove' || actions.transaction.kind === 'insert')
      ? actions.transaction
      : null;
  const immediateErrorVisible =
    immediateTransaction !== null &&
    (immediateTransaction.status === 'rejected' || immediateTransaction.status === 'failed') &&
    model.isItemVisible(itemId);
  useEffect(() => {
    if (!immediateErrorVisible || !focusRecovery.viewerOwnsFocus()) return;
    model.setActiveItem(itemId);
    itemRef.current?.focus();
  }, [focusRecovery, immediateErrorVisible, itemId, model]);
  const cancelImmediateTransaction = () => {
    if (immediateTransaction?.status === 'pending') {
      if (immediateCancelButtonRef.current?.matches(':focus') === true) {
        immediateCancelFocusGenerationRef.current = immediateTransaction.generation;
        setImmediateCancelFocusGeneration(immediateTransaction.generation);
      }
      actions.cancelTransaction(immediateTransaction.generation);
    }
  };
  const dismissImmediateError = () => {
    if (
      immediateTransaction !== null &&
      (immediateTransaction.status === 'rejected' || immediateTransaction.status === 'failed')
    ) {
      actions.dismissTransaction(immediateTransaction.generation);
    }
  };

  return (
    <div
      ref={itemRef}
      role="treeitem"
      tabIndex={isActive ? 0 : -1}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      aria-label={accessibleName}
      aria-expanded={currentKind === 'collection' ? expanded : undefined}
      className={`document-node document-node-${currentKind}${
        semantic === undefined ? '' : ` document-node-${semantic.kind}`
      }`}
      {...Theme(appearance.theme, isRoot ? 'jsv-root' : 'objectKeyVal', {
        paddingLeft: isRoot ? undefined : (appearance.indentWidth ?? 4) * 5,
      })}
    >
      <DocumentSemanticRow
        node={node}
        snapshot={snapshot}
        appearance={appearance}
        accessibleName={accessibleName}
        actionLabel={actionLabel}
        displayLabel={displayLabel}
        expanded={expanded}
        toggle={toggle}
        navigateReference={navigateReference}
        semantic={semantic}
        renderer={renderer}
        customValue={customValue}
        delimiters={delimiters}
        collectionSizeSummary={collectionSizeSummary}
        editMode={editMode}
        editInput={editInput}
        setEditInput={setEditInput}
        editTextareaRef={editTextareaRef}
        editCurrentType={getBuiltInScalarType(node)}
        editSelectedType={editSelectedType}
        setEditSelectedType={selectEditType}
        editMultiline={editMultiline}
        setEditMultiline={setEditMultiline}
        formPending={formPending}
        applyEdit={applyEdit}
        cancelEdit={cancelEdit}
        editError={editError}
        formError={formError}
        formErrorStatus={formErrorStatus}
        formOriginVisible={formOriginVisible}
        dismissFormError={dismissFormError}
        actionsRef={actionsRef}
        handleActionsKeyDown={handleActionsKeyDown}
        editable={editable}
        beginEdit={beginEdit}
        removable={removable}
        remove={remove}
        insertable={insertable}
        insert={insert}
        labels={labels}
      />
      {immediateTransaction?.status === 'pending' ? (
        <TransactionStatus theme={appearance.theme}>
          {labels.saving}
          <button
            ref={immediateCancelButtonRef}
            type="button"
            aria-label={labels.cancelChange}
            title={labels.cancelChange}
            onClick={cancelImmediateTransaction}
          >
            <Close />
          </button>
        </TransactionStatus>
      ) : null}
      {immediateErrorVisible ? (
        <TransactionError
          theme={appearance.theme}
          kind={immediateTransaction.kind}
          status={toTerminalTransactionStatus(immediateTransaction.status)}
          message={immediateTransaction.message}
          dismissLabel={labels.dismissChangeError}
          onDismiss={dismissImmediateError}
          labels={labels}
        />
      ) : null}
      {addMode ? (
        <div className="document-add-form">
          <label>
            {labels.newKey}
            <input
              ref={addKeyInputRef}
              aria-label={labels.newKey}
              value={newKey}
              readOnly={formPending}
              onChange={(event) => setNewKey(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  // applyInsert 자신이 newKey==='' || duplicateKey를 검사하므로, 조건
                  // 미충족이면 여기서도 동일하게 아무 일도 하지 않는다("추가 적용" 버튼과
                  // 같은 게이트).
                  event.preventDefault();
                  applyInsert();
                  return;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelAdd();
                }
              }}
            />
          </label>
          {newKey !== '' && !duplicateKey ? (
            <button
              type="button"
              className="document-add-apply"
              aria-label={formPending ? labels.saving : labels.applyAdd}
              title={formPending ? labels.saving : labels.applyAdd}
              onClick={applyInsert}
              disabled={actions.mutationPending}
            >
              {formPending ? <Pending /> : <CheckCircle />}
            </button>
          ) : null}
          <button
            type="button"
            className="document-add-cancel"
            aria-label={labels.cancelAdd}
            title={labels.cancelAdd}
            onClick={cancelAdd}
          >
            <Close />
          </button>
          {formPending ? (
            <TransactionStatus theme={appearance.theme}>{labels.savingItem}</TransactionStatus>
          ) : null}
          {formError === null || !formOriginVisible ? null : (
            <TransactionError
              theme={appearance.theme}
              kind="insert"
              status={formErrorStatus}
              message={formError}
              dismissLabel={labels.dismissAddError}
              onDismiss={dismissFormError}
              labels={labels}
            />
          )}
        </div>
      ) : null}
      {currentKind === 'collection' && renderChildren ? (
        <div
          ref={childrenGroupRef}
          role="group"
          className="document-node-children"
          hidden={!expanded}
        >
          <DocumentChildren
            // children은 React 자식이 아니라 데이터 노드 목록을 넘기는 prop이다.
            // oxlint-disable-next-line react/no-children-prop
            children={children}
            isArray={builtIn?.collection === 'array'}
            snapshot={snapshot}
            depth={depth}
            rootName={rootName}
            appearance={appearance}
            registerNode={registerNode}
            requestedExpansionPaths={requestedExpansionPaths}
            requestedExpansionTargetKey={requestedExpansionTargetKey}
            navigateReference={navigateReference}
            model={model}
            focusNode={focusNode}
            focusRecovery={focusRecovery}
            onTypeAheadInput={onTypeAheadInput}
            ownerItemId={itemId}
          />
          <span className="document-collection-close"> {delimiters?.[1] ?? '}'}</span>
        </div>
      ) : null}
    </div>
  );
}

interface DocumentChildrenProps {
  readonly children: readonly ResolvedChild[];
  readonly isArray: boolean;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly depth: number;
  readonly rootName: DocumentNodeProps['rootName'];
  readonly appearance: InspectaAppearanceProps;
  readonly registerNode: DocumentNodeProps['registerNode'];
  readonly requestedExpansionPaths: ReadonlySet<string>;
  readonly requestedExpansionTargetKey: DocumentNodeProps['requestedExpansionTargetKey'];
  readonly navigateReference: DocumentNodeProps['navigateReference'];
  readonly model: DocumentNodeProps['model'];
  readonly focusNode: DocumentNodeProps['focusNode'];
  readonly focusRecovery: DocumentNodeProps['focusRecovery'];
  readonly onTypeAheadInput: DocumentNodeProps['onTypeAheadInput'];
  /** 이 children을 소유하는 collection 자신의 identity. array-group만 이 값을 자신의 model parent로 쓴다. */
  readonly ownerItemId: ItemId;
}

function DocumentChildren(props: DocumentChildrenProps) {
  const groupSize = props.appearance.groupArraysAfterLength;
  if (
    props.isArray &&
    typeof groupSize === 'number' &&
    Number.isInteger(groupSize) &&
    groupSize > 0 &&
    props.children.length > groupSize
  ) {
    const groups: ResolvedChild[][] = [];
    for (let index = 0; index < props.children.length; index += groupSize) {
      groups.push(props.children.slice(index, index + groupSize));
    }
    return (
      <>
        {groups.map((children, index) => (
          <DocumentArrayGroup
            key={childKey(children[0]!)}
            {...props}
            // children은 React 자식이 아니라 데이터 노드 목록을 넘기는 prop이다.
            // oxlint-disable-next-line react/no-children-prop
            children={children}
            groupIndex={index}
            groupSize={groupSize}
          />
        ))}
      </>
    );
  }
  return <>{props.children.map((child, index) => renderChild(child, props, index))}</>;
}

/**
 * `groupArraysAfterLength`를 넘는 배열의 index 범위를 묶는 synthetic group이다.
 * UX(라벨 `[start-end]`, 클릭으로 펼치기/접기, chunk 크기)는 완전히 동결 대상이라
 * 손대지 않았다 — 이 컴포넌트가 새로 갖게 된 것은 model 위 array-group identity
 * (`kind: 'array-group'`)로 등록되는 keyboard treeitem 자격뿐이다. 펼침 상태 소유권도
 * (기존 로컬 `useState`에서) model로 옮겨, DocumentNode와 동일한 Right/Left/Enter
 * 키보드 규약(`handleTreeItemKeyDown`)과 Up/Down/Home/End/type-ahead를 그대로 따른다.
 */
function DocumentArrayGroup({
  children,
  groupIndex,
  groupSize,
  model,
  ownerItemId,
  focusNode,
  focusRecovery,
  onTypeAheadInput,
  registerNode,
  requestedExpansionPaths,
  ...props
}: DocumentChildrenProps & {
  readonly groupIndex: number;
  readonly groupSize: number;
}) {
  const actions = useDocumentActions();
  const labels = useMemo(() => resolveLabels(props.appearance.labels), [props.appearance.labels]);
  const start = groupIndex * groupSize;
  const end = start + children.length - 1;
  const rangeLabel = `${start}-${end}`;
  const ownerRawId = ownerItemId.rawId;
  const itemId = useMemo<ItemId>(
    () => ({ kind: 'array-group', rawId: `${ownerRawId}#group:${groupIndex}` }),
    [ownerRawId, groupIndex],
  );
  const itemRef = useRef<HTMLDivElement>(null);
  const childrenGroupRef = useRef<HTMLDivElement>(null);

  // 이 array-group identity에 대해 model이 한 번도 펼침 값을 가져본 적 없으면(최초 mount,
  // 또는 이전 mount에서 한 번도 펼쳐진 적 없는 새 identity) 접힌 상태(false)로 시작한다
  // — 기존 로컬 `useState(false)`와 동일한 기본값이다.
  useState(() => {
    if (model.getExpanded(itemId) === undefined) {
      model.setExpanded(itemId, false, { explicit: false });
    }
    return null;
  });
  const expanded = useSyncExternalStore(
    (onStoreChange) => model.subscribeExpansion(itemId, onStoreChange),
    () => model.getExpanded(itemId) ?? false,
    // getServerSnapshot: 위 DocumentNode의 동일 호출부 주석 참고 — getExpanded는 순수 Map
    // 조회라 서버/클라이언트에서 동일한 스냅샷 함수를 그대로 재사용해도 안전하다.
    () => model.getExpanded(itemId) ?? false,
  );
  const isActive = useSyncExternalStore(
    (onStoreChange) => model.subscribeItem(itemId, () => onStoreChange()),
    () => model.isActiveItem(itemId),
    // getServerSnapshot: 위 DocumentNode의 동일 호출부 주석 참고.
    () => model.isActiveItem(itemId),
  );

  // DocumentNode와 공유하는 identity/field-sync effect 쌍(이유는
  // `useTreeItemRegistration`의 doc comment 참고) — 앞선 group의 소멸/재청킹이나
  // `groupArraysAfterLength` prop 변경으로 남은
  // group의 `rangeLabel`(그리고 이론상 `groupIndex`/`ownerItemId`)이 진짜 unmount
  // 없이 바뀔 수 있다. array-group 자신을 지우는 별도 action은 없으므로(재청킹으로
  // 인한 group 개수 감소는 "영구 삭제" 의도가 아니다) `onUnregistered`는 넘기지
  // 않는다.
  useTreeItemRegistration(
    model,
    itemId,
    ownerItemId,
    groupIndex,
    rangeLabel,
    focusNode,
    itemRef,
    focusRecovery,
  );

  useEffect(() => {
    registerNode(itemId.rawId, itemRef.current);
    return () => registerNode(itemId.rawId, null);
  }, [itemId, registerNode]);

  // reference 탐색이 요청한 경로가 이 group 안에 있으면 target이 mount되도록 group을 연다.
  const forceOpen =
    !expanded &&
    children.some((child) => requestedExpansionPaths.has(formatDocumentPath(child.path)));
  // render 단계에서 model을 변경하지 않고 commit 이후에 group을 연다.
  useEffect(() => {
    if (forceOpen) {
      model.setExpanded(itemId, true);
    }
  }, [model, itemId, forceOpen]);

  const transaction = actions.transaction;
  const retainCollapsedChildren =
    transaction.status !== 'idle' &&
    (transaction.status === 'pending' ||
      transaction.origin === 'form' ||
      transaction.status === 'rejected' ||
      transaction.status === 'failed') &&
    children.some((child) => isSameOrDescendantPath(transaction.path, child.path));
  const reopenForTerminalError =
    (transaction.status === 'rejected' || transaction.status === 'failed') &&
    children.some((child) => isSameOrDescendantPath(transaction.path, child.path));
  useIsomorphicLayoutEffect(() => {
    if (reopenForTerminalError && !expanded) {
      model.setExpanded(itemId, true, { explicit: false });
    }
  }, [expanded, itemId, model, reopenForTerminalError]);

  const toggle = () => {
    if (expanded) {
      focusRecovery.focusOwnerIfFocusWithin(childrenGroupRef.current, itemRef.current);
    }
    model.setExpanded(itemId, !expanded);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    handleTreeItemKeyDown(event, {
      model,
      itemId,
      focusNode,
      onTypeAheadInput,
      isExpandable: true,
      expanded,
      setExpanded: (next) => model.setExpanded(itemId, next),
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    model.setActiveItem(itemId);
  };

  return (
    <div
      ref={itemRef}
      role="treeitem"
      tabIndex={isActive ? 0 : -1}
      aria-expanded={expanded}
      aria-label={labels.index(rangeLabel)}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      className="array-group"
    >
      <button
        type="button"
        // DocumentNode의 document-node-toggle과 같은 이유로
        // 기본 Tab 순서에서 제외한다(단일 Tab 진입점 불변식 유지, 펼치기/접기는
        // treeitem의 ArrowRight/ArrowLeft/Enter로 이미 가능하다).
        tabIndex={-1}
        aria-label={labels.indexToggle(`${start}-${end}`, expanded)}
        onClick={toggle}
      >
        [{start} - {end}]
      </button>
      {expanded || retainCollapsedChildren ? (
        <div ref={childrenGroupRef} role="group" hidden={!expanded}>
          {children.map((child, localIndex) =>
            renderChild(
              child,
              {
                ...props,
                model,
                ownerItemId,
                focusNode,
                focusRecovery,
                onTypeAheadInput,
                registerNode,
                requestedExpansionPaths,
                requestedExpansionTargetKey: props.requestedExpansionTargetKey,
              },
              start + localIndex,
              itemId,
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function renderChild(
  child: ResolvedChild,
  props: Omit<DocumentChildrenProps, 'children'>,
  siblingIndex: number,
  parentItemId?: ItemId,
) {
  return (
    <DocumentNode
      key={childKey(child)}
      node={child.node}
      snapshot={props.snapshot}
      depth={props.depth + 1}
      rootName={props.rootName}
      isRoot={false}
      siblingIndex={siblingIndex}
      appearance={props.appearance}
      registerNode={props.registerNode}
      requestedExpansionPaths={props.requestedExpansionPaths}
      requestedExpansionTargetKey={props.requestedExpansionTargetKey}
      navigateReference={props.navigateReference}
      model={props.model}
      focusNode={props.focusNode}
      focusRecovery={props.focusRecovery}
      onTypeAheadInput={props.onTypeAheadInput}
      parentItemId={parentItemId}
    />
  );
}

function childKey(child: ResolvedChild): string {
  return child.path.map((segment) => JSON.stringify(segment)).join('/');
}

function hasOwnKey(value: unknown, key: string): boolean {
  if (typeof value !== 'object' || value === null || key === '') {
    return false;
  }
  try {
    return Object.prototype.hasOwnProperty.call(value, key);
  } catch {
    return true;
  }
}

function RendererSlot({
  renderer,
  presentation,
  path,
}: {
  readonly renderer: NonNullable<ResolvedNode['compiledAdapter']>['renderer'];
  readonly presentation: SemanticPresentation;
  readonly path: DocumentPath;
}) {
  if (renderer === undefined) {
    return null;
  }
  const rendered = renderer({ presentation, path });
  const inspection = inspectSynchronousResult(rendered);
  if (!inspection.ok) {
    throw new InvalidRendererResultError('ADAPTER_THROW', inspection.cause);
  }
  if (inspection.isPromiseLike) {
    throw new InvalidRendererResultError('ASYNC_RESULT');
  }
  return <>{rendered}</>;
}

class InvalidRendererResultError extends Error {
  constructor(
    readonly code: 'ADAPTER_THROW' | 'ASYNC_RESULT',
    readonly cause?: unknown,
  ) {
    super(`renderer returned ${code}`);
  }
}

export type ProjectedRowElementTarget = 'row' | 'actions';

export interface ProjectedDocumentRowProps {
  readonly row: ProjectedRow;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly rootName: DocumentNodeProps['rootName'];
  readonly appearance: InspectaAppearanceProps;
  readonly sendIntent: (intent: TreeIntent) => void;
  readonly registerMountedElement: (
    id: ItemId,
    target: ProjectedRowElementTarget,
    element: HTMLElement | null,
  ) => void;
  readonly setInteractionPin: (id: ItemId, reason: PinReason, pinned: boolean) => void;
  readonly onFocusWithin: (id: ItemId) => void;
  readonly focusOwnerBeforeCollapse: (id: ItemId) => void;
}

/**
 * Virtual mode의 한 logical row를 flat DOM treeitem으로 옮긴다. logical order와 active/
 * expansion은 projection이 소유하며 이 컴포넌트는 treeInteractionModel에 등록하지 않는다.
 * row/actions ref는 generation-safe focus delivery가 discriminator를 보존해 소비한다.
 */
export function ProjectedDocumentRow({
  row,
  snapshot,
  rootName,
  appearance,
  sendIntent,
  registerMountedElement,
  setInteractionPin,
  onFocusWithin,
  focusOwnerBeforeCollapse,
}: ProjectedDocumentRowProps) {
  const actions = useDocumentActions();
  const labels = useMemo(() => resolveLabels(appearance.labels), [appearance.labels]);
  const rowElementRef = useRef<HTMLDivElement | null>(null);
  const actionsElementRef = useRef<HTMLSpanElement | null>(null);
  const itemId = useMemo<ItemId>(() => row.id, [row.id]);
  const registerRow = useCallback(
    (element: HTMLDivElement | null) => {
      rowElementRef.current = element;
      registerMountedElement(itemId, 'row', element);
    },
    [itemId, registerMountedElement],
  );
  const registerActions = useCallback(
    (element: HTMLSpanElement | null) => {
      actionsElementRef.current = element;
      registerMountedElement(itemId, 'actions', element);
    },
    [itemId, registerMountedElement],
  );
  const expanded = row.expanded === true;
  const isExpandable = row.expanded !== undefined;
  const documentNode = row.kind === 'document' ? row.node : null;
  const semantic =
    documentNode === null || isReference(documentNode)
      ? undefined
      : (documentNode.presentation as SemanticPresentation);
  const renderer =
    semantic === undefined || documentNode === null || documentNode.adapterFailure !== undefined
      ? undefined
      : documentNode.compiledAdapter?.renderer;
  const [, setRendererFailed] = useState(false);
  const reportRendererFailure = useCallback(
    (cause: unknown) => {
      if (documentNode === null) return;
      if (cause instanceof InvalidRendererResultError) {
        snapshot.reportAdapterFailure(documentNode, 'render', cause.code, cause.cause);
      } else {
        snapshot.reportRenderFailure(documentNode, cause);
      }
      setRendererFailed(true);
    },
    [documentNode, snapshot],
  );
  const customValue =
    renderer === undefined || semantic === undefined || documentNode === null ? null : (
      <RendererErrorBoundary onError={reportRendererFailure}>
        <RendererSlot renderer={renderer} presentation={semantic} path={documentNode.path} />
      </RendererErrorBoundary>
    );
  const interactionState = useLogicalInteractionState();
  const interactionRecord = useLogicalInteractionRecord(documentNode?.path ?? Object.freeze([]));
  const editMode = interactionRecord?.form === 'edit';
  const editInput = editMode ? interactionRecord.draft : '';
  const editError = editMode ? interactionRecord.parseError : null;
  const addMode = interactionRecord?.form === 'add';
  const newKey = addMode ? interactionRecord.draft : '';
  const updateDraft = (draft: string) => {
    if (documentNode === null) return;
    interactionState.updateDraft(documentNode.path, draft, null);
  };
  const editTextareaRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const [editSelectedType, setEditSelectedType] = useState<BuiltInScalarType | null>(null);
  const [editMultiline, setEditMultiline] = useState(false);
  const transactionPathKey =
    documentNode === null ? '' : formatDocumentPathIdentity(documentNode.path);
  const ownsTransaction =
    actions.transaction.status !== 'idle' && actions.transaction.pathKey === transactionPathKey;
  const formPending = ownsTransaction && actions.transaction.status === 'pending';
  const formError =
    ownsTransaction &&
    (actions.transaction.status === 'rejected' || actions.transaction.status === 'failed')
      ? actions.transaction.message
      : null;
  const formErrorStatus = toTerminalTransactionStatus(
    ownsTransaction ? actions.transaction.status : 'idle',
  );
  const editable =
    documentNode !== null && actions.canChange && canEditValue(snapshot, documentNode);
  const removable =
    documentNode !== null &&
    actions.canChange &&
    documentNode.path.length !== 0 &&
    canProposeRemove(snapshot, documentNode.path);
  const insertable =
    documentNode !== null && actions.canChange && canProposeInsert(snapshot, documentNode);

  const beginEdit = () => {
    if (documentNode === null) return;
    const formatted = resolveEditFormat(actions, snapshot, documentNode);
    if (formatted === null) return;
    interactionState.open(documentNode.path, 'edit', formatted);
    setEditSelectedType(getBuiltInScalarType(documentNode));
    setEditMultiline(false);
    setInteractionPin(itemId, 'form', true);
  };
  const selectEditType = (type: BuiltInScalarType) => {
    setEditSelectedType(type);
    updateDraft(editInput);
    if (type !== 'string') setEditMultiline(false);
  };
  const applyEdit = () => {
    if (documentNode === null || actions.mutationPending) return;
    const { errorMessage } = applyValueReplacement(
      actions,
      snapshot,
      documentNode.path,
      editInput,
      editSelectedType ?? undefined,
    );
    interactionState.updateDraft(documentNode.path, editInput, errorMessage);
  };
  const cancelEdit = () => {
    if (ownsTransaction) actions.cancelTransaction(actions.transaction.generation);
    if (documentNode !== null) interactionState.close(documentNode.path);
    setInteractionPin(itemId, 'form', false);
  };
  const remove = () => {
    if (documentNode === null || actions.mutationPending) return;
    const proposal = proposeRemove(snapshot, documentNode.path);
    actions.flushDiagnostics();
    actions.submit(proposal);
  };
  const insert = () => {
    if (documentNode === null || actions.mutationPending) return;
    if (documentNode.compiledAdapter?.builtIn?.mutation === 'array') {
      submitArrayAppend(actions, snapshot, documentNode.path);
      return;
    }
    interactionState.open(documentNode.path, 'add', '');
    setInteractionPin(itemId, 'form', true);
  };
  const duplicateKey = documentNode === null ? false : hasOwnKey(documentNode.value, newKey);
  const applyInsert = () => {
    if (documentNode === null) return;
    applyInsertProperty(actions, snapshot, documentNode.path, newKey, duplicateKey);
  };
  const cancelAdd = () => {
    if (ownsTransaction) actions.cancelTransaction(actions.transaction.generation);
    if (documentNode !== null) interactionState.close(documentNode.path);
    setInteractionPin(itemId, 'form', false);
  };
  const dismissFormError = () => {
    if (formError !== null && ownsTransaction) {
      actions.dismissTransaction(actions.transaction.generation);
    }
  };
  const immediateTransaction =
    ownsTransaction &&
    !editMode &&
    !addMode &&
    (actions.transaction.kind === 'remove' || actions.transaction.kind === 'insert')
      ? actions.transaction
      : null;
  const immediateError =
    immediateTransaction?.status === 'rejected' || immediateTransaction?.status === 'failed'
      ? immediateTransaction.message
      : null;

  useIsomorphicLayoutEffect(() => {
    if (
      documentNode === null ||
      !ownsTransaction ||
      actions.transaction.status !== 'accepted' ||
      interactionRecord?.form === null ||
      interactionRecord === undefined
    ) {
      return;
    }
    interactionState.close(documentNode.path);
    setInteractionPin(itemId, 'form', false);
  }, [
    actions.transaction.status,
    documentNode,
    interactionRecord,
    interactionState,
    itemId,
    ownsTransaction,
    setInteractionPin,
  ]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Home':
      case 'End':
        sendIntent({
          type: 'move',
          direction:
            event.key === 'ArrowDown'
              ? 'down'
              : event.key === 'ArrowUp'
                ? 'up'
                : (event.key.toLowerCase() as 'home' | 'end'),
        });
        event.preventDefault();
        return;
      case 'ArrowRight':
        if (!isExpandable) return;
        sendIntent({ type: 'move', direction: 'right' });
        event.preventDefault();
        return;
      case 'ArrowLeft':
        if (!expanded && row.parent === null) return;
        sendIntent({ type: 'move', direction: 'left' });
        event.preventDefault();
        return;
      case 'Enter':
        if (isExpandable) {
          sendIntent({ type: 'expand', id: itemId, expanded: true });
        } else if (row.kind === 'document' && isReference(row.node)) {
          sendIntent({
            type: 'focus-path',
            path: row.node.presentation.target,
            activate: false,
          });
        } else if (row.kind === 'document' && actions.canSelect) {
          sendIntent({ type: 'activate', id: itemId });
        } else {
          return;
        }
        event.preventDefault();
        return;
      case ' ':
        if (row.kind !== 'document' || !actions.canSelect) return;
        sendIntent({ type: 'activate', id: itemId });
        event.preventDefault();
        return;
      case 'F2':
        if (getEnabledActionButtons(actionsElementRef.current).length === 0) return;
        sendIntent({ type: 'focus-actions', id: itemId });
        event.preventDefault();
        return;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          sendIntent({ type: 'type-ahead', text: event.key });
          event.preventDefault();
        }
    }
  };

  const sharedProps = {
    ref: registerRow,
    role: 'treeitem' as const,
    tabIndex: row.detached ? -1 : row.active ? 0 : -1,
    'aria-level': row.depth + 1,
    'aria-posinset': row.ariaPosInSet,
    'aria-setsize': row.ariaSetSize,
    'aria-expanded': row.expanded,
    'aria-hidden': row.detached || undefined,
    hidden: row.detached,
    onFocus: () => onFocusWithin(itemId),
    onKeyDown: handleKeyDown,
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      sendIntent({ type: 'set-active', id: itemId });
    },
    style: {
      position: 'absolute' as const,
      left: 0,
      right: 0,
      minHeight: row.estimatedHeight,
      transform: `translateY(${row.top}px)`,
    },
  };

  if (row.kind === 'array-group') {
    const accessibleName = labels.index(`${row.start}-${row.end}`);
    return (
      <div {...sharedProps} aria-label={accessibleName} className="array-group">
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? labels.collapse(accessibleName) : labels.expand(accessibleName)}
          onClick={() => {
            if (expanded) focusOwnerBeforeCollapse(itemId);
            sendIntent({ type: 'expand', id: itemId, expanded: !expanded });
          }}
        >
          [{row.start} - {row.end}]
        </button>
      </div>
    );
  }

  const { node } = row;
  const isRoot = node.path.length === 0;
  const label = getNodeLabel(node, rootName, isRoot);
  const displayLabel = getDisplayLabel(node, rootName, isRoot, appearance);
  const accessibleName = isReference(node)
    ? [label, node.presentation.summary].filter(Boolean).join(' ')
    : [
        label,
        semantic === undefined ? undefined : typeLabelFor(node, semantic, labels),
        semantic?.summary,
      ]
        .filter(Boolean)
        .join(' ');
  const themed = Theme(appearance.theme, isRoot ? 'jsv-root' : 'objectKeyVal', {
    paddingLeft: isRoot ? undefined : (appearance.indentWidth ?? 4) * 5 * row.depth,
  });

  return (
    <div
      {...sharedProps}
      aria-label={accessibleName}
      className={`document-node document-node-virtual document-node-${node.documentKind}${
        semantic === undefined ? '' : ` document-node-${semantic.kind}`
      }`}
      {...themed}
      style={{ ...themed.style, ...sharedProps.style }}
    >
      <DocumentSemanticRow
        node={node}
        snapshot={snapshot}
        appearance={appearance}
        accessibleName={accessibleName}
        actionLabel={label || 'root'}
        displayLabel={displayLabel}
        expanded={expanded}
        toggle={() => {
          if (expanded) focusOwnerBeforeCollapse(itemId);
          sendIntent({ type: 'expand', id: itemId, expanded: !expanded });
        }}
        navigateReference={(target) =>
          sendIntent({ type: 'focus-path', path: target, activate: false })
        }
        semantic={semantic}
        renderer={renderer}
        customValue={customValue}
        delimiters={node.delimiters}
        collectionSizeSummary={semantic?.summary}
        showExpandedCloseInline={true}
        editMode={editMode}
        editInput={editInput}
        setEditInput={updateDraft}
        editTextareaRef={editTextareaRef}
        editCurrentType={getBuiltInScalarType(node)}
        editSelectedType={editSelectedType}
        setEditSelectedType={selectEditType}
        editMultiline={editMultiline}
        setEditMultiline={setEditMultiline}
        formPending={formPending}
        applyEdit={applyEdit}
        cancelEdit={cancelEdit}
        editError={editError}
        formError={formError}
        formErrorStatus={formErrorStatus}
        formOriginVisible={true}
        dismissFormError={dismissFormError}
        actionsRef={registerActions}
        handleActionsKeyDown={(event) => handleActionToolbarKeyDown(event, rowElementRef.current)}
        editable={editable}
        beginEdit={beginEdit}
        removable={removable}
        remove={remove}
        insertable={insertable}
        insert={insert}
        labels={labels}
      />
      {immediateTransaction?.status === 'pending' ? (
        <span className="document-immediate-transaction">
          <TransactionStatus theme={appearance.theme}>{labels.savingChange}</TransactionStatus>
          <button
            type="button"
            aria-label={labels.cancelChange}
            title={labels.cancelChange}
            onClick={() => actions.cancelTransaction(immediateTransaction.generation)}
          >
            <Close />
          </button>
        </span>
      ) : null}
      {immediateError === null || immediateTransaction === null ? null : (
        <TransactionError
          theme={appearance.theme}
          kind={immediateTransaction.kind}
          status={toTerminalTransactionStatus(immediateTransaction.status)}
          message={immediateError}
          dismissLabel={labels.dismissChangeError}
          onDismiss={() => actions.dismissTransaction(immediateTransaction.generation)}
          labels={labels}
        />
      )}
      {addMode ? (
        <div className="document-add-form">
          <label>
            {labels.newKey}
            <input
              aria-label={labels.newKey}
              value={newKey}
              readOnly={formPending}
              onChange={(event) => updateDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyInsert();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelAdd();
                }
              }}
            />
          </label>
          {newKey !== '' && !duplicateKey ? (
            <button
              type="button"
              className="document-add-apply"
              aria-label={formPending ? labels.saving : labels.applyAdd}
              title={formPending ? labels.saving : labels.applyAdd}
              onClick={applyInsert}
              disabled={actions.mutationPending}
            >
              {formPending ? <Pending /> : <CheckCircle />}
            </button>
          ) : null}
          <button
            type="button"
            className="document-add-cancel"
            aria-label={labels.cancelAdd}
            title={labels.cancelAdd}
            onClick={cancelAdd}
          >
            <Close />
          </button>
        </div>
      ) : null}
    </div>
  );
}
