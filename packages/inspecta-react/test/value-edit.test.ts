import { describe, expect, it } from "vitest";
import { valueAdapter } from "../src/valueAdapters/builder.js";
import {
  canEditValue,
  canProposeInsert,
  canProposeRemove,
  formatEditableValue,
  proposeInsert,
  proposeRemove,
  proposeValueReplacement,
} from "../src/valueAdapters/edit.js";
import { createValueSnapshot } from "../src/valueAdapters/snapshot.js";
import type {
  ResolvedNode,
  ValueSnapshot,
} from "../src/valueAdapters/internalTypes.js";
import type {
  AdapterDiagnostic,
  DocumentPath,
  EditCodec,
} from "../src/valueAdapters/types.js";

const countPath = [{ kind: "property", key: "count", label: "count" }] as const;

function indexSegment(index: number) {
  return { kind: "index" as const, index, label: String(index) };
}

describe("값 편집 proposal", () => {
  it("각 operation의 proposal 실패가 실제 mutation kind를 보존한다", () => {
    const readOnlyBox = valueAdapter("failure-kind-box")
      .when(
        (value): value is { readonly inner: Record<string, number> } =>
          value !== null && typeof value === "object" && "inner" in value,
      )
      .collection(
        () => ({ kind: "box", typeLabel: "Box", summary: "1 item" }),
        (value, child) => [child.property("inner", value.inner)],
      )
      .build();
    const boxRoot = { box: { inner: { a: 1 } } };
    const boxSnapshot = createValueSnapshot(boxRoot, [readOnlyBox]);
    const boxPath: DocumentPath = [
      { kind: "property", key: "box", label: "box" },
      { kind: "property", key: "inner", label: "inner" },
    ];
    const missingPath: DocumentPath = [
      { kind: "property", key: "missing", label: "missing" },
    ];

    expect(
      proposeValueReplacement(createValueSnapshot({}, []), missingPath, "2"),
    ).toMatchObject({ ok: false, code: "STALE_SNAPSHOT", kind: "replace" });
    expect(
      proposeValueReplacement(createValueSnapshot(new Map(), []), [], "2"),
    ).toMatchObject({ ok: false, code: "READ_ONLY", kind: "replace" });
    expect(
      proposeValueReplacement(
        boxSnapshot,
        [...boxPath, { kind: "property", key: "a", label: "a" }],
        "2",
      ),
    ).toMatchObject({
      ok: false,
      code: "UNWRITABLE_ANCESTOR",
      kind: "replace",
    });
    expect(
      proposeValueReplacement(
        createValueSnapshot({ count: 1n }, []),
        countPath,
        "bad",
      ),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT", kind: "replace" });

    expect(
      proposeInsert(createValueSnapshot({}, []), missingPath, "a", 1),
    ).toMatchObject({ ok: false, code: "STALE_SNAPSHOT", kind: "insert" });
    expect(
      proposeInsert(createValueSnapshot(1, []), [], null, 1),
    ).toMatchObject({
      ok: false,
      code: "READ_ONLY",
      kind: "insert",
    });
    expect(proposeInsert(boxSnapshot, boxPath, "b", 2)).toMatchObject({
      ok: false,
      code: "UNWRITABLE_ANCESTOR",
      kind: "insert",
    });

    expect(
      proposeRemove(createValueSnapshot({}, []), missingPath),
    ).toMatchObject({
      ok: false,
      code: "STALE_SNAPSHOT",
      kind: "remove",
    });
    expect(proposeRemove(createValueSnapshot({}, []), [])).toMatchObject({
      ok: false,
      code: "READ_ONLY",
      kind: "remove",
    });
    expect(
      proposeRemove(boxSnapshot, [
        ...boxPath,
        { kind: "property", key: "a", label: "a" },
      ]),
    ).toMatchObject({
      ok: false,
      code: "UNWRITABLE_ANCESTOR",
      kind: "remove",
    });
  });

  it("legacy applyEdit의 깊은 경로 immutable rebuild와 형제 참조 보존을 대체한다", () => {
    const root = {
      a: { b: { c: 1 }, sibling: { keep: true } },
      outside: { keep: true },
    };
    const path: DocumentPath = [
      { kind: "property", key: "a", label: "a" },
      { kind: "property", key: "b", label: "b" },
      { kind: "property", key: "c", label: "c" },
    ];

    const proposal = proposeValueReplacement(
      createValueSnapshot(root),
      path,
      "99",
    );

    expect(proposal).toMatchObject({
      ok: true,
      nextRoot: { a: { b: { c: 99 } } },
    });
    if (!proposal.ok) {
      throw new Error("expected deep replacement proposal");
    }
    expect(proposal.nextRoot).not.toBe(root);
    expect(proposal.nextRoot.a).not.toBe(root.a);
    expect(proposal.nextRoot.a.b).not.toBe(root.a.b);
    expect(proposal.nextRoot.a.sibling).toBe(root.a.sibling);
    expect(proposal.nextRoot.outside).toBe(root.outside);
    expect(root.a.b.c).toBe(1);
  });

  it("legacy root namespace 교체를 root Document Path 교체로 대체한다", () => {
    const root = { a: 1 };

    expect(
      proposeValueReplacement(
        createValueSnapshot(root),
        [],
        '{"replaced":true}',
      ),
    ).toMatchObject({
      ok: false,
      code: "READ_ONLY",
      path: [],
    });
    expect(
      proposeValueReplacement(createValueSnapshot(1), [], "2"),
    ).toMatchObject({
      ok: true,
      path: [],
      previousRoot: 1,
      nextRoot: 2,
    });
  });

  it("중첩 BigInt 편집이 원본을 바꾸지 않고 nextRoot를 만든다", () => {
    const root = { nested: { count: 1n }, sibling: { keep: true } };
    const snapshot = createValueSnapshot(root, []);
    const path: DocumentPath = [
      { kind: "property", key: "nested", label: "nested" },
      { kind: "property", key: "count", label: "count" },
    ];

    const proposal = proposeValueReplacement(snapshot, path, "2n");

    expect(proposal).toMatchObject({
      ok: true,
      kind: "replace",
      nextValue: 2n,
      previousValue: 1n,
      path,
      adapterId: "inspecta.bigint",
    });
    if (!proposal.ok) {
      throw new Error("expected editable BigInt proposal");
    }
    expect(proposal.nextRoot).toEqual({
      nested: { count: 2n },
      sibling: { keep: true },
    });
    expect(proposal.nextRoot).not.toBe(root);
    expect(proposal.nextRoot.nested).not.toBe(root.nested);
    expect(proposal.nextRoot.sibling).toBe(root.sibling);
    expect(root.nested.count).toBe(1n);
  });

  it("codec parse 실패는 root 변경을 만들지 않는다", () => {
    const snapshot = createValueSnapshot({ count: 1n }, []);

    expect(proposeValueReplacement(snapshot, countPath, "1.2n")).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
      path: countPath,
    });
  });

  it("내장 scalar codec의 현재 입력값을 format한다", () => {
    const value = new RegExp("a/b", "gi");
    const snapshot = createValueSnapshot(value, []);
    const node = snapshot.resolve(value, [], null);

    expect(formatEditableValue(snapshot, node)).toEqual({
      ok: true,
      value: "/a\\/b/gi",
    });
  });

  it("null scalar는 입력에 따라 문자열 등 다른 scalar 타입으로 교체할 수 있다", () => {
    const root = { value: null };
    const path: DocumentPath = [
      { kind: "property", key: "value", label: "value" },
    ];

    const proposal = proposeValueReplacement(
      createValueSnapshot(root),
      path,
      "aaa",
    );

    expect(proposal).toMatchObject({ ok: true, nextValue: "aaa" });
    if (!proposal.ok) {
      throw new Error("expected scalar type replacement");
    }
    expect(proposal.nextRoot).toEqual({ value: "aaa" });
    expect(proposal.nextRoot).not.toBe(root);
  });

  it("내장 JSON scalar는 선택한 타입으로 엄격하게 교체한다", () => {
    const path: DocumentPath = [
      { kind: "property", key: "value", label: "value" },
    ];

    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "hello", "string"),
    ).toMatchObject({ ok: true, nextValue: "hello" });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "12.5", "number"),
    ).toMatchObject({ ok: true, nextValue: 12.5 });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "false", "boolean"),
    ).toMatchObject({ ok: true, nextValue: false });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "null", "null"),
    ).toMatchObject({ ok: true, nextValue: null });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "12x", "number"),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT", kind: "replace" });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "False", "boolean"),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT", kind: "replace" });
    expect(
      proposeValueReplacement(createValueSnapshot({ value: null }), path, "NULL", "null"),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT", kind: "replace" });
  });

  it.each([
    ["string", "before"],
    ["number", 1],
    ["boolean", true],
    ["null", null],
  ] as const)("%s built-in scalar는 모든 선택 target으로 전환한다", (_source, value) => {
    const path: DocumentPath = [{ kind: "property", key: "value", label: "value" }];
    const snapshot = createValueSnapshot({ value });
    const cases = [
      ["string", "text", "text"],
      ["number", "12.5", 12.5],
      ["boolean", "false", false],
      ["null", "null", null],
    ] as const;

    for (const [type, input, nextValue] of cases) {
      expect(proposeValueReplacement(snapshot, path, input, type)).toMatchObject({
        ok: true,
        nextValue,
      });
    }
  });

  it("선택한 number type은 -0을 보존한다", () => {
    const proposal = proposeValueReplacement(
      createValueSnapshot({ value: 1 }),
      [{ kind: "property", key: "value", label: "value" }],
      "-0",
      "number",
    );

    expect(proposal.ok).toBe(true);
    if (proposal.ok) expect(Object.is(proposal.nextValue, -0)).toBe(true);
  });

  it("선택한 내장 타입은 custom adapter codec을 우회하지 않는다", () => {
    const custom = valueAdapter("custom-edit-codec")
      .when((value): value is { readonly raw: string } =>
        value !== null && typeof value === "object" && "raw" in value,
      )
      .scalar(() => ({ kind: "custom", typeLabel: "Custom", summary: "custom" }))
      .edit({
        format: () => "formatted",
        parse: (input) => ({ ok: true, value: { raw: `custom:${input}` } }),
      })
      .build();
    const path: DocumentPath = [];

    expect(
      proposeValueReplacement(
        createValueSnapshot({ raw: "before" }, [custom]),
        path,
        "7",
        "number",
      ),
    ).toMatchObject({ ok: true, nextValue: { raw: "custom:7" } });
  });

  it("custom collection ancestor의 replace를 사용한다", () => {
    const wrappedNumber = valueAdapter("wrapped-number")
      .when(
        (value): value is { readonly value: number } =>
          value !== null && typeof value === "object" && "value" in value,
      )
      .collection(
        () => ({
          kind: "wrapped-number",
          typeLabel: "Wrapped",
          summary: "1 item",
        }),
        (value, child) => [
          child.property("value", value.value, {
            replace: (next) => ({ value: next as number }),
          }),
        ],
      )
      .build();
    const snapshot = createValueSnapshot({ box: { value: 1 } }, [
      wrappedNumber,
    ]);

    expect(
      proposeValueReplacement(
        snapshot,
        [
          { kind: "property", key: "box", label: "box" },
          { kind: "property", key: "value", label: "value" },
        ],
        "2",
      ),
    ).toMatchObject({ ok: true, nextRoot: { box: { value: 2 } } });
  });

  it("replacement가 없는 custom ancestor는 수정하지 않는다", () => {
    const readOnlyBox = valueAdapter("read-only-box")
      .when(
        (value): value is { readonly value: number } =>
          value !== null && typeof value === "object" && "value" in value,
      )
      .collection(
        () => ({ kind: "read-only-box", typeLabel: "Box", summary: "1 item" }),
        (value, child) => [child.property("value", value.value)],
      )
      .build();
    const path: DocumentPath = [
      { kind: "property", key: "box", label: "box" },
      { kind: "property", key: "value", label: "value" },
    ];

    expect(
      proposeValueReplacement(
        createValueSnapshot({ box: { value: 1 } }, [readOnlyBox]),
        path,
        "2",
      ),
    ).toMatchObject({ ok: false, code: "UNWRITABLE_ANCESTOR", path });
  });

  it("codec이 없는 값은 read-only로 남는다", () => {
    expect(
      proposeValueReplacement(
        createValueSnapshot(new Map([["a", 1]]), []),
        [],
        "ignored",
      ),
    ).toMatchObject({ ok: false, code: "READ_ONLY", path: [] });
  });

  it("JSON Object insert와 Array remove가 같은 change proposal을 사용한다", () => {
    const objectSnapshot = createValueSnapshot({}, []);
    const arrayRoot = [1, 2];
    const arraySnapshot = createValueSnapshot(arrayRoot, []);

    expect(proposeInsert(objectSnapshot, [], "added", null)).toMatchObject({
      ok: true,
      kind: "insert",
      previousRoot: {},
      nextRoot: { added: null },
      adapterId: "inspecta.object",
    });
    const remove = proposeRemove(arraySnapshot, [indexSegment(0)]);
    expect(remove).toMatchObject({
      ok: true,
      kind: "remove",
      previousValue: 1,
      nextRoot: [2],
      adapterId: "inspecta.array",
    });
    expect(arrayRoot).toEqual([1, 2]);
  });

  it("replace 없는 custom ancestor 아래 JSON Object insert를 거부한다", () => {
    const box = valueAdapter("unwritable-object-box")
      .when(
        (value): value is { readonly inner: Record<string, unknown> } =>
          value !== null && typeof value === "object" && "inner" in value,
      )
      .collection(
        () => ({ kind: "box", typeLabel: "Box", summary: "1 item" }),
        (value, child) => [child.property("inner", value.inner)],
      )
      .build();
    const path: DocumentPath = [
      { kind: "property", key: "box", label: "box" },
      { kind: "property", key: "inner", label: "inner" },
    ];

    expect(
      proposeInsert(
        createValueSnapshot({ box: { inner: {} } }, [box]),
        path,
        "added",
        null,
      ),
    ).toMatchObject({ ok: false, code: "UNWRITABLE_ANCESTOR", path });
  });

  it("replace 없는 custom ancestor 아래 Array remove를 거부한다", () => {
    const box = valueAdapter("unwritable-array-box")
      .when(
        (value): value is { readonly inner: readonly unknown[] } =>
          value !== null && typeof value === "object" && "inner" in value,
      )
      .collection(
        () => ({ kind: "box", typeLabel: "Box", summary: "1 item" }),
        (value, child) => [child.property("inner", value.inner)],
      )
      .build();
    const path: DocumentPath = [
      { kind: "property", key: "box", label: "box" },
      { kind: "property", key: "inner", label: "inner" },
      indexSegment(0),
    ];

    expect(
      proposeRemove(
        createValueSnapshot({ box: { inner: [1, 2] } }, [box]),
        path,
      ),
    ).toMatchObject({ ok: false, code: "UNWRITABLE_ANCESTOR", path });
  });

  it("Array insert는 원본을 바꾸지 않고 끝에 값을 추가한다", () => {
    const root = [1, 2];

    const proposal = proposeInsert(
      createValueSnapshot(root, []),
      [],
      null,
      null,
    );

    expect(proposal).toMatchObject({
      ok: true,
      kind: "insert",
      adapterId: "inspecta.array",
      nextRoot: [1, 2, null],
      nextValue: null,
    });
    expect(root).toEqual([1, 2]);
  });

  it("같은 값을 가진 Symbol property는 선택된 path만 제거한다", () => {
    const first = Symbol("first");
    const second = Symbol("second");
    const root = { [first]: "same", [second]: "same" };
    const snapshot = createValueSnapshot(root, []);
    const rootNode = snapshot.resolve(snapshot.rootValue, [], null);
    const secondPath = snapshot
      .children(rootNode)
      .find(
        (child) =>
          child.segment.kind === "symbol" && child.segment.label === "second",
      )?.path;
    if (secondPath === undefined) {
      throw new Error("expected second symbol child");
    }

    const proposal = proposeRemove(snapshot, secondPath);

    expect(proposal).toMatchObject({ ok: true, kind: "remove" });
    if (!proposal.ok) {
      throw new Error("expected symbol removal proposal");
    }
    expect(proposal.nextRoot[first]).toBe("same");
    expect(Object.hasOwn(proposal.nextRoot, second)).toBe(false);
  });

  it("Promise-like custom replacement는 동기 proposal로 허용하지 않는다", () => {
    const asyncBox = valueAdapter("async-replace-box")
      .when(
        (value): value is { readonly value: number } =>
          value !== null && typeof value === "object" && "value" in value,
      )
      .collection(
        () => ({ kind: "async-box", typeLabel: "AsyncBox", summary: "1 item" }),
        (value, child) => [
          child.property("value", value.value, {
            replace: () => Promise.resolve({ value: 2 }) as never,
          }),
        ],
      )
      .build();
    const path: DocumentPath = [
      { kind: "property", key: "box", label: "box" },
      { kind: "property", key: "value", label: "value" },
    ];

    expect(
      proposeValueReplacement(
        createValueSnapshot({ box: { value: 1 } }, [asyncBox]),
        path,
        "2",
      ),
    ).toMatchObject({ ok: false, code: "UNWRITABLE_ANCESTOR", path });
  });

  it("존재하지 않는 path는 stale snapshot으로 거부한다", () => {
    const path: DocumentPath = [
      { kind: "property", key: "missing", label: "missing" },
    ];

    expect(
      proposeRemove(createValueSnapshot({ value: 1 }, []), path),
    ).toMatchObject({
      ok: false,
      code: "STALE_SNAPSHOT",
      path,
    });
  });

  it.each([
    [
      "throw",
      (): never => {
        throw new Error("format failed");
      },
      "ADAPTER_THROW",
    ],
    ["Promise-like", () => Promise.resolve("hidden"), "ASYNC_RESULT"],
    ["non-string", (): number => 123, "INVALID_RESULT"],
  ] as const)(
    "hideRawSelection edit format의 %s failure를 opaque와 diagnostic으로 전이한다",
    (_label, format, code) => {
      const diagnostics: AdapterDiagnostic[] = [];
      const adapter = valueAdapter("hidden-format-failure")
        .when((value): value is number => typeof value === "number")
        .scalar(() => ({
          kind: "secret",
          typeLabel: "Secret",
          summary: "hidden",
        }))
        .edit({
          format: format as unknown as EditCodec<number>["format"],
          parse: () => ({ ok: true, value: 1 }),
        })
        .hideRawSelection()
        .build();
      const snapshot = createValueSnapshot(1, [adapter], (diagnostic) => {
        diagnostics.push(diagnostic);
      });
      const node = snapshot.resolvePath([])!;

      expect(formatEditableValue(snapshot, node)).toMatchObject({ ok: false });
      expect(node).toMatchObject({
        adapterId: "hidden-format-failure",
        documentKind: "opaque",
        presentation: { status: "opaque" },
      });
      expect(node.compiledAdapter?.exposeRaw).toBe(false);
      expect(diagnostics).toEqual([
        expect.objectContaining({
          adapterId: "hidden-format-failure",
          phase: "edit-format",
          code,
        }),
      ]);
    },
  );

  it.each([
    [
      "throw",
      () => {
        throw new Error("parse failed");
      },
      "ADAPTER_THROW",
    ],
    [
      "Promise-like",
      () => Promise.resolve({ ok: true, value: 2 }),
      "ASYNC_RESULT",
    ],
    ["malformed", () => ({ ok: true }), "INVALID_RESULT"],
  ] as const)(
    "hideRawSelection edit parse의 %s failure를 opaque와 diagnostic으로 전이한다",
    (_label, parse, code) => {
      const diagnostics: AdapterDiagnostic[] = [];
      const adapter = valueAdapter("hidden-parse-failure")
        .when((value): value is number => typeof value === "number")
        .scalar(() => ({
          kind: "secret",
          typeLabel: "Secret",
          summary: "hidden",
        }))
        .edit({
          format: (value) => String(value),
          parse: parse as unknown as EditCodec<number>["parse"],
        })
        .hideRawSelection()
        .build();
      const snapshot = createValueSnapshot(1, [adapter], (diagnostic) => {
        diagnostics.push(diagnostic);
      });
      const node = snapshot.resolvePath([])!;

      expect(proposeValueReplacement(snapshot, [], "2")).toMatchObject({
        ok: false,
        code: "INVALID_INPUT",
      });
      expect(node).toMatchObject({
        adapterId: "hidden-parse-failure",
        documentKind: "opaque",
        presentation: { status: "opaque" },
      });
      expect(node.compiledAdapter?.exposeRaw).toBe(false);
      expect(diagnostics).toEqual([
        expect.objectContaining({
          adapterId: "hidden-parse-failure",
          phase: "edit-parse",
          code,
        }),
      ]);
    },
  );

  it("ordinary edit parse 거부는 local input 결과로 유지한다", () => {
    const adapter = valueAdapter("local-parse-rejection")
      .when((value): value is number => typeof value === "number")
      .scalar(() => ({ kind: "number", typeLabel: "Number", summary: "1" }))
      .edit({
        format: String,
        parse: () => ({ ok: false, message: "정수를 입력하세요." }),
      })
      .build();
    const snapshot = createValueSnapshot(1, [adapter]);
    const node = snapshot.resolvePath([])!;

    expect(proposeValueReplacement(snapshot, [], "bad")).toEqual({
      ok: false,
      kind: "replace",
      code: "INVALID_INPUT",
      path: [],
      message: "정수를 입력하세요.",
    });
    expect(node.documentKind).toBe("scalar");
    expect(snapshot.drainDiagnostics()).toEqual([]);
  });

  it("inspecta.* adapter ID 문자열만으로 collection mutation capability를 부여하지 않는다", () => {
    const value: unknown[] = [];
    const node = Object.freeze({
      path: [],
      value,
      parentKind: null,
      adapterId: "inspecta.array",
      documentKind: "collection",
      presentation: Object.freeze({
        status: "ready",
        shape: "collection",
        kind: "forged",
        typeLabel: "Forged",
        summary: "forged",
      }),
    }) as ResolvedNode;
    const snapshot = {
      rootValue: value,
      resolvePath: () => node,
      getFailureRevision: () => 0,
    } as unknown as ValueSnapshot<unknown[]>;

    expect(proposeInsert(snapshot, [], null, 1)).toMatchObject({
      ok: false,
      code: "READ_ONLY",
    });
  });

  it("Array 요소 제거는 비인덱스 own property를 보존한다", () => {
    const list = Object.assign([10, 20, 30], { meta: "x" });
    const snapshot = createValueSnapshot({ list });

    const proposal = proposeRemove(snapshot, [
      { kind: "property", key: "list", label: "list" },
      indexSegment(1),
    ]);

    expect(proposal).toMatchObject({ ok: true, kind: "remove" });
    const nextList = (proposal as { nextRoot: { list: unknown[] } }).nextRoot
      .list;
    expect([...nextList]).toEqual([10, 30]);
    expect(Reflect.get(nextList, "meta")).toBe("x");
    expect(list.length).toBe(3);
  });

  it("교체 불가능한 조상 아래에서는 remove/insert/edit 어포던스를 노출하지 않는다", () => {
    const snapshot = createValueSnapshot(new Map([["obj", { a: 1 }]]));
    const root = snapshot.resolvePath([])!;
    const [entry] = snapshot.children(root);
    const entryNode = entry!.node;
    const [aChild] = snapshot.children(entryNode);

    expect(canProposeRemove(snapshot, aChild!.path)).toBe(false);
    expect(canProposeInsert(snapshot, entryNode)).toBe(false);
    expect(canEditValue(snapshot, aChild!.node)).toBe(false);
  });

  it("교체 가능한 조상 아래에서는 remove/insert/edit 어포던스를 허용한다", () => {
    const snapshot = createValueSnapshot({ nested: { a: 1 } });
    const root = snapshot.resolvePath([])!;
    const nested = snapshot.children(root)[0]!.node;
    const aChild = snapshot.children(nested)[0]!;

    expect(canProposeRemove(snapshot, aChild.path)).toBe(true);
    expect(canProposeInsert(snapshot, nested)).toBe(true);
    expect(canEditValue(snapshot, aChild.node)).toBe(true);
  });

  it("어포던스 검사는 snapshot당 children 해석을 형제 수만큼 반복하지 않는다", () => {
    const value: Record<string, number> = {};
    for (let index = 0; index < 200; index += 1) {
      value[`k${index}`] = index;
    }
    const snapshot = createValueSnapshot(value);
    let childrenCalls = 0;
    const counting: ValueSnapshot<unknown> = {
      id: snapshot.id,
      rootValue: snapshot.rootValue,
      resolve: (nodeValue, path, parentKind) =>
        snapshot.resolve(nodeValue, path, parentKind),
      resolvePath: (path) => snapshot.resolvePath(path),
      children: (node) => {
        childrenCalls += 1;
        return snapshot.children(node);
      },
      collectionStructure: (node) => snapshot.collectionStructure(node),
      reportCopyDiagnostic: (node, code, cause) =>
        snapshot.reportCopyDiagnostic(node, code, cause),
      reportAdapterFailure: (node, phase, code, cause) =>
        snapshot.reportAdapterFailure(node, phase, code, cause),
      reportRenderFailure: (node, cause) =>
        snapshot.reportRenderFailure(node, cause),
      getFailureRevision: () => snapshot.getFailureRevision(),
      drainDiagnostics: () => snapshot.drainDiagnostics(),
      speculativelyExplore: (explore) => snapshot.speculativelyExplore(explore),
      exploreWithoutCommitting: (explore) =>
        snapshot.exploreWithoutCommitting(explore),
    };
    const root = counting.resolvePath([])!;
    const children = counting.children(root);

    childrenCalls = 0;
    for (const child of children) {
      canEditValue(counting, child.node);
      canProposeRemove(counting, child.path);
    }

    // 노드마다 root부터 재하강하면 형제 수에 비례해 children 해석이 반복된다.
    expect(childrenCalls).toBeLessThanOrEqual(4);
  });

  it("canEditValue는 codec.format을 호출하지 않는다", () => {
    let formatCalls = 0;
    const codec: EditCodec<number> = {
      format: () => {
        formatCalls += 1;
        throw new Error("format must not run during affordance checks");
      },
      parse: () => ({ ok: true, value: 1 }),
    };
    const adapter = valueAdapter("format-probe")
      .when((value): value is number => typeof value === "number")
      .scalar(() => ({ kind: "probe", typeLabel: "Probe", summary: "1" }))
      .edit(codec)
      .build();
    const snapshot = createValueSnapshot({ n: 1 }, [adapter]);
    const node = snapshot.resolvePath([
      { kind: "property", key: "n", label: "n" },
    ])!;

    expect(canEditValue(snapshot, node)).toBe(true);
    expect(formatCalls).toBe(0);
    expect(node.documentKind).toBe("scalar");
  });
});
