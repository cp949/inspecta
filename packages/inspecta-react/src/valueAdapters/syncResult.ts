export type SynchronousResultInspection =
  | { readonly ok: true; readonly isPromiseLike: boolean }
  | { readonly ok: false; readonly cause: unknown };

/**
 * 동기 contract 결과의 thenable 여부를 getter 예외까지 보존해 검사한다.
 * thenable로 판정되면 fail-closed 처리(ASYNC_RESULT)와 별개로 원본 promise의
 * rejection을 즉시 소비해, 호출자가 버린 뒤 전역 unhandledrejection으로 새는 것을 막는다.
 */
export function inspectSynchronousResult(
  value: unknown,
): SynchronousResultInspection {
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function")
  ) {
    return { ok: true, isPromiseLike: false };
  }

  try {
    const then = Reflect.get(value, "then");
    const isPromiseLike = typeof then === "function";
    if (isPromiseLike) {
      consumeThenableRejection(value, then);
    }
    return { ok: true, isPromiseLike };
  } catch (cause) {
    return { ok: false, cause };
  }
}

/** thenable을 한 번만 구독해 rejection을 조용히 소비한다. reason은 어디에도 노출하지 않는다. */
function consumeThenableRejection(
  thenable: object,
  then: (onFulfilled: unknown, onRejected: (reason: unknown) => void) => void,
): void {
  new Promise((_resolve, reject) => {
    try {
      then.call(thenable, () => {}, reject);
    } catch (cause) {
      reject(cause);
    }
  }).catch(() => {});
}
