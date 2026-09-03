import { describe, expect, it } from "vitest";
import {
  createLayoutSource,
  createLogicalIndex,
} from "../src/visibleTree/logicalIndex.js";
import { createProjectionInputs } from "./support/virtualization.js";

describe("createLogicalIndex", () => {
  it("controller 없이 LazyDfs 경로(일반 object root)를 직접 read할 수 있다", () => {
    const inputs = createProjectionInputs({ a: 1, b: 2, c: 3 });
    const index = createLogicalIndex(inputs, new Map());
    expect(index.rowCount).toBe(4); // root + a + b + c
    const root = index.read(0, { maxSteps: 10 });
    expect(root.status).toBe("complete");
    if (root.status === "complete") {
      expect(root.row.kind).toBe("document");
      expect(root.row.depth).toBe(0);
    }
  });

  it("controller 없이 FlatIndexed 경로(indexed root)를 직접 read할 수 있다", () => {
    const inputs = createProjectionInputs(new Uint32Array(3));
    const index = createLogicalIndex(inputs, new Map());
    expect(index.rowCount).toBe(4); // root + 3 elements
    const second = index.read(2, { maxSteps: 10 });
    expect(second.status).toBe("complete");
    if (second.status === "complete") {
      expect(second.row.siblingIndex).toBe(1);
    }
  });
});

describe("createLayoutSource", () => {
  it("아직 read되지 않은 index에 접근하면 throw한다", () => {
    const inputs = createProjectionInputs({ a: 1 });
    const index = createLogicalIndex(inputs, new Map());
    const source = createLayoutSource(index);
    expect(() => source.rowAt(99)).toThrow(
      "layout requested an unresolved row",
    );
  });
});
