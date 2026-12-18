# magpie CodeArts Bridge

An OpenCode-compatible magpie plugin that keeps Huawei Cloud CodeArts Agent's
IDE model picker synchronized with the models served by magpie.

The plugin reads `GET <gateway>/v1/models` and writes the result to CodeArts'
OpenCode-fork kernel configuration:

```text
%USERPROFILE%\.codeartsdoer\codearts-data\codearts.json
```

It only owns the `provider.magpie` entry. Other providers and settings in the
file are preserved.

## Install

In magpie, open **Plugins** and add this repository, or run:

```text
magpie plugin add github:luoye-cpu/magpie-codearts-bridge
```

Restart magpie after installing the plugin. CodeArts Agent rereads its model
configuration while it runs; if its picker is already open, close and reopen
the picker.

## Configuration

The plugin uses the standard local magpie gateway by default:

```text
MAGPIE_CODEARTS_GATEWAY=http://127.0.0.1:3425
MAGPIE_CODEARTS_KEY=magpie-codearts
```

Set these in the environment visible to magpie before starting it. The
gateway value may include `/v1`; the plugin normalizes it. The key is sent as
the gateway's Bearer token and is also written into CodeArts' provider entry.

Optional settings:

```text
MAGPIE_CODEARTS_ONLY=atomcode/,trae-cn/
MAGPIE_CODEARTS_INTERVAL_MS=300000
```

`MAGPIE_CODEARTS_ONLY` limits entries by model-id prefix. The polling interval
has a 30-second minimum and defaults to five minutes. A sync also runs when
the plugin loads.

To remove the entry on the next plugin load, set:

```text
MAGPIE_CODEARTS_BRIDGE=off
```

Removing or disabling a plugin cannot run code after it is gone, so use that
switch before removing it if you want it to clean up `provider.magpie`. You
can also remove that one provider entry manually; the plugin never owns the
rest of CodeArts' file.

## License

MIT. See [LICENSE](LICENSE).
