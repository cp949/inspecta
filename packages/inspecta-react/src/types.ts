import type * as React from 'react';
import type { CopyFormat, CopyResult } from './valueAdapters/copy.js';
import type { DocumentSearchMatch } from './valueAdapters/search.js';
import type {
  AdapterDiagnostic,
  DocumentPath,
  ReferencePresentation,
  SemanticPresentation,
  ValueAdapter,
} from './valueAdapters/types.js';

/** Document Value와 독립적인 기존 표시 설정이다. */
export interface InspectaAppearanceProps {
  /** 루트 노드 이름. null 또는 false면 이름 없음. 기본값: "root" */
  name?: string | null | false;
  /** base-16 테마 이름 또는 커스텀 테마 객체. 기본값: "inspecta-default" */
  theme?: ThemeKeys | ThemeObject;
  /** 컨테이너 style. 테마보다 우선 적용. */
  style?: React.CSSProperties;
  /** 펼침/접힘 아이콘 스타일. 기본값: "triangle" */
  iconStyle?: 'circle' | 'triangle' | 'square';
  /** 중첩 들여쓰기 폭. 기본값: 4 */
  indentWidth?: number;
  /** true면 전체 접힘. 정수면 해당 depth부터 접힘. 기본값: false */
  collapsed?: boolean | number;
  /** 정수면 해당 길이 이후 문자열을 잘라 표시. 기본값: false */
  collapseStringsAfterLength?: number | false;
  /** 객체/배열별 기본 접힘 여부를 결정하는 콜백. 기본값: false */
  shouldCollapse?: false | ((field: CollapsedFieldProps) => boolean);
  /** 정수면 해당 개수 단위로 배열을 그룹핑. 기본값: 100 */
  groupArraysAfterLength?: number;
  /** true면 객체/배열에 크기 라벨 표시. 기본값: true */
  displayObjectSize?: boolean;
  /** true면 값 앞에 데이터 타입 라벨 표시. 기본값: true */
  displayDataTypes?: boolean;
  /** false면 키의 따옴표 생략. 기본값: true */
  quotesOnKeys?: boolean;
  /** false가 아니면 배열 인덱스 키를 표시. 기본값: true. (원본 defaultProps에는 있었으나 index.d.ts에는 누락되어 있던 항목) */
  displayArrayKey?: boolean;
  /** 검증 실패 시 표시할 메시지. 기본값: "Validation Error" */
  validationMessage?: string;
  /** true면 객체 키를 정렬. 기본값: false */
  sortKeys?: boolean;
  /** 키 추가 시 기본값으로 사용. 기본값: null */
  defaultValue?: TypeDefaultValue | TypeDefaultValue[] | null;
  /**
   * tree root(`role="tree"`)의 `aria-label`. 기본값: 유효한 `name`(root 이름)이 있으면
   * 그 값, 없으면("name"이 null/false) `"JSON tree"`.
   */
  ariaLabel?: string;
  /** 라이브러리 소유 UI/접근성 문자열의 부분 override. 기본값은 영어다. */
  labels?: InspectaLabels;
}

export interface InspectaUiLabels {
  copy: (label: string) => string;
  copyTitle: string;
  copyAs: (format: string) => string;
  copied: string;
  copyFailed: string;
  clipboardWriteFailed: string;
  type: string;
  multilineEdit: string;
  saving: string;
  apply: string;
  cancelEdit: string;
  edit: (label: string) => string;
  delete: (label: string) => string;
  addItem: (label: string) => string;
  select: (label: string) => string;
  expand: (label: string) => string;
  collapse: (label: string) => string;
  cancelChange: string;
  dismissChangeError: string;
  newKey: string;
  applyAdd: string;
  cancelAdd: string;
  savingEdit: string;
  savingItem: string;
  savingChange: string;
  deleting: string;
  transactionError: (
    kind: 'replace' | 'insert' | 'remove',
    status: 'rejected' | 'failed',
  ) => string;
  dismissEditError: string;
  dismissAddError: string;
  dismissDeleteError: string;
  index: (range: string) => string;
  indexToggle: (range: string, expanded: boolean) => string;
  valueType: (label: string) => string;
  typeOption: (type: 'string' | 'number' | 'boolean' | 'null') => string;
  /** 편집 모드 값 입력(input/textarea) 자체의 aria-label. */
  valueInput: (label: string) => string;
}

export type BuiltInTypeLabelKey =
  | 'null'
  | 'boolean'
  | 'string'
  | 'nan'
  | 'infinity'
  | 'number'
  | 'bigint'
  | 'undefined'
  | 'symbol'
  | 'array'
  | 'map'
  | 'set'
  | 'arrayBuffer'
  | 'dataView'
  | 'typedArray'
  | 'regexp'
  | 'date'
  | 'function'
  | 'error'
  | 'url'
  | 'object'
  | 'invalid';

export type InspectaMessageCode =
  | 'readOnly'
  | 'invalidInput'
  | 'invalidBoolean'
  | 'invalidNumber'
  | 'invalidNull'
  | 'invalidDate'
  | 'invalidRegExp'
  | 'invalidBigInt'
  | 'staleSnapshot'
  | 'unwritableAncestor';

export interface InspectaLabels {
  readonly ui?: Partial<InspectaUiLabels>;
  readonly typeLabels?: Partial<Record<BuiltInTypeLabelKey, string>>;
  readonly messages?: (code: InspectaMessageCode, fallback: string) => string;
}

export interface ResolvedInspectaLabels extends InspectaUiLabels {
  readonly typeLabels: Readonly<Partial<Record<BuiltInTypeLabelKey, string>>>;
  readonly messages: (code: InspectaMessageCode, fallback: string) => string;
}

export interface SelectionEvent {
  readonly path: DocumentPath;
  readonly adapterId: string;
  readonly presentation: SemanticPresentation | ReferencePresentation;
  readonly raw:
    | { readonly available: true; readonly value: unknown }
    | { readonly available: false };
}

export interface ChangeEvent<Root> {
  readonly kind: 'replace' | 'insert' | 'remove';
  readonly path: DocumentPath;
  readonly adapterId: string;
  readonly previousRoot: Root;
  readonly nextRoot: Root;
  readonly previousValue?: unknown;
  readonly nextValue?: unknown;
}

export type ChangeDecision =
  | void
  | false
  | { readonly status: 'accepted' }
  | { readonly status: 'rejected'; readonly message?: string };

export interface ChangeTransactionContext {
  readonly signal: AbortSignal;
}

export type ChangeHandler<Root> = (
  event: ChangeEvent<Root>,
  context: ChangeTransactionContext,
) => ChangeDecision | PromiseLike<ChangeDecision>;

export interface CopyConfiguration {
  readonly defaultFormat?: CopyFormat;
  readonly allowAlternateFormat?: boolean;
  readonly includeExpandedDetails?: boolean;
  readonly onCopy?: (result: CopyResult) => void;
}

export interface VirtualizationOptions {
  /** Viewer-owned internal scroll viewport height in CSS pixels. */
  readonly height: number;
}

/** 모든 Document Value를 받는 major-version 공개 계약이다. */
export interface InspectaProps<Root = unknown> extends InspectaAppearanceProps {
  readonly value: Root;
  readonly virtualization?: false | VirtualizationOptions;
  readonly adapters?: readonly ValueAdapter[];
  readonly copy?: false | CopyConfiguration;
  readonly onSelect?: (event: SelectionEvent) => void;
  readonly onChange?: ChangeHandler<Root>;
  readonly onAdapterDiagnostic?: (diagnostic: AdapterDiagnostic) => void;
}

/** `Inspecta`의 imperative ref로 노출되는 API다. */
export interface InspectaHandle {
  /**
   * `path`의 모든 조상을 펼치고(이미 펼쳐져 있어도 안전) target이 mount되면 focus를
   * 옮긴다. `actions.canSelect`가 true면(즉 `onSelect` prop이 있으면) target에 대해
   * activation(`onSelect`)까지 함께 트리거한다. 존재하지 않는 path는 안전하게 no-op이다.
   * `path`가 reference(공유/순환 참조) 노드로 판정되면 그 canonical occurrence로
   * 정규화된 뒤 이동한다 — `useJsonSearch`처럼 렌더와 다른 snapshot 인스턴스가 계산한
   * path를 넘겨도 안전하다(canonical/reference 배정은 snapshot 인스턴스별로 독립적이다).
   */
  readonly expandAndFocusPath: (path: DocumentPath) => void;
}

/** `useJsonSearch`가 반환하는 검색 결과 한 건이다. `searchDocumentMatches`의 결과를 그대로 재노출한다. */
export type SearchMatch = DocumentSearchMatch;

/** `useJsonSearch`의 선택 옵션이다. */
export interface UseJsonSearchOptions {
  /** key/value 매칭 범위를 좁힌다. 생략하면 둘 다 매칭한다. */
  readonly fields?: readonly ('key' | 'value')[];
  /** `Inspecta sortKeys`와 같은 값을 넘기면 검색 DFS도 실제 object 표시 순서를 따른다. */
  readonly sortKeys?: boolean;
  /** 검색 전용 snapshot에서 발생한 adapter 실패를 보고한다. */
  readonly onAdapterDiagnostic?: (diagnostic: AdapterDiagnostic) => void;
}

/** `useJsonSearch` 훅의 반환 값이다. */
export interface UseJsonSearchResult {
  /** 현재 query에 대한 전체 매치 목록(`options.fields` 필터 적용 후). */
  readonly matches: readonly SearchMatch[];
  /** 현재 선택된 match의 index. 매치가 없으면 -1. */
  readonly currentIndex: number;
  /** 다음 match로 이동한다(마지막에서 호출하면 0번째로 wrap-around). */
  readonly next: () => void;
  /** 이전 match로 이동한다(0번째에서 호출하면 마지막으로 wrap-around). */
  readonly previous: () => void;
  /** 지정한 index의 match로 정확히 이동한다. 범위 밖 index는 조용히 무시한다. */
  readonly goTo: (index: number) => void;
}

export interface CollapsedFieldProps {
  name: string | null;
  src: object;
  type: 'array' | 'object';
  namespace: Array<string | null>;
}

export type TypeDefaultValue = string | number | boolean | object;

export interface ThemeObject {
  base00: string;
  base01: string;
  base02: string;
  base03: string;
  base04: string;
  base05: string;
  base06: string;
  base07: string;
  base08: string;
  base09: string;
  base0A: string;
  base0B: string;
  base0C: string;
  base0D: string;
  base0E: string;
  base0F: string;
}

export type ThemeKeys =
  | 'apathy'
  | 'apathy:inverted'
  | 'ashes'
  | 'bespin'
  | 'brewer'
  | 'bright:inverted'
  | 'bright'
  | 'chalk'
  | 'codeschool'
  | 'colors'
  | 'eighties'
  | 'embers'
  | 'flat'
  | 'google'
  | 'grayscale'
  | 'grayscale:inverted'
  | 'greenscreen'
  | 'harmonic'
  | 'hopscotch'
  | 'isotope'
  | 'marrakesh'
  | 'mocha'
  | 'monokai'
  | 'ocean'
  | 'paraiso'
  | 'pop'
  | 'railscasts'
  | 'inspecta-default'
  | 'shapeshifter'
  | 'shapeshifter:inverted'
  | 'solarized'
  | 'summerfruit'
  | 'summerfruit:inverted'
  | 'threezerotwofour'
  | 'tomorrow'
  | 'tube'
  | 'twilight';
