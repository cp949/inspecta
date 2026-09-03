import type { InspectaMessageCode } from '../types.js';

export interface BuiltInMessage {
  readonly code: InspectaMessageCode;
  readonly text: string;
}

function message(code: InspectaMessageCode, text: string): BuiltInMessage {
  return { code, text };
}

/**
 * built-in 실패 메시지의 유일한 정의 지점이다. `edit.ts`/`builtins.ts`는 여기 값을
 * 참조해서만 문구를 만들고, `labels.ts`의 message-code 역방향 테이블도 이 목록에서
 * 파생시킨다 — 문구를 바꿀 때 두 곳을 따로 고칠 필요가 없게 하기 위함이다.
 */
export const READ_ONLY = message('readOnly', 'This value is read-only.');
export const UNWRITABLE_ANCESTOR = message(
  'unwritableAncestor',
  'An ancestor cannot be replaced immutably.',
);
export const STALE_SNAPSHOT = message(
  'staleSnapshot',
  'This Document Path no longer exists in the snapshot.',
);
export const INVALID_BOOLEAN = message('invalidBoolean', 'Enter true or false.');
export const INVALID_NULL = message('invalidNull', 'Enter null.');
export const INVALID_BIGINT_LITERAL = message(
  'invalidInput',
  'Enter an integer followed by n.',
);
export const INVALID_DATE = message('invalidDate', 'Enter a valid ISO date.');
export const INVALID_REGEXP = message(
  'invalidRegExp',
  'Enter a valid regex in /pattern/flags format.',
);
export const INVALID_VALUE = message('invalidInput', 'Enter a valid value.');
export const INVALID_NUMBER = message('invalidNumber', 'Enter a finite number.');
export const INVALID_BIGINT = message('invalidBigInt', 'Enter a valid BigInt.');
export const INVALID_JSON_STRING = message(
  'invalidInput',
  'Check that the string uses valid JSON quoting.',
);
export const EDIT_FORMAT_FAILED = message(
  'invalidInput',
  'The edit codec could not format this value.',
);
export const EDIT_FORMAT_ASYNC = message(
  'invalidInput',
  'The edit codec must format synchronously.',
);
export const EDIT_FORMAT_INVALID_RESULT = message(
  'invalidInput',
  'The edit codec returned an invalid formatted value.',
);
export const EDIT_PARSE_FAILED = message(
  'invalidInput',
  'The edit codec could not parse this value.',
);
export const EDIT_PARSE_ASYNC = message(
  'invalidInput',
  'The edit codec must parse synchronously.',
);
export const EDIT_PARSE_INVALID_RESULT = message(
  'invalidInput',
  'The edit codec returned an invalid parsed value.',
);

export const ALL_BUILT_IN_MESSAGES: readonly BuiltInMessage[] = [
  READ_ONLY,
  UNWRITABLE_ANCESTOR,
  STALE_SNAPSHOT,
  INVALID_BOOLEAN,
  INVALID_NULL,
  INVALID_BIGINT_LITERAL,
  INVALID_DATE,
  INVALID_REGEXP,
  INVALID_VALUE,
  INVALID_NUMBER,
  INVALID_BIGINT,
  INVALID_JSON_STRING,
  EDIT_FORMAT_FAILED,
  EDIT_FORMAT_ASYNC,
  EDIT_FORMAT_INVALID_RESULT,
  EDIT_PARSE_FAILED,
  EDIT_PARSE_ASYNC,
  EDIT_PARSE_INVALID_RESULT,
];
