import { StrictMode, useEffect, useLayoutEffect } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  useChangeTransaction,
  type ChangeTransactionState,
} from "../src/changeTransactions/useChangeTransaction.js";
import type { ChangeDecision, ChangeHandler } from "../src/types.js";
import type { ChangeProposal } from "../src/valueAdapters/internalTypes.js";
import type { ValueAdapter } from "../src/valueAdapters/types.js";

const baseRoot = { a: 1, b: 2 };
const aPath = [{ kind: "property", key: "a", label: "a" }] as const;
const bPath = [{ kind: "property", key: "b", label: "b" }] as const;
const noAdapters = Object.freeze([]) as readonly ValueAdapter[];

const replaceProposalA = {
  ok: true,
  kind: "replace",
  path: aPath,
  adapterId: "inspecta.number",
  previousRoot: baseRoot,
  nextRoot: { a: 2, b: 2 },
  previousValue: 1,
  nextValue: 2,
} satisfies ChangeProposal<typeof baseRoot>;

const replaceProposalB = {
  ok: true,
  kind: "replace",
  path: bPath,
  adapterId: "inspecta.number",
  previousRoot: baseRoot,
  nextRoot: { a: 1, b: 3 },
  previousValue: 2,
  nextValue: 3,
} satisfies ChangeProposal<typeof baseRoot>;

const settledDecisionCases = [
  ["accepted", { status: "accepted" }],
  ["rejected", { status: "rejected", message: "Denied safely" }],
  ["failed", true],
] as const;

function useHarness(
  onChange: ChangeHandler<typeof baseRoot> | undefined,
  value = baseRoot,
  adaptersIdentity = noAdapters,
) {
  return useChangeTransaction({
    value,
    adaptersIdentity,
    onChange,
    validationMessage: "Validation Error",
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function expectPending(state: ChangeTransactionState): number {
  expect(state.status).toBe("pending");
  if (state.status !== "pending")
    throw new Error("pending transaction expected");
  return state.generation;
}

function expectGeneration(state: ChangeTransactionState): number {
  expect(state.status).not.toBe("idle");
  if (state.status === "idle")
    throw new Error("transaction generation expected");
  return state.generation;
}

describe("변경 transaction lifecycle", () => {
  // production break: pending bridge가 setState commit 뒤에만 발행되면 synchronous
  // consumer callback은 origin을 pin하기 전에 재진입할 수 있다.
  it("consumer onChange 전에 pending transaction을 동기 발행한다", () => {
    const bridged: ChangeTransactionState[] = [];
    let statusSeenByConsumer: ChangeTransactionState["status"] | undefined;
    const options = {
      value: baseRoot,
      adaptersIdentity: noAdapters,
      onChange: () => {
        statusSeenByConsumer = bridged.at(-1)?.status;
        return { status: "accepted" as const };
      },
      validationMessage: "Validation Error",
      onStateChange: (state: ChangeTransactionState) => bridged.push(state),
    };
    const { result } = renderHook(() => useChangeTransaction(options));

    act(() => result.current.submit(replaceProposalA));

    expect(statusSeenByConsumer).toBe("pending");
    expect(bridged.map(({ status }) => status)).toEqual(["pending", "accepted"]);
  });

  it("pending 중 두 번째 submit을 무시하고 첫 generation만 settle한다", async () => {
    const gate = deferred<ChangeDecision>();
    const onChange = vi.fn(() => gate.promise);
    const { result } = renderHook(() => useHarness(onChange));

    act(() => {
      result.current.submit(replaceProposalA);
      result.current.submit(replaceProposalB);
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(result.current.mutationPending).toBe(true);
    await act(async () => gate.resolve({ status: "accepted" }));
    expect(result.current.state).toEqual({ status: "idle" });
    expect(result.current.mutationPending).toBe(false);
  });

  it("cancel은 signal을 한 번 abort하고 늦은 resolve를 무시한다", async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const abort = vi.fn();
    const onChange = vi.fn((_event, context) => {
      signal = context.signal;
      signal.addEventListener("abort", abort);
      return gate.promise;
    });
    const { result } = renderHook(() => useHarness(onChange));
    act(() => result.current.submit(replaceProposalA));
    const generation = expectPending(result.current.state);

    act(() => {
      result.current.cancel(generation);
      result.current.cancel(generation);
    });

    expect(signal.aborted).toBe(true);
    expect(abort).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve({ status: "accepted" }));
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it.each([
    ["READ_ONLY", "replace", "read only"],
    ["UNWRITABLE_ANCESTOR", "insert", "ancestor blocked"],
    ["STALE_SNAPSHOT", "remove", "stale path"],
  ] as const)(
    "%s proposal 실패는 adapter를 건너뛰고 origin rejected state가 된다",
    (code, kind, message) => {
      const onChange = vi.fn();
      const proposal = {
        ok: false,
        code,
        kind,
        path: aPath,
        message,
      } satisfies ChangeProposal<typeof baseRoot>;
      const { result } = renderHook(() => useHarness(onChange));

      act(() => result.current.submit(proposal));

      expect(onChange).not.toHaveBeenCalled();
      expect(result.current.state).toMatchObject({
        status: "rejected",
        kind,
        path: aPath,
        pathKey: '["property","a"]',
        message,
      });
    },
  );

  it.each([
    ["undefined", undefined],
    ["accepted object", { status: "accepted" }],
  ] as const)(
    "sync %s decision은 accepted terminal transition 뒤 idle이 된다",
    async (_label, decision) => {
      const onChange = vi.fn(() => decision);
      const { result } = renderHook(() => useHarness(onChange));

      await act(async () => result.current.submit(replaceProposalA));

      expect(result.current.state.status).toBe("idle");
      expect(result.current.mutationPending).toBe(false);
    },
  );

  it("accepted terminal transition을 consumer가 관찰한 뒤 idle로 돌아간다", async () => {
    const observedStates: ChangeTransactionState[] = [];
    const onChange = vi.fn(() => ({ status: "accepted" as const }));
    const { result } = renderHook(() => {
      const transaction = useHarness(onChange);
      useEffect(() => {
        observedStates.push(transaction.state);
      }, [transaction.state]);
      return transaction;
    });

    await act(async () => result.current.submit(replaceProposalA));

    expect(observedStates).toContainEqual({
      status: "accepted",
      generation: 1,
      kind: "replace",
      origin: "immediate",
      path: aPath,
      pathKey: '["property","a"]',
    });
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it.each([
    ["false", false, "Validation Error"],
    [
      "structured",
      { status: "rejected", message: "Denied safely" },
      "Denied safely",
    ],
    ["message absent", { status: "rejected" }, "Validation Error"],
  ] as const)(
    "sync %s rejection은 안전한 message로 origin에 유지된다",
    (_label, decision, message) => {
      const onChange: ChangeHandler<typeof baseRoot> = () => decision;
      const { result } = renderHook(() => useHarness(onChange));

      act(() => result.current.submit(replaceProposalA));

      expect(result.current.state).toMatchObject({
        status: "rejected",
        message,
      });
    },
  );

  it("own undefined message rejection은 console error 없이 validation fallback을 쓴다", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const decision = {
      status: "rejected",
      message: undefined,
    } satisfies ChangeDecision;
    const { result } = renderHook(() => useHarness(() => decision));

    act(() => result.current.submit(replaceProposalA));

    expect(result.current.state).toMatchObject({
      status: "rejected",
      message: "Validation Error",
    });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("sync throw는 raw cause를 log하고 validationMessage만 failed state에 둔다", () => {
    const cause = new Error("raw sync secret");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() =>
      useHarness(() => {
        throw cause;
      }),
    );

    act(() => result.current.submit(replaceProposalA));

    expect(error).toHaveBeenCalledWith(cause);
    expect(result.current.state).toMatchObject({
      status: "failed",
      message: "Validation Error",
    });
    expect(result.current.state).not.toHaveProperty("message", cause.message);
    error.mockRestore();
  });

  it("Promise rejection은 consume하고 raw cause 대신 validationMessage를 유지한다", async () => {
    const cause = new Error("raw async secret");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() =>
      useHarness(() => Promise.reject(cause)),
    );

    act(() => result.current.submit(replaceProposalA));
    expect(result.current.state.status).toBe("pending");
    await act(async () => {});

    expect(error).toHaveBeenCalledWith(cause);
    expect(result.current.state).toMatchObject({
      status: "failed",
      message: "Validation Error",
    });
    error.mockRestore();
  });

  it("throwing then getter를 안전하게 격리해 failed로 만든다", () => {
    const cause = new Error("raw then getter secret");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const hostile = Object.defineProperty({}, "then", {
      get(): never {
        throw cause;
      },
    });
    const { result } = renderHook(() =>
      useHarness(() => hostile as PromiseLike<ChangeDecision>),
    );

    act(() => result.current.submit(replaceProposalA));

    expect(error).toHaveBeenCalledWith(cause);
    expect(result.current.state).toMatchObject({
      status: "failed",
      message: "Validation Error",
    });
    error.mockRestore();
  });

  it("호출 중 throw하는 thenable을 rejection으로 consume한다", async () => {
    const cause = new Error("raw then call secret");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const hostile = {
      then(): never {
        throw cause;
      },
    };
    const { result } = renderHook(() =>
      useHarness(() => hostile as unknown as PromiseLike<ChangeDecision>),
    );

    act(() => result.current.submit(replaceProposalA));
    await act(async () => {});

    expect(error).toHaveBeenCalledWith(cause);
    expect(result.current.state).toMatchObject({
      status: "failed",
      message: "Validation Error",
    });
    error.mockRestore();
  });

  it("invalid sync result는 fail closed하고 normalizer 오류만 log한다", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useHarness(() => true as never));

    act(() => result.current.submit(replaceProposalA));

    expect(error).toHaveBeenCalledWith(expect.any(TypeError));
    expect(result.current.state).toMatchObject({
      status: "failed",
      message: "Validation Error",
    });
    error.mockRestore();
  });

  it("canonical value와 identity가 다른 stale proposal은 adapter를 호출하지 않는다", () => {
    const onChange = vi.fn(() => ({ status: "accepted" as const }));
    const { result } = renderHook(() =>
      useHarness(onChange, { a: 9, b: 9 }),
    );

    act(() => result.current.submit(replaceProposalA));

    expect(onChange).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("initial value가 proposal nextRoot identity여도 stale submit을 거부한다", () => {
    const onChange = vi.fn(() => ({ status: "accepted" as const }));
    const { result } = renderHook(() =>
      useHarness(onChange, replaceProposalA.nextRoot),
    );

    act(() => result.current.submit(replaceProposalA));

    expect(onChange).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("previousRoot와 nextRoot identity echo는 pending generation을 유지한다", async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const { result, rerender } = renderHook(
      ({ value }) => useHarness(onChange, value),
      { initialProps: { value: baseRoot } },
    );
    act(() => result.current.submit(replaceProposalA));
    const generation = expectPending(result.current.state);

    rerender({ value: replaceProposalA.nextRoot });
    expect(result.current.state).toMatchObject({
      status: "pending",
      generation,
    });
    expect(signal.aborted).toBe(false);
    rerender({ value: baseRoot });
    expect(result.current.state).toMatchObject({
      status: "pending",
      generation,
    });

    await act(async () => gate.resolve({ status: "accepted" }));
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("arbitrary value identity는 pending을 supersede하고 late result를 무시한다", async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const { result, rerender } = renderHook(
      ({ value }) => useHarness(onChange, value),
      { initialProps: { value: baseRoot } },
    );
    act(() => result.current.submit(replaceProposalA));

    rerender({ value: { a: 9, b: 9 } });

    expect(signal.aborted).toBe(true);
    expect(result.current.state).toEqual({ status: "idle" });
    await act(async () => gate.resolve({ status: "accepted" }));
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("adapters identity 변경은 pending을 abort하고 idle로 전이한다", () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const { result, rerender } = renderHook(
      ({ adapters }) => useHarness(onChange, baseRoot, adapters),
      { initialProps: { adapters: noAdapters } },
    );
    act(() => result.current.submit(replaceProposalA));

    rerender({ adapters: Object.freeze([]) as readonly ValueAdapter[] });

    expect(signal.aborted).toBe(true);
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("expected echo와 adapters 교체가 commit된 뒤 settlement가 와도 stale accepted callback을 실행하지 않는다", async () => {
    const gate = deferred<ChangeDecision>();
    const accepted = vi.fn();
    let signal!: AbortSignal;
    let abortedWhenSettlementWasIssued: boolean | undefined;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const nextAdapters = Object.freeze([]) as readonly ValueAdapter[];
    const { result, rerender } = renderHook(
      ({ value, adapters, settleAfterCommit }) => {
        const transaction = useHarness(onChange, value, adapters);
        useLayoutEffect(() => {
          if (settleAfterCommit) {
            abortedWhenSettlementWasIssued = signal.aborted;
            gate.resolve({ status: "accepted" });
          }
        }, [settleAfterCommit]);
        return transaction;
      },
      {
        initialProps: {
          value: baseRoot,
          adapters: noAdapters,
          settleAfterCommit: false,
        },
      },
    );
    act(() => result.current.submit(replaceProposalA, { onAccepted: accepted }));

    rerender({
      value: replaceProposalA.nextRoot,
      adapters: nextAdapters,
      settleAfterCommit: true,
    });
    await act(async () => {});

    expect(abortedWhenSettlementWasIssued).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(accepted).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("onChange capability 제거는 pending을 abort하고 idle로 전이한다", () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const { result, rerender } = renderHook(
      ({ handler }) => useHarness(handler),
      {
        initialProps: {
          handler: onChange as ChangeHandler<typeof baseRoot> | undefined,
        },
      },
    );
    act(() => result.current.submit(replaceProposalA));

    rerender({ handler: undefined });

    expect(signal.aborted).toBe(true);
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("inline handler identity 교체는 캡처한 handler와 pending generation을 유지한다", async () => {
    const gate = deferred<ChangeDecision>();
    let signal!: AbortSignal;
    const first = vi.fn((_event, context) => {
      signal = context.signal;
      return gate.promise;
    }) satisfies ChangeHandler<typeof baseRoot>;
    const second = vi.fn(() => false as const) satisfies ChangeHandler<
      typeof baseRoot
    >;
    const { result, rerender } = renderHook(
      ({ handler }) => useHarness(handler),
      { initialProps: { handler: first as ChangeHandler<typeof baseRoot> } },
    );
    act(() => result.current.submit(replaceProposalA));
    const generation = expectPending(result.current.state);

    rerender({ handler: second });

    expect(signal.aborted).toBe(false);
    expect(result.current.state).toMatchObject({
      status: "pending",
      generation,
    });
    await act(async () => gate.resolve({ status: "accepted" }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it.each(settledDecisionCases)(
    "settled %s 뒤 unmount는 완료된 signal을 abort하지 않는다",
    (_status, decision) => {
      let signal!: AbortSignal;
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const onChange = vi.fn((_event, context) => {
        signal = context.signal;
        return decision as unknown as ChangeDecision;
      }) satisfies ChangeHandler<typeof baseRoot>;
      const { result, unmount } = renderHook(() => useHarness(onChange));

      act(() => result.current.submit(replaceProposalA));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(result.current.mutationPending).toBe(false);

      unmount();

      expect(signal.aborted).toBe(false);
      error.mockRestore();
    },
  );

  it.each(settledDecisionCases)(
    "settled %s 뒤 adapters identity 변경은 완료된 signal을 abort하지 않는다",
    async (_status, decision) => {
      let signal!: AbortSignal;
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const onChange = vi.fn((_event, context) => {
        signal = context.signal;
        return decision as unknown as ChangeDecision;
      }) satisfies ChangeHandler<typeof baseRoot>;
      const { result, rerender } = renderHook(
        ({ adapters }) => useHarness(onChange, baseRoot, adapters),
        { initialProps: { adapters: noAdapters } },
      );

      act(() => result.current.submit(replaceProposalA));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(result.current.mutationPending).toBe(false);

      rerender({ adapters: Object.freeze([]) as readonly ValueAdapter[] });
      await act(async () => {});

      expect(signal.aborted).toBe(false);
      expect(result.current.state).toEqual({ status: "idle" });
      error.mockRestore();
    },
  );

  it("unmount는 controller를 한 번 abort하고 late rejection을 warning 없이 consume한다", async () => {
    const gate = deferred<ChangeDecision>();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const abort = vi.fn();
    let signal!: AbortSignal;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      signal.addEventListener("abort", abort);
      return gate.promise;
    };
    const { result, unmount } = renderHook(() => useHarness(onChange), {
      wrapper: StrictMode,
    });
    act(() => result.current.submit(replaceProposalA));

    unmount();
    await act(async () => gate.reject(new Error("late rejection")));

    expect(signal.aborted).toBe(true);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("unmount layout cleanup이 settlement를 발행하기 전에 pending ownership과 signal을 회수한다", async () => {
    const gate = deferred<ChangeDecision>();
    const accepted = vi.fn();
    let signal!: AbortSignal;
    let abortedWhenSettlementWasIssued: boolean | undefined;
    const onChange: ChangeHandler<typeof baseRoot> = (_event, context) => {
      signal = context.signal;
      return gate.promise;
    };
    const { result, unmount } = renderHook(() => {
      const transaction = useHarness(onChange);
      useLayoutEffect(
        () => () => {
          abortedWhenSettlementWasIssued = signal.aborted;
          gate.resolve({ status: "accepted" });
        },
        [],
      );
      return transaction;
    });
    act(() => result.current.submit(replaceProposalA, { onAccepted: accepted }));

    unmount();
    await act(async () => {});

    expect(abortedWhenSettlementWasIssued).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(accepted).not.toHaveBeenCalled();
  });

  it("cancel과 dismiss는 stale generation을 무시하고 matching generation만 종료한다", () => {
    const onChange = vi.fn(() => ({
      status: "rejected" as const,
      message: "Denied",
    }));
    const { result } = renderHook(() => useHarness(onChange));
    act(() => result.current.submit(replaceProposalA));
    const generation = expectGeneration(result.current.state);

    act(() => {
      result.current.cancel(generation + 1);
      result.current.dismiss(generation + 1);
    });
    expect(result.current.state).toMatchObject({
      status: "rejected",
      generation,
    });

    act(() => result.current.dismiss(generation));
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("새 submit은 이전 settled error를 교체하고 generation을 증가시킨다", () => {
    const onChange = vi
      .fn<ChangeHandler<typeof baseRoot>>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce({ status: "rejected", message: "Second denied" });
    const { result } = renderHook(() => useHarness(onChange));
    act(() => result.current.submit(replaceProposalA));
    const firstGeneration = expectGeneration(result.current.state);

    act(() => result.current.submit(replaceProposalB));

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(result.current.state).toMatchObject({
      status: "rejected",
      generation: firstGeneration + 1,
      path: bPath,
      message: "Second denied",
    });
  });

  it("settled error는 같은 identity에서 유지되고 외부 invalidation 때 idle로 사라진다", () => {
    const onChange = vi.fn(() => false as const);
    const { result, rerender } = renderHook(
      ({ adapters }) => useHarness(onChange, baseRoot, adapters),
      { initialProps: { adapters: noAdapters } },
    );
    act(() => result.current.submit(replaceProposalA));
    const generation = expectGeneration(result.current.state);

    rerender({ adapters: noAdapters });
    expect(result.current.state).toMatchObject({
      status: "rejected",
      generation,
    });
    rerender({ adapters: Object.freeze([]) as readonly ValueAdapter[] });
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("취소된 이전 generation의 reverse-order settlement가 새 pending을 덮지 않는다", async () => {
    const first = deferred<ChangeDecision>();
    const second = deferred<ChangeDecision>();
    const onChange = vi
      .fn<ChangeHandler<typeof baseRoot>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useHarness(onChange));
    act(() => result.current.submit(replaceProposalA));
    const firstGeneration = expectPending(result.current.state);
    act(() => result.current.cancel(firstGeneration));
    act(() => result.current.submit(replaceProposalB));
    const secondGeneration = expectPending(result.current.state);

    await act(async () => first.resolve({ status: "accepted" }));
    expect(result.current.state).toMatchObject({
      status: "pending",
      generation: secondGeneration,
    });
    await act(async () =>
      second.resolve({ status: "rejected", message: "Second denied" }),
    );
    expect(result.current.state).toMatchObject({
      status: "rejected",
      generation: secondGeneration,
      message: "Second denied",
    });
  });

  it.each([
    ["accepted", { status: "accepted" }],
    ["rejected", { status: "rejected", message: "Denied safely" }],
  ] as const)(
    "%s decision Proxy trap 재진입 cancel이 이기고 late settle을 기록하지 않는다",
    async (_label, decisionShape) => {
      const gate = deferred<ChangeDecision>();
      const onChange = vi.fn(() => gate.promise);
      const observedStates: ChangeTransactionState[] = [];
      const { result } = renderHook(() => {
        const transaction = useHarness(onChange);
        useEffect(() => {
          observedStates.push(transaction.state);
        }, [transaction.state]);
        return transaction;
      });
      act(() => result.current.submit(replaceProposalA));
      const generation = expectPending(result.current.state);

      const getPrototypeOf = vi.fn((target: object) => {
        // isSafeDecisionObject가 읽는 첫 trap이다 — 여기서 재진입한 cancel이 먼저
        // pending ownership을 가져가야 한다.
        result.current.cancel(generation);
        return Object.getPrototypeOf(target);
      });
      const reentrant = new Proxy(decisionShape, { getPrototypeOf });

      await act(async () => {
        gate.resolve(reentrant as unknown as ChangeDecision);
      });

      expect(getPrototypeOf).toHaveBeenCalledTimes(1);
      // "accepted"는 idle로 자동 복귀하는 transient 상태라 최종 state만으로는 중간에
      // 한 번이라도 late-settle이 반영됐는지 알 수 없다 — 관찰된 모든 상태를 확인한다.
      expect(observedStates.some((state) => state.status === decisionShape.status)).toBe(
        false,
      );
      expect(result.current.state).toEqual({ status: "idle" });

      act(() => result.current.dismiss(generation));
      expect(result.current.state).toEqual({ status: "idle" });
    },
  );

  it("never-settling adapter에는 timeout이나 retry를 만들지 않는다", async () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn(() => new Promise<ChangeDecision>(() => {}));
      const { result } = renderHook(() => useHarness(onChange));
      act(() => result.current.submit(replaceProposalA));
      const generation = expectPending(result.current.state);

      await act(async () => vi.advanceTimersByTimeAsync(86_400_000));

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(result.current.state).toMatchObject({
        status: "pending",
        generation,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
