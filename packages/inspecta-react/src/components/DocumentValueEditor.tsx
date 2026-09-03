import {
  forwardRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { useDocumentActions } from '../context/JsonViewProviders.js';
import Theme from '../themes/getStyle.js';
import type { InspectaAppearanceProps, ResolvedInspectaLabels } from '../types.js';
import type { BuiltInScalarType } from '../valueAdapters/builtins.js';
import type { ResolvedNode } from '../valueAdapters/internalTypes.js';
import type { SemanticPresentation } from '../valueAdapters/types.js';
import { CheckCircle, Close, Lines, Pending } from './icons.js';
import { resolveMessage } from '../labels.js';

export interface DocumentValueEditorProps {
  readonly node: ResolvedNode;
  readonly draft: string;
  readonly error: string | null;
  readonly pending: boolean;
  readonly currentType: BuiltInScalarType | null;
  readonly selectedType: BuiltInScalarType | null;
  readonly multiline: boolean;
  readonly onDraftChange: (draft: string) => void;
  readonly onSelectedTypeChange: (type: BuiltInScalarType) => void;
  readonly onMultilineChange: (multiline: boolean) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
  readonly labels: ResolvedInspectaLabels;
}

export interface DocumentValuePresentationProps {
  readonly presentation: SemanticPresentation;
  readonly typeLabel?: string;
  readonly theme: InspectaAppearanceProps['theme'];
  readonly displayDataTypes: boolean;
  readonly collapseStringsAfterLength: InspectaAppearanceProps['collapseStringsAfterLength'];
  readonly hasValueSlot: boolean;
  readonly valueSlot: ReactNode;
  readonly onSelect?: () => void;
}

type SemanticThemeKey =
  | 'string'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'null'
  | 'date'
  | 'regexp'
  | 'function'
  | 'nan'
  | 'undefined';

function semanticThemeKey(presentation: SemanticPresentation): SemanticThemeKey {
  switch (presentation.kind) {
    case 'date':
    case 'regexp':
    case 'function':
    case 'nan':
    case 'undefined':
      return presentation.kind;
    default:
      switch (presentation.tone) {
        case 'string':
          return 'string';
        case 'number':
          return presentation.kind === 'number' && !/^-?\d+$/.test(presentation.summary)
            ? 'float'
            : 'integer';
        case 'boolean':
          return 'boolean';
        case 'null':
          return 'null';
        default:
          return 'string';
      }
  }
}

/**
 * scalar의 표시 슬롯을 한곳에 둔다. 실제 proposal 제출은 `onChange` 전환이
 * 소유하며, 이 컴포넌트는 그 전에도 codec/renderer가 공유하는 semantic presentation만
 * 렌더링한다.
 */
export function DocumentValuePresentation({
  presentation,
  typeLabel,
  theme,
  displayDataTypes,
  collapseStringsAfterLength,
  hasValueSlot,
  valueSlot,
  onSelect,
}: DocumentValuePresentationProps) {
  const [collapsed, setCollapsed] = useState(true);
  const canCollapse =
    presentation.kind === 'string' &&
    typeof collapseStringsAfterLength === 'number' &&
    presentation.summary.length > collapseStringsAfterLength;
  const summary =
    canCollapse && collapsed
      ? `${presentation.summary.substring(0, collapseStringsAfterLength)} ...`
      : presentation.summary;
  const value = hasValueSlot
    ? valueSlot
    : presentation.kind === 'string'
      ? `"${summary}"`
      : summary;

  return (
    <span className="document-value-editor" {...Theme(theme, 'variableValue')}>
      {displayDataTypes ? (
        <span className="data-type-label" {...Theme(theme, 'data-type-label')}>
          {typeLabel ?? presentation.typeLabel}
        </span>
      ) : null}
      <span
        className={`document-value document-value-${presentation.kind}`}
        onClick={() => {
          if (canCollapse) {
            setCollapsed((current) => !current);
          }
          onSelect?.();
        }}
        {...Theme(theme, semanticThemeKey(presentation))}
      >
        {value}
      </span>
      {presentation.detail === undefined ? null : (
        <span className="document-value-detail"> {presentation.detail}</span>
      )}
    </span>
  );
}

const DocumentValueEditor = forwardRef<HTMLInputElement | HTMLTextAreaElement, DocumentValueEditorProps>(
  function DocumentValueEditor(
    {
      node,
      draft,
      error,
      pending,
      currentType,
      selectedType,
      multiline,
      onDraftChange,
      onSelectedTypeChange,
      onMultilineChange,
      onSubmit,
      onCancel,
      labels,
    },
    ref,
  ) {
    const actions = useDocumentActions();
    const label = node.path.at(-1)?.label ?? 'root';
    const inputProps = {
      ref,
      'aria-label': labels.valueInput(label),
      value: draft,
      readOnly: pending,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        onDraftChange(event.currentTarget.value),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              onSubmit();
              return;
            }
            // multiline textarea에서는 일반 Enter가 줄바꿈이어야 하므로 제외한다.
            if (event.key === 'Enter' && !multiline && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSubmit();
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              onCancel();
            }
          },
    };
    return (
      <>
        {currentType === null || selectedType === null ? null : (
          <label className="document-edit-type">
            {labels.type}
            <select
              aria-label={labels.valueType(label)}
              value={selectedType}
              disabled={pending}
              onChange={(event) => onSelectedTypeChange(event.currentTarget.value as BuiltInScalarType)}
            >
              <option value="string">{labels.typeOption('string')}</option>
              <option value="number">{labels.typeOption('number')}</option>
              <option value="boolean">{labels.typeOption('boolean')}</option>
              <option value="null">{labels.typeOption('null')}</option>
            </select>
          </label>
        )}
        {selectedType === 'string' ? (
          <button
            type="button"
            className="document-edit-multiline-toggle"
            aria-expanded={multiline}
            aria-label={labels.multilineEdit}
            title={labels.multilineEdit}
            data-inspecta-icon="multiline"
            onClick={() => onMultilineChange(!multiline)}
            disabled={pending}
          >
            <Lines />
          </button>
        ) : null}
        {multiline ? (
          <textarea {...inputProps} ref={ref as Ref<HTMLTextAreaElement>} />
        ) : (
          <input {...inputProps} ref={ref as Ref<HTMLInputElement>} />
        )}
        <button
          type="button"
          className="document-edit-apply"
          aria-label={pending ? labels.saving : labels.apply}
          title={pending ? labels.saving : labels.apply}
          data-inspecta-icon="apply"
          onClick={onSubmit}
          disabled={actions.mutationPending}
        >
          {pending ? <Pending /> : <CheckCircle />}
        </button>
        <button
          type="button"
          className="document-edit-cancel"
          aria-label={labels.cancelEdit}
          title={labels.cancelEdit}
          data-inspecta-icon="cancel"
          onClick={onCancel}
        >
          <Close />
        </button>
        {error === null ? null : <span role="alert">{resolveMessage(error, labels)}</span>}
      </>
    );
  },
);

export default DocumentValueEditor;
