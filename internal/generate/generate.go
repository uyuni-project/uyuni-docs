// Package generate produces the config files that Antora and Asciidoctor-PDF require.
package generate

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"text/template"

	"github.com/uyuni-project/uyuni-docs/docbuild/internal/config"
)

// templateData is the data passed to all templates.
type templateData struct {
	Product    string
	Output     string
	Lang       config.Language
	P          config.Product
	Out        config.Output
	Cfg        *config.Config
	ContentDir string // e.g. en/modules (for antora.yml nav paths)
}

// englishEditURLPattern is the GitHub page a reader opens to propose a
// change. Antora fills {refname} and {path}. {path} is the generated
// translations/en copy; the UI rewrites that to the English source under en/.
const englishEditURLPattern = "https://github.com/uyuni-project/uyuni-docs/edit/{refname}/{path}"

// englishEditURL returns an edit link for the public English sites only.
// Translated builds and the embedded Web UI do not get one, so those pages
// cannot offer a link into ja, ko, or zh_CN.
func englishEditURL(outputName, langCode string) string {
	if langCode != "en" {
		return ""
	}
	switch outputName {
	case "mlm-dsc", "uyuni-website":
		return englishEditURLPattern
	default:
		return ""
	}
}

// resolveExtensionPaths anchors repository-relative extension entries ("./" or
// ".") at repoRoot, and leaves package names untouched.
//
// Antora resolves an extension request relative to the playbook directory, and
// the generated playbooks live in translations/{lang}/. A relative entry would
// therefore resolve inside the translations tree instead of the repository.
func resolveExtensionPaths(repoRoot string, exts []string) []string {
	if len(exts) == 0 {
		return nil
	}
	resolved := make([]string, len(exts))
	for i, ext := range exts {
		switch {
		case ext == ".":
			resolved[i] = repoRoot
		case strings.HasPrefix(ext, "./"):
			resolved[i] = filepath.Join(repoRoot, ext[2:])
		default:
			resolved[i] = ext
		}
	}
	return resolved
}

// SiteYML generates translations/{lang}/{output}.site.yml.
func SiteYML(cfg *config.Config, productName, outputName, langCode, repoRoot string) error {
	lang, err := cfg.LanguageByCode(langCode)
	if err != nil {
		return err
	}
	product, ok := cfg.Products[productName]
	if !ok {
		return fmt.Errorf("product %q not found", productName)
	}
	out, ok := product.Outputs[outputName]
	if !ok {
		return fmt.Errorf("output %q not found in product %q", outputName, productName)
	}

	// Canonical URL: append /{lang}/ unless URL is bare "/"
	siteURL := out.Site.URL
	if siteURL != "/" && !strings.HasSuffix(siteURL, "/") {
		siteURL += "/"
	}
	if siteURL != "/" {
		siteURL += langCode + "/"
	}

	// Absolute bundle URL — Antora resolves relative paths from the playbook
	// directory (translations/{lang}/). Using absolute paths avoids any need to
	// copy the branding tree into the translations tree.
	bundleURL := product.UI.Bundle
	if strings.HasPrefix(bundleURL, "./") {
		bundleURL = filepath.Join(repoRoot, bundleURL[2:])
	}

	// Substitute {lang} and make absolute for supplemental_files.
	supp := strings.ReplaceAll(out.SupplementalFiles, "{lang}", langCode)
	if strings.HasPrefix(supp, "./") {
		supp = filepath.Join(repoRoot, supp[2:])
	} else if !filepath.IsAbs(supp) {
		supp = filepath.Join(repoRoot, supp)
	}

	data := struct {
		templateData
		SiteURL            string
		OutputDir          string
		StartPath          string
		BundleURL          string
		SupplementalFiles  string
		RepoRoot           string
		EditURL            string
		AntoraExtensions   []string
		AsciidocExtensions []string
	}{
		templateData: templateData{
			Product: productName,
			Output:  outputName,
			Lang:    lang,
			P:       product,
			Out:     out,
			Cfg:     cfg,
		},
		SiteURL:            siteURL,
		OutputDir:          filepath.Join(repoRoot, "build", langCode),
		StartPath:          filepath.Join("translations", langCode),
		BundleURL:          bundleURL,
		SupplementalFiles:  supp,
		RepoRoot:           repoRoot,
		EditURL:            englishEditURL(outputName, langCode),
		AntoraExtensions:   resolveExtensionPaths(repoRoot, cfg.Antora.Extensions),
		AsciidocExtensions: resolveExtensionPaths(repoRoot, cfg.AsciidocExtensions),
	}

	outPath := filepath.Join(repoRoot, "translations", langCode, outputName+".site.yml")
	return renderTemplate("site.yml.tmpl", siteYMLTemplate, data, outPath)
}

// AntoraYML generates translations/{lang}/antora.yml.
//
// Antora requires the component descriptor to carry the name antora.yml at the
// root of the content start path. SiteYML sets that path to translations/{lang},
// which holds no product, so the two products overwrite each other. Every caller
// must therefore run this generator for its own product immediately before it
// starts Antora. The draft:* and validate:* tasks in Taskfile.yml do this. For
// the same reason, All does not call this generator: a run for each product
// leaves one file with the names of whichever product ran last. A per-product
// start path would end the collision, at the cost of a content tree for each
// product.
func AntoraYML(cfg *config.Config, productName, langCode, repoRoot, contentDir string) error {
	lang, err := cfg.LanguageByCode(langCode)
	if err != nil {
		return err
	}
	product, ok := cfg.Products[productName]
	if !ok {
		return fmt.Errorf("product %q not found", productName)
	}

	data := templateData{
		Product:    productName,
		Lang:       lang,
		P:          product,
		Cfg:        cfg,
		ContentDir: contentDir,
	}

	outPath := filepath.Join(repoRoot, "translations", langCode, "antora.yml")
	return renderTemplate("antora.yml.tmpl", antoraYMLTemplate, data, outPath)
}

// EntitiesAdoc generates a self-contained
// translations/{lang}/branding/pdf/entities-{product}.adoc for a
// product/language pair. Locale attributes from branding/locale/attributes-{lang}.adoc
// are inlined so the file has no external dependencies.
//
// The filename carries the product because both products share the language
// tree: a single entities.adoc meant whichever product generated last won, so
// a build could silently ship the other product's names. The nav files select
// the right one through the entities-product attribute, which the pdf task
// passes to asciidoctor-pdf.
func EntitiesAdoc(cfg *config.Config, productName, langCode, repoRoot string) error {
	lang, err := cfg.LanguageByCode(langCode)
	if err != nil {
		return err
	}
	product, ok := cfg.Products[productName]
	if !ok {
		return fmt.Errorf("product %q not found", productName)
	}

	// Read locale attributes for this language (branding/locale/attributes-{lang}.adoc).
	// Missing file is not an error — English is the default.
	localeAttrs, err := readLocaleAttributes(repoRoot, langCode)
	if err != nil {
		return err
	}

	data := struct {
		templateData
		LocaleAttrs string
	}{
		templateData: templateData{
			Product: productName,
			Lang:    lang,
			P:       product,
			Cfg:     cfg,
		},
		LocaleAttrs: localeAttrs,
	}

	outPath := filepath.Join(repoRoot, "translations", langCode, "branding", "pdf",
		fmt.Sprintf("entities-%s.adoc", productName))
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return fmt.Errorf("mkdir %s: %w", filepath.Dir(outPath), err)
	}
	return renderTemplate("entities.adoc.tmpl", entitiesTemplate, data, outPath)
}

// readLocaleAttributes reads branding/locale/attributes-{lang}.adoc and returns
// its content as a string, stripping the leading comment line.
func readLocaleAttributes(repoRoot, langCode string) (string, error) {
	path := filepath.Join(repoRoot, "branding", "locale", fmt.Sprintf("attributes-%s.adoc", langCode))
	buf, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("reading locale attributes %s: %w", path, err)
	}
	// Strip leading comment line (starts with //)
	content := string(buf)
	if idx := strings.Index(content, "\n"); idx >= 0 && strings.HasPrefix(content, "//") {
		content = content[idx+1:]
	}
	return strings.TrimRight(content, "\n"), nil
}

// All runs the generators that write to a path of their own, for every
// language and product in cfg. It does not write antora.yml, which has one
// path for the two products. See AntoraYML.
func All(cfg *config.Config, repoRoot string) error {
	// Write the embedded xref-converter Ruby extension alongside the binary.
	xrefDest := filepath.Join(repoRoot, ".bin", "xref-converter.rb")
	if err := WriteXrefExtension(xrefDest); err != nil {
		return err
	}

	for productName, product := range cfg.Products {
		for _, lang := range cfg.Languages {
			// Create output directory
			dir := filepath.Join(repoRoot, "translations", lang.Code)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return fmt.Errorf("mkdir %s: %w", dir, err)
			}

			// entities-{product}.adoc
			if err := EntitiesAdoc(cfg, productName, lang.Code, repoRoot); err != nil {
				return fmt.Errorf("gen entities-%s.adoc [%s]: %w", productName, lang.Code, err)
			}

			// site.yml per output
			for outputName := range product.Outputs {
				if err := SiteYML(cfg, productName, outputName, lang.Code, repoRoot); err != nil {
					return fmt.Errorf("gen site.yml [%s/%s/%s]: %w", productName, outputName, lang.Code, err)
				}
			}
		}
	}
	return nil
}

// yamlValue formats an AsciiDoc attribute for the Antora playbook.
//
// Antora parses that playbook as YAML 1.1, then turns numbers into strings.
// An unquoted 2026.10 is the number 2026.1, so the published site drops the
// trailing zero. Quote only strings whose default numeric form would not
// round-trip. Other strings, including "true" and "false", stay bare so
// ifeval::[{mlm-content} == true] keeps its current meaning.
func yamlValue(v any) string {
	s, ok := v.(string)
	if !ok {
		return fmt.Sprint(v)
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || strconv.FormatFloat(f, 'f', -1, 64) == s {
		return s
	}
	return strconv.Quote(s)
}

func renderTemplate(name, tmplText string, data any, outPath string) error {
	tmpl, err := template.New(name).Funcs(template.FuncMap{
		"yamlValue": yamlValue,
	}).Parse(tmplText)
	if err != nil {
		return fmt.Errorf("parsing template %s: %w", name, err)
	}
	var buf bytes.Buffer
	if err := tmpl.Execute(&buf, data); err != nil {
		return fmt.Errorf("executing template %s: %w", name, err)
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return err
	}
	return atomicWriteFile(outPath, buf.Bytes(), 0o644)
}
