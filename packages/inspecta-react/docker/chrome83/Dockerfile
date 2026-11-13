# Chrome83 floor-validation 이미지.
#
# 공식 build target(`tsup.config.ts`의 `target: 'chrome75'`,
# `docs/decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md`)은
# Chrome75다. 이 이미지가 실제로 설치하는 건 83인데, Playwright(현재
# `@playwright/test@^1.62.1`)가 page/context 생성 시 무조건 호출하는 CDP
# `Browser.setDownloadBehavior`가 Chrome75/76엔 없고 Chrome82 branch point부터
# 존재하기 때문이다 — Chrome82 미만은 Playwright/CDP가 구조적으로 자동화하지
# 못한다. Debian snapshot 아카이브엔 82.x 빌드가 없어 83.x가 실제 자동
# 검증이 가능한 최소 버전이다. sibling 프로젝트 scrolla의 `docker/chrome83`가
# 같은 제약(PIT-008과 동일한 부류)에 먼저 부딪혀 검증한 정확히 같은
# 조합(Debian buster-slim + 이 스냅샷 리비전 + 이 Chromium 버전)을 그대로
# 재사용한다 — 새 조합을 골라 새로운 미검증 설치 실패를 만들 이유가 없다.
FROM debian:buster-slim

ARG NODE_VERSION=24.12.0
ARG PNPM_VERSION=12.20.0

RUN set -eux; \
    # `20200712T145349Z`(chromium=83.0.4103.116-3)로 고정한다 — 같은 버전의
    # 더 이른 리비전(`-1`, `20200623T204338Z`)은 그 스냅샷 시점 아카이브가
    # 전이 중이었는지 `libavformat58` 의존성이 깨져 apt install이 실패한다
    # (scrolla가 먼저 겪은 문제, `docker/chrome83/Dockerfile` 참고).
    echo "deb [check-valid-until=no trusted=yes] http://snapshot.debian.org/archive/debian/20200712T145349Z unstable main" > /etc/apt/sources.list; \
    printf 'Acquire::Check-Valid-Until "false";\nAcquire::Retries "5";\n' > /etc/apt/apt.conf.d/99snapshot; \
    apt-get update; \
    # dbus-x11을 먼저 설치해 apt 리졸버가 default-dbus-session-bus 가상
    # 패키지의 provider를 systemd 체인(이 스냅샷엔 없음)이 아니라
    # dbus-x11로 먼저 고정하게 한다 — 순서를 바꾸면 libgtk-3-0이
    # "not going to be installed"로 걸려 chromium 설치가 막힌다.
    apt-get install -y --no-install-recommends dbus-x11; \
    apt-get install -y --no-install-recommends chromium=83.0.4103.116-3; \
    apt-get install -y --no-install-recommends curl ca-certificates xz-utils; \
    curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    mkdir -p /usr/local/lib/nodejs; \
    tar -xJf /tmp/node.tar.xz -C /usr/local/lib/nodejs; \
    rm /tmp/node.tar.xz; \
    export PATH="/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-x64/bin:${PATH}"; \
    # corepack activate는 pnpm 서명 키가 이 Node 버전에 번들된 corepack의
    # 키 목록에 없으면 "Cannot find matching keyid"로 실패할 수 있어(키
    # 로테이션 문제, scrolla가 먼저 겪음) 버전에 상관없이 npm 전역 설치로
    # 이 위험 자체를 피한다. 버전은 이 저장소 루트 `package.json`의
    # `packageManager: "pnpm@12.20.0"`과 그대로 맞춘다(버전 불일치로 인한
    # lockfile 재계산/설치 결과 차이를 없애기 위해) — buster-slim + 이
    # Node 버전 조합에서 설치가 실제로 성공함을 이 floor validation 실행에서
    # 확인했다.
    npm install -g "pnpm@${PNPM_VERSION}"; \
    rm -rf /var/lib/apt/lists/*

# Node 버전도 host build(이 repo가 실제로 `pnpm build`/`pnpm test`를 실행하는
# 버전, `engines.node: ">=24"`)와 맞춘다 — Chrome83은 "브라우저 floor"이지
# "Node floor"가 아니므로, Node/pnpm은 재현성을 위해 host와 최대한 맞추고
# 브라우저 버전만 낮춘다.
ENV PATH="/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-x64/bin:${PATH}"
WORKDIR /repo
