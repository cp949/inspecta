import type { ReactNode } from "react";
import type { ChildAccess } from "../visibleTree/types.js";
import type {
  AdapterDiagnostic,
  ChildFactory,
  ChildReplacement,
  CollectionPresentationInput,
  DocumentPath,
  DocumentPathSegment,
  DocumentChild,
  EditCodec,
  JsonValue,
  MatchContext,
  ParentKind,
  PresentationInput,
  PresentContext,
  ReferencePresentation,
  SemanticPresentation,
  SemanticRendererProps,
  ValueAdapter,
} from "./types.js";

export interface CompiledScalarShape<T> {
  readonly kind: "scalar";
  readonly present: (value: T, context: PresentContext) => PresentationInput;
  readonly edit?: EditCodec<T>;
}

export interface CompiledCollectionShape<T> {
  readonly kind: "collection";
  readonly present: (
    value: T,
    context: PresentContext,
  ) => CollectionPresentationInput;
  readonly children: (
    value: T,
    child: ChildFactory<T>,
  ) => Iterable<DocumentChild<T>>;
}

export interface CompiledOpaqueShape<T> {
  readonly kind: "opaque";
  readonly present: (value: T, context: PresentContext) => PresentationInput;
}

export type CompiledShape<T> =
  CompiledScalarShape<T> | CompiledCollectionShape<T> | CompiledOpaqueShape<T>;

export interface BuiltInSemanticCapabilities {
  readonly strictJson:
    "null" | "boolean" | "string" | "number" | "array" | "object" | "none";
  readonly collection: "array" | "object" | "map" | "set" | "indexed" | null;
  readonly mutation: "array" | "object" | null;
  readonly detail: "function" | "error" | null;
}

export const compiledAdapterSymbol: unique symbol = Symbol.for(
  "@cp949/inspecta-react/compiled-value-adapter/v1",
);

export interface CompiledValueAdapter<T> {
  readonly id: string;
  readonly match: (value: unknown, context: MatchContext) => value is T;
  readonly shape: CompiledShape<T>;
  readonly strictJson?: (value: T) => JsonValue;
  readonly exposeRaw: boolean;
  readonly renderer?: (props: SemanticRendererProps) => ReactNode;
  readonly builtIn?: BuiltInSemanticCapabilities;
}

export interface InternalValueAdapter<T = unknown> extends ValueAdapter<T> {
  readonly [compiledAdapterSymbol]: CompiledValueAdapter<T>;
}

export interface ResolvedNode {
  readonly path: DocumentPath;
  readonly value: unknown;
  readonly parentKind: ParentKind;
  readonly adapterId: string | null;
  readonly isBuiltIn?: boolean;
  readonly documentKind:
    "scalar" | "collection" | "opaque" | "invalid" | "reference";
  readonly presentation: SemanticPresentation | ReferencePresentation;
  readonly delimiters?: readonly [open: string, close: string];
  readonly compiledAdapter?: CompiledValueAdapter<unknown>;
  readonly adapterFailure?: Readonly<{
    phase: AdapterDiagnostic["phase"];
    code: AdapterDiagnostic["code"];
  }>;
}

export interface ResolvedChild {
  readonly segment: DocumentPathSegment;
  readonly path: DocumentPath;
  readonly node: ResolvedNode;
  readonly replacement?: ChildReplacement<unknown>;
}

export interface ChangeProposalEvent<Root> {
  readonly kind: "replace" | "insert" | "remove";
  readonly path: DocumentPath;
  readonly adapterId: string;
  readonly previousRoot: Root;
  readonly nextRoot: Root;
  readonly previousValue?: unknown;
  readonly nextValue?: unknown;
}

export type ChangeProposal<Root> =
  | ({ readonly ok: true } & ChangeProposalEvent<Root>)
  | {
      readonly ok: false;
      readonly kind: ChangeProposalEvent<Root>["kind"];
      readonly code:
        | "READ_ONLY"
        | "INVALID_INPUT"
        | "UNWRITABLE_ANCESTOR"
        | "STALE_SNAPSHOT";
      readonly path: DocumentPath;
      readonly message: string;
    };

export type ResolvedCollectionStructure =
  | { readonly kind: "array"; readonly length: number }
  | {
      readonly kind: "object";
      readonly slots: readonly (
        | { readonly kind: "child" }
        | { readonly kind: "omitted"; readonly path: DocumentPath }
      )[];
    }
  | { readonly kind: "other" }
  | { readonly kind: "unreadable"; readonly cause?: unknown };

export interface ValueSnapshot<Root> {
  readonly id: symbol;
  readonly rootValue: Root;
  resolve(
    value: unknown,
    path: DocumentPath,
    parentKind: ParentKind,
  ): ResolvedNode;
  resolvePath(path: DocumentPath): ResolvedNode | undefined;
  childAccess?(
    node: ResolvedNode,
    options: { readonly sortKeys: boolean },
  ): ChildAccess;
  children(node: ResolvedNode): readonly ResolvedChild[];
  collectionStructure(node: ResolvedNode): ResolvedCollectionStructure;
  reportCopyDiagnostic(
    node: ResolvedNode,
    code: AdapterDiagnostic["code"],
    cause?: unknown,
  ): void;
  reportAdapterFailure(
    node: ResolvedNode,
    phase: AdapterDiagnostic["phase"],
    code: AdapterDiagnostic["code"],
    cause?: unknown,
  ): void;
  reportRenderFailure(node: ResolvedNode, cause: unknown): void;
  getFailureRevision(): number;
  drainDiagnostics(): readonly AdapterDiagnostic[];
  /**
   * review 3차 재검토 fix(Important-1): `explore` 안에서 `resolve`/`resolvePath`/`children`
   * 호출로 새로 생긴 occurrence 캐시 항목과 canonical/reference 배정(`applyReference`의
   * "먼저 resolve된 경로가 canonical을 선점" 규칙)을 **즉시 확정하지 않고** 반환한다 —
   * 호출자가 나중에 `commit()`(그대로 확정, 아무 것도 되돌리지 않음) 또는 `rollback()`
   * (전부 되돌림)을 명시적으로 선택한다. 두 메서드 모두 최대 1회만 효과가 있다(먼저
   * 호출된 쪽이 이기고, 이후 호출은 아무 것도 하지 않는다).
   *
   * `result`(예: `ResolvedNode`)의 getter는 `rollback()` 이후에도 계속 유효하다 — getter가
   * Map을 다시 조회하는 대신 캐시 항목(cell) 객체를 직접 closure로 캡처하기 때문이다.
   *
   * 목적: 탐색적 조회(예: navigation 목적지를 찾으려고 조상을 따라 내려가는 탐색)가 실제로
   * 렌더에 반영될지는 탐색이 끝난 시점에 아직 알 수 없다 — target이 존재하지 않거나(즉시
   * `rollback()`), 이 탐색 결과가 이후 다른 요청에 superseded되거나(그 시점에 `rollback()`)
   * 무효화되면(그 시점에 `rollback()`) canonical/reference 선점이 실제 렌더와 무관하게
   * 영구히 남아 다른 위치의 렌더 결과를 오염시킨다. 반대로, target이 실제로 존재해 강제
   * 펼침으로 이어지는 성공 경로에서는 탐색 시점의 canonical 판정이 실제 렌더가 나중에
   * 그 경로를 방문할 때의 판정과 반드시 일치해야 한다(그러지 않으면 강제 펼침이 향하는
   * 목적지가 실제 렌더에서는 reference 뒤에 숨어버릴 수 있다) — 그래서 성공 경로에서는
   * target이 실제로 mount(관찰 가능한 도달)될 때까지 확정을 미루고 그때 `commit()`한다.
   */
  speculativelyExplore<T>(explore: () => T): SpeculativeExploration<T>;
  /**
   * `speculativelyExplore`로 탐색한 뒤 그 결과를 절대 확정하지 않을 순수 조회에 쓰는
   * 축약형이다 — `explore` 종료 즉시 무조건 `rollback()`한다.
   */
  exploreWithoutCommitting<T>(explore: () => T): T;
}

/** visible-tree projection만 소비하는 package-private 확장 snapshot 계약이다. */
export interface ChildAccessValueSnapshot<Root> extends ValueSnapshot<Root> {
  childAccess(
    node: ResolvedNode,
    options: { readonly sortKeys: boolean },
  ): ChildAccess;
}

/** review 3차 재검토 fix(Important-1): `speculativelyExplore`가 반환하는 지연 확정 핸들. */
export interface SpeculativeExploration<T> {
  readonly result: T;
  commit(): void;
  rollback(): void;
}
