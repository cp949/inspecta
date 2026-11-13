import { describe, expect, it } from 'vitest';
import { hasSameVisibleTreeLogicalShape } from '../src/visibleTree/rowMath.js';
import { createProjectionInputs } from './support/virtualization.js';

describe('hasSameVisibleTreeLogicalShape', () => {
  it('snapshot과 logical-shape에 영향을 주는 appearance 필드가 모두 같으면 true다', () => {
    const inputs = createProjectionInputs({ a: 1 });
    const redeclared = { ...inputs };
    expect(hasSameVisibleTreeLogicalShape(inputs, redeclared)).toBe(true);
  });

  it('snapshot이 다르면 false다', () => {
    const left = createProjectionInputs({ a: 1 });
    const right = createProjectionInputs({ a: 1 });
    expect(hasSameVisibleTreeLogicalShape(left, right)).toBe(false);
  });

  it('groupArraysAfterLength가 다르면 false다', () => {
    const left = createProjectionInputs(new Uint32Array(10), {
      groupArraysAfterLength: 100,
    });
    const right = {
      ...left,
      appearance: { ...left.appearance, groupArraysAfterLength: 4 },
    };
    expect(hasSameVisibleTreeLogicalShape(left, right)).toBe(false);
  });
});
