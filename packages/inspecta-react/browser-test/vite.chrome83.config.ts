import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixturesRoot = resolve(here, 'fixtures');

// Chrome83(Podman) floor validation 전용 build 설정. floor validation은 `chromium`
// project처럼 `browser-test/fixtures`를 vite dev server(esbuild 즉석
// 트랜스파일, `build.target` 미적용)로 서빙하면 안 된다 — 그러면
// `tsdown.config.ts`의 `target: 'chrome75'` 다운레벨이 검증 대상에서 전혀
// 실행되지 않는다. 대신 `virtual-dist.tsx`(`dist/index.js`를 직접 import)만
// production build(`vite build --config` 이 파일)로 한 번 더 내려받아
// `preview`로 정적 서빙한다 — `build.target: 'chrome75'`를 tsdown과 동일하게
// 맞춰 fixture 자체의 번들 코드도 dist와 같은 하한을 보장한다. `root`/`input`을
// 전부 절대 경로로 고정해 이 config 파일 위치와 무관하게(CLI cwd와 무관하게)
// 항상 같은 파일을 가리키게 한다. `vite`는 이 package의 직접 의존성이 아니라
// vitest의 transitive 의존성이라(pnpm 격리 node_modules) `import ... from
// 'vite'`가 resolve되지 않는다 — `defineConfig`는 타입 힌트용 identity
// 함수일 뿐이라 안 써도 CLI 동작은 같으므로, 새 direct devDependency를
// 추가하는 대신 plain object를 그대로 export한다.
export default {
  root: fixturesRoot,
  build: {
    target: 'chrome75',
    outDir: resolve(here, 'chrome83-dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        'virtual-dist': resolve(fixturesRoot, 'virtual-dist.html'),
      },
    },
  },
};
