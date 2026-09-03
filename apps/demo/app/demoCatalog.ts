import { valueAdapter } from "@cp949/inspecta-react";

export function createDemoSamples() {
  const circular: { name: string; self?: unknown } = { name: "circular root" };
  circular.self = circular;
  const shared = { label: "one object, two paths" };

  return {
    simple: { name: "ohlab", active: true, score: 98.5 },
    nested: {
      user: { id: 1, name: "ohlab", roles: ["admin", "editor"] },
      createdAt: "2026-08-28",
      meta: { count: 3, tags: ["a", "b", "c"] },
    },
    array: Array.from({ length: 12 }, (_, i) => ({ id: i, value: i * i })),
    map: new Map<string, unknown>([
      ["profile", { name: "ohlab" }],
      ["count", 2n],
    ]),
    set: new Set<unknown>(["alpha", 42n, { active: true }]),
    bigint: 9007199254740993n,
    special: {
      date: new Date("2026-08-28T12:00:00.000Z"),
      regexp: /inspecta/gi,
      url: new URL("https://example.com/inspecta"),
      error: new Error("demo error"),
    },
    circular,
    shared: { left: shared, right: shared },
  };
}

export class DemoMoney {
  constructor(
    readonly amount: bigint,
    readonly currency: string,
  ) {}
}

export const demoAdapters = [
  valueAdapter("demo.money")
    .forClass(DemoMoney)
    .scalar((value) => ({
      kind: "money",
      typeLabel: "Money",
      summary: `${value.currency} ${value.amount}`,
      tone: "number",
    }))
    .edit({
      format: (value) => value.amount.toString(),
      parse: (input) =>
        /^-?\d+$/.test(input)
          ? { ok: true, value: new DemoMoney(BigInt(input), "KRW") }
          : { ok: false, message: "Enter an integer." },
    })
    .strictJson((value) => ({
      amount: value.amount.toString(),
      currency: value.currency,
    }))
    .build(),
  valueAdapter("demo.secret")
    .when((value, context): value is string => {
      const segment = context.path.at(-1);
      return (
        typeof value === "string" &&
        segment?.kind === "property" &&
        segment.key === "token"
      );
    })
    .opaque(() => ({
      kind: "secret",
      typeLabel: "Secret",
      summary: "••••",
      tone: "muted",
    }))
    .strictJson(() => "[REDACTED]")
    .hideRawSelection()
    .build(),
] as const;

export function createAdapterSample() {
  return {
    account: new DemoMoney(1200n, "KRW"),
    token: "secret-token-value",
    profile: { displayName: "adapter demo" },
  };
}

export function createVirtualSample() {
  return new Uint32Array(100_000).map((_, index) => index);
}
