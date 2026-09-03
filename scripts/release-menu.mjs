/* global console, process */

import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";

const rootDirectory = resolve(import.meta.dirname, "..");
const packageDirectory = resolve(rootDirectory, "packages/inspecta-react");
const packageFilter = "@cp949/inspecta-react";
const confirmationEnvironment = "INSPECTA_PUBLISH_CONFIRMED";

function run(command, args, { cwd = rootDirectory, env = process.env } = {}) {
  const executable =
    process.platform === "win32" && command === "pnpm" ? "pnpm.cmd" : command;
  const result = spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    stdio: "inherit",
    env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function getMenuItems() {
  return [
    ["1", "빌드"],
    ["2", "전체 검증"],
    ["3", "pack dry-run"],
    ["4", "release-it dry-run"],
    ["5", "실제 release-it"],
    ["q", "종료"],
  ];
}

export function getReleaseItArguments(choice) {
  if (choice === "4") return ["exec", "release-it", "--dry-run"];
  if (choice === "5") return ["exec", "release-it"];
  return null;
}

function runChoice(choice) {
  if (choice === "1") {
    return run("pnpm", ["--filter", packageFilter, "build"]);
  }
  if (choice === "2") {
    return run("pnpm", ["verify"]);
  }
  if (choice === "3") {
    return run("pnpm", ["pack", "--dry-run"], { cwd: packageDirectory });
  }

  const releaseItArguments = getReleaseItArguments(choice);
  if (releaseItArguments === null) return 0;

  const env = { ...process.env, [confirmationEnvironment]: "1" };
  return run("pnpm", releaseItArguments, {
    cwd: packageDirectory,
    env,
  });
}

export async function runMenu(input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input, output });
  try {
    for (;;) {
      console.log("\n=== @cp949/inspecta-react release 메뉴 ===");
      for (const [key, label] of getMenuItems()) console.log(`  ${key}) ${label}`);
      const choice = (await rl.question("선택: ")).trim().toLowerCase();
      if (choice === "q" || choice === "") return 0;
      if (!getMenuItems().some(([key]) => key === choice)) {
        console.log(`알 수 없는 선택입니다: ${choice}`);
        continue;
      }
      const status = runChoice(choice);
      if (status !== 0) console.log(`\n선택한 작업이 실패했습니다: ${choice}`);
    }
  } finally {
    rl.close();
  }
}

if (import.meta.main) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("release 메뉴는 TTY에서만 실행할 수 있습니다.");
  }
  await runMenu();
}
