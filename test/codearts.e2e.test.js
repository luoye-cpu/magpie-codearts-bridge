import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import { once } from "node:events"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { connect } from "../codearts.agent.js"
import { configFromKeys } from "./support.js"

const kernel = process.env.CODEARTS_TEST_KERNEL

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  })
}

function api(port, endpoint, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port, path: endpoint, method,
      headers: {
        Authorization: `Basic ${Buffer.from("fixture:fixture-pass").toString("base64")}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
    }, (res) => {
      let text = ""
      res.on("data", (chunk) => { text += chunk })
      res.on("end", () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(text) }) }
        catch { reject(new Error(`${endpoint}: non-JSON status ${res.statusCode}`)) }
      })
    })
    req.on("error", reject)
    req.setTimeout(20000, () => req.destroy(new Error(`${endpoint}: timeout`)))
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

// Preseed CodeArts' legacy DEK store with random test data. This keeps its
// credential migration entirely in the temporary home, away from the OS keychain.
function seedLegacyDek(data) {
  const root = path.join(data, "secrets", "codearts-custom-model")
  const wrapKey = crypto.randomBytes(32).toString("base64")
  const dek = crypto.randomBytes(32)
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(16)
  const cipher = crypto.createCipheriv("aes-256-gcm",
    crypto.scryptSync(wrapKey, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 134217728 }), iv)
  const ciphertext = Buffer.concat([cipher.update(dek.toString("base64"), "utf8"), cipher.final()])
  const files = {
    cipher: { authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") },
    meta: { algorithm: "aes-256-gcm" }, salt: salt.toString("base64"), iv: iv.toString("base64"),
  }
  for (const [dir, value] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, "data"), JSON.stringify(value))
  }
  fs.writeFileSync(path.join(root, "key"), wrapKey)
}

test("CodeArts registers the shipped catalog and authenticates after credential migration", {
  skip: !kernel && "Set CODEARTS_TEST_KERNEL to run the real CodeArts server",
  timeout: 120000,
}, async (t) => {
  const tempRoot = process.platform === "win32" && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Temp", "opencode") : os.tmpdir()
  fs.mkdirSync(tempRoot, { recursive: true })
  const home = fs.mkdtempSync(path.join(tempRoot, "codearts-native-e2e-"))
  const ids = ["fixture/model-a", "fixture/model.b"]
  const key = "fixture-gateway-key"
  const received = []
  let child
  let output = ""
  const gateway = http.createServer((req, res) => {
    let text = ""
    req.on("data", (chunk) => { text += chunk })
    req.on("end", () => {
      let body
      try { body = JSON.parse(text) } catch { body = {} }
      const valid = req.url === "/v1/chat/completions" && req.headers["x-api-key"] === key
      received.push({
        model: body.model,
        reasoning_effort: body.reasoning_effort,
        valid,
        authorization: req.headers.authorization,
      })
      if (!valid) {
        res.writeHead(401, { "Content-Type": "application/json" })
        return res.end(JSON.stringify({ error: { message: "fixture request mismatch" } }))
      }
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
        for (const [delta, finish_reason] of [
          [{ role: "assistant", content: "fixture ok" }, null], [{}, "stop"],
        ]) {
          res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1,
            model: body.model, choices: [{ index: 0, delta, finish_reason }], usage })}\n\n`)
        }
        return res.end("data: [DONE]\n\n")
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ id: "fixture", object: "chat.completion", created: 1,
        model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "fixture ok" },
          finish_reason: "stop" }], usage }))
    })
  })
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close")
      child.kill()
      await closed
    }
    gateway.closeAllConnections()
    await new Promise((resolve) => gateway.close(resolve))
    await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })
  const gatewayPort = await listen(gateway)
  const portProbe = net.createServer()
  const port = await listen(portProbe)
  await new Promise((resolve) => portProbe.close(resolve))
  const data = path.join(home, "data")
  seedLegacyDek(data)
  const configPath = path.join(data, "codearts.json")
  const config = configFromKeys(connect({
    gateway: { v1: `http://127.0.0.1:${gatewayPort}/v1`, key },
    models: ids.map((id) => ({
      id, name: id, context: 64000, output: 8192,
      ...(id === ids[0] ? { efforts: ["low", "medium", "high"] } : {}),
    })),
    // Model the value written by CodeArts when the user selects an effort.
    currentModels: {
      [ids[0]]: { options: { reasoningEffort: "high" } },
    },
  }))
  // A control proves real credential migration ran during these requests.
  config.provider["migration-control"] = {
    npm: "@ai-sdk/openai-compatible",
    options: { baseURL: `http://127.0.0.1:${gatewayPort}/v1`, apiKey: "fixture-control" },
    models: {},
  }
  fs.writeFileSync(configPath, JSON.stringify(config))
  const env = {
    ...Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "COMSPEC"].filter((k) => process.env[k])
      .map((k) => [k, process.env[k]])),
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, "roaming"),
    LOCALAPPDATA: path.join(home, "local"), TEMP: home, TMP: home,
    XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: data,
    XDG_CACHE_HOME: path.join(home, "cache"), XDG_STATE_HOME: path.join(home, "state"),
    KERNEL_DATA_DIR: data, KERNEL_LOG_DIR: path.join(home, "logs"),
    KERNEL_STATE_DIR: path.join(home, "state"), KERNEL_CONFIG_DIR: path.join(home, "kernel-config"),
    BUILT_IN_CONFIG_DIR: path.join(home, "builtin-config"),
    OPENCODE_CONFIG: configPath, OPENCODE_CONFIG_FILE: "codearts.json", OPENCODE_CONFIG_CONTENT: "{}",
    OPENCODE_CONFIG_DIR: path.join(home, "config-extra"), OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
    OPENCODE_MODE: "cli", PLUGIN_ENV: "hc", SCENARIO: "codeartsdoer",
    OPENCODE_SERVER_USERNAME: "fixture", OPENCODE_SERVER_PASSWORD: "fixture-pass",
    CODEARTS_SERVER_USERNAME: "fixture", CODEARTS_SERVER_PASSWORD: "fixture-pass",
    OTEL_SDK_DISABLED: "true", OTEL_TRACES_EXPORTER: "none", OTEL_METRICS_EXPORTER: "none",
    OTEL_LOGS_EXPORTER: "none", OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://127.0.0.1:9",
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: "http://127.0.0.1:9",
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9",
    http_proxy: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", all_proxy: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
  }
  for (const dir of [env.KERNEL_CONFIG_DIR, env.BUILT_IN_CONFIG_DIR, env.OPENCODE_CONFIG_DIR]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  child = spawn(kernel, ["serve", "--port", String(port), "--hostname", "127.0.0.1", "--pure"], {
    cwd: home, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CodeArts startup timeout: ${output.slice(-1600)}`)), 20000)
    const onData = (chunk) => {
      output += chunk
      if (output.includes("server listening on")) { clearTimeout(timer); resolve() }
    }
    child.stdout.on("data", onData)
    child.stderr.on("data", onData)
    child.once("error", (error) => { clearTimeout(timer); reject(error) })
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`CodeArts exited: ${code}`)) })
  })
  // Use the normal GUI registration endpoint; do not inject CUSTOM_PROVIDER_KEYS.
  const init = await api(port, "/cag/model/init", "POST", {})
  assert.equal(init.status, 200)
  assert.equal(init.body.success, true)
  const runtime = await api(port, "/config/providers")
  assert.equal(runtime.status, 200)
  const registered = runtime.body.providers.find((provider) => provider.id === "magpie")
  assert.ok(registered, "Magpie provider was not registered by CodeArts")
  assert.deepEqual(Object.keys(registered.models).sort(), ids.slice().sort())
  for (const id of ids) {
    const session = await api(port, "/session", "POST", {})
    assert.equal(session.status, 200)
    assert.ok(session.body.id)
    const reply = await api(port, `/session/${session.body.id}/message`, "POST", {
      model: { providerID: "magpie", modelID: id },
      parts: [{ type: "text", text: "Return fixture ok" }],
    })
    assert.equal(reply.status, 200)
    assert.equal(reply.body.info?.error, undefined, JSON.stringify(reply.body.info?.error))
    assert.ok(reply.body.parts?.some((part) => part.type === "text" && part.text.includes("fixture ok")))
  }
  const after = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(after.provider.magpie.options.apiKey, "")
  assert.equal(after.provider.magpie.options.headers["x-api-key"], key)
  assert.equal(after.provider.magpie.models[ids[0]].options.reasoningEffort, "high")
  assert.ok(after.provider["migration-control"].options.apiKey.startsWith("enc:v4:"))
  assert.ok(received.every((request) => request.valid && !request.authorization))
  for (const id of ids) assert.ok(received.some((request) => request.model === id))
  assert.equal(received.find((request) => request.model === ids[0])?.reasoning_effort, "high")
  const logs = fs.readdirSync(path.join(home, "logs"), { recursive: true })
    .filter((file) => file.endsWith(".log"))
    .map((file) => fs.readFileSync(path.join(home, "logs", file), "utf8")).join("\n")
  // The control key proves credential migration ran; the gateway model's
  // empty apiKey must not fall back to CodeArts' legacy keychain lookup.
  assert.ok(!logs.includes("legacy credential absent, trying keychain"), logs)
})
