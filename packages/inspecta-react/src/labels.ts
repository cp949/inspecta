import type {
  InspectaLabels,
  InspectaMessageCode,
  InspectaUiLabels,
  ResolvedInspectaLabels,
  BuiltInTypeLabelKey,
} from './types.js';
import { ALL_BUILT_IN_MESSAGES } from './valueAdapters/builtInMessages.js';

export const DEFAULT_LABELS: InspectaUiLabels = {
  copy: (label) => `Copy ${label}`,
  copyTitle: 'Copy to clipboard',
  copyAs: (format) => `Copy as ${format}`,
  copied: 'Copied',
  copyFailed: 'Copy failed.',
  clipboardWriteFailed: 'Clipboard write failed.',
  type: 'Type',
  multilineEdit: 'Multiline edit',
  saving: 'Saving…',
  apply: 'Apply edit',
  cancelEdit: 'Cancel edit',
  edit: (label) => `Edit ${label} value`,
  delete: (label) => `Delete ${label}`,
  addItem: (label) => `Add item to ${label}`,
  select: (label) => `Select ${label} value`,
  expand: (label) => `${label} expand`,
  collapse: (label) => `${label} collapse`,
  cancelChange: 'Cancel change',
  dismissChangeError: 'Dismiss change error',
  newKey: 'New key',
  applyAdd: 'Apply add',
  cancelAdd: 'Cancel add',
  savingEdit: 'Saving edit…',
  savingItem: 'Saving item…',
  savingChange: 'Saving change…',
  deleting: 'Deleting…',
  transactionError: (kind, status) => {
    const verb = kind === 'remove' ? 'Delete' : kind === 'insert' ? 'Add' : 'Change';
    return `${verb} ${status === 'failed' ? 'failed' : 'rejected'}`;
  },
  dismissEditError: 'Dismiss edit error',
  dismissAddError: 'Dismiss add error',
  dismissDeleteError: 'Dismiss delete error',
  index: (range) => `Index ${range}`,
  indexToggle: (range, expanded) => `Index ${range} ${expanded ? 'collapse' : 'expand'}`,
  valueType: (label) => `${label} type`,
  typeOption: (type) => (type === 'null' ? 'null' : type[0]!.toUpperCase() + type.slice(1)),
  valueInput: (label) => `${label} value`,
};

export function resolveLabels(labels: InspectaLabels | undefined): ResolvedInspectaLabels {
  return {
    ...DEFAULT_LABELS,
    ...labels?.ui,
    typeLabels: labels?.typeLabels ?? {},
    messages: (code: InspectaMessageCode, fallback: string) => {
      try {
        const value = labels?.messages?.(code, fallback);
        return typeof value === 'string' && value !== '' ? value : fallback;
      } catch {
        return fallback;
      }
    },
  };
}

/**
 * built-in `SemanticPresentation.kind`(kebab-case 일부 포함)를 `labels.typeLabels`
 * 조회 키로 정규화한다. `builtins.ts`가 실제로 만드는 kind는 전부 `BuiltInTypeLabelKey`의
 * 멤버이므로(3개만 camelCase로 이름이 다르다) 이 함수는 항상 유효한 키를 반환한다.
 */
export function builtInTypeLabelKey(kind: string): BuiltInTypeLabelKey {
  const renamed: Readonly<Record<string, BuiltInTypeLabelKey>> = {
    'array-buffer': 'arrayBuffer',
    'data-view': 'dataView',
    'typed-array': 'typedArray',
  };
  return renamed[kind] ?? (kind as BuiltInTypeLabelKey);
}

/**
 * built-in 실패 메시지 문자열 → override 코드 역방향 조회 테이블이다.
 * `builtInMessages.ts`의 (code, text) 목록에서 파생되므로, 문구가 바뀌어도
 * 이 테이블이 따로 desync되지 않는다.
 */
const BUILT_IN_MESSAGE_CODES: Readonly<Record<string, InspectaMessageCode>> = Object.fromEntries(
  ALL_BUILT_IN_MESSAGES.map(({ code, text }) => [text, code]),
);

export function resolveMessage(message: string, labels: ResolvedInspectaLabels): string {
  const code = BUILT_IN_MESSAGE_CODES[message];
  return code === undefined ? message : labels.messages(code, message);
}
