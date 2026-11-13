// @ts-expect-error -- Vitest runs on Node, while this browser package excludes Node ambient types.
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { EditCodec } from '../src/valueAdapters/types.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';

function scalarCodec<T>(value: T): EditCodec<T> {
  const node = createValueSnapshot(value, []).resolve(value, [], null);
  if (
    node.compiledAdapter?.shape.kind !== 'scalar' ||
    node.compiledAdapter.shape.edit === undefined
  ) {
    throw new Error('expected a scalar edit codec');
  }
  return node.compiledAdapter.shape.edit as EditCodec<T>;
}

describe('내장 값 adapter', () => {
  it('legacy parse/stringify switch를 각 built-in scalar codec의 lossless format/parse로 대체한다', () => {
    expect(createValueSnapshot(undefined).resolve(undefined, [], null).presentation.summary).toBe(
      'undefined',
    );
    expect(createValueSnapshot(NaN).resolve(NaN, [], null).presentation.summary).toBe('NaN');

    const cases = [
      [true, 'true'],
      [null, 'null'],
      [42, '42'],
      [3.14, '3.14'],
      [42n, '42n'],
    ] as const;

    for (const [value, text] of cases) {
      const codec = scalarCodec(value);
      expect(codec.format(value)).toBe(text);
      expect(codec.parse(text)).toMatchObject({ ok: true, value });
    }
  });

  it.each([
    [null, 'null', 'null'],
    [42, 'number', '42'],
    [42n, 'bigint', '42n'],
    [undefined, 'undefined', 'undefined'],
    [NaN, 'nan', 'NaN'],
    [Infinity, 'infinity', 'Infinity'],
    [/ab+/gi, 'regexp', '/ab+/gi'],
    [new Date('2026-08-28T00:00:00.000Z'), 'date', '2026-08-28T00:00:00.000Z'],
    [new URL('https://example.com/a'), 'url', 'https://example.com/a'],
  ])('%s를 결정적인 %s presentation으로 만든다', (value, kind, summary) => {
    const node = createValueSnapshot(value, []).resolve(value, [], null);

    expect(node.presentation).toMatchObject({ status: 'ready', kind, summary });
  });

  it('Function과 Error의 민감한 detail은 summary에 포함하지 않는다', () => {
    const fn = createValueSnapshot(function secret(a: string) {
      return a;
    }, []).resolve(
      function secret(a: string) {
        return a;
      },
      [],
      null,
    );

    expect(fn.presentation.summary).not.toContain('return a');

    const error = createValueSnapshot(new Error('bad'), []).resolve(new Error('bad'), [], null);

    expect(error.presentation.summary).toBe('Error: bad');
    expect(error.presentation.summary).not.toContain('at ');
  });

  it('Invalid Date를 유효하지 않은 값으로 격리한다', () => {
    const value = new Date(Number.NaN);

    expect(createValueSnapshot(value, []).resolve(value, [], null).presentation.status).toBe(
      'invalid',
    );
  });

  it('Date, RegExp, URL own override를 presentation과 edit format에 사용하지 않는다', () => {
    const date = new Date('2026-08-28T00:00:00.000Z');
    Object.defineProperty(date, 'toISOString', { value: () => 'tampered date' });
    const regexp = /actual/g;
    Object.defineProperty(regexp, 'toString', { value: () => 'tampered regexp' });
    Object.defineProperty(regexp, 'global', { value: false });
    const url = new URL('https://example.com/a');
    Object.defineProperty(url, 'toString', { value: () => 'tampered url' });

    expect(createValueSnapshot(date, []).resolve(date, [], null).presentation.summary).toBe(
      '2026-08-28T00:00:00.000Z',
    );
    expect(scalarCodec(date).format(date)).toBe('2026-08-28T00:00:00.000Z');
    expect(createValueSnapshot(regexp, []).resolve(regexp, [], null).presentation.summary).toBe(
      '/actual/g',
    );
    expect(scalarCodec(regexp).format(regexp)).toBe('/actual/g');
    expect(createValueSnapshot(url, []).resolve(url, [], null).presentation.summary).toBe(
      'https://example.com/a',
    );
  });

  it('RegExp codec은 유효한 값을 round-trip하고 잘못된 source 또는 flags를 거부한다', () => {
    const codec = scalarCodec(/a\/b/gi);
    const parsed = codec.parse('/a\\/b/gi');

    expect(codec.format(/a\/b/gi)).toBe('/a\\/b/gi');
    expect(parsed).toMatchObject({ ok: true });
    if (parsed.ok) {
      expect(parsed.value.source).toBe('a\\/b');
      expect(parsed.value.flags).toBe('gi');
    }
    for (const input of ['/[//g', '/actual/gg', '/actual/q']) {
      expect(codec.parse(input)).toMatchObject({ ok: false });
    }
  });

  it('finite number codec은 -0을 lossless하게 round-trip한다', () => {
    const codec = scalarCodec(-0);
    const parsed = codec.parse(codec.format(-0));

    expect(codec.format(-0)).toBe('-0');
    expect(parsed).toMatchObject({ ok: true });
    if (parsed.ok) {
      expect(Object.is(parsed.value, -0)).toBe(true);
    }
  });

  it.each([
    [Promise.resolve('later'), 'Promise'],
    [new WeakMap(), 'WeakMap'],
    [new WeakSet(), 'WeakSet'],
    [
      new (class DomLike {
        readonly nodeType = 1;
        readonly nodeName = 'DIV';
      })(),
      'DOM-like value',
    ],
    [new (class CustomValue {})(), 'custom class'],
  ])('%s는 %s일 때 terminal opaque fallback으로 남는다', (value) => {
    const node = createValueSnapshot(value, []).resolve(value, [], null);

    expect(node.presentation).toMatchObject({ status: 'opaque', kind: 'opaque' });
    expect(node.adapterId).toBeNull();
  });

  it('Map 객체 key label과 entry identity를 분리하고 Set 값도 entry로 노출한다', () => {
    const key = { id: 1 };
    const mapSnapshot = createValueSnapshot(new Map([[key, 'value']]), []);
    const [mapEntry] = mapSnapshot.children(mapSnapshot.resolve(mapSnapshot.rootValue, [], null));
    const setSnapshot = createValueSnapshot(new Set(['value']), []);
    const [setEntry] = setSnapshot.children(setSnapshot.resolve(setSnapshot.rootValue, [], null));

    expect(mapEntry?.path[0]).toMatchObject({
      kind: 'entry',
      adapterId: 'inspecta.map',
      label: '[object]',
    });
    expect(typeof (mapEntry!.path[0] as { id: string }).id).toBe('string');
    expect(mapEntry?.node.presentation).toMatchObject({
      status: 'ready',
      summary: 'value',
    });
    expect(setEntry?.path[0]).toMatchObject({
      kind: 'entry',
      adapterId: 'inspecta.set',
      label: 'value',
    });
  });

  it('Map과 Set의 instance iterator override를 실행하지 않는다', () => {
    const mapIterator = vi.fn(() => {
      throw new Error('map iterator must not run');
    });
    const setIterator = vi.fn(() => {
      throw new Error('set iterator must not run');
    });
    const map = new Map([['safe', 1]]);
    const set = new Set([2]);
    Object.defineProperty(map, Symbol.iterator, { value: mapIterator });
    Object.defineProperty(set, Symbol.iterator, { value: setIterator });

    const mapSnapshot = createValueSnapshot(map);
    const setSnapshot = createValueSnapshot(set);

    expect(
      mapSnapshot.children(mapSnapshot.resolve(mapSnapshot.rootValue, [], null))[0]?.node.value,
    ).toBe(1);
    expect(
      setSnapshot.children(setSnapshot.resolve(setSnapshot.rootValue, [], null))[0]?.node.value,
    ).toBe(2);
    expect(mapIterator).not.toHaveBeenCalled();
    expect(setIterator).not.toHaveBeenCalled();
  });

  it.each([
    [new ArrayBuffer(3), [0, 0, 0], 'inspecta.array-buffer'],
    [new DataView(Uint8Array.from([1, 2, 3]).buffer, 1, 2), [2, 3], 'inspecta.data-view'],
    [Uint16Array.from([257, 514]), [257, 514], 'inspecta.typed-array'],
  ])('%s의 numeric children을 안전하게 노출한다', (value, expected, adapterId) => {
    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(snapshot.children(root).map((child) => child.node.value)).toEqual(expected);
    expect(root.adapterId).toBe(adapterId);
    expect(root.presentation).toMatchObject({ status: 'ready', shape: 'collection' });
  });

  it.each(['array-buffer', 'data-view', 'typed-array'] as const)(
    'detached %s는 Invalid Value로 닫는다',
    (kind) => {
      const buffer = new ArrayBuffer(4);
      const value =
        kind === 'array-buffer'
          ? buffer
          : kind === 'data-view'
            ? new DataView(buffer)
            : new Uint8Array(buffer);
      structuredClone(buffer, { transfer: [buffer] });
      const snapshot = createValueSnapshot(value);

      expect(() => snapshot.resolve(snapshot.rootValue, [], null)).not.toThrow();
      expect(snapshot.resolve(snapshot.rootValue, [], null).presentation.status).toBe('invalid');
      expect(snapshot.drainDiagnostics()[0]).toMatchObject({
        adapterId: null,
        phase: 'present',
        code: 'UNREADABLE_VALUE',
      });
    },
  );

  it.each(
    (() => {
      const values = runInNewContext(`
        const dataViewBuffer = new ArrayBuffer(3);
        new Uint8Array(dataViewBuffer).set([1, 2, 3]);
        ({
          map: new Map([["key", 1]]),
          set: new Set([2]),
          arrayBuffer: new ArrayBuffer(2),
          dataView: new DataView(dataViewBuffer, 1, 2),
          typedArray: new Uint16Array([257, 514]),
        });
      `) as Record<string, unknown>;
      return [
        ['Map', values.map, 'inspecta.map', [1]],
        ['Set', values.set, 'inspecta.set', [2]],
        ['ArrayBuffer', values.arrayBuffer, 'inspecta.array-buffer', [0, 0]],
        ['DataView', values.dataView, 'inspecta.data-view', [2, 3]],
        ['typed array', values.typedArray, 'inspecta.typed-array', [257, 514]],
      ] as const;
    })(),
  )('cross-realm %s도 고정 collection adapter로 순회한다', (_label, value, adapterId, expected) => {
    const snapshot = createValueSnapshot(value);
    const root = snapshot.resolve(snapshot.rootValue, [], null);

    expect(root.adapterId).toBe(adapterId);
    expect(root.presentation.status).toBe('ready');
    expect(snapshot.children(root).map((child) => child.node.value)).toEqual(expected);
  });

  it.each([
    ['Array', [1, 2]],
    ['Uint8Array', new Uint8Array([1, 2])],
    ['ArrayBuffer', new Uint8Array([1, 2]).buffer],
    ['DataView', new DataView(new Uint8Array([1, 2]).buffer)],
  ])('%s는 대괄호 delimiters를 제공한다', (_label, value) => {
    const node = createValueSnapshot(value).resolve(value, [], null);

    expect(node.delimiters).toEqual(['[', ']']);
  });

  it('plain object의 summary는 property 개수를 표시한다', () => {
    const empty = createValueSnapshot({}).resolve({}, [], null);
    expect(empty.presentation).toMatchObject({ summary: '0' });

    const two = { a: 1, b: 2 };
    expect(createValueSnapshot(two).resolve(two, [], null).presentation).toMatchObject({
      summary: '2',
    });

    const one = { only: 1 };
    expect(createValueSnapshot(one).resolve(one, [], null).presentation).toMatchObject({
      summary: '1',
    });
  });

  it('plain object의 property 개수는 accessor 호출 없이 child 기준과 일치한다', () => {
    const getter = vi.fn(() => 'secret');
    const symbolKey = Symbol('sym');
    const value = Object.defineProperties(
      { plain: 1, [symbolKey]: 2 },
      {
        accessor: { enumerable: true, get: getter },
        hidden: { enumerable: false, value: 3 },
      },
    );
    const snapshot = createValueSnapshot(value);
    const node = snapshot.resolve(value, [], null);

    // child로 표시되는 own enumerable data property(문자열+심볼)만 센다.
    expect(node.presentation).toMatchObject({ summary: '2' });
    expect(snapshot.children(node)).toHaveLength(2);
    expect(getter).not.toHaveBeenCalled();
  });
});
