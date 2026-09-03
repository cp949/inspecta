import type {
  BuiltInSemanticCapabilities,
  CompiledShape,
  CompiledValueAdapter,
} from "./internalTypes.js";
import {
  collectArrayBufferChildren,
  collectArrayChildren,
  collectDataViewChildren,
  collectMapChildren,
  collectPlainObjectChildren,
  collectSetChildren,
  collectTypedArrayChildren,
} from "./traversal.js";
import type {
  ChildFactory,
  CollectionPresentationInput,
  DecodeResult,
  DocumentChild,
  EditCodec,
  JsonValue,
  MatchContext,
  PresentationInput,
} from "./types.js";
import {
  INVALID_BIGINT,
  INVALID_BIGINT_LITERAL,
  INVALID_BOOLEAN,
  INVALID_DATE,
  INVALID_JSON_STRING,
  INVALID_NULL,
  INVALID_NUMBER,
  INVALID_REGEXP,
  INVALID_VALUE,
} from "./builtInMessages.js";

type AnyFunction = (...args: never[]) => unknown;

/** 편집 UI 전용 JSON scalar 선택지다. public adapter 계약에는 노출하지 않는다. */
export type BuiltInScalarType = "string" | "number" | "boolean" | "null";

export function isBuiltInScalarType(value: unknown): value is BuiltInScalarType {
  return value === "string" || value === "number" || value === "boolean" || value === "null";
}

/** 선택된 JSON scalar type을 추론 없이 엄격히 해석한다. */
export function parseBuiltInScalar(
  type: BuiltInScalarType,
  input: string,
): DecodeResult<string | number | boolean | null> {
  switch (type) {
    case "string":
      return { ok: true, value: input };
    case "number":
      return numberCodec.parse(input);
    case "boolean":
      return input === "true" || input === "false"
        ? { ok: true, value: input === "true" }
        : { ok: false, message: INVALID_BOOLEAN.text };
    case "null":
      return input === "null"
        ? { ok: true, value: null }
        : { ok: false, message: INVALID_NULL.text };
  }
}

function builtInCapabilities(
  overrides: Partial<BuiltInSemanticCapabilities> = {},
): BuiltInSemanticCapabilities {
  return Object.freeze({
    strictJson: "none",
    collection: null,
    mutation: null,
    detail: null,
    ...overrides,
  });
}

const BUILT_IN = Object.freeze({
  null: builtInCapabilities({ strictJson: "null" }),
  boolean: builtInCapabilities({ strictJson: "boolean" }),
  string: builtInCapabilities({ strictJson: "string" }),
  number: builtInCapabilities({ strictJson: "number" }),
  scalar: builtInCapabilities(),
  function: builtInCapabilities({ detail: "function" }),
  error: builtInCapabilities({ detail: "error" }),
  array: builtInCapabilities({
    strictJson: "array",
    collection: "array",
    mutation: "array",
  }),
  object: builtInCapabilities({
    strictJson: "object",
    collection: "object",
    mutation: "object",
  }),
  map: builtInCapabilities({ collection: "map" }),
  set: builtInCapabilities({ collection: "set" }),
  indexed: builtInCapabilities({ collection: "indexed" }),
});

const regexpSourceGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "source",
)?.get;
const regexpHasIndicesGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "hasIndices",
)?.get;
const regexpGlobalGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "global",
)?.get;
const regexpIgnoreCaseGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "ignoreCase",
)?.get;
const regexpMultilineGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "multiline",
)?.get;
const regexpDotAllGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "dotAll",
)?.get;
const regexpUnicodeGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "unicode",
)?.get;
const regexpUnicodeSetsGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "unicodeSets",
)?.get;
const regexpStickyGetter = Object.getOwnPropertyDescriptor(
  RegExp.prototype,
  "sticky",
)?.get;
const mapSizeGetter = Object.getOwnPropertyDescriptor(
  Map.prototype,
  "size",
)?.get;
const setSizeGetter = Object.getOwnPropertyDescriptor(
  Set.prototype,
  "size",
)?.get;
const arrayBufferByteLengthGetter = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)?.get;
const dataViewByteLengthGetter = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "byteLength",
)?.get;
const dataViewBufferGetter = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "buffer",
)?.get;
const typedArrayPrototype = Object.getPrototypeOf(
  Uint8Array.prototype,
) as object;
const typedArrayBufferGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "buffer",
)?.get;
const typedArrayByteLengthGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteLength",
)?.get;
const typedArrayLengthGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "length",
)?.get;
const typedArrayTagGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  Symbol.toStringTag,
)?.get;

function hasRegExpFlag(
  getter: (() => boolean) | undefined,
  value: RegExp,
): boolean {
  return getter?.call(value) === true;
}

function formatRegExp(value: RegExp): string {
  if (regexpSourceGetter === undefined) {
    throw new Error("RegExp source intrinsic getter is unavailable");
  }
  const flags = [
    hasRegExpFlag(regexpHasIndicesGetter, value) ? "d" : "",
    hasRegExpFlag(regexpGlobalGetter, value) ? "g" : "",
    hasRegExpFlag(regexpIgnoreCaseGetter, value) ? "i" : "",
    hasRegExpFlag(regexpMultilineGetter, value) ? "m" : "",
    hasRegExpFlag(regexpDotAllGetter, value) ? "s" : "",
    hasRegExpFlag(regexpUnicodeGetter, value) ? "u" : "",
    hasRegExpFlag(regexpUnicodeSetsGetter, value) ? "v" : "",
    hasRegExpFlag(regexpStickyGetter, value) ? "y" : "",
  ].join("");
  return `/${regexpSourceGetter.call(value)}/${flags}`;
}

const bigintCodec: EditCodec<bigint> = {
  format: (value) => `${value}n`,
  parse: (input) =>
    /^-?\d+n$/.test(input)
      ? { ok: true, value: BigInt(input.slice(0, -1)) }
      : { ok: false, message: INVALID_BIGINT_LITERAL.text },
};

const dateCodec: EditCodec<Date> = {
  format: (value) => Date.prototype.toISOString.call(value),
  parse: (input) => {
    const next = new Date(input);
    return Number.isNaN(next.getTime())
      ? { ok: false, message: INVALID_DATE.text }
      : { ok: true, value: next };
  },
};

const regexpCodec: EditCodec<RegExp> = {
  format: formatRegExp,
  parse: (input) => {
    const match = /^\/((?:\\.|[^/])*)\/([a-z]*)$/.exec(input);
    if (
      match === null ||
      new Set(match[2]!).size !== match[2]!.length ||
      !/^[dgimsuvy]*$/.test(match[2]!)
    ) {
      return { ok: false, message: INVALID_REGEXP.text };
    }
    try {
      return { ok: true, value: new RegExp(match[1]!, match[2]!) };
    } catch {
      return { ok: false, message: INVALID_REGEXP.text };
    }
  },
};

function scalar<T>(
  id: string,
  match: (value: unknown, context: MatchContext) => value is T,
  present: (value: T) => PresentationInput,
  builtIn: BuiltInSemanticCapabilities,
  edit?: EditCodec<T>,
  strictJson?: (value: T) => JsonValue,
): CompiledValueAdapter<T> {
  const shape: CompiledShape<T> = Object.freeze({
    kind: "scalar" as const,
    present,
    edit: edit === undefined ? undefined : Object.freeze(edit),
  });
  return Object.freeze({
    id,
    match,
    shape,
    strictJson,
    exposeRaw: true,
    builtIn,
  });
}

function collection<T>(
  id: string,
  match: (value: unknown, context: MatchContext) => value is T,
  present: (value: T) => CollectionPresentationInput,
  children: (value: T, child: ChildFactory<T>) => Iterable<DocumentChild<T>>,
  builtIn: BuiltInSemanticCapabilities,
): CompiledValueAdapter<T> {
  const shape: CompiledShape<T> = Object.freeze({
    kind: "collection" as const,
    present,
    children,
  });
  return Object.freeze({ id, match, shape, exposeRaw: true, builtIn });
}

function readIntrinsicNumber<T extends object>(
  getter: ((this: T) => number) | undefined,
  value: T,
  name: string,
): number {
  if (getter === undefined) {
    throw new Error(`${name} intrinsic getter is unavailable`);
  }
  return getter.call(value);
}

function readArrayLength(value: readonly unknown[]): number {
  const length = Reflect.get(value, "length");
  if (!Number.isInteger(length) || length < 0) {
    throw new Error("Array length is unreadable");
  }
  return length as number;
}

function readMapSize(value: Map<unknown, unknown>): number {
  return readIntrinsicNumber(mapSizeGetter, value, "Map size");
}

function readSetSize(value: Set<unknown>): number {
  return readIntrinsicNumber(setSizeGetter, value, "Set size");
}

function readArrayBufferByteLength(value: ArrayBuffer): number {
  new DataView(value, 0, 0);
  return readIntrinsicNumber(
    arrayBufferByteLengthGetter,
    value,
    "ArrayBuffer byteLength",
  );
}

function readDataViewByteLength(value: DataView): number {
  return readIntrinsicNumber(
    dataViewByteLengthGetter,
    value,
    "DataView byteLength",
  );
}

function readTypedArrayMetadata(value: object): {
  readonly typeLabel: string;
  readonly length: number;
  readonly byteLength: number;
} {
  if (
    typedArrayBufferGetter === undefined ||
    typedArrayLengthGetter === undefined ||
    typedArrayByteLengthGetter === undefined ||
    typedArrayTagGetter === undefined
  ) {
    throw new Error("TypedArray intrinsic getters are unavailable");
  }
  const buffer = typedArrayBufferGetter.call(value) as ArrayBufferLike;
  new DataView(buffer, 0, 0);
  const typeLabel = typedArrayTagGetter.call(value) as unknown;
  const length = typedArrayLengthGetter.call(value) as unknown;
  const byteLength = typedArrayByteLengthGetter.call(value) as unknown;
  if (
    typeof typeLabel !== "string" ||
    !Number.isInteger(length) ||
    (length as number) < 0 ||
    !Number.isInteger(byteLength) ||
    (byteLength as number) < 0
  ) {
    throw new Error("TypedArray metadata is unreadable");
  }
  return {
    typeLabel,
    length: length as number,
    byteLength: byteLength as number,
  };
}

function hasIntrinsicBrand(
  getter: (() => unknown) | undefined,
  value: unknown,
): value is object {
  if (getter === undefined || value === null || typeof value !== "object") {
    return false;
  }
  try {
    getter.call(value);
    return true;
  } catch {
    return false;
  }
}

const ARRAY_DELIMITERS = Object.freeze(["[", "]"] as const) as readonly [
  string,
  string,
];

/** child 열거와 같은 기준(own enumerable data property, 문자열+심볼)으로 accessor 호출 없이 센다. */
function countPlainObjectProperties(value: object): number {
  let count = 0;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor !== undefined &&
      descriptor.enumerable &&
      "value" in descriptor
    ) {
      count += 1;
    }
  }
  return count;
}

function isPlainObject(value: unknown): value is Record<PropertyKey, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function literalCodec<T>(
  format: (value: T) => string,
  parse: (input: string) => T | undefined,
): EditCodec<T> {
  return {
    format,
    parse: (input) => {
      const value = parse(input);
      return value === undefined
        ? { ok: false, message: INVALID_VALUE.text }
        : { ok: true, value };
    },
  };
}

const numberCodec: EditCodec<number> = {
  format: (value) => (Object.is(value, -0) ? "-0" : String(value)),
  parse: (input) => {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(input)) {
      return { ok: false, message: INVALID_NUMBER.text };
    }
    const value = Number(input);
    return Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false, message: INVALID_NUMBER.text };
  },
};

/** null에서 다른 scalar로 전환할 때 사용하는 제한된 입력 해석기다. */
const dynamicScalarCodec: EditCodec<unknown> = {
  format: (value) => {
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "string") return value;
    return String(value);
  },
  parse: (input) => {
    if (input === "null") return { ok: true, value: null };
    if (input === "true" || input === "false") {
      return { ok: true, value: input === "true" };
    }
    if (/^-?\d+n$/.test(input)) {
      try {
        return { ok: true, value: BigInt(input.slice(0, -1)) };
      } catch {
        return { ok: false, message: INVALID_BIGINT.text };
      }
    }
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(input)) {
      const value = Number(input);
      if (Number.isFinite(value)) return { ok: true, value };
    }
    if (input === "NaN") return { ok: true, value: NaN };
    if (input === "Infinity" || input === "-Infinity") {
      return { ok: true, value: input === "Infinity" ? Infinity : -Infinity };
    }
    if (input.startsWith('"') && input.endsWith('"')) {
      try {
        const value: unknown = JSON.parse(input);
        if (typeof value === "string") return { ok: true, value };
      } catch {
        return { ok: false, message: INVALID_JSON_STRING.text };
      }
    }
    return { ok: true, value: input };
  },
};

function summarizeFunction(value: AnyFunction): string {
  const source = Function.prototype.toString.call(value);
  const functionMatch =
    /^(?:async\s+)?function(?:\s*\*)?\s*([^\s(]*)\s*\(([^)]*)\)/.exec(source);
  if (functionMatch !== null) {
    return `${functionMatch[1] || value.name || "anonymous"}(${functionMatch[2]})`;
  }
  const arrowMatch = /^(?:async\s*)?(?:\(([^)]*)\)|([^=()\s]+))\s*=>/.exec(
    source,
  );
  if (arrowMatch !== null) {
    return `${value.name || "anonymous"}(${arrowMatch[1] ?? arrowMatch[2] ?? ""})`;
  }
  return `${value.name || "anonymous"}()`;
}

export const builtInValueAdapters = Object.freeze([
  scalar(
    "inspecta.null",
    (value): value is null => value === null,
    () => ({
      kind: "null",
      typeLabel: "Null",
      summary: "null",
      tone: "null",
    }),
    BUILT_IN.null,
    dynamicScalarCodec as EditCodec<null>,
    (value) => value,
  ),
  scalar(
    "inspecta.boolean",
    (value): value is boolean => typeof value === "boolean",
    (value) => ({
      kind: "boolean",
      typeLabel: "Boolean",
      summary: String(value),
      tone: "boolean",
    }),
    BUILT_IN.boolean,
    literalCodec(String, (input) =>
      input === "true" ? true : input === "false" ? false : undefined,
    ),
    (value) => value,
  ),
  scalar(
    "inspecta.string",
    (value): value is string => typeof value === "string",
    (value) => ({
      kind: "string",
      typeLabel: "String",
      summary: value,
      tone: "string",
    }),
    BUILT_IN.string,
    {
      format: (value) => value,
      parse: (input) => ({ ok: true, value: input }),
    },
    (value) => value,
  ),
  scalar(
    "inspecta.nan",
    (value): value is number =>
      typeof value === "number" && Number.isNaN(value),
    () => ({
      kind: "nan",
      typeLabel: "NaN",
      summary: "NaN",
      tone: "number",
    }),
    BUILT_IN.scalar,
  ),
  scalar(
    "inspecta.infinity",
    (value): value is number => value === Infinity || value === -Infinity,
    (value) => ({
      kind: "infinity",
      typeLabel: "Infinity",
      summary: String(value),
      tone: "number",
    }),
    BUILT_IN.scalar,
  ),
  scalar(
    "inspecta.number",
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value),
    (value) => ({
      kind: "number",
      typeLabel: "Number",
      summary: String(value),
      tone: "number",
    }),
    BUILT_IN.number,
    numberCodec,
    (value) => value,
  ),
  scalar(
    "inspecta.bigint",
    (value): value is bigint => typeof value === "bigint",
    (value) => ({
      kind: "bigint",
      typeLabel: "BigInt",
      summary: bigintCodec.format(value),
      tone: "number",
    }),
    BUILT_IN.scalar,
    bigintCodec,
  ),
  scalar(
    "inspecta.undefined",
    (value): value is undefined => value === undefined,
    () => ({
      kind: "undefined",
      typeLabel: "Undefined",
      summary: "undefined",
      tone: "muted",
    }),
    BUILT_IN.scalar,
  ),
  scalar(
    "inspecta.symbol",
    (value): value is symbol => typeof value === "symbol",
    (value) => ({
      kind: "symbol",
      typeLabel: "Symbol",
      summary: String(value),
      tone: "muted",
    }),
    BUILT_IN.scalar,
  ),
  collection(
    "inspecta.array",
    (value): value is readonly unknown[] => Array.isArray(value),
    (value) => {
      const length = readArrayLength(value);
      return {
        kind: "array",
        typeLabel: "Array",
        summary: `${length}`,
        delimiters: ARRAY_DELIMITERS,
      };
    },
    collectArrayChildren,
    BUILT_IN.array,
  ),
  collection(
    "inspecta.map",
    (value): value is Map<unknown, unknown> =>
      hasIntrinsicBrand(mapSizeGetter, value),
    (value) => {
      const size = readMapSize(value);
      return {
        kind: "map",
        typeLabel: "Map",
        summary: `${size} entr${size === 1 ? "y" : "ies"}`,
      };
    },
    collectMapChildren,
    BUILT_IN.map,
  ),
  collection(
    "inspecta.set",
    (value): value is Set<unknown> => hasIntrinsicBrand(setSizeGetter, value),
    (value) => {
      const size = readSetSize(value);
      return {
        kind: "set",
        typeLabel: "Set",
        summary: `${size}`,
      };
    },
    collectSetChildren,
    BUILT_IN.set,
  ),
  collection(
    "inspecta.array-buffer",
    (value): value is ArrayBuffer =>
      hasIntrinsicBrand(arrayBufferByteLengthGetter, value),
    (value) => {
      const byteLength = readArrayBufferByteLength(value);
      return {
        kind: "array-buffer",
        typeLabel: "ArrayBuffer",
        summary: `${byteLength} byte${byteLength === 1 ? "" : "s"}`,
        delimiters: ARRAY_DELIMITERS,
      };
    },
    collectArrayBufferChildren,
    BUILT_IN.indexed,
  ),
  collection(
    "inspecta.data-view",
    (value): value is DataView =>
      hasIntrinsicBrand(dataViewBufferGetter, value),
    (value) => {
      const byteLength = readDataViewByteLength(value);
      return {
        kind: "data-view",
        typeLabel: "DataView",
        summary: `${byteLength} byte${byteLength === 1 ? "" : "s"}`,
        delimiters: ARRAY_DELIMITERS,
      };
    },
    collectDataViewChildren,
    BUILT_IN.indexed,
  ),
  collection(
    "inspecta.typed-array",
    (value): value is object =>
      hasIntrinsicBrand(typedArrayBufferGetter, value),
    (value) => {
      const metadata = readTypedArrayMetadata(value);
      return {
        kind: "typed-array",
        typeLabel: metadata.typeLabel,
        summary: `${metadata.length} item${metadata.length === 1 ? "" : "s"}, ${metadata.byteLength} bytes`,
        delimiters: ARRAY_DELIMITERS,
      };
    },
    collectTypedArrayChildren,
    BUILT_IN.indexed,
  ),
  scalar(
    "inspecta.regexp",
    (value): value is RegExp => value instanceof RegExp,
    (value) => ({
      kind: "regexp",
      typeLabel: "RegExp",
      summary: regexpCodec.format(value),
      tone: "string",
    }),
    BUILT_IN.scalar,
    regexpCodec,
  ),
  scalar(
    "inspecta.date",
    (value): value is Date => value instanceof Date,
    (value) => ({
      kind: "date",
      typeLabel: "Date",
      summary: dateCodec.format(value),
      tone: "string",
    }),
    BUILT_IN.scalar,
    dateCodec,
  ),
  scalar(
    "inspecta.function",
    (value): value is AnyFunction => typeof value === "function",
    (value) => ({
      kind: "function",
      typeLabel: "Function",
      summary: summarizeFunction(value),
      tone: "neutral",
    }),
    BUILT_IN.function,
  ),
  scalar(
    "inspecta.error",
    (value): value is Error => value instanceof Error,
    (value) => ({
      kind: "error",
      typeLabel: value.name || "Error",
      summary: `${value.name || "Error"}: ${value.message}`,
      tone: "error",
    }),
    BUILT_IN.error,
  ),
  scalar(
    "inspecta.url",
    (value): value is URL => value instanceof URL,
    (value) => ({
      kind: "url",
      typeLabel: "URL",
      summary: URL.prototype.toString.call(value),
      tone: "string",
    }),
    BUILT_IN.scalar,
  ),
  collection(
    "inspecta.object",
    isPlainObject,
    (value) => {
      const count = countPlainObjectProperties(value);
      return {
        kind: "object",
        typeLabel: "Object",
        summary: `${count}`,
      };
    },
    collectPlainObjectChildren,
    BUILT_IN.object,
  ),
]) as unknown as readonly CompiledValueAdapter<unknown>[];
