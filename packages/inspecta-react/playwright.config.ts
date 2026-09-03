import { defineConfig, devices } from '@playwright/test';

const PORT = 4319;
const CHROME83_PREVIEW_PORT = 4501;

// Chrome83(Podman) floor-validation 전용 webServer 게이트.
// Playwright는 `--project` 필터와 무관하게 `webServer` 배열 전체를 항상
// 기동한다(sibling 프로젝트 scrolla가 Issue #123/#124에서 실측한 문제,
// `docs/decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md`
// 참고) — 이 게이트 없이 무조건 포함하면 평소 `test:browser`(chromium
// project)가 매번 chrome83용 vite build+preview까지 불필요하게 기동한다.
// eslint-disable-next-line turbo/no-undeclared-env-vars
const chrome83Gate = Boolean(process.env.CHROME83_WEBSERVER);

/**
 * package 수준 Playwright harness. `browser-test/fixtures`를 Vite dev server로
 * 서빙해 실제 package 소스(src/index.ts → styles.css)를 브라우저에서 검증한다.
 * implementation 작업 A(복사 버튼 CSS 회귀)뿐 아니라 후속 작업 C(roving focus의
 * computed-style/focus 검증)도 이 harness를 재사용한다.
 *
 * `chrome83-floor` project는 이 dev server를 쓰지 않는다 —
 * vite dev server는 esbuild로 즉석 트랜스파일하며 `tsdown.config.ts`의
 * `target: 'chrome75'` 다운레벨을 전혀 적용하지 않으므로, dev server가
 * 서빙하는 소스를 Chrome83에서 실행해도 "다운레벨된 산출물이 Chrome83에서
 * 동작하는가"를 증명하지 못한다. 대신 `browser-test/vite.chrome83.config.ts`
 * (build.target: 'chrome75')로 `virtual-dist.tsx`(`dist/index.js`를 직접
 * import)를 production build한 뒤 `vite preview`로 정적 서빙한다.
 */
export default defineConfig({
  testDir: './browser-test',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'on-first-retry',
  },
  webServer: [
    {
      command: `vite browser-test/fixtures --port ${PORT} --strictPort`,
      url: `http://127.0.0.1:${PORT}`,
      // eslint-disable-next-line turbo/no-undeclared-env-vars
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    ...(chrome83Gate
      ? [
          {
            command: `vite build --config browser-test/vite.chrome83.config.ts && vite preview --config browser-test/vite.chrome83.config.ts --port ${CHROME83_PREVIEW_PORT} --strictPort --host 127.0.0.1`,
            // `vite.chrome83.config.ts`의 rollup 진입점 이름이 `index.html`이
            // 아니라 `virtual-dist.html`이라 build 산출물에 `index.html`이
            // 없다 — health-check가 `/`(→ `index.html` 기대)를 그대로
            // 두면 항상 404가 나 60s 타임아웃까지 간다(Chrome83 floor validation
            // 실측). 실제로 존재하는 파일을 가리켜야 한다.
            url: `http://127.0.0.1:${CHROME83_PREVIEW_PORT}/virtual-dist.html`,
            // 매번 새 컨테이너로 도는 1회성 검증이라 서버 재사용 이득이 없고,
            // stale preview 재사용은 거짓 통과/거짓 실패를 만든다(scrolla 실측).
            reuseExistingServer: false,
            timeout: 60_000,
          },
        ]
      : []),
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(chrome83Gate
      ? [
          {
            // Chrome83(Debian snapshot 고정 바이너리, docker/chrome83) floor
            // validation 전용. 공식 build target은 chrome75(tsdown.config.ts)이지만
            // Playwright가 page/context 생성 시 무조건 호출하는 CDP
            // `Browser.setDownloadBehavior`가 Chrome75/76엔 없고 Chrome82부터
            // 존재해(sibling scrolla의 PIT-008과 동일 제약) 83이 실제 검증 가능한
            // 최소 버전이다. ADR-001 참고 — 이 project는 실제 Chrome75 실기기가
            // 아니라 그 반응형 정책을 대체하는 자동 게이트다("Chrome 83 자동 검증
            // 통과"로만 기록하고 "Chrome 75 실행"으로 표기하지 않는다).
            //
            // project 정의 자체를 `chrome83Gate`로 감싼다(webServer뿐 아니라) —
            // `launchOptions.executablePath: '/usr/bin/chromium'`은 이 Podman
            // 컨테이너 내부에만 존재하는 경로라, 게이트 없이 무조건 정의해 두면
            // host에서 `--project` 필터 없이 `playwright test`(=`test:browser`
            // 스크립트)를 돌릴 때 Playwright가 기본으로 "정의된 모든 project"를
            // 실행하면서 이 project도 함께 실행을 시도해 실행 파일을 찾지 못해
            // 실패한다(Chrome83 floor validation 실측 위험 — webServer 배열과 같은 종류의
            // "필터와 무관하게 전체 포함" 문제가 project 목록에도 그대로
            // 적용된다).
            name: 'chrome83-floor',
            testMatch: 'chrome83-virtual.spec.ts',
            use: {
              ...devices['Desktop Chrome'],
              baseURL: `http://127.0.0.1:${CHROME83_PREVIEW_PORT}`,
              launchOptions: {
                executablePath: '/usr/bin/chromium',
                args: ['--no-sandbox'],
              },
            },
          },
        ]
      : []),
  ],
});
