import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ForwardedRef,
  type RefObject,
} from 'react';
import Theme, { getThemeTokens } from './themes/getStyle.js';
import { isTheme } from './themes/isTheme.js';
import JsonViewer from './components/JsonViewer.js';
import { JsonViewProviders, useDocumentActions } from './context/JsonViewProviders.js';
import { createValueSnapshot } from './valueAdapters/snapshot.js';
import type { ValueAdapter } from './valueAdapters/types.js';
import type {
  InspectaAppearanceProps,
  InspectaHandle,
  InspectaProps,
  ThemeKeys,
  ThemeObject,
} from './types.js';

type ResolvedTheme = ThemeKeys | ThemeObject;

function rootThemeTokenStyle(theme: ResolvedTheme): CSSProperties {
  const tokens = getThemeTokens(theme);
  return {
    '--inspecta-background': tokens.background,
    '--inspecta-foreground': tokens.foreground,
    '--inspecta-muted': tokens.muted,
    '--inspecta-accent': tokens.accent,
    '--inspecta-focus': tokens.focus,
    '--inspecta-danger': tokens.danger,
    '--inspecta-control': tokens.control,
    '--inspecta-border': tokens.border,
    '--inspecta-key': tokens.key,
    '--inspecta-type': tokens.type,
    '--inspecta-value': tokens.value,
    '--inspecta-hover': tokens.hover,
    '--inspecta-focus-shadow': tokens.focusShadow,
    '--inspecta-object-size-bg': tokens.objectSizeBackground,
    '--inspecta-control-foreground': tokens.controlForeground,
  } as CSSProperties;
}

const DEFAULT_PROPS = {
  name: 'root' as string | null | false,
  theme: 'inspecta-default' as ResolvedTheme,
  collapsed: false as boolean | number,
  collapseStringsAfterLength: false as number | false,
  shouldCollapse: false as InspectaAppearanceProps['shouldCollapse'],
  sortKeys: false,
  quotesOnKeys: true,
  groupArraysAfterLength: 100,
  indentWidth: 4,
  displayObjectSize: true,
  displayDataTypes: true,
  displayArrayKey: true,
  iconStyle: 'triangle' as NonNullable<InspectaAppearanceProps['iconStyle']>,
  style: {} as CSSProperties,
  validationMessage: 'Validation Error',
  defaultValue: null as InspectaAppearanceProps['defaultValue'],
} as const;

const EMPTY_ADAPTERS = Object.freeze([]) as readonly ValueAdapter[];

function validateVirtualization(virtualization: InspectaProps['virtualization']): void {
  if (virtualization === undefined || virtualization === false) {
    return;
  }
  const { height } = virtualization;
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('virtualization.height must be a finite positive number');
  }
}

function resolveTheme(theme: InspectaAppearanceProps['theme']): ResolvedTheme {
  if (typeof theme === 'object' && !isTheme(theme)) {
    console.error(
      'inspecta-react error:',
      'theme prop must be a theme name or valid base-16 theme object.',
      'defaulting to "inspecta-default" theme',
    );
    return 'inspecta-default';
  }
  return theme as ResolvedTheme;
}

/** 모든 Document Value를 하나의 snapshot/render/event 경로로 처리한다. */
function InspectaInner<Root>(
  props: InspectaProps<Root>,
  ref: ForwardedRef<InspectaHandle>,
) {
  validateVirtualization(props.virtualization);
  const jsonViewerRef = useRef<InspectaHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      expandAndFocusPath: (path) => jsonViewerRef.current?.expandAndFocusPath(path),
    }),
    [],
  );
  const onAdapterDiagnostic = props.onAdapterDiagnostic;
  const name = props.name === undefined ? DEFAULT_PROPS.name : props.name;
  const theme = resolveTheme(props.theme === undefined ? DEFAULT_PROPS.theme : props.theme);
  const adapters = props.adapters ?? EMPTY_ADAPTERS;
  const validationMessage = props.validationMessage ?? DEFAULT_PROPS.validationMessage;
  const snapshot = useMemo(
    () => createValueSnapshot(props.value, adapters),
    [props.value, adapters],
  );
  const observedSnapshot = useRef(snapshot);
  const observedFailureRevision = useRef(snapshot.getFailureRevision());
  const [, setFailureRenderVersion] = useState(0);
  const refreshFailureRevision = useCallback(() => {
    if (observedSnapshot.current !== snapshot) {
      observedSnapshot.current = snapshot;
      observedFailureRevision.current = 0;
    }
    const currentRevision = snapshot.getFailureRevision();
    if (observedFailureRevision.current === currentRevision) {
      return;
    }
    observedFailureRevision.current = currentRevision;
    setFailureRenderVersion((version) => version + 1);
  }, [snapshot]);
  const appearance: InspectaAppearanceProps = {
    name,
    theme,
    style: props.style ?? DEFAULT_PROPS.style,
    iconStyle: props.iconStyle ?? DEFAULT_PROPS.iconStyle,
    indentWidth: props.indentWidth ?? DEFAULT_PROPS.indentWidth,
    collapsed: props.collapsed ?? DEFAULT_PROPS.collapsed,
    collapseStringsAfterLength:
      props.collapseStringsAfterLength ?? DEFAULT_PROPS.collapseStringsAfterLength,
    shouldCollapse:
      props.shouldCollapse === undefined ? DEFAULT_PROPS.shouldCollapse : props.shouldCollapse,
    groupArraysAfterLength:
      props.groupArraysAfterLength ?? DEFAULT_PROPS.groupArraysAfterLength,
    displayObjectSize: props.displayObjectSize ?? DEFAULT_PROPS.displayObjectSize,
    displayDataTypes: props.displayDataTypes ?? DEFAULT_PROPS.displayDataTypes,
    quotesOnKeys: props.quotesOnKeys ?? DEFAULT_PROPS.quotesOnKeys,
    displayArrayKey: props.displayArrayKey ?? DEFAULT_PROPS.displayArrayKey,
    sortKeys: props.sortKeys ?? DEFAULT_PROPS.sortKeys,
    validationMessage,
    defaultValue: props.defaultValue === undefined ? DEFAULT_PROPS.defaultValue : props.defaultValue,
    ariaLabel: props.ariaLabel,
    labels: props.labels,
  };

  useEffect(() => {
    for (const diagnostic of snapshot.drainDiagnostics()) {
      try {
        onAdapterDiagnostic?.(diagnostic);
      } catch (cause) {
        console.error(cause);
      }
    }
    refreshFailureRevision();
  });

  return (
    <JsonViewProviders
      value={props.value}
      adaptersIdentity={adapters}
      snapshot={snapshot}
      copy={props.copy}
      onChange={props.onChange}
      onSelect={props.onSelect}
      onAdapterDiagnostic={onAdapterDiagnostic}
      validationMessage={validationMessage}
      defaultValue={appearance.defaultValue}
      onFailureRevisionChange={refreshFailureRevision}
    >
      <DocumentView
        snapshot={snapshot}
        name={name}
        theme={theme}
        appearance={appearance}
        virtualization={props.virtualization ?? false}
        viewerRef={jsonViewerRef}
      />
    </JsonViewProviders>
  );
}

function DocumentView<Root>({
  snapshot,
  name,
  theme,
  appearance,
  virtualization,
  viewerRef,
}: {
  readonly snapshot: ReturnType<typeof createValueSnapshot<Root>>;
  readonly name: string | null | false;
  readonly theme: ResolvedTheme;
  readonly appearance: InspectaAppearanceProps;
  readonly virtualization: NonNullable<InspectaProps['virtualization']>;
  readonly viewerRef: RefObject<InspectaHandle | null>;
}) {
  const { mutationPending } = useDocumentActions();

  return (
    <div
      className="inspecta-react"
      style={{
        ...Theme(theme, 'app-container').style,
        ...rootThemeTokenStyle(theme),
        ...(appearance.style ?? DEFAULT_PROPS.style),
      }}
      aria-busy={mutationPending || undefined}
    >
      <JsonViewer
        ref={viewerRef}
        snapshot={snapshot}
        rootName={name}
        appearance={appearance}
        virtualization={virtualization}
      />
    </div>
  );
}

/** 모든 Document Value를 받는 major-version 공개 컴포넌트다. `ref`로 {@link InspectaHandle}을 노출한다. */
export const Inspecta = forwardRef(InspectaInner) as <Root>(
  props: InspectaProps<Root> & { ref?: ForwardedRef<InspectaHandle> },
) => ReturnType<typeof InspectaInner>;

export default Inspecta;
