// This standard-library regression consumes the actual Python INSPECT template.
// It exercises Docker CLI's strict raw-JSON fallback, not a Docker daemon.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strings"
	"text/template"
)

type result struct {
	Name    string `json:"name"`
	Passed  bool   `json:"passed"`
	Refused bool   `json:"refused"`
}

func execute(format string, value map[string]any) (map[string]any, bool) {
	functions := template.FuncMap{"json": func(value any) string {
		raw, err := json.Marshal(value)
		if err != nil {
			panic(err)
		}
		return string(raw)
	}}
	tmpl, err := template.New("").Option("missingkey=error").Funcs(functions).Parse(format)
	var output bytes.Buffer
	if err == nil {
		err = tmpl.Execute(&output, value)
	}
	var decoded map[string]any
	if err == nil {
		err = json.Unmarshal(output.Bytes(), &decoded)
	}
	return decoded, err != nil
}

func fixture() map[string]any {
	return map[string]any{
		"Id": strings.Repeat("a", 64), "Image": "sha256:" + strings.Repeat("b", 64), "RestartCount": 0,
		"Config": map[string]any{"Image": "owned:tag", "Labels": map[string]any{
			"com.docker.compose.project": "owned", "com.docker.compose.service": "iam"}},
		"State": map[string]any{"Status": "running", "StartedAt": "2026-12-01T00:00:00Z"},
	}
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "actual_projection_argument_required")
		os.Exit(1)
	}
	actual := os.Args[1]
	legacy := `{"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}}`
	var results []result
	for _, health := range []string{"omitted", "null", "healthy", "unhealthy", "starting"} {
		for _, control := range []bool{true, false} {
			value := fixture()
			var expected any
			if health == "null" {
				value["State"].(map[string]any)["Health"] = nil
			} else if health != "omitted" {
				expected = health
				value["State"].(map[string]any)["Health"] = map[string]any{"Status": health}
			}
			format, name := actual, "actual-"+health
			if control {
				format, name = legacy, "legacy-control-"+health
			}
			decoded, refused := execute(format, value)
			wantRefused := control && health == "omitted"
			passed := refused == wantRefused
			if !refused {
				passed = passed && decoded["health"] == expected
				if !control {
					passed = passed && len(decoded) == 9 && decoded["id"] == value["Id"] && decoded["state"] == "running"
				}
			}
			results = append(results, result{name, passed, refused})
		}
	}
	for _, name := range []string{"missing-required-state", "missing-health-status"} {
		value := fixture()
		if name == "missing-required-state" {
			delete(value["State"].(map[string]any), "Status")
		} else {
			value["State"].(map[string]any)["Health"] = map[string]any{"Unexpected": true}
		}
		_, refused := execute(actual, value)
		results = append(results, result{"actual-" + name, refused, refused})
	}
	passed := len(results) == 12
	for _, row := range results {
		passed = passed && row.Passed
	}
	json.NewEncoder(os.Stdout).Encode(map[string]any{"contract": "accesslobby.deployment-projection-template.v1",
		"passed": passed, "goVersion": runtime.Version(), "cases": results,
		"realDockerRuntime": false, "scope": "actual Go strict template evaluation on owned JSON fixtures"})
	if !passed {
		os.Exit(1)
	}
}
