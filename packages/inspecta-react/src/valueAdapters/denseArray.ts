/** 외부 배열의 own dense data index만 읽어 consumer-owned iteration을 우회한다. */
export function copyDenseOwnDataArray<T>(
  value: readonly T[],
  label: string,
): readonly T[] {
  try {
    if (!Array.isArray(value)) {
      throw new InvalidDenseArrayError(`${label} must be an array`);
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      throw new InvalidDenseArrayError(`${label} length must be valid`);
    }

    const length = lengthDescriptor.value as number;
    const copied = new Array<T>(length);
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new InvalidDenseArrayError(
          `${label} must contain dense data properties`,
        );
      }
      copied[index] = descriptor.value as T;
    }
    return Object.freeze(copied);
  } catch (cause) {
    if (cause instanceof InvalidDenseArrayError) {
      throw cause;
    }
    const error = new Error(`${label} inspection failed`);
    (error as Error & { cause?: unknown }).cause = cause;
    throw error;
  }
}

class InvalidDenseArrayError extends Error {}
