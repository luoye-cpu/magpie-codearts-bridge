// CodeArts picks the active model in its own UI. Magpie owns the gateway
// fields and catalog in codearts.json and restores them on disconnect.

const PROVIDER = "magpie"

export const agent = {
  id: "codearts",
  name: "CodeArts Agent",
  icon: "https://www.huaweicloud.com/favicon.ico",
  bin: "codearts-agent",
  dir: "~/.codeartsdoer",
  config: "~/.codeartsdoer/codearts-data/codearts.json",
  format: "json",
  // Magpie also tracks newly created containers under these paths so a
  // disconnect can remove them if they are still empty.
  merge: ["provider.magpie.options.headers"],
  // CodeArts writes its per-model choices (its reasoning effort) into each
  // model's own entry, which Magpie rebuilds on a catalog sync: name where
  // those entries are so connect can carry the agent's choice forward.
  currentModelsFrom: "provider.magpie.models",
  ua: ["codearts-agent"],
  website: "https://www.huaweicloud.com/product/codearts.html",
  description: "Huawei Cloud CodeArts Agent on magpie's gateway.",
  descriptions: {
    zh: "让华为云码道 Agent 使用 magpie 网关中的模型。",
  },
  notice:
    "Restart CodeArts Agent after connecting or after magpie changes its model list to ensure the updated configuration is loaded.",
}

function modelEntry(model, currentModels) {
  const id = typeof model?.id === "string" ? model.id.trim() : ""
  if (!id) return null

  const entry = { name: model.name || id }
  const current = currentModels && Object.hasOwn(currentModels, id)
    ? currentModels[id] : null
  const options = current?.options
  // CodeArts writes a model's selected reasoning effort into its options.
  // Preserve that choice when Magpie refreshes the generated catalog.
  if (options && Object.hasOwn(options, "reasoningEffort")) {
    entry.options = { reasoningEffort: options.reasoningEffort }
  }
  const context = Number.isFinite(model.context) && model.context > 0 ? model.context : 0
  const output = Number.isFinite(model.output) && model.output > 0 ? model.output : 0
  // CodeArts requires both numbers; its own unknown-limit default is zero.
  if (context || output) {
    entry.limit = { context, output: context ? Math.min(output, context) : output }
  }
  if (model.images === true) {
    entry.modalities = { input: ["text", "image"], output: ["text"] }
  }
  const efforts = Array.isArray(model.efforts) ? model.efforts : []
  // OpenCode adds low/medium/high automatically for reasoning models.
  // Match Magpie's OpenCode writer: mark it only when it supports all three.
  if (["low", "medium", "high"].every((effort) => efforts.includes(effort))) {
    entry.reasoning = true
  }
  if (efforts.length) {
    entry.variants = Object.fromEntries(efforts.map((effort) => [
      effort, { reasoningEffort: effort },
    ]))
  }

  return [id, entry]
}

export function connect({ gateway, models, currentModels } = {}) {
  if (!gateway?.v1 || !gateway.key) {
    throw new Error("Choose a magpie gateway before connecting CodeArts Agent.")
  }

  const catalog = Object.fromEntries(
    (models || []).map((model) => modelEntry(model, currentModels)).filter(Boolean),
  )
  // CodeArts only registers models whose per-model option enables display.
  // Manage each option object so removed models leave no empty scaffolding.
  const visibility = Object.fromEntries(Object.keys(catalog).map((id) => [
    `provider.magpie.options.${id.replace(/[^a-zA-Z0-9_:\-\u0080-\uFFFF]/g, "\\$&")}`,
    { displayEnabled: true },
  ]))
  // CodeArts encrypts and rewrites apiKey, which would break Magpie's marker.
  // Clear a pre-existing one while connected and authenticate by header.
  return {
    "provider.magpie.npm": "@ai-sdk/openai-compatible",
    "provider.magpie.name": PROVIDER,
    "provider.magpie.options.baseURL": gateway.v1,
    "provider.magpie.options.apiKey": "",
    "provider.magpie.options.headers.x-api-key": gateway.key,
    "provider.magpie.models": catalog,
    ...visibility,
  }
}
