import { formatDocumentPathIdentity } from "../valueAdapters/documentPath.js";
import type { DocumentPath, ValueAdapter } from "../valueAdapters/types.js";

export interface LogicalInteractionRecord {
  readonly capabilityGeneration: number;
  readonly form: "edit" | "add" | null;
  readonly draft: string;
  readonly parseError: string | null;
}

export interface LogicalInteractionState {
  matchesGeneration(
    snapshotId: symbol,
    adapters: readonly ValueAdapter[],
    canChange: boolean,
  ): boolean;
  read(path: DocumentPath): LogicalInteractionRecord | undefined;
  updateDraft(
    path: DocumentPath,
    draft: string,
    parseError: string | null,
  ): void;
  open(path: DocumentPath, form: "edit" | "add", draft: string): void;
  close(path: DocumentPath): void;
  replaceGeneration(
    snapshotId: symbol,
    adapters: readonly ValueAdapter[],
    canChange: boolean,
  ): void;
  subscribe(listener: () => void): () => void;
}

export function createLogicalInteractionState(
  snapshotId: symbol,
  adapters: readonly ValueAdapter[],
  canChange: boolean,
): LogicalInteractionState {
  let currentSnapshotId = snapshotId;
  let currentAdapters = adapters;
  let currentCanChange = canChange;
  let capabilityGeneration = 0;
  let records = new Map<symbol, Map<string, LogicalInteractionRecord>>();
  const listeners = new Set<() => void>();

  const keyOf = (path: DocumentPath): string =>
    formatDocumentPathIdentity(path);
  const publish = (): void => {
    for (const listener of listeners) listener();
  };
  const currentRecords = (): Map<string, LogicalInteractionRecord> => {
    const current = records.get(currentSnapshotId);
    if (current !== undefined) return current;
    const created = new Map<string, LogicalInteractionRecord>();
    records.set(currentSnapshotId, created);
    return created;
  };

  return Object.freeze({
    matchesGeneration(nextSnapshotId, nextAdapters, nextCanChange) {
      return (
        nextSnapshotId === currentSnapshotId &&
        nextAdapters === currentAdapters &&
        nextCanChange === currentCanChange
      );
    },
    read(path) {
      return records.get(currentSnapshotId)?.get(keyOf(path));
    },
    open(path, form, draft) {
      currentRecords().set(
        keyOf(path),
        Object.freeze({
          capabilityGeneration,
          form,
          draft,
          parseError: null,
        }),
      );
      publish();
    },
    updateDraft(path, draft, parseError) {
      const key = keyOf(path);
      const current = records.get(currentSnapshotId)?.get(key);
      if (current === undefined) return;
      currentRecords().set(
        key,
        Object.freeze({ ...current, draft, parseError }),
      );
      publish();
    },
    close(path) {
      if (!records.get(currentSnapshotId)?.delete(keyOf(path))) return;
      publish();
    },
    replaceGeneration(nextSnapshotId, nextAdapters, nextCanChange) {
      if (
        nextSnapshotId === currentSnapshotId &&
        nextAdapters === currentAdapters &&
        nextCanChange === currentCanChange
      ) {
        return;
      }
      currentSnapshotId = nextSnapshotId;
      currentAdapters = nextAdapters;
      currentCanChange = nextCanChange;
      capabilityGeneration += 1;
      records = new Map();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } satisfies LogicalInteractionState);
}
