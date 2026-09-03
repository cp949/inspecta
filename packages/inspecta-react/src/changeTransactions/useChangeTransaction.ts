import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChangeEvent, ChangeHandler } from "../types.js";
import { formatDocumentPathIdentity } from "../valueAdapters/documentPath.js";
import type { ChangeProposal } from "../valueAdapters/internalTypes.js";
import type { DocumentPath, ValueAdapter } from "../valueAdapters/types.js";
import {
  normalizeChangeDecision,
  type NormalizedChangeDecision,
} from "./decision.js";

export type ChangeTransactionState =
  | { readonly status: "idle" }
  | {
      readonly status: "pending";
      readonly generation: number;
      readonly kind: ChangeEvent<unknown>["kind"];
      readonly origin: ChangeTransactionOrigin;
      readonly path: DocumentPath;
      readonly pathKey: string;
      /** controlled `value`가 이 identity를 publish해도 generation은 계속 유효하다. */
      readonly expectedNextRoot: unknown;
    }
  | {
      readonly status: "accepted" | "rejected" | "failed";
      readonly generation: number;
      readonly kind: ChangeEvent<unknown>["kind"];
      readonly origin: ChangeTransactionOrigin;
      readonly path: DocumentPath;
      readonly pathKey: string;
      readonly message?: string;
    };

export interface AcceptedChangeTransaction {
  readonly generation: number;
  readonly kind: ChangeEvent<unknown>["kind"];
  readonly pathKey: string;
  readonly nextRoot: unknown;
}

export type ChangeTransactionOrigin = "form" | "immediate";

export interface ChangeTransactionSubmitOptions {
  /** viewer 내부에서 pending/error UI를 소유하는 presentation 종류. */
  readonly origin?: ChangeTransactionOrigin;
  /** 해당 generation이 accepted될 때만 한 번 실행하는 viewer-internal lifecycle hook. */
  readonly onAccepted?: (accepted: AcceptedChangeTransaction) => void;
}

export interface ChangeTransactionApi {
  readonly state: ChangeTransactionState;
  readonly mutationPending: boolean;
  /** accepted settlement를 idle 전환 뒤에도 viewer cleanup gate가 확인한다. */
  readonly acceptedTransactionRef: Readonly<{
    current: AcceptedChangeTransaction | undefined;
  }>;
  submit(
    proposal: ChangeProposal<unknown>,
    options?: ChangeTransactionSubmitOptions,
  ): void;
  cancel(generation: number): void;
  dismiss(generation: number): void;
}

interface TransactionRecord {
  readonly generation: number;
  readonly kind: ChangeEvent<unknown>["kind"];
  readonly origin: ChangeTransactionOrigin;
  readonly path: DocumentPath;
  readonly pathKey: string;
  readonly previousRoot: unknown;
  readonly nextRoot: unknown;
  readonly adaptersIdentity: readonly ValueAdapter[];
  readonly onAccepted?: (accepted: AcceptedChangeTransaction) => void;
  controller?: AbortController;
  phase: "pending" | "settled";
}

const IDLE: ChangeTransactionState = Object.freeze({ status: "idle" });
const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

function abortOnce(transaction: TransactionRecord): void {
  if (
    transaction.controller !== undefined &&
    !transaction.controller.signal.aborted
  ) {
    transaction.controller.abort();
  }
}

function transactionState(
  transaction: TransactionRecord,
  status: Exclude<ChangeTransactionState["status"], "idle">,
  message?: string,
): Exclude<ChangeTransactionState, { readonly status: "idle" }> {
  const base = {
    generation: transaction.generation,
    kind: transaction.kind,
    origin: transaction.origin,
    path: transaction.path,
    pathKey: transaction.pathKey,
  };
  if (status === "pending") {
    return {
      status,
      ...base,
      expectedNextRoot: transaction.nextRoot,
    };
  }
  return {
    status,
    ...base,
    ...(message === undefined ? {} : { message }),
  };
}

function readThen(
  value: unknown,
): ((...args: unknown[]) => unknown) | undefined {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return undefined;
  }
  const then = Reflect.get(value, "then");
  return typeof then === "function" ? then : undefined;
}

function assimilateThenable(
  value: unknown,
  then: (...args: unknown[]) => unknown,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    Reflect.apply(then, value, [resolve, reject]);
  });
}

export function useChangeTransaction<Root>(options: {
  readonly value: Root;
  readonly adaptersIdentity: readonly ValueAdapter[];
  readonly onChange: ChangeHandler<Root> | undefined;
  readonly validationMessage: string;
  /** projection 같은 내부 소비자에게 React commit 전 transaction 경계를 동기 전달한다. */
  readonly onStateChange?: (state: ChangeTransactionState) => void;
}): ChangeTransactionApi {
  const { value, adaptersIdentity, onChange, validationMessage, onStateChange } = options;
  const [state, setState] = useState<ChangeTransactionState>(IDLE);
  const generationRef = useRef(0);
  const transactionRef = useRef<TransactionRecord | undefined>(undefined);
  const acceptedTransactionRef = useRef<AcceptedChangeTransaction | undefined>(undefined);
  const publishState = useCallback(
    (next: ChangeTransactionState): void => {
      onStateChange?.(next);
      setState(next);
    },
    [onStateChange],
  );

  const ownsPending = useCallback((transaction: TransactionRecord): boolean => {
    return (
      transactionRef.current === transaction && transaction.phase === "pending"
    );
  }, []);

  const fail = useCallback(
    (transaction: TransactionRecord, cause: unknown): void => {
      if (!ownsPending(transaction)) {
        return;
      }
      console.error(cause);
      transaction.phase = "settled";
      transaction.controller = undefined;
      publishState(transactionState(transaction, "failed", validationMessage));
    },
    [ownsPending, publishState, validationMessage],
  );

  const settle = useCallback(
    (transaction: TransactionRecord, result: unknown): void => {
      if (!ownsPending(transaction)) {
        return;
      }
      let decision: NormalizedChangeDecision;
      try {
        decision = normalizeChangeDecision(result);
      } catch (cause) {
        fail(transaction, cause);
        return;
      }
      // normalizeChangeDecision은 Proxy prototype/ownKeys/descriptor trap을 실행한다.
      // 그 trap이 재진입한 cancel/dismiss/새 submit으로 pending 소유권이 넘어갔을 수
      // 있으므로, 반환된 decision을 phase/controller/state에 실제로 반영하기 전에
      // 소유권을 다시 확인한다 — reentrant cancel이 이겨야 stale generation이 terminal
      // state를 덮어쓰지 않는다.
      if (!ownsPending(transaction)) {
        return;
      }
      transaction.phase = "settled";
      transaction.controller = undefined;
      if (decision.status === "accepted") {
        const accepted: AcceptedChangeTransaction = {
          generation: transaction.generation,
          kind: transaction.kind,
          pathKey: transaction.pathKey,
          nextRoot: transaction.nextRoot,
        };
        acceptedTransactionRef.current = accepted;
        transactionRef.current = undefined;
        publishState(transactionState(transaction, "accepted"));
        try {
          transaction.onAccepted?.(accepted);
        } catch (cause) {
          // lifecycle hook은 accepted transaction을 되돌리거나 UI 상태를 실패로 바꾸지 않는다.
          console.error(cause);
        }
        return;
      }
      publishState(
        transactionState(
          transaction,
          "rejected",
          decision.message ?? validationMessage,
        ),
      );
    },
    [fail, ownsPending, publishState, validationMessage],
  );

  const submit = useCallback(
    (
      proposal: ChangeProposal<unknown>,
      options?: ChangeTransactionSubmitOptions,
    ): void => {
      if (transactionRef.current?.phase === "pending") {
        return;
      }
      acceptedTransactionRef.current = undefined;
      if (!proposal.ok) {
        if (proposal.code === "INVALID_INPUT") {
          return;
        }
        const transaction: TransactionRecord = {
          generation: generationRef.current + 1,
          kind: proposal.kind,
          origin: options?.origin ?? "immediate",
          path: proposal.path,
          pathKey: formatDocumentPathIdentity(proposal.path),
          previousRoot: value,
          nextRoot: value,
          adaptersIdentity,
          phase: "settled",
        };
        generationRef.current = transaction.generation;
        transactionRef.current = transaction;
        publishState(transactionState(transaction, "rejected", proposal.message));
        return;
      }
      if (!Object.is(value, proposal.previousRoot)) {
        const transaction = transactionRef.current;
        if (transaction !== undefined) {
          abortOnce(transaction);
          transactionRef.current = undefined;
        }
        publishState(IDLE);
        return;
      }
      if (onChange === undefined) {
        return;
      }

      const controller = new AbortController();
      const transaction: TransactionRecord = {
        generation: generationRef.current + 1,
        kind: proposal.kind,
        origin: options?.origin ?? "immediate",
        path: proposal.path,
        pathKey: formatDocumentPathIdentity(proposal.path),
        previousRoot: proposal.previousRoot,
        nextRoot: proposal.nextRoot,
        adaptersIdentity,
        onAccepted: options?.onAccepted,
        controller,
        phase: "pending",
      };
      generationRef.current = transaction.generation;
      transactionRef.current = transaction;
      publishState(transactionState(transaction, "pending"));

      const event: ChangeEvent<Root> = {
        kind: proposal.kind,
        path: proposal.path,
        adapterId: proposal.adapterId,
        previousRoot: proposal.previousRoot as Root,
        nextRoot: proposal.nextRoot as Root,
        ...("previousValue" in proposal
          ? { previousValue: proposal.previousValue }
          : {}),
        ...("nextValue" in proposal ? { nextValue: proposal.nextValue } : {}),
      };

      let result: unknown;
      try {
        result = onChange(event, { signal: controller.signal });
      } catch (cause) {
        fail(transaction, cause);
        return;
      }

      let then: ((...args: unknown[]) => unknown) | undefined;
      try {
        then = readThen(result);
      } catch (cause) {
        fail(transaction, cause);
        return;
      }
      if (then === undefined) {
        settle(transaction, result);
        return;
      }
      void assimilateThenable(result, then).then(
        (decision) => settle(transaction, decision),
        (cause) => fail(transaction, cause),
      );
    },
    [adaptersIdentity, fail, onChange, publishState, settle, value],
  );

  const cancel = useCallback((generation: number): void => {
    const transaction = transactionRef.current;
    if (transaction === undefined || transaction.generation !== generation) {
      return;
    }
    abortOnce(transaction);
    transactionRef.current = undefined;
    publishState(IDLE);
  }, [publishState]);

  const dismiss = useCallback((generation: number): void => {
    const transaction = transactionRef.current;
    if (
      transaction === undefined ||
      transaction.generation !== generation ||
      transaction.phase === "pending"
    ) {
      return;
    }
    transactionRef.current = undefined;
    publishState(IDLE);
  }, [publishState]);

  useIsomorphicLayoutEffect(() => {
    const transaction = transactionRef.current;
    if (transaction === undefined) {
      return;
    }
    const expectedValue =
      Object.is(value, transaction.previousRoot) ||
      Object.is(value, transaction.nextRoot);
    if (
      onChange !== undefined &&
      adaptersIdentity === transaction.adaptersIdentity &&
      expectedValue
    ) {
      return;
    }
    abortOnce(transaction);
    transactionRef.current = undefined;
    publishState(IDLE);
  }, [adaptersIdentity, onChange, publishState, value]);

  useEffect(() => {
    if (state.status !== "accepted") {
      return;
    }
    const generation = state.generation;
    let active = true;
    queueMicrotask(() => {
      if (!active) {
        return;
      }
      setState((current) =>
        current.status === "accepted" && current.generation === generation
          ? IDLE
          : current,
      );
    });
    return () => {
      active = false;
    };
  }, [state]);

  useIsomorphicLayoutEffect(
    () => () => {
      const transaction = transactionRef.current;
      if (transaction !== undefined) {
        abortOnce(transaction);
        transactionRef.current = undefined;
      }
    },
    [],
  );

  return useMemo(
    () => ({
      state,
      mutationPending: state.status === "pending",
      acceptedTransactionRef,
      submit,
      cancel,
      dismiss,
    }),
    [cancel, dismiss, state, submit],
  );
}
