import type {
  CollectionPresentationInput,
  PresentationInput,
  SemanticPresentation,
} from './types.js';

const TONE_VALUES = new Set([
  'neutral',
  'string',
  'number',
  'boolean',
  'null',
  'muted',
  'warning',
  'error',
] as const);

export class InvalidSemanticPresentationError extends Error {
  constructor(
    readonly field: 'semantic fields' | 'tone' | 'delimiters',
    message: string,
  ) {
    super(message);
  }
}

export interface MaterializedPresentationInput {
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?: SemanticPresentation['tone'];
  readonly delimiters?: readonly [string, string];
}

export function materializePresentationInput(
  value: PresentationInput | CollectionPresentationInput,
  collection: boolean,
): MaterializedPresentationInput {
  if (value === null || typeof value !== 'object') {
    throw new InvalidSemanticPresentationError('semantic fields', 'presentation must be an object');
  }
  const kind = readRequiredString(value, 'kind');
  const typeLabel = readRequiredString(value, 'typeLabel');
  const summary = readRequiredString(value, 'summary');
  const detail = readOptionalString(value, 'detail');
  const tone = readTone(value);
  const delimiters = collection ? readDelimiters(value) : undefined;
  return Object.freeze({
    kind,
    typeLabel,
    summary,
    detail,
    tone,
    delimiters,
  });
}

function readRequiredString(value: object, key: string): string {
  const field = Reflect.get(value, key);
  if (typeof field !== 'string') {
    throw new InvalidSemanticPresentationError('semantic fields', `${key} must be a string`);
  }
  return field;
}

function readOptionalString(value: object, key: string): string | undefined {
  const field = Reflect.get(value, key);
  if (field === undefined) {
    return undefined;
  }
  if (typeof field !== 'string') {
    throw new InvalidSemanticPresentationError(
      'semantic fields',
      `${key} must be a string when provided`,
    );
  }
  return field;
}

function readTone(value: object): SemanticPresentation['tone'] | undefined {
  const field = Reflect.get(value, 'tone');
  if (field === undefined) {
    return undefined;
  }
  if (
    typeof field !== 'string' ||
    !TONE_VALUES.has(field as typeof TONE_VALUES extends Set<infer T> ? T : never)
  ) {
    throw new InvalidSemanticPresentationError('tone', 'tone must be a valid tone');
  }
  return field as SemanticPresentation['tone'];
}

function readDelimiters(value: object): readonly [string, string] | undefined {
  const field = Reflect.get(value, 'delimiters');
  if (field === undefined) {
    return undefined;
  }
  if (!Array.isArray(field)) {
    throw invalidDelimiters();
  }
  const length = Object.getOwnPropertyDescriptor(field, 'length');
  if (length === undefined || !('value' in length) || length.value !== 2) {
    throw invalidDelimiters();
  }
  const open = Object.getOwnPropertyDescriptor(field, '0');
  const close = Object.getOwnPropertyDescriptor(field, '1');
  if (
    open === undefined ||
    close === undefined ||
    !('value' in open) ||
    !('value' in close) ||
    typeof open.value !== 'string' ||
    typeof close.value !== 'string'
  ) {
    throw invalidDelimiters();
  }
  return Object.freeze([open.value, close.value]);
}

function invalidDelimiters(): InvalidSemanticPresentationError {
  return new InvalidSemanticPresentationError(
    'delimiters',
    'delimiters must be a dense 2-item string tuple',
  );
}
