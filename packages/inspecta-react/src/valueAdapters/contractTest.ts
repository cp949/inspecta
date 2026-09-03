import {
  compiledAdapterSymbol,
  type InternalValueAdapter,
} from './internalTypes.js';
import type {
  ChildFactory,
  DocumentChild,
  DocumentPath,
  DocumentPathSegment,
  JsonValue,
  ParentKind,
  PresentContext,
  PresentationInput,
  ValueAdapter,
} from './types.js';
import {
  documentPathSegmentIdentityKey,
  InvalidDocumentPathSegmentError,
  materializeDocumentPath,
  materializeDocumentPathSegment,
} from './documentPath.js';
import {
  InvalidSemanticPresentationError,
  materializePresentationInput,
} from './semanticValidation.js';
import { inspectSynchronousResult } from './syncResult.js';

export interface AdapterContractFixture<T = unknown> {
  readonly value: T;
  readonly path?: DocumentPath;
  readonly parentKind?: ParentKind;
  readonly expectedKind: string;
  readonly expectedStrictJson?: JsonValue;
  readonly editRoundTrip?: readonly [input: string, expectedValue: T];
  readonly equals?: (actual: T, expected: T) => boolean;
  readonly expectedRawSelection?: 'available' | 'hidden';
}

type ContractPhase =
  | 'match'
  | 'present'
  | 'children'
  | 'copy'
  | 'edit-format'
  | 'edit-parse'
  | 'fixture-equality'
  | 'render';

interface PresentationSnapshot {
  readonly status: 'ready' | 'opaque';
  readonly shape: 'scalar' | 'collection';
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?: PresentationInput['tone'];
  readonly delimiters?: readonly [string, string];
}

export function testValueAdapter<T>(
  adapter: ValueAdapter<T>,
  fixtures: readonly AdapterContractFixture<T>[],
): void {
  const compiled = readCompiledAdapter(adapter);
  const copiedFixtures = copyFixtureArray(adapter.id, fixtures);

  for (let index = 0; index < copiedFixtures.length; index += 1) {
    const fixture = copiedFixtures[index]!;
    const prefix = `adapter "${adapter.id}" fixture ${index}`;
    let path: DocumentPath;
    try {
      path = materializeDocumentPath(fixture.path ?? [], 'fixture path');
    } catch (cause) {
      if (cause instanceof InvalidDocumentPathSegmentError) {
        throw createCausalError(
          `${prefix}: fixture path contains an invalid segment`,
          cause,
        );
      }
      throw cause;
    }
    const parentKind = fixture.parentKind ?? null;
    const snapshotId = Symbol('adapter-contract-fixture');
    const matchContext = Object.freeze({ path, parentKind });
    const firstMatch = runPhase(prefix, 'match', () => {
      const result = compiled.match(fixture.value, matchContext);
      if (isPromiseLike(result)) {
        throw new InvalidContractResult('match phase must be synchronous');
      }
      return result;
    });
    const secondMatch = runPhase(prefix, 'match', () => {
      const result = compiled.match(fixture.value, matchContext);
      if (isPromiseLike(result)) {
        throw new InvalidContractResult('match phase must be synchronous');
      }
      return result;
    });

    if (typeof firstMatch !== 'boolean' || typeof secondMatch !== 'boolean') {
      throw new Error(`${prefix}: match phase must return a synchronous boolean`);
    }
    if (firstMatch !== secondMatch) {
      throw new Error(`${prefix}: match must be deterministic`);
    }
    if (!firstMatch) {
      throw new Error(`${prefix}: adapter must match the fixture value`);
    }

    const firstPresentation = readPresentation(
      prefix,
      compiled.shape,
      fixture.value,
      path,
      parentKind,
      snapshotId,
    );
    const secondPresentation = readPresentation(
      prefix,
      compiled.shape,
      fixture.value,
      path,
      parentKind,
      snapshotId,
    );
    const presentationMatches = runPhase(prefix, 'present', () =>
      valuesEqual(firstPresentation, secondPresentation),
    );
    if (!presentationMatches) {
      throw new Error(`${prefix}: presentation must be deterministic`);
    }
    if (firstPresentation.kind !== fixture.expectedKind) {
      throw new Error(
        `${prefix}: expected presentation kind "${fixture.expectedKind}", received "${firstPresentation.kind}"`,
      );
    }

    if (compiled.shape.kind === 'collection') {
      const readChildren = () => runPhase(prefix, 'children', () => {
        const result = compiled.shape.kind === 'collection'
          ? compiled.shape.children(
              fixture.value,
              createContractChildFactory<T>(adapter.id),
            )
          : [];
        if (isPromiseLike(result)) {
          throw new InvalidContractResult('children phase must be synchronous');
        }
        return Array.from(result);
      });
      const firstChildren = readChildren();
      const secondChildren = readChildren();
      runPhase(prefix, 'children', () => assertUniqueChildSegments(firstChildren));
      runPhase(prefix, 'children', () => assertUniqueChildSegments(secondChildren));
      if (
        !runPhase(prefix, 'children', () =>
          childContractsEqual(firstChildren, secondChildren),
        )
      ) {
        throw new Error(`${prefix}: children must be deterministic`);
      }
    }

    if (compiled.strictJson !== undefined) {
      const project = compiled.strictJson;
      const readProjection = () => runPhase(prefix, 'copy', () => {
        const result = project(fixture.value);
        if (isPromiseLike(result)) {
          throw new InvalidContractResult('copy phase must be synchronous');
        }
        return result;
      });
      const firstProjection = readProjection();
      const secondProjection = readProjection();
      const validProjection = runPhase(
        prefix,
        'copy',
        () => isStrictJson(firstProjection) && isStrictJson(secondProjection),
      );
      if (!validProjection) {
        throw new Error(`${prefix}: copy phase returned invalid strict JSON`);
      }
      const projectionMatches = runPhase(prefix, 'copy', () =>
        valuesEqual(firstProjection, secondProjection),
      );
      if (!projectionMatches) {
        throw new Error(`${prefix}: strict JSON projection must be deterministic`);
      }
      if (
        fixture.expectedStrictJson !== undefined &&
        (!runPhase(prefix, 'copy', () => isStrictJson(fixture.expectedStrictJson)) ||
          !runPhase(prefix, 'copy', () =>
            valuesEqual(firstProjection, fixture.expectedStrictJson),
          ))
      ) {
        throw new Error(`${prefix}: strict JSON projection did not match the fixture expectation`);
      }
    } else if (fixture.expectedStrictJson !== undefined) {
      throw new Error(`${prefix}: fixture expects a strict JSON projection`);
    }

    if (fixture.editRoundTrip !== undefined) {
      if (compiled.shape.kind !== 'scalar' || compiled.shape.edit === undefined) {
        throw new Error(`${prefix}: fixture expects an edit codec`);
      }
      const [input, expectedValue] = fixture.editRoundTrip;
      const codec = compiled.shape.edit;
      const readParsed = () => runPhase(prefix, 'edit-parse', () => {
        const result = codec.parse(input);
        if (isPromiseLike(result)) {
          throw new InvalidContractResult('edit-parse phase must be synchronous');
        }
        return result;
      });
      const firstParsed = readParsed();
      const secondParsed = readParsed();
      const parsedValues = runPhase(prefix, 'edit-parse', () => {
        if (
          firstParsed === undefined ||
          secondParsed === undefined ||
          !firstParsed.ok ||
          !secondParsed.ok
        ) {
          return undefined;
        }
        return [firstParsed.value, secondParsed.value] as const;
      });
      if (parsedValues === undefined) {
        throw new Error(`${prefix}: edit-parse phase must accept the round-trip input`);
      }
      if (
        !fixtureValuesEqual(prefix, fixture, parsedValues[0], expectedValue) ||
        !fixtureValuesEqual(prefix, fixture, parsedValues[1], expectedValue)
      ) {
        throw new Error(`${prefix}: edit-parse phase did not match the fixture expectation`);
      }
      const formatParsed = (parsed: T) => runPhase(prefix, 'edit-format', () => {
        const result = codec.format(parsed);
        if (isPromiseLike(result)) {
          throw new InvalidContractResult('edit-format phase must be synchronous');
        }
        return result;
      });
      const firstFormatted = formatParsed(parsedValues[0]);
      const secondFormatted = formatParsed(parsedValues[1]);
      if (firstFormatted !== input || secondFormatted !== input) {
        throw new Error(`${prefix}: edit-format phase did not round trip the fixture input`);
      }
    }

    if (fixture.expectedRawSelection !== undefined) {
      const actual = compiled.exposeRaw ? 'available' : 'hidden';
      if (actual !== fixture.expectedRawSelection) {
        throw new Error(
          `${prefix}: raw selection must be ${fixture.expectedRawSelection}`,
        );
      }
    }

    if (compiled.renderer !== undefined) {
      runPhase(prefix, 'render', () => {
        const rendered = compiled.renderer?.({
          presentation: firstPresentation,
          path,
        });
        if (isPromiseLike(rendered)) {
          throw new InvalidContractResult('render phase must be synchronous');
        }
      });
    }
  }
}

function copyFixtureArray<T>(
  adapterId: string,
  fixtures: readonly AdapterContractFixture<T>[],
): readonly AdapterContractFixture<T>[] {
  try {
    if (!Array.isArray(fixtures)) {
      throw new InvalidContractResult('fixtures must be an array');
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(fixtures, 'length');
    if (
      lengthDescriptor === undefined ||
      !('value' in lengthDescriptor) ||
      !Number.isInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      throw new InvalidContractResult('fixture array length must be valid');
    }
    const length = lengthDescriptor.value as number;
    const copied = new Array<AdapterContractFixture<T>>(length);
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(fixtures, String(index));
      if (descriptor === undefined || !('value' in descriptor)) {
        throw new InvalidContractResult('fixture array must be dense data properties');
      }
      const fixture = descriptor.value as unknown;
      if (fixture === null || typeof fixture !== 'object') {
        throw new InvalidContractResult(`fixture ${index} must be an object`);
      }
      copied[index] = fixture as AdapterContractFixture<T>;
    }
    return copied;
  } catch (cause) {
    if (cause instanceof InvalidContractResult) {
      throw createCausalError(`adapter "${adapterId}": ${cause.message}`, cause);
    }
    throw createCausalError(`adapter "${adapterId}": fixture array inspection threw`, cause);
  }
}

function readCompiledAdapter<T>(adapter: ValueAdapter<T>) {
  let internal: InternalValueAdapter<T>;
  try {
    internal = adapter as InternalValueAdapter<T>;
    const compiled = internal[compiledAdapterSymbol];
    if (compiled === undefined) {
      throw new InvalidContractResult('adapter was not created by valueAdapter()');
    }
    return compiled;
  } catch (cause) {
    if (cause instanceof InvalidContractResult) {
      throw cause;
    }
    throw createCausalError(
      `adapter "${adapter.id}" contract could not be inspected`,
      cause,
    );
  }
}

function readPresentation<T>(
  prefix: string,
  shape: ReturnType<typeof readCompiledAdapter<T>>['shape'],
  value: T,
  path: DocumentPath,
  parentKind: ParentKind,
  snapshotId: symbol,
): PresentationSnapshot {
  return runPhase(prefix, 'present', () => {
    const context: PresentContext = Object.freeze({
      path,
      parentKind,
      snapshotId,
    });
    const presented = shape.present(value, context);
    if (isPromiseLike(presented) || presented === null || typeof presented !== 'object') {
      throw new InvalidContractResult('present phase must return a synchronous object');
    }
    let materialized: ReturnType<typeof materializePresentationInput>;
    try {
      materialized = materializePresentationInput(presented, shape.kind === 'collection');
    } catch (cause) {
      if (cause instanceof InvalidSemanticPresentationError) {
        throw new InvalidContractResult(`present phase returned invalid ${cause.field}`);
      }
      throw cause;
    }
    return {
      status: shape.kind === 'opaque' ? 'opaque' : 'ready',
      shape: shape.kind === 'collection' ? 'collection' : 'scalar',
      kind: materialized.kind,
      typeLabel: materialized.typeLabel,
      summary: materialized.summary,
      detail: materialized.detail,
      tone: materialized.tone,
      delimiters: materialized.delimiters,
    };
  });
}

function createContractChildFactory<Parent>(adapterId: string): ChildFactory<Parent> {
  const symbolIds = new Map<symbol, string>();
  const entryIds = new Map<unknown, string>();
  let nextSymbolId = 0;
  let nextEntryId = 0;

  function child(
    segment: DocumentPathSegment,
    value: unknown,
    replace?: (next: unknown) => Parent,
  ): DocumentChild<Parent> {
    return {
      segment,
      value,
      replacement: replace === undefined ? undefined : { replace },
    };
  }

  return {
    property(key, value, options) {
      return child(
        { kind: 'property', key, label: options?.label ?? key },
        value,
        options?.replace,
      );
    },
    symbol(key, value, options) {
      let id = symbolIds.get(key);
      if (id === undefined) {
        nextSymbolId += 1;
        id = `symbol-${nextSymbolId}`;
        symbolIds.set(key, id);
      }
      return child(
        { kind: 'symbol', id, label: options?.label ?? key.description ?? key.toString() },
        value,
        options?.replace,
      );
    },
    index(index, value, options) {
      return child(
        { kind: 'index', index, label: options?.label ?? String(index) },
        value,
        options?.replace,
      );
    },
    entry(token, label, value, options) {
      let id = entryIds.get(token);
      if (id === undefined) {
        nextEntryId += 1;
        id = `entry-${nextEntryId}`;
        entryIds.set(token, id);
      }
      return child(
        { kind: 'entry', adapterId, id, label },
        value,
        options?.replace,
      );
    },
  };
}

function assertUniqueChildSegments(children: readonly DocumentChild<unknown>[]): void {
  const identities = new Set<string>();
  children.forEach((child, index) => {
    if (child === null || typeof child !== 'object' || child.segment === undefined) {
      throw new InvalidContractResult(
        `children phase returned an invalid child at index ${index}`,
      );
    }
    let identity: string;
    try {
      identity = documentPathSegmentIdentityKey(
        materializeDocumentPathSegment(child.segment),
      );
    } catch (cause) {
      if (cause instanceof InvalidDocumentPathSegmentError) {
        throw new InvalidContractResult(`invalid child segment at index ${index}`);
      }
      throw cause;
    }
    if (identities.has(identity)) {
      throw new InvalidContractResult(`duplicate child segment at index ${index}`);
    }
    identities.add(identity);
  });
}

function childContractsEqual(
  first: readonly DocumentChild<unknown>[],
  second: readonly DocumentChild<unknown>[],
): boolean {
  if (first.length !== second.length) {
    return false;
  }
  for (let index = 0; index < first.length; index += 1) {
    const firstChild = first[index]!;
    const secondChild = second[index]!;
    if (
      !valuesEqual(firstChild.segment, secondChild.segment) ||
      (firstChild.replacement === undefined) !==
        (secondChild.replacement === undefined)
    ) {
      return false;
    }
  }
  return true;
}

function isStrictJson(value: unknown, seen = new WeakSet<object>()): value is JsonValue {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value !== 'object' || seen.has(value)) {
    return false;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || keys[keys.length - 1] !== 'length') {
      return false;
    }
    for (let index = 0; index < value.length; index += 1) {
      if (keys[index] !== String(index)) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        !isStrictJson(descriptor.value, seen)
      ) {
        return false;
      }
    }
    return true;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !('value' in descriptor) ||
      !isStrictJson(descriptor.value, seen)
    ) {
      return false;
    }
  }
  return true;
}

function valuesEqual(
  first: unknown,
  second: unknown,
  pairs = new WeakMap<object, object>(),
): boolean {
  if (Object.is(first, second)) {
    return true;
  }
  if (
    first === null ||
    second === null ||
    typeof first !== 'object' ||
    typeof second !== 'object'
  ) {
    return false;
  }
  const paired = pairs.get(first);
  if (paired !== undefined) {
    return paired === second;
  }
  if (Object.getPrototypeOf(first) !== Object.getPrototypeOf(second)) {
    return false;
  }
  pairs.set(first, second);
  const firstKeys = Reflect.ownKeys(first);
  const secondKeys = Reflect.ownKeys(second);
  if (
    firstKeys.length !== secondKeys.length ||
    firstKeys.some((key, index) => key !== secondKeys[index])
  ) {
    return false;
  }
  return firstKeys.every((key) => {
    const firstDescriptor = Object.getOwnPropertyDescriptor(first, key);
    const secondDescriptor = Object.getOwnPropertyDescriptor(second, key);
    if (firstDescriptor === undefined || secondDescriptor === undefined) {
      return false;
    }
    if (
      firstDescriptor.enumerable !== secondDescriptor.enumerable ||
      firstDescriptor.configurable !== secondDescriptor.configurable ||
      ('writable' in firstDescriptor && 'writable' in secondDescriptor
        ? firstDescriptor.writable !== secondDescriptor.writable
        : 'writable' in firstDescriptor !== 'writable' in secondDescriptor)
    ) {
      return false;
    }
    if ('value' in firstDescriptor && 'value' in secondDescriptor) {
      return valuesEqual(firstDescriptor.value, secondDescriptor.value, pairs);
    }
    return (
      'get' in firstDescriptor &&
      'get' in secondDescriptor &&
      firstDescriptor.get === secondDescriptor.get &&
      firstDescriptor.set === secondDescriptor.set
    );
  });
}

function fixtureValuesEqual<T>(
  prefix: string,
  fixture: AdapterContractFixture<T>,
  actual: T,
  expected: T,
): boolean {
  if (fixture.equals === undefined) {
    return runPhase(prefix, 'fixture-equality', () => valuesEqual(actual, expected));
  }
  return runPhase(prefix, 'fixture-equality', () => {
    const result = fixture.equals?.(actual, expected);
    if (isPromiseLike(result) || typeof result !== 'boolean') {
      throw new InvalidContractResult(
        'fixture-equality phase must return a synchronous boolean',
      );
    }
    return result;
  });
}

function isPromiseLike(value: unknown): boolean {
  const inspection = inspectSynchronousResult(value);
  if (!inspection.ok) {
    throw inspection.cause;
  }
  return inspection.isPromiseLike;
}

function runPhase<T>(prefix: string, phase: ContractPhase, operation: () => T): T {
  try {
    return operation();
  } catch (cause) {
    if (cause instanceof InvalidContractResult) {
      throw createCausalError(`${prefix}: ${cause.message}`, cause);
    }
    throw createCausalError(`${prefix}: ${phase} phase threw`, cause);
  }
}

class InvalidContractResult extends Error {}

function createCausalError(message: string, cause: unknown): Error {
  const error = new Error(message);
  (error as Error & { cause?: unknown }).cause = cause;
  return error;
}
