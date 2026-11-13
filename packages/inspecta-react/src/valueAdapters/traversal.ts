import type {
  ChildFactory,
  ChildReplacement,
  DocumentChild,
  DocumentPath,
  DocumentPathSegment,
} from './types.js';
import {
  documentPathSegmentIdentityKey,
  documentPathSegmentPresentationKey,
  InvalidDocumentPathSegmentError,
  materializeDocumentPath,
  materializeDocumentPathSegment,
} from './documentPath.js';
import { inspectSynchronousResult } from './syncResult.js';

const mapEntries = Map.prototype.entries;
const mapSizeGetter = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get;
const mapIteratorNext = Object.getPrototypeOf(new Map().entries()).next as () => {
  readonly done: boolean;
  readonly value: readonly [unknown, unknown];
};
const setValues = Set.prototype.values;
const setSizeGetter = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get;
const setIteratorNext = Object.getPrototypeOf(new Set().values()).next as () => {
  readonly done: boolean;
  readonly value: unknown;
};
const dataViewGetUint8 = DataView.prototype.getUint8;
const dataViewByteLengthGetter = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  'byteLength',
)?.get;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as {
  values(): object;
};
const typedArrayValues = typedArrayPrototype.values;
const typedArrayLengthGetter = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length')?.get;
const typedArrayIteratorNext = Object.getPrototypeOf(new Uint8Array().values()).next as () => {
  readonly done: boolean;
  readonly value: number | bigint;
};

export interface InternedPath {
  readonly identityKey: string;
  readonly presentationKey: string;
  readonly path: DocumentPath;
}

export interface TraversalTables {
  internPath(path: DocumentPath): InternedPath;
  appendPath(parent: InternedPath, segment: DocumentPathSegment): InternedPath;
  segmentIdentityKey(segment: DocumentPathSegment): string;
  createChildFactory<Parent>(adapterId: string, owner: unknown): ChildFactory<Parent>;
}

export interface MaterializedChild {
  readonly segment: DocumentPathSegment;
  readonly value: unknown;
  readonly replacement?: ChildReplacement<unknown>;
}

export interface IndexedChildReader {
  readonly exactCount: number;
  read(index: number): MaterializedChild;
}

export interface SequentialChildReader {
  readonly exactCount: number;
  createCursor(): { next(): MaterializedChild | undefined };
}

export type AdapterChildCollectionResult =
  | { readonly ok: true; readonly children: readonly MaterializedChild[] }
  | {
      readonly ok: false;
      readonly code:
        | 'ADAPTER_THROW'
        | 'ASYNC_RESULT'
        | 'INVALID_RESULT'
        | 'DUPLICATE_CHILD_SEGMENT';
      readonly cause?: unknown;
    };

export type BuiltInChildCollectionResult =
  | { readonly ok: true; readonly children: readonly MaterializedChild[] }
  | {
      readonly ok: false;
      readonly code: 'UNREADABLE_VALUE';
      readonly cause?: unknown;
    };

export type BuiltInValueInspection =
  | { readonly ok: true; readonly kind: 'array'; readonly length: number }
  | { readonly ok: true; readonly kind: 'plain-object' | 'other' }
  | {
      readonly ok: false;
      readonly cause: unknown;
      readonly recognizedShape: 'scalar' | 'collection';
    };

const ROOT_KEY = '$';

export function createTraversalTables(): TraversalTables {
  const segmentCache = new Map<string, DocumentPathSegment>();
  const pathCache = new Map<string, InternedPath>();
  // symbol/entry id는 owner별 발급 순서로 만든다. snapshot 전역 counter를 쓰면
  // 방문 순서에 따라 id가 달라져 snapshot 간 경로 identity가 흔들린다.
  const symbolIdsByOwner = new Map<unknown, { ids: Map<symbol, string>; next: number }>();
  const entryIdsByAdapter = new Map<
    string,
    Map<unknown, { ids: Map<unknown, string>; next: number }>
  >();

  function segmentIdentityKey(segment: DocumentPathSegment): string {
    return documentPathSegmentIdentityKey(segment);
  }

  function segmentPresentationKey(segment: DocumentPathSegment): string {
    return documentPathSegmentPresentationKey(segment);
  }

  function internSegment(segment: DocumentPathSegment): DocumentPathSegment {
    const key = segmentPresentationKey(segment);
    const cached = segmentCache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    const frozen = materializeDocumentPathSegment(segment);
    segmentCache.set(key, frozen);
    return frozen;
  }

  function buildPath(segments: readonly DocumentPathSegment[]): InternedPath {
    const canonicalSegments = segments.map(internSegment);
    const presentationKey =
      canonicalSegments.length === 0
        ? ROOT_KEY
        : canonicalSegments.map(segmentPresentationKey).join('/');
    const cached = pathCache.get(presentationKey);
    if (cached !== undefined) {
      return cached;
    }

    const interned: InternedPath = Object.freeze({
      identityKey:
        canonicalSegments.length === 0
          ? ROOT_KEY
          : canonicalSegments.map(segmentIdentityKey).join('/'),
      presentationKey,
      path: Object.freeze([...canonicalSegments]) as DocumentPath,
    });
    pathCache.set(presentationKey, interned);
    return interned;
  }

  function nextSymbolSegmentId(owner: unknown, symbol: symbol): string {
    let record = symbolIdsByOwner.get(owner);
    if (record === undefined) {
      record = { ids: new Map<symbol, string>(), next: 0 };
      symbolIdsByOwner.set(owner, record);
    }

    const cached = record.ids.get(symbol);
    if (cached !== undefined) {
      return cached;
    }

    record.next += 1;
    const id = `sym-${record.next}`;
    record.ids.set(symbol, id);
    return id;
  }

  function nextEntrySegmentId(adapterId: string, owner: unknown, token: unknown): string {
    let ownerMap = entryIdsByAdapter.get(adapterId);
    if (ownerMap === undefined) {
      ownerMap = new Map<unknown, { ids: Map<unknown, string>; next: number }>();
      entryIdsByAdapter.set(adapterId, ownerMap);
    }

    let record = ownerMap.get(owner);
    if (record === undefined) {
      record = { ids: new Map<unknown, string>(), next: 0 };
      ownerMap.set(owner, record);
    }

    const cached = record.ids.get(token);
    if (cached !== undefined) {
      return cached;
    }

    record.next += 1;
    const id = `entry-${record.next}`;
    record.ids.set(token, id);
    return id;
  }

  function createChild<Parent>(
    segment: DocumentPathSegment,
    value: unknown,
    replace?: (next: unknown) => Parent,
    remove?: () => Parent,
  ): DocumentChild<Parent> {
    const child: DocumentChild<Parent> = {
      segment: internSegment(segment),
      value,
      replacement:
        replace === undefined
          ? undefined
          : Object.freeze(remove === undefined ? { replace } : { replace, remove }),
    };
    return Object.freeze(child);
  }

  return {
    internPath(path: DocumentPath): InternedPath {
      return buildPath(materializeDocumentPath(path));
    },
    appendPath(parent: InternedPath, segment: DocumentPathSegment): InternedPath {
      return buildPath([...parent.path, materializeDocumentPathSegment(segment)]);
    },
    segmentIdentityKey,
    createChildFactory<Parent>(adapterId: string, owner: unknown): ChildFactory<Parent> {
      const factory: ChildFactory<Parent> = {
        property(
          key: string,
          value: unknown,
          options?: {
            readonly label?: string;
            readonly replace?: (next: unknown) => Parent;
          },
        ) {
          return createChild(
            {
              kind: 'property',
              key,
              label: options?.label ?? key,
            },
            value,
            options?.replace,
            builtInObjectRemoval(adapterId, owner, key),
          );
        },
        symbol(
          key: symbol,
          value: unknown,
          options?: {
            readonly label?: string;
            readonly replace?: (next: unknown) => Parent;
          },
        ) {
          return createChild(
            {
              kind: 'symbol',
              id: nextSymbolSegmentId(owner, key),
              label: options?.label ?? key.description ?? key.toString(),
            },
            value,
            options?.replace,
            builtInObjectRemoval(adapterId, owner, key),
          );
        },
        index(
          index: number,
          value: unknown,
          options?: {
            readonly label?: string;
            readonly replace?: (next: unknown) => Parent;
          },
        ) {
          return createChild(
            {
              kind: 'index',
              index,
              label: options?.label ?? String(index),
            },
            value,
            options?.replace,
          );
        },
        entry(
          token: unknown,
          label: string,
          value: unknown,
          options?: { readonly replace?: (next: unknown) => Parent },
        ) {
          return createChild(
            {
              kind: 'entry',
              adapterId,
              id: nextEntrySegmentId(adapterId, owner, token),
              label,
            },
            value,
            options?.replace,
          );
        },
      };
      return Object.freeze(factory);
    },
  };
}

function builtInObjectRemoval<Parent>(
  adapterId: string,
  owner: unknown,
  key: PropertyKey,
): (() => Parent) | undefined {
  if (adapterId !== 'inspecta.object' || owner === null || typeof owner !== 'object') {
    return undefined;
  }
  return () => removeObjectProperty(owner, key) as Parent;
}

function removeObjectProperty(value: object, key: PropertyKey): object {
  if (Object.getOwnPropertyDescriptor(value, key) === undefined) {
    throw new InvalidTraversalValueError('object property is no longer readable');
  }
  const result = Object.create(Object.getPrototypeOf(value));
  for (const ownKey of Reflect.ownKeys(value)) {
    if (ownKey === key) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, ownKey);
    if (descriptor === undefined) {
      throw new InvalidTraversalValueError('object property is no longer readable');
    }
    Object.defineProperty(result, ownKey, descriptor);
  }
  return result;
}

export function inspectBuiltInValue(value: unknown): BuiltInValueInspection {
  if (value === null || typeof value !== 'object') {
    return {
      ok: true,
      kind: 'other',
    };
  }

  let isArray: boolean;
  try {
    isArray = Array.isArray(value);
  } catch (cause) {
    return {
      ok: false,
      cause,
      recognizedShape: 'scalar',
    };
  }

  if (isArray) {
    try {
      const length = Reflect.get(value, 'length');
      if (!Number.isInteger(length) || length < 0) {
        return {
          ok: false,
          cause: new InvalidTraversalValueError('array length must be a non-negative integer'),
          recognizedShape: 'collection',
        };
      }
      return {
        ok: true,
        kind: 'array',
        length,
      };
    } catch (cause) {
      return {
        ok: false,
        cause,
        recognizedShape: 'collection',
      };
    }
  }

  try {
    const prototype = Object.getPrototypeOf(value);
    return {
      ok: true,
      kind: prototype === Object.prototype || prototype === null ? 'plain-object' : 'other',
    };
  } catch (cause) {
    return {
      ok: false,
      cause,
      recognizedShape: 'scalar',
    };
  }
}

export function collectAdapterChildren(
  value: unknown,
  traversal: TraversalTables,
): AdapterChildCollectionResult {
  const sync = inspectSynchronousResult(value);
  if (!sync.ok) {
    return {
      ok: false,
      code: 'ADAPTER_THROW',
      cause: sync.cause,
    };
  }
  if (sync.isPromiseLike) {
    return {
      ok: false,
      code: 'ASYNC_RESULT',
    };
  }

  let iteratorFactory: unknown;
  try {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      return {
        ok: false,
        code: 'INVALID_RESULT',
      };
    }
    iteratorFactory = Reflect.get(value, Symbol.iterator);
  } catch (cause) {
    return {
      ok: false,
      code: 'ADAPTER_THROW',
      cause,
    };
  }

  if (typeof iteratorFactory !== 'function') {
    return {
      ok: false,
      code: 'INVALID_RESULT',
    };
  }

  let iteratorValue: unknown;
  try {
    iteratorValue = iteratorFactory.call(value);
  } catch (cause) {
    return {
      ok: false,
      code: 'ADAPTER_THROW',
      cause,
    };
  }

  if (iteratorValue === null || typeof iteratorValue !== 'object') {
    return {
      ok: false,
      code: 'INVALID_RESULT',
    };
  }

  let next: unknown;
  try {
    next = Reflect.get(iteratorValue, 'next');
  } catch (cause) {
    return {
      ok: false,
      code: 'ADAPTER_THROW',
      cause,
    };
  }

  if (typeof next !== 'function') {
    return {
      ok: false,
      code: 'INVALID_RESULT',
    };
  }

  const children: MaterializedChild[] = [];
  const seenSegments = new Set<string>();
  while (true) {
    let iteration: unknown;
    try {
      iteration = next.call(iteratorValue);
    } catch (cause) {
      return {
        ok: false,
        code: 'ADAPTER_THROW',
        cause,
      };
    }

    if (iteration === null || typeof iteration !== 'object') {
      return {
        ok: false,
        code: 'INVALID_RESULT',
      };
    }

    let done: unknown;
    try {
      done = Reflect.get(iteration, 'done');
    } catch (cause) {
      return {
        ok: false,
        code: 'ADAPTER_THROW',
        cause,
      };
    }

    if (done === true) {
      break;
    }

    let yielded: unknown;
    try {
      yielded = Reflect.get(iteration, 'value');
    } catch (cause) {
      return {
        ok: false,
        code: 'ADAPTER_THROW',
        cause,
      };
    }

    let child: MaterializedChild;
    try {
      child = validateChildRecord(yielded);
    } catch (cause) {
      if (cause instanceof InvalidTraversalValueError) {
        return {
          ok: false,
          code: 'INVALID_RESULT',
          cause,
        };
      }
      return {
        ok: false,
        code: 'ADAPTER_THROW',
        cause,
      };
    }

    const identityKey = traversal.segmentIdentityKey(child.segment);
    if (seenSegments.has(identityKey)) {
      return {
        ok: false,
        code: 'DUPLICATE_CHILD_SEGMENT',
      };
    }
    seenSegments.add(identityKey);
    children.push(child);
  }

  return {
    ok: true,
    children: Object.freeze(children),
  };
}

export function collectBuiltInChildren(
  value: unknown,
  traversal: TraversalTables,
  inspection: Extract<BuiltInValueInspection, { ok: true }>,
): BuiltInChildCollectionResult {
  if (inspection.kind === 'array') {
    try {
      const arrayValue = value as readonly unknown[];
      const factory = traversal.createChildFactory<readonly unknown[]>(
        'inspecta.array',
        arrayValue,
      );
      const children = materializeBuiltInDocumentChildren(
        collectArrayChildren(arrayValue, factory),
      );
      return {
        ok: true,
        children,
      };
    } catch (cause) {
      return {
        ok: false,
        code: 'UNREADABLE_VALUE',
        cause,
      };
    }
  }

  if (inspection.kind !== 'plain-object') {
    return {
      ok: true,
      children: Object.freeze([]),
    };
  }

  try {
    const objectValue = value as Record<PropertyKey, unknown>;
    const factory = traversal.createChildFactory<Record<PropertyKey, unknown>>(
      'inspecta.object',
      objectValue,
    );
    const children = materializeBuiltInDocumentChildren(
      collectPlainObjectChildren(objectValue, factory),
    );
    return {
      ok: true,
      children,
    };
  } catch (cause) {
    return {
      ok: false,
      code: 'UNREADABLE_VALUE',
      cause,
    };
  }
}

export function collectBuiltInAdapterChildren(
  value: unknown,
  adapterId: string,
  childrenFactory: (
    value: unknown,
    child: ChildFactory<unknown>,
  ) => Iterable<DocumentChild<unknown>>,
  traversal: TraversalTables,
): BuiltInChildCollectionResult {
  try {
    const factory = traversal.createChildFactory<unknown>(adapterId, value);
    const result = collectAdapterChildren(childrenFactory(value, factory), traversal);
    return result.ok
      ? result
      : {
          ok: false,
          code: 'UNREADABLE_VALUE',
          cause: result.cause,
        };
  } catch (cause) {
    return {
      ok: false,
      code: 'UNREADABLE_VALUE',
      cause,
    };
  }
}

/** intrinsic indexed collection은 요청 index만 읽도록 별도 reader를 제공한다. */
export function createIndexedChildReader(
  value: unknown,
  adapterId: string,
  traversal: TraversalTables,
): IndexedChildReader {
  const factory = traversal.createChildFactory<unknown>(adapterId, value);
  if (adapterId === 'inspecta.array-buffer') {
    const view = new DataView(value as ArrayBuffer);
    return indexedReader(view.byteLength, (index) =>
      factory.index(index, dataViewGetUint8.call(view, index)),
    );
  }
  if (adapterId === 'inspecta.data-view') {
    const view = value as DataView;
    if (dataViewByteLengthGetter === undefined) {
      throw new InvalidTraversalValueError('DataView byteLength getter is unavailable');
    }
    const exactCount = dataViewByteLengthGetter.call(view);
    return indexedReader(exactCount, (index) =>
      factory.index(index, dataViewGetUint8.call(view, index)),
    );
  }
  if (adapterId === 'inspecta.typed-array') {
    if (typedArrayLengthGetter === undefined) {
      throw new InvalidTraversalValueError('TypedArray length getter is unavailable');
    }
    const typedValue = value as object;
    const exactCount = typedArrayLengthGetter.call(typedValue) as number;
    return indexedReader(exactCount, (index) =>
      factory.index(index, Reflect.get(typedValue, String(index))),
    );
  }
  throw new InvalidTraversalValueError(`unsupported indexed adapter: ${adapterId}`);
}

/** Map/Set은 known-size cursor를 내부 continuation에만 보관한다. */
export function createSequentialChildReader(
  value: unknown,
  adapterId: string,
  traversal: TraversalTables,
): SequentialChildReader {
  const factory = traversal.createChildFactory<unknown>(adapterId, value);
  if (adapterId === 'inspecta.map') {
    const map = value as Map<unknown, unknown>;
    if (mapSizeGetter === undefined) {
      throw new InvalidTraversalValueError('Map size getter is unavailable');
    }
    return {
      exactCount: mapSizeGetter.call(map),
      createCursor() {
        const iterator = mapEntries.call(map);
        return {
          next() {
            const iteration = mapIteratorNext.call(iterator);
            if (iteration.done) {
              return undefined;
            }
            const [key, entryValue] = iteration.value;
            return toMaterializedChild(factory.entry(key, safeEntryLabel(key), entryValue));
          },
        };
      },
    };
  }
  if (adapterId === 'inspecta.set') {
    const set = value as Set<unknown>;
    if (setSizeGetter === undefined) {
      throw new InvalidTraversalValueError('Set size getter is unavailable');
    }
    return {
      exactCount: setSizeGetter.call(set),
      createCursor() {
        const iterator = setValues.call(set);
        return {
          next() {
            const iteration = setIteratorNext.call(iterator);
            if (iteration.done) {
              return undefined;
            }
            return toMaterializedChild(
              factory.entry(iteration.value, safeEntryLabel(iteration.value), iteration.value),
            );
          },
        };
      },
    };
  }
  throw new InvalidTraversalValueError(`unsupported sequential adapter: ${adapterId}`);
}

function indexedReader(
  exactCount: number,
  read: (index: number) => DocumentChild<unknown>,
): IndexedChildReader {
  if (!Number.isInteger(exactCount) || exactCount < 0) {
    throw new InvalidTraversalValueError('indexed collection length is unreadable');
  }
  return Object.freeze({
    exactCount,
    read(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= exactCount) {
        throw new InvalidTraversalValueError('indexed collection index is out of range');
      }
      return toMaterializedChild(read(index));
    },
  });
}

function toMaterializedChild(child: DocumentChild<unknown>): MaterializedChild {
  return Object.freeze({
    segment: child.segment,
    value: child.value,
    replacement: child.replacement as ChildReplacement<unknown> | undefined,
  });
}

export function collectArrayChildren<Parent extends readonly unknown[]>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  const indices: number[] = [];
  for (const key of Reflect.ownKeys(value)) {
    const index = parseCanonicalArrayIndex(key);
    if (index !== undefined) {
      indices.push(index);
    }
  }
  indices.sort((left, right) => left - right);

  const children: DocumentChild<Parent>[] = [];
  for (const index of indices) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) {
      continue;
    }
    children.push(
      child.index(index, descriptor.value, {
        replace: (next) => replaceArrayIndex(value, index, next),
      }),
    );
  }
  return Object.freeze(children);
}

function parseCanonicalArrayIndex(key: PropertyKey): number | undefined {
  if (typeof key !== 'string') {
    return undefined;
  }
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < 4_294_967_295 && String(index) === key
    ? index
    : undefined;
}

export function collectPlainObjectChildren<Parent extends object>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  const keys = Reflect.ownKeys(value);
  const children: DocumentChild<Parent>[] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      throw new InvalidTraversalValueError('missing own property descriptor');
    }
    if (!descriptor.enumerable || !('value' in descriptor)) {
      continue;
    }
    children.push(
      typeof key === 'string'
        ? child.property(key, descriptor.value, {
            replace: (next) => replaceObjectProperty(value, key, next),
          })
        : child.symbol(key, descriptor.value, {
            replace: (next) => replaceObjectProperty(value, key, next),
          }),
    );
  }
  return Object.freeze(children);
}

function replaceArrayIndex<Parent extends readonly unknown[]>(
  value: Parent,
  index: number,
  next: unknown,
): Parent {
  const current = Object.getOwnPropertyDescriptor(value, String(index));
  if (current === undefined || !('value' in current)) {
    throw new InvalidTraversalValueError('array index is no longer a writable data property');
  }
  const result: unknown[] = [];
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      throw new InvalidTraversalValueError('array property is no longer readable');
    }
    Object.defineProperty(
      result,
      key,
      key === String(index) ? { ...descriptor, value: next } : descriptor,
    );
  }
  return result as unknown as Parent;
}

function replaceObjectProperty<Parent extends object>(
  value: Parent,
  key: PropertyKey,
  next: unknown,
): Parent {
  const current = Object.getOwnPropertyDescriptor(value, key);
  if (current === undefined || !('value' in current)) {
    throw new InvalidTraversalValueError('object property is no longer a writable data property');
  }
  const result = Object.create(Object.getPrototypeOf(value)) as Parent;
  for (const ownKey of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, ownKey);
    if (descriptor === undefined) {
      throw new InvalidTraversalValueError('object property is no longer readable');
    }
    Object.defineProperty(
      result,
      ownKey,
      ownKey === key ? { ...descriptor, value: next } : descriptor,
    );
  }
  return result;
}

export function collectMapChildren<Parent extends Map<unknown, unknown>>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  const iterator = mapEntries.call(value);
  const children: DocumentChild<Parent>[] = [];
  while (true) {
    const iteration = mapIteratorNext.call(iterator);
    if (iteration.done) {
      return Object.freeze(children);
    }
    const [key, entryValue] = iteration.value;
    children.push(child.entry(key, safeEntryLabel(key), entryValue));
  }
}

export function collectSetChildren<Parent extends Set<unknown>>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  const iterator = setValues.call(value);
  const children: DocumentChild<Parent>[] = [];
  while (true) {
    const iteration = setIteratorNext.call(iterator);
    if (iteration.done) {
      return Object.freeze(children);
    }
    children.push(child.entry(iteration.value, safeEntryLabel(iteration.value), iteration.value));
  }
}

export function collectArrayBufferChildren<Parent extends ArrayBuffer>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  return collectDataViewBytes(new DataView(value), child);
}

export function collectDataViewChildren<Parent extends DataView>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  return collectDataViewBytes(value, child);
}

export function collectTypedArrayChildren<Parent extends object>(
  value: Parent,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  const iterator = typedArrayValues.call(value);
  const children: DocumentChild<Parent>[] = [];
  let index = 0;
  while (true) {
    const iteration = typedArrayIteratorNext.call(iterator);
    if (iteration.done) {
      return Object.freeze(children);
    }
    children.push(child.index(index, iteration.value));
    index += 1;
  }
}

function collectDataViewBytes<Parent extends object>(
  value: DataView,
  child: ChildFactory<Parent>,
): readonly DocumentChild<Parent>[] {
  if (dataViewByteLengthGetter === undefined) {
    throw new InvalidTraversalValueError('DataView byteLength getter is unavailable');
  }
  const byteLength = dataViewByteLengthGetter.call(value);
  const children: DocumentChild<Parent>[] = [];
  for (let index = 0; index < byteLength; index += 1) {
    children.push(child.index(index, dataViewGetUint8.call(value, index)));
  }
  return Object.freeze(children);
}

function safeEntryLabel(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
    case 'bigint':
    case 'number':
    case 'undefined':
      return String(value);
    case 'symbol':
      return Symbol.prototype.toString.call(value);
    case 'function':
      return '[function]';
    case 'object':
      return '[object]';
  }
  throw new InvalidTraversalValueError('entry label type is unreadable');
}

function materializeBuiltInDocumentChildren(
  children: readonly DocumentChild<unknown>[],
): readonly MaterializedChild[] {
  return Object.freeze(
    children.map((child) => ({
      segment: child.segment,
      value: child.value,
      replacement: child.replacement as ChildReplacement<unknown> | undefined,
    })),
  );
}

function validateChildRecord(value: unknown): MaterializedChild {
  if (value === null || typeof value !== 'object') {
    throw new InvalidTraversalValueError('child must be an object');
  }

  const segment = Reflect.get(value, 'segment');
  const childValue = Reflect.get(value, 'value');
  const replacementValue = Reflect.get(value, 'replacement');

  return {
    segment: validatePathSegment(segment),
    value: childValue,
    replacement: validateReplacement(replacementValue),
  };
}

function validatePathSegment(value: unknown): DocumentPathSegment {
  try {
    return materializeDocumentPathSegment(value);
  } catch (cause) {
    if (cause instanceof InvalidDocumentPathSegmentError) {
      throw new InvalidTraversalValueError(cause.message);
    }
    throw cause;
  }
}

function validateReplacement(value: unknown): ChildReplacement<unknown> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value !== 'object') {
    throw new InvalidTraversalValueError('replacement must be an object');
  }
  const replace = Reflect.get(value, 'replace');
  if (typeof replace !== 'function') {
    throw new InvalidTraversalValueError('replacement.replace must be a function');
  }
  const remove = Reflect.get(value, 'remove');
  if (remove !== undefined && typeof remove !== 'function') {
    throw new InvalidTraversalValueError('replacement.remove must be a function');
  }
  return Object.freeze(
    remove === undefined ? { replace } : { replace, remove },
  ) as ChildReplacement<unknown>;
}

class InvalidTraversalValueError extends Error {}
