import { copyDenseOwnDataArray } from './denseArray.js';
import type { DocumentPath, DocumentPathSegment } from './types.js';

export class InvalidDocumentPathSegmentError extends Error {}

/** 외부 segment를 검증하면서 getter 예외와 invalid shape를 구분해 materialize한다. */
export function materializeDocumentPathSegment(value: unknown): DocumentPathSegment {
  if (value === null || typeof value !== 'object') {
    throw new InvalidDocumentPathSegmentError('segment must be an object');
  }

  const kind = Reflect.get(value, 'kind');
  const label = Reflect.get(value, 'label');
  if (typeof kind !== 'string' || typeof label !== 'string') {
    throw new InvalidDocumentPathSegmentError('segment must have string kind and label');
  }

  switch (kind) {
    case 'property': {
      const key = Reflect.get(value, 'key');
      if (typeof key !== 'string') {
        throw new InvalidDocumentPathSegmentError('property segment must have string key');
      }
      return Object.freeze({ kind, key, label });
    }
    case 'symbol': {
      const id = Reflect.get(value, 'id');
      if (typeof id !== 'string') {
        throw new InvalidDocumentPathSegmentError('symbol segment must have string id');
      }
      return Object.freeze({ kind, id, label });
    }
    case 'index': {
      const index = Reflect.get(value, 'index');
      if (!Number.isInteger(index) || (index as number) < 0) {
        throw new InvalidDocumentPathSegmentError(
          'index segment must have non-negative integer index',
        );
      }
      return Object.freeze({ kind, index: index as number, label });
    }
    case 'entry': {
      const adapterId = Reflect.get(value, 'adapterId');
      const id = Reflect.get(value, 'id');
      if (typeof adapterId !== 'string' || typeof id !== 'string') {
        throw new InvalidDocumentPathSegmentError(
          'entry segment must have string adapterId and id',
        );
      }
      return Object.freeze({ kind, adapterId, id, label });
    }
    default:
      throw new InvalidDocumentPathSegmentError('unknown segment kind');
  }
}

export function materializeDocumentPath(path: DocumentPath, label = 'Document Path'): DocumentPath {
  let copied: readonly DocumentPathSegment[];
  try {
    copied = copyDenseOwnDataArray(path, label);
  } catch (cause) {
    const error = new InvalidDocumentPathSegmentError(`${label} must be a dense array`);
    (error as Error & { cause?: unknown }).cause = cause;
    throw error;
  }
  return Object.freeze(copied.map(materializeDocumentPathSegment));
}

export function documentPathSegmentIdentityKey(segment: DocumentPathSegment): string {
  switch (segment.kind) {
    case 'property':
      return JSON.stringify(['property', segment.key]);
    case 'symbol':
      return JSON.stringify(['symbol', segment.id]);
    case 'index':
      return JSON.stringify(['index', segment.index]);
    case 'entry':
      return JSON.stringify(['entry', segment.adapterId, segment.id]);
  }
}

export function documentPathSegmentPresentationKey(segment: DocumentPathSegment): string {
  switch (segment.kind) {
    case 'property':
      return JSON.stringify(['property', segment.key, segment.label]);
    case 'symbol':
      return JSON.stringify(['symbol', segment.id, segment.label]);
    case 'index':
      return JSON.stringify(['index', segment.index, segment.label]);
    case 'entry':
      return JSON.stringify(['entry', segment.adapterId, segment.id, segment.label]);
  }
}

export function sameDocumentPathSegmentIdentity(
  left: DocumentPathSegment,
  right: DocumentPathSegment,
): boolean {
  return documentPathSegmentIdentityKey(left) === documentPathSegmentIdentityKey(right);
}

export function formatDocumentPathIdentity(path: DocumentPath): string {
  return path.map(documentPathSegmentIdentityKey).join('/');
}
