import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createRoot } from 'react-dom/client';
import Inspecta, {
  type ChangeDecision,
  type ChangeEvent,
  type ChangeTransactionContext,
  type InspectaHandle,
} from '../../src/index.js';

type FixtureRoot = {
  readonly a: number;
  readonly nested: { readonly child: number };
  readonly list: readonly number[];
};

interface PendingChange {
  readonly event: ChangeEvent<FixtureRoot>;
  readonly signal: AbortSignal;
  readonly resolve: (decision: ChangeDecision) => void;
  readonly reject: (cause: unknown) => void;
}

type CollapseMode = 'none' | 'all' | 'depth' | 'shouldCollapse';

declare global {
  interface Window {
    __acceptChange?: () => void;
    __rejectChange?: (message?: string) => void;
    __failChange?: (cause?: unknown) => void;
    __publishExpectedEcho?: () => void;
    __replaceExternally?: () => void;
    __restoreInitialValue?: () => void;
    __focusNestedChild?: () => void;
    __setCollapseMode?: (mode: CollapseMode) => void;
    __showSecondViewer?: () => void;
    __setDismissInterruption?: (mode: 'external' | 'reenter' | null) => void;
  }
}

const initialValue: FixtureRoot = { a: 1, nested: { child: 2 }, list: [1] };
const externalValue: FixtureRoot = { a: 99, nested: { child: 200 }, list: [9] };

function AsyncChangeFixture() {
  const [value, setValue] = useState(initialValue);
  const [abortState, setAbortState] = useState('idle');
  const [collapseMode, setCollapseMode] = useState<CollapseMode>('none');
  const [showSecondViewer, setShowSecondViewer] = useState(false);
  const pendingRef = useRef<PendingChange | undefined>(undefined);
  const viewerRef = useRef<InspectaHandle>(null);
  const outsideInputRef = useRef<HTMLInputElement>(null);
  const dismissInterruptionRef = useRef<'external' | 'reenter' | null>(null);
  const shouldCollapse = useCallback(
    ({ name }: { readonly name: string | null }) =>
      collapseMode === 'shouldCollapse' && name === 'nested',
    [collapseMode],
  );

  useEffect(() => {
    window.__acceptChange = () => {
      const pending = pendingRef.current;
      if (pending === undefined) return;
      pendingRef.current = undefined;
      if (!pending.signal.aborted) {
        setValue(pending.event.nextRoot);
      }
      pending.resolve({ status: 'accepted' });
    };
    window.__rejectChange = (message) => {
      const pending = pendingRef.current;
      if (pending === undefined) return;
      pendingRef.current = undefined;
      pending.resolve({ status: 'rejected', ...(message === undefined ? {} : { message }) });
    };
    window.__failChange = (cause = new Error('internal fixture persistence detail')) => {
      const pending = pendingRef.current;
      if (pending === undefined) return;
      pendingRef.current = undefined;
      pending.reject(cause);
    };
    window.__publishExpectedEcho = () => {
      const pending = pendingRef.current;
      if (pending === undefined) return;
      setValue(pending.event.nextRoot);
    };
    window.__replaceExternally = () => setValue(externalValue);
    window.__restoreInitialValue = () => setValue(initialValue);
    window.__focusNestedChild = () =>
      viewerRef.current?.expandAndFocusPath([
        { kind: 'property', key: 'nested', label: 'nested' },
        { kind: 'property', key: 'child', label: 'child' },
      ]);
    window.__setCollapseMode = (mode) => {
      setCollapseMode(mode);
    };
    window.__showSecondViewer = () => setShowSecondViewer(true);
    window.__setDismissInterruption = (mode) => {
      dismissInterruptionRef.current = mode;
    };
    return () => {
      delete window.__acceptChange;
      delete window.__rejectChange;
      delete window.__failChange;
      delete window.__publishExpectedEcho;
      delete window.__replaceExternally;
      delete window.__restoreInitialValue;
      delete window.__focusNestedChild;
      delete window.__setCollapseMode;
      delete window.__showSecondViewer;
      delete window.__setDismissInterruption;
    };
  }, []);

  const persist = useCallback(
    (
      event: ChangeEvent<FixtureRoot>,
      { signal }: ChangeTransactionContext,
    ): Promise<ChangeDecision> => {
      setAbortState('active');
      signal.addEventListener('abort', () => setAbortState('aborted'), { once: true });
      return new Promise((resolve, reject) => {
        pendingRef.current = { event, signal, resolve, reject };
      });
    },
    [],
  );

  const collapsed = collapseMode === 'all' ? true : collapseMode === 'depth' ? 1 : false;

  const interruptDismiss = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (
      !(event.target instanceof Element) ||
      event.target.closest('button[aria-label="Dismiss change error"]') === null
    ) {
      return;
    }
    const interruption = dismissInterruptionRef.current;
    dismissInterruptionRef.current = null;
    if (interruption === 'external') {
      outsideInputRef.current?.focus();
      return;
    }
    if (interruption === 'reenter') {
      event.currentTarget
        .querySelector<HTMLButtonElement>('button[aria-label^="Delete a"]')
        ?.click();
    }
  };

  return (
    <>
      <div data-testid="abort-state">{abortState}</div>
      <input ref={outsideInputRef} aria-label="외부 입력" />
      <div onClick={interruptDismiss}>
        <Inspecta
          ref={viewerRef}
          value={value}
          onChange={persist}
          onSelect={() => {}}
          ariaLabel="primary"
          collapsed={collapsed}
          shouldCollapse={shouldCollapse}
        />
      </div>
      {showSecondViewer ? (
        <Inspecta value={{ other: 1 }} ariaLabel="secondary" onSelect={() => {}} />
      ) : null}
    </>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('root element not found');
}

createRoot(container).render(<AsyncChangeFixture />);
