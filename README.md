# magpie CodeArts Agent

An OpenCode-compatible **native magpie Agent plugin** for Huawei Cloud CodeArts
Agent. It connects CodeArts Agent to magpie's gateway and keeps the provider
model catalog synchronized through Magpie's normal Agent wiring.

Magpie manages `npm`, `name`, `models`, `options.baseURL`, `options.apiKey`,
`options.headers.x-api-key` and each offered model's `options[modelID]` object
under `provider.magpie` in CodeArts' OpenCode-compatible configuration. Other
providers, options, headers and settings are preserved. Managed fields are
saved and restored when CodeArts Agent is disconnected.

While connected, per-model option objects are replaced with
`{displayEnabled: true}` so CodeArts registers the models. Their previous
contents return when a model leaves the catalog or the Agent is disconnected;
edits made inside those managed objects while connected are not retained.
The gateway key is sent in `x-api-key`, and `options.apiKey` is temporarily
cleared to avoid CodeArts' credential migration breaking model synchronization.

A model's entry carries the reasoning effort CodeArts saves when the user picks
one (`options.reasoningEffort`). Magpie rebuilds each entry on a catalog sync,
so the Agent names `currentModelsFrom: "provider.magpie.models"`: Magpie hands
`connect` the entries the file holds now, and an entry for a model still in the
catalog keeps that choice. Removal still follows the catalog.

```text
%USERPROFILE%\.codeartsdoer\codearts-data\codearts.json
```

The model list is regenerated during Magpie's normal Agent sync when the models
supplied to this Agent change; no plugin-side polling timer or environment
variable is needed.
For a model that remains in the catalog, a reasoning effort selected in
CodeArts is retained when Magpie refreshes that model's entry. A removed model
is removed from the managed catalog as before.

## Install

In Magpie, open **Plugins → Discover → Add**, enter this repository, or run:

```text
magpie plugin add github:luoye-cpu/magpie-codearts-bridge
```

After installing, open **Agents**, find **CodeArts Agent**, and turn it on.
Magpie will write the gateway and current model catalog. Restart CodeArts
Agent to ensure it loads the new provider, then pick a model inside CodeArts.

For an existing installation, run `magpie plugin update`, then connect CodeArts
Agent on the Agents page. This command updates all installed plugins.
Version 0.2.0 replaces the old polling bridge with a native Agent; the old
bridge entry becomes part of the configuration saved at
the first native connection. Disconnect restores that state, which can still
include the old gateway entry. The old bridge did not save earlier settings.

## Automatic updates

Once CodeArts Agent is connected, Magpie updates its provider catalog during
the normal Agent sync when the model list supplied to this Agent changes.
CodeArts Agent may need to be restarted or have its configuration reloaded to
read those changes.

There is no separate gateway URL, key, allowlist, or polling interval to
configure. The connection uses the gateway URL and per-Agent key supplied by
Magpie.

## Disconnect

Turn off or disconnect **CodeArts Agent** from Magpie's Agents page. Magpie
restores the managed fields to their values before the native connection.
It removes fields and empty containers that were created for the connection.

## Local validation

From a source checkout, use Node.js 20 or later:

```text
npm run check
npm test
```

To include the installed CodeArts kernel's real configuration validation,
GUI model registration, credential migration and requests to a local fake
gateway, set `CODEARTS_TEST_KERNEL` to its executable before running `npm test`.
These tests use isolated temporary homes, fake credentials and a temporary
encryption store; they do not send requests to a model service or use the OS
keychain. Without this variable, the two kernel tests are reported as skipped.

The Magpie lifecycle tests in `test/magpie-native.test.go` can run against a
Magpie v0.1.6651 source checkout using Go's `-overlay` option. Map that file to
`internal/agent/codearts_native_test.go`, set `CODEARTS_TEST_AGENT_FILE` to the
absolute path of `codearts.agent.js`, then run:

```text
go test -tags nogui -overlay <overlay.json> ./internal/agent -run TestCodeArts -count=1
```

Those tests use Magpie's real module loader, config writer, drift checks,
catalog sync and disconnect restoration in temporary homes.

## License

MIT. See [LICENSE](LICENSE).
