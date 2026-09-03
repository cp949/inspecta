import type { ChangeTransactionState } from "../changeTransactions/useChangeTransaction.js";
import type { InspectaAppearanceProps } from "../types.js";
import type {
  ResolvedChild,
  ResolvedNode,
  ValueSnapshot,
} from "../valueAdapters/internalTypes.js";
import type {
  DocumentPath,
  DocumentPathSegment,
} from "../valueAdapters/types.js";

/** 열린 collection의 실제 계산 보장 수준이다. */
export type PerformanceGrade =
  "bounded-random" | "bounded-sequential" | "eager-fallback";

export type ChildAccessRequest =
  | {
      readonly type: "range";
      readonly start: number;
      readonly count: number;
    }
  | { readonly type: "locate"; readonly segment: DocumentPathSegment };

export interface ChildAccessWorkBudget {
  readonly maxSteps: number;
}

export interface WorkBudget {
  readonly maxSteps: number;
}

export interface ChildAccessContinuation {
  continue(budget: ChildAccessWorkBudget): ChildAccessResult;
  cancel(): void;
}

export type ChildAccessResult =
  | { readonly status: "complete"; readonly children: readonly ResolvedChild[] }
  | {
      readonly status: "pending";
      readonly children: readonly ResolvedChild[];
      readonly continuation: ChildAccessContinuation;
    };

export interface ChildAccess {
  readonly performanceGrade: PerformanceGrade;
  readonly exactCount?: number;
  request(
    request: ChildAccessRequest,
    budget: ChildAccessWorkBudget,
  ): ChildAccessResult;
}

/** logical document occurrence와 array range group의 안정적인 snapshot-local identity다. */
export type ItemId = Readonly<{
  readonly kind: "document" | "array-group";
  readonly rawId: string;
}>;

export interface ProjectionInputs {
  readonly snapshot: ValueSnapshot<unknown>;
  readonly appearance: InspectaAppearanceProps;
  readonly viewportHeight: number;
  readonly transaction: ChangeTransactionState;
  readonly canChange?: boolean;
}

export type PinReason =
  "focus" | "form" | "transaction" | "terminal-error" | "focus-recovery";

export type TreeIntent =
  | {
      readonly type: "move";
      readonly direction: "up" | "down" | "home" | "end" | "right" | "left";
    }
  | { readonly type: "type-ahead"; readonly text: string }
  | { readonly type: "reset-type-ahead" }
  | { readonly type: "expand"; readonly id: ItemId; readonly expanded: boolean }
  | { readonly type: "activate"; readonly id: ItemId }
  | { readonly type: "set-active"; readonly id: ItemId }
  | { readonly type: "focus-actions"; readonly id: ItemId }
  | {
      readonly type: "focus-path";
      readonly path: DocumentPath;
      readonly activate: boolean;
    };

export interface FocusRequest {
  readonly generation: number;
  readonly id: ItemId;
  readonly activate: boolean;
  readonly target: "row" | "actions";
}

export interface ProjectedRowBase {
  readonly id: ItemId;
  readonly parent: ItemId | null;
  readonly depth: number;
  readonly siblingIndex: number;
  readonly label: string;
  readonly top: number;
  readonly estimatedHeight: number;
  readonly active: boolean;
  readonly expanded: boolean | undefined;
  readonly ariaPosInSet: number | undefined;
  readonly ariaSetSize: number | undefined;
  readonly detached: boolean;
}

export interface ProjectedDocumentRow extends ProjectedRowBase {
  readonly kind: "document";
  readonly path: DocumentPath;
  readonly node: ResolvedNode;
}

export interface ProjectedArrayGroupRow extends ProjectedRowBase {
  readonly kind: "array-group";
  readonly ownerPath: DocumentPath;
  readonly start: number;
  readonly end: number;
}

export type ProjectedRow = ProjectedDocumentRow | ProjectedArrayGroupRow;

export interface ProjectionFrame {
  readonly revision: number;
  readonly inputGeneration: number;
  readonly rows: readonly ProjectedRow[];
  readonly totalHeight: number;
  readonly extent: "exact" | "estimated";
  readonly busy: false | "indexing" | "seeking" | "type-ahead";
  readonly performanceGrade: PerformanceGrade;
  readonly focusRequest: FocusRequest | null;
}

export type ProjectionEvent =
  | {
      readonly type: "replace-inputs";
      readonly inputs: ProjectionInputs;
      readonly focusRecoveredActive?: boolean;
    }
  | {
      readonly type: "viewport";
      readonly scrollTop: number;
      readonly height: number;
    }
  | {
      readonly type: "measure";
      readonly revision: number;
      readonly rows: readonly {
        readonly id: ItemId;
        readonly height: number;
      }[];
    }
  | { readonly type: "intent"; readonly intent: TreeIntent }
  | {
      readonly type: "mounted";
      readonly id: ItemId;
      readonly mounted: boolean;
    }
  | {
      readonly type: "pin";
      readonly id: ItemId;
      readonly reason: PinReason;
      readonly pinned: boolean;
    }
  | {
      readonly type: "transaction";
      readonly transaction: ChangeTransactionState;
    };

export interface VisibleTreeProjection {
  read(): ProjectionFrame;
  send(event: ProjectionEvent): void;
  subscribe(listener: () => void): () => void;
}

export interface VirtualLayoutRow {
  readonly index: number;
  readonly id: ItemId;
  readonly estimatedHeight: number;
}

export interface VirtualLayoutSource {
  readonly rowCount: number;
  /**
   * 현재 window와 pin으로 먼저 resolve된 logical index에만 호출된다.
   *
   * **purity 불변식**: 같은 `VirtualLayoutSource` 인스턴스가 같은 revision으로
   * layout에 연결돼 있는 동안, 같은 `index`에 대한 `rowAt` 호출 결과의 `id`는
   * 항상 같아야 한다(현재 구현은 `id`만 캐싱·재사용한다 — `estimatedHeight`는
   * 이 layout 구현에서 읽히지 않고 실제 row 높이는 `measure`로 전달된 실측치나
   * `estimate` 상수에서만 나온다). `createDeterministicVirtualLayout`은 이미
   * resolve한 index를 다시 읽지 않고 캐시된 `id`를 재사용해 "새로 진입한 index만
   * 다시 읽는다"는 성능 계약을 지키므로, source/revision을 교체하지 않은 채로
   * 같은 index의 `id`를 바꾸면 이 캐시가 stale한 값을 계속 내보낸다. `id`를
   * 바꿔야 하면 반드시 새 `VirtualLayoutSource` 인스턴스와 새 revision으로
   * `replaceSource`를 호출해야 한다.
   */
  rowAt(index: number): VirtualLayoutRow;
}

export type VirtualLayoutEffect =
  | { readonly type: "set-scroll-top"; readonly value: number }
  | { readonly type: "adjust-scroll-top"; readonly delta: number };

export interface VirtualLayoutEffectSink {
  apply(effect: VirtualLayoutEffect): void;
}

export interface VirtualLayoutSnapshot {
  readonly rows: readonly {
    readonly index: number;
    readonly id: ItemId;
    readonly top: number;
    readonly height: number;
  }[];
  readonly totalHeight: number;
  readonly extent: "exact" | "estimated";
  readonly anchor: {
    readonly index: number;
    readonly id: ItemId;
    readonly offset: number;
  } | null;
}

/** layout adapter가 실제로 적용하는 package-owned mutation이다. */
export type VirtualLayoutMutation =
  | {
      readonly type: "replace-source";
      readonly revision: number;
      readonly source: VirtualLayoutSource;
      readonly pinnedIndices: readonly number[];
    }
  | {
      readonly type: "set-viewport";
      readonly viewport: { readonly scrollTop: number; readonly height: number };
    }
  | {
      readonly type: "measure";
      readonly revision: number;
      readonly rows: readonly {
        readonly index: number;
        readonly id: ItemId;
        readonly height: number;
      }[];
    }
  | { readonly type: "scroll-to-index"; readonly index: number };

/** 하나 이상의 mutation을 부작용 없이 선행 계산할 연산이다. */
export type VirtualLayoutOperation =
  | VirtualLayoutMutation
  | {
      readonly type: "batch";
      readonly operations: readonly VirtualLayoutMutation[];
    };

/** 연산이 source에서 읽을 index와 선택적인 scroll 위치다. */
export interface VirtualLayoutPlan {
  readonly indices: readonly number[];
  readonly scrollTop?: number;
}

export interface VirtualLayout {
  /** 다음 mutation이 요청할 source index를 부작용 없이 반환한다. */
  plan(operation: VirtualLayoutOperation): VirtualLayoutPlan;
  replaceSource(
    revision: number,
    source: VirtualLayoutSource,
    pinnedIndices: readonly number[],
  ): void;
  setViewport(viewport: {
    readonly scrollTop: number;
    readonly height: number;
  }): void;
  measure(
    revision: number,
    rows: readonly {
      readonly index: number;
      readonly id: ItemId;
      readonly height: number;
    }[],
  ): void;
  scrollToIndex(index: number): void;
  read(): VirtualLayoutSnapshot;
}
