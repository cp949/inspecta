import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyRegistryVersionResult,
  commitRelease,
  getReleaseCommitMessage,
  getReleaseTag,
  parsePublishArguments,
  planPublish,
  publishPackage,
  validatePublishLifecycle,
} from "./publish-npm.mjs";

test("명시적 실행은 dry-run을 기본값으로 사용한다", () => {
  assert.deepEqual(parsePublishArguments(["--dry-run"]), {
    dryRun: true,
    confirmed: false,
  });
});

test("실제 publish는 confirmation을 함께 요구한다", () => {
  assert.throws(
    () => parsePublishArguments(["--publish"]),
    /--confirm-publish/u,
  );
  assert.deepEqual(parsePublishArguments(["--publish", "--confirm-publish"]), {
    dryRun: false,
    confirmed: true,
  });
});

test("registry 조회 결과를 published, missing, error로 구분한다", () => {
  assert.deepEqual(
    classifyRegistryVersionResult({ status: 0, stdout: "1.0.0\n", stderr: "" }),
    { status: "published", version: "1.0.0" },
  );
  assert.deepEqual(
    classifyRegistryVersionResult({
      status: 1,
      stdout: "",
      stderr: "npm error code E404",
    }),
    { status: "missing" },
  );
});

test("실제 publish는 이미 배포된 버전과 registry 조회 실패를 차단한다", () => {
  assert.deepEqual(
    planPublish(false, { status: "published", version: "1.0.0" }),
    { action: "abort", reason: "이미 배포되어 있습니다." },
  );
  assert.deepEqual(planPublish(false, { status: "error" }), {
    action: "abort",
    reason: "registry 조회 실패",
  });
});

test("release 검증이 실패하면 publish 명령을 실행하지 않는다", () => {
  const commands = [];
  const succeeded = publishPackage(
    "1.0.0",
    true,
    { status: "missing" },
    (command, args) => {
      commands.push([command, args]);
      return { status: 1 };
    },
  );

  assert.equal(succeeded, false);
  assert.deepEqual(commands, [["pnpm", ["verify"]]]);
});

test("lifecycle direct actual은 차단하고 wrapper marker와 dry-run은 허용한다", () => {
  assert.throws(
    () => validatePublishLifecycle({}),
    /INSPECTA_PUBLISH_DIRECT_DENIED/u,
  );
  assert.doesNotThrow(() =>
    validatePublishLifecycle({ npm_config_dry_run: "true" }),
  );
  assert.doesNotThrow(() =>
    validatePublishLifecycle({ INSPECTA_PUBLISH_CONFIRMED: "1" }),
  );
});

test("release tag와 커밋 메시지는 package version으로 고정한다", () => {
  assert.equal(getReleaseTag("1.0.0"), "inspecta-react@1.0.0");
  assert.equal(
    getReleaseCommitMessage("1.0.0"),
    "release: @cp949/inspecta-react@1.0.0",
  );
});

test("release 커밋은 허용된 파일만 stage하고 commit 뒤 tag를 생성한다", () => {
  const commands = [];
  const result = commitRelease("1.0.0", (command, args, options = {}) => {
    commands.push([command, args]);
    if (command === "git" && args[0] === "status") {
      return {
        status: 0,
        stdout: " M package.json\n?? scripts/publish-npm.mjs\n",
      };
    }
    if (command === "git" && args[0] === "rev-parse") {
      return { status: 1, stdout: "" };
    }
    return { status: 0, stdout: "" };
  });

  assert.deepEqual(result, {
    tag: "inspecta-react@1.0.0",
    message: "release: @cp949/inspecta-react@1.0.0",
  });
  assert.deepEqual(commands, [
    ["git", ["status", "--porcelain"]],
    ["git", ["diff", "--cached", "--quiet"]],
    [
      "git",
      ["rev-parse", "--verify", "--quiet", "refs/tags/inspecta-react@1.0.0"],
    ],
    [
      "git",
      [
        "add",
        "--",
        "package.json",
        "packages/inspecta-react/package.json",
        "packages/inspecta-react/tsdown.config.ts",
        "scripts/publish-npm.mjs",
        "scripts/publish-npm.test.mjs",
      ],
    ],
    ["git", ["commit", "-m", "release: @cp949/inspecta-react@1.0.0"]],
    ["git", ["tag", "inspecta-react@1.0.0"]],
  ]);
});

test("이미 release commit된 상태에서는 새 commit 없이 tag만 생성한다", () => {
  const commands = [];
  const result = commitRelease("1.0.1", (command, args) => {
    commands.push([command, args]);
    if (command === "git" && args[0] === "status") {
      return { status: 0, stdout: "" };
    }
    if (command === "git" && args[0] === "rev-parse") {
      return { status: 1, stdout: "" };
    }
    return { status: 0, stdout: "" };
  });

  assert.deepEqual(result, {
    tag: "inspecta-react@1.0.1",
    message: "release: @cp949/inspecta-react@1.0.1",
  });
  assert.deepEqual(commands, [
    ["git", ["status", "--porcelain"]],
    ["git", ["diff", "--cached", "--quiet"]],
    [
      "git",
      ["rev-parse", "--verify", "--quiet", "refs/tags/inspecta-react@1.0.1"],
    ],
    ["git", ["tag", "inspecta-react@1.0.1"]],
  ]);
});
