import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));

test("Windows 默认生成 NSIS 和 MSI，保留 macOS 打包目标", () => {
  const base = readJson("crates/lure-desktop/tauri.conf.json");
  const windows = readJson("crates/lure-desktop/tauri.windows.conf.json");
  assert.deepEqual(base.bundle.targets, ["app", "dmg"]);
  assert.deepEqual(windows.bundle.targets, ["nsis", "msi"]);
  assert.equal(windows.bundle.windows.webviewInstallMode.type, "downloadBootstrapper");
  // 平台配置不得覆盖应用标识、窗口和共用资源。
  assert.deepEqual(Object.keys(windows).sort(), ["$schema", "bundle"]);
  assert.ok(base.bundle.icon.includes("icons/icon.ico"));
  for (const icon of base.bundle.icon) {
    assert.ok(existsSync(new URL(`crates/lure-desktop/${icon}`, root)));
  }
});

test("Windows 打包入口使用 Tauri 并锁定 Rust 依赖", () => {
  const { scripts } = readJson("package.json");
  assert.equal(scripts["build:windows"], "tauri build --bundles nsis,msi -- --locked");
});
