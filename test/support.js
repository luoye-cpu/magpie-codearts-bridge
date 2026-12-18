// Materialize Magpie's returned key paths for the CodeArts schema check.
// Ownership, restoration and drift are tested with Magpie's real Go writer.
export function configFromKeys(keys) {
  const config = {}
  for (const [key, value] of Object.entries(keys)) {
    const parts = key.match(/(?:\\.|[^.])+/g).map((part) => part.replace(/\\(.)/g, "$1"))
    const leaf = parts.pop()
    let target = config
    for (const part of parts) target = target[part] ??= {}
    target[leaf] = value
  }
  return config
}
