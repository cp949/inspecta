import { useEffect, useRef, useState } from 'react';
import Theme from '../themes/getStyle.js';
import type { CopyFormat, CopyResult } from '../valueAdapters/copy.js';
import type { InspectaAppearanceProps } from '../types.js';
import type { ResolvedInspectaLabels } from '../types.js';
import { Clippy } from './icons.js';

export interface CopyToClipboardProps {
  readonly label: string;
  readonly theme: InspectaAppearanceProps['theme'];
  readonly defaultFormat: CopyFormat;
  readonly allowAlternateFormat: boolean;
  readonly requestCopy: (format: CopyFormat) => CopyResult;
  readonly onCopy?: (result: CopyResult) => void;
  /**
   * 구현 작업 B: 복사 버튼은 `document-node-actions` action toolbar의 roving
   * tabindex 대상이다 — 호출자(`DocumentNode`)가 항상 `-1`을 전달해 평상시 기본 Tab
   * 순서에서 제외한다(F2/toolbar 화살표로만 focus 가능, 시각적으로는 그대로 표시).
   */
  readonly tabIndex?: number;
  readonly labels: ResolvedInspectaLabels;
}

/** 복사 성공 시 아이콘 pulse(색상+회전)가 유지되는 시간. 텍스트를 읽던 시절보다 짧게 잡는다. */
const COPIED_PULSE_MS = 1200;

/** CopyResult text만 clipboard에 전달하고 copied/error/alternate UI를 소유한다. */
export default function CopyToClipboard({
  label,
  theme,
  defaultFormat,
  allowAlternateFormat,
  requestCopy,
  onCopy,
  tabIndex,
  labels,
}: CopyToClipboardProps) {
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<CopyResult | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const notify = (result: CopyResult) => {
    try {
      onCopy?.(result);
    } catch (cause) {
      console.error(cause);
    }
  };

  const showCopied = () => {
    setFailure(null);
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_PULSE_MS);
  };

  const copy = (format: CopyFormat) => {
    const result = requestCopy(format);
    notify(result);
    if (!result.ok || result.text === undefined) {
      setCopied(false);
      setFailure(result);
      return;
    }
    const text = result.text;
    const clipboard = navigator.clipboard;
    if (clipboard?.writeText !== undefined) {
      clipboard.writeText(text).then(showCopied, () => {
        if (writeWithDomFallback(text)) {
          showCopied();
        } else {
          setFailure({
            ...result,
            ok: false,
            message: labels.clipboardWriteFailed,
          });
        }
      });
      return;
    }
    if (writeWithDomFallback(text)) {
      showCopied();
    } else {
      setFailure({ ...result, ok: false, message: labels.clipboardWriteFailed });
    }
  };

  const alternateFormat: CopyFormat = defaultFormat === 'strict-json' ? 'readable' : 'strict-json';

  return (
    <span className="copy-to-clipboard-container">
      <button
        type="button"
        className="copy-to-clipboard inspecta-action-button inspecta-hit-area"
        tabIndex={tabIndex}
        aria-label={labels.copy(label)}
        data-inspecta-icon="copy"
        title={labels.copyTitle}
        onClick={() => copy(defaultFormat)}
        {...Theme(theme, 'copy-to-clipboard')}
      >
        <Clippy
          className={copied ? 'copy-icon copy-icon--copied' : 'copy-icon'}
          {...Theme(theme, copied ? ['copy-icon', 'copy-icon-copied'] : 'copy-icon')}
        />
      </button>
      <span className="visually-hidden" aria-live="polite">
        {copied ? labels.copied : ''}
      </span>
      {failure === null ? null : (
        <span className="copy-error">
          {failure.message ?? failure.code ?? labels.copyFailed}
          {allowAlternateFormat ? (
            <button
              type="button"
              aria-label={labels.copyAs(alternateFormat)}
              onClick={() => copy(alternateFormat)}
            >
              {labels.copyAs(alternateFormat)}
            </button>
          ) : null}
        </span>
      )}
    </span>
  );
}

function writeWithDomFallback(text: string): boolean {
  const container = document.createElement('textarea');
  container.value = text;
  container.setAttribute('readonly', '');
  container.style.position = 'fixed';
  container.style.opacity = '0';
  document.body.appendChild(container);
  container.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(container);
  }
}
