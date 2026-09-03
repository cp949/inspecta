import type { ChangeDecision, ChangeHandler } from "@cp949/inspecta-react";

export const ASYNC_DEMO_DELAY_MS = 700;

export type ChangeMode = "sync" | "async-accept" | "async-reject";

interface DemoChangeHandlerOptions<Root> {
  readonly mode: ChangeMode;
  readonly setValue: (value: Root) => void;
  readonly waitForDelay?: (signal: AbortSignal) => Promise<void>;
}

function waitForLocalChangeDelay(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();

  return new Promise((resolve) => {
    const finish = () => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = window.setTimeout(finish, ASYNC_DEMO_DELAY_MS);
    const onAbort = () => {
      window.clearTimeout(timer);
      finish();
    };

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createDemoChangeHandler<Root>({
  mode,
  setValue,
  waitForDelay = waitForLocalChangeDelay,
}: DemoChangeHandlerOptions<Root>): ChangeHandler<Root> {
  return (event, { signal }) => {
    if (mode === "sync") {
      setValue(event.nextRoot);
      return;
    }

    return waitForDelay(signal).then((): ChangeDecision => {
      if (signal.aborted) return { status: "rejected" };

      if (mode === "async-reject") {
        return { status: "rejected", message: "Demo: local async rejection" };
      }

      setValue(event.nextRoot);
      return { status: "accepted" };
    });
  };
}
