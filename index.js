// codearts-bridge: a magpie plugin that keeps the Huawei Cloud CodeArts
// Agent IDE's model picker on the magpie gateway.
//
// The IDE's kernel (an OpenCode fork) lists the models of the providers in
// ~/.codeartsdoer/codearts-data/codearts.json, OpenCode's provider shape.
// While this plugin is installed, every time magpie starts (and periodically
// while it runs) the gateway's model list is written there as provider
// "magpie", so the picker follows what magpie serves, with no manual step.
//
// The rest of the file, and the other providers in it, are left as the IDE
// wrote them. Set MAGPIE_CODEARTS_BRIDGE=off before a final plugin run to
// have the plugin take its entry out.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PROVIDER = "magpie"

function configPath() {
  const home = process.env.MAGPIE_CODEARTS_HOME || os.homedir()
  return path.join(home, ".codeartsdoer", "codearts-data", "codearts.json")
}

// gatewayURL is the magpie gateway to read the model list from. magpie's
// gateway answers /v1/models on the loopback without a key.
function gatewayURL() {
  return (process.env.MAGPIE_CODEARTS_GATEWAY || "http://127.0.0.1:3425")
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "")
}

function apiKey() {
  return process.env.MAGPIE_CODEARTS_KEY || "magpie-codearts"
}

// onlyIds is a comma-separated allowlist of id prefixes, from
// MAGPIE_CODEARTS_ONLY, empty for every model.
function onlyIds() {
  return (process.env.MAGPIE_CODEARTS_ONLY || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

async function fetchModels() {
  const headers = {}
  if (apiKey()) headers.authorization = `Bearer ${apiKey()}`
  const res = await fetch(gatewayURL() + "/v1/models", { headers })
  if (!res.ok) throw new Error(`${gatewayURL()}/v1/models answered ${res.status}`)
  const list = await res.json()
  const only = onlyIds()
  const models = {}
  for (const m of list.data ?? []) {
    if (only.length && !only.some((p) => (m.id || "").startsWith(p))) continue
    const e = { name: m.magpie_label || m.display_name || m.id }
    const context = Number(m.context_window)
    const output = Number(m.max_output_tokens)
    if (context > 0) {
      const limit = { context }
      if (output > 0) limit.output = output
      e.limit = limit
    }
    models[m.id] = e
  }
  return models
}

async function bridge() {
  const p = configPath()
  if (process.env.MAGPIE_CODEARTS_BRIDGE === "off") {
    let doc
    try {
      doc = JSON.parse(fs.readFileSync(p, "utf8"))
    } catch (e) {
      if (e?.code === "ENOENT") return
      throw e
    }
    if (doc.provider?.[PROVIDER]) {
      delete doc.provider[PROVIDER]
      writeConfig(p, doc)
      console.error(`[codearts-bridge] provider ${PROVIDER} taken out of ${p}`)
    }
    return
  }
  const models = await fetchModels()
  if (!Object.keys(models).length) throw new Error(`the gateway at ${gatewayURL()} listed no model`)
  let doc = {}
  try {
    doc = JSON.parse(fs.readFileSync(p, "utf8"))
  } catch (e) {
    if (e?.code !== "ENOENT") throw e
    // no file yet: start one, the kernel makes the folder at install
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(`${p} is not a JSON object`)
  }
  doc.$schema = doc.$schema || "https://opencode.ai/config.json"
  if (doc.provider === undefined) doc.provider = {}
  if (!doc.provider || typeof doc.provider !== "object" || Array.isArray(doc.provider)) {
    throw new Error(`${p} has a non-object provider field`)
  }
  const provider = {
    npm: "@ai-sdk/openai-compatible",
    name: PROVIDER,
    options: { baseURL: gatewayURL() + "/v1", apiKey: apiKey() },
    models,
  }
  if (JSON.stringify(doc.provider[PROVIDER]) === JSON.stringify(provider)) return
  doc.provider[PROVIDER] = provider
  fs.mkdirSync(path.dirname(p), { recursive: true })
  writeConfig(p, doc)
  console.error(`[codearts-bridge] ${Object.keys(models).length} models written to ${p}`)
}

function writeConfig(p, doc) {
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + "\n", "utf8")
}

let syncing
function sync() {
  if (!syncing) {
    syncing = bridge().finally(() => {
      syncing = undefined
    })
  }
  return syncing
}

function intervalMs() {
  const n = Number(process.env.MAGPIE_CODEARTS_INTERVAL_MS || 300000)
  return Number.isFinite(n) ? Math.max(n, 30000) : 300000
}

export const CodeartsBridge = async () => {
  const timer = setInterval(() => {
    sync().catch((e) => console.error(`[codearts-bridge] ${e?.message ?? e}`))
  }, intervalMs())
  timer.unref?.()
  return {
    // The config hook runs when magpie loads the plugin. The timer covers
    // model additions and removals while magpie stays open.
    config: async () => {
      await sync().catch((e) => {
        console.error(`[codearts-bridge] ${e?.message ?? e}`)
      })
    },
  }
}

export default CodeartsBridge
