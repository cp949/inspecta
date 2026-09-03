import { config } from "@repo/eslint-config/react-internal";

/**
 * 공통 설정의 `ignores: ["dist/**"]`는 package 최상위 `dist/`만 가린다.
 * Chrome83 floor-validation용 vite build 산출물은
 * `browser-test/chrome83-dist/`(gitignored, `vite.chrome83.config.ts`
 * 참고)에 쌓이는 별도 경로라 그 패턴에 안 걸려 minified 번들이 그대로
 * lint 대상이 됐다(수천 개 경고로 `--max-warnings 0` 실패). 이 경로도
 * 명시적으로 제외한다.
 * @type {import("eslint").Linter.Config[]}
 */
export default [...config, { ignores: ["browser-test/chrome83-dist/**"] }];
