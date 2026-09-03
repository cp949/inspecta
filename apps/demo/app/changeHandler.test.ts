import { describe, expect, it } from "vitest";
import type { ChangeEvent, ChangeDecision } from "@cp949/inspecta-react";
import { createDemoChangeHandler } from "./changeHandler";

const previousRoot = { count: 1 };
const nextRoot = { count: 2 };
const event = {
  kind: "replace",
  path: [],
  adapterId: "inspecta.number",
  previousRoot,
  nextRoot,
  previousValue: 1,
  nextValue: 2,
} satisfies ChangeEvent<unknown>;

function createControlledDelay() {
  let settle: (() => void) | undefined;

  return {
    waitForDelay: () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    settle: () => {
      if (settle === undefined) throw new Error("delay가 시작되지 않았습니다.");
      settle();
    },
  };
}

async function settleDecision(
  decision: ChangeDecision | PromiseLike<ChangeDecision>,
): Promise<ChangeDecision> {
  return await decision;
}

describe("createDemoChangeHandler", () => {
  it("동기 mode는 nextRoot를 즉시 publish하고 undefined를 반환한다", () => {
    const published: unknown[] = [];
    const handler = createDemoChangeHandler({
      mode: "sync",
      setValue: (value) => published.push(value),
    });

    const result = handler(event, { signal: new AbortController().signal });

    expect(published).toEqual([nextRoot]);
    expect(result).toBeUndefined();
    expect(typeof (result as PromiseLike<unknown> | undefined)?.then).toBe(
      "undefined",
    );
  });

  it("비동기 승인 mode는 delay settlement 뒤 active signal일 때만 publish한다", async () => {
    const published: unknown[] = [];
    const events: string[] = [];
    const delay = createControlledDelay();
    const handler = createDemoChangeHandler({
      mode: "async-accept",
      setValue: (value) => {
        published.push(value);
        events.push("publish");
      },
      waitForDelay: delay.waitForDelay,
    });

    const result = handler(event, { signal: new AbortController().signal });
    let resultSettled = false;
    const observedResult = Promise.resolve(result).then((decision) => {
      resultSettled = true;
      events.push("accepted");
      return decision;
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(resultSettled).toBe(false);
    expect(published).toEqual([]);
    expect(events).toEqual([]);

    delay.settle();
    await expect(observedResult).resolves.toEqual({
      status: "accepted",
    });
    expect(published).toEqual([nextRoot]);
    expect(events).toEqual(["publish", "accepted"]);
  });

  it("비동기 거부 mode는 값을 publish하지 않고 safe structured rejection을 반환한다", async () => {
    const published: unknown[] = [];
    const delay = createControlledDelay();
    const handler = createDemoChangeHandler({
      mode: "async-reject",
      setValue: (value) => published.push(value),
      waitForDelay: delay.waitForDelay,
    });

    const result = handler(event, { signal: new AbortController().signal });
    delay.settle();

    await expect(settleDecision(result)).resolves.toEqual({
      status: "rejected",
      message: "Demo: local async rejection",
    });
    expect(published).toEqual([]);
  });

  it("delay settlement 전에 abort되면 값을 publish하지 않는다", async () => {
    const published: unknown[] = [];
    const delay = createControlledDelay();
    const controller = new AbortController();
    const handler = createDemoChangeHandler({
      mode: "async-accept",
      setValue: (value) => published.push(value),
      waitForDelay: delay.waitForDelay,
    });

    const result = handler(event, { signal: controller.signal });
    controller.abort();
    delay.settle();

    await expect(settleDecision(result)).resolves.toEqual({
      status: "rejected",
    });
    expect(published).toEqual([]);
  });
});
