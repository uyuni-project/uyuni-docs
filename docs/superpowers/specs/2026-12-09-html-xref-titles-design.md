# HTML xref titles: design

**Date:** 2026-12-09
**Status:** implemented
**Branch:** `html-xref-titles`
**Antora version in use:** 3.2.3 (`npx antora`)

## 1. Problem

An interdocument xref that carries a fragment and no label renders in HTML with
the raw resource reference as its link text:

```
xref:administration:ssl-certs.adoc#ssl-certs-podman-secrets[]
  → <a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">administration:ssl-certs.adoc#ssl-certs-podman-secrets</a>
```

The cause is in Antora, not Asciidoctor. Antora's converter resolves link text
only for page-level references, in
`@antora/asciidoc-loader/lib/xref/convert-resource-ref.js`:

```js
if (family === 'page' && !hash) {
  content = resource.asciidoc?.[...'xreftext'] || resourceSpec
} else {
  content = resourceSpec + hash      // fragment case: raw refspec as label
}
```

The same call site splits the fragment off before resolving, which is worth
remembering: `contentCatalog.resolveResource` must be called with the bare
resource spec, as `convert-resource-ref.js` does with
`refSpec.substring(0, hash)`.

Only xrefs that carry a `path` attribute reach that resolver at all
(`@antora/asciidoc-loader/lib/converter/html5.js`), so same-page references are
unaffected and already show their section title.

Some numbers for `en/`, measured on 2026-12-09:

| quantity | value |
| --- | --- |
| `xref:…adoc#…[]` occurrences (grep over `en/`) | 108 |
| of those, in page content (measured script) | 103 |
| resolvable by a naive source scan (anchor followed by a heading in the same file) | 92 |
| verified to have a real title in converted output but not by the naive scan | 3 |
| verified to be dead anchors (link is broken today) | 3 |
| unclassified remainder | 5 |
| pages / headings in `en/modules` | 667 / ~1783 |

PDF output has the mirror-image problem and solves it differently: a
project-specific Asciidoctor-PDF extension (`internal/generate/xrefext.go`,
written to `.bin/xref-converter.rb`, loaded only at `Taskfile.yml:494`) renders
bold breadcrumbs, and where no title is available it *humanises the identifier*
(`title_case`), which yields `Ssl Certs`, `Mlm`, `Ssl Certs Podman Secrets`. That
behaviour is out of scope here and tracked separately; see §5 for the artifact
that will eventually let the PDF side use real titles too.

## 2. Goals and non-goals

Goals:

1. An empty-label interdocument xref with a fragment renders as
   `guide › page › section`, all three segments taken from real titles, and
   drops the leading segments the reader already has: the guide when the link
   stays in its module, the page when it stays on its page.
2. Localized builds get localized titles with no additional work.
3. No title is ever synthesised from an identifier.
4. A target whose title cannot be found keeps today's raw text, so a broken
   link stays visibly broken, and is reported once per build.
5. The build additionally writes a title map (§5) that a future PDF change can
   consume, producing it in the same pass that resolves the HTML.

Non-goals:

- Any change to PDF output.
- Repairing the dead anchors listed in §1 (content work, not tooling).
- Page-level xrefs, same-page xrefs, or xrefs with an explicit label.
- `[[id,reftext]]` support: the repository contains zero instances today
  (§7).
- Configurable breadcrumb styling, `xrefstyle`, or nested navigation.

## 3. Behaviour

### 3.1 Rendered form

Separator is ` › ` — U+203A with a space on each side, matching the caret the
PDF theme emits.

```
xref:administration:ssl-certs.adoc#ssl-certs-podman-secrets[]
  → Administration Guide › SSL Certificates › Podman secrets

xref:installation-and-upgrade:network-requirements.adoc#ports[]
  → Installation and Upgrade Guide › Network Requirements › Required network ports

xref:installation-and-upgrade:container-deployment/mlm/server-deployment-mlm.adoc#deploy-mlm-server-micro[]
  → Installation and Upgrade Guide › SUSE Multi-Linux Manager 5.2 Server Deployment › Prepare SL Micro 6.2 Host
```

Note what these examples establish. The second one is what the PDF heuristic
renders as `Ports`, from the anchor id — the real section is called *Required
network ports*. The third is the case no source scan can resolve: the anchor is
followed by `ifndef::backend-pdf[]` and then `include::…[leveloffset=+1]`, so the
title lives in a partial; reading converted output resolves it. Its page title
also shows that a segment can be long, because the source title carries product
and version attributes — accepted, since it is the same string Antora already
prints for a page-level xref to that page.

Inline markup inside a section heading is preserved, because section segments
are HTML fragments joined verbatim: a heading using `code` stays `code` inside
the link. Page segments come from `xreftext`, which Antora stores as converted HTML, so
it is reinserted as is and converted to plain text only for the title map. The
guide segment is raw nav text and is HTML-escaped when it is inserted, and a
guide title that still contains attribute references or AsciiDoc markup is
treated as missing. Links, inline anchors and footnote markers inside a heading
are unwrapped or dropped, because the title ends up inside the xref's own link.

### 3.2 Resolution rules

| target state | rendered text |
| --- | --- |
| fragment resolved, link leaves its module, module has a guide title | `guide › page › section` |
| fragment resolved, link leaves its module, module has no guide title | `page › section` |
| fragment resolved, link stays in its module, another page | `page › section` |
| fragment resolved, link stays on its own page | `section` |
| fragment resolved, page title missing | leave untouched (warn) |
| fragment not found | leave untouched (warn) |
| target page not found | already `class="xref unresolved"` — never touched |
| no fragment (page-level) | already resolved by Antora — never touched |
| explicit label | never touched |

### 3.3 Section numbers

`sectnums: all` is set in every playbook, so converted headings read
`3.1. Prepare SL Micro 6.2 Host`. The leading number is stripped from link text
with `^\s*\d+(?:\.\d+)*\.\s+`, because a number in prose shifts whenever content
moves; headings themselves keep it.

The pattern demands the dot that closes the number, which is how Asciidoctor
renders it. A genuine title without that dot survives: `4.5 Release notes` stays
intact. The accepted false positive is a title shaped like `4.5. Release notes`,
which loses its leading `4.5. ` in link text; a test pins both behaviours.

### 3.4 Dead targets

A dead anchor produces one aggregated `logger.warn` per build listing
`component:module/path.adoc#fragment`, sorted and de-duplicated. The link text
stays as Antora rendered it. This is deliberately the opposite of the PDF
approach: a plausible-looking generated title would hide the defect.

## 4. Mechanism

### 4.1 Why an Antora extension

An Antora extension, not an Asciidoctor extension, because the work needs the
finished HTML of *other* pages: includes expanded, auto ids assigned, attributes
substituted, leveloffsets applied. An Asciidoctor extension sees one document
and cannot reach the finished output of the others.

### 4.2 Pipeline hook

Verified order in `@antora/site-generator/lib/generate-site.js`:

```
contentAggregated → classifyContent → contentClassified
→ convertDocuments → documentsConverted        ← hook here
→ buildNavigation → navigationBuilt
→ composePage (all pages) → pagesComposed
→ … → beforePublish → publishFiles
```

At `documentsConverted` every page's `contents` is final HTML and still mutable;
publication happens later, so a rewrite is picked up. Page titles need no extra
work: `convertDocuments` runs a header-only prepass over all pages
(`@antora/document-converter/lib/convert-documents.js`, `headerOverrides =
{ extensions: [], headerOnly: true }`) which populates `page.asciidoc.xreftext`
for every page before conversion starts. Note that the prepass passes
`extensions: []`, so this extension is not invoked there.

### 4.3 Pass 1 — build the index

For the one site build:

- **guides**: for each `(component, version, module)`, read the module's nav file
  from the catalog (`src.family === 'nav'`, matching module) and extract the
  guide title from its AsciiDoc title line. All nine modules use the shape
  `= [.title]#{productname} {productnumber}#: Administration Guide`, so the title
  is what follows `#:`. Verified values: Administration Guide, Client
  Configuration Guide, Installation and Upgrade Guide, Reference Guide, Retail
  Guide, MCP Server Guide, Common Workflows, Specialized Guides, Legal.
- **pages**: `page.asciidoc.xreftext`, keyed by `component@version:module/relative`.
- **sections**: for each page, walk `contents` for headings (§4.5) and record
  `id → inner HTML` plus `id → plain text`.

### 4.4 Pass 2 — rewrite

For each page, replace the inner text of `<a>` elements that carry token `xref`
and token `page` in `class` (and not `unresolved`), whose inner text matches the
refspec pattern (§4.5). Resolve the refspec through
`contentCatalog.resolveResource(refspec, page.src, 'page')`, look up the three
segments in the index, and substitute.

Refspecs that resolve to a non-page family, or whose fragment is absent from the
index, are skipped and recorded for the §3.4 warning. The resource is resolved
with the fragment removed, as Antora's own converter does.

### 4.5 Patterns

```js
// an anchor Antora left with the raw refspec as its label
const XREF_LINK = /<a\b([^>]*)>([^<]+)<\/a>/g;      // filter attrs for class tokens
const REFSPEC   = /^([a-z0-9][a-z0-9-]*):([^#\s]+\.adoc)(?:#(\S+))?$/;

// headings in converted output
const HEADING   = /<h([1-6]) id="([^"]+)"([^>]*)>([\s\S]*?)<\/h\1>/g;
const EMPTY_A   = /<a class="(?:anchor|link)"[^>]*><\/a>/g;
const LINK_A    = /<a class="link"[^>]*>([\s\S]*?)<\/a>/;
const SECTNUM   = /^\s*\d+(?:\.\d+)*\.\s+/;
```

Heading text extraction: take the inner HTML of the heading, prefer the inner
HTML of its `<a class="link">` if present, drop empty anchor elements, strip the
section number.

Plain-text projection for the map (§5): strip tags, then decode `&amp; &lt; &gt;
&quot; &#39;` and numeric entities.

## 5. Title map artifact

Same pass, additional output: a JSON file a future PDF change can read, because
`asciidoctor-pdf` runs without a catalog and cannot ever resolve a section title
itself.

### 5.1 Schema

Keyed by exactly what the PDF converter has at hand — `node.attr('refid')`
(`module:relative`) and `node.attr('fragment')` — not by what the catalog finds
convenient.

```json
{
  "schema": 1,
  "product": "uyuni",
  "lang": "en",
  "guides": {
    "administration": "Administration Guide"
  },
  "pages": {
    "administration:ssl-certs.adoc": {
      "title": "SSL Certificates",
      "fragments": { "ssl-certs-podman-secrets": "Podman secrets" }
    }
  }
}
```

Rules: plain text, never HTML (Asciidoctor-PDF would print `<code>` literally);
keys sorted for stable diffs; atomic write; `schema` bumped on any incompatible
change.

### 5.2 Location and contract

Path is always `<playbook.output.dir>/xref-titles.json` (e.g.
`build/en/xref-titles.json`), built with `path.join`. There is deliberately no
config override: Antora only hands config to a `register` function that declares
parameters, and a plain string entry in `antora.extensions` carries none, so an
override would mean switching the entry to the mapping form and passing a path
through the playbook for a value the playbook directory already determines.

It is not published — Antora publishes an explicit file list — but it sits next to
the site it describes, and carries `product` and `lang` so a consumer can verify
it belongs to the build it is reading. `product` is derived from the
`uyuni-content` / `mlm-content` attributes and `lang` from `page-lang`;
`siteAsciiDocConfig.attributes` values may be booleans, so both a boolean `true`
and the string `'true'` count as on.

A failed write is a warning, never a build failure, and nothing in the HTML build
may depend on the map existing. Ordering is already favourable:
`publish:uyuni` runs `draft:uyuni-website` (Antora) before `pdf:uyuni`
(`Taskfile.yml`), so the map exists by the time PDFs build. A standalone
`task pdf:*` has no map, which is why the eventual Ruby consumer must treat it as
optional and fall back.

## 6. Wiring

- New file `lib/antora/xref-titles.js`, CommonJS default export `{ register }`
  (the repository has no `package.json` — `.gitignore:20` — so `.js` is CommonJS
  by default). `register` must declare **no** parameters: Antora then calls
  `register.call(this)`, binding `this` to the generator context, which is where
  `.getLogger()` and `.on()` come from. Everything else arrives in the listener's
  variables object — `contentCatalog`, `playbook`, `siteAsciiDocConfig` — not on
  `this`. Modules are resolved with `userRequire(request, { dot: playbook.dir })`.
- `config.yml`: add `'./lib/antora/xref-titles.js'` to `antora.extensions`,
  before `'@antora/lunr-extension'` so the search index stores readable link
  text rather than refspecs.
- `internal/generate/generate.go`: normalise extension entries that start with
  `./` against `RepoRoot` and emit them as absolute paths. Required because the
  generated playbooks live in `translations/<lang>/`, so a relative path would
  resolve to `translations/<lang>/lib/…`. Applies to both `antora.extensions` and
  `asciidoc_extensions`, with a unit test.
- Root `site.yml` and `antora.yml` are ignored by git (`.gitignore:9-10`) and are
  not touched.

## 7. Edge cases

- Multiple components/versions: index keys carry
  `component@version:module/relative`, so nothing leaks across them.
- Localized builds: titles come from the catalog being built, so
  `translations/<lang>` yields localized breadcrumbs with no extra work.
- `[[id,reftext]]`: zero instances in `en/`. If one appears, the heading title is
  used, which for a section is the same string in practice; documented, not
  implemented.
- Modules without a nav title (only `ROOT`, which is referenced by no xref
  today): two-segment form, no warning.
- Non-AsciiDoc pages (`.html` targets): no `xreftext`, no titles, left untouched.
- Idempotency: after a rewrite the label no longer matches `REFSPEC`, so a second
  invocation in the same process changes nothing.
- A hand-written label that happens to look exactly like a refspec would be
  rewritten; nothing in the repository does this, and the case is cheap to detect
  if it ever matters.
- Performance: one extra walk over every page's HTML, ~667 pages in `en/`;
  measured after implementation and reported in the PR if it exceeds a few
  percent of build time.

## 8. Testing

Unit tests, `node --test lib/antora/` (Node 22 is the builder base image in both
`Dockerfile.bci` and `Dockerfile.bookworm`), as `lib/antora/xref-titles.test.js`:

- guide-title extraction against all nine real nav files, including the
  `[.title]#…#:` prefix and a nav file with no title line.
- section-number stripping: `3.1. Prepare SL Micro 6.2 Host`, `4. Podman
  secrets`, `4.5 Release notes` (documented loss), a title with no number.
- `REFSPEC` matching: matches `administration:ssl-certs.adoc#ssl-certs-podman-secrets`,
  `installation-and-upgrade:network-requirements.adoc#ports`; does not match
  `Podman secrets`, `ssl-certs.adoc` (no module), `ROOT:index.adoc` with
  `unresolved` class, or a bare `#anchor`.
- heading extraction: heading with an empty anchor, heading with an inline
  `code` span, heading whose `id` is auto-generated (`_foo`).
- plain-text projection: entity decoding, tag stripping.
- breadcrumb assembly: three segments, two-segment fallback, separator spacing.
- map writer: schema keys, sorted keys, atomic write, plain-text titles, and a
  warning (not a throw) when the target directory is unwritable.

Go test: a generated `translations/en/*.site.yml` contains the absolute
`/lib/antora/xref-titles.js` path, and an entry without `./` is left alone.

End to end: build one product (`task draft:uyuni LANGUAGES=en`) and assert with a
grep that no published page still contains
`class="xref page">…adoc` except the dead anchors of §3.4, which must appear in
the warning output. `tests.yml` already runs a full `task publish:*` on every PR;
the grep is added there as a cheap post-build step. A Taskfile target
`test:xref-titles` wraps the Node run so the local and CI invocations cannot
drift.

## 9. Deliverables

PR 1 (this design): `lib/antora/xref-titles.js`, the `config.yml` entry, the Go
path normalisation with its test, the Node tests, the post-build check, and a
short note in `docs/local-toolchain-setup.md`.

PR 2 (follow-up, not started): the Ruby PDF converter reads the map and drops
`title_case`, `MINOR_WORDS`, the `' Guide'` suffix and the filename-fallback
humanising, keeping raw output as the fallback when no map is present.

## 10. Rejected alternatives

| alternative | why rejected |
| --- | --- |
| Asciidoctor tree processor resolving from page sources | cannot see through `include::` or auto ids: wrong for at least 3 of 103 cases, and the guide segment needs the nav file regardless |
| Humanising identifiers, as the PDF extension does | produces `Ssl Certs`, `Mlm`; synthesised titles also hide dead links |
| Post-processing `build/` with a shell script | no catalog, no page identity, and re-implements resolution that Antora already provides |
| Overriding Antora's HTML5 converter | the converter is supplied by Antora per document; extension points do not include replacing it |
| Setting `xrefstyle` | governs Asciidoctor's own resolution, which cannot see fragments in other documents — that is the same limitation being fixed |

## 11. Risks

- **String surgery on rendered HTML.** Mitigated by a strict refspec pattern, a
  class-token filter, idempotency, and tests. Any failure mode degrades to
  leaving a link untouched.
- **Map schema drift.** Mitigated by a schema test and a `schema` version field;
  until PR 2 exists the map has no consumer, which is why the test asserts its
  shape explicitly.
- **Warning noise.** Dead anchors are reported per build; if the count grows, the
  response is to fix content, not to silence the warning.

The mechanism was validated before planning: a throwaway fixture site (one
component, two pages, one included partial, one dead anchor) built with Antora
3.2.3 and this extension produced
`Administration Guide › SSL Certificates › Podman secrets`, resolved an anchor
that lives inside an included partial, left labelled, page-level, same-page and
dead links untouched, warned once about the dead anchor, and wrote a map matching
§5.1.
