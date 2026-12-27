# Virtualization Compatibility

이 문서는 accessibility validation(설계·구현·문서화) 범위에서 opt-in `virtualization` prop의 소비자
격리 실행 절차와 호환성 검증 계약을 고정한다. **실제 실행(tarball 소비자 실행,
Chrome 83(Podman) floor validation, 참조 benchmark)은 browser validation 범위다.** 참조
benchmark는 browser validation에서 실행해 표에 실제 결과를 기록했다. tarball 소비자
실행과 Chrome 83(Podman) floor validation은 실제로 실행해 아래에
결과를 기록했다. React 18/19 tarball의 ESM SSR+hydrate는 최초 실행에서
`smoke-esm.mjs`의 jsdom 인스턴스에 `requestAnimationFrame`/`cancelAnimationFrame`
전역이 없어(product 결함이 아니라 harness 결함) FAIL이었으나, 독립 리뷰가 이
근본 원인을 밝혀 리스팅을 정정한 뒤 재실행해 **PASS로 확정했다**(원인과 수정
근거는 "소비자 리스팅 실행 결과" 절 참고). Chrome 75 실제 브라우저 검증은
[ADR-001](../../../docs/decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md)에
따라 게이트가 아니라 반응형 정책 대상이다.

## 범위와 목적

- `@cp949/inspecta-react`를 `pnpm pack` tarball로 만들어 monorepo 밖 독립 소비자
  package에서 ESM/CJS 두 진입점과 public 타입 표면을 검증한다.
- 검증 대상: opt-in `virtualization` prop의 SSR→hydration 동일성과 실제 browser
  관측(`ResizeObserver`) 지연, 활성화 상태의 실제 DOM 계약
  (`data-inspecta-virtual-viewport`/`data-inspecta-virtual-spacer`), public 타입
  export/비공개 경계(`VirtualizationOptions`는 노출, `VisibleTreeProjection` 등
  internal 타입은 비노출, `virtualization` 객체 리터럴에 없는 옵션을 주면 타입
  오류).
- 성능 수치(참조 benchmark)는 browser validation이 실제로 실행해 아래 표를 채웠다.
  Chrome 83(Podman) floor validation은 실제로 실행해 아래 표에 실제
  결과를 채웠다. Chrome 75 실제 브라우저/screen reader 실행은 ADR-001에 따라 이 문서의
  기록 대상이 아니다(반응형 정책으로 별도 관리).

## 소비자 격리 실행 절차 (browser validation 실행 결과)

1. `pnpm --filter @cp949/inspecta-react build`
2. `npm pack --pack-destination "$PACK_DIR"`(`packages/inspecta-react` 안에서
   실행)로 tarball을 만든다. `PACK_DIR=$(mktemp -d)`로 monorepo 밖 임시
   디렉터리를 만들고, `TARBALL=$(find "$PACK_DIR" -maxdepth 1 -type f -name
   '*.tgz')`로 정확히 하나의 tarball 경로를 resolve했다(실제 실행: `/tmp/tmp.*/cp949-inspecta-react-0.1.0.tgz`,
   shasum `7e8b94749d4a55a0fe446b263cbccedb9c717baf`).
3. `$PACK_DIR/react18`, `$PACK_DIR/react19` 각각에서 `npm init -y` 후
   `npm install "$TARBALL" "react@$REACT_MAJOR" "react-dom@$REACT_MAJOR"
   "@types/react@$REACT_MAJOR" "@types/react-dom@$REACT_MAJOR" jsdom
   typescript`를 실행해 두 React 버전을 완전히 분리된 디렉터리에서 검증했다
   (React 18 실제 설치 버전 `18.3.1`, React 19 실제 설치 버전 `19.2.8`).
4. 아래 여섯 파일을 그 소비자 디렉터리에 **그대로(verbatim)** 둔다. gate를
   완화하려는 목적의 임의 수정은 금지한다 — 다만 `smoke-esm.mjs`는 최초 실행
   FAIL의 근본 원인(harness에 빠진 브라우저 global)이 독립 리뷰로 확인된 뒤
   그 결함만 정정했다(아래 "소비자 리스팅 실행 결과" 절 참고). 이후 검증에서
   실행은 이 정정된 버전을 그대로 복사해 실행한다.
5. ESM 경로: `node smoke-esm.mjs` — `renderToString` → `hydrateRoot`를 jsdom에서
   실행하고 hydration mismatch 0, resize 이후 offscreen index 90,000 focus 이동,
   `onSelect` 1회 호출을 assert한다.
6. CJS 경로: `node smoke-cjs.cjs` — `createRequire`로 tarball을 불러와 SSR
   (`renderToString`)만 실행하고 결과 HTML에 `data-inspecta-virtual-viewport`가
   있는지 assert한다.
7. 타입 경로: `pnpm exec tsc --noEmit -p tsconfig.valid.json`은 성공해야 하고,
   `pnpm exec tsc --noEmit -p tsconfig.invalid.json`은 두 가지 독립된 이유
   (`virtualization={{ height, overscan }}`의 `overscan` excess-property,
   `VisibleTreeProjection` 타입 미존재)로 반드시 실패해야 한다.

## 소비자 리스팅 실행 결과 (최초 실행 2026-08-31, 정정 후 재실행 2026-08-31)

| 항목                                 | React 18 (`18.3.1`)               | React 19 (`19.2.8`)               |
| ------------------------------------ | --------------------------------- | --------------------------------- |
| ESM SSR+hydrate(`smoke-esm.mjs`)     | **PASS**(정정 후, 아래 이력 참고) | **PASS**(정정 후, 아래 이력 참고) |
| CJS SSR(`smoke-cjs.cjs`)             | PASS                              | PASS                              |
| DTS valid(`tsconfig.valid.json`)     | PASS                              | PASS                              |
| DTS invalid(`tsconfig.invalid.json`) | PASS(기대한 두 진단 모두 발생)    | PASS(기대한 두 진단 모두 발생)    |

**ESM SSR+hydrate: 최초 FAIL → 근본 원인 정정 → PASS 이력**

- **최초 실행(2026-08-31)**: `assert.ok(resizeDeliveries > 0)`에서 매번
  결정적으로(React18/19 동일) 실패했다.
- **최초 진단(틀림, 기록만 남김)**: 최초 구현자는 "hydration 뒤 첫 passive
  effect flush가 약 130~180ms 걸리는데 `smoke-esm.mjs`의 20ms 고정 대기가
  이보다 짧아 관측하지 못한다"고 판단했다. **독립 리뷰가 이 진단을
  반증했다** — 대기 시간을 50/100/150/200/300/500/1000ms까지 늘려 원본
  리스팅을 그대로(다른 수정 없이) 재실행했으나 한 번도 통과하지 않았고,
  50ms부터는 전혀 다른 에러로 바뀌었다: `ReferenceError:
  requestAnimationFrame is not defined`(`dist/index.js`의 ResizeObserver→
  requestAnimationFrame 배치 측정 경로, `src/components/JsonViewer.tsx`의
  dynamic-measurement 코드에 대응). "대기 시간 부족"은 진짜 원인이 아니었다.
- **실제 근본 원인**: `smoke-esm.mjs`의 `new JSDOM(...)`이
  `pretendToBeVisual` 옵션 없이 생성돼 `requestAnimationFrame`/
  `cancelAnimationFrame`을 아예 제공하지 않는 jsdom 기본 동작 때문이었다
  (`new JSDOM(...).window.requestAnimationFrame` → `undefined`,
  `pretendToBeVisual: true` 지정 시에만 `function`). 리스팅이 `globalThis`에
  개별 property만 수동으로 복사하는데(`window`/`document`/`Node`/
  `HTMLElement`/`MutationObserver`/`ResizeObserver`) `requestAnimationFrame`/
  `cancelAnimationFrame`이 그 목록에 없어 product 코드가 정상적으로 호출한
  bare global 참조가 실패했다 — **product 결함이 아니라 harness에 빠진
  브라우저 API 두 개**였다.
- **검증된 수정**: `Object.assign(globalThis, {...})`에
  `requestAnimationFrame`/`cancelAnimationFrame` stub을 추가하고 대기
  시간을 20ms→300ms로 올렸더니 React18/19 양쪽에서 **exit 0로 PASS**했다
  (hydration mismatch 관련 `assert.deepEqual(consoleErrors, [])`/
  `assert.deepEqual(recoverable, [])` 포함 전부 통과 — PIT-003이 요구하는
  실제 mismatch는 원래도 없었다). 아래 "소비자 리스팅"의 `smoke-esm.mjs`는
  이 수정을 반영한 버전이다.
- **왜 최초 구현자가 놓쳤는가**: 최초 진단에 쓰인 계측 스크립트의
  `ImmediateResizeObserver.observe()`가 `observeCalls`만 증가시키고
  `this.callback(...)`을 실제로 호출하지 않아, `requestAnimationFrame`을
  실행하는 진짜 크래시 경로 자체를 지나가지 않았다. "대기 시간을 늘려 같은
  스크립트가 실제로 통과하는지"를 확인하지 않고 "`.observe()`가 호출되는
  시점(130ms대)만 측정 후 통과를 추정"한 것이 원인이다 — 이 문서와
  구현자의 최초 보고서에 남았던 "대기 시간 상향" 서술은 실제로 시도하면
  실패하므로(위 재현 참고) **폐기한다**.
- **결론**: React 18/19 isolated tarball의 ESM SSR+hydrate smoke는
  harness 결함(jsdom `requestAnimationFrame`/`cancelAnimationFrame` 누락)
  정정 후 **PASS로 확정한다.** browser validation 완료 조건("React 18와 19 isolated
  tarball runtime/type smoke가 각각 통과한다")은 이 항목 기준으로
  **충족**이다. "harness 문제이지 product 결함이 아니다"라는 최상위 판정
  자체는 최초 진단과 결과적으로 같은 방향이었지만, 그 근거로 제시된 구체적
  진단은 틀렸었다 — 이 절이 실제 근거로 교체한 버전이다.

## Chrome 83 (Podman) floor validation

[ADR-001](../../../docs/decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md)에
따른 자동 게이트다. Chrome 75 실제 브라우저 검증이 아니다 — 고정 Chromium 컨테이너의
`docker/chrome83`(Debian buster-slim, `snapshot.debian.org` 스냅샷으로 Chromium 버전
고정)와 동등한 패턴을 `packages/inspecta-react/docker/chrome83/Dockerfile`로
이 저장소에 맞게 재구성했다(browser validation, 신규 구성).

**dist-vs-dev-server 판단(이 저장소 고유 gap)**: 기존 `chromium` project는
`playwright.config.ts`의 `webServer`가 `vite browser-test/fixtures --port ...`로
**dev server**를 띄우고 `virtual.tsx`가 `../../src/index.js`(소스)를 직접
import한다. vite dev server는 esbuild로 즉석 트랜스파일하며
`tsdown.config.ts:6`의 `target: 'chrome75'`(production build 다운레벨)를 전혀
적용하지 않는다 — 그래서 `chromium` project를 그대로 Chrome83에서 돌려도
"다운레벨된 실제 dist 산출물이 Chrome83에서 동작하는가"를 증명하지 못한다.
이를 해결하기 위해 신규 `chrome83-floor` project는 dev server 대신
**`browser-test/vite.chrome83.config.ts`(`build.target: 'chrome75'`)로
`virtual-dist.tsx`(`dist/index.js`를 직접 import, `dist/index.css`도 명시적으로
import)를 production build한 뒤 `vite preview`로 정적 서빙**한다. 이 build
산출물(`browser-test/chrome83-dist/assets/*.js`, gitignored)을 정규식으로
직접 검사해 실제 optional-chaining(`?.`)·nullish-coalescing(`??`) 문법이 전혀
남아 있지 않음을 확인했다(esbuild `target: 'chrome75'`가 실제로 적용됨,
`dist/index.js` 자체도 동일하게 0건). 즉 **실제로 dist와 동등하게 다운레벨된
산출물을 Chrome83에서 실행 검증했다** — 검증 기준에
없는 이 저장소 고유의 gap을 이 판단으로 메웠다.

| 항목                                    | 값                                                                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 대상 페이지                             | `virtual-dist.html?mode=...`(`browser-test/fixtures/virtual-dist.tsx` production build, `browser-test/vite.chrome83.config.ts`)                                                                                                               |
| 확인 항목                               | 아래 case별 표 참고(initial virtual render, real scroll, expansion, Arrow/Home/End/type-ahead, dynamic measurement fallback, search/reference/imperative offscreen navigation, single activation)                                             |
| 실행 여부                               | 실행함(연속 4회 재현, 전부 12/12 PASS)                                                                                                                                                                                                        |
| 실행일(KST)                             | 2026-08-31 08:09:08 KST                                                                                                                                                                                                                       |
| 환경(Podman 이미지, 고정 Chromium 버전) | image `localhost/inspecta-react-chrome83:latest`, digest `sha256:3e374f21e6c7c77e83211cceb3cc12beed8db619e4ff99379de1cfdd56586308`, Chromium `83.0.4103.116`(Debian buster/10.13), Node `v24.12.0`, pnpm `11.23.0`(Podman `3.4.4`, host WSL2) |
| 최종 product commit/tree                | HEAD `c88b4966ea101722503916d2f4d76f6045b4c9e1`(browser validation working tree, 이 실행 시점 기준 미커밋 diff는 이 문서에 나열된 신규/변경 파일과 동일)                                                                                      |
| 결과                                    | 전체 PASS(아래 case별 표)                                                                                                                                                                                                                     |

실행 커맨드(재현 가능):

```bash
podman build -t inspecta-react-chrome83 packages/inspecta-react/docker/chrome83
podman run --rm --network host --userns=keep-id --user "$(id -u):$(id -g)" \
  -e HOME=/tmp -e pnpm_config_verify_deps_before_run=false -e CHROME83_WEBSERVER=1 \
  -v "$(pwd)":/repo -w /repo \
  inspecta-react-chrome83 \
  pnpm --filter @cp949/inspecta-react exec playwright test --project=chrome83-floor
```

`--userns=keep-id`(+ `--user "$(id -u):$(id -g)"`)가 없으면 bind-mount한
저장소에서 컨테이너 안 `EACCES: permission denied`가 난다(scrolla 실측과 동일
가정 — 이 host의 podman 3.4.4/WSL2 조합에서 `podman run --rm --userns=keep-id
--user "$(id -u):$(id -g)" alpine id`, `--network host` 조합, bind-mount 쓰기
권한을 사전에 최소 재현으로 개별 확인했다). `-e HOME=/tmp`는 이 실행에서 새로
발견한 필수 옵션이다 — 없으면 컨테이너 안 Chromium/fontconfig가 `$HOME`을
찾지 못해 bind-mount된 저장소 루트에 `.cache/fontconfig/*`를 생성한다(실측,
`git status`에 매번 나타남) — 커밋 오염을 막기 위해 반드시 포함한다.

| case                            | expected                                                        | actual                                      | PASS/FAIL | evidence path                               |
| ------------------------------- | --------------------------------------------------------------- | ------------------------------------------- | --------- | ------------------------------------------- |
| initial virtual render          | mounted treeitem ≤ 64                                           | ≤ 64 확인                                   | PASS      | `browser-test/chrome83-virtual.spec.ts:51`  |
| real scroll                     | scrollTop 이동 후 이전과 다른 row가 mount                       | 다른 row로 교체됨                           | PASS      | `browser-test/chrome83-virtual.spec.ts:57`  |
| expansion                       | canonical object를 접었다 펼치면 자식 row가 사라졌다 재등장     | aria-expanded/자식 row 존재가 정확히 토글됨 | PASS      | `browser-test/chrome83-virtual.spec.ts:69`  |
| Arrow                           | ArrowDown으로 root→첫 자식 focus 이동, tabindex=0               | 이동·tabindex 확인                          | PASS      | `browser-test/chrome83-virtual.spec.ts:92`  |
| Home                            | offscreen(90000) 이동 뒤 Home으로 root 복귀                     | root로 복귀                                 | PASS      | `browser-test/chrome83-virtual.spec.ts:104` |
| End                             | End로 offscreen 마지막 항목(99999)까지 이동                     | 99999에 focus, scrollTop>0                  | PASS      | `browser-test/chrome83-virtual.spec.ts:113` |
| type-ahead                      | 서로 다른 문자("8","1") 연속 입력이 buffer로 누적돼 "81"에 도달 | 81에 focus                                  | PASS      | `browser-test/chrome83-virtual.spec.ts:126` |
| dynamic measurement fallback    | ResizeObserver 실측 후에도 anchor(label/inset) 보존             | label 동일, inset 오차 <1px                 | PASS      | `browser-test/chrome83-virtual.spec.ts:142` |
| search offscreen navigation     | 검색으로 90000에 focus, selection 1회                           | focus·selection 1 확인                      | PASS      | `browser-test/chrome83-virtual.spec.ts:170` |
| reference offscreen navigation  | reference 클릭 시 canonical target으로 scroll 후 focus          | canonical에 focus                           | PASS      | `browser-test/chrome83-virtual.spec.ts:181` |
| imperative offscreen navigation | `expandAndFocusPath`로 90000에 focus, selection 1회             | focus·selection 1 확인                      | PASS      | `browser-test/chrome83-virtual.spec.ts:189` |
| single activation               | tabIndex=0 row가 항상 하나, keydown activation 1회 전달         | tabindex=0 row 1개 유지, selection 1        | PASS      | `browser-test/chrome83-virtual.spec.ts:200` |

각 case의 실제 evidence는 위 표의 `browser-test/chrome83-virtual.spec.ts` 줄
번호(tracked, 재실행 가능)다. 이 실행의 원본 stdout 로그(12/12 PASS, 위 실행
커맨드로 4회 연속 재현)는 browser validation 세션 scratchpad(`.../browser-validation/step3-logs/
chrome83-run-final3.log` 등, 세션 종료 후 소멸하는 임시 경로)에 남겼다 — 영구
재현은 이 절의 커맨드를 다시 실행해서 확인한다.

Chrome 83 호환을 위해 패키지의 `react-base16-styling`은 `0.10.0`으로 고정한다.
`0.10.1`이 가져오는 `color-string@2.1.4`는 모듈을 로드할 때 Chrome 83에 없는
`Object.hasOwn`을 호출한다.

브라우저 테스트의 `@playwright/test`는 `1.63.0`으로 고정한다. `1.66.1`은 요소의 가시성을
확인할 때 Chrome 83에 없는 `Element.checkVisibility()`를 호출한다.

## 참조 benchmark

deterministic work counter(`resolvedChildren`/`layoutRowReads`/`retainedLayoutRows`/
`mountedTreeItems`/`pathIdentityDuplicates`/`diagnosticDuplicates`)는
`test/visible-tree-projection.test.ts`의 "가상 트리 성능 gate"
describe 블록이 실제 100,000-row indexed fixture로 증명하며, 이 counter gate는
아래 timing 결과와 무관하게 항상 blocking이다("counter가 timing을 outrank한다").
아래 표는 그 위에 얹는 timing 참조치이고, `browser-test/virtualization-performance.spec.ts`가
warm-up 5회 + 측정 20회로 실측한다.

일반 실행에서는 timing 샘플을 기록한다. 아래 표의 참조 환경에서 시간 기준까지 검증할 때는
다음 명령으로 실행한다.

```sh
INSPECTA_PERF_ASSERT=1 pnpm --filter @cp949/inspecta-react test:browser --project=chromium --workers=1 virtualization-performance.spec.ts
```

**reference environment 확정 근거와 한계(browser validation 통합 리뷰 `0c4fd86` 기준 확정)**: 이 표는
browser validation 실행 전까지 모든 항목이 "미실행"으로 비어 있어 비교할 기존
reference environment가 없었다. 그래서 검증을 실제로 실행한 host를 그대로
reference environment로 기록했다 — "기존 reference와 값을 비교한다"는 원본
계획(Step 4)의 절차를 실행할 대상 자체가 없었기 때문에 내린 최소한의 조치다.
다만 이 host는 CI가 아니라 **개인 워크스테이션(WSL2)이며, 호스트 OS 스케줄링
간섭 등으로 반복 재현성이 Chrome 83(Podman) 항목처럼 고정 container/버전으로
관리되는 환경보다 떨어질 수 있다.** 따라서:

- 이후 실행이 **같은 host**(위 실행 환경 행과 CPU/OS/Chromium/Node/pnpm이
  일치)에서 이뤄지면, 그 결과로 이 표의 값을 갱신한다.
- 이후 실행이 **다른 host**(CI runner, 다른 개발자 머신 등)에서 이뤄지면, 이
  표의 값을 덮어쓰지 않는다 — 대신 그 결과를 "informational"로 별도 기록하고,
  deterministic counter gate는 host와 무관하게 계속 blocking으로 유지한다.
- 이 reference environment 채택 자체는 CI 고정 환경으로 대체할지 여부를 포함해
  owner/browser validation 통합 리뷰의 최종 확인이 필요한 정책 판단이었다. browser validation 통합
  리뷰(`0c4fd86` 기준, 같은 host에서 같은 범위로 독립 재현 확인)가 이 채택을
  **승인**해 확정됐다 — 앞으로 CI 고정 환경으로 대체하려면 별도 결정이 필요하다.

| 항목                                                                              | 값                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| dataset                                                                           | `Uint32Array(100_000)` (`bounded-random` grade)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `virtualization.height`                                                           | `480px`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 측정 지표(초기 렌더 p95 / warm scroll commit p95 / mounted node 수 / 장시간 작업) | 초기 렌더(`inspecta-script-start` → 첫 commit) p95 `21.90ms`(목표 `<=100ms`); warm scroll(scroll dispatch → 실제 DOM commit) p95 `8.20ms`(목표 `<=16ms`); offscreen navigation 뒤 mounted treeitem `<=64+1`(pin 1개); `duration > 50ms` 장시간 작업 `0`건                                                                                                                                                                                                                                                                                                                                                              |
| 실행 환경(Node 버전, CPU, Playwright Chromium, pnpm)                              | Node `v24.12.0`, CPU `Intel(R) Core(TM) i9-14900KF`, Playwright Chromium `151.0.7922.34`, pnpm `11.23.0`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 실행 여부                                                                         | 실행함                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 실행일                                                                            | 2026-08-31 (review 통합 작업 C 재실행 — 같은 host, correction 반영된 `projection.ts` 기준)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 결과                                                                              | PASS(확정) — 이 실행이 최초 기록이라 비교할 기존 reference가 없어 위 실행 환경 자체를 reference environment로 채택했고, browser validation 통합 리뷰가 같은 host에서 재현해 이 채택을 승인했다(위 캐비아트 참고). review 통합 작업 C가 같은 host에서 재실행해 위 정책("같은 host면 표를 갱신한다")에 따라 이 표의 값을 갱신했다(browser validation 기록치: 초기 렌더 p95 `30.50ms`/warm scroll p95 `8.80ms`, 둘 다 PASS — host 변동 범위 내 개선이며 회귀 아님). 이후 다른 host에서 재실행해 값이 이 표를 벗어나면 이 표는 덮어쓰지 않고 그 결과를 informational로 별도 기록한다(counter gate는 별개로 계속 blocking). |

## 소비자 리스팅

검증은 아래 여섯 리스팅을 각 격리 소비자 디렉터리에 그대로 복사해 실행한다.

`smoke-esm.mjs`:

```js
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import React, { StrictMode, createElement, createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import Inspecta from '@cp949/inspecta-react';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
let resizeDeliveries = 0;
class ImmediateResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }
  observe(target) {
    queueMicrotask(() => {
      resizeDeliveries += 1;
      this.callback([{ target, contentRect: { width: 100, height: 40 } }]);
    });
  }
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  HTMLElement: dom.window.HTMLElement,
  MutationObserver: dom.window.MutationObserver,
  ResizeObserver: ImmediateResizeObserver,
  // jsdom은 `pretendToBeVisual` 없이 생성하면 requestAnimationFrame을
  // 제공하지 않는다. product의 ResizeObserver→rAF 배치 측정 경로가 이
  // 전역을 bare 참조로 쓰므로 없으면 ReferenceError로 크래시한다(browser validation
  // 독립 리뷰가 밝힌 최초 FAIL의 실제 원인 — 20ms 대기 부족이
  // 아니었다).
  requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
});
const consumerRequire = createRequire(import.meta.url);
assert.ok(existsSync(consumerRequire.resolve('@cp949/inspecta-react/index.css')));
const container = document.getElementById('root');
const ref = createRef();
let selections = 0;
const app = createElement(
  StrictMode,
  null,
  createElement(Inspecta, {
    ref,
    value: new Uint32Array(100_000),
    virtualization: { height: 480 },
    onSelect: () => {
      selections += 1;
    },
  }),
);
container.innerHTML = renderToString(app);
const serverSpacerHeight = container.querySelector('[data-inspecta-virtual-spacer]').style.height;
const recoverable = [];
const consoleErrors = [];
const originalConsoleError = console.error;
console.error = (...args) => {
  consoleErrors.push(args.map(String).join(' '));
};
const root = hydrateRoot(container, app, {
  onRecoverableError: (error) => recoverable.push(error),
});
try {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const spacer = container.querySelector('[data-inspecta-virtual-spacer]');
  assert.ok(resizeDeliveries > 0);
  assert.notEqual(spacer.style.height, serverSpacerHeight);
  ref.current.expandAndFocusPath([{ kind: 'index', index: 90_000, label: '90000' }]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const viewport = container.querySelector('[data-inspecta-virtual-viewport]');
  assert.ok(viewport.scrollTop > 0);
  assert.equal(document.activeElement?.getAttribute('role'), 'treeitem');
  assert.equal(selections, 1);
  assert.deepEqual(recoverable, []);
  assert.deepEqual(consoleErrors, []);
} finally {
  root.unmount();
  console.error = originalConsoleError;
  dom.window.close();
}
```

`smoke-cjs.cjs`:

```js
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const React = require('react');
const { renderToString } = require('react-dom/server');
const consumerRequire = createRequire(`${process.cwd()}/consumer.cjs`);
const Inspecta = consumerRequire('@cp949/inspecta-react').default;
const html = renderToString(
  React.createElement(Inspecta, {
    value: new Uint32Array(100_000),
    virtualization: { height: 480 },
  }),
);
assert.match(html, /data-inspecta-virtual-viewport/);
```

`valid.tsx`:

```tsx
import Inspecta, { type InspectaProps, type VirtualizationOptions } from '@cp949/inspecta-react';
const virtualization: VirtualizationOptions = { height: 480 };
const props: InspectaProps<Uint32Array> = {
  value: new Uint32Array(1),
  virtualization,
};
export const valid = <Inspecta {...props} />;
```

`invalid.tsx`:

```tsx
import Inspecta, { type VisibleTreeProjection } from '@cp949/inspecta-react';
const leaked: VisibleTreeProjection | null = null;
export const invalid = <Inspecta value={{ a: 1 }} virtualization={{ height: 480, overscan: 2 }} />;
void leaked;
```

`tsconfig.valid.json`:

```json
{
  "compilerOptions": {
    "strict": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "target": "ES2020"
  },
  "files": ["valid.tsx"]
}
```

`tsconfig.invalid.json`:

```json
{
  "compilerOptions": {
    "strict": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "target": "ES2020"
  },
  "files": ["invalid.tsx"]
}
```
