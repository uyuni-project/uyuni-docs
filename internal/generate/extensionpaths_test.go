package generate

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/uyuni-project/uyuni-docs/docbuild/internal/config"
)

func TestResolveExtensionPaths(t *testing.T) {
	root := "/repo"
	got := resolveExtensionPaths(root, []string{
		"@antora/lunr-extension",
		"./lib/antora/xref-titles.js",
		".",
		"@asciidoctor/tabs",
	})
	want := []string{
		"@antora/lunr-extension",
		"/repo/lib/antora/xref-titles.js",
		"/repo",
		"@asciidoctor/tabs",
	}
	if len(got) != len(want) {
		t.Fatalf("resolveExtensionPaths returned %d entries, want %d: %v", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("resolveExtensionPaths[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestResolveExtensionPathsKeepsEmptyInputEmpty(t *testing.T) {
	if got := resolveExtensionPaths("/repo", nil); got != nil {
		t.Errorf("resolveExtensionPaths(nil) = %v, want nil", got)
	}
}

func TestSiteYMLAnchorsRelativeExtensionPaths(t *testing.T) {
	repo := t.TempDir()
	cfg := &config.Config{
		Languages:          []config.Language{{Code: "en"}},
		Antora:             config.AntoraConfig{Extensions: []string{"@antora/lunr-extension", "./lib/antora/xref-titles.js"}},
		AsciidocExtensions: []string{"@asciidoctor/tabs"},
		Products: map[string]config.Product{
			"uyuni": {
				Antora: config.AntoraProduct{Name: "uyuni", Title: "Uyuni"},
				UI:     config.UIConfig{Bundle: "./branding/default-ui/uyuni/ui-bundle.zip"},
				Outputs: map[string]config.Output{
					"uyuni-website": {
						Site:              config.OutputSite{Title: "Uyuni", URL: "https://example.org/", StartPage: "uyuni::index.adoc"},
						SupplementalFiles: "./branding/supplemental-ui/uyuni/uyuni-2023",
					},
				},
			},
		},
	}

	if err := SiteYML(cfg, "uyuni", "uyuni-website", "en", repo); err != nil {
		t.Fatalf("SiteYML: %v", err)
	}
	body, err := os.ReadFile(filepath.Join(repo, "translations", "en", "uyuni-website.site.yml"))
	if err != nil {
		t.Fatalf("read playbook: %v", err)
	}
	text := string(body)
	absolute := filepath.Join(repo, "lib", "antora", "xref-titles.js")
	if !strings.Contains(text, "'"+absolute+"'") {
		t.Errorf("playbook does not anchor the extension at the repository root\n%s", text)
	}
	if !strings.Contains(text, "'@antora/lunr-extension'") {
		t.Errorf("playbook lost the package extension entry\n%s", text)
	}
	if strings.Contains(text, "'./lib/antora/xref-titles.js'") {
		t.Errorf("playbook kept the repository-relative entry\n%s", text)
	}
	if !strings.Contains(text, "'@asciidoctor/tabs'") {
		t.Errorf("playbook lost the AsciiDoc extension entry\n%s", text)
	}
}
