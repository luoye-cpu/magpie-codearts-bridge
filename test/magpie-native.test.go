package agent

// Run this file in Magpie's internal/agent test package using -overlay.
// It tests the shipped JavaScript with the real plugin loader and writer.
import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/yetone/magpie/internal/gateway"
	"github.com/yetone/magpie/internal/provider"
)

func TestCodeArtsNative(t *testing.T) {
	source := os.Getenv("CODEARTS_TEST_AGENT_FILE")
	if source == "" {
		t.Fatal("set CODEARTS_TEST_AGENT_FILE to the shipped codearts.agent.js")
	}
	js, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	read := func(t *testing.T, path string) map[string]any {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var v map[string]any
		if err := json.Unmarshal(b, &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	write := func(t *testing.T, path string, config any) {
		t.Helper()
		b, err := json.Marshal(config)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	newAgent := func(t *testing.T, before string) *Agent {
		t.Helper()
		home := pluggedHome(t, string(js))
		config := filepath.Join(home, ".codeartsdoer", "codearts-data", "codearts.json")
		if before != "" {
			var v any
			if err := json.Unmarshal([]byte(before), &v); err != nil {
				t.Fatal(err)
			}
			write(t, config, v)
		}
		a, err := Find("codearts")
		if err != nil {
			t.Fatal(err)
		}
		if a.Path != config || a.Field("provider") == nil || !a.ListsModels {
			t.Fatal("native connect-only Agent not loaded correctly")
		}
		if _, err := a.ConnectHow(); err != nil {
			t.Fatal(err)
		}
		if !a.Wired() || a.Check() != "" {
			t.Fatal("new connection is not healthy")
		}
		return a
	}
	magpie := func(t *testing.T, a *Agent) map[string]any {
		t.Helper()
		return read(t, a.Path)["provider"].(map[string]any)["magpie"].(map[string]any)
	}
	t.Run("preserve-sync-restore", func(t *testing.T) {
		const original = `{"logLevel":"INFO","lsp":{"go":{"disabled":true}},"model":"other/original","provider":{"other":{"name":"Keep me"},"magpie":{"npm":"original-sdk","name":"Original","options":{"baseURL":"http://original.invalid/v1","apiKey":"original-fixture","headers":{"x-user":"keep"},"deepseek/pro":{"displayEnabled":false,"custom":"restore-me"},"unrelated/model":{"displayEnabled":false}},"models":{"original":{"name":"Original model"}},"timeout":123}}}`
		a := newAgent(t, original)
		m := magpie(t, a)
		opts := m["options"].(map[string]any)
		if opts["baseURL"] != gateway.URL()+"/v1" || opts["apiKey"] != "" || opts["headers"].(map[string]any)["x-api-key"] != gateway.TokenFor("codearts") || opts["headers"].(map[string]any)["x-user"] != "keep" {
			t.Fatal("gateway credentials or user options lost")
		}
		if m["timeout"] != float64(123) || read(t, a.Path)["model"] != "other/original" {
			t.Fatal("user settings changed on connect")
		}
		if err := provider.Save(provider.Provider{ID: "deepseek", Name: "DeepSeek", Chat: "http://127.0.0.1:9/v1", Key: "fixture", Models: []string{"flash", "new.model"}}); err != nil {
			t.Fatal(err)
		}
		for sync := range 3 {
			if sync == 1 {
				config := read(t, a.Path)
				models := config["provider"].(map[string]any)["magpie"].(map[string]any)["models"].(map[string]any)
				entry := models["deepseek/flash"].(map[string]any)
				entry["options"] = map[string]any{"reasoningEffort": "high"}
				write(t, a.Path, config)
			}
			if err := a.Sync(); err != nil {
				t.Fatal(err)
			}
		}
		models := magpie(t, a)["models"].(map[string]any)
		if models["deepseek/new.model"] == nil || models["deepseek/pro"] != nil || models["deepseek/flash"] == nil {
			t.Fatal("catalog did not follow model additions and removals")
		}
		entry, _ := models["deepseek/flash"].(map[string]any)
		options, _ := entry["options"].(map[string]any)
		if options["reasoningEffort"] != "high" {
			t.Fatalf("CodeArts' selected reasoning effort was lost on catalog sync: %v", entry)
		}
		opts = magpie(t, a)["options"].(map[string]any)
		if opts["deepseek/new.model"].(map[string]any)["displayEnabled"] != true || opts["deepseek/flash"].(map[string]any)["displayEnabled"] != true {
			t.Fatal("model visibility entries are not keyed by exact model IDs")
		}
		if opts["deepseek/pro"].(map[string]any)["custom"] != "restore-me" || opts["unrelated/model"].(map[string]any)["displayEnabled"] != false {
			t.Fatal("removed model options or unrelated model options lost")
		}
		if err := provider.Save(provider.Provider{ID: "deepseek", Name: "DeepSeek", Chat: "http://127.0.0.1:9/v1", Key: "fixture", Models: []string{"pro", "new.model"}}); err != nil {
			t.Fatal(err)
		}
		if err := a.Sync(); err != nil {
			t.Fatal(err)
		}
		models = magpie(t, a)["models"].(map[string]any)
		if models["deepseek/flash"] != nil {
			t.Fatal("removed model's selected effort stayed in the managed catalog")
		}
		opts = magpie(t, a)["options"].(map[string]any)
		if opts["deepseek/pro"].(map[string]any)["displayEnabled"] != true || opts["deepseek/flash"] != nil {
			t.Fatal("re-added model was not enabled or removed model left options behind")
		}
		if err := a.Unwire(); err != nil {
			t.Fatal(err)
		}
		var want map[string]any
		json.Unmarshal([]byte(original), &want)
		if !reflect.DeepEqual(read(t, a.Path), want) || a.Wired() {
			t.Fatal("disconnect did not restore the original config")
		}
	})
	t.Run("empty-catalog", func(t *testing.T) {
		a := newAgent(t, `{"provider":{}}`)
		if err := provider.SetHiddenModels("codearts", []string{"deepseek/pro", "deepseek/flash"}); err != nil {
			t.Fatal(err)
		}
		if err := a.Sync(); err != nil {
			t.Fatal(err)
		}
		if len(magpie(t, a)["models"].(map[string]any)) != 0 {
			t.Fatal("last hidden model stayed in catalog")
		}
		if err := a.Unwire(); err != nil {
			t.Fatal(err)
		}
	})
	for _, before := range []string{`{}`, `{"provider":{}}`, `{"provider":{"magpie":{}}}`, `{"provider":{"magpie":{"options":{}}}}`, `{"provider":{"magpie":{"options":{"headers":{}}}}}`} {
		t.Run("restore-containers-"+before, func(t *testing.T) {
			a := newAgent(t, before)
			if err := a.Unwire(); err != nil {
				t.Fatal(err)
			}
			var want map[string]any
			json.Unmarshal([]byte(before), &want)
			if !reflect.DeepEqual(read(t, a.Path), want) {
				t.Fatal("empty objects were removed or left behind incorrectly")
			}
		})
	}
	t.Run("first-run-no-file", func(t *testing.T) {
		a := newAgent(t, "")
		if err := a.Unwire(); err != nil {
			t.Fatal(err)
		}
		if len(read(t, a.Path)) != 0 {
			t.Fatal("disconnect left provider scaffolding in new config")
		}
	})
	t.Run("endpoint-drift", func(t *testing.T) {
		a := newAgent(t, `{}`)
		config := read(t, a.Path)
		config["provider"].(map[string]any)["magpie"].(map[string]any)["options"].(map[string]any)["baseURL"] = "http://127.0.0.1:9/changed"
		write(t, a.Path, config)
		if a.Check() == "" {
			t.Fatal("manual endpoint change was not reported")
		}
		if err := a.Unwire(); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("preserve-settings-added-while-connected", func(t *testing.T) {
		a := newAgent(t, `{}`)
		config := read(t, a.Path)
		providers := config["provider"].(map[string]any)
		providers["other"] = map[string]any{"name": "Added later"}
		m := providers["magpie"].(map[string]any)
		m["whitelist"] = []any{"deepseek/flash"}
		m["options"].(map[string]any)["timeout"] = float64(12000)
		config["theme"] = "dark"
		write(t, a.Path, config)
		if err := a.Sync(); err != nil {
			t.Fatal(err)
		}
		if err := a.Unwire(); err != nil {
			t.Fatal(err)
		}
		want := map[string]any{
			"theme": "dark",
			"provider": map[string]any{
				"other": map[string]any{"name": "Added later"},
				"magpie": map[string]any{
					"whitelist": []any{"deepseek/flash"},
					"options":   map[string]any{"timeout": float64(12000)},
				},
			},
		}
		if !reflect.DeepEqual(read(t, a.Path), want) {
			t.Fatal("sync or disconnect lost user settings added while connected")
		}
	})
	for _, change := range []string{"key", "provider", "deleted"} {
		t.Run("respect-manual-"+change, func(t *testing.T) {
			a := newAgent(t, `{}`)
			config := read(t, a.Path)
			providers := config["provider"].(map[string]any)
			switch change {
			case "key":
				providers["magpie"].(map[string]any)["options"].(map[string]any)["headers"].(map[string]any)["x-api-key"] = "manual-fixture"
			case "provider":
				providers["magpie"] = map[string]any{"name": "User replacement"}
			case "deleted":
				delete(providers, "magpie")
			}
			write(t, a.Path, config)
			if a.Wired() {
				t.Fatal("manual provider replacement still appears connected")
			}
			if err := a.Sync(); err != nil {
				t.Fatal(err)
			}
			if err := a.Unwire(); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(read(t, a.Path), config) {
				t.Fatal("sync or disconnect overwrote a manual replacement")
			}
		})
	}
}
