import './styles.css';

export { Inspecta, Inspecta as default } from './Inspecta.js';
export { valueAdapter } from './valueAdapters/builder.js';
export { useJsonSearch } from './useJsonSearch.js';
export type {
  InspectaProps,
  InspectaLabels,
  InspectaHandle,
  CollapsedFieldProps,
  SelectionEvent,
  ChangeEvent,
  ChangeDecision,
  ChangeTransactionContext,
  ChangeHandler,
  TypeDefaultValue,
  ThemeObject,
  ThemeKeys,
  SearchMatch,
  UseJsonSearchOptions,
  UseJsonSearchResult,
  VirtualizationOptions,
} from './types.js';
export type {
  ValueAdapter,
  DocumentPath,
  DocumentPathSegment,
  SemanticPresentation,
  ReferencePresentation,
  AdapterDiagnostic,
} from './valueAdapters/types.js';
export type { CopyFormat, CopyResult } from './valueAdapters/copy.js';
