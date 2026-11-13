import { defineConfig } from 'vitest/config';

export default defineConfig({
  // tsconfig의 jsx는 Next.js 컴파일러용 "preserve"라 Vite(rolldown/oxc) transform이
  // JSX를 변환하지 않는다. vitest 실행에서는 자동 JSX runtime을 명시적으로 지정한다.
  oxc: {
    jsx: { runtime: 'automatic' },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    globals: false,
  },
});
