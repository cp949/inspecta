import { describe, expect, it } from "vitest";
import { createDemoSamples } from "./demoCatalog";

describe("demo catalog", () => {
  it("creates a sample containing non-JSON and reference values", () => {
    const sample = createDemoSamples();

    expect(sample.map).toBeInstanceOf(Map);
    expect(sample.set).toBeInstanceOf(Set);
    expect(sample.bigint).toBe(9007199254740993n);
    expect(sample.circular.self).toBe(sample.circular);
    expect(sample.shared.left).toBe(sample.shared.right);
  });
});
