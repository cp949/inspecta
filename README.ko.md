# Inspecta

[English](README.md)

`@cp949/inspecta-react`는 JSON과 일반적인 JavaScript Document Value를 탐색하고 편집하는 React 컴포넌트입니다.

스칼라 루트, `Map`, `Set`, `BigInt`, 순환·공유 Reference를 하나의 Document Path 모델로 표시합니다. 소비자가 정의한 value adapter로 도메인 값의 표시·탐색·편집·복사 규칙을 확장할 수 있습니다.

![Inspecta demo](arts/screenshot.png)

## 빠른 시작

요구 사항:

- Node.js `>=24`
- pnpm `11.23.0`
- React `18` 또는 `19`

```sh
npm install @cp949/inspecta-react
```

스타일은 자동 주입되지 않으므로 CSS를 직접 import합니다.

```tsx
import Inspecta from "@cp949/inspecta-react";
import "@cp949/inspecta-react/index.css";

export function App() {
  return <Inspecta value={{ name: "Kim", count: 1n }} />;
}
```

저장소 demo 실행:

```sh
pnpm install
pnpm --filter web dev
```

브라우저에서 [http://localhost:3000](http://localhost:3000)을 엽니다. demo의 `EXAMPLES` 탭에서 Basic, Editing, Adapters, Virtualization 예제를 확인할 수 있습니다.

## 핵심 동작

`Inspecta`는 `value`를 source of truth로 사용하는 controlled 컴포넌트입니다. 원본을 직접 변경하지 않고 immutable replacement를 생성합니다. 소비자는 `event.nextRoot`를 새 `value`로 반영해야 합니다.

```tsx
const [value, setValue] = useState({ title: "draft" });

<Inspecta value={value} onChange={(event) => setValue(event.nextRoot)} />;
```

`onChange`는 동기·비동기 결정을 모두 지원합니다.

```ts
(event, { signal }) => ChangeDecision | PromiseLike<ChangeDecision>;
```

accept 결과도 소비자가 새 `value`를 전달하기 전에는 viewer를 갱신하지 않습니다. structured reject는 draft를 유지하고 origin path에 오류를 표시합니다. 취소는 local lifecycle 종료와 `AbortSignal` 전달을 보장하지만 이미 시작한 외부 side effect를 rollback하지 않습니다. timeout, automatic retry, queue, optimistic update는 제공하지 않습니다.

## 주요 기능

- JSON, scalar root, `Map`, `Set`, `BigInt`, 순환·공유 Reference 표시
- immutable controlled 편집과 동기·비동기 변경 transaction
- consumer value adapter, custom codec, path-sensitive redaction
- `strict-json` 및 결정적 `readable` 복사 형식
- 선택, 진단, 검색, 키보드 탐색, 접근성, SSR, opt-in 가상화

## Monorepo 구성

```text
packages/
├── inspecta-react/      # 공개 React 패키지
├── eslint-config/       # 공유 ESLint 설정
└── typescript-config/   # 공유 TypeScript 설정
apps/
└── demo/                # Next.js 기반 인터랙티브 demo
```

## 개발

```sh
pnpm install
pnpm dev
pnpm build
pnpm lint
pnpm check-types
pnpm test
```

특정 workspace만 실행:

```sh
pnpm --filter @cp949/inspecta-react build
pnpm --filter @cp949/inspecta-react test
pnpm --filter web dev
```

## 문서

- [패키지 사용 문서](packages/inspecta-react/README.md) — 공개 API와 소비자 예제
- [Demo 문서](apps/demo/README.md) — demo 구성과 명령
- [설계 사양](docs/specs/INDEX.md) — 현재 adapter, transaction, virtualization 계약
- [기술 결정](docs/decisions/INDEX.md) — 장기 결정과 근거
- [가이드](docs/guide/INDEX.md) — 상태·복구 규칙
- [Pitfall](docs/pitfalls/INDEX.md) — 구현·검증 주의사항
- [변경 이력](packages/inspecta-react/CHANGELOG.md)

## 라이선스

MIT
