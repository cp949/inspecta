import { base16Themes, createStyling, getBase16Theme } from 'react-base16-styling';
import type {
  Base16Theme,
  Styling,
  StylingConfig,
  Theme as Base16Input,
} from 'react-base16-styling';
import { inspecta_default, inspecta_grey } from './base16/inspecta-themes.js';
import constants from './styleConstants.js';
import type { InspectaProps } from '../types.js';
import {
  contrastRatio,
  hasTransparentAlpha,
  mixOpaque,
  NON_TEXT_CONTRAST,
  selectReadableColor,
  withAlpha,
} from './contrast.js';

export interface InspectaThemeTokens {
  readonly background: string;
  readonly foreground: string;
  readonly muted: string;
  readonly accent: string;
  readonly focus: string;
  readonly danger: string;
  readonly control: string;
  readonly border: string;
  readonly key: string;
  readonly type: string;
  readonly value: string;
  readonly hover: string;
  readonly focusShadow: string;
  /**
   * collection-size 배지(`.object-size`)의 chip 배경. `.object-size`는 `object-name` 등과
   * 달리 `Theme(theme, 'object-size')`가 실제로 적용되지 않아(컴포넌트가 그 style을
   * spread하지 않는다 — `colorMap.objectSize`는 죽은 값이다) 배지 텍스트는 `muted`가 아니라
   * `.inspecta-react`에서 상속된 `foreground`로 렌더링된다. 그래서 배경도 `foreground`
   * 기준으로 섞어야 실제 렌더링과 대비 계산이 일치한다.
   */
  readonly objectSizeBackground: string;
  /** danger 배경(`.document-transaction-error`) 위에 놓이는 텍스트/아이콘 색상 — `background` 토큰을 그대로 재사용하면 투명 배경 테마에서 문구가 사라지므로 별도로 대비를 보장한다. */
  readonly dangerForeground: string;
  /** control 배경(`.document-edit-apply` 등 accent-filled 버튼) 위에 놓이는 텍스트/아이콘 색상 — 같은 이유로 `background` 토큰 재사용을 피한다. */
  readonly controlForeground: string;
}

const INSPECTA_BASE16_THEMES = {
  ...base16Themes,
  'inspecta-default': inspecta_default,
  'inspecta-grey': inspecta_grey,
};

let hasReportedInvalidContrast = false;
const isDevelopmentBuild =
  (import.meta as ImportMeta & { readonly env?: { readonly DEV?: boolean } }).env?.DEV === true;

function readableFallback(background: string): string {
  return selectReadableColor(['#ffffff', '#111827'], background, '#111827');
}

function reportInvalidContrast(base16: Base16Theme): void {
  if (hasReportedInvalidContrast || !isDevelopmentBuild) {
    return;
  }
  const candidates = [
    base16.base04,
    base16.base05,
    base16.base06,
    base16.base07,
    base16.base08,
    base16.base09,
    base16.base0A,
    base16.base0B,
    base16.base0C,
    base16.base0D,
    base16.base0E,
    base16.base0F,
  ];
  // Transparent backgrounds inherit their backdrop from consumers, so their contrast cannot be
  // classified here. Opaque palettes with no readable candidate get one development diagnostic.
  if (
    hasTransparentAlpha(base16.base00) ||
    candidates.some((candidate) => contrastRatio(candidate, base16.base00) >= 4.5)
  ) {
    return;
  }
  hasReportedInvalidContrast = true;
  console.error(
    'inspecta-react error:',
    'theme contrast is invalid; using readable semantic color fallbacks.',
  );
}

/** Resolves the same base16 theme used by component styling, including Inspecta's built-in themes. */
export function resolveBase16Theme(theme: InspectaProps['theme'] | false | undefined): Base16Theme {
  if (theme === false) {
    return inspecta_grey;
  }
  return getBase16Theme(theme as Base16Input, INSPECTA_BASE16_THEMES) ?? inspecta_default;
}

/** Internal semantic colors derived from the resolved base16 palette in stable role priority order. */
export function getThemeTokens(
  theme: InspectaProps['theme'] | false | undefined,
): InspectaThemeTokens {
  const base16 = resolveBase16Theme(theme);
  reportInvalidContrast(base16);
  const background = base16.base00;
  if (hasTransparentAlpha(background)) {
    return {
      background,
      foreground: 'inherit',
      muted: base16.base04,
      accent: base16.base0D,
      focus: base16.base0E,
      danger: base16.base08,
      control: 'inherit',
      border: base16.base02,
      key: base16.base07,
      type: base16.base05,
      value: base16.base09,
      hover: withAlpha(base16.base0D, 0.08) ?? 'transparent',
      focusShadow: withAlpha(base16.base0E, 0.12) ?? 'transparent',
      // 이 분기의 background(base00)는 host 페이지에 스며들도록 의도적으로 투명이므로
      // 배경으로 삼을 수 없다 — object-size 칩은 기존에 border 토큰이 쓰던 base02를
      // 그대로 쓰고(이 분기는 원래도 안전했다), danger 텍스트는 danger 배경(base08)
      // 위에서 직접 대비를 계산한다.
      objectSizeBackground: base16.base02,
      dangerForeground: selectReadableColor(
        ['#ffffff', '#111827'],
        base16.base08,
        readableFallback(base16.base08),
      ),
      // control이 'inherit'이라(위 주석 참고) 실제 배경은 CSS 폴백(styles.css
      // .document-edit-apply의 `var(--inspecta-control, #6a45f0)`)이 된다. 그 폴백은
      // 흰 텍스트를 염두에 두고 골랐으므로 여기서도 흰색을 그대로 쓴다(투명 배경
      // 테마에서 계산 가능한 실제 색이 없다 — inherit 자체를 대비 계산에 넣을 수
      // 없기 때문).
      controlForeground: '#ffffff',
    };
  }
  const foreground = selectReadableColor(
    [base16.base07, base16.base06, base16.base05],
    background,
    readableFallback(background),
  );
  const muted = selectReadableColor(
    [base16.base05, base16.base04, foreground],
    background,
    foreground,
  );
  const danger = selectReadableColor(
    [base16.base08, base16.base09, foreground],
    background,
    foreground,
  );
  const control = selectReadableColor(
    [base16.base0D, base16.base0E, foreground],
    background,
    foreground,
  );
  // border/focus는 텍스트가 아니라 input 등 UI 컴포넌트의 시각적 경계선(border-color,
  // outline)에 쓰이므로 WCAG 1.4.11 non-text contrast 기준(3:1)을 적용한다. 4.5:1 텍스트
  // 기준을 그대로 쓰면 solarized에서 두 후보 모두 통과하지 못해 동일한 foreground
  // fallback으로 수렴해 포커스 시 border-color가 안 바뀌는 회귀가 생겼다.
  const focus = selectReadableColor(
    [base16.base0E, base16.base0D, foreground],
    background,
    foreground,
    NON_TEXT_CONTRAST,
  );
  const border = selectReadableColor(
    [base16.base03, base16.base02, foreground],
    background,
    foreground,
    NON_TEXT_CONTRAST,
  );
  return {
    background,
    foreground,
    muted,
    accent: selectReadableColor([base16.base0D, base16.base0E, foreground], background, foreground),
    focus,
    danger,
    control,
    border,
    key: selectReadableColor([base16.base07, base16.base06, foreground], background, foreground),
    type: selectReadableColor([base16.base05, base16.base06, foreground], background, foreground),
    value: selectReadableColor(
      [base16.base09, base16.base0B, base16.base0E, base16.base0F, foreground],
      background,
      foreground,
    ),
    hover:
      withAlpha(
        selectReadableColor([base16.base0D, base16.base0E, foreground], background, foreground),
        0.08,
      ) ?? 'transparent',
    focusShadow: withAlpha(focus, 0.12) ?? 'transparent',
    // object-size 배지 텍스트는 `.object-size`에 Theme()가 spread되지 않아(컴포넌트
    // 결함, 이번 fix 범위 밖) muted가 아니라 .inspecta-react에서 상속된 foreground로
    // 그려진다. 배지 배경을 muted 기준으로 섞으면(구 --inspecta-border 재사용 버그의
    // 최초 fix) 실제 렌더링(foreground)과는 다른 토큰을 보장하는 셈이라 일부 테마
    // (solarized)에서 안전 마진이 4.5 기준 +0.28까지 얇아진다 — foreground 기준으로
    // 섞으면 opaque-background 테마 전부에서 대비가 8.7~12.3으로 여유가 훨씬 크다
    // (base00이 투명인 테마는 이 분기를 안 타므로 별도, 위 주석 참고).
    objectSizeBackground: mixOpaque(foreground, background, 0.1) ?? background,
    // danger 배경 위의 텍스트/아이콘은 기존에 background 토큰을 재사용했는데, background가
    // 투명일 수 있어(다른 분기) 그 관성으로 여기서도 안전을 보장하려면 danger 배경 위에서
    // 직접 대비를 계산해야 한다.
    dangerForeground: selectReadableColor(
      [background, '#ffffff', '#111827'],
      danger,
      readableFallback(danger),
    ),
    // .document-edit-apply(편집 적용 버튼)는 accent-filled 배경(control)에 기존에
    // background 토큰을 텍스트 색으로 재사용했다 — 같은 버그 클래스. control 배경
    // 위에서 직접 대비를 계산한다.
    controlForeground: selectReadableColor(
      [background, '#ffffff', '#111827'],
      control,
      readableFallback(control),
    ),
  };
}

interface ThemeColorMap {
  backgroundColor: string;
  ellipsisColor: string;
  braceColor: string;
  expandedIcon: string;
  collapsedIcon: string;
  keyColor: string;
  arrayKeyColor: string;
  objectSize: string;
  copyToClipboard: string;
  copyToClipboardCheck: string;
  objectBorder: string;
  dataTypes: {
    boolean: string;
    date: string;
    float: string;
    function: string;
    integer: string;
    string: string;
    nan: string;
    null: string;
    undefined: string;
    regexp: string;
    background: string;
  };
  editVariable: {
    editIcon: string;
    cancelIcon: string;
    removeIcon: string;
    addIcon: string;
    checkIcon: string;
    background: string;
    color: string;
    border: string;
  };
  transactionError: {
    background: string;
    iconColor: string;
    fontColor: string;
  };
}

const colorMap = (theme: Base16Theme): ThemeColorMap => {
  const tokens = getThemeTokens(theme);
  const roleColor = (candidates: readonly string[], minimumContrast = 4.5) => {
    // Transparent base16 backgrounds inherit their actual backdrop from the consumer. Preserve
    // their original syntax role when contrast cannot be evaluated without that backdrop.
    if (hasTransparentAlpha(tokens.background)) {
      return candidates[0] ?? tokens.value;
    }
    return selectReadableColor(
      [...candidates, tokens.value],
      tokens.background,
      tokens.value,
      minimumContrast,
    );
  };
  return {
    backgroundColor: tokens.background,
    ellipsisColor: roleColor([theme.base09]),
    braceColor: tokens.foreground,
    expandedIcon: roleColor([theme.base0D, tokens.control], 3),
    collapsedIcon: roleColor([theme.base0E, tokens.control], 3),
    keyColor: tokens.key,
    arrayKeyColor: tokens.accent,
    objectSize: tokens.muted,
    copyToClipboard: tokens.control,
    copyToClipboardCheck: tokens.accent,
    objectBorder: tokens.border,
    dataTypes: {
      boolean: roleColor([theme.base0E]),
      date: roleColor([theme.base0D]),
      float: roleColor([theme.base0B]),
      function: roleColor([theme.base0D]),
      integer: roleColor([theme.base0F]),
      string: roleColor([theme.base09]),
      nan: roleColor([theme.base08, tokens.danger]),
      null: roleColor([theme.base0A]),
      undefined: roleColor([theme.base05, tokens.muted]),
      regexp: roleColor([theme.base0A]),
      background: tokens.border,
    },
    editVariable: {
      editIcon: tokens.control,
      cancelIcon: tokens.danger,
      removeIcon: tokens.danger,
      addIcon: tokens.control,
      checkIcon: tokens.control,
      background: tokens.background,
      color: tokens.foreground,
      border: tokens.border,
    },
    transactionError: {
      background: tokens.danger,
      iconColor: tokens.dangerForeground,
      fontColor: tokens.dangerForeground,
    },
  };
};

const getDefaultThemeStyling = (theme: Base16Theme) => {
  const colors = colorMap(theme);

  return {
    'app-container': {
      fontFamily: constants.globalFontFamily,
      cursor: constants.globalCursor,
      backgroundColor: colors.backgroundColor,
      position: 'relative',
    },
    ellipsis: {
      display: 'inline-block',
      color: colors.ellipsisColor,
      fontSize: constants.ellipsisFontSize,
      lineHeight: constants.ellipsisLineHeight,
      cursor: constants.ellipsisCursor,
    },
    'brace-row': {
      display: 'inline-block',
      cursor: 'pointer',
    },
    brace: {
      display: 'inline-block',
      cursor: constants.braceCursor,
      fontWeight: constants.braceFontWeight,
      color: colors.braceColor,
    },
    'expanded-icon': {
      color: colors.expandedIcon,
    },
    'collapsed-icon': {
      color: colors.collapsedIcon,
    },
    colon: {
      display: 'inline-block',
      margin: constants.keyMargin,
      color: colors.keyColor,
      verticalAlign: 'top',
    },
    // 루트 노드(jsvRoot=true)는 objectKeyVal과 달리 전용 스타일이 없다 — 지금까지 존재하지 않는
    // 키였던 탓에 조용히 무시되던 것과 동일한 결과(빈 스타일)를 타입 안전하게 유지한다.
    'jsv-root': {},
    objectKeyVal: (styling: Styling, ...rest: unknown[]) => {
      const variableStyle = rest[0] as Record<string, unknown> | undefined;
      return {
        style: {
          paddingTop: constants.keyValPaddingTop,
          paddingRight: constants.keyValPaddingRight,
          paddingBottom: constants.keyValPaddingBottom,
          borderLeft: constants.keyValBorderLeft + ' ' + colors.objectBorder,
          ':hover': {
            paddingLeft: (variableStyle?.paddingLeft as number) - 1 + 'px',
            borderLeft: constants.keyValBorderHover + ' ' + colors.objectBorder,
          },
          ...variableStyle,
        } as NonNullable<Styling['style']>,
      };
    },
    'object-key-val-no-border': {
      padding: constants.keyValPadding,
    },
    'pushed-content': {
      marginLeft: constants.pushedContentMarginLeft,
    },
    variableValue: (styling: Styling, ...rest: unknown[]) => {
      const variableStyle = rest[0] as Record<string, unknown> | undefined;
      return {
        style: {
          display: 'inline-block',
          paddingRight: constants.variableValuePaddingRight,
          position: 'relative',
          ...variableStyle,
        },
      };
    },
    'object-name': {
      display: 'inline-block',
      color: colors.keyColor,
      letterSpacing: constants.keyLetterSpacing,
      fontStyle: constants.keyFontStyle,
      verticalAlign: constants.keyVerticalAlign,
      opacity: constants.keyOpacity,
      ':hover': {
        opacity: constants.keyOpacityHover,
      },
    } as NonNullable<Styling['style']>,
    'array-key': {
      display: 'inline-block',
      color: colors.arrayKeyColor,
      letterSpacing: constants.keyLetterSpacing,
      fontStyle: constants.keyFontStyle,
      verticalAlign: constants.keyVerticalAlign,
      opacity: constants.keyOpacity,
      ':hover': {
        opacity: constants.keyOpacityHover,
      },
    } as NonNullable<Styling['style']>,
    'object-size': {
      color: colors.objectSize,
      borderRadius: constants.objectSizeBorderRadius,
      fontStyle: constants.objectSizeFontStyle,
      margin: constants.objectSizeMargin,
      cursor: 'default',
    },
    'data-type-label': {
      fontSize: constants.dataTypeFontSize,
      marginRight: constants.dataTypeMarginRight,
      opacity: constants.datatypeOpacity,
      color: getThemeTokens(theme).type,
    },
    boolean: {
      display: 'inline-block',
      color: colors.dataTypes.boolean,
    },
    date: {
      display: 'inline-block',
      color: colors.dataTypes.date,
    },
    'date-value': {
      marginLeft: constants.dateValueMarginLeft,
    },
    float: {
      display: 'inline-block',
      color: colors.dataTypes.float,
    },
    function: {
      display: 'inline-block',
      color: colors.dataTypes.function,
      cursor: 'pointer',
      whiteSpace: 'pre-line',
    },
    'function-value': {
      fontStyle: 'italic',
    },
    integer: {
      display: 'inline-block',
      color: colors.dataTypes.integer,
    },
    string: {
      display: 'inline-block',
      color: colors.dataTypes.string,
    },
    nan: {
      display: 'inline-block',
      color: colors.dataTypes.nan,
      fontSize: constants.nanFontSize,
      fontWeight: constants.nanFontWeight,
      backgroundColor: colors.dataTypes.background,
      padding: constants.nanPadding,
      borderRadius: constants.nanBorderRadius,
    },
    null: {
      display: 'inline-block',
      color: colors.dataTypes.null,
      fontSize: constants.nullFontSize,
      fontWeight: constants.nullFontWeight,
      backgroundColor: colors.dataTypes.background,
      padding: constants.nullPadding,
      borderRadius: constants.nullBorderRadius,
    },
    undefined: {
      display: 'inline-block',
      color: colors.dataTypes.undefined,
      fontSize: constants.undefinedFontSize,
      padding: constants.undefinedPadding,
      borderRadius: constants.undefinedBorderRadius,
      backgroundColor: colors.dataTypes.background,
    },
    regexp: {
      display: 'inline-block',
      color: colors.dataTypes.regexp,
    },
    'copy-to-clipboard': {
      cursor: constants.clipboardCursor,
    },
    'copy-icon': {
      color: colors.copyToClipboard,
      fontSize: constants.iconFontSize,
    },
    'copy-icon-copied': {
      color: colors.copyToClipboardCheck,
    },
    'array-group-meta-data': {
      display: 'inline-block',
      padding: constants.arrayGroupMetaPadding,
    },
    'object-meta-data': {
      display: 'inline-block',
      padding: constants.metaDataPadding,
    },
    'icon-container': {
      display: 'inline-block',
      width: constants.iconContainerWidth,
    },
    tooltip: {
      padding: constants.tooltipPadding,
    },
    removeVarIcon: {
      verticalAlign: 'top',
      display: 'inline-block',
      color: colors.editVariable.removeIcon,
      cursor: constants.iconCursor,
      fontSize: constants.iconFontSize,
      marginRight: constants.iconMarginRight,
    },
    addVarIcon: {
      verticalAlign: 'top',
      display: 'inline-block',
      color: colors.editVariable.addIcon,
      cursor: constants.iconCursor,
      fontSize: constants.iconFontSize,
      marginRight: constants.iconMarginRight,
    },
    editVarIcon: {
      verticalAlign: 'top',
      display: 'inline-block',
      color: colors.editVariable.editIcon,
      cursor: constants.iconCursor,
      fontSize: constants.iconFontSize,
      marginRight: constants.iconMarginRight,
    },
    'edit-icon-container': {
      display: 'inline-block',
      verticalAlign: 'top',
    },
    'check-icon': {
      display: 'inline-block',
      cursor: constants.iconCursor,
      color: colors.editVariable.checkIcon,
      fontSize: constants.iconFontSize,
      paddingRight: constants.iconPaddingRight,
    },
    'cancel-icon': {
      display: 'inline-block',
      cursor: constants.iconCursor,
      color: colors.editVariable.cancelIcon,
      fontSize: constants.iconFontSize,
      paddingRight: constants.iconPaddingRight,
    },
    'edit-input': {
      display: 'inline-block',
      minWidth: constants.editInputMinWidth,
      borderRadius: constants.editInputBorderRadius,
      backgroundColor: colors.editVariable.background,
      color: colors.editVariable.color,
      padding: constants.editInputPadding,
      marginRight: constants.editInputMarginRight,
      fontFamily: constants.editInputFontFamily,
    },
    'detected-row': {
      paddingTop: constants.detectedRowPaddingTop,
    },
    'function-ellipsis': {
      display: 'inline-block',
      color: colors.ellipsisColor,
      fontSize: constants.ellipsisFontSize,
      lineHeight: constants.ellipsisLineHeight,
      cursor: constants.ellipsisCursor,
    },
    'transaction-error': {
      display: 'inline-flex',
      alignItems: 'center',
      padding: '3px 6px',
      borderRadius: '2px',
      color: colors.transactionError.fontColor,
      backgroundColor: colors.transactionError.background,
    },
    'transaction-error-label': {
      marginRight: '6px',
    },
    'transaction-error-dismiss': {
      cursor: 'pointer',
      color: colors.transactionError.iconColor,
      border: 0,
      padding: 0,
      background: 'transparent',
    },
    'transaction-status': {
      display: 'inline-block',
    },
  } satisfies StylingConfig;
};

/** style()의 component 인자로 허용되는 유효한 테마 컴포넌트 키 — getDefaultThemeStyling이 유일한 소스다. */
type ThemeStyleKey = keyof ReturnType<typeof getDefaultThemeStyling>;

const getBase16ForTheme = (theme: Base16Input | false | undefined) => {
  let inspectaTheme = inspecta_default;
  if (theme === false || theme === 'none') {
    inspectaTheme = inspecta_grey;
  }
  return createStyling(getDefaultThemeStyling, {
    defaultBase16: inspectaTheme,
    base16Themes: INSPECTA_BASE16_THEMES,
  })(theme === false ? undefined : theme);
};

/** 컴포넌트별 테마 스타일을 계산한다. `{...Theme(theme, 'component-key', extraStyle)}`처럼 JSX에 스프레드한다. */
export default function style(
  theme: InspectaProps['theme'] | false | undefined,
  component: ThemeStyleKey | false | undefined | (ThemeStyleKey | false | undefined)[],
  args?: Record<string, unknown>,
): Styling {
  if (!theme) {
    console.error('theme has not been set');
  }
  return getBase16ForTheme(theme as Base16Input | false | undefined)(component, args);
}
