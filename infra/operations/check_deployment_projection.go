// This standard-library regression consumes the actual Python INSPECT and SOURCE
// templates. It exercises Docker CLI's strict raw-JSON fallback and appended
// newline framing, not a Docker daemon.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"strings"
	"text/template"
)

type result struct {
	Name    string `json:"name"`
	Passed  bool   `json:"passed"`
	Refused bool   `json:"refused"`
}

func rendered(format string, value map[string]any) ([]byte, bool) {
	functions := template.FuncMap{"split": strings.Split, "json": func(value any) string {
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
	if err != nil {
		return nil, true
	}
	// Docker's TemplateInspector appends this byte after template execution on
	// both its typed path and strict raw-JSON fallback.
	output.WriteByte('\n')
	return output.Bytes(), false
}

func execute(format string, value map[string]any) (map[string]any, bool) {
	raw, refused := rendered(format, value)
	var decoded map[string]any
	if refused {
		return nil, true
	}
	err := json.Unmarshal(raw, &decoded)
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
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "actual_state_and_source_projection_arguments_required")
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
					passed = passed && len(decoded) == 12 && decoded["id"] == value["Id"] && decoded["state"] == "running"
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
	// Actual Docker29.4.2 containerd projection, run46967405258 artifact15654191228.
	// The index in Image alone is insufficient; retain its resolved OCI child.
	root := "sha256:e06d9734bcb38145d48a2cf4054ed6b7b6992b50eed9b72fb79e84c7a2a4218d"
	child := "sha256:90204d49f9f53877320d33e01ffd03294e8c6621d8d67cdd63ca73a4d96537b9"
	for _, name := range []string{"omitted", "null", "actual-containerd-child", "no-platform", "wrong-child", "wrong-platform", "wrong-case"} {
		value := fixture()
		value["Image"] = root
		var digest, platformOS, architecture any
		if name == "null" {
			value["ImageManifestDescriptor"] = nil
		} else if name != "omitted" {
			digest = child
			platformOS, architecture = "linux", "amd64"
			descriptor := map[string]any{"digest": child, "platform": map[string]any{"os": "linux", "architecture": "amd64"},
				"annotations": map[string]any{"private": "unexported-descriptor-annotation"}}
			switch name {
			case "no-platform":
				delete(descriptor, "platform")
				platformOS, architecture = nil, nil
			case "wrong-child":
				digest = "sha256:" + strings.Repeat("0", 64)
				descriptor["digest"] = digest
			case "wrong-platform":
				architecture = "arm64"
				descriptor["platform"].(map[string]any)["architecture"] = architecture
			case "wrong-case":
				descriptor = map[string]any{"Digest": child, "Platform": map[string]any{"OS": "linux", "Architecture": "amd64"}}
				digest, platformOS, architecture = nil, nil, nil
			}
			value["ImageManifestDescriptor"] = descriptor
		}
		raw, refused := rendered(actual, value)
		var decoded map[string]any
		passed := !refused && json.Unmarshal(raw, &decoded) == nil
		passed = passed && len(decoded) == 12 && decoded["imageId"] == root && decoded["manifestDigest"] == digest &&
			decoded["manifestOs"] == platformOS && decoded["manifestArchitecture"] == architecture &&
			!bytes.Contains(raw, []byte("unexported-descriptor-annotation"))
		results = append(results, result{"actual-manifest-" + name, passed, refused})
	}
	source := strings.Repeat("a", 40)
	sourceFormat := os.Args[2]
	legacySource := `{{range .Config.Env}}{{if eq (index (split . "=") 0) "GIT_SHA"}}{{println .}}{{end}}{{end}}`
	wirePattern := regexp.MustCompile(`\AGIT_SHA=[0-9a-f]{40}\n\z`)
	sourceCases := []struct {
		name     string
		env      []string
		accepted bool
	}{
		{"single-value", []string{"UNRELATED=unexported", "GIT_SHA=" + source}, true},
		{"lookalike-keys", []string{"GIT_SHA_EXTRA=unexported", "PREFIX_GIT_SHA=unexported", "GIT_SHA=" + source}, true},
		{"missing-value", []string{"UNRELATED=unexported"}, false},
		{"duplicate-same", []string{"GIT_SHA=" + source, "GIT_SHA=" + source}, false},
		{"duplicate-other", []string{"GIT_SHA=" + source, "GIT_SHA=" + strings.Repeat("b", 40)}, false},
		{"empty-value", []string{"GIT_SHA="}, false},
		{"bare-key", []string{"GIT_SHA"}, false},
		{"uppercase-value", []string{"GIT_SHA=" + strings.ToUpper(source)}, false},
		{"trailing-equals", []string{"GIT_SHA=" + source + "="}, false},
		{"trailing-newline", []string{"GIT_SHA=" + source + "\n"}, false},
		{"trailing-carriage-return", []string{"GIT_SHA=" + source + "\r"}, false},
		{"embedded-newline", []string{"GIT_SHA=" + source + "\nGIT_SHA=" + source}, false},
	}
	for _, item := range sourceCases {
		value := fixture()
		value["Config"].(map[string]any)["Env"] = item.env
		raw, failed := rendered(sourceFormat, value)
		accepted := !failed && wirePattern.Match(raw)
		passed := accepted == item.accepted
		if accepted {
			passed = passed && string(raw) == "GIT_SHA="+source+"\n"
		}
		results = append(results, result{"actual-source-" + item.name, passed, !accepted})
	}
	value := fixture()
	value["Config"].(map[string]any)["Env"] = []string{"GIT_SHA=" + source}
	raw, failed := rendered(legacySource, value)
	legacyFramingReproduced := !failed && string(raw) == "GIT_SHA="+source+"\n\n"
	results = append(results, result{"legacy-source-double-newline-control", legacyFramingReproduced, !wirePattern.Match(raw)})
	passed := len(results) == 32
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
