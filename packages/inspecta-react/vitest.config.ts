import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    globals: false,
    // browser-test/는 Playwright 전용 harness/spec이다 (test:browser 스크립트).
    // vitest 기본 include(`**/*.{test,spec}.*`)가 주워가지 않도록 명시적으로 제외한다.
    exclude: [...configDefaults.exclude, 'browser-test/**'],
  },
});
