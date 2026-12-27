import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { expect, test, type Page } from '@playwright/test';

/**
 * `docs/virtualization-compatibility.md`의 "참조 benchmark" 표를
 * 채우는 실제 실행 harness다. deterministic counter gate(단위 테스트,
 * `test/visible-tree-projection.test.ts`)가 이미 blocking이므로, 이 spec은
 * timing만 다룬다 — counter가 outrank한다: 여기서 측정하는 latency는 host
 * 환경에 따라 informational로 강등될 수 있어도, counter는 그렇지 않다.
 */

const viewport = '[data-inspecta-virtual-viewport]';
const WARMUP_ITERATIONS = 5;
const MEASURED_ITERATIONS = 20;

function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}

function readPnpmVersion(): string {
  try {
    return execFileSync('pnpm', ['--version']).toString().trim();
  } catch {
    return 'unknown';
  }
}

/** 새 navigation마다 `inspecta-script-start` → 첫 commit까지 걸린 시간(ms)을 읽는다. */
async function readInitialRenderDuration(page: Page): Promise<number> {
  await page.goto('/virtual.html?mode=virtual');
  await expect(page.locator(viewport)).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.commitCount))
    .toBeGreaterThan(0);
  return page.evaluate(() => {
    const entries = performance.getEntriesByName('inspecta-initial-render', 'measure');
    const last = entries.at(-1);
    if (last === undefined) {
      throw new Error('inspecta-initial-render measure를 찾지 못했다.');
    }
    return last.duration;
  });
}

/**
 * 실제 scroll dispatch부터 그 scroll이 유발한 실제 DOM commit까지 걸린
 * scripting+commit 시간(ms)을 읽는다. `virtualization` 내부 가상 목록은 자신만
 * re-render하고 fixture 최상위 컴포넌트는 다시 렌더하지 않으므로, "commit"은
 * viewport subtree의 실제 `MutationObserver` 신호로 판정한다 — fixture의 React
 * 컴포넌트 트리 구조에 의존하지 않는다. commit이 실제로 새 index를 노출하도록 매
 * 호출마다 scrollTop을 누적 전진시킨다(호출부가 보장).
 */
async function measureScrollCommit(page: Page, targetScrollTop: number): Promise<number> {
  return page.evaluate((nextScrollTop) => {
    const element = document.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (element === null) throw new Error('virtual viewport를 찾지 못했다.');
    return new Promise<number>((resolve, reject) => {
      let settled = false;
      performance.mark('inspecta-scroll-start');
      const observer = new MutationObserver(() => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        performance.mark('inspecta-scroll-end');
        performance.measure(
          'inspecta-scroll-commit',
          'inspecta-scroll-start',
          'inspecta-scroll-end',
        );
        const entries = performance.getEntriesByName('inspecta-scroll-commit', 'measure');
        const duration = entries.at(-1)?.duration ?? Number.NaN;
        performance.clearMarks('inspecta-scroll-start');
        performance.clearMarks('inspecta-scroll-end');
        performance.clearMeasures('inspecta-scroll-commit');
        resolve(duration);
      });
      observer.observe(element, { childList: true, subtree: true, attributes: true });
      element.scrollTop = nextScrollTop;
      element.dispatchEvent(new Event('scroll'));
      const deadline = performance.now() + 2_000;
      const checkTimeout = () => {
        if (settled) return;
        if (performance.now() > deadline) {
          settled = true;
          observer.disconnect();
          reject(new Error('scroll 뒤 DOM mutation이 2초 안에 발생하지 않았다.'));
          return;
        }
        requestAnimationFrame(checkTimeout);
      };
      requestAnimationFrame(checkTimeout);
    });
  }, targetScrollTop);
}

test.describe('가상 트리 성능 참조 benchmark', () => {
  test('offscreen navigation 이후에도 mounted treeitem 수는 64 + pin count 이하로 유지된다', async ({
    page,
  }) => {
    await page.goto('/virtual.html?mode=virtual');
    await expect(page.locator(viewport)).toHaveCount(1);
    expect(await page.getByRole('treeitem').count()).toBeLessThanOrEqual(64);

    await page.getByRole('button', { name: 'Navigate to 90000' }).click();
    await expect(page.getByRole('treeitem', { name: /^90000/ })).toHaveCount(1);

    // offscreen target 하나가 include-then-scroll 경로로 window에 포함된
    // pin count 1에 해당한다.
    expect(await page.getByRole('treeitem').count()).toBeLessThanOrEqual(64 + 1);
  });

  test('초기 렌더와 warm scroll commit의 p95 latency, 장시간 작업 유무를 실측한다', async ({
    page,
    browser,
  }, testInfo) => {
    const initialSamples: number[] = [];
    for (let iteration = 0; iteration < WARMUP_ITERATIONS + MEASURED_ITERATIONS; iteration += 1) {
      const duration = await readInitialRenderDuration(page);
      if (iteration >= WARMUP_ITERATIONS) initialSamples.push(duration);
    }

    const longTasks: { name: string; duration: number; startTime: number }[] = [];
    await page.exposeFunction(
      '__inspectaRecordLongTask',
      (entry: { name: string; duration: number; startTime: number }) => {
        longTasks.push(entry);
      },
    );
    await page.addInitScript(() => {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            (
              window as unknown as {
                __inspectaRecordLongTask: (value: {
                  name: string;
                  duration: number;
                  startTime: number;
                }) => void;
              }
            ).__inspectaRecordLongTask({
              name: entry.name,
              duration: entry.duration,
              startTime: entry.startTime,
            });
          }
        }).observe({ entryTypes: ['longtask'] });
      } catch {
        // 이 브라우저/컨텍스트가 'longtask' entryType을 지원하지 않으면 조용히
        // 건너뛴다 — 긴 작업 0건으로 보고된다.
      }
    });

    await page.goto('/virtual.html?mode=virtual');
    await expect(page.locator(viewport)).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.commitCount))
      .toBeGreaterThan(0);

    const warmScrollSamples: number[] = [];
    for (let iteration = 0; iteration < WARMUP_ITERATIONS + MEASURED_ITERATIONS; iteration += 1) {
      const duration = await measureScrollCommit(page, (iteration + 1) * 240);
      if (iteration >= WARMUP_ITERATIONS) warmScrollSamples.push(duration);
    }

    const environment = {
      platform: process.platform,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      osRelease: `${os.type()} ${os.release()}`,
      chromiumVersion: browser.version(),
      node: process.version,
      pnpm: readPnpmVersion(),
    };
    const initialP95 = p95(initialSamples);
    const warmScrollP95 = p95(warmScrollSamples);
    const slowWarmTasks = longTasks.filter((entry) => entry.duration > 50);
    const assertReferenceTimings = process.env.INSPECTA_PERF_ASSERT === '1';

    testInfo.annotations.push(
      { type: 'inspecta-perf-environment', description: JSON.stringify(environment) },
      { type: 'inspecta-perf-initial-samples-ms', description: JSON.stringify(initialSamples) },
      {
        type: 'inspecta-perf-warm-scroll-samples-ms',
        description: JSON.stringify(warmScrollSamples),
      },
      { type: 'inspecta-perf-initial-p95-ms', description: initialP95.toFixed(2) },
      { type: 'inspecta-perf-warm-scroll-p95-ms', description: warmScrollP95.toFixed(2) },
      {
        type: 'inspecta-perf-timing-mode',
        description: assertReferenceTimings ? 'reference' : 'informational',
      },
      {
        type: 'inspecta-perf-long-tasks-over-50ms',
        description: JSON.stringify(slowWarmTasks),
      },
    );
    console.log('[virtualization-performance] environment', environment);
    console.log('[virtualization-performance] initial samples(ms)', initialSamples);
    console.log('[virtualization-performance] warm scroll samples(ms)', warmScrollSamples);
    console.log('[virtualization-performance] long tasks > 50ms', slowWarmTasks);

    expect(initialSamples.every(Number.isFinite)).toBe(true);
    expect(warmScrollSamples.every(Number.isFinite)).toBe(true);
    // 참조 환경에서 지정한 실행에만 시간 기준을 적용한다.
    if (assertReferenceTimings) {
      expect(initialP95).toBeLessThanOrEqual(100);
      expect(warmScrollP95).toBeLessThanOrEqual(16);
      expect(slowWarmTasks).toEqual([]);
    }
  });
});
