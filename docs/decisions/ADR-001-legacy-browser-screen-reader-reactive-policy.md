# ADR-001: Legacy 브라우저·스크린리더 검증 반응형 정책

## 상태

Accepted

## 배경

- `packages/inspecta-react/tsdown.config.ts:6`가 빌드 타겟을 `chrome75`로 고정한다 — Chrome 75 이상에서 문법적으로 동작하는 산출물을 만드는 것이 목표다.
- Playwright/CDP는 Chrome 82 미만을 구조적으로 자동화할 수 없다.
- NVDA, VoiceOver 등 screen reader 실사용 검증은 이 저장소가 상시 보유·자동화할 수 있는 CI/로컬 인프라 범위 밖이다.

## 결정

1. 빌드 타겟(`chrome75`)은 유지한다.
2. Chrome 75 자동 검증 공백은 고정된 Chrome 83 컨테이너(Podman, Debian buster-slim, `snapshot.debian.org` 스냅샷으로 Chromium 버전 고정)로 대신한다. 결과는 "Chrome 83 자동 검증 통과"로만 기록하고 "Chrome 75 실행"으로 표기하지 않는다.
3. NVDA, VoiceOver 등 screen reader 대상 별도 테스트는 하지 않는다. 사용자 버그 리포트가 접수되면 그때 확인한다.

## 근거

- Playwright/CDP 자동화 한계는 기술적 사실이며 spec 완화가 아니다.
- screen reader 실기기 환경을 상시 보유하는 비용이 실익보다 크다(product decision).

## 영향

- browser validation 완료조건은 "Chrome 83(Podman) floor validation"만 요구한다.
- screen reader 관련 문서·README 문구는 "별도 테스트 없음" 한 줄로 그친다.
