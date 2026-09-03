import { describe, expect, it, vi } from "vitest";
import { valueAdapter } from "../src/valueAdapters/builder.js";
import { copyValue } from "../src/valueAdapters/copy.js";
import { createValueSnapshot } from "../src/valueAdapters/snapshot.js";
import type {
  ResolvedNode,
  ValueSnapshot,
} from "../src/valueAdapters/internalTypes.js";
import type {
  AdapterDiagnostic,
  JsonValue,
} from "../src/valueAdapters/types.js";

class Money {
  constructor(readonly amount: bigint) {}
}

function propertyPath(key: string) {
  return [{ kind: "property", key, label: key }] as const;
}

describe("값 복사", () => {
  it("JSON subtree를 strict JSON으로 복사한다", () => {
    const snapshot = createValueSnapshot({ a: [1, true, null] }, []);

    expect(copyValue(snapshot, [], "strict-json", {})).toEqual({
      ok: true,
      format: "strict-json",
      path: [],
      text: '{\n  "a": [\n    1,\n    true,\n    null\n  ]\n}',
    });
  });

  it.each([
    ["BigInt", 42n],
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["Symbol", Symbol("token")],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1])],
    ["binary", new Uint8Array([1, 2])],
  ])("%s는 손실 변환 없이 strict JSON 복사를 거부한다", (_label, value) => {
    expect(
      copyValue(createValueSnapshot(value, []), [], "strict-json", {}),
    ).toMatchObject({
      ok: false,
      code: "NON_JSON_VALUE",
      path: [],
    });
  });

  it("opaque와 invalid 값은 지원하지 않는 복사로 거부한다", () => {
    class Unknown {}
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();

    expect(
      copyValue(createValueSnapshot(new Unknown()), [], "strict-json", {}),
    ).toMatchObject({
      ok: false,
      code: "COPY_NOT_SUPPORTED",
      path: [],
    });
    expect(
      copyValue(createValueSnapshot(proxy), [], "strict-json", {}),
    ).toMatchObject({
      ok: false,
      code: "COPY_NOT_SUPPORTED",
      path: [],
    });
  });

  it("strict JSON은 원래 child 순서에서 처음 만난 비지원 중첩 경로를 보고한다", () => {
    const snapshot = createValueSnapshot({
      good: [1],
      bad: { value: 42n },
      later: undefined,
    });

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "NON_JSON_VALUE",
      path: [
        { kind: "property", key: "bad", label: "bad" },
        { kind: "property", key: "value", label: "value" },
      ],
    });
  });

  it.each([
    ["leading", Object.assign(new Array<unknown>(2), { 1: 1 }), 0],
    ["interior", Object.assign(new Array<unknown>(3), { 0: 1, 2: 3 }), 1],
    ["trailing", Object.assign([1], { length: 2 }), 1],
    ["empty", new Array<unknown>(1), 0],
  ])(
    "%s array hole은 strict JSON에서 정확한 index로 거부한다",
    (_label, value, index) => {
      expect(
        copyValue(createValueSnapshot(value), [], "strict-json", {}),
      ).toMatchObject({
        ok: false,
        code: "NON_JSON_VALUE",
        path: [{ kind: "index", index, label: String(index) }],
      });
    },
  );

  it("enumerable accessor를 실행하거나 누락하지 않고 원래 순서의 path에서 거부한다", () => {
    const getter = vi.fn(() => "secret");
    const value = Object.defineProperty({}, "secret", {
      enumerable: true,
      get: getter,
    }) as Record<string, unknown>;
    value.later = 42n;

    expect(
      copyValue(createValueSnapshot(value), [], "strict-json", {}),
    ).toMatchObject({
      ok: false,
      code: "NON_JSON_VALUE",
      path: propertyPath("secret"),
    });
    expect(getter).not.toHaveBeenCalled();
  });

  it("선택한 Document Path의 subtree만 복사한다", () => {
    const snapshot = createValueSnapshot({
      selected: { value: 1 },
      ignored: 42n,
    });

    expect(
      copyValue(snapshot, propertyPath("selected"), "strict-json", {}),
    ).toEqual({
      ok: true,
      format: "strict-json",
      path: propertyPath("selected"),
      text: '{\n  "value": 1\n}',
    });
  });

  it("소비자 strictJson projection을 core strict encoder로 다시 검증한다", () => {
    const money = valueAdapter("money")
      .forClass(Money)
      .scalar((value) => ({
        kind: "money",
        typeLabel: "Money",
        summary: `${value.amount} KRW`,
      }))
      .strictJson((value) => ({
        amount: value.amount.toString(),
        currency: "KRW",
      }))
      .build();

    expect(
      copyValue(
        createValueSnapshot(new Money(1200n), [money]),
        [],
        "strict-json",
        {},
      ),
    ).toEqual({
      ok: true,
      format: "strict-json",
      path: [],
      text: '{\n  "amount": "1200",\n  "currency": "KRW"\n}',
    });
  });

  it.each([
    [
      "throw",
      () => {
        throw new Error("projection boom");
      },
      "ADAPTER_THROW",
    ],
    [
      "Promise-like",
      () => Promise.resolve(null) as unknown as JsonValue,
      "ASYNC_RESULT",
    ],
    ["malformed", () => undefined as unknown as JsonValue, "INVALID_RESULT"],
  ] as const)(
    "strictJson projection의 %s 결과를 격리하고 진단한다",
    (_label, project, code) => {
      const diagnostics: AdapterDiagnostic[] = [];
      const adapter = valueAdapter("broken-copy")
        .forClass(Money)
        .scalar(() => ({
          kind: "money",
          typeLabel: "Money",
          summary: "secret",
        }))
        .strictJson(project)
        .build();
      const snapshot = createValueSnapshot(
        new Money(1n),
        [adapter],
        (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      );

      expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
        ok: false,
        code: "ADAPTER_FAILURE",
        path: [],
      });
      expect(diagnostics).toEqual([
        expect.objectContaining({
          adapterId: "broken-copy",
          phase: "copy",
          code,
          path: [],
        }),
      ]);
    },
  );

  it("순환 projection은 core Reference 규칙을 우회하지 못한다", () => {
    const diagnostics: AdapterDiagnostic[] = [];
    const projected: Record<string, JsonValue> = {};
    projected.self = projected;
    const adapter = valueAdapter("circular-projection")
      .forClass(Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "money" }))
      .strictJson(() => projected)
      .build();
    const snapshot = createValueSnapshot(
      new Money(1n),
      [adapter],
      (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    );

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "ADAPTER_FAILURE",
      path: [],
    });
    expect(diagnostics[0]).toMatchObject({
      adapterId: "circular-projection",
      phase: "copy",
      code: "INVALID_RESULT",
    });
  });

  it("enumerable accessor projection은 getter를 실행하지 않고 adapter failure로 격리한다", () => {
    const getter = vi.fn(() => "secret");
    const projected = Object.defineProperty({}, "secret", {
      enumerable: true,
      get: getter,
    }) as JsonValue;
    const diagnostics: AdapterDiagnostic[] = [];
    const adapter = valueAdapter("accessor-projection")
      .forClass(Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "money" }))
      .strictJson(() => projected)
      .build();
    const snapshot = createValueSnapshot(
      new Money(1n),
      [adapter],
      (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    );

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "ADAPTER_FAILURE",
      path: [],
    });
    expect(diagnostics[0]).toMatchObject({
      adapterId: "accessor-projection",
      phase: "copy",
      code: "INVALID_RESULT",
      path: [],
    });
    expect(getter).not.toHaveBeenCalled();
  });

  it("strict JSON은 circular와 shared Reference를 자동 변환하지 않는다", () => {
    const shared = { value: 1 };
    const value: Record<string, unknown> = { first: shared, second: shared };
    value.self = value;
    const snapshot = createValueSnapshot(value);

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "REFERENCE_NOT_JSON",
      path: propertyPath("second"),
    });
  });

  it("readable 형식은 scalar type tag와 Reference target을 결정적으로 포함한다", () => {
    const shared = { value: 1 };
    const value: Record<string, unknown> = {
      text: "hello",
      bigint: 42n,
      missing: undefined,
      first: shared,
      second: shared,
    };
    value.self = value;

    expect(copyValue(createValueSnapshot(value), [], "readable", {})).toEqual({
      ok: true,
      format: "readable",
      path: [],
      text:
        "{\n" +
        '  "text": "hello",\n' +
        '  "bigint": [BigInt 42n],\n' +
        '  "missing": [Undefined undefined],\n' +
        '  "first": {\n' +
        '    "value": 1\n' +
        "  },\n" +
        '  "second": [Shared → $.first],\n' +
        '  "self": [Circular → $]\n' +
        "}",
    });
  });

  it("readable 형식은 collection child의 원래 순서와 entry label을 보존한다", () => {
    const snapshot = createValueSnapshot(
      new Map<unknown, unknown>([
        [2, "second"],
        ["a", "first"],
      ]),
    );

    expect(copyValue(snapshot, [], "readable", {})).toEqual({
      ok: true,
      format: "readable",
      path: [],
      text: '[Map 2 entries] {\n  "2": "second",\n  "a": "first"\n}',
    });
  });

  it("redacted consumer collection은 self child를 순회하지 않고 semantic summary만 복사한다", () => {
    let childCalls = 0;
    const redacted = valueAdapter("redacted-collection")
      .when(
        (value): value is { token: string; self?: unknown } =>
          value !== null && typeof value === "object" && "token" in value,
      )
      .collection(
        () => ({
          kind: "secret-bag",
          typeLabel: "SecretBag",
          summary: "••••",
          detail: "raw-secret-detail",
        }),
        (value, child) => {
          childCalls += 1;
          return [
            child.property("token", value.token),
            child.property("self", value),
          ];
        },
      )
      .hideRawSelection()
      .build();
    const value: { token: string; self?: unknown } = { token: "raw-secret" };
    value.self = value;

    expect(
      copyValue(createValueSnapshot(value, [redacted]), [], "readable", {
        includeExpandedDetails: true,
      }),
    ).toEqual({
      ok: true,
      format: "readable",
      path: [],
      text: "[SecretBag ••••]",
    });
    expect(childCalls).toBe(0);
  });

  it("primitive semantic cycle은 throw 대신 offending path의 adapter failure와 진단을 반환한다", () => {
    const adapterId = 'recursive":]\n:';
    const diagnostics: AdapterDiagnostic[] = [];
    const recursive = valueAdapter(adapterId)
      .when((value): value is string => value === "loop")
      .collection(
        () => ({ kind: "loop", typeLabel: "Loop", summary: "loop" }),
        (value, child) => [child.entry("again", "again", value)],
      )
      .build();
    const snapshot = createValueSnapshot("loop", [recursive], (diagnostic) => {
      diagnostics.push(diagnostic);
    });

    expect(() => copyValue(snapshot, [], "readable", {})).not.toThrow();
    expect(copyValue(snapshot, [], "readable", {})).toEqual({
      ok: false,
      format: "readable",
      path: [
        {
          kind: "entry",
          adapterId,
          id: "entry-1",
          label: "again",
        },
      ],
      code: "ADAPTER_FAILURE",
      message:
        'Adapter copy failed at $[@entry:"recursive\\":]\\n:":"entry-1":"again"].',
    });
    expect(diagnostics).toEqual([
      expect.objectContaining({
        adapterId,
        phase: "copy",
        code: "INVALID_RESULT",
        path: [
          {
            kind: "entry",
            adapterId,
            id: "entry-1",
            label: "again",
          },
        ],
      }),
    ]);
  });

  it("Reference entry target은 구분자 문자를 포함한 adapter ID를 escaping한다", () => {
    const adapterId = 'bag":]\n:';
    const shared = { value: 1 };
    const bag = { first: shared, second: shared };
    const adapter = valueAdapter(adapterId)
      .when((value): value is typeof bag => value === bag)
      .collection(
        () => ({ kind: "bag", typeLabel: "Bag", summary: "2 entries" }),
        (value, child) => [
          child.entry("first", "first", value.first),
          child.entry("second", "second", value.second),
        ],
      )
      .build();

    expect(
      copyValue(createValueSnapshot(bag, [adapter]), [], "readable", {}).text,
    ).toContain('[Shared → $[@entry:"bag\\":]\\n:":"entry-1":"first"]]');
  });

  it("hideRawSelection occurrence는 readable에 semantic summary만 사용한다", () => {
    const redaction = valueAdapter("redaction")
      .when(
        (value, context): value is { token: string } =>
          value !== null &&
          typeof value === "object" &&
          "token" in value &&
          context.path.at(-1)?.label === "secret",
      )
      .opaque(() => ({
        kind: "secret",
        typeLabel: "Secret",
        summary: "••••",
        detail: "raw-secret-detail",
      }))
      .strictJson(() => "[redacted]")
      .hideRawSelection()
      .build();
    const snapshot = createValueSnapshot({ secret: { token: "raw-secret" } }, [
      redaction,
    ]);

    expect(
      copyValue(snapshot, [], "readable", { includeExpandedDetails: true }),
    ).toEqual({
      ok: true,
      format: "readable",
      path: [],
      text: '{\n  "secret": [Secret ••••]\n}',
    });
    expect(
      copyValue(snapshot, propertyPath("secret"), "strict-json", {}),
    ).toEqual({
      ok: true,
      format: "strict-json",
      path: propertyPath("secret"),
      text: '"[redacted]"',
    });
  });

  it("expanded detail은 명시적으로 요청한 readable 복사에만 포함한다", () => {
    const adapter = valueAdapter("detail")
      .forClass(Money)
      .scalar(() => ({
        kind: "money",
        typeLabel: "Money",
        summary: "1200 KRW",
        detail: "minor units: 120000",
      }))
      .build();
    const snapshot = createValueSnapshot(new Money(1200n), [adapter]);

    expect(copyValue(snapshot, [], "readable", {}).text).toBe(
      "[Money 1200 KRW]",
    );
    expect(
      copyValue(snapshot, [], "readable", { includeExpandedDetails: true })
        .text,
    ).toBe("[Money 1200 KRW]\n  detail: minor units: 120000");
  });

  it("Function source와 Error stack은 expanded detail에서만 노출한다", () => {
    function sample(value: unknown) {
      return value;
    }
    const error = new Error("boom");
    error.stack = "STACK";
    const snapshot = createValueSnapshot({ sample, error });

    const compact = copyValue(snapshot, [], "readable", {});
    expect(compact.text).not.toContain("return value");
    expect(compact.text).not.toContain("STACK");

    const expanded = copyValue(snapshot, [], "readable", {
      includeExpandedDetails: true,
    });
    expect(expanded.text).toContain("source: function sample(value)");
    expect(expanded.text).toContain("return value;");
    expect(expanded.text).toContain("stack: STACK");
  });

  it("negative zero root를 JSON number 0으로 strict 복사한다", () => {
    expect(copyValue(createValueSnapshot(-0), [], "strict-json", {})).toEqual({
      ok: true,
      format: "strict-json",
      path: [],
      text: "0",
    });
  });

  it("nested negative zero를 JSON number 0으로 strict 복사한다", () => {
    expect(copyValue(createValueSnapshot({ nested: [-0] }), [], "strict-json", {})).toEqual({
      ok: true,
      format: "strict-json",
      path: [],
      text: '{\n  "nested": [\n    0\n  ]\n}',
    });
  });

  it("consumer strictJson projection의 negative zero를 JSON number 0으로 복사한다", () => {
    const projecting = valueAdapter("projecting-negative-zero")
      .forClass(Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "money" }))
      .strictJson(() => ({ amount: -0 }))
      .build();

    expect(
      copyValue(createValueSnapshot(new Money(1n), [projecting]), [], "strict-json", {}),
    ).toEqual({
      ok: true,
      format: "strict-json",
      path: [],
      text: '{\n  "amount": 0\n}',
    });
  });

  it("hideRawSelection strictJson failure를 selected adapter의 opaque state로 전이한다", () => {
    const adapter = valueAdapter("hidden-copy-failure")
      .forClass(Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "hidden" }))
      .strictJson(() => {
        throw new Error("copy failed");
      })
      .hideRawSelection()
      .build();
    const snapshot = createValueSnapshot(new Money(1n), [adapter]);
    const node = snapshot.resolvePath([])!;

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "ADAPTER_FAILURE",
    });
    expect(node).toMatchObject({
      adapterId: "hidden-copy-failure",
      documentKind: "opaque",
      presentation: { status: "opaque" },
    });
    expect(node.compiledAdapter?.exposeRaw).toBe(false);
  });

  it("inspecta.* adapter ID 문자열만으로 strict JSON scalar capability를 부여하지 않는다", () => {
    const node = Object.freeze({
      path: [],
      value: 1,
      parentKind: null,
      adapterId: "inspecta.number",
      documentKind: "scalar",
      presentation: Object.freeze({
        status: "ready",
        shape: "scalar",
        kind: "forged",
        typeLabel: "Forged",
        summary: "1",
      }),
    }) as ResolvedNode;
    const snapshot = {
      rootValue: 1,
      resolvePath: () => node,
    } as unknown as ValueSnapshot<number>;

    expect(copyValue(snapshot, [], "strict-json", {})).toMatchObject({
      ok: false,
      code: "NON_JSON_VALUE",
    });
  });

  it("readable 형식은 -0을 결정적으로 인코딩한다", () => {
    const snapshot = createValueSnapshot({ a: -0 });

    const nested = copyValue(snapshot, propertyPath("a"), "readable", {});
    expect(nested).toMatchObject({ ok: true, format: "readable" });
    expect(nested.text).toBe("-0");

    const root = copyValue(snapshot, [], "readable", {});
    expect(root).toMatchObject({ ok: true, format: "readable" });
    expect(root.text).toContain('"a": -0');
  });

  it("빈 plain object의 readable 복사는 {}를 출력한다", () => {
    const snapshot = createValueSnapshot({ empty: {} });

    const nested = copyValue(snapshot, propertyPath("empty"), "readable", {});
    expect(nested).toMatchObject({ ok: true, text: "{}" });

    const root = copyValue(snapshot, [], "readable", {});
    expect(root.text).toContain('"empty": {}');
  });

  it("빈 consumer collection의 readable 복사는 array로 오인하지 않는다", () => {
    const emptyBag = valueAdapter("empty-bag")
      .when(
        (value): value is Record<string, unknown> =>
          value !== null && typeof value === "object" && "bag" in value,
      )
      .collection(
        () => ({ kind: "bag", typeLabel: "Bag", summary: "zero" }),
        () => [],
      )
      .build();
    const snapshot = createValueSnapshot({ bag: true }, [emptyBag]);

    const result = copyValue(snapshot, [], "readable", {});

    expect(result).toMatchObject({ ok: true });
    expect(result.text).toBe("[Bag zero] {}");
  });

  it("consumer strictJson projection의 공유 참조는 값 의미로 직렬화한다", () => {
    const shared = { n: 1 };
    const projecting = valueAdapter("projecting")
      .when((value): value is Money => value instanceof Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "money" }))
      .strictJson(
        () => ({ left: shared, right: shared }) as unknown as JsonValue,
      )
      .build();
    const diagnostics: AdapterDiagnostic[] = [];
    const snapshot = createValueSnapshot(new Money(1n), [projecting], (diagnostic) =>
      diagnostics.push(diagnostic),
    );

    const result = copyValue(snapshot, [], "strict-json", {});

    expect(result).toMatchObject({ ok: true, format: "strict-json" });
    expect(JSON.parse(result.text!)).toEqual({ left: { n: 1 }, right: { n: 1 } });
    expect(diagnostics).toEqual([]);
  });

  it("consumer strictJson projection의 순환은 clipboard 없이 ADAPTER_FAILURE로 거부한다", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const projecting = valueAdapter("projecting-cycle")
      .when((value): value is Money => value instanceof Money)
      .scalar(() => ({ kind: "money", typeLabel: "Money", summary: "money" }))
      .strictJson(() => cyclic as unknown as JsonValue)
      .build();
    const diagnostics: AdapterDiagnostic[] = [];
    const snapshot = createValueSnapshot(new Money(1n), [projecting], (diagnostic) =>
      diagnostics.push(diagnostic),
    );

    const result = copyValue(snapshot, [], "strict-json", {});

    expect(result).toMatchObject({ ok: false, code: "ADAPTER_FAILURE" });
    expect(result.text).toBeUndefined();
    expect(diagnostics).toMatchObject([
      { adapterId: "projecting-cycle", phase: "copy", code: "INVALID_RESULT" },
    ]);
  });
});
