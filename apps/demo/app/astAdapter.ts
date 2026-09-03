import { valueAdapter } from "@cp949/inspecta-react";

interface TypedNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const AST_IGNORED_KEYS = ["type", "start", "end", "loc"];

// acorn Node는 class instance라 JSON.stringify 대상이 아니다.
// RegExp/BigInt 리터럴 값처럼 non-JSON 필드도 문자열로 안전하게 직렬화한다.
function toPlainAstValue(value: unknown): JsonValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(toPlainAstValue);
  }
  if (typeof value === "object") {
    const plain: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) {
      plain[key] = toPlainAstValue(entry);
    }
    return plain;
  }
  return String(value);
}

export const astAdapters = [
  valueAdapter("ast-node")
    .when(
      (value): value is TypedNode =>
        typeof value === "object" &&
        value !== null &&
        typeof (value as { type?: unknown }).type === "string",
    )
    .collection(
      (value) => ({
        kind: "ast-node",
        typeLabel: value.type,
        summary: value.type,
      }),
      (value, child) =>
        Object.keys(value)
          .filter((key) => !AST_IGNORED_KEYS.includes(key))
          .map((key) => child.property(key, value[key])),
    )
    .strictJson(toPlainAstValue)
    .build(),
] as const;

export const AST_EXPLORER_DEFAULT_SOURCE = "const greet = 1;";
