import { createRef, StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import Inspecta from "../src/index.js";
import type { InspectaHandle, InspectaProps } from "../src/index.js";
import JsonViewer from "../src/components/JsonViewer.js";
import { JsonViewProviders } from "../src/context/JsonViewProviders.js";
import { createDeterministicVirtualLayout } from "../src/visibleTree/layout.js";
import { createVisibleTreeProjection } from "../src/visibleTree/projection.js";
import type {
  ChildAccess,
  ChildAccessRequest,
  ChildAccessResult,
} from "../src/visibleTree/types.js";
import { createValueSnapshot } from "../src/valueAdapters/snapshot.js";
import { valueAdapter } from "../src/valueAdapters/builder.js";
import {
  documentPathSegmentIdentityKey,
  formatDocumentPathIdentity,
} from "../src/valueAdapters/documentPath.js";
import type {
  ResolvedNode,
  SpeculativeExploration,
  ValueSnapshot,
} from "../src/valueAdapters/internalTypes.js";
import {
  completeSequentialSeek,
  createIndexedChildFixture,
  createIndexedProjection,
  createProjectionFor,
  createProjectionInputs,
  createSequentialProjection,
  focusPathEvent,
  logicalIndexOf,
  pathAt,
} from "./support/virtualization.js";

function childRequestIdentity(request: ChildAccessRequest): string {
  return request.type === "range"
    ? `range:${request.start}:${request.count}`
    : `locate:${documentPathSegmentIdentityKey(request.segment)}`;
}

function observeChildAccess<Root>(
  base: ValueSnapshot<Root>,
  generation: string,
  requests: string[],
) {
  return new Proxy(base, {
    get(target, property) {
      if (property !== "childAccess") {
        const current = Reflect.get(target, property, target);
        return typeof current === "function" ? current.bind(target) : current;
      }
      return (
        node: ResolvedNode,
        options: { sortKeys: boolean },
      ): ChildAccess => {
        const access = target.childAccess?.(node, options);
        if (access === undefined) throw new Error("childAccess가 필요하다.");
        return {
          ...access,
          request: (request, budget) => {
            requests.push(
              `${generation}|${formatDocumentPathIdentity(node.path)}|${childRequestIdentity(request)}`,
            );
            return access.request(request, budget);
          },
        };
      };
    },
  });
}

function observeExplorationLifecycle<Root>(
  base: ValueSnapshot<Root>,
  lifecycle: { commits: number; rollbacks: number },
): ValueSnapshot<Root> {
  return new Proxy(base, {
    get(target, property) {
      if (property !== "speculativelyExplore") {
        const current = Reflect.get(target, property, target);
        return typeof current === "function" ? current.bind(target) : current;
      }
      return <T,>(explore: () => T): SpeculativeExploration<T> => {
        const exploration = target.speculativelyExplore(explore);
        return {
          result: exploration.result,
          commit: () => {
            lifecycle.commits += 1;
            exploration.commit();
          },
          rollback: () => {
            lifecycle.rollbacks += 1;
            exploration.rollback();
          },
        };
      };
    },
  });
}

function renderJsonViewerWithActions<Root>(options: {
  value: Root;
  snapshot: ValueSnapshot<Root>;
  onSelect: NonNullable<InspectaProps<Root>["onSelect"]>;
  children: ReactNode;
}) {
  return render(
    <JsonViewProviders
      value={options.value}
      adaptersIdentity={[]}
      snapshot={options.snapshot}
      copy={false}
      onChange={undefined}
      onSelect={options.onSelect}
      onAdapterDiagnostic={undefined}
      validationMessage="Validation Error"
      defaultValue={null}
      onFailureRevisionChange={() => {}}
    >
      {options.children}
    </JsonViewProviders>,
  );
}

const TEST_APPEARANCE = {
  theme: "inspecta-default" as const,
  collapsed: false as const,
  iconStyle: "triangle" as const,
  indentWidth: 4,
  groupArraysAfterLength: 100,
};

/**
 * mounted registration(`registerMountedElement`)의 실제 부작용은
 * `resizeObserverRef.current.observe/unobserve` 호출이다 — production 내부
 * closure를 직접 spy할 수 없으므로 이 브라우저 API를 global stub으로 계수해
 * 실제 row mount/unmount 경로를 blackbox로 관찰한다.
 */
class CountingResizeObserver {
  static observeCalls = 0;
  static unobserveCalls = 0;
  observe(): void {
    CountingResizeObserver.observeCalls += 1;
  }
  unobserve(): void {
    CountingResizeObserver.unobserveCalls += 1;
  }
  disconnect(): void {}
}

function renderStrictVirtualViewer() {
  vi.useFakeTimers();
  CountingResizeObserver.observeCalls = 0;
  CountingResizeObserver.unobserveCalls = 0;
  vi.stubGlobal("ResizeObserver", CountingResizeObserver);
  const value = { items: new Uint32Array(1_000) };
  const base = createValueSnapshot(value);
  const childRequests: string[] = [];
  const lifecycle = { commits: 0, rollbacks: 0 };
  let focusDeliveries = 0;
  let selections = 0;
  const snapshot = observeExplorationLifecycle(
    observeChildAccess(base, "snapshot-1", childRequests),
    lifecycle,
  );
  const ref = createRef<InspectaHandle>();
  const screen = renderJsonViewerWithActions({
    value,
    snapshot,
    onSelect: () => {
      selections += 1;
    },
    children: (
      <StrictMode>
        <JsonViewer
          ref={ref}
          snapshot={snapshot}
          rootName="root"
          appearance={TEST_APPEARANCE}
          virtualization={{ height: 480 }}
        />
      </StrictMode>
    ),
  });
  screen.container.addEventListener("focusin", () => {
    focusDeliveries += 1;
  });
  return {
    settleReplay: () => act(() => vi.runAllTimersAsync()),
    reset: () => {
      childRequests.length = 0;
      lifecycle.commits = 0;
      lifecycle.rollbacks = 0;
      focusDeliveries = 0;
      selections = 0;
      CountingResizeObserver.observeCalls = 0;
      CountingResizeObserver.unobserveCalls = 0;
    },
    mountedTreeitemCount: () =>
      screen.container.querySelectorAll('[role="treeitem"]').length,
    navigateAndActivate: async () => {
      await act(async () =>
        ref.current?.expandAndFocusPath([
          { kind: "property", key: "items", label: "items" },
          { kind: "index", index: 500, label: "500" },
        ]),
      );
      await act(() => vi.runAllTimersAsync());
    },
    navigateToTerminalPath: async () => {
      await act(async () =>
        ref.current?.expandAndFocusPath([
          { kind: "property", key: "items", label: "items" },
          { kind: "index", index: 2_000, label: "2000" },
        ]),
      );
      await act(() => vi.runAllTimersAsync());
    },
    counters: () => ({
      childRequests,
      lifecycle,
      focusDeliveries,
      selections,
      registrations: {
        observe: CountingResizeObserver.observeCalls,
        unobserve: CountingResizeObserver.unobserveCalls,
      },
    }),
  };
}

describe("virtual tree logical interaction", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("StrictMode replay 뒤 navigation request는 snapshot·parent·request별 한 번이며 terminal 탐색을 rollback한다", async () => {
    const view = renderStrictVirtualViewer();
    await view.settleReplay();
    view.reset();
    await view.navigateAndActivate();
    const successful = view.counters();
    expect(successful.childRequests).toContain(
      'snapshot-1|["property","items"]|locate:["index",500]',
    );
    expect(new Set(successful.childRequests).size).toBe(
      successful.childRequests.length,
    );
    expect(successful.lifecycle.commits).toBe(1);
    expect(successful.lifecycle.rollbacks).toBe(0);
    expect(successful.focusDeliveries).toBe(1);
    expect(successful.selections).toBe(1);
    // mounted registration(ResizeObserver observe/unobserve)이 실제 mount된
    // treeitem 수와 정확히 balance돼야 한다 — StrictMode replay가 등록을
    // 중복시키면 이 net 값이 실제 DOM row 수와 어긋난다(PIT-004).
    expect(
      successful.registrations.observe - successful.registrations.unobserve,
    ).toBe(view.mountedTreeitemCount());

    view.reset();
    await view.navigateToTerminalPath();
    const terminal = view.counters();
    expect(terminal.lifecycle.commits).toBe(0);
    expect(terminal.lifecycle.rollbacks).toBe(1);
    expect(terminal.focusDeliveries).toBe(0);
    expect(terminal.selections).toBe(0);
  });

  it("StrictMode replay 뒤 custom collection adapter의 match/present/children은 실제 navigation에서 parent별로 중복 호출되지 않는다", async () => {
    vi.useFakeTimers();
    const itemCount = 40;
    const matchCalls: string[] = [];
    const presentCalls: string[] = [];
    const childrenCalls: string[] = [];
    const identity = (value: unknown): string => {
      const record = value as { readonly a?: number };
      return typeof record?.a === "number" ? `a:${record.a}` : "unknown";
    };
    const taggedAdapter = valueAdapter("strict-tagged")
      .when((value): value is { readonly tag: "leaf"; readonly a: number } => {
        const matched =
          value !== null &&
          typeof value === "object" &&
          (value as { tag?: unknown }).tag === "leaf";
        if (matched) matchCalls.push(identity(value));
        return matched;
      })
      .collection(
        (value) => {
          presentCalls.push(identity(value));
          return { kind: "tagged", typeLabel: "Tagged", summary: "tagged" };
        },
        (value, child) => {
          childrenCalls.push(identity(value));
          return [child.property("a", value.a)];
        },
      )
      .build();
    const items = Array.from({ length: itemCount }, (_, index) => ({
      tag: "leaf" as const,
      a: index * 1000 + 7,
    }));
    const value = { items };
    const targetIndex = 20;
    const targetIdentity = identity(items[targetIndex]);
    const ref = createRef<InspectaHandle>();
    const view = render(
      <StrictMode>
        <Inspecta
          ref={ref}
          value={value}
          adapters={[taggedAdapter]}
          virtualization={{ height: 480 }}
        />
      </StrictMode>,
    );
    // mount 직후 StrictMode replay만으로 array 전체의 exact aria-setsize 계산을 위해
    // match/present가 모든 40개 항목에 대해 즉시(eager) 완료된다 — 이 시점에 이미
    // StrictMode의 이중 호출이 있었다면 같은 항목이 두 번 나타난다.
    await act(() => vi.runAllTimersAsync());
    const matchAfterMount = matchCalls.length;
    const presentAfterMount = presentCalls.length;
    expect(matchCalls).toContain(targetIdentity);
    expect(presentCalls).toContain(targetIdentity);
    expect(new Set(matchCalls).size).toBe(matchCalls.length);
    expect(new Set(presentCalls).size).toBe(presentCalls.length);

    // children(각 항목 자신의 "a" 자식 목록)은 반대로 viewport에 실제 mount된
    // 항목만 lazy하게 계산된다 — target(index 20)은 초기 viewport 밖이라 아직
    // 계산되지 않았어야 한다. 이후 실제 navigation이 이걸 새로 촉발한다.
    expect(childrenCalls).not.toContain(targetIdentity);
    const childrenBeforeNavigate = childrenCalls.length;

    await act(async () =>
      ref.current?.expandAndFocusPath([
        { kind: "property", key: "items", label: "items" },
        { kind: "index", index: targetIndex, label: String(targetIndex) },
        { kind: "property", key: "a", label: "a" },
      ]),
    );
    await act(() => vi.runAllTimersAsync());

    // 실제 navigation이 target을 포함한 새 viewport window의 children()을 촉발했다.
    expect(childrenCalls.length).toBeGreaterThan(childrenBeforeNavigate);
    expect(childrenCalls).toContain(targetIdentity);
    // navigation은 이미 resolve된 항목(mount 시점 match/present)의 phase를 다시
    // 호출하지 않는다 — 숫자가 mount 이후 그대로다.
    expect(matchCalls.length).toBe(matchAfterMount);
    expect(presentCalls.length).toBe(presentAfterMount);
    // StrictMode 이중 호출이나 같은 parent에 대한 재탐색이 있었다면 같은 identity가
    // 두 번 이상 나타난다 — parent path 없이 숫자 index만 세던 이전 counter의 결함을
    // 고쳐 실제로 parent별 dedup을 검증한다(I3 잔여 1).
    expect(new Set(matchCalls).size).toBe(matchCalls.length);
    expect(new Set(presentCalls).size).toBe(presentCalls.length);
    expect(new Set(childrenCalls).size).toBe(childrenCalls.length);

    // custom adapter를 배열 전체에 적용하면 collapsed:false(default)로 전부 펼쳐진
    // 형제 항목들이 동시에 같은 자식 property 라벨("a")을 노출한다 — 모호한 정규식
    // (`/^a\b/`)은 `getByRole`이 여러 요소를 찾게 만들고 `waitFor`를 timeout까지
    // 재시도시킨다. 값까지 포함한 고유 accessible name으로 정확히 하나만 고른다.
    const rows = view.getAllByRole("treeitem", {
      name: `a Number ${targetIndex * 1000 + 7}`,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveFocus();
  });

  it("collapsed된 throw adapter 자식까지 실제 navigation한 diagnostic은 Inspecta 재렌더 없이 정확히 1회 전달된다", async () => {
    vi.useFakeTimers();
    const onAdapterDiagnostic = vi.fn();
    const broken = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("strict diagnostic");
        },
      },
    );
    const value = { broken };
    const ref = createRef<InspectaHandle>();
    render(
      <StrictMode>
        <Inspecta
          ref={ref}
          value={value}
          virtualization={{ height: 480 }}
          shouldCollapse={() => true}
          onAdapterDiagnostic={onAdapterDiagnostic}
        />
      </StrictMode>,
    );
    await act(() => vi.runAllTimersAsync());
    onAdapterDiagnostic.mockClear();

    // 이 navigation은 VirtualTree 내부(useSyncExternalStore로 구독되는 projection)만
    // 갱신한다. Inspecta.tsx의 useImperativeHandle deps가 []이므로 이 ref 호출은
    // InspectaInner의 state setter를 전혀 거치지 않고 JsonViewer의 imperative
    // handle로 직접 위임된다 — Inspecta 자신은 이 경로로 재렌더될 수 없다. fix
    // 전에는 바로 이 시나리오가 RED였다(Inspecta.tsx의 per-render effect가
    // Inspecta 자신의 재렌더에만 반응해 전혀 실행되지 않았기 때문 — 즉 이 RED가
    // "우연히 다른 이유로 재렌더돼서 통과"가 아니라는 것 자체를 증명한다).
    await act(async () =>
      ref.current?.expandAndFocusPath([
        { kind: "property", key: "broken", label: "broken" },
        { kind: "property", key: "x", label: "x" },
      ]),
    );
    await act(() => vi.runAllTimersAsync());

    expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "present", code: "UNREADABLE_VALUE" }),
    );
  });

  it("100000 indexed rows에서 viewport와 overscan만 mount한다", () => {
    const { container } = render(
      <Inspecta
        value={new Uint32Array(100_000)}
        virtualization={{ height: 480 }}
      />,
    );

    expect(
      container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(64);
    expect(container.querySelector("[data-inspecta-virtual-viewport]")).toHaveStyle({
      height: "480px",
    });
    expect(container.querySelector("[data-inspecta-virtual-spacer]")).toHaveStyle({
      position: "relative",
    });
    expect(container.querySelector('[role="treeitem"]')).toHaveStyle({
      position: "absolute",
    });
  });

  it("같은 value의 부모 rerender는 virtual expansion 상태를 유지한다", () => {
    const value = { branch: { leaf: 1 } };
    const view = render(
      <Inspecta value={value} virtualization={{ height: 480 }} />,
    );
    const branch = view.getByRole("treeitem", { name: /branch Object/ });
    fireEvent.click(view.getByRole("button", { name: /branch.*collapse/ }));
    expect(branch).toHaveAttribute("aria-expanded", "false");

    view.rerender(
      <Inspecta value={value} virtualization={{ height: 480 }} />,
    );

    expect(
      view.getByRole("treeitem", { name: /branch Object/ }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("같은 snapshot의 array regroup은 사라진 active group을 array owner로 복구한다", () => {
    const value = { list: [0, 1, 2, 3] };
    const view = render(
      <Inspecta
        value={value}
        groupArraysAfterLength={2}
        virtualization={{ height: 480 }}
      />,
    );
    const oldGroup = view.getByRole("treeitem", { name: /Index 0-1/ });
    fireEvent.pointerDown(oldGroup);
    expect(oldGroup).toHaveAttribute("tabindex", "0");

    view.rerender(
      <Inspecta
        value={value}
        groupArraysAfterLength={3}
        virtualization={{ height: 480 }}
      />,
    );

    const owner = view.getByRole("treeitem", { name: /^list Array/ });
    expect(owner).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    fireEvent.keyDown(owner, { key: "ArrowDown" });
    expect(view.getByRole("treeitem", { name: /Index 0-2/ })).toHaveAttribute(
      "tabindex",
      "0",
    );
  });

  it("large regroup은 외부 focus를 훔치지 않고 recovered owner를 include한다", () => {
    vi.useFakeTimers();
    const value = Array.from({ length: 1_000 }, (_, index) => index);
    const view = render(
      <>
        <button type="button">외부 focus</button>
        <Inspecta
          value={value}
          groupArraysAfterLength={2}
          virtualization={{ height: 48 }}
        />
      </>,
    );
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    viewport.scrollTop = 6_024;
    fireEvent.scroll(viewport);
    const oldGroup = view.getByRole("treeitem", { name: /Index 500-501/ });
    fireEvent.pointerDown(oldGroup);
    oldGroup.focus();
    expect(oldGroup).toHaveFocus();
    const external = view.getByRole("button", { name: "외부 focus" });
    external.focus();

    view.rerender(
      <>
        <button type="button">외부 focus</button>
        <Inspecta
          value={value}
          groupArraysAfterLength={3}
          virtualization={{ height: 48 }}
        />
      </>,
    );

    expect(view.getByRole("tree")).toHaveAttribute("aria-busy", "true");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => completeSequentialSeek());

    const owner = view.getByRole("treeitem", { name: /^root/ });
    expect(owner).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    expect(
      view.container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(65);
    expect(viewport.scrollTop).toBe(0);
    expect(external).toHaveFocus();
  });

  it("large regroup은 viewer-owned focus를 recovered owner에 row-only로 전달한다", () => {
    vi.useFakeTimers();
    const value = Array.from({ length: 1_000 }, (_, index) => index);
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        value={value}
        groupArraysAfterLength={2}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    viewport.scrollTop = 6_024;
    fireEvent.scroll(viewport);
    const oldGroup = view.getByRole("treeitem", { name: /Index 500-501/ });
    fireEvent.pointerDown(oldGroup);
    oldGroup.focus();
    expect(oldGroup).toHaveFocus();

    view.rerender(
      <Inspecta
        value={value}
        groupArraysAfterLength={3}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );

    expect(view.getByRole("tree")).toHaveAttribute("aria-busy", "true");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => completeSequentialSeek());

    const owner = view.getByRole("treeitem", { name: /^root/ });
    expect(owner).toHaveFocus();
    expect(owner).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    expect(
      view.container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(65);
    expect(viewport.scrollTop).toBe(0);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
    });

    expect(view.getByRole("treeitem", { name: /Index 0-2/ })).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("changed onSelect rerender도 stale End 요청 대신 current regroup recovery를 focus한다", () => {
    vi.useFakeTimers();
    const value = Array.from({ length: 1_000 }, (_, index) => index);
    const beforeSelect = vi.fn();
    const afterSelect = vi.fn();
    const view = render(
      <Inspecta
        value={value}
        groupArraysAfterLength={2}
        virtualization={{ height: 48 }}
        onSelect={() => beforeSelect()}
      />,
    );
    const root = view.getByRole("treeitem", { name: /^root/ });
    root.focus();

    fireEvent.keyDown(root, { key: "End" });
    expect(view.getByRole("tree")).toHaveAttribute("aria-busy", "true");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => completeSequentialSeek());

    const oldGroup = view.getByRole("treeitem", { name: /Index 998-999/ });
    expect(oldGroup).toHaveFocus();
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);

    view.rerender(
      <Inspecta
        value={value}
        groupArraysAfterLength={3}
        virtualization={{ height: 48 }}
        onSelect={() => afterSelect()}
      />,
    );
    expect(view.getByRole("tree")).toHaveAttribute("aria-busy", "true");
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => completeSequentialSeek());

    const recoveredRoot = view.getByRole("treeitem", { name: /^root/ });
    expect(recoveredRoot).toHaveFocus();
    expect(recoveredRoot).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    expect(
      view.container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(65);
    expect(beforeSelect).not.toHaveBeenCalled();
    expect(afterSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
    });

    expect(view.getByRole("treeitem", { name: /Index 0-2/ })).toHaveFocus();
    expect(beforeSelect).not.toHaveBeenCalled();
    expect(afterSelect).not.toHaveBeenCalled();
  });

  it("large sort는 이동한 active row를 include하고 viewer-owned focus를 복구한다", () => {
    vi.useFakeTimers();
    const value = Object.fromEntries(
      Array.from({ length: 1_000 }, (_, offset) => {
        const index = 999 - offset;
        return [`item-${String(index).padStart(3, "0")}`, index];
      }),
    );
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        value={value}
        sortKeys={false}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    viewport.scrollTop = 4_800;
    fireEvent.scroll(viewport);
    act(() => completeSequentialSeek());
    const oldRow = view.getByRole("treeitem", { name: /^item-800 Number 800/ });
    fireEvent.pointerDown(oldRow);
    oldRow.focus();
    expect(oldRow).toHaveFocus();

    view.rerender(
      <Inspecta
        value={value}
        sortKeys={true}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );

    expect(view.getByRole("tree")).toHaveAttribute("aria-busy", "true");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => completeSequentialSeek());

    const recovered = view.getByRole("treeitem", {
      name: /^item-800 Number 800/,
    });
    expect(recovered).toHaveFocus();
    expect(recovered).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    expect(
      view.container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(65);
    expect(viewport.scrollTop).toBeGreaterThan(4_800);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
    });

    expect(
      view.getByRole("treeitem", { name: /^item-801 Number 801/ }),
    ).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("같은 snapshot의 shouldCollapse 변경은 active descendant를 가장 가까운 visible parent로 복구한다", () => {
    const value = { nested: { leaf: 1 }, tail: 2 };
    const view = render(
      <Inspecta
        value={value}
        shouldCollapse={() => false}
        virtualization={{ height: 480 }}
      />,
    );
    const leaf = view.getByRole("treeitem", { name: /^leaf Number 1/ });
    fireEvent.pointerDown(leaf);
    leaf.focus();
    expect(leaf).toHaveFocus();
    expect(leaf).toHaveAttribute("tabindex", "0");

    view.rerender(
      <Inspecta
        value={value}
        shouldCollapse={({ name }) => name === "nested"}
        virtualization={{ height: 480 }}
      />,
    );

    const nested = view.getByRole("treeitem", { name: /^nested Object/ });
    expect(nested).toHaveAttribute("aria-expanded", "false");
    expect(nested).toHaveFocus();
    expect(nested).toHaveAttribute("tabindex", "0");
    expect(
      view.container.querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
    });
    expect(
      view.getByRole("treeitem", { name: /^tail Number 2/ }),
    ).toHaveAttribute("tabindex", "0");
  });

  it("same-snapshot active 재검증은 한 turn의 256-step budget을 넘기지 않는다", () => {
    vi.useFakeTimers();
    const value = new Map<number, number>();
    for (let index = 0; index < 2_000; index += 1) value.set(index, index);
    const baseSnapshot = createValueSnapshot(value);
    let recordSynchronousWork = false;
    let synchronousSteps = 0;
    const recordResult = (result: ChildAccessResult): ChildAccessResult => {
      if (recordSynchronousWork) synchronousSteps += result.children.length;
      if (result.status === "complete") return result;
      return {
        status: "pending",
        children: result.children,
        continuation: {
          continue: (budget) =>
            recordResult(result.continuation.continue(budget)),
          cancel: () => result.continuation.cancel(),
        },
      };
    };
    const snapshot = Object.create(baseSnapshot, {
      childAccess: {
        value: (
          node: Parameters<NonNullable<typeof baseSnapshot.childAccess>>[0],
          options: Parameters<NonNullable<typeof baseSnapshot.childAccess>>[1],
        ) => {
          const access = baseSnapshot.childAccess(node, options);
          return {
            ...access,
            request: (
              request: Parameters<typeof access.request>[0],
              budget: Parameters<typeof access.request>[1],
            ) => recordResult(access.request(request, budget)),
          };
        },
      },
    }) as typeof baseSnapshot;
    const inputs = createProjectionInputs(value, {
      height: 48,
      shouldCollapse: () => false,
      snapshot,
    });
    const projection = createVisibleTreeProjection(
      inputs,
      createDeterministicVirtualLayout({ estimate: 24 }),
    );
    projection.subscribe(() => undefined);
    projection.send({ type: "viewport", scrollTop: 0, height: 48 });
    projection.send(
      focusPathEvent(
        [
          {
            kind: "entry",
            adapterId: "inspecta.map",
            id: "entry-1537",
            label: "1536",
          },
        ],
        false,
      ),
    );
    completeSequentialSeek();
    projection.send({ type: "viewport", scrollTop: 0, height: 48 });
    completeSequentialSeek();
    recordSynchronousWork = true;
    synchronousSteps = 0;

    projection.send({
      type: "replace-inputs",
      inputs: createProjectionInputs(value, {
        height: 48,
        shouldCollapse: () => false,
        snapshot,
      }),
    });

    expect(projection.read().busy).toBe("indexing");
    expect(synchronousSteps).toBeGreaterThan(0);
    expect(synchronousSteps).toBeLessThanOrEqual(256);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    recordSynchronousWork = false;
    completeSequentialSeek();
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "down" },
    });
    completeSequentialSeek();
    expect(projection.read().rows.find((row) => row.active)?.label).toBe(
      "1537",
    );
  });

  it("pointer active를 projection에 반영한 뒤 ArrowUp은 logical predecessor로 이동한다", () => {
    const view = render(
      <Inspecta value={{ a: 1, b: 2 }} virtualization={{ height: 480 }} />,
    );
    const a = view.getByRole("treeitem", { name: /a Number 1/ });
    const b = view.getByRole("treeitem", { name: /b Number 2/ });

    fireEvent.pointerDown(b);
    expect(b).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(b, { key: "ArrowUp" });

    expect(a).toHaveAttribute("tabindex", "0");
    expect(b).toHaveAttribute("tabindex", "-1");
  });

  it.each(["ArrowRight", "ArrowLeft"])(
    "parentless leaf root의 %s는 default를 소비하지 않는다",
    (key) => {
      const view = render(
        <Inspecta value={1} virtualization={{ height: 480 }} />,
      );
      const root = view.getByRole("treeitem", { name: /root Number 1/ });
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });

      root.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(root).toHaveAttribute("tabindex", "0");
    },
  );

  it("연속 실제 keydown은 누적 prefix로 다음 logical row를 찾는다", () => {
    const view = render(
      <Inspecta
        value={{ alpha: 1, apple: 2, pear: 3 }}
        virtualization={{ height: 480 }}
      />,
    );
    const root = view.getByRole("treeitem", { name: /^root/ });
    root.focus();

    fireEvent.keyDown(root, { key: "a" });
    const alpha = view.getByRole("treeitem", { name: /^alpha Number 1/ });
    expect(alpha).toHaveFocus();

    fireEvent.keyDown(alpha, { key: "p" });

    expect(
      view.getByRole("treeitem", { name: /^apple Number 2/ }),
    ).toHaveFocus();
  });

  it("실제 keydown type-ahead는 500ms 뒤 buffer를 리셋한다", () => {
    vi.useFakeTimers();
    const view = render(
      <Inspecta
        value={{ alpha: 1, apple: 2, pear: 3 }}
        virtualization={{ height: 480 }}
      />,
    );
    const root = view.getByRole("treeitem", { name: /^root/ });
    root.focus();
    fireEvent.keyDown(root, { key: "a" });
    const alpha = view.getByRole("treeitem", { name: /^alpha Number 1/ });
    expect(alpha).toHaveFocus();

    act(() => vi.advanceTimersByTime(501));
    fireEvent.keyDown(alpha, { key: "p" });

    expect(
      view.getByRole("treeitem", { name: /^pear Number 3/ }),
    ).toHaveFocus();
  });

  it("같은 문자 실제 keydown 반복은 단일 문자 후보를 순환한다", () => {
    const view = render(
      <Inspecta
        value={{ apple: 1, avocado: 2, apricot: 3 }}
        virtualization={{ height: 480 }}
      />,
    );
    const root = view.getByRole("treeitem", { name: /^root/ });
    root.focus();

    for (const expected of ["apple", "avocado", "apricot", "apple"]) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "a" });
      expect(
        view.getByRole("treeitem", { name: new RegExp(`^${expected} Number`) }),
      ).toHaveFocus();
    }
  });

  it("누적 실제 keydown은 mounted 범위 밖 logical row도 찾는다", () => {
    const view = render(
      <Inspecta
        value={new Uint32Array(1_000)}
        virtualization={{ height: 480 }}
      />,
    );
    const root = view.getByRole("treeitem", { name: /^root/ });
    root.focus();

    for (const key of ["1", "2", "0"]) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    }

    expect(view.getByRole("treeitem", { name: /^120 Number 0/ })).toHaveFocus();
    expect(
      view.container.querySelectorAll('[role="treeitem"]').length,
    ).toBeLessThanOrEqual(64);
  });

  it("collection Enter 실제 keydown은 펼치기만 한다", () => {
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        value={{ nested: { leaf: 1 } }}
        collapsed={1}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    const nested = view.getByRole("treeitem", { name: /^nested Object/ });
    nested.focus();

    expect(fireEvent.keyDown(nested, { key: "Enter" })).toBe(false);

    expect(nested).toHaveAttribute("aria-expanded", "true");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("array-group Enter는 펼치고 action 없는 Space와 F2는 default를 소비하지 않는다", () => {
    const view = render(
      <Inspecta
        value={{ list: [0, 1, 2] }}
        groupArraysAfterLength={2}
        virtualization={{ height: 480 }}
      />,
    );
    const group = view.getByRole("treeitem", { name: /Index 0-1/ });
    group.focus();

    expect(fireEvent.keyDown(group, { key: " " })).toBe(true);
    expect(fireEvent.keyDown(group, { key: "F2" })).toBe(true);
    expect(fireEvent.keyDown(group, { key: "Enter" })).toBe(false);
    expect(group).toHaveAttribute("aria-expanded", "true");
  });

  it("scalar Enter와 Space 실제 keydown은 선택 가능한 node만 activation한다", () => {
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        value={{ scalar: 1 }}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    const scalar = view.getByRole("treeitem", { name: /^scalar Number 1/ });
    scalar.focus();

    expect(fireEvent.keyDown(scalar, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(scalar, { key: " " })).toBe(false);

    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("reference Enter 실제 keydown은 activation 없이 canonical row로 이동한다", async () => {
    const onSelect = vi.fn();
    const shared = { leaf: 1 };
    const view = render(
      <Inspecta
        value={{ canonical: shared, reference: shared }}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    const reference = view.getByRole("treeitem", {
      name: /^reference Shared Reference/,
    });
    reference.focus();

    expect(fireEvent.keyDown(reference, { key: "Enter" })).toBe(false);

    await waitFor(() => {
      expect(
        view.getByRole("treeitem", { name: /^canonical Object/ }),
      ).toHaveFocus();
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("선택과 toolbar가 없는 scalar의 Enter, Space, F2는 default를 소비하지 않는다", () => {
    const view = render(
      <Inspecta
        value={{ scalar: 1 }}
        copy={false}
        virtualization={{ height: 480 }}
      />,
    );
    const scalar = view.getByRole("treeitem", { name: /^scalar Number 1/ });
    scalar.focus();

    for (const key of ["Enter", " ", "F2"]) {
      expect(fireEvent.keyDown(scalar, { key })).toBe(true);
      expect(scalar).toHaveFocus();
    }
  });

  it("virtual F2 toolbar는 Left/Right/Home/End/Escape roving을 유지한다", () => {
    const view = render(
      <Inspecta
        value={{ scalar: 1 }}
        virtualization={{ height: 480 }}
        onChange={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const scalar = view.getByRole("treeitem", { name: /^scalar Number 1/ });
    const copy = view.getByRole("button", { name: /^Copy scalar/ });
    const edit = view.getByRole("button", { name: /^Edit scalar value/ });
    const select = view.getByRole("button", { name: /^Select scalar value/ });
    scalar.focus();

    expect(fireEvent.keyDown(scalar, { key: "F2" })).toBe(false);
    expect(copy).toHaveFocus();
    expect(fireEvent.keyDown(copy, { key: "ArrowRight" })).toBe(false);
    expect(edit).toHaveFocus();
    fireEvent.keyDown(edit, { key: "End" });
    expect(select).toHaveFocus();
    fireEvent.keyDown(select, { key: "Home" });
    expect(copy).toHaveFocus();
    fireEvent.keyDown(copy, { key: "ArrowLeft" });
    expect(select).toHaveFocus();
    expect(fireEvent.keyDown(select, { key: "Escape" })).toBe(false);
    expect(scalar).toHaveFocus();
  });

  it("offscreen row를 포함한 End와 type-ahead가 mounted order를 사용하지 않는다", () => {
    vi.useFakeTimers();
    const projection = createIndexedProjection(100_000);
    projection.subscribe(() => undefined);
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "end" },
    });

    expect(projection.read().busy).toBe(false);
    expect(
      logicalIndexOf(projection.read().rows.find((row) => row.active)!.id),
    ).toBe(99_999);

    projection.send({
      type: "intent",
      intent: { type: "move", direction: "home" },
    });
    projection.send({
      type: "intent",
      intent: { type: "type-ahead", text: "99999" },
    });
    expect(projection.read().busy).toBe("type-ahead");
    completeSequentialSeek();

    expect(
      logicalIndexOf(projection.read().rows.find((row) => row.active)!.id),
    ).toBe(99_999);
  });

  it("no-match type-ahead는 logical active를 유지한 채 budget continuation으로 처리한다", () => {
    vi.useFakeTimers();
    const projection = createIndexedProjection(100_000);
    projection.subscribe(() => undefined);
    const activeBefore = projection.read().rows.find((row) => row.active)!.id;

    projection.send({
      type: "intent",
      intent: { type: "type-ahead", text: "missing" },
    });

    expect(projection.read().busy).toBe("type-ahead");
    expect(projection.read().rows.find((row) => row.active)?.id).toEqual(
      activeBefore,
    );
    completeSequentialSeek();
    expect(projection.read().busy).toBe(false);
  });

  it("새 navigation과 source replacement가 이전 generation을 무효화한다", () => {
    vi.useFakeTimers();
    const projection = createIndexedProjection(100_000);
    projection.subscribe(() => undefined);
    projection.send(focusPathEvent(pathAt(90_000), true));
    const stale = projection.read().focusRequest?.generation;

    projection.send({
      type: "replace-inputs",
      inputs: createProjectionInputs(new Uint32Array(100_000)),
    });
    projection.send(focusPathEvent(pathAt(10), false));
    completeSequentialSeek();

    expect(stale).toBeDefined();
    expect(projection.read().focusRequest?.generation).not.toBe(stale);
    expect(logicalIndexOf(projection.read().focusRequest!.id)).toBe(10);
  });

  it("indexed focus-path는 source catalog 전체를 materialize하지 않는다", () => {
    const fixture = createIndexedChildFixture(new Uint32Array(100_000));
    try {
      const projection = createProjectionFor(fixture.snapshot.rootValue, {
        snapshot: fixture.snapshot,
      });

      projection.send(focusPathEvent(pathAt(90_000), true));

      expect(fixture.readCount()).toBeLessThan(1_000);
      expect(logicalIndexOf(projection.read().focusRequest!.id)).toBe(90_000);
    } finally {
      fixture.restore();
    }
  });

  it("collection과 array-group Enter는 logical expansion을 적용한다", () => {
    const collection = createProjectionFor(
      { collection: { leaf: 1 } },
      { shouldCollapse: ({ name }) => name !== "root" },
    );
    const collectionRow = collection
      .read()
      .rows.find((row) => row.label === "collection")!;
    collection.send({
      type: "intent",
      intent: { type: "expand", id: collectionRow.id, expanded: true },
    });
    expect(
      collection
        .read()
        .rows.find((row) => row.id.rawId === collectionRow.id.rawId)?.expanded,
    ).toBe(true);

    const groups = createProjectionFor(
      { values: [0, 1, 2] },
      { groupArraysAfterLength: 2 },
    );
    const groupRow = groups
      .read()
      .rows.find((row) => row.kind === "array-group")!;
    groups.send({
      type: "intent",
      intent: { type: "expand", id: groupRow.id, expanded: true },
    });
    expect(
      groups.read().rows.find((row) => row.id.rawId === groupRow.id.rawId)
        ?.expanded,
    ).toBe(true);
  });

  it("scalar Enter는 activation request를 만든다", () => {
    const projection = createProjectionFor({ scalar: 1 });
    const scalar = projection
      .read()
      .rows.find((row) => row.label === "scalar")!;

    projection.send({
      type: "intent",
      intent: { type: "activate", id: scalar.id },
    });

    expect(projection.read().focusRequest).toMatchObject({
      id: scalar.id,
      activate: true,
    });
  });

  it("reference Enter는 canonical logical target으로 이동한다", () => {
    const shared = { leaf: 1 };
    const projection = createProjectionFor({
      canonical: shared,
      reference: shared,
    });
    const reference = projection
      .read()
      .rows.find(
        (row) =>
          row.kind === "document" && row.node.documentKind === "reference",
      );
    if (
      reference?.kind !== "document" ||
      reference.node.documentKind !== "reference"
    ) {
      throw new Error("reference row가 필요하다.");
    }

    projection.send(focusPathEvent(reference.path, false));

    expect(projection.read().focusRequest?.id.rawId).toBe(
      'document:["property","canonical"]',
    );
  });

  it("focus-path는 접힌 조상을 열어 offscreen logical target을 포함한다", () => {
    const projection = createProjectionFor(
      { closed: { leaf: 1 } },
      { shouldCollapse: () => true },
    );

    projection.send(
      focusPathEvent(
        [
          { kind: "property", key: "closed", label: "closed" },
          { kind: "property", key: "leaf", label: "leaf" },
        ],
        true,
      ),
    );

    expect(projection.read().focusRequest).toMatchObject({
      id: {
        kind: "document",
        rawId: 'document:["property","closed"]/["property","leaf"]',
      },
      activate: true,
    });
  });

  it("grouped array의 offscreen path는 array-group을 열어 focus한다", () => {
    const projection = createProjectionFor(
      { values: [0, 1, 2, 3, 4, 5] },
      { groupArraysAfterLength: 2 },
    );

    projection.send(
      focusPathEvent(
        [
          { kind: "property", key: "values", label: "values" },
          { kind: "index", index: 5, label: "5" },
        ],
        true,
      ),
    );

    expect(projection.read().focusRequest).toMatchObject({
      id: {
        kind: "document",
        rawId: 'document:["property","values"]/["index",5]',
      },
      activate: true,
    });
  });

  it("pending navigation은 이전 delivery request를 즉시 무효화한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    projection.subscribe(() => undefined);
    const root = projection.read().rows[0]!;
    projection.send({
      type: "intent",
      intent: { type: "activate", id: root.id },
    });
    const previous = projection.read().focusRequest;

    projection.send({
      type: "intent",
      intent: { type: "type-ahead", text: "missing" },
    });

    expect(previous).not.toBeNull();
    expect(projection.read().busy).toBe("type-ahead");
    expect(projection.read().focusRequest).toBeNull();
  });

  it("activation은 pending navigation scheduler를 취소한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    projection.subscribe(() => undefined);
    const root = projection.read().rows[0]!;

    projection.send({
      type: "intent",
      intent: { type: "type-ahead", text: "missing" },
    });
    expect(projection.read().busy).toBe("type-ahead");
    projection.send({
      type: "intent",
      intent: { type: "focus-actions", id: root.id },
    });

    expect(vi.getTimerCount()).toBe(0);
    expect(projection.read().busy).toBe(false);
  });

  it("offscreen sequential Up은 busy continuation 뒤 logical predecessor로 이동한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    projection.subscribe(() => undefined);
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "end" },
    });
    completeSequentialSeek();
    const end = projection.read().focusRequest!;

    for (const scrollTop of [0, 2_400, 4_800, 7_200, 9_600]) {
      projection.send({ type: "viewport", scrollTop, height: 480 });
      completeSequentialSeek();
    }
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "up" },
    });

    expect(projection.read().busy).toBe("seeking");
    completeSequentialSeek();
    expect(projection.read().focusRequest?.id).not.toEqual(end.id);
  });

  it("Right/Left는 projection의 child와 parent를 이동한다", () => {
    const projection = createProjectionFor(
      { parent: { child: 1 } },
      { shouldCollapse: () => true },
    );

    projection.send({
      type: "intent",
      intent: { type: "move", direction: "right" },
    });
    expect(projection.read().rows[0]?.expanded).toBe(true);
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "right" },
    });
    expect(projection.read().rows.find((row) => row.active)?.label).toBe(
      "parent",
    );
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "left" },
    });
    expect(projection.read().rows.find((row) => row.active)?.label).toBe(
      "root",
    );
  });

  it("Space activation과 F2 action-focus를 서로 다른 focus target으로 요청한다", () => {
    const projection = createProjectionFor({ scalar: 1 });
    const scalar = projection
      .read()
      .rows.find((row) => row.label === "scalar")!;

    projection.send({
      type: "intent",
      intent: { type: "activate", id: scalar.id },
    });
    expect(projection.read().focusRequest).toMatchObject({
      id: scalar.id,
      activate: true,
      target: "row",
    });
    projection.send({
      type: "intent",
      intent: { type: "focus-actions", id: scalar.id },
    });
    expect(projection.read().focusRequest).toMatchObject({
      id: scalar.id,
      activate: false,
      target: "actions",
    });
  });

  it("sparse grouped array의 path navigation은 표시 child ordinal group을 확장한다", () => {
    const values: number[] = [];
    values[0] = 0;
    values[2] = 2;
    values[4] = 4;
    values[5] = 5;
    const projection = createProjectionFor(
      { values },
      { groupArraysAfterLength: 2 },
    );
    projection.send(
      focusPathEvent(
        Object.freeze([
          Object.freeze({
            kind: "property" as const,
            key: "values",
            label: "values",
          }),
          Object.freeze({ kind: "index" as const, index: 5, label: "5" }),
        ]),
        true,
      ),
    );

    expect(projection.read().focusRequest?.id.rawId).toContain('["index",5]');
  });

  it("sortKeys grouped array의 path navigation은 정렬된 child ordinal group을 확장한다", () => {
    const values = Array.from({ length: 12 }, (_, index) => index);
    const base = createValueSnapshot({ values });
    const childAccess = (
      node: Parameters<NonNullable<typeof base.childAccess>>[0],
      options: Parameters<NonNullable<typeof base.childAccess>>[1],
    ) => {
      const access = base.childAccess!(node, options);
      if (node.value !== values || !options.sortKeys) return access;
      const ordered = access
        .request(
          { type: "range" as const, start: 0, count: access.exactCount! },
          { maxSteps: 1_000 },
        )
        .children.slice()
        .reverse();
      return {
        performanceGrade: "eager-fallback" as const,
        exactCount: ordered.length,
        request: (request: {
          readonly type: "range";
          readonly start: number;
          readonly count: number;
        }) => ({
          status: "complete" as const,
          children: Object.freeze(
            ordered.slice(request.start, request.start + request.count),
          ),
        }),
      };
    };
    const snapshot = Object.create(base, {
      childAccess: { value: childAccess },
    }) as typeof base;
    const inputs = createProjectionInputs(
      { values },
      { groupArraysAfterLength: 2, sortKeys: true, snapshot },
    );
    const projection = createVisibleTreeProjection(
      inputs,
      createDeterministicVirtualLayout({ estimate: 24 }),
    );
    projection.send({
      type: "viewport",
      scrollTop: 0,
      height: inputs.viewportHeight,
    });
    projection.send(
      focusPathEvent(
        Object.freeze([
          Object.freeze({
            kind: "property" as const,
            key: "values",
            label: "values",
          }),
          Object.freeze({ kind: "index" as const, index: 10, label: "10" }),
        ]),
        true,
      ),
    );

    expect(projection.read().focusRequest?.id.rawId).toContain('["index",10]');
  });

  it("pending layout의 collapsed Right는 한 key input으로 child까지 이동하지 않는다", () => {
    vi.useFakeTimers();
    const children = new Map<number, number>();
    for (let index = 0; index < 1_000; index += 1) children.set(index, index);
    const inputs = createProjectionInputs(
      { parent: children },
      { height: 12_000, shouldCollapse: () => true },
    );
    const projection = createVisibleTreeProjection(
      inputs,
      createDeterministicVirtualLayout({ estimate: 24 }),
    );
    projection.subscribe(() => undefined);
    projection.send({
      type: "viewport",
      scrollTop: 0,
      height: inputs.viewportHeight,
    });
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "right" },
    });
    completeSequentialSeek();
    const parent = projection
      .read()
      .rows.find((row) => row.label === "parent")!;
    projection.send({
      type: "intent",
      intent: { type: "activate", id: parent.id },
    });

    projection.send({
      type: "intent",
      intent: { type: "move", direction: "right" },
    });
    expect(projection.read().busy).toBe("seeking");
    completeSequentialSeek();
    expect(projection.read().rows.find((row) => row.active)?.id).toEqual(
      parent.id,
    );
  });

  it("matched focus-recovery는 focus 전달 뒤 target pin을 남기지 않는다", async () => {
    const ref = createRef<InspectaHandle>();
    const events: string[] = [];
    const originalFocus = HTMLElement.prototype.focus;
    const focusSpy = vi
      .spyOn(HTMLElement.prototype, "focus")
      .mockImplementation(function (this: HTMLElement) {
        originalFocus.call(this);
        if (
          this.getAttribute("role") === "treeitem" &&
          /^90000\b/.test(this.getAttribute("aria-label") ?? "")
        ) {
          expect(this.isConnected).toBe(true);
          expect(events).toEqual(["scroll"]);
          events.push("focus");
        }
      });
    const onSelect = vi.fn(() => events.push("activate"));
    const view = render(
      <Inspecta
        ref={ref}
        value={new Uint32Array(100_000)}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    let scrollTop = 0;
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (next: number) => {
        if (scrollTop === 0 && next > 0) {
          expect(
            view.container.querySelector(
              '[role="treeitem"][aria-label^="90000"]',
            ),
          ).toBeNull();
          events.push("scroll");
        }
        scrollTop = next;
      },
    });
    view.getByRole("treeitem", { name: /^root/ }).focus();

    act(() => ref.current?.expandAndFocusPath(pathAt(90_000)));

    const target = await view.findByRole("treeitem", { name: /^90000\b/ });
    await waitFor(() => expect(target).toHaveFocus());
    expect(events).toEqual(["scroll", "focus", "activate"]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    view.getByRole("treeitem", { name: /^90001\b/ }).focus();
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(target).not.toBeInTheDocument());
    focusSpy.mockRestore();
  });

  it("changed shape와 onSelect rerender는 이전 offscreen activation을 재전달하지 않는다", async () => {
    const ref = createRef<InspectaHandle>();
    const value = new Uint32Array(100_000);
    const beforeSelect = vi.fn();
    const afterSelect = vi.fn();
    const view = render(
      <Inspecta
        ref={ref}
        value={value}
        virtualization={{ height: 480 }}
        onSelect={() => beforeSelect()}
      />,
    );
    view.getByRole("treeitem", { name: /^root/ }).focus();

    act(() => ref.current?.expandAndFocusPath(pathAt(90_000)));

    await waitFor(() => {
      expect(view.getByRole("treeitem", { name: /^90000\b/ })).toHaveFocus();
    });
    expect(beforeSelect).toHaveBeenCalledTimes(1);

    view.rerender(
      <Inspecta
        ref={ref}
        value={value}
        shouldCollapse={() => false}
        virtualization={{ height: 480 }}
        onSelect={() => afterSelect()}
      />,
    );

    await waitFor(() => {
      expect(view.getByRole("treeitem", { name: /^90000\b/ })).toHaveFocus();
    });
    expect(beforeSelect).toHaveBeenCalledTimes(1);
    expect(afterSelect).not.toHaveBeenCalled();
  });

  it("접힌 조상 아래 누락 path는 expansion과 DOM을 변경하지 않는다", () => {
    const ref = createRef<InspectaHandle>();
    const view = render(
      <Inspecta
        ref={ref}
        value={{ outer: { present: 1 } }}
        collapsed={1}
        virtualization={{ height: 480 }}
      />,
    );
    const outer = view.getByRole("treeitem", { name: /^outer Object/ });
    const before = view.container.querySelector('[role="tree"]')?.innerHTML;
    expect(outer).toHaveAttribute("aria-expanded", "false");
    expect(
      view.queryByRole("treeitem", { name: /^present/ }),
    ).not.toBeInTheDocument();

    act(() => {
      ref.current?.expandAndFocusPath([
        { kind: "property", key: "outer", label: "outer" },
        { kind: "property", key: "missing", label: "missing" },
        { kind: "property", key: "leaf", label: "leaf" },
      ]);
    });

    expect(
      view.getByRole("treeitem", { name: /^outer Object/ }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      view.queryByRole("treeitem", { name: /^present/ }),
    ).not.toBeInTheDocument();
    expect(view.container.querySelector('[role="tree"]')?.innerHTML).toBe(
      before,
    );
  });

  it("bounded-sequential navigation은 turn당 256 step으로 양보하고 새 이동이 이전 continuation을 취소한다", () => {
    vi.useFakeTimers();
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    let resolvedValues = 0;
    const probe = valueAdapter("navigation-step-probe")
      .when((value): value is never => {
        if (typeof value === "number") resolvedValues += 1;
        return false;
      })
      .scalar(() => ({ kind: "never", typeLabel: "Never", summary: "never" }))
      .build();
    const value = new Map<number, number>();
    for (let index = 0; index < 2_000; index += 1) value.set(index, index);
    const view = render(
      <Inspecta
        ref={ref}
        value={value}
        adapters={[probe]}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );
    resolvedValues = 0;

    act(() => {
      ref.current?.expandAndFocusPath([
        {
          kind: "entry",
          adapterId: "inspecta.map",
          id: "entry-1537",
          label: "1536",
        },
      ]);
    });

    expect(resolvedValues).toBeGreaterThan(0);
    expect(resolvedValues).toBeLessThanOrEqual(256);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const firstTurn = resolvedValues;
    act(() => vi.advanceTimersToNextTimer());
    expect(resolvedValues - firstTurn).toBeGreaterThan(0);
    expect(resolvedValues - firstTurn).toBeLessThanOrEqual(256);

    act(() => {
      ref.current?.expandAndFocusPath([
        { kind: "entry", adapterId: "inspecta.map", id: "entry-1", label: "0" },
      ]);
    });
    const afterSupersession = resolvedValues;
    act(() => vi.runAllTimers());

    expect(resolvedValues).toBe(afterSupersession);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        path: [
          { kind: "entry", adapterId: "inspecta.map", id: "entry-1", label: "0" },
        ],
      }),
    );
    expect(view.getByRole("treeitem", { name: /^0 Number 0/ })).toHaveFocus();
  });

  it("focus-left terminal은 pending focus-recovery target을 window 이동 뒤 해제한다", async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const targetFocus = vi.fn();
    const originalFocus = HTMLElement.prototype.focus;
    const focusSpy = vi
      .spyOn(HTMLElement.prototype, "focus")
      .mockImplementation(function (this: HTMLElement) {
        originalFocus.call(this);
        if (
          this.getAttribute("role") === "treeitem" &&
          /^90000\b/.test(this.getAttribute("aria-label") ?? "")
        ) {
          targetFocus();
        }
      });
    const view = render(
      <>
        <input aria-label="viewer 밖" />
        <Inspecta
          ref={ref}
          value={new Uint32Array(100_000)}
          virtualization={{ height: 480 }}
          onSelect={onSelect}
        />
      </>,
    );
    view.getByRole("treeitem", { name: /^root/ }).focus();

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(90_000));
      view.getByRole("textbox", { name: "viewer 밖" }).focus();
    });

    const target = await view.findByRole("treeitem", { name: /^90000\b/ });
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(target).not.toBeInTheDocument());
    expect(target).not.toHaveFocus();
    expect(view.getByRole("textbox", { name: "viewer 밖" })).toHaveFocus();
    expect(targetFocus).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    focusSpy.mockRestore();
  });

  it("superseded focus-recovery는 이전 target pin을 남기지 않는다", async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        ref={ref}
        value={new Uint32Array(100_000)}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    view.getByRole("treeitem", { name: /^root/ }).focus();

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(90_000));
      ref.current?.expandAndFocusPath(pathAt(10));
    });

    await waitFor(() =>
      expect(view.getByRole("treeitem", { name: /^10\b/ })).toHaveFocus(),
    );
    expect(
      view.queryByRole("treeitem", { name: /^90000\b/ }),
    ).not.toBeInTheDocument();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: pathAt(10) }),
    );
  });

  it("source-replaced focus-recovery는 이전 target pin을 남기지 않는다", async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        ref={ref}
        value={new Uint32Array(100_000)}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    view.getByRole("treeitem", { name: /^root/ }).focus();

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(90_000));
      view.rerender(
        <Inspecta
          ref={ref}
          value={new Uint32Array(100_000)}
          virtualization={{ height: 480 }}
          onSelect={onSelect}
        />,
      );
    });
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-inspecta-virtual-viewport]",
    );
    if (viewport === null) throw new Error("virtual viewport가 필요하다.");
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);
    await waitFor(() => {
      expect(
        view.queryByRole("treeitem", { name: /^90000\b/ }),
      ).not.toBeInTheDocument();
    });
    expect(onSelect).not.toHaveBeenCalled();

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(90_000));
      view.unmount();
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("indexed path 탐색은 focus 전 외부 focus supersession에서 speculative 상태를 rollback한다", () => {
    const value = new Uint32Array(1_000);
    const lifecycle = { commits: 0, rollbacks: 0 };
    const snapshot = observeExplorationLifecycle(
      createValueSnapshot(value),
      lifecycle,
    );
    const ref = createRef<InspectaHandle>();
    const view = renderJsonViewerWithActions({
      value,
      snapshot,
      onSelect: vi.fn(),
      children: (
        <>
          <JsonViewer
            ref={ref}
            snapshot={snapshot}
            rootName="root"
            appearance={TEST_APPEARANCE}
            virtualization={{ height: 480 }}
          />
          <button type="button">outside</button>
        </>
      ),
    });
    view.getByRole("treeitem", { name: /^root/ }).focus();
    lifecycle.commits = 0;
    lifecycle.rollbacks = 0;

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(500));
      view.getByRole("button", { name: "outside" }).focus();
    });

    expect(lifecycle.commits).toBe(0);
    expect(lifecycle.rollbacks).toBe(1);
  });

  it("near-viewport indexed navigation과 같은 commit의 source 교체는 새 값을 렌더한다", async () => {
    const before = new Uint32Array(100);
    const after = new Uint32Array(100);
    before[20] = 111;
    after[20] = 222;
    const renderedSummaries: string[] = [];
    const numberAdapter = valueAdapter("source-generation-number")
      .when((candidate): candidate is number => typeof candidate === "number")
      .scalar((value) => ({
        kind: "number",
        typeLabel: "Number",
        summary: String(value),
      }))
      .renderer(({ presentation }) => {
        renderedSummaries.push(presentation.summary);
        return <span>{presentation.summary}</span>;
      })
      .build();
    const adapters = [numberAdapter];
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const view = render(
      <Inspecta
        ref={ref}
        value={before}
        adapters={adapters}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );
    view.getByRole("treeitem", { name: /^root/ }).focus();
    renderedSummaries.length = 0;

    act(() => {
      ref.current?.expandAndFocusPath(pathAt(20));
      view.rerender(
        <Inspecta
          ref={ref}
          value={after}
          adapters={adapters}
          virtualization={{ height: 480 }}
          onSelect={onSelect}
        />,
      );
    });

    await waitFor(() => {
      expect(
        view.getByRole("treeitem", { name: /^20 Number 222/ }),
      ).toBeInTheDocument();
    });
    expect(
      view.queryByRole("treeitem", { name: /^20 Number 111/ }),
    ).not.toBeInTheDocument();
    expect(renderedSummaries).not.toContain("111");
    expect(renderedSummaries).toContain("222");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("virtual F2는 row가 mount된 뒤 첫 사용 가능 action으로 focus한다", async () => {
    const view = render(
      <Inspecta value={{ scalar: 1 }} virtualization={{ height: 480 }} />,
    );
    const scalar = view.getByRole("treeitem", { name: /^scalar Number 1/ });
    scalar.focus();

    fireEvent.keyDown(scalar, { key: "F2" });

    await waitFor(() => {
      const copy = view.getByRole("button", { name: /^Copy scalar/ });
      expect(copy).toHaveFocus();
      expect(copy.closest('[role="treeitem"]')).toBe(scalar);
    });
  });
});
