import { expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import Inspecta from '../src/index.js';
import JsonViewer from '../src/components/JsonViewer.js';
import DocumentNode from '../src/components/DocumentNode.js';
import { NodeAttributesProvider } from '../src/context/nodeAttributes.js';
import { createTreeInteractionModel } from '../src/interaction/treeInteractionModel.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';
import { valueAdapter } from '../src/valueAdapters/builder.js';
import type { ResolvedNode, ValueSnapshot } from '../src/valueAdapters/internalTypes.js';
import type { ValueAdapter } from '../src/valueAdapters/types.js';

class Money {
  constructor(readonly amount: bigint) {}
}

const money = new Money(1200n);
const moneyAdapter = valueAdapter('money')
  .forClass(Money)
  .scalar((value) => ({
    kind: 'money',
    typeLabel: 'Money',
    summary: `${value.amount} KRW`,
  }))
  .renderer(() => <strong>custom money value</strong>)
  .build();

it.each([
  ['hello', 'hello'],
  [42, '42'],
  [true, 'true'],
  [null, 'null'],
])('scalar root %s를 오류 객체로 바꾸지 않고 렌더링한다', (value, text) => {
  const { container } = render(<Inspecta value={value} />);

  expect(container.textContent).toContain(text);
  expect(container.textContent).not.toContain('src property must be');
});

it('Map, Set, BigInt와 순환 참조를 같은 tree에서 렌더링한다', () => {
  const root: Record<string, unknown> = {
    map: new Map([['a', 1]]),
    set: new Set([2]),
    count: 3n,
  };
  root.self = root;

  const screen = render(<Inspecta value={root} />);

  expect(screen.getByText('3n')).toBeInTheDocument();
  expect(
    screen.getAllByText('1').some((element) => element.classList.contains('document-value-number')),
  ).toBe(true);
  expect(
    screen.getAllByText('2').some((element) => element.classList.contains('document-value-number')),
  ).toBe(true);
  expect(screen.getByText(/Circular/)).toBeInTheDocument();
});

it('custom renderer가 outer treeitem을 교체하지 못한다', () => {
  const { getByRole } = render(<Inspecta value={money} adapters={[moneyAdapter]} />);

  expect(getByRole('treeitem', { name: /Money/ })).toBeInTheDocument();
});

it('renderer 함수와 반환 component 오류를 occurrence-local opaque diagnostic으로 격리한다', async () => {
  const directFailure = valueAdapter('direct-render-failure')
    .when((value): value is { readonly direct: true } => value === directValue)
    .scalar(() => ({
      kind: 'direct',
      typeLabel: 'Direct',
      summary: 'direct summary',
    }))
    .renderer(() => {
      throw new Error('direct renderer failure');
    })
    .build();
  function ThrowingRenderer(): never {
    throw new Error('component renderer failure');
  }
  const componentFailure = valueAdapter('component-render-failure')
    .when((value): value is { readonly component: true } => value === componentValue)
    .scalar(() => ({
      kind: 'component',
      typeLabel: 'Component',
      summary: 'component summary',
    }))
    .renderer(() => <ThrowingRenderer />)
    .build();
  const directValue = { direct: true } as const;
  const componentValue = { component: true } as const;
  const onAdapterDiagnostic = vi.fn();
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  const screen = render(
    <Inspecta
      value={{ direct: directValue, component: componentValue }}
      adapters={[directFailure, componentFailure]}
      onAdapterDiagnostic={onAdapterDiagnostic}
    />,
  );

  await waitFor(() => expect(onAdapterDiagnostic).toHaveBeenCalledTimes(2));
  expect(onAdapterDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({ phase: 'render', code: 'ADAPTER_THROW' }),
  );
  expect(screen.getAllByText('Unavailable')).toHaveLength(2);
  expect(screen.getAllByRole('treeitem', { name: /Opaque/ })).toHaveLength(2);
  errorSpy.mockRestore();
});

it('diagnostic callback 하나가 throw해도 나머지 diagnostic delivery를 계속한다', async () => {
  const value = { first: 1, second: 2 };
  const adapter = valueAdapter('two-render-failures')
    .when((candidate): candidate is number => typeof candidate === 'number')
    .scalar(() => ({
      kind: 'number',
      typeLabel: 'Number',
      summary: 'number summary',
    }))
    .renderer(() => {
      throw new Error('render failure');
    })
    .build();
  const received: string[] = [];
  const callback = vi.fn(() => {
    received.push('delivered');
    if (received.length === 1) {
      throw new Error('diagnostic callback failure');
    }
  });
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  render(<Inspecta value={value} adapters={[adapter]} onAdapterDiagnostic={callback} />);

  await waitFor(() => expect(callback).toHaveBeenCalledTimes(2));
  expect(received).toEqual(['delivered', 'delivered']);
  expect(errorSpy).toHaveBeenCalledWith(expect.any(Error));
  errorSpy.mockRestore();
});

it('collection renderer output과 null 결과를 semantic value slot으로 구분한다', () => {
  const rendered = valueAdapter('collection-rendered')
    .when((value): value is { readonly rendered: true } => value === renderedValue)
    .collection(
      () => ({
        kind: 'rendered-box',
        typeLabel: 'RenderedBox',
        summary: 'rendered fallback',
      }),
      () => [],
    )
    .renderer(() => <em>collection renderer</em>)
    .build();
  const nullRendered = valueAdapter('collection-null')
    .when((value): value is { readonly nullRendered: true } => value === nullValue)
    .collection(
      () => ({
        kind: 'null-box',
        typeLabel: 'NullBox',
        summary: 'null fallback',
      }),
      () => [],
    )
    .renderer(() => null)
    .build();
  const renderedValue = { rendered: true } as const;
  const nullValue = { nullRendered: true } as const;
  const screen = render(
    <Inspecta
      value={{ rendered: renderedValue, empty: nullValue }}
      adapters={[rendered, nullRendered]}
    />,
  );

  expect(screen.getByText('collection renderer')).toBeInTheDocument();
  expect(screen.queryByText('rendered fallback')).not.toBeInTheDocument();
  expect(screen.queryByText('null fallback')).not.toBeInTheDocument();
});

it('virtual row도 custom renderer와 collection delimiter를 semantic slot에 유지한다', () => {
  const box = { box: true } as const;
  const adapter = valueAdapter('virtual-rendered-box')
    .when((value): value is typeof box => value === box)
    .collection(
      () => ({
        kind: 'virtual-box',
        typeLabel: 'VirtualBox',
        summary: 'virtual fallback',
        delimiters: ['<', '>'],
      }),
      () => [],
    )
    .renderer(() => <em>virtual collection renderer</em>)
    .build();
  const screen = render(
    <Inspecta value={box} adapters={[adapter]} virtualization={{ height: 480 }} />,
  );

  expect(screen.getByText('virtual collection renderer')).toBeInTheDocument();
  expect(screen.container.textContent).toContain('<');
  expect(screen.container.textContent).toContain('>');
  expect(screen.container.textContent).not.toContain('virtual fallback');
});

it('접힌 깊은 Reference를 활성화하면 모든 target ancestor를 펼치고 focus한다', async () => {
  const target = { value: 1 };
  const root = { branch: { nested: { target } }, reference: target };
  const snapshot = createValueSnapshot(root, []);
  const targetPath = [
    { kind: 'property' as const, key: 'branch', label: 'branch' },
    { kind: 'property' as const, key: 'nested', label: 'nested' },
    { kind: 'property' as const, key: 'target', label: 'target' },
  ];
  const referencePath = [{ kind: 'property' as const, key: 'reference', label: 'reference' }];
  snapshot.resolve(target, targetPath, 'collection');
  snapshot.resolve(target, referencePath, 'collection');
  const screen = render(
    <NodeAttributesProvider>
      <JsonViewer
        snapshot={snapshot}
        rootName="root"
        appearance={{
          theme: 'inspecta-default',
          collapsed: false,
          iconStyle: 'triangle',
          indentWidth: 4,
        }}
      />
    </NodeAttributesProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: /branch.*collapse/ }));
  expect(screen.queryByRole('treeitem', { name: /target/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Shared Reference'));

  await waitFor(() => {
    const targetItem = screen.getByRole('treeitem', { name: /target/ });
    expect(targetItem).toHaveFocus();
  });
});

it('value route shouldCollapse에 실제 root/name path를 전달하고 긴 문자열을 접는다', () => {
  const shouldCollapse = vi.fn((field: { name: string | null }) => field.name === 'nested');
  const { container } = render(
    <Inspecta
      value={{ nested: { text: 'abcdef' } }}
      name="document"
      shouldCollapse={shouldCollapse}
    />,
  );

  expect(shouldCollapse).toHaveBeenCalledWith(
    expect.objectContaining({
      name: 'nested',
      namespace: ['document', 'nested'],
    }),
  );
  expect(container.textContent).not.toContain('abcdef');

  const stringScreen = render(
    <Inspecta value={{ text: 'abcdef' }} collapseStringsAfterLength={3} />,
  );
  const value = stringScreen.container.querySelector('.document-value-string')!;
  expect(value.textContent).toContain('abc ...');
  fireEvent.click(value);
  expect(value.textContent).toContain('abcdef');
});

it('adapters-only scalar/collection 재분류는 새 collapse 기본값을 적용한다', () => {
  const boxed = { boxed: true } as const;
  const collection = (id: string) =>
    valueAdapter(id)
      .when((value): value is typeof boxed => value === boxed)
      .collection(
        () => ({ kind: id, typeLabel: 'Box', summary: 'box' }),
        () => [],
      )
      .build();
  const scalar = valueAdapter('scalar-box')
    .when((value): value is typeof boxed => value === boxed)
    .scalar(() => ({
      kind: 'scalar-box',
      typeLabel: 'Box',
      summary: 'scalar box',
    }))
    .build();
  const shouldCollapse = () => true;
  const { getByRole, rerender } = render(
    <Inspecta value={boxed} adapters={[collection('first-box')]} shouldCollapse={shouldCollapse} />,
  );

  fireEvent.click(getByRole('button', { name: /root.*expand/ }));
  expect(getByRole('treeitem', { name: /Box/ })).toHaveAttribute('aria-expanded', 'true');
  rerender(<Inspecta value={boxed} adapters={[scalar]} shouldCollapse={shouldCollapse} />);
  expect(getByRole('treeitem', { name: /Box/ })).not.toHaveAttribute('aria-expanded');
  rerender(
    <Inspecta
      value={boxed}
      adapters={[collection('second-box')]}
      shouldCollapse={shouldCollapse}
    />,
  );
  expect(getByRole('treeitem', { name: /Box/ })).toHaveAttribute('aria-expanded', 'false');
});

it('semantic tone과 kind로 기존 type-specific theme styling을 적용한다', () => {
  const { container } = render(
    <Inspecta value={{ text: 'a', count: 1, enabled: true, empty: null }} />,
  );

  for (const kind of ['string', 'number', 'boolean', 'null']) {
    expect(container.querySelector<HTMLElement>(`.document-value-${kind}`)?.style.color).not.toBe(
      '',
    );
  }
});

it('non-string kind의 string tone은 JSON quote 또는 string collapse를 적용하지 않는다', () => {
  const urlLike = { href: 'https://example.test/value' };
  const adapter = valueAdapter('url-like')
    .when((value): value is typeof urlLike => value === urlLike)
    .scalar(() => ({
      kind: 'url-like',
      typeLabel: 'URL-like',
      summary: urlLike.href,
      tone: 'string',
    }))
    .build();
  const { container } = render(
    <Inspecta value={urlLike} adapters={[adapter]} collapseStringsAfterLength={3} />,
  );

  expect(container.querySelector('.document-value-url-like')?.textContent).toBe(urlLike.href);
});

it('finite integer와 fractional number는 서로 다른 기존 theme key를 사용한다', () => {
  const { container } = render(<Inspecta value={{ integer: 1, fraction: 1.5 }} />);
  const integerColor = container.querySelector<HTMLElement>('.document-value-number')?.style.color;
  const fractionColor =
    container.querySelectorAll<HTMLElement>('.document-value-number')[1]?.style.color;

  expect(integerColor).not.toBe('');
  expect(fractionColor).not.toBe('');
  expect(fractionColor).not.toBe(integerColor);
});

it('ordinary immutable value snapshot 교체에도 Document Path의 user expansion을 보존한다', () => {
  const first = { nested: { before: 1 } };
  const second = { nested: { after: 2 } };
  const { getByRole, getByText, rerender } = render(<Inspecta value={first} collapsed={1} />);

  fireEvent.click(getByRole('button', { name: /nested.*expand/ }));
  expect(getByRole('treeitem', { name: /nested/ })).toHaveAttribute('aria-expanded', 'true');
  rerender(<Inspecta value={second} collapsed={1} />);

  expect(getByRole('treeitem', { name: /nested/ })).toHaveAttribute('aria-expanded', 'true');
  expect(getByText('2')).toBeInTheDocument();
});

it('async renderer 결과를 ASYNC_RESULT로 격리하고 hidden raw 정책을 유지한다', async () => {
  const adapter = valueAdapter('hidden-async-renderer')
    .when((value): value is string => typeof value === 'string')
    .scalar(() => ({ kind: 'secret', typeLabel: 'Secret', summary: 'hidden' }))
    .renderer((() => Promise.resolve(<span>late secret</span>)) as never)
    .hideRawSelection()
    .build();
  const onAdapterDiagnostic = vi.fn();
  const onSelect = vi.fn();
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  const screen = render(
    <Inspecta
      value="raw secret"
      adapters={[adapter]}
      onAdapterDiagnostic={onAdapterDiagnostic}
      onSelect={onSelect}
    />,
  );

  await waitFor(() =>
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'hidden-async-renderer',
        phase: 'render',
        code: 'ASYNC_RESULT',
      }),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({
      adapterId: 'hidden-async-renderer',
      presentation: expect.objectContaining({ status: 'opaque' }),
      raw: { available: false },
    }),
  );
  errorSpy.mockRestore();
});

it('onSelect가 예외를 던져도 console.error로 격리되고 tree 상호작용은 계속된다', () => {
  const onSelect = vi.fn(() => {
    throw new Error('host onSelect boom');
  });
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  const screen = render(<Inspecta value={{ a: 1 }} onSelect={onSelect} />);

  expect(() => {
    fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));
  }).not.toThrow();

  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(errorSpy).toHaveBeenCalledWith(new Error('host onSelect boom'));

  errorSpy.mockRestore();
});

const hiddenOccurrenceFailureCases: ReadonlyArray<
  readonly [label: string, value: unknown, adapter: ValueAdapter]
> = [
  [
    'match',
    'raw secret',
    valueAdapter('hidden-public-match')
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
      .build(),
  ],
  [
    'present',
    'raw secret',
    valueAdapter('hidden-public-present')
      .when((value): value is string => typeof value === 'string')
      .opaque(() => {
        throw new Error('present failed');
      })
      .hideRawSelection()
      .build(),
  ],
  [
    'children',
    { secret: 'raw' },
    valueAdapter('hidden-public-children')
      .when((value): value is object => value !== null && typeof value === 'object')
      .collection(
        () => ({ kind: 'secret', typeLabel: 'Secret', summary: 'hidden' }),
        () => {
          throw new Error('children failed');
        },
      )
      .hideRawSelection()
      .build(),
  ],
];

it.each(hiddenOccurrenceFailureCases)(
  'public %s failure 뒤 선택에서 hidden raw 정책을 유지한다',
  (_label, value, adapter) => {
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={value} adapters={[adapter]} onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: adapter.id,
        presentation: expect.objectContaining({ status: 'opaque' }),
        raw: { available: false },
      }),
    );
  },
);

it('consumer children 실패는 Opaque DOM으로 한 번만 전환하고 diagnostic을 중복하지 않는다', async () => {
  const value = { secret: 'raw' };
  const children = vi.fn(() => {
    throw new Error('children failed');
  });
  const adapter = valueAdapter('children-dom-transition')
    .when((candidate): candidate is typeof value => candidate === value)
    .collection(() => ({ kind: 'secret-box', typeLabel: 'Secret', summary: 'ready' }), children)
    .hideRawSelection()
    .build();
  const onAdapterDiagnostic = vi.fn();
  const screen = render(
    <Inspecta value={value} adapters={[adapter]} onAdapterDiagnostic={onAdapterDiagnostic} />,
  );

  await waitFor(() =>
    expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
      'document-node-opaque',
    ),
  );
  expect(children).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      adapterId: 'children-dom-transition',
      phase: 'children',
      code: 'ADAPTER_THROW',
    }),
  );
});

it('접힌 consumer collection을 펼친 뒤 children throw도 Opaque DOM으로 한 번만 전환한다', async () => {
  const value = { secret: 'raw' };
  const children = vi.fn(() => {
    throw new Error('late children failed');
  });
  const adapter = valueAdapter('late-children-dom-transition')
    .when((candidate): candidate is typeof value => candidate === value)
    .collection(() => ({ kind: 'secret-box', typeLabel: 'Secret', summary: 'ready' }), children)
    .build();
  const onAdapterDiagnostic = vi.fn();
  const screen = render(
    <Inspecta
      value={value}
      adapters={[adapter]}
      collapsed
      onAdapterDiagnostic={onAdapterDiagnostic}
    />,
  );

  expect(children).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /root Secret ready expand/ }));

  await waitFor(() =>
    expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
      'document-node-opaque',
    ),
  );
  expect(children).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      adapterId: 'late-children-dom-transition',
      phase: 'children',
      code: 'ADAPTER_THROW',
    }),
  );
});

it('접힌 consumer collection을 펼친 뒤 async children 결과도 Opaque DOM으로 전환한다', async () => {
  const value = { secret: 'raw' };
  const children = vi.fn(() => Promise.resolve([]) as never);
  const adapter = valueAdapter('late-async-children-dom-transition')
    .when((candidate): candidate is typeof value => candidate === value)
    .collection(() => ({ kind: 'secret-box', typeLabel: 'Secret', summary: 'ready' }), children)
    .build();
  const onAdapterDiagnostic = vi.fn();
  const screen = render(
    <Inspecta
      value={value}
      adapters={[adapter]}
      collapsed
      onAdapterDiagnostic={onAdapterDiagnostic}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: /root Secret ready expand/ }));

  await waitFor(() =>
    expect(screen.getByRole('treeitem', { name: 'root Opaque Unavailable' })).toHaveClass(
      'document-node-opaque',
    ),
  );
  expect(children).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
  expect(onAdapterDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      adapterId: 'late-async-children-dom-transition',
      phase: 'children',
      code: 'ASYNC_RESULT',
    }),
  );
});

it('consumer collection adapter가 선택한 Array도 shouldCollapse에 array type을 전달한다', () => {
  const value = [1, 2] as const;
  const adapter = valueAdapter('consumer-array-collapse')
    .when((candidate): candidate is typeof value => candidate === value)
    .collection(
      () => ({ kind: 'array-box', typeLabel: 'ArrayBox', summary: 'array box' }),
      () => [],
    )
    .build();
  const shouldCollapse = vi.fn((field: unknown) => {
    void field;
    return true;
  });

  render(
    <Inspecta value={value} adapters={[adapter]} name="document" shouldCollapse={shouldCollapse} />,
  );

  const field = shouldCollapse.mock.calls[0]?.[0] as
    | {
        readonly src: unknown;
        readonly type: string;
        readonly namespace: readonly unknown[];
      }
    | undefined;
  expect(field?.src).toBe(value);
  expect(field).toMatchObject({ type: 'array', namespace: ['document'] });
});

it('revoked Proxy collection의 shouldCollapse type을 raw 재검사 없이 계산한다', () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  const adapter = valueAdapter('revoked-collapse')
    .when((candidate): candidate is object => candidate === proxy)
    .collection(
      () => ({ kind: 'proxy-box', typeLabel: 'ProxyBox', summary: 'hidden' }),
      () => [],
    )
    .build();
  const shouldCollapse = vi.fn((field: unknown) => {
    void field;
    return true;
  });
  revoke();

  expect(() =>
    render(<Inspecta value={proxy} adapters={[adapter]} shouldCollapse={shouldCollapse} />),
  ).not.toThrow();
  const field = shouldCollapse.mock.calls[0]?.[0] as
    | {
        readonly src: unknown;
        readonly type: string;
        readonly namespace: readonly unknown[];
      }
    | undefined;
  expect(field?.src).toBe(proxy);
  expect(field).toMatchObject({ type: 'object', namespace: ['root'] });
});

it('shouldCollapse callback의 raw Proxy inspection throw를 viewer 밖으로 전파하지 않는다', () => {
  const value = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('raw inspection failed');
      },
    },
  );
  const adapter = valueAdapter('throwing-collapse')
    .when((candidate): candidate is object => candidate === value)
    .collection(
      () => ({ kind: 'proxy-box', typeLabel: 'ProxyBox', summary: 'hidden' }),
      () => [],
    )
    .build();

  expect(() =>
    render(
      <Inspecta
        value={value}
        adapters={[adapter]}
        shouldCollapse={({ src }) => Reflect.ownKeys(src).length > 0}
      />,
    ),
  ).not.toThrow();
});

it('inspecta.* adapter ID 문자열만으로 built-in render capability를 부여하지 않는다', () => {
  const value = {};
  const node = Object.freeze({
    path: [],
    value,
    parentKind: null,
    adapterId: 'inspecta.object',
    documentKind: 'collection',
    presentation: Object.freeze({
      status: 'ready',
      shape: 'collection',
      kind: 'forged',
      typeLabel: 'Forged',
      summary: 'consumer summary',
    }),
  }) as ResolvedNode;
  const snapshot = {
    rootValue: value,
    children: () => [],
  } as unknown as ValueSnapshot<object>;
  const screen = render(
    <NodeAttributesProvider>
      <DocumentNode
        node={node}
        snapshot={snapshot}
        depth={0}
        rootName="root"
        isRoot
        appearance={{
          theme: 'inspecta-default',
          collapsed: false,
          iconStyle: 'triangle',
          indentWidth: 4,
        }}
        registerNode={() => {}}
        requestedExpansionPaths={new Set()}
        requestedExpansionTargetKey={null}
        navigateReference={() => {}}
        siblingIndex={0}
        model={createTreeInteractionModel()}
        focusNode={() => {}}
        focusRecovery={{
          canRecoverFocusNow: () => true,
          viewerOwnsFocus: () => true,
          focusOwnerIfFocusWithin: () => {},
          recordDisplacement: () => {},
          restoreDisplacedItem: () => {},
        }}
        onTypeAheadInput={() => {}}
      />
    </NodeAttributesProvider>,
  );

  expect(screen.getByText('consumer summary')).toBeInTheDocument();
  expect(screen.queryByText('0 items')).not.toBeInTheDocument();
});

it('NaN 값을 포함해도 무한 재렌더 없이 렌더링한다', () => {
  const screen = render(<Inspecta value={{ n: NaN }} />);

  expect(screen.container.textContent).toContain('NaN');
});

it('Array는 대괄호 delimiters로 렌더링한다', () => {
  const screen = render(<Inspecta value={{ arr: [1, 2] }} />);
  const text = screen.container.textContent ?? '';

  expect(text).toContain('[');
  expect(text).toContain(']');
});

it('접힌 collection도 여닫는 delimiters가 균형을 이룬다', () => {
  const screen = render(<Inspecta value={{ nested: { a: 1 }, list: [1] }} collapsed={1} />);
  const text = screen.container.textContent ?? '';

  expect((text.match(/\{/g) ?? []).length).toBe((text.match(/\}/g) ?? []).length);
  expect((text.match(/\[/g) ?? []).length).toBe((text.match(/\]/g) ?? []).length);
});

it('접힌 object의 child 값은 열거하지 않는다', () => {
  let prototypeReads = 0;
  let ownKeysReads = 0;
  const hostileChild = new Proxy(
    { probe: 1 },
    {
      getPrototypeOf(target) {
        prototypeReads += 1;
        return Object.getPrototypeOf(target);
      },
      ownKeys(target) {
        ownKeysReads += 1;
        return Reflect.ownKeys(target);
      },
    },
  );
  const screen = render(<Inspecta value={{ wrapper: { inner: hostileChild } }} collapsed={1} />);

  // wrapper가 접혀 있는 동안 child 값은 built-in 매칭/열거 대상이 아니어야 한다.
  expect(prototypeReads).toBe(0);
  expect(ownKeysReads).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: /wrapper Object 1 expand/ }));
  expect(prototypeReads).toBeGreaterThan(0);
});

it('match 단계에서 fail-closed된 occurrence는 raw 선택을 노출하지 않는다', () => {
  const throwing = valueAdapter('throwing-matcher')
    .when((value): value is string => {
      if (typeof value === 'string') {
        throw new Error('match failed');
      }
      return false;
    })
    .scalar(() => ({ kind: 'never', typeLabel: 'Never', summary: 'never' }))
    .build();
  const redacting = valueAdapter('redacting')
    .when((value): value is string => typeof value === 'string')
    .opaque(() => ({ kind: 'secret', typeLabel: 'Secret', summary: '••••' }))
    .hideRawSelection()
    .build();
  const onSelect = vi.fn();
  const screen = render(
    <Inspecta value={'secret'} adapters={[throwing, redacting]} onSelect={onSelect} />,
  );

  fireEvent.click(screen.getByRole('button', { name: /Select root value/ }));

  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({
      raw: { available: false },
    }),
  );
});

it('접힌 array group 안의 reference target으로 이동하고 이후 접기가 유지된다', async () => {
  const shared = { marker: 'target' };
  const list = Array.from({ length: 150 }, (_, index) => (index === 120 ? shared : index));
  // list subtree가 먼저 렌더링되어 $.list[120]이 첫 방문 target으로 등록된다.
  const screen = render(<Inspecta value={{ list, wrapper: { later: shared } }} />);

  fireEvent.click(screen.getByRole('button', { name: 'Shared Reference' }));

  const target = await waitFor(() => screen.getByRole('treeitem', { name: /120 Object 1/ }));
  expect(target).toHaveFocus();

  const listToggle = screen.getByRole('button', { name: /^list Array 150 collapse/ });
  fireEvent.click(listToggle);
  const listItem = screen.getByRole('treeitem', { name: /^list Array 150/ });
  expect(listItem).toHaveAttribute('aria-expanded', 'false');
});
