import type { ReactNode } from 'react';
import type {
  CollectionAdapterBuilder,
  CollectionPresentationInput,
  EditCodec,
  JsonValue,
  MatchContext,
  MatchStage,
  PresentationInput,
  PresentContext,
  ScalarAdapterBuilder,
  SemanticRendererProps,
  ShapeStage,
  TerminalAdapterBuilder,
  ValueAdapter,
} from './types.js';
import {
  compiledAdapterSymbol,
  type CompiledCollectionShape,
  type CompiledOpaqueShape,
  type CompiledScalarShape,
  type CompiledShape,
  type CompiledValueAdapter,
  type InternalValueAdapter,
} from './internalTypes.js';

const RESERVED_ADAPTER_ID_PREFIX = 'inspecta.';

interface TerminalBuilderState<Id extends string, T, Shape extends CompiledShape<T>> {
  readonly id: Id;
  readonly match: (value: unknown, context: MatchContext) => value is T;
  readonly shape: Shape;
  readonly strictJson?: (value: T) => JsonValue;
  readonly exposeRaw: boolean;
  readonly renderer?: (props: SemanticRendererProps) => ReactNode;
}

function validateAdapterId(id: string): void {
  if (id.trim().length === 0) {
    throw new Error('adapter ID must be non-empty');
  }
  if (id.startsWith(RESERVED_ADAPTER_ID_PREFIX)) {
    throw new Error(`adapter ID must not use the reserved "${RESERVED_ADAPTER_ID_PREFIX}" prefix`);
  }
}

function createTerminalState<Id extends string, T, Shape extends CompiledShape<T>>(
  state: TerminalBuilderState<Id, T, Shape>,
): TerminalBuilderState<Id, T, Shape> {
  return Object.freeze(state);
}

function freezeCompiledShape<T>(shape: CompiledShape<T>): CompiledShape<T> {
  if (shape.kind === 'scalar' && shape.edit !== undefined) {
    return Object.freeze({
      ...shape,
      edit: Object.freeze(shape.edit),
    }) as unknown as CompiledShape<T>;
  }
  return Object.freeze(shape) as unknown as CompiledShape<T>;
}

function buildAdapter<Id extends string, T, Shape extends CompiledShape<T>>(
  state: TerminalBuilderState<Id, T, Shape>,
): ValueAdapter<T, Id> {
  validateAdapterId(state.id);
  const compiled = Object.freeze({
    id: state.id,
    match: state.match,
    shape: freezeCompiledShape(state.shape),
    strictJson: state.strictJson,
    exposeRaw: state.exposeRaw,
    renderer: state.renderer,
  }) as CompiledValueAdapter<T>;
  const adapter = { id: state.id } as InternalValueAdapter<T> & { readonly id: Id };
  Object.defineProperty(adapter, compiledAdapterSymbol, {
    value: compiled,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(adapter) as ValueAdapter<T, Id>;
}

function withTerminalOptions<Id extends string, T, Shape extends CompiledShape<T>>(
  state: TerminalBuilderState<Id, T, Shape>,
) {
  return {
    strictJson(project: (value: T) => JsonValue) {
      return createTerminalState({
        ...state,
        strictJson: project,
      });
    },
    hideRawSelection() {
      return createTerminalState({
        ...state,
        exposeRaw: false,
      });
    },
    renderer(render: (props: SemanticRendererProps) => ReactNode) {
      return createTerminalState({
        ...state,
        renderer: render,
      });
    },
  };
}

function createTerminalBuilder<Id extends string, T, Shape extends CompiledShape<T>>(
  state: TerminalBuilderState<Id, T, Shape>,
): TerminalAdapterBuilder<Id, T> {
  const builder = {
    strictJson(project: (value: T) => JsonValue) {
      return createTerminalBuilder(withTerminalOptions(state).strictJson(project));
    },
    hideRawSelection() {
      return createTerminalBuilder(withTerminalOptions(state).hideRawSelection());
    },
    renderer(render: (props: SemanticRendererProps) => ReactNode) {
      return createTerminalBuilder(withTerminalOptions(state).renderer(render));
    },
    build() {
      return buildAdapter(state);
    },
  } satisfies TerminalAdapterBuilder<Id, T>;
  return Object.freeze(builder);
}

function createScalarBuilder<Id extends string, T>(
  state: TerminalBuilderState<Id, T, CompiledScalarShape<T>>,
): ScalarAdapterBuilder<Id, T> {
  const builder = {
    strictJson(project: (value: T) => JsonValue) {
      return createScalarBuilder(withTerminalOptions(state).strictJson(project));
    },
    hideRawSelection() {
      return createScalarBuilder(withTerminalOptions(state).hideRawSelection());
    },
    renderer(render: (props: SemanticRendererProps) => ReactNode) {
      return createScalarBuilder(withTerminalOptions(state).renderer(render));
    },
    edit(codec: EditCodec<T>) {
      return createScalarBuilder(
        createTerminalState({
          ...state,
          shape: Object.freeze({
            ...state.shape,
            edit: codec,
          }),
        }),
      );
    },
    build() {
      return buildAdapter(state);
    },
  } satisfies ScalarAdapterBuilder<Id, T>;
  return Object.freeze(builder);
}

function createCollectionBuilder<Id extends string, T>(
  state: TerminalBuilderState<Id, T, CompiledCollectionShape<T>>,
): CollectionAdapterBuilder<Id, T> {
  const builder = {
    strictJson(project: (value: T) => JsonValue) {
      return createCollectionBuilder(withTerminalOptions(state).strictJson(project));
    },
    hideRawSelection() {
      return createCollectionBuilder(withTerminalOptions(state).hideRawSelection());
    },
    renderer(render: (props: SemanticRendererProps) => ReactNode) {
      return createCollectionBuilder(withTerminalOptions(state).renderer(render));
    },
    build() {
      return buildAdapter(state);
    },
  } satisfies CollectionAdapterBuilder<Id, T>;
  return Object.freeze(builder);
}

function createShapeStage<Id extends string, T>(
  id: Id,
  match: (value: unknown, context: MatchContext) => value is T,
): ShapeStage<Id, T> {
  const stage = {
    scalar(present: (value: T, context: PresentContext) => PresentationInput) {
      return createScalarBuilder(
        createTerminalState({
          id,
          match,
          shape: Object.freeze({
            kind: 'scalar',
            present,
          }),
          exposeRaw: true,
        }),
      );
    },
    collection(
      present: (value: T, context: PresentContext) => CollectionPresentationInput,
      children: CompiledCollectionShape<T>['children'],
    ) {
      return createCollectionBuilder(
        createTerminalState({
          id,
          match,
          shape: Object.freeze({
            kind: 'collection',
            present,
            children,
          }),
          exposeRaw: true,
        }),
      );
    },
    opaque(present: (value: T, context: PresentContext) => PresentationInput) {
      return createTerminalBuilder(
        createTerminalState({
          id,
          match,
          shape: Object.freeze({
            kind: 'opaque',
            present,
          }) as CompiledOpaqueShape<T>,
          exposeRaw: true,
        }),
      );
    },
  } satisfies ShapeStage<Id, T>;
  return Object.freeze(stage);
}

export function valueAdapter<const Id extends string>(id: Id): MatchStage<Id> {
  validateAdapterId(id);
  const stage = {
    when<T>(guard: (value: unknown, context: MatchContext) => value is T) {
      return createShapeStage(id, guard);
    },
    forClass<T>(ctor: abstract new (...args: never[]) => T) {
      return createShapeStage(id, (value): value is T => value instanceof ctor);
    },
  } satisfies MatchStage<Id>;
  return Object.freeze(stage);
}
