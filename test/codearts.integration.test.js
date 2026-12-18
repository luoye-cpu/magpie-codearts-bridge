import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { connect } from "../codearts.agent.js"
import { configFromKeys } from "./support.js"

const kernel = process.env.CODEARTS_TEST_KERNEL

test("CodeArts kernel accepts the generated provider and lists its models", {
  skip: !kernel && "Set CODEARTS_TEST_KERNEL to run against the installed CodeArts kernel",
  timeout: 120000,
}, (t) => {
  const tempRoot = process.platform === "win32" && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Temp", "opencode") : os.tmpdir()
  fs.mkdirSync(tempRoot, { recursive: true })
  const home = fs.mkdtempSync(path.join(tempRoot, "codearts-provider-test-"))
  t.after(() => fs.promises.rm(home, {
    recursive: true, force: true, maxRetries: 10, retryDelay: 200,
  }))
  const configPath = path.join(home, "codearts.json")
  const result = connect({
    gateway: { v1: "http://127.0.0.1:9/v1", key: "fixture-key" },
    models: [
      { id: "fixture/model-a", name: "Fixture A", context: 128000, output: 8192,
        images: true, efforts: ["low", "medium", "high", "xhigh"] },
      { id: "fixture/model.b", name: "Fixture B" },
      { id: "fixture/context-only", context: 64000 },
      { id: "fixture/output-only", output: 8192 },
    ],
  })
  const config = {
    enabled_providers: ["magpie"],
    ...configFromKeys(result),
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "roaming"),
    LOCALAPPDATA: path.join(home, "local"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    KERNEL_DATA_DIR: path.join(home, "kernel"),
    OPENCODE_CONFIG: configPath,
    OPENCODE_CONFIG_FILE: "codearts.json",
    OPENCODE_CONFIG_CONTENT: "{}",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
    // CodeArts' model hook only exposes registered custom providers.
    CUSTOM_PROVIDER_KEYS: "magpie",
  }
  const listed = spawnSync(kernel, ["models", "magpie", "--pure"], {
    cwd: home, env, encoding: "utf8", timeout: 90000, windowsHide: true,
  })
  assert.ifError(listed.error)
  assert.equal(listed.status, 0, listed.stderr)
  for (const id of Object.keys(config.provider.magpie.models)) {
    assert.ok(listed.stdout.includes(`magpie/${id}`),
      `Model ${id} missing from CodeArts output: ${listed.stdout}\n${listed.stderr}`)
  }
})
