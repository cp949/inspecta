export type NormalizedChangeDecision =
  | { readonly status: 'accepted' }
  | { readonly status: 'rejected'; readonly message?: string };

const invalidChangeDecision = (): never => {
  throw new TypeError('Invalid change decision');
};

function getOwnDataProperties(value: object): Map<string | symbol, PropertyDescriptor> {
  try {
    const properties = new Map<string | symbol, PropertyDescriptor>();
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !('value' in descriptor)) {
        return invalidChangeDecision();
      }
      properties.set(key, descriptor);
    }
    return properties;
  } catch {
    return invalidChangeDecision();
  }
}

function isSafeDecisionObject(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return invalidChangeDecision();
  }
}

export function normalizeChangeDecision(value: unknown): NormalizedChangeDecision {
  if (value === undefined) {
    return { status: 'accepted' };
  }
  if (value === false) {
    return { status: 'rejected' };
  }
  if (value === null || typeof value !== 'object' || !isSafeDecisionObject(value)) {
    return invalidChangeDecision();
  }

  const properties = getOwnDataProperties(value);
  const status = properties.get('status');
  if (status === undefined) {
    return invalidChangeDecision();
  }
  if (status.value === 'accepted') {
    if (properties.size !== 1) {
      return invalidChangeDecision();
    }
    return { status: 'accepted' };
  }
  if (status.value !== 'rejected') {
    return invalidChangeDecision();
  }

  if (properties.size === 1) {
    return { status: 'rejected' };
  }
  if (properties.size !== 2) {
    return invalidChangeDecision();
  }
  const message = properties.get('message');
  if (message === undefined) {
    return invalidChangeDecision();
  }
  if (message.value === undefined) {
    return { status: 'rejected' };
  }
  if (typeof message.value !== 'string') {
    return invalidChangeDecision();
  }
  return { status: 'rejected', message: message.value };
}
