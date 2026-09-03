import type {
  BuiltInSemanticCapabilities,
  ResolvedNode,
  ValueSnapshot,
} from "./internalTypes.js";
import type {
  AdapterDiagnostic,
  DocumentPath,
  DocumentPathSegment,
} from "./types.js";
import { inspectSynchronousResult } from "./syncResult.js";

export type CopyFormat = "strict-json" | "readable";

export interface CopyOptions {
  readonly includeExpandedDetails?: boolean;
}

export interface CopyResult {
  readonly ok: boolean;
  readonly format: CopyFormat;
  readonly path: DocumentPath;
  readonly text?: string;
  readonly code?:
    | "NON_JSON_VALUE"
    | "REFERENCE_NOT_JSON"
    | "COPY_NOT_SUPPORTED"
    | "ADAPTER_FAILURE";
  readonly message?: string;
}

type CopyFailureCode = Exclude<CopyResult["code"], undefined>;

type EncodeResult =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly code: CopyFailureCode;
      readonly path: DocumentPath;
      readonly message: string;
    };

interface ActiveSemanticValue {
  readonly adapterId: string;
  readonly value: unknown;
}

type StrictJsonCapability = BuiltInSemanticCapabilities["strictJson"];
type JsonScalarCapability = Extract<
  StrictJsonCapability,
  "null" | "boolean" | "string" | "number"
>;

export function copyValue<Root>(
  snapshot: ValueSnapshot<Root>,
  path: DocumentPath,
  format: CopyFormat,
  options: CopyOptions,
): CopyResult {
  const node = snapshot.resolvePath(path);
  if (node === undefined) {
    return failureResult(
      format,
      path,
      "COPY_NOT_SUPPORTED",
      `Document Path ${formatDocumentPath(path)} does not exist.`,
    );
  }

  const encoded =
    format === "strict-json"
      ? encodeStrictJson(snapshot, node, 0)
      : encodeReadable(snapshot, node, 0, options, []);
  return encoded.ok
    ? {
        ok: true,
        format,
        path: node.path,
        text: encoded.text,
      }
    : failureResult(format, encoded.path, encoded.code, encoded.message);
}

function encodeStrictJson(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  depth: number,
): EncodeResult {
  if (node.documentKind === "reference") {
    return encodeFailure(
      "REFERENCE_NOT_JSON",
      node.path,
      `Reference at ${formatDocumentPath(node.path)} is not strict JSON.`,
    );
  }
  if (
    node.documentKind === "invalid" ||
    (node.documentKind === "opaque" &&
      (node.compiledAdapter === undefined || node.adapterFailure !== undefined))
  ) {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }

  if (isConsumerAdapter(node)) {
    const projection = readProjection(node);
    if (!projection.ok) {
      snapshot.reportCopyDiagnostic(
        node,
        projection.diagnosticCode,
        projection.cause,
      );
      return adapterFailure(node.path);
    }
    if (projection.project !== undefined) {
      return encodeConsumerProjection(
        snapshot,
        node,
        projection.project,
        depth,
      );
    }
  }

  const capability = node.compiledAdapter?.builtIn?.strictJson;
  switch (capability) {
    case "null":
    case "boolean":
    case "string":
    case "number":
      return encodeJsonScalar(node, capability);
    case "array":
      return encodeStrictArray(snapshot, node, depth);
    case "object":
      return encodeStrictObject(snapshot, node, depth);
    case "none":
      return nonJsonFailure(node.path);
  }

  return node.documentKind === "opaque"
    ? encodeFailure(
        "COPY_NOT_SUPPORTED",
        node.path,
        `Copy is not supported at ${formatDocumentPath(node.path)}.`,
      )
    : nonJsonFailure(node.path);
}

function encodeStrictArray(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  depth: number,
): EncodeResult {
  const children = snapshot.children(node);
  if (node.documentKind !== "collection") {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  const structure = snapshot.collectionStructure(node);
  if (structure.kind === "unreadable") {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  if (structure.kind !== "array") {
    return nonJsonFailure(node.path);
  }

  const encoded: string[] = [];
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (child.segment.kind !== "index" || child.segment.index !== index) {
      return nonJsonFailure(appendIndexPath(node.path, index));
    }
    const result = encodeStrictJson(snapshot, child.node, depth + 1);
    if (!result.ok) {
      return result;
    }
    encoded.push(result.text);
  }
  if (children.length !== structure.length) {
    return nonJsonFailure(appendIndexPath(node.path, children.length));
  }
  return encodeCollection("[", "]", encoded, depth);
}

function encodeStrictObject(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  depth: number,
): EncodeResult {
  const children = snapshot.children(node);
  if (node.documentKind !== "collection") {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  const structure = snapshot.collectionStructure(node);
  if (structure.kind === "unreadable") {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  if (structure.kind !== "object") {
    return nonJsonFailure(node.path);
  }

  const encoded: string[] = [];
  let childIndex = 0;
  for (const slot of structure.slots) {
    if (slot.kind === "omitted") {
      return nonJsonFailure(slot.path);
    }
    const child = children[childIndex];
    if (child === undefined) {
      return encodeFailure(
        "COPY_NOT_SUPPORTED",
        node.path,
        `Copy is not supported at ${formatDocumentPath(node.path)}.`,
      );
    }
    childIndex += 1;
    if (child.segment.kind !== "property") {
      return nonJsonFailure(child.path);
    }
    const result = encodeStrictJson(snapshot, child.node, depth + 1);
    if (!result.ok) {
      return result;
    }
    encoded.push(`${quote(child.segment.key)}: ${result.text}`);
  }
  if (childIndex !== children.length) {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  return encodeCollection("{", "}", encoded, depth);
}

function encodeJsonScalar(
  node: ResolvedNode,
  capability: JsonScalarCapability,
): EncodeResult {
  switch (capability) {
    case "null":
      return node.value === null
        ? encodeSuccess("null")
        : nonJsonFailure(node.path);
    case "boolean":
      return typeof node.value === "boolean"
        ? encodeSuccess(node.value ? "true" : "false")
        : nonJsonFailure(node.path);
    case "string":
      return typeof node.value === "string"
        ? encodeSuccess(quote(node.value))
        : nonJsonFailure(node.path);
    case "number":
      return typeof node.value === "number" &&
        Number.isFinite(node.value)
        ? encodeSuccess(String(node.value))
        : nonJsonFailure(node.path);
    default:
      return nonJsonFailure(node.path);
  }
}

function encodeConsumerProjection(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  project: (value: unknown) => unknown,
  depth: number,
): EncodeResult {
  let projected: unknown;
  try {
    projected = project(node.value);
  } catch (cause) {
    snapshot.reportCopyDiagnostic(node, "ADAPTER_THROW", cause);
    return adapterFailure(node.path);
  }

  const inspection = inspectSynchronousResult(projected);
  if (!inspection.ok) {
    snapshot.reportCopyDiagnostic(node, "ADAPTER_THROW", inspection.cause);
    return adapterFailure(node.path);
  }
  if (inspection.isPromiseLike) {
    snapshot.reportCopyDiagnostic(node, "ASYNC_RESULT");
    return adapterFailure(node.path);
  }

  let result: EncodeResult;
  try {
    result = encodeProjectedJsonValue(projected, node.path, depth, new Set());
  } catch (cause) {
    snapshot.reportCopyDiagnostic(node, "ADAPTER_THROW", cause);
    return adapterFailure(node.path);
  }
  if (!result.ok) {
    snapshot.reportCopyDiagnostic(node, "INVALID_RESULT");
    return adapterFailure(node.path);
  }
  return result;
}

/**
 * consumer strictJson projection 결과를 JsonValue 값 의미로 직렬화한다.
 * projection은 문서 그래프가 아니므로 공유 참조는 값을 중복 직렬화하고,
 * 활성 하강 경로에 다시 나타나는 순환만 JSON 의미 위반으로 거부한다.
 */
function encodeProjectedJsonValue(
  value: unknown,
  path: DocumentPath,
  depth: number,
  activeAncestors: Set<object>,
): EncodeResult {
  if (value === null) {
    return encodeSuccess("null");
  }
  if (typeof value === "boolean") {
    return encodeSuccess(value ? "true" : "false");
  }
  if (typeof value === "string") {
    return encodeSuccess(quote(value));
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? encodeSuccess(String(value))
      : nonJsonFailure(path);
  }
  if (typeof value !== "object") {
    return nonJsonFailure(path);
  }
  if (activeAncestors.has(value)) {
    return nonJsonFailure(path);
  }
  activeAncestors.add(value);
  try {
    if (Array.isArray(value)) {
      const encoded: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const childPath = appendIndexPath(path, index);
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        );
        if (
          descriptor === undefined ||
          !descriptor.enumerable ||
          !("value" in descriptor)
        ) {
          return nonJsonFailure(childPath);
        }
        const result = encodeProjectedJsonValue(
          descriptor.value,
          childPath,
          depth + 1,
          activeAncestors,
        );
        if (!result.ok) {
          return result;
        }
        encoded.push(result.text);
      }
      return encodeCollection("[", "]", encoded, depth);
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return nonJsonFailure(path);
    }
    const encoded: string[] = [];
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable) {
        continue;
      }
      if (typeof key !== "string" || !("value" in descriptor)) {
        return nonJsonFailure(path);
      }
      const childPath = appendPropertyPath(path, key);
      const result = encodeProjectedJsonValue(
        descriptor.value,
        childPath,
        depth + 1,
        activeAncestors,
      );
      if (!result.ok) {
        return result;
      }
      encoded.push(`${quote(key)}: ${result.text}`);
    }
    return encodeCollection("{", "}", encoded, depth);
  } finally {
    activeAncestors.delete(value);
  }
}

function readProjection(node: ResolvedNode):
  | { readonly ok: true; readonly project?: (value: unknown) => unknown }
  | {
      readonly ok: false;
      readonly diagnosticCode: AdapterDiagnostic["code"];
      readonly cause?: unknown;
    } {
  try {
    const project = node.compiledAdapter?.strictJson;
    if (project === undefined) {
      return { ok: true };
    }
    return typeof project === "function"
      ? { ok: true, project }
      : { ok: false, diagnosticCode: "INVALID_RESULT" };
  } catch (cause) {
    return { ok: false, diagnosticCode: "ADAPTER_THROW", cause };
  }
}

function encodeReadable(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  depth: number,
  options: CopyOptions,
  activeValues: readonly ActiveSemanticValue[],
): EncodeResult {
  const presentation = node.presentation;
  if (presentation.status === "reference") {
    const label =
      presentation.referenceKind === "circular" ? "Circular" : "Shared";
    return encodeSuccess(
      `[${label} → ${formatDocumentPath(presentation.target)}]`,
    );
  }
  if (node.documentKind === "invalid") {
    return encodeFailure(
      "COPY_NOT_SUPPORTED",
      node.path,
      `Copy is not supported at ${formatDocumentPath(node.path)}.`,
    );
  }
  if (node.compiledAdapter?.exposeRaw === false) {
    return encodeReadableScalar(node, depth, options);
  }

  if (isConsumerAdapter(node)) {
    const adapterId = node.adapterId;
    if (
      activeValues.some(
        (active) =>
          active.adapterId === adapterId && Object.is(active.value, node.value),
      )
    ) {
      snapshot.reportCopyDiagnostic(node, "INVALID_RESULT");
      return adapterFailure(node.path);
    }
    activeValues = [...activeValues, { adapterId, value: node.value }];
  }
  if (node.documentKind === "collection") {
    return encodeReadableCollection(
      snapshot,
      node,
      depth,
      options,
      activeValues,
    );
  }
  return encodeReadableScalar(node, depth, options);
}

function encodeReadableCollection(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  depth: number,
  options: CopyOptions,
  activeValues: readonly ActiveSemanticValue[],
): EncodeResult {
  const children = snapshot.children(node);
  if (node.documentKind !== "collection") {
    return encodeReadable(snapshot, node, depth, options, activeValues);
  }

  const collectionCapability = node.compiledAdapter?.builtIn?.collection;
  // built-in은 capability로 판정하고, consumer collection은 실제 index child가
  // 있을 때만 array로 본다. 빈 collection의 공진리 array 오인을 막는다.
  const isArrayLike =
    collectionCapability === "array" ||
    collectionCapability === "indexed" ||
    (collectionCapability === undefined &&
      children.length > 0 &&
      children.every((child) => child.segment.kind === "index"));
  const encoded: string[] = [];
  for (const child of children) {
    const result = encodeReadable(
      snapshot,
      child.node,
      depth + 1,
      options,
      activeValues,
    );
    if (!result.ok) {
      return result;
    }
    encoded.push(
      isArrayLike
        ? result.text
        : `${quote(child.segment.label)}: ${result.text}`,
    );
  }

  const container = encodeCollection(
    isArrayLike ? "[" : "{",
    isArrayLike ? "]" : "}",
    encoded,
    depth,
  );
  if (
    !container.ok ||
    node.compiledAdapter?.builtIn?.strictJson === "array" ||
    node.compiledAdapter?.builtIn?.strictJson === "object"
  ) {
    return container;
  }
  const presentation = node.presentation;
  if (presentation.status === "reference") {
    return encodeSuccess(
      `[${presentation.referenceKind === "circular" ? "Circular" : "Shared"} → ${formatDocumentPath(presentation.target)}]`,
    );
  }
  return encodeSuccess(
    `[${presentation.typeLabel} ${presentation.summary}] ${container.text}`,
  );
}

function encodeReadableScalar(
  node: ResolvedNode,
  depth: number,
  options: CopyOptions,
): EncodeResult {
  const strictJsonCapability = node.compiledAdapter?.builtIn?.strictJson;
  if (isJsonScalarCapability(strictJsonCapability)) {
    // strict-json과 달리 readable은 JSON text 제약이 없으므로 -0을 부호 그대로 보존한다.
    if (strictJsonCapability === "number" && Object.is(node.value, -0)) {
      return encodeSuccess("-0");
    }
    return encodeJsonScalar(node, strictJsonCapability);
  }
  if (node.presentation.status === "reference") {
    return encodeSuccess(
      `[${node.presentation.referenceKind === "circular" ? "Circular" : "Shared"} → ${formatDocumentPath(node.presentation.target)}]`,
    );
  }

  let text = `[${node.presentation.typeLabel} ${node.presentation.summary}]`;
  if (
    options.includeExpandedDetails !== true ||
    node.compiledAdapter?.exposeRaw === false
  ) {
    return encodeSuccess(text);
  }

  const details: string[] = [];
  if (node.presentation.detail !== undefined) {
    details.push(`detail: ${node.presentation.detail}`);
  }
  if (
    node.compiledAdapter?.builtIn?.detail === "function" &&
    typeof node.value === "function"
  ) {
    try {
      details.push(`source: ${Function.prototype.toString.call(node.value)}`);
    } catch {
      // 선택적 detail 확장이 실패하면 안전한 semantic summary만 유지한다.
    }
  }
  if (
    node.compiledAdapter?.builtIn?.detail === "error" &&
    node.value instanceof Error
  ) {
    try {
      const stack = Object.getOwnPropertyDescriptor(node.value, "stack");
      const stackValue =
        stack !== undefined && "value" in stack
          ? stack.value
          : stack?.get?.call(node.value);
      if (typeof stackValue === "string") {
        details.push(`stack: ${stackValue}`);
      }
    } catch {
      // 선택적 detail 확장이 실패하면 안전한 semantic summary만 유지한다.
    }
  }
  if (details.length > 0) {
    text += `\n${details.map((detail) => `${indent(depth + 1)}${detail}`).join("\n")}`;
  }
  return encodeSuccess(text);
}

function encodeCollection(
  open: "[" | "{",
  close: "]" | "}",
  values: readonly string[],
  depth: number,
): EncodeResult {
  if (values.length === 0) {
    return encodeSuccess(`${open}${close}`);
  }
  return encodeSuccess(
    `${open}\n${values.map((value) => `${indent(depth + 1)}${value}`).join(",\n")}\n${indent(depth)}${close}`,
  );
}

function formatDocumentPath(path: DocumentPath): string {
  return path.reduce<string>(
    (formatted, segment) => formatted + formatPathSegment(segment),
    "$",
  );
}

function formatPathSegment(segment: DocumentPathSegment): string {
  switch (segment.kind) {
    case "property":
      return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment.key)
        ? `.${segment.key}`
        : `[${quote(segment.key)}]`;
    case "index":
      return `[${segment.index}]`;
    case "symbol":
      return `[@symbol:${quote(segment.id)}:${quote(segment.label)}]`;
    case "entry":
      return `[@entry:${quote(segment.adapterId)}:${quote(segment.id)}:${quote(segment.label)}]`;
  }
}

function quote(value: string): string {
  return JSON.stringify(value);
}

function indent(depth: number): string {
  return "  ".repeat(depth);
}

function appendIndexPath(path: DocumentPath, index: number): DocumentPath {
  return Object.freeze([
    ...path,
    Object.freeze({ kind: "index" as const, index, label: String(index) }),
  ]);
}

function appendPropertyPath(path: DocumentPath, key: string): DocumentPath {
  return Object.freeze([
    ...path,
    Object.freeze({ kind: "property" as const, key, label: key }),
  ]);
}

function isConsumerAdapter(
  node: ResolvedNode,
): node is ResolvedNode & { readonly adapterId: string } {
  return (
    node.adapterId !== null &&
    node.compiledAdapter !== undefined &&
    node.compiledAdapter.builtIn === undefined
  );
}

function isJsonScalarCapability(
  capability: StrictJsonCapability | undefined,
): capability is JsonScalarCapability {
  return (
    capability === "null" ||
    capability === "boolean" ||
    capability === "string" ||
    capability === "number"
  );
}

function nonJsonFailure(path: DocumentPath): EncodeResult {
  return encodeFailure(
    "NON_JSON_VALUE",
    path,
    `Value at ${formatDocumentPath(path)} is not strict JSON.`,
  );
}

function adapterFailure(path: DocumentPath): EncodeResult {
  return encodeFailure(
    "ADAPTER_FAILURE",
    path,
    `Adapter copy failed at ${formatDocumentPath(path)}.`,
  );
}

function encodeSuccess(text: string): EncodeResult {
  return { ok: true, text };
}

function encodeFailure(
  code: CopyFailureCode,
  path: DocumentPath,
  message: string,
): EncodeResult {
  return { ok: false, code, path, message };
}

function failureResult(
  format: CopyFormat,
  path: DocumentPath,
  code: CopyFailureCode,
  message: string,
): CopyResult {
  return { ok: false, format, path, code, message };
}
