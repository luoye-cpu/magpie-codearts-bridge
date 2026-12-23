import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"
import { agent, connect } from "../codearts.agent.js"
import { configFromKeys } from "./support.js"

const gateway = { v1: "http://127.0.0.1:3425/v1", key: "fixture-key" }
const model = {
  id: "vendor/model-a",
  name: "Model A",
  context: 128000,
  output: 8192,
}

function provider(models = [model], endpoint = gateway) {
  return configFromKeys(connect({ gateway: endpoint, models })).provider.magpie
}

test("package declares a native, connect-only CodeArts Agent", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)))
  assert.equal(pkg["magpie"].agent, "./codearts.agent.js")
  assert.equal(pkg.main, undefined)
  assert.equal(agent.id, "codearts")
  assert.equal(agent.config, "~/.codeartsdoer/codearts-data/codearts.json")
  assert.equal(agent.format, "json")
  assert.equal(agent.model, undefined)
  assert.equal(agent.bin, "codearts-agent")
  // CodeArts keeps a model's chosen effort inside its entry, which Magpie
  // rebuilds on a catalog sync: the entries are under this key, beside the
  // merged headers key (Magpie reads it only when the module names it).
  assert.deepEqual(agent.merge, ["provider.magpie.options.headers"])
  assert.equal(agent.currentModelsFrom, "provider.magpie.models")
})

test("connection owns only provider.magpie and uses the supplied gateway", () => {
  const result = connect({ gateway, models: [model] })
  assert.ok(Object.keys(result).every((key) => key.startsWith("provider.magpie.")))
  assert.equal(result["provider.magpie.options.headers.x-api-key"], gateway.key)
  assert.equal(result["provider.magpie.options.apiKey"], "")
  assert.equal(result["provider.magpie.options.baseURL"], gateway.v1)
  const config = configFromKeys(result)
  assert.equal(config.provider.magpie.npm, "@ai-sdk/openai-compatible")
  assert.equal(config.provider.magpie.options.baseURL, gateway.v1)
  assert.deepEqual(config.provider.magpie.options.headers, { "x-api-key": gateway.key })
  assert.deepEqual(config.provider.magpie.options[model.id], { displayEnabled: true })
})

test("model IDs remain intact, including provider prefixes and dots", () => {
  const catalog = provider([
    model,
    { id: "vendor/model.v2", name: "Version 2" },
    { id: "other/model-a", name: "Another provider" },
  ]).models
  assert.deepEqual(Object.keys(catalog), [
    "vendor/model-a", "vendor/model.v2", "other/model-a",
  ])
  assert.deepEqual(catalog[model.id].limit, { context: 128000, output: 8192 })
  const options = provider([{ id: "vendor/model.v2" }]).options
  assert.deepEqual(options["vendor/model.v2"], { displayEnabled: true })
  assert.equal(options["vendor/model"], undefined)
})

test("catalog updates replace removed models and refresh names and limits", () => {
  const original = provider([model, { id: "vendor/removed" }])
  const updated = provider([
    { ...model, name: "Renamed", context: 256000, output: 16384 },
    { id: "vendor/added" },
  ], { v1: "http://127.0.0.1:5000/v1", key: "rotated-fixture-key" })
  assert.deepEqual(Object.keys(updated.models), [model.id, "vendor/added"])
  assert.equal(updated.models[model.id].name, "Renamed")
  assert.deepEqual(updated.models[model.id].limit, { context: 256000, output: 16384 })
  assert.equal(updated.options.baseURL, "http://127.0.0.1:5000/v1")
  assert.equal(updated.options.headers["x-api-key"], "rotated-fixture-key")
  assert.ok(original.models["vendor/removed"])
})

test("catalog refresh keeps CodeArts' selected effort for listed models only", () => {
  const currentModels = {
    [model.id]: { options: { reasoningEffort: "high", userOption: "ignore" } },
    "vendor/removed": { options: { reasoningEffort: "medium" } },
  }
  const updated = configFromKeys(connect({ gateway, models: [
    { ...model, efforts: ["low", "medium", "high"] },
    { id: "vendor/added" },
  ], currentModels })).provider.magpie

  assert.deepEqual(updated.models[model.id].options, { reasoningEffort: "high" })
  assert.equal(updated.models["vendor/removed"], undefined)
  assert.equal(updated.models["vendor/added"].options, undefined)
})

test("models without names use their model ID", () => {
  assert.equal(provider([{ id: "vendor/unnamed" }]).models["vendor/unnamed"].name,
    "vendor/unnamed")
})

test("incomplete limits use CodeArts' zero default without losing known limits", () => {
  for (const [limits, expected] of [
    [{}, undefined],
    [{ context: 128000 }, { context: 128000, output: 0 }],
    [{ output: 8192 }, { context: 0, output: 8192 }],
    [{ context: 128000, output: 0 }, { context: 128000, output: 0 }],
    [{ context: Infinity, output: 8192 }, { context: 0, output: 8192 }],
    [{ context: 128000, output: NaN }, { context: 128000, output: 0 }],
    [{ context: -1, output: 8192 }, { context: 0, output: 8192 }],
    [{ context: "128000", output: null }, undefined],
    [{ context: 4096, output: 8192 }, { context: 4096, output: 4096 }],
  ]) {
    const entry = provider([{ id: "vendor/limits", ...limits }]).models["vendor/limits"]
    assert.deepEqual(entry.limit, expected, JSON.stringify(limits))
  }
})

test("missing model entries are skipped without changing valid models", () => {
  const result = provider([null, undefined, {}, { id: "  " }, { id: 42 }, model])
  assert.deepEqual(Object.keys(result.models), [model.id])
})

test("missing gateway credentials fail before returning a configuration", () => {
  for (const endpoint of [undefined, {}, { v1: gateway.v1 }, { key: gateway.key }]) {
    assert.throws(() => connect({ gateway: endpoint, models: [model] }), /gateway/i)
  }
})

test("connection does not mutate Magpie input", () => {
  const frozenModel = Object.freeze({ ...model })
  const input = Object.freeze({
    gateway: Object.freeze({ ...gateway }),
    models: Object.freeze([frozenModel]),
  })
  assert.deepEqual(configFromKeys(connect(input)).provider.magpie.models[model.id], {
    name: model.name, limit: { context: model.context, output: model.output },
  })
})

test("removing the last visible model clears the managed catalog", () => {
  assert.deepEqual(provider([]).models, {})
  assert.deepEqual(configFromKeys(connect({ gateway })).provider.magpie.models, {})
})

test("vision and reasoning capabilities follow Magpie's catalog", () => {
  const catalog = provider([
    { ...model, images: true, efforts: ["low", "medium", "high", "xhigh"] },
    { id: "vendor/text", images: false, efforts: [] },
    { id: "vendor/switch", efforts: ["off", "high"] },
  ]).models
  assert.deepEqual(catalog[model.id].modalities, {
    input: ["text", "image"], output: ["text"],
  })
  assert.equal(catalog[model.id].reasoning, true)
  assert.deepEqual(catalog[model.id].variants.xhigh, { reasoningEffort: "xhigh" })
  assert.equal(catalog["vendor/text"].modalities, undefined)
  assert.equal(catalog["vendor/text"].reasoning, undefined)
  assert.equal(catalog["vendor/switch"].reasoning, undefined)
  assert.deepEqual(Object.keys(catalog["vendor/switch"].variants), ["off", "high"])
})
