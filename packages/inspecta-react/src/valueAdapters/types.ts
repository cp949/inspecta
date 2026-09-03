import type { ReactNode } from 'react';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type DocumentPath = readonly DocumentPathSegment[];

export type DocumentPathSegment =
  | { readonly kind: 'property'; readonly key: string; readonly label: string }
  | { readonly kind: 'symbol'; readonly id: string; readonly label: string }
  | { readonly kind: 'index'; readonly index: number; readonly label: string }
  | {
      readonly kind: 'entry';
      readonly adapterId: string;
      readonly id: string;
      readonly label: string;
    };

export type ParentKind = 'scalar' | 'collection' | 'opaque' | 'invalid' | null;

export interface MatchContext {
  readonly path: DocumentPath;
  readonly parentKind: ParentKind;
}

export interface PresentContext extends MatchContext {
  readonly snapshotId: symbol;
}

export interface SemanticPresentation {
  readonly status: 'ready' | 'opaque' | 'invalid';
  readonly shape: 'scalar' | 'collection';
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?:
    | 'neutral'
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'muted'
    | 'warning'
    | 'error';
}

export interface ReferencePresentation {
  readonly status: 'reference';
  readonly referenceKind: 'circular' | 'shared';
  readonly target: DocumentPath;
  readonly summary: string;
}

export interface SemanticRendererProps {
  readonly presentation: SemanticPresentation;
  readonly path: DocumentPath;
}

export interface ChildReplacement<Parent> {
  readonly replace: (nextChild: unknown) => Parent;
}

export interface DocumentChild<Parent> {
  readonly segment: DocumentPathSegment;
  readonly value: unknown;
  readonly replacement?: ChildReplacement<Parent>;
}

export interface ChildFactory<Parent> {
  property(
    key: string,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  symbol(
    key: symbol,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  index(
    index: number,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  entry(
    token: unknown,
    label: string,
    value: unknown,
    options?: { readonly replace?: (next: unknown) => Parent },
  ): DocumentChild<Parent>;
}

export type DecodeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export interface EditCodec<T> {
  readonly format: (value: T) => string;
  readonly parse: (input: string) => DecodeResult<T>;
}

export interface PresentationInput {
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?: SemanticPresentation['tone'];
}

export interface CollectionPresentationInput extends PresentationInput {
  readonly delimiters?: readonly [open: string, close: string];
}

export type AdapterPhase =
  | 'configure'
  | 'match'
  | 'present'
  | 'children'
  | 'copy'
  | 'edit-format'
  | 'edit-parse'
  | 'render';

export interface AdapterDiagnostic {
  readonly adapterId: string | null;
  readonly phase: AdapterPhase;
  readonly path: DocumentPath;
  readonly code:
    | 'DUPLICATE_ADAPTER_ID'
    | 'RESERVED_ADAPTER_ID'
    | 'ADAPTER_THROW'
    | 'ASYNC_RESULT'
    | 'INVALID_RESULT'
    | 'DUPLICATE_CHILD_SEGMENT'
    | 'UNREADABLE_VALUE';
  readonly cause?: unknown;
}

declare const adapterBrand: unique symbol;

export interface ValueAdapter<T = unknown, Id extends string = string> {
  readonly id: Id;
  readonly [adapterBrand]: T;
}

export interface MatchStage<Id extends string> {
  when<T>(guard: (value: unknown, context: MatchContext) => value is T): ShapeStage<Id, T>;
  forClass<T>(ctor: abstract new (...args: never[]) => T): ShapeStage<Id, T>;
}

export interface ShapeStage<Id extends string, T> {
  scalar(
    present: (value: T, context: PresentContext) => PresentationInput,
  ): ScalarAdapterBuilder<Id, T>;
  collection(
    present: (value: T, context: PresentContext) => CollectionPresentationInput,
    children: (value: T, child: ChildFactory<T>) => Iterable<DocumentChild<T>>,
  ): CollectionAdapterBuilder<Id, T>;
  opaque(
    present: (value: T, context: PresentContext) => PresentationInput,
  ): TerminalAdapterBuilder<Id, T>;
}

export interface TerminalAdapterBuilder<Id extends string, T> {
  strictJson(project: (value: T) => JsonValue): TerminalAdapterBuilder<Id, T>;
  hideRawSelection(): TerminalAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): TerminalAdapterBuilder<Id, T>;
  build(): ValueAdapter<T, Id>;
}

export interface ScalarAdapterBuilder<
  Id extends string,
  T,
> extends TerminalAdapterBuilder<Id, T> {
  strictJson(project: (value: T) => JsonValue): ScalarAdapterBuilder<Id, T>;
  hideRawSelection(): ScalarAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): ScalarAdapterBuilder<Id, T>;
  edit(codec: EditCodec<T>): ScalarAdapterBuilder<Id, T>;
}

export interface CollectionAdapterBuilder<
  Id extends string,
  T,
> extends TerminalAdapterBuilder<Id, T> {
  strictJson(project: (value: T) => JsonValue): CollectionAdapterBuilder<Id, T>;
  hideRawSelection(): CollectionAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): CollectionAdapterBuilder<Id, T>;
}
