import { describe, expect, it } from 'vitest';
import { inspectSynchronousResult } from '../src/valueAdapters/syncResult.js';

// 이 패키지는 @types/node를 의도적으로 포함하지 않는다(DOM lib 전역과 충돌 방지).
// unhandledRejection은 Vitest가 실행되는 실제 Node 프로세스 이벤트이므로 최소 형태로 선언한다.
declare const process: {
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
};

describe('inspectSynchronousResult', () => {
  it('reject된 thenable을 검사해도 원본 rejection이 전역 unhandledrejection으로 새지 않는다', async () => {
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      const rejected = Promise.reject(new Error('secret'));
      const inspection = inspectSynchronousResult(rejected);

      expect(inspection).toEqual({ ok: true, isPromiseLike: true });

      // Node는 같은 tick 안에서 붙은 핸들러는 봐주지만, 확정까지는 microtask queue가
      // 여러 번 돌아야 하므로 매크로태스크 경계를 두 번 넘겨 확정 여부를 관찰한다.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }

    expect(unhandled).toEqual([]);
  });
});
