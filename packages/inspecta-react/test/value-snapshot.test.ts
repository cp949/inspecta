import { describe, expect, it, vi } from 'vitest';
import { valueAdapter } from '../src/valueAdapters/builder.js';
import { compiledAdapterSymbol } from '../src/valueAdapters/internalTypes.js';
import { formatDocumentPathIdentity } from '../src/valueAdapters/documentPath.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';
import type { ValueAdapter } from '../src/valueAdapters/types.js';

function drainChildAccess(
  access: ReturnType<ReturnType<typeof createValueSnapshot>['childAccess']>,
) {
  let result = access.request(
    {
      type: 'range',
      start: 0,
      count: access.exactCount ?? Number.MAX_SAFE_INTEGER,
    },
    { maxSteps: 256 },
  );
  const children = [...result.children];
  while (result.status === 'pending') {
    result = result.continuation.continue({ maxSteps: 256 });
    children.push(...result.children);
  }
  return children;
}

function expectSemanticShape(
  presentation: { readonly status: string; readonly shape?: unknown },
  shape: 'scalar' | 'collection',
): void {
  if (presentation.status === 'reference') {
    throw new Error('expected semantic presentation');
  }
  expect(presentation.shape).toBe(shape);
}

describe('값 snapshot', () => {
  it('legacy namespace 대신 rootless Document Path로 같은 중첩 값을 재해석한다', () => {
    const root = { a: { b: 1 } };
    const snapshot = createValueSnapshot(root);
    const path = [
      { kind: 'property' as const, key: 'a', label: 'a' },
      { kind: 'property' as const, key: 'b', label: 'b' },
    ];

    expect(snapshot.resolvePath([])?.value).toBe(root);
    expect(snapshot.resolvePath(path)).toMatchObject({
      path,
      value: 1,
      adapterId: 'inspecta.number',
    });
  });

  it('여러 소비자 adapter가 모두 match되면 선언 순서가 우선된다', () => {
    const first = valueAdapter('first')
      .when((value): value is string => typeof value === 'string')
      .scalar(() => ({ kind: 'first', typeLabel: 'First', summary: 'first' }))
      .build();
    const second = valueAdapter('second')
      .when((value): value is string => typeof value === 'string')
      .scalar(() => ({
        kind: 'second',
        typeLabel: 'Second',
        summary: 'second',
      }))
      .build();

    const snapshot = createValueSnapshot('value', [first, second]);

    expect(snapshot.resolve('value', [], null).presentation).toMatchObject({
      status: 'ready',
      kind: 'first',
      summary: 'first',
    });
  });

  it('소비자 adapter를 built-in string보다 먼저 선택한다', () => {
    const redaction = valueAdapter('redaction')
      .when(
        (value, context): value is string =>
          typeof value === 'string' && context.path.at(-1)?.label === 'token',
      )
      .opaque(() => ({ kind: 'secret', typeLabel: 'Secret', summary: '••••' }))
      .hideRawSelection()
      .build();

    const snapshot = createValueSnapshot({ token: 'abc' }, [redaction]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const token = snapshot.children(root)[0];

    expect(token?.node.presentation).toMatchObject({
      status: 'opaque',
      kind: 'secret',
      summary: '••••',
    });
  });

  it('앞선 소비자 match가 throw하면 string built-in으로 누출하지 않는다', () => {
    const broken = valueAdapter('broken-redaction')
      .when((value): value is string => {
        if (typeof value === 'string') {
          throw new Error('broken');
        }
        return false;
      })
      .opaque(() => ({ kind: 'never', typeLabel: 'Never', summary: 'never' }))
      .build();

    const snapshot = createValueSnapshot('secret', [broken]);

    expect(snapshot.resolve('secret', [], null).presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'broken-redaction',
      phase: 'match',
      code: 'ADAPTER_THROW',
      path: [],
    });
  });

  it('Promise-like match 결과도 fail closed로 처리한다', () => {
    const asyncLike = {
      id: 'async-like',
      [compiledAdapterSymbol]: {
        id: 'async-like',
        match: () => ({
          then() {
            return undefined;
          },
        }),
        shape: {
          kind: 'opaque',
          present: () => ({
            kind: 'async-like',
            typeLabel: 'AsyncLike',
            summary: 'async-like',
          }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot('secret', [asyncLike]);

    expect(snapshot.resolve('secret', [], null).presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'async-like',
      phase: 'match',
      code: 'ASYNC_RESULT',
    });
  });

  it('present가 Promise-like를 반환하면 선택된 adapter를 유지한 채 opaque로 닫는다', () => {
    const asyncPresent = {
      id: 'async-present',
      [compiledAdapterSymbol]: {
        id: 'async-present',
        match: (value: unknown) => typeof value === 'string',
        shape: {
          kind: 'scalar',
          present: () => ({
            then() {
              return undefined;
            },
          }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot('secret', [asyncPresent]);

    expect(snapshot.resolve('secret', [], null).presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'async-present',
      phase: 'present',
      code: 'ASYNC_RESULT',
    });
  });

  it('present 결과 getter가 throw해도 resolve 밖으로 새지 않는다', () => {
    const brokenPresent = {
      id: 'broken-present',
      [compiledAdapterSymbol]: {
        id: 'broken-present',
        match: (value: unknown) => typeof value === 'string',
        shape: {
          kind: 'scalar',
          present: () =>
            new Proxy(
              {
                typeLabel: 'Broken',
                summary: 'broken',
              },
              {
                get(target, property, receiver) {
                  if (property === 'kind') {
                    throw new Error('boom');
                  }
                  return Reflect.get(target, property, receiver);
                },
              },
            ),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot('secret', [brokenPresent]);

    expect(() => snapshot.resolve('secret', [], null)).not.toThrow();
    expect(snapshot.resolve('secret', [], null).presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'broken-present',
      phase: 'present',
      code: 'ADAPTER_THROW',
    });
  });

  it('present 결과의 then getter가 throw해도 resolve 밖으로 새지 않는다', () => {
    const brokenThen = {
      id: 'broken-then',
      [compiledAdapterSymbol]: {
        id: 'broken-then',
        match: (value: unknown) => typeof value === 'string',
        shape: {
          kind: 'scalar',
          present: () =>
            new Proxy(
              {
                kind: 'broken',
                typeLabel: 'Broken',
                summary: 'broken',
              },
              {
                get(target, property, receiver) {
                  if (property === 'then') {
                    throw new Error('then boom');
                  }
                  return Reflect.get(target, property, receiver);
                },
              },
            ),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot('secret', [brokenThen]);

    expect(() => snapshot.resolve('secret', [], null)).not.toThrow();
    expect(snapshot.resolve('secret', [], null).presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'broken-then',
      phase: 'present',
      code: 'ADAPTER_THROW',
    });
  });

  it('중복 adapter ID를 snapshot 생성 단계에서 거부한다', () => {
    const first = valueAdapter('dup-id')
      .when((value): value is string => typeof value === 'string')
      .scalar((value) => ({
        kind: 'string',
        typeLabel: 'String',
        summary: value,
      }))
      .build();
    const second = valueAdapter('dup-id')
      .when((value): value is number => typeof value === 'number')
      .scalar((value) => ({
        kind: 'number',
        typeLabel: 'Number',
        summary: String(value),
      }))
      .build();

    expect(() => createValueSnapshot({}, [first, second])).toThrow(/duplicate/i);
  });

  it('children는 resolve 시점에 eager 실행되지 않고 호출할 때만 계산한다', () => {
    let calls = 0;
    const boxAdapter = valueAdapter('box')
      .when(
        (value): value is { nested: number } =>
          value !== null && typeof value === 'object' && 'nested' in value,
      )
      .collection(
        () => ({ kind: 'box', typeLabel: 'Box', summary: '1 item' }),
        (value, child) => {
          calls += 1;
          return [child.property('nested', value.nested)];
        },
      )
      .build();

    const snapshot = createValueSnapshot({ nested: 1 }, [boxAdapter]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(calls).toBe(0);
    expect(snapshot.children(root)).toHaveLength(1);
    expect(calls).toBe(1);
  });

  it('같은 segment identity라도 occurrence별 label을 보존해 경로 기반 match가 달라질 수 있다', () => {
    const labeledObject = valueAdapter('labeled-object')
      .when(
        (value): value is { token: string; label: string } =>
          value !== null && typeof value === 'object' && 'token' in value && 'label' in value,
      )
      .collection(
        () => ({
          kind: 'labeled-object',
          typeLabel: 'LabeledObject',
          summary: '1 item',
        }),
        (value, child) => [child.property('token', value.token, { label: value.label })],
      )
      .build();
    const secret = valueAdapter('secret')
      .when(
        (value, context): value is string =>
          typeof value === 'string' && context.path.at(-1)?.label === 'secret',
      )
      .opaque(() => ({ kind: 'secret', typeLabel: 'Secret', summary: '••••' }))
      .build();

    const snapshot = createValueSnapshot(
      {
        publicHolder: { token: 'public-value', label: 'public' },
        secretHolder: { token: 'secret-value', label: 'secret' },
      },
      [labeledObject, secret],
    );
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const holders = snapshot.children(root);
    const publicNode = holders.find((child) => child.segment.label === 'publicHolder')?.node;
    const secretNode = holders.find((child) => child.segment.label === 'secretHolder')?.node;
    const publicToken = snapshot.children(publicNode!)[0];
    const secretToken = snapshot.children(secretNode!)[0];

    expect(publicToken?.segment.label).toBe('public');
    expect(secretToken?.segment.label).toBe('secret');
    expect(publicToken?.node.presentation).toMatchObject({
      status: 'ready',
      kind: 'string',
      summary: 'public-value',
    });
    expect(secretToken?.node.presentation).toMatchObject({
      status: 'opaque',
      kind: 'secret',
      summary: '••••',
    });
    const samePublicPath = publicToken?.path.map((segment) => ({ ...segment }));
    const sameSecretPath = secretToken?.path.map((segment) => ({ ...segment }));
    const resolvedPublic = snapshot.resolve(
      publicToken?.node.value,
      samePublicPath ?? [],
      'collection',
    );
    const resolvedSecret = snapshot.resolve(
      secretToken?.node.value,
      sameSecretPath ?? [],
      'collection',
    );

    expect(resolvedPublic.path).toBe(publicToken?.path);
    expect(resolvedSecret.path).toBe(secretToken?.path);
    expect(publicToken?.path).not.toBe(secretToken?.path);
    expect(publicToken?.path[0]).not.toBe(secretToken?.path[0]);
  });

  it('entry ID는 owner별 발급 순서로 결정되고 label은 identity에 영향을 주지 않는다', () => {
    const sharedToken = {};
    const bag = valueAdapter('bag')
      .when(
        (value): value is { value: number; label: string } =>
          value !== null && typeof value === 'object' && 'value' in value && 'label' in value,
      )
      .collection(
        () => ({ kind: 'bag', typeLabel: 'Bag', summary: '1 item' }),
        (value, child) => [child.entry(sharedToken, value.label, value.value)],
      )
      .build();

    const snapshot = createValueSnapshot(
      {
        left: { value: 1, label: 'left-label' },
        right: { value: 2, label: 'right-label' },
      },
      [bag],
    );
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = snapshot.children(root);
    const leftNode = children.find((child) => child.segment.label === 'left')?.node;
    const rightNode = children.find((child) => child.segment.label === 'right')?.node;
    const leftEntry = snapshot.children(leftNode!)[0];
    const rightEntry = snapshot.children(rightNode!)[0];

    expect(leftEntry?.segment.kind).toBe('entry');
    expect(rightEntry?.segment.kind).toBe('entry');
    expect(leftEntry?.segment.label).toBe('left-label');
    expect(rightEntry?.segment.label).toBe('right-label');
    if (leftEntry?.segment.kind === 'entry' && rightEntry?.segment.kind === 'entry') {
      // label은 identity에 관여하지 않는다: label이 달라도 owner별 첫 entry는 같은 규칙으로 발급된다.
      expect(leftEntry.segment.id).toBe(rightEntry.segment.id);
      // owner 분리는 조상 경로를 포함한 Document Path identity가 보장한다.
      expect(formatDocumentPathIdentity(leftEntry.path)).not.toBe(
        formatDocumentPathIdentity(rightEntry.path),
      );
    }
  });

  it('entry segment는 label과 무관한 identity 중복을 거부한다', () => {
    const token = {};
    const entriesAdapter = valueAdapter('entries')
      .when(
        (value): value is { first: number; second: number } =>
          value !== null && typeof value === 'object' && 'first' in value && 'second' in value,
      )
      .collection(
        () => ({ kind: 'entries', typeLabel: 'Entries', summary: '2 items' }),
        (value, child) => [
          child.entry(token, 'first', value.first),
          child.entry(token, 'second', value.second),
        ],
      )
      .build();

    const snapshot = createValueSnapshot({ first: 1, second: 2 }, [entriesAdapter]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'entries',
      phase: 'children',
      code: 'DUPLICATE_CHILD_SEGMENT',
      path: [],
    });
  });

  it('children 실패 진단은 같은 occurrence에서 중복 기록하지 않는다', () => {
    const brokenChildren = valueAdapter('broken-children')
      .when(
        (value): value is { value: number } =>
          value !== null && typeof value === 'object' && 'value' in value,
      )
      .collection(
        () => ({ kind: 'broken', typeLabel: 'Broken', summary: 'broken' }),
        () => {
          throw new Error('children failed');
        },
      )
      .build();

    const snapshot = createValueSnapshot({ value: 1 }, [brokenChildren]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.drainDiagnostics()).toHaveLength(1);
  });

  it('consumer children failure는 해당 occurrence를 opaque로 전이시키고 이후 resolve에도 반영된다', () => {
    const brokenChildren = valueAdapter('opaque-children')
      .when(
        (value): value is { value: number } =>
          value !== null && typeof value === 'object' && 'value' in value,
      )
      .collection(
        () => ({
          kind: 'opaque-children',
          typeLabel: 'OpaqueChildren',
          summary: 'broken',
        }),
        () => {
          throw new Error('children failed');
        },
      )
      .build();

    const snapshot = createValueSnapshot({ value: 1 }, [brokenChildren]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(root.presentation.status).toBe('ready');
    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(root.documentKind).toBe('opaque');
    expect(snapshot.resolve(snapshot.rootValue, [], null).presentation.status).toBe('opaque');
  });

  it('한 occurrence의 children 실패가 다른 occurrence로 퍼지지 않는다', () => {
    const branchAdapter = valueAdapter('branch')
      .when(
        (value): value is { explode: boolean; value?: number } =>
          value !== null && typeof value === 'object' && 'explode' in value,
      )
      .collection(
        () => ({ kind: 'branch', typeLabel: 'Branch', summary: 'branch' }),
        (value, child) => {
          if (value.explode) {
            throw new Error('boom');
          }
          return [child.property('value', value.value ?? 0)];
        },
      )
      .build();

    const snapshot = createValueSnapshot(
      {
        bad: { explode: true, value: 1 },
        good: { explode: false, value: 2 },
      },
      [branchAdapter],
    );
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = snapshot.children(root);
    const badNode = children.find((child) => child.segment.label === 'bad')?.node;
    const goodNode = children.find((child) => child.segment.label === 'good')?.node;

    expect(badNode).toBeDefined();
    expect(goodNode).toBeDefined();
    expect(snapshot.children(badNode!)).toEqual([]);
    expect(snapshot.children(goodNode!)).toHaveLength(1);
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'branch',
      phase: 'children',
      path: [{ kind: 'property', key: 'bad', label: 'bad' }],
    });
  });

  it('하위 값의 match 실패는 해당 occurrence만 opaque 처리하고 형제는 계속 해석한다', () => {
    const broken = valueAdapter('broken-child')
      .when((value, context): value is string => {
        if (typeof value !== 'string') {
          return false;
        }
        if (context.path.at(-1)?.label === 'broken') {
          throw new Error('broken child');
        }
        return false;
      })
      .opaque(() => ({ kind: 'never', typeLabel: 'Never', summary: 'never' }))
      .build();

    const snapshot = createValueSnapshot({ broken: 'secret', normal: 'open' }, [broken]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = snapshot.children(root);
    const brokenNode = children.find((child) => child.segment.label === 'broken')?.node;
    const normalNode = children.find((child) => child.segment.label === 'normal')?.node;

    expect(brokenNode?.presentation.status).toBe('opaque');
    expect(normalNode?.presentation).toMatchObject({
      status: 'ready',
      kind: 'string',
      summary: 'open',
    });
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'broken-child',
      phase: 'match',
      path: [{ kind: 'property', key: 'broken', label: 'broken' }],
    });
  });

  it('built-in object는 own enumerable data descriptor만 노출하고 비열거 속성은 건너뛴다', () => {
    const visibleSymbol = Symbol('visible');
    const value = Object.create(null) as Record<string | symbol, unknown>;
    Object.defineProperty(value, 'visible', {
      enumerable: true,
      value: 1,
    });
    Object.defineProperty(value, 'hidden', {
      enumerable: false,
      value: 2,
    });
    Object.defineProperty(value, visibleSymbol, {
      enumerable: true,
      value: 3,
    });

    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = snapshot.children(root);

    expect(children.map((child) => child.segment.label)).toEqual(['visible', 'visible']);
    expect(children[0]?.segment).toMatchObject({
      kind: 'property',
      key: 'visible',
    });
    expect(children[1]?.segment.kind).toBe('symbol');
    expect(root.presentation.status).toBe('ready');
    expect(snapshot.drainDiagnostics()).toEqual([]);
  });

  it('plain Object accessor를 실행하지 않고 data property만 노출한다', () => {
    const getter = vi.fn(() => 'secret');
    const value = Object.defineProperty({ safe: 1 }, 'danger', {
      enumerable: true,
      get: getter,
    });
    const snapshot = createValueSnapshot(value, []);
    const children = snapshot.children(snapshot.resolve(value, [], null));

    expect(children.map((child) => child.path.at(-1)?.label)).toEqual(['safe']);
    expect(getter).not.toHaveBeenCalled();
    expect(snapshot.drainDiagnostics()).toEqual([]);
  });

  it('순환과 공유 참조를 구분하고 최초 방문 target을 고정한다', () => {
    const shared = { value: 1 };
    const root: Record<string, unknown> = { first: shared, second: shared };
    root.self = root;
    const snapshot = createValueSnapshot(root, []);
    const rootNode = snapshot.resolve(root, [], null);
    const [first, second, self] = snapshot.children(rootNode);

    snapshot.children(first!.node);

    expect(second?.node.presentation).toMatchObject({
      status: 'reference',
      referenceKind: 'shared',
      target: first?.path,
    });
    expect(self?.node.presentation).toMatchObject({
      status: 'reference',
      referenceKind: 'circular',
      target: [],
    });
    expect(snapshot.children(second!.node)).toEqual([]);
    expect(snapshot.children(self!.node)).toEqual([]);
  });

  it('hideRawSelection occurrence는 raw identity를 등록하거나 Reference로 해석하지 않는다', () => {
    const redaction = valueAdapter('redaction')
      .when(
        (value, context): value is object =>
          value !== null && typeof value === 'object' && context.path.at(-1)?.label === 'secret',
      )
      .opaque(() => ({ kind: 'secret', typeLabel: 'Secret', summary: '••••' }))
      .hideRawSelection()
      .build();
    const shared = { value: 1 };
    const snapshot = createValueSnapshot({ secret: shared, visible: shared, again: shared }, [
      redaction,
    ]);
    const [secret, visible, again] = snapshot.children(
      snapshot.resolve(snapshot.rootValue, [], null),
    );

    expect(secret?.node.presentation).toMatchObject({
      status: 'opaque',
      kind: 'secret',
    });
    expect(visible?.node.presentation).toMatchObject({
      status: 'ready',
      kind: 'object',
    });
    expect(again?.node.presentation).toMatchObject({
      status: 'reference',
      referenceKind: 'shared',
      target: visible?.path,
    });
  });

  it('built-in ownKeys proxy trap은 invalid로 격리된다', () => {
    const value = new Proxy(
      { visible: 1 },
      {
        ownKeys() {
          throw new Error('ownKeys boom');
        },
      },
    );

    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(() => snapshot.children(root)).not.toThrow();
    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('invalid');
    // property count presentation이 ownKeys를 먼저 읽으므로 present 단계에서 격리된다.
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
    });
  });

  it('built-in getPrototypeOf proxy trap은 resolve 단계에서 invalid로 격리된다', () => {
    const value = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('prototype boom');
        },
      },
    );

    const snapshot = createValueSnapshot(value);

    expect(() => snapshot.resolve(snapshot.rootValue, [], null)).not.toThrow();
    expect(snapshot.resolve(snapshot.rootValue, [], null).presentation.status).toBe('invalid');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
    });
  });

  it('revoked Proxy는 resolve 단계에서 invalid로 격리된다', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const snapshot = createValueSnapshot(proxy);

    expect(() => snapshot.resolve(snapshot.rootValue, [], null)).not.toThrow();
    expect(snapshot.resolve(snapshot.rootValue, [], null).presentation.status).toBe('invalid');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
    });
  });

  it('revoked Proxy 자식도 부모 children 해석 중 invalid로 격리된다', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const snapshot = createValueSnapshot({ broken: proxy });
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(() => snapshot.children(root)).not.toThrow();
    const child = snapshot.children(root).find((entry) => entry.segment.label === 'broken');

    expect(child?.node.presentation.status).toBe('invalid');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
      path: [{ kind: 'property', key: 'broken', label: 'broken' }],
    });
  });

  it('opaque built-in의 constructor/type-label trap도 invalid로 격리된다', () => {
    const value = new Proxy(new Map(), {
      get(target, property, receiver) {
        if (property === 'constructor') {
          throw new Error('constructor boom');
        }
        return Reflect.get(target, property, receiver);
      },
      getPrototypeOf(target) {
        return Reflect.getPrototypeOf(target);
      },
    });

    const snapshot = createValueSnapshot(value);

    expect(() => snapshot.resolve(snapshot.rootValue, [], null)).not.toThrow();
    expect(snapshot.resolve(snapshot.rootValue, [], null).presentation.status).toBe('invalid');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
    });
  });

  it('consumer children가 Promise-like를 반환하면 해당 occurrence를 opaque로 전이한다', () => {
    const asyncChildren = {
      id: 'async-children',
      [compiledAdapterSymbol]: {
        id: 'async-children',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'async-children',
            typeLabel: 'AsyncChildren',
            summary: 'async',
          }),
          children: () => ({
            then() {
              return undefined;
            },
          }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [asyncChildren]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'async-children',
      phase: 'children',
      code: 'ASYNC_RESULT',
    });
  });

  it('consumer children가 iterable이 아니면 invalid result로 opaque 전이한다', () => {
    const malformedChildren = {
      id: 'malformed-children',
      [compiledAdapterSymbol]: {
        id: 'malformed-children',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'malformed-children',
            typeLabel: 'MalformedChildren',
            summary: 'broken',
          }),
          children: () => ({ notIterable: true }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [malformedChildren]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'malformed-children',
      phase: 'children',
      code: 'INVALID_RESULT',
    });
  });

  it('consumer children iterator의 next가 함수가 아니면 invalid result로 opaque 전이한다', () => {
    const invalidNext = {
      id: 'invalid-next',
      [compiledAdapterSymbol]: {
        id: 'invalid-next',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'invalid-next',
            typeLabel: 'InvalidNext',
            summary: 'invalid-next',
          }),
          children: () => ({
            [Symbol.iterator]: () => ({ next: 1 }),
          }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [invalidNext]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'invalid-next',
      phase: 'children',
      code: 'INVALID_RESULT',
    });
  });

  it('iterator 종료 record는 value getter를 읽지 않고 정상 종료한다', () => {
    let valueGetterCalls = 0;
    const terminalRecord = {
      id: 'terminal-record',
      [compiledAdapterSymbol]: {
        id: 'terminal-record',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'terminal-record',
            typeLabel: 'TerminalRecord',
            summary: 'terminal',
          }),
          children: () => ({
            [Symbol.iterator]: () => ({
              next() {
                return new Proxy(
                  {},
                  {
                    get(_target, property) {
                      if (property === 'done') {
                        return true;
                      }
                      if (property === 'value') {
                        valueGetterCalls += 1;
                        throw new Error('value getter must not run');
                      }
                      return undefined;
                    },
                  },
                );
              },
            }),
          }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [terminalRecord]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(() => snapshot.children(root)).not.toThrow();
    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('ready');
    expect(valueGetterCalls).toBe(0);
    expect(snapshot.drainDiagnostics()).toEqual([]);
  });

  it('consumer children의 unknown segment kind는 invalid result로 opaque 전이한다', () => {
    const unknownSegment = {
      id: 'unknown-segment',
      [compiledAdapterSymbol]: {
        id: 'unknown-segment',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'unknown-segment',
            typeLabel: 'UnknownSegment',
            summary: 'unknown-segment',
          }),
          children: () => [
            {
              segment: {
                kind: 'mystery',
                label: 'mystery',
              },
              value: 1,
            },
          ],
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [unknownSegment]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'unknown-segment',
      phase: 'children',
      code: 'INVALID_RESULT',
    });
  });

  it('consumer children의 child-field getter throw도 opaque로 격리된다', () => {
    const brokenChild = {
      id: 'broken-child-getter',
      [compiledAdapterSymbol]: {
        id: 'broken-child-getter',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'broken-child-getter',
            typeLabel: 'BrokenChildGetter',
            summary: 'broken',
          }),
          children: () => [
            new Proxy(
              {},
              {
                get(_target, property) {
                  if (property === 'segment') {
                    throw new Error('segment boom');
                  }
                  return undefined;
                },
              },
            ),
          ],
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;

    const snapshot = createValueSnapshot({ value: 1 }, [brokenChild]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(() => snapshot.children(root)).not.toThrow();
    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expect(snapshot.drainDiagnostics()[0]).toMatchObject({
      adapterId: 'broken-child-getter',
      phase: 'children',
      code: 'ADAPTER_THROW',
    });
  });

  it('진단은 drain 이후에도 중복 재기록되지 않고 callback throw는 console.error로 격리된다', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const brokenChildren = valueAdapter('callback-broken')
      .when(
        (value): value is { value: number } =>
          value !== null && typeof value === 'object' && 'value' in value,
      )
      .collection(
        () => ({
          kind: 'callback-broken',
          typeLabel: 'CallbackBroken',
          summary: 'broken',
        }),
        () => {
          throw new Error('children failed');
        },
      )
      .build();
    const snapshot = createValueSnapshot({ value: 1 }, [brokenChildren], () => {
      throw new Error('callback boom');
    });
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.drainDiagnostics()).toHaveLength(1);
    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.drainDiagnostics()).toEqual([]);
    expect(consoleError).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('루트 consumer collection failure도 collection shape를 유지한다', () => {
    const brokenChildren = valueAdapter('root-collection-failure')
      .when(
        (value): value is { value: number } =>
          value !== null && typeof value === 'object' && 'value' in value,
      )
      .collection(
        () => ({
          kind: 'RootCollectionFailure',
          typeLabel: 'RootCollectionFailure',
          summary: 'broken',
        }),
        () => {
          throw new Error('children failed');
        },
      )
      .build();
    const snapshot = createValueSnapshot({ value: 1 }, [brokenChildren]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('opaque');
    expectSemanticShape(root.presentation, 'collection');
  });

  it('중첩 consumer collection failure도 collection shape를 유지한다', () => {
    const branchAdapter = valueAdapter('nested-collection-failure')
      .when(
        (value): value is { explode: boolean } =>
          value !== null && typeof value === 'object' && 'explode' in value,
      )
      .collection(
        () => ({
          kind: 'NestedCollectionFailure',
          typeLabel: 'NestedCollectionFailure',
          summary: 'branch',
        }),
        (value) => {
          if (value.explode) {
            throw new Error('boom');
          }
          return [];
        },
      )
      .build();
    const snapshot = createValueSnapshot({ nested: { explode: true } }, [branchAdapter]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const nested = snapshot.children(root)[0]?.node;

    expect(snapshot.children(nested!)).toEqual([]);
    expect(nested?.presentation.status).toBe('opaque');
    expectSemanticShape(nested?.presentation ?? { status: 'reference' }, 'collection');
  });

  it('recognized built-in invalid object도 collection shape를 유지한다', () => {
    const value = new Proxy(
      { visible: 1 },
      {
        getOwnPropertyDescriptor() {
          throw new Error('descriptor trap failed');
        },
      },
    );
    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root)).toEqual([]);
    expect(root.presentation.status).toBe('invalid');
    expectSemanticShape(root.presentation, 'collection');
  });

  it('배열 length trap 실패도 invalid collection으로 격리된다', () => {
    const target: unknown[] = [];
    const value = new Proxy(target, {
      get(currentTarget, property, receiver) {
        if (property === 'length') {
          throw new Error('length boom');
        }
        return Reflect.get(currentTarget, property, receiver);
      },
    });
    const snapshot = createValueSnapshot(value);

    expect(() => snapshot.resolve(snapshot.rootValue, [], null)).not.toThrow();
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const diagnostics = snapshot.drainDiagnostics();

    expect(root.presentation.status).toBe('invalid');
    expectSemanticShape(root.presentation, 'collection');
    expect(root.documentKind).toBe('invalid');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      adapterId: null,
      phase: 'present',
      code: 'UNREADABLE_VALUE',
    });
  });

  it('최대 길이 sparse 배열도 own numeric data index만 오름차순으로 순회한다', () => {
    const getter = vi.fn(() => 'hidden accessor');
    const target: unknown[] = [];
    target[4_294_967_294] = 'last';
    target[2] = 'second';
    target[0] = 'first';
    Object.defineProperty(target, '4', {
      configurable: true,
      enumerable: true,
      get: getter,
    });
    Object.defineProperty(target, '3', {
      configurable: true,
      enumerable: false,
      value: 'hidden data',
    });
    let descriptorCalls = 0;
    const value = new Proxy(target, {
      ownKeys() {
        return ['4294967294', '4', '3', '2', '0', 'length'];
      },
      getOwnPropertyDescriptor(currentTarget, property) {
        descriptorCalls += 1;
        if (descriptorCalls > 5) {
          throw new Error('array traversal must be bounded by own keys');
        }
        return Reflect.getOwnPropertyDescriptor(currentTarget, property);
      },
    });
    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = snapshot.children(root);

    expect(children.map((child) => child.segment)).toMatchObject([
      { kind: 'index', index: 0 },
      { kind: 'index', index: 2 },
      { kind: 'index', index: 4_294_967_294 },
    ]);
    expect(children.map((child) => child.node.value)).toEqual(['first', 'second', 'last']);
    expect(descriptorCalls).toBe(5);
    expect(getter).not.toHaveBeenCalled();
    expect(root.presentation.status).toBe('ready');
  });

  it('sparse consumer adapter 배열을 traversal 전에 거부한다', () => {
    const redaction = valueAdapter('dense-redaction')
      .when((value): value is string => typeof value === 'string')
      .opaque(() => ({
        kind: 'secret',
        typeLabel: 'Secret',
        summary: 'hidden',
      }))
      .hideRawSelection()
      .build();
    const adapters = new Array<ValueAdapter>(2);
    adapters[1] = redaction;

    expect(() => createValueSnapshot('secret', adapters)).toThrow(/dense data properties/);
  });

  it('consumer adapter 배열의 덮어쓴 map을 호출하지 않고 own index를 복사한다', () => {
    const redaction = valueAdapter('overridden-map-redaction')
      .when((value): value is string => typeof value === 'string')
      .opaque(() => ({
        kind: 'secret',
        typeLabel: 'Secret',
        summary: 'hidden',
      }))
      .hideRawSelection()
      .build();
    const adapters = [redaction];
    const overriddenMap = vi.fn(() => []);
    Object.defineProperty(adapters, 'map', { value: overriddenMap });

    const node = createValueSnapshot('secret', adapters).resolvePath([]);

    expect(overriddenMap).not.toHaveBeenCalled();
    expect(node).toMatchObject({ adapterId: 'overridden-map-redaction' });
  });

  it('consumer adapter 배열의 accessor index를 실행하지 않고 거부한다', () => {
    const getter = vi.fn();
    const adapters: ValueAdapter[] = [];
    Object.defineProperty(adapters, '0', {
      configurable: true,
      enumerable: true,
      get: getter,
    });

    expect(() => createValueSnapshot('secret', adapters)).toThrow(/dense data properties/);
    expect(getter).not.toHaveBeenCalled();
  });

  it('배열이 아닌 consumer adapter 목록을 traversal 전에 거부한다', () => {
    const malformed = {
      0: 'not-an-adapter',
      length: 1,
    } as unknown as readonly ValueAdapter[];

    expect(() => createValueSnapshot('secret', malformed)).toThrow(/must be an array/);
  });

  it.each([
    ['truthy number', 1],
    ['falsy number', 0],
    ['truthy string', 'yes'],
    ['falsy string', ''],
    ['null', null],
    ['undefined', undefined],
  ])('match의 non-boolean %s 결과를 INVALID_RESULT로 fail closed한다', (_label, result) => {
    const invalidMatch = {
      id: 'invalid-match-result',
      [compiledAdapterSymbol]: {
        id: 'invalid-match-result',
        match: () => result,
        shape: {
          kind: 'opaque',
          present: () => ({
            kind: 'never',
            typeLabel: 'Never',
            summary: 'secret',
          }),
        },
        exposeRaw: false,
      },
    } as unknown as ValueAdapter;
    const snapshot = createValueSnapshot('raw secret', [invalidMatch]);
    const node = snapshot.resolvePath([]);

    expect(node).toMatchObject({
      adapterId: 'invalid-match-result',
      documentKind: 'opaque',
      presentation: { status: 'opaque', summary: 'Unavailable' },
    });
    expect(node?.compiledAdapter?.exposeRaw).toBe(false);
    expect(snapshot.drainDiagnostics()).toEqual([
      expect.objectContaining({
        adapterId: 'invalid-match-result',
        phase: 'match',
        code: 'INVALID_RESULT',
      }),
    ]);
  });

  it('hideRawSelection match failure 뒤에도 선택된 adapter 정책을 유지한다', () => {
    const adapter = valueAdapter('hidden-match-failure')
      .when((value): value is string => {
        if (typeof value === 'string') {
          throw new Error('match failed');
        }
        return false;
      })
      .opaque(() => ({
        kind: 'secret',
        typeLabel: 'Secret',
        summary: 'hidden',
      }))
      .hideRawSelection()
      .build();

    const node = createValueSnapshot('raw secret', [adapter]).resolvePath([]);

    expect(node).toMatchObject({
      adapterId: 'hidden-match-failure',
      documentKind: 'opaque',
    });
    expect(node?.compiledAdapter?.exposeRaw).toBe(false);
  });

  it('hideRawSelection present failure 뒤에도 선택된 adapter 정책을 유지한다', () => {
    const adapter = valueAdapter('hidden-present-failure')
      .when((value): value is string => typeof value === 'string')
      .opaque(() => {
        throw new Error('present failed');
      })
      .hideRawSelection()
      .build();

    const node = createValueSnapshot('raw secret', [adapter]).resolvePath([]);

    expect(node).toMatchObject({
      adapterId: 'hidden-present-failure',
      documentKind: 'opaque',
    });
    expect(node?.compiledAdapter?.exposeRaw).toBe(false);
  });

  it('hideRawSelection children failure 뒤에도 선택된 adapter 정책을 유지한다', () => {
    const adapter = valueAdapter('hidden-children-failure')
      .when((value): value is object => value !== null && typeof value === 'object')
      .collection(
        () => ({ kind: 'secret', typeLabel: 'Secret', summary: 'hidden' }),
        () => {
          throw new Error('children failed');
        },
      )
      .hideRawSelection()
      .build();
    const snapshot = createValueSnapshot({ secret: 'raw' }, [adapter]);
    const node = snapshot.resolvePath([])!;

    expect(snapshot.children(node)).toEqual([]);
    expect(node).toMatchObject({
      adapterId: 'hidden-children-failure',
      documentKind: 'opaque',
    });
    expect(node.compiledAdapter?.exposeRaw).toBe(false);
  });

  it('hideRawSelection collection의 순환 재진입 occurrence를 Opaque로 fail-closed한다', () => {
    const diagnostics: unknown[] = [];
    const redacted = valueAdapter('redacted-cycle')
      .when(
        (value): value is Record<string, unknown> =>
          value !== null && typeof value === 'object' && 'token' in value,
      )
      .collection(
        () => ({ kind: 'secret-bag', typeLabel: 'SecretBag', summary: 'xxxx' }),
        (value, child) => [child.property('self', value)],
      )
      .hideRawSelection()
      .build();
    const value: Record<string, unknown> = { token: 'raw-secret' };
    value.self = value;
    const snapshot = createValueSnapshot(value, [redacted], (diagnostic) =>
      diagnostics.push(diagnostic),
    );

    const root = snapshot.resolvePath([])!;
    const [self] = snapshot.children(root);

    expect(root.documentKind).toBe('collection');
    expect(self!.node).toMatchObject({
      adapterId: 'redacted-cycle',
      documentKind: 'opaque',
    });
    expect(self!.node.compiledAdapter?.exposeRaw).toBe(false);
    expect(snapshot.children(self!.node)).toEqual([]);
    expect(diagnostics).toMatchObject([
      { adapterId: 'redacted-cycle', phase: 'children', code: 'INVALID_RESULT' },
    ]);
  });

  it('hideRawSelection 값의 형제 중복은 참조나 실패 없이 각각 redaction으로 표현한다', () => {
    const diagnostics: unknown[] = [];
    const redacted = valueAdapter('redacted-shared')
      .when(
        (value): value is Record<string, unknown> =>
          value !== null && typeof value === 'object' && 'token' in value,
      )
      .collection(
        () => ({ kind: 'secret-bag', typeLabel: 'SecretBag', summary: 'xxxx' }),
        () => [],
      )
      .hideRawSelection()
      .build();
    const secret = { token: 's' };
    const snapshot = createValueSnapshot({ a: secret, b: secret }, [redacted], (diagnostic) =>
      diagnostics.push(diagnostic),
    );

    const root = snapshot.resolvePath([])!;
    const [a, b] = snapshot.children(root);

    expect(a!.node).toMatchObject({ documentKind: 'collection', adapterId: 'redacted-shared' });
    expect(b!.node).toMatchObject({ documentKind: 'collection', adapterId: 'redacted-shared' });
    expect(a!.node.presentation).toMatchObject({ summary: 'xxxx' });
    expect(b!.node.presentation).toMatchObject({ summary: 'xxxx' });
    expect(diagnostics).toEqual([]);
  });

  it('Map entry segment id는 방문 순서와 무관하게 owner별로 결정적이다', () => {
    const makeRoot = () => ({
      a: new Map([['k', 1]]),
      b: new Map([['k', 2]]),
    });

    const firstSnapshot = createValueSnapshot(makeRoot());
    const firstChildren = firstSnapshot.children(firstSnapshot.resolvePath([])!);
    const firstB = firstChildren.find((child) => child.segment.label === 'b')!.node;
    const firstA = firstChildren.find((child) => child.segment.label === 'a')!.node;
    const firstBEntry = firstSnapshot.children(firstB)[0]!.segment;
    const firstAEntry = firstSnapshot.children(firstA)[0]!.segment;

    const secondSnapshot = createValueSnapshot(makeRoot());
    const secondChildren = secondSnapshot.children(secondSnapshot.resolvePath([])!);
    const secondA = secondChildren.find((child) => child.segment.label === 'a')!.node;
    const secondB = secondChildren.find((child) => child.segment.label === 'b')!.node;
    const secondAEntry = secondSnapshot.children(secondA)[0]!.segment;
    const secondBEntry = secondSnapshot.children(secondB)[0]!.segment;

    expect(secondAEntry).toEqual(firstAEntry);
    expect(secondBEntry).toEqual(firstBEntry);
  });

  it('symbol segment id는 방문 순서와 무관하게 owner별로 결정적이다', () => {
    const firstSymbol = Symbol('x');
    const secondSymbol = Symbol('y');
    const makeRoot = () => ({
      a: { [firstSymbol]: 1 },
      b: { [secondSymbol]: 2 },
    });

    const firstSnapshot = createValueSnapshot(makeRoot());
    const firstChildren = firstSnapshot.children(firstSnapshot.resolvePath([])!);
    const firstB = firstChildren.find((child) => child.segment.label === 'b')!.node;
    const firstA = firstChildren.find((child) => child.segment.label === 'a')!.node;
    const firstBSymbol = firstSnapshot.children(firstB)[0]!.segment;
    const firstASymbol = firstSnapshot.children(firstA)[0]!.segment;

    const secondSnapshot = createValueSnapshot(makeRoot());
    const secondChildren = secondSnapshot.children(secondSnapshot.resolvePath([])!);
    const secondA = secondChildren.find((child) => child.segment.label === 'a')!.node;
    const secondB = secondChildren.find((child) => child.segment.label === 'b')!.node;
    const secondASymbol = secondSnapshot.children(secondA)[0]!.segment;
    const secondBSymbol = secondSnapshot.children(secondB)[0]!.segment;

    expect(secondASymbol).toEqual(firstASymbol);
    expect(secondBSymbol).toEqual(firstBSymbol);
  });

  it('object accessor를 실행하지 않는다', () => {
    const getter = vi.fn(() => 1);
    const value = Object.defineProperty({}, 'secret', {
      enumerable: true,
      get: getter,
    });
    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const children = drainChildAccess(snapshot.childAccess(root, { sortKeys: false }));

    expect(children.map(({ segment }) => segment.label)).not.toContain('secret');
    expect(getter).not.toHaveBeenCalled();
  });

  it('consumer Iterable 실패를 두 API 사이에서 한 번만 진단한다', () => {
    const invalidNext = {
      id: 'invalid-next',
      [compiledAdapterSymbol]: {
        id: 'invalid-next',
        match: (value: unknown) => value !== null && typeof value === 'object',
        shape: {
          kind: 'collection',
          present: () => ({
            kind: 'invalid-next',
            typeLabel: 'InvalidNext',
            summary: 'invalid',
          }),
          children: () => ({ [Symbol.iterator]: () => ({ next: 1 }) }),
        },
        exposeRaw: true,
      },
    } as unknown as ValueAdapter;
    const snapshot = createValueSnapshot({ value: 1 }, [invalidNext]);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(drainChildAccess(snapshot.childAccess(root, { sortKeys: false }))).toEqual([]);
    expect(snapshot.children(root)).toEqual([]);
    expect(snapshot.drainDiagnostics()).toEqual([
      expect.objectContaining({ phase: 'children', code: 'INVALID_RESULT' }),
    ]);
  });

  it('speculative canonical ownership을 rollback한다', () => {
    const shared = { value: 1 };
    const snapshot = createValueSnapshot({ first: shared, second: shared });
    const firstPath = [{ kind: 'property' as const, key: 'first', label: 'first' }];
    const secondPath = [{ kind: 'property' as const, key: 'second', label: 'second' }];

    const exploration = snapshot.speculativelyExplore(() =>
      snapshot.resolve(shared, firstPath, 'collection'),
    );
    exploration.rollback();

    expect(snapshot.resolve(shared, secondPath, 'collection').presentation.status).toBe('ready');
    expect(snapshot.resolve(shared, firstPath, 'collection').presentation).toMatchObject({
      status: 'reference',
      target: secondPath,
    });
  });

  it('render/search snapshot은 독립적으로 순회한다', () => {
    const shared = { value: 1 };
    const value = { first: shared, second: shared };
    const renderSnapshot = createValueSnapshot(value);
    const searchSnapshot = createValueSnapshot(value);
    const firstPath = [{ kind: 'property' as const, key: 'first', label: 'first' }];

    expect(renderSnapshot.resolvePath(firstPath)?.presentation.status).toBe('ready');
    expect(searchSnapshot.resolvePath(firstPath)?.presentation.status).toBe('ready');
    expect(renderSnapshot.id).not.toBe(searchSnapshot.id);
  });

  it('detached indexed source의 지연 read를 Invalid로 닫는다', () => {
    const buffer = new ArrayBuffer(4);
    const snapshot = createValueSnapshot(buffer);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const access = snapshot.childAccess(root, { sortKeys: false });
    structuredClone(buffer, { transfer: [buffer] });

    expect(() =>
      access.request({ type: 'range', start: 0, count: 1 }, { maxSteps: 1 }),
    ).not.toThrow();
    expect(snapshot.resolve(snapshot.rootValue, [], null).documentKind).toBe('invalid');
    expect(snapshot.drainDiagnostics()).toEqual([
      expect.objectContaining({ phase: 'children', code: 'UNREADABLE_VALUE' }),
    ]);
  });

  it('rollback 뒤 continuation은 canonical ownership을 남기지 않는다', () => {
    const shared = { value: 1 };
    const snapshot = createValueSnapshot(new Map([['shared', shared]]));
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const exploration = snapshot.speculativelyExplore(() =>
      snapshot
        .childAccess(root, { sortKeys: false })
        .request({ type: 'range', start: 0, count: 1 }, { maxSteps: 0 }),
    );

    expect(exploration.result.status).toBe('pending');
    if (exploration.result.status !== 'pending') {
      throw new Error('speculative Map access가 continuation을 반환해야 한다.');
    }
    exploration.result.continuation.continue({ maxSteps: 1 });
    exploration.rollback();

    expect(
      snapshot.resolve(
        shared,
        [{ kind: 'property', key: 'outside', label: 'outside' }],
        'collection',
      ).presentation.status,
    ).toBe('ready');
  });

  it('speculative reader 생성 실패도 rollback한다', () => {
    const buffer = new ArrayBuffer(4);
    const snapshot = createValueSnapshot(buffer);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    structuredClone(buffer, { transfer: [buffer] });

    const exploration = snapshot.speculativelyExplore(() =>
      snapshot.childAccess(root, { sortKeys: false }),
    );
    exploration.rollback();

    expect(snapshot.resolve(snapshot.rootValue, [], null).documentKind).toBe('collection');
  });

  it('speculative indexed read 실패도 rollback한다', () => {
    const buffer = new ArrayBuffer(4);
    const snapshot = createValueSnapshot(buffer);
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const exploration = snapshot.speculativelyExplore(() =>
      snapshot.childAccess(root, { sortKeys: false }),
    );
    structuredClone(buffer, { transfer: [buffer] });

    expect(() =>
      exploration.result.request({ type: 'range', start: 0, count: 1 }, { maxSteps: 1 }),
    ).not.toThrow();
    exploration.rollback();

    expect(snapshot.resolve(snapshot.rootValue, [], null).documentKind).toBe('collection');
  });
});
