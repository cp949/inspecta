import type {
  ChangeProposal,
  ChangeProposalEvent,
  ResolvedChild,
  ResolvedNode,
  ValueSnapshot,
} from "./internalTypes.js";
import { inspectSynchronousResult } from "./syncResult.js";
import {
  parseBuiltInScalar,
  type BuiltInScalarType,
} from "./builtins.js";
import {
  EDIT_FORMAT_ASYNC,
  EDIT_FORMAT_FAILED,
  EDIT_FORMAT_INVALID_RESULT,
  EDIT_PARSE_ASYNC,
  EDIT_PARSE_FAILED,
  EDIT_PARSE_INVALID_RESULT,
  READ_ONLY,
  STALE_SNAPSHOT,
  UNWRITABLE_ANCESTOR,
} from "./builtInMessages.js";
import type { AdapterDiagnostic, DocumentPath, EditCodec } from "./types.js";
import {
  documentPathSegmentIdentityKey,
  formatDocumentPathIdentity,
} from "./documentPath.js";

export type EditableValueFormat =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

interface ResolvedEditPath {
  readonly node: ResolvedNode;
  readonly childReplacements: readonly ResolvedChild["replacement"][];
  readonly leafReplacement?: ResolvedChild["replacement"];
}

export function formatEditableValue(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
): EditableValueFormat {
  const codec = getEditCodec(node);
  if (codec === undefined) {
    return { ok: false, message: READ_ONLY.text };
  }
  try {
    const value = codec.format(node.value);
    const inspection = inspectSynchronousResult(value);
    if (!inspection.ok) {
      snapshot.reportAdapterFailure(
        node,
        "edit-format",
        "ADAPTER_THROW",
        inspection.cause,
      );
      return { ok: false, message: EDIT_FORMAT_FAILED.text };
    }
    if (inspection.isPromiseLike) {
      snapshot.reportAdapterFailure(node, "edit-format", "ASYNC_RESULT");
      return { ok: false, message: EDIT_FORMAT_ASYNC.text };
    }
    if (typeof value !== "string") {
      snapshot.reportAdapterFailure(node, "edit-format", "INVALID_RESULT");
      return { ok: false, message: EDIT_FORMAT_INVALID_RESULT.text };
    }
    return { ok: true, value };
  } catch (cause) {
    snapshot.reportAdapterFailure(node, "edit-format", "ADAPTER_THROW", cause);
    return { ok: false, message: EDIT_FORMAT_FAILED.text };
  }
}

/** 렌더 시점 어포던스 판단. codec 존재와 조상 교체 가능성만 보고 codec.format은 호출하지 않는다. */
export function canEditValue(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
): boolean {
  if (getEditCodec(node) === undefined) {
    return false;
  }
  const resolved = resolveEditPath(snapshot, node.path);
  return resolved !== undefined && hasAllReplacements(resolved.childReplacements);
}

/** insert 어포던스 판단: mutation capability와 조상 교체 가능성을 모두 요구한다. */
export function canProposeInsert(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
): boolean {
  const mutation = node.compiledAdapter?.builtIn?.mutation;
  if (mutation !== "object" && mutation !== "array") {
    return false;
  }
  try {
    if (
      mutation === "object" ? !isPlainObject(node.value) : !Array.isArray(node.value)
    ) {
      return false;
    }
  } catch {
    return false;
  }
  const resolved = resolveEditPath(snapshot, node.path);
  return resolved !== undefined && hasAllReplacements(resolved.childReplacements);
}

/** remove 어포던스 판단: parent mutation capability와 조상 교체 가능성을 모두 요구한다. */
export function canProposeRemove(
  snapshot: ValueSnapshot<unknown>,
  path: DocumentPath,
): boolean {
  if (path.length === 0) {
    return false;
  }
  const resolved = resolveEditPath(snapshot, path);
  if (
    resolved === undefined ||
    !hasAllReplacements(resolved.childReplacements.slice(0, -1))
  ) {
    return false;
  }
  const parent = resolveEditPath(snapshot, path.slice(0, -1))?.node;
  const mutation = parent?.compiledAdapter?.builtIn?.mutation;
  const segment = path[path.length - 1]!;
  if (mutation === "array") {
    return segment.kind === "index";
  }
  if (mutation === "object") {
    return (
      (segment.kind === "property" || segment.kind === "symbol") &&
      getRemoval(resolved.leafReplacement) !== undefined
    );
  }
  return false;
}

export function proposeValueReplacement<Root>(
  snapshot: ValueSnapshot<Root>,
  path: DocumentPath,
  input: string,
  selectedBuiltInType?: BuiltInScalarType,
): ChangeProposal<Root> {
  const resolved = resolveEditPath(snapshot, path);
  if (resolved === undefined) {
    return staleSnapshot("replace", path);
  }

  const codec = getEditCodec(resolved.node);
  if (codec === undefined) {
    return readOnly("replace", path);
  }
  if (!hasAllReplacements(resolved.childReplacements)) {
    return unwritableAncestor("replace", path);
  }

  const decoded =
    selectedBuiltInType === undefined || !isBuiltInJsonScalar(resolved.node)
      ? parseEditInput(codec, input)
      : parseBuiltInEditInput(selectedBuiltInType, input);
  if (!decoded.ok) {
    if (decoded.failure === "adapter") {
      snapshot.reportAdapterFailure(
        resolved.node,
        "edit-parse",
        decoded.code,
        decoded.cause,
      );
    }
    return {
      ok: false,
      kind: "replace",
      code: "INVALID_INPUT",
      path,
      message: decoded.message,
    };
  }

  const nextRoot = rebuildRoot(snapshot.rootValue, resolved.childReplacements, decoded.value);
  if (!nextRoot.ok) {
    return unwritableAncestor("replace", path);
  }
  return success({
    kind: "replace",
    path: resolved.node.path,
    adapterId: resolved.node.adapterId ?? "",
    previousRoot: snapshot.rootValue,
    nextRoot: nextRoot.value,
    previousValue: resolved.node.value,
    nextValue: decoded.value,
  });
}

/** type selector는 네 JSON built-in occurrence에서만 custom codec을 대체한다. */
function isBuiltInJsonScalar(node: ResolvedNode): boolean {
  return getBuiltInScalarType(node) !== null;
}

/** internal editor가 selector를 표시할 수 있는 built-in JSON scalar인지 판별한다. */
export function getBuiltInScalarType(node: ResolvedNode): BuiltInScalarType | null {
  switch (node.adapterId) {
    case "inspecta.string":
      return "string";
    case "inspecta.number":
      return "number";
    case "inspecta.boolean":
      return "boolean";
    case "inspecta.null":
      return "null";
    default:
      return null;
  }
}

function parseBuiltInEditInput(
  type: BuiltInScalarType,
  input: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: "input"; readonly message: string } {
  const parsed = parseBuiltInScalar(type, input);
  return parsed.ok
    ? parsed
    : { ok: false, failure: "input", message: parsed.message };
}

export function proposeInsert<Root>(
  snapshot: ValueSnapshot<Root>,
  path: DocumentPath,
  key: string | null,
  value: unknown,
): ChangeProposal<Root> {
  const resolved = resolveEditPath(snapshot, path);
  if (resolved === undefined) {
    return staleSnapshot("insert", path);
  }
  if (!hasAllReplacements(resolved.childReplacements)) {
    return unwritableAncestor("insert", path);
  }
  let nextValue: object | unknown[];
  let adapterId: string;
  try {
    const compiledAdapter = resolved.node.compiledAdapter;
    if (compiledAdapter === undefined) {
      return readOnly("insert", path);
    }
    adapterId = compiledAdapter.id;
    const mutation = compiledAdapter.builtIn?.mutation;
    if (mutation === "object" && isPlainObject(resolved.node.value)) {
      if (key === null) {
        return readOnly("insert", path);
      }
      nextValue = insertObjectProperty(resolved.node.value, key, value);
    } else if (mutation === "array" && Array.isArray(resolved.node.value)) {
      nextValue = appendArrayValue(resolved.node.value, value);
    } else {
      return readOnly("insert", path);
    }
  } catch {
    return unwritableAncestor("insert", path);
  }
  const nextRoot = rebuildRoot(snapshot.rootValue, resolved.childReplacements, nextValue);
  if (!nextRoot.ok) {
    return unwritableAncestor("insert", path);
  }
  return success({
    kind: "insert",
    path: resolved.node.path,
    adapterId,
    previousRoot: snapshot.rootValue,
    nextRoot: nextRoot.value,
    nextValue: value,
  });
}

export function proposeRemove<Root>(
  snapshot: ValueSnapshot<Root>,
  path: DocumentPath,
): ChangeProposal<Root> {
  if (path.length === 0) {
    return readOnly("remove", path);
  }
  const resolved = resolveEditPath(snapshot, path);
  if (resolved === undefined) {
    return staleSnapshot("remove", path);
  }
  const parentPath = path.slice(0, -1);
  const parent = resolveEditPath(snapshot, parentPath)?.node;
  const segment = path[path.length - 1]!;
  if (parent === undefined) {
    return staleSnapshot("remove", path);
  }
  if (!hasAllReplacements(resolved.childReplacements.slice(0, -1))) {
    return unwritableAncestor("remove", path);
  }

  let nextParent: unknown;
  let parentAdapterId: string;
  try {
    const compiledAdapter = parent.compiledAdapter;
    if (compiledAdapter === undefined) {
      return readOnly("remove", path);
    }
    parentAdapterId = compiledAdapter.id;
    const mutation = compiledAdapter.builtIn?.mutation;
    if (mutation === "array" && Array.isArray(parent.value) && segment.kind === "index") {
      nextParent = removeArrayIndex(parent.value, segment.index);
    } else if (
      mutation === "object" &&
      isPlainObject(parent.value) &&
      (segment.kind === "property" || segment.kind === "symbol")
    ) {
      const remove = getRemoval(resolved.leafReplacement);
      if (remove === undefined) {
        return unwritableAncestor("remove", path);
      }
      nextParent = remove();
    } else {
      return readOnly("remove", path);
    }
  } catch {
    return unwritableAncestor("remove", path);
  }

  const nextRoot = rebuildRoot(
    snapshot.rootValue,
    resolved.childReplacements.slice(0, -1),
    nextParent,
  );
  if (!nextRoot.ok) {
    return unwritableAncestor("remove", path);
  }
  return success({
    kind: "remove",
    path: resolved.node.path,
    adapterId: parentAdapterId,
    previousRoot: snapshot.rootValue,
    nextRoot: nextRoot.value,
    previousValue: resolved.node.value,
  });
}

interface EditPathCache {
  readonly revision: number;
  readonly entries: Map<string, { readonly resolved: ResolvedEditPath | undefined }>;
  readonly childIndexes: Map<string, ReadonlyMap<string, ResolvedChild>>;
}

// 어포던스 검사가 렌더되는 모든 노드에서 실행되므로, snapshot당 경로 해석을
// 캐시해 root부터의 재하강과 형제 선형 탐색이 O(n^2)로 커지는 것을 막는다.
// occurrence 실패는 children을 재구성할 수 있으므로 failure revision으로 무효화한다.
const editPathCaches = new WeakMap<ValueSnapshot<unknown>, EditPathCache>();

function getEditPathCache(snapshot: ValueSnapshot<unknown>): EditPathCache {
  const revision = snapshot.getFailureRevision();
  const cached = editPathCaches.get(snapshot);
  if (cached !== undefined && cached.revision === revision) {
    return cached;
  }
  const fresh: EditPathCache = {
    revision,
    entries: new Map(),
    childIndexes: new Map(),
  };
  editPathCaches.set(snapshot, fresh);
  return fresh;
}

function indexChildren(
  snapshot: ValueSnapshot<unknown>,
  parentNode: ResolvedNode,
  parentKey: string,
  cache: EditPathCache,
): ReadonlyMap<string, ResolvedChild> {
  const cached = cache.childIndexes.get(parentKey);
  if (cached !== undefined) {
    return cached;
  }
  const index = new Map<string, ResolvedChild>();
  for (const child of snapshot.children(parentNode)) {
    const key = documentPathSegmentIdentityKey(child.segment);
    if (!index.has(key)) {
      index.set(key, child);
    }
  }
  cache.childIndexes.set(parentKey, index);
  return index;
}

function resolveEditPath<Root>(
  snapshot: ValueSnapshot<Root>,
  path: DocumentPath,
): ResolvedEditPath | undefined {
  return resolveEditPathCached(
    snapshot as ValueSnapshot<unknown>,
    path,
    getEditPathCache(snapshot as ValueSnapshot<unknown>),
  );
}

function resolveEditPathCached(
  snapshot: ValueSnapshot<unknown>,
  path: DocumentPath,
  cache: EditPathCache,
): ResolvedEditPath | undefined {
  const key = formatDocumentPathIdentity(path);
  const cached = cache.entries.get(key);
  if (cached !== undefined) {
    return cached.resolved;
  }

  let resolved: ResolvedEditPath | undefined;
  if (path.length === 0) {
    const rootNode = snapshot.resolvePath([]);
    resolved =
      rootNode === undefined
        ? undefined
        : { node: rootNode, childReplacements: [], leafReplacement: undefined };
  } else {
    const parent = resolveEditPathCached(snapshot, path.slice(0, -1), cache);
    if (parent === undefined || parent.node.documentKind !== "collection") {
      resolved = undefined;
    } else {
      const parentKey = formatDocumentPathIdentity(path.slice(0, -1));
      const child = indexChildren(snapshot, parent.node, parentKey, cache).get(
        documentPathSegmentIdentityKey(path[path.length - 1]!),
      );
      resolved =
        child === undefined
          ? undefined
          : {
              node: child.node,
              childReplacements: [...parent.childReplacements, child.replacement],
              leafReplacement: child.replacement,
            };
    }
  }
  cache.entries.set(key, { resolved });
  return resolved;
}

function getEditCodec(node: ResolvedNode): EditCodec<unknown> | undefined {
  return node.documentKind === "scalar" && node.compiledAdapter?.shape.kind === "scalar"
    ? node.compiledAdapter.shape.edit
    : undefined;
}

function parseEditInput(
  codec: EditCodec<unknown>,
  input: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: "input"; readonly message: string }
  | {
      readonly ok: false;
      readonly failure: "adapter";
      readonly code: AdapterDiagnostic["code"];
      readonly cause?: unknown;
      readonly message: string;
    } {
  try {
    const parsed = codec.parse(input);
    const inspection = inspectSynchronousResult(parsed);
    if (!inspection.ok) {
      return {
        ok: false,
        failure: "adapter",
        code: "ADAPTER_THROW",
        cause: inspection.cause,
        message: EDIT_PARSE_FAILED.text,
      };
    }
    if (inspection.isPromiseLike) {
      return {
        ok: false,
        failure: "adapter",
        code: "ASYNC_RESULT",
        message: EDIT_PARSE_ASYNC.text,
      };
    }
    if (parsed === null || typeof parsed !== "object") {
      return invalidParseResult();
    }
    const ok = Reflect.get(parsed, "ok");
    if (ok === true) {
      return Object.prototype.hasOwnProperty.call(parsed, "value")
        ? { ok: true, value: Reflect.get(parsed, "value") }
        : invalidParseResult();
    }
    if (ok === false) {
      const message = Reflect.get(parsed, "message");
      return typeof message === "string"
        ? { ok: false, failure: "input", message }
        : invalidParseResult();
    }
    return invalidParseResult();
  } catch (cause) {
    return {
      ok: false,
      failure: "adapter",
      code: "ADAPTER_THROW",
      cause,
      message: EDIT_PARSE_FAILED.text,
    };
  }
}

function invalidParseResult(): {
  readonly ok: false;
  readonly failure: "adapter";
  readonly code: "INVALID_RESULT";
  readonly message: string;
} {
  return {
    ok: false,
    failure: "adapter",
    code: "INVALID_RESULT",
    message: EDIT_PARSE_INVALID_RESULT.text,
  };
}

function rebuildRoot<Root>(
  root: Root,
  replacements: readonly ResolvedChild["replacement"][],
  nextValue: unknown,
): { readonly ok: true; readonly value: Root } | { readonly ok: false } {
  let current = nextValue;
  try {
    for (let index = replacements.length - 1; index >= 0; index -= 1) {
      const replacement = replacements[index];
      if (replacement === undefined) {
        return { ok: false };
      }
      current = replacement.replace(current);
      const inspection = inspectSynchronousResult(current);
      if (!inspection.ok || inspection.isPromiseLike) {
        return { ok: false };
      }
    }
    return { ok: true, value: current as Root };
  } catch {
    return { ok: false };
  }
}

function hasAllReplacements(
  replacements: readonly ResolvedChild["replacement"][],
): replacements is readonly NonNullable<ResolvedChild["replacement"]>[] {
  return replacements.every((replacement) => replacement !== undefined);
}

function insertObjectProperty(value: object, key: string, next: unknown): object {
  const result = Object.create(Object.getPrototypeOf(value));
  for (const ownKey of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, ownKey);
    if (descriptor === undefined) {
      throw new Error("object property no longer exists");
    }
    Object.defineProperty(result, ownKey, descriptor);
  }
  Object.defineProperty(result, key, {
    value: next,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return result;
}

function appendArrayValue(value: readonly unknown[], next: unknown): unknown[] {
  const result: unknown[] = [];
  const length = value.length;
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      throw new Error("array property no longer exists");
    }
    Object.defineProperty(result, key, descriptor);
  }
  Object.defineProperty(result, String(length), {
    value: next,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (lengthDescriptor === undefined) {
    throw new Error("array length no longer exists");
  }
  Object.defineProperty(result, "length", { ...lengthDescriptor, value: length + 1 });
  return result;
}

function removeArrayIndex(value: readonly unknown[], index: number): unknown[] {
  if (!Number.isInteger(index) || index < 0 || index >= value.length) {
    throw new Error("array index no longer exists");
  }
  const result: unknown[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      throw new Error("array property no longer exists");
    }
    const ownIndex = parseCanonicalArrayIndexKey(key);
    if (ownIndex === undefined) {
      // 비인덱스 own property는 다른 mutation 경로와 동일하게 descriptor째 보존한다.
      Object.defineProperty(result, key, descriptor);
      continue;
    }
    if (ownIndex === index) {
      continue;
    }
    Object.defineProperty(
      result,
      String(ownIndex > index ? ownIndex - 1 : ownIndex),
      descriptor,
    );
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (lengthDescriptor === undefined) {
    throw new Error("array length no longer exists");
  }
  Object.defineProperty(result, "length", {
    ...lengthDescriptor,
    value: value.length - 1,
  });
  return result;
}

function parseCanonicalArrayIndexKey(key: PropertyKey): number | undefined {
  if (typeof key !== "string") {
    return undefined;
  }
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < 4_294_967_295 && String(index) === key
    ? index
    : undefined;
}

function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function getRemoval(
  replacement: ResolvedChild["replacement"],
): (() => unknown) | undefined {
  if (replacement === undefined) {
    return undefined;
  }
  const remove = Reflect.get(replacement, "remove");
  return typeof remove === "function" ? remove : undefined;
}

function success<Root>(event: ChangeProposalEvent<Root>): ChangeProposal<Root> {
  return { ok: true, ...event };
}

function readOnly<Root>(
  kind: ChangeProposalEvent<Root>["kind"],
  path: DocumentPath,
): ChangeProposal<Root> {
  return { ok: false, kind, code: "READ_ONLY", path, message: READ_ONLY.text };
}

function unwritableAncestor<Root>(
  kind: ChangeProposalEvent<Root>["kind"],
  path: DocumentPath,
): ChangeProposal<Root> {
  return {
    ok: false,
    kind,
    code: "UNWRITABLE_ANCESTOR",
    path,
    message: UNWRITABLE_ANCESTOR.text,
  };
}

function staleSnapshot<Root>(
  kind: ChangeProposalEvent<Root>["kind"],
  path: DocumentPath,
): ChangeProposal<Root> {
  return {
    ok: false,
    kind,
    code: "STALE_SNAPSHOT",
    path,
    message: STALE_SNAPSHOT.text,
  };
}
