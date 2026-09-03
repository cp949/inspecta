// @ts-expect-error -- Vitest runs on Node, while this browser package excludes Node ambient types.
import { readFile } from "node:fs/promises";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Inspecta from "../src/index.js";

describe("virtualization 옵션", () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "height=%s는 traversal 전에 거부한다",
    (height) => {
      const ownKeys = vi.fn(() => []);
      const value = new Proxy({}, { ownKeys });

      expect(() =>
        renderToString(
          <Inspecta value={value} virtualization={{ height }} />,
        ),
      ).toThrow(
        new RangeError(
          "virtualization.height must be a finite positive number",
        ),
      );
      expect(ownKeys).not.toHaveBeenCalled();
    },
  );

  it("공개 virtualization 옵션만 export하고 internal projection/layout 타입은 export하지 않는다", async () => {
    // `new URL(literal, import.meta.url)`를 이 파일 안에 직접 쓰면 Vite/Vitest의
    // asset-URL 정적 분석이 이 구문 패턴을 인식해 실제 파일 경로가 아닌 dev server
    // origin(`http://localhost:3000/...`)으로 재작성한다 — `import.meta.url`을
    // 변수에 먼저 담아 그 패턴을 피해야 실제 file: URL을 얻는다.
    const moduleUrl = import.meta.url;
    const source = await readFile(
      new URL("../src/index.ts", moduleUrl),
      "utf8",
    );
    expect(source).toMatch(/VirtualizationOptions/);
    const internalNames = [
      "VisibleTreeProjection",
      "VirtualLayout",
      "ProjectedRow",
      "WorkBudget",
      "ItemId",
    ];
    for (const name of internalNames) {
      expect(source).not.toMatch(new RegExp(`export.*${name}`));
    }
  });
});
