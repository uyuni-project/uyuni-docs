# HTML xref titles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render an empty-label interdocument xref that carries a fragment as `guide › page › section` in HTML, using real titles from the content catalog, and emit the title map a future PDF change will consume.

**Architecture:** One Antora extension listens on `documentsConverted`, where every page's `contents` is final HTML and still mutable. It indexes guide titles (from nav files), page titles (`asciidoc.xreftext`) and section titles (from the converted HTML), then replaces the raw refspec Antora left as the link label with a breadcrumb. The same index is serialised to `build/<lang>/xref-titles.json`. The playbook entry is a repository-relative path that the Go generator anchors at the repository root.

**Tech Stack:** Node 22 (CommonJS, `node:test`), Antora 3.2.3, Go 1.24+ (`docbuild`), Task, bash (post-build check).

**Design document:** `docs/superpowers/specs/2026-12-09-html-xref-titles-design.md`

## Global Constraints

- The repository has no `package.json` (`.gitignore:20`); extension files are CommonJS, `'use strict'`, two-space indent, no semicolons, single quotes.
- The extension's `register` must declare **no** parameters. Antora then calls `register.call(this)`, so `this` is the generator context (`.getLogger()`, `.on()`). `contentCatalog`, `playbook` and `siteAsciiDocConfig` arrive in the listener's variables object.
- `contentCatalog.resolveResource` is called **without** the fragment; split on `#` first, as `convert-resource-ref.js` does.
- Never synthesise a title. If any segment is missing, leave the link exactly as Antora rendered it and record it for the warning.
- Node test command is `node --test lib/antora/*.test.js` (shell glob; `node --test <dir>` is not used).
- Branch `html-xref-titles`. Do not push to `master`; the PR stops there.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `lib/antora/xref-titles-helpers.js` | Pure string/HTML logic: heading extraction, refspec matching, label rewrite, nav title parsing, breadcrumb assembly. No fs, no catalog. |
| `lib/antora/xref-titles.js` | The Antora extension: catalog access, index construction, rewrite pass, map serialisation, `register`. |
| `lib/antora/xref-titles-helpers.test.js` | Unit tests for the helpers. |
| `lib/antora/xref-titles.test.js` | Unit tests for the extension against a fake content catalog, including the map writer. |
| `internal/generate/generate.go` | `resolveExtensionPaths` + two new template fields in `SiteYML`. |
| `internal/generate/extensionpaths_test.go` | Go tests for path anchoring. |
| `internal/generate/templates.go` | Site playbook template ranges over the resolved slices. |
| `config.yml` | Registers the extension, before the lunr extension. |
| `Taskfile.yml` | `test:xref-titles` target. |
| `scripts/check_xref_titles.sh` | Post-build assertion that no raw refspec survives as link text. |
| `scripts/xref_titles_allowlist.txt` | Known dead anchors, one per line. |
| `.github/workflows/tests.yml` | Node unit test step + post-build check steps. |
| `docs/local-toolchain-setup.md` | Reader-facing note on the behaviour and the map. |

---

### Task 1: Pure text helpers

**Files:**
- Create: `lib/antora/xref-titles-helpers.js`
- Test: `lib/antora/xref-titles-helpers.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `guideTitleFromNav(source: string): string | null`
  - `sectionTitleHtml(innerHtml: string): string`
  - `collectHeadings(html: string, into: Map<string, { html: string, text: string }>): Map<string, { html: string, text: string }>`
  - `htmlToPlainText(html: string): string`
  - `decodeEntities(text: string): string`
  - `isRefspec(text: string): boolean`
  - `rewriteXrefLabels(html: string, lookup: (refspec: string) => string | null, unresolved: Set<string>): string`
  - `composeBreadcrumb(segments: Array<string|null>, separator: string): string`

- [ ] **Step 1: Write the failing test**

Create `lib/antora/xref-titles-helpers.test.js`:

```js
'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  collectHeadings,
  composeBreadcrumb,
  guideTitleFromNav,
  htmlToPlainText,
  isRefspec,
  rewriteXrefLabels,
  sectionTitleHtml,
} = require('./xref-titles-helpers.js')

const SEP = ' \u203a '

test('guideTitleFromNav reads the PDF title line of a nav file', () => {
  const source = '= [.title]#{productname} {productnumber}#: Administration Guide\n\n* xref:index.adoc[Index]\n'
  assert.equal(guideTitleFromNav(source), 'Administration Guide')
})

test('guideTitleFromNav keeps a title without the [.title] prefix', () => {
  assert.equal(guideTitleFromNav('= Legal\n\n* xref:legal.adoc[Legal]\n'), 'Legal')
})

test('guideTitleFromNav returns null when a nav file has no title line', () => {
  assert.equal(guideTitleFromNav('// only comments\n* xref:index.adoc[Index]\n'), null)
})

test('sectionTitleHtml strips the section number and keeps inline markup', () => {
  assert.equal(
    sectionTitleHtml('<a class="link" href="#x">3.1. Prepare SL Micro 6.2 Host</a>'),
    'Prepare SL Micro 6.2 Host'
  )
  assert.equal(
    sectionTitleHtml('<a class="link" href="#x">Use <code>uyuni-setup</code></a>'),
    'Use <code>uyuni-setup</code>'
  )
})

test('sectionTitleHtml keeps a title that merely starts with a decimal', () => {
  assert.equal(sectionTitleHtml('<a class="link" href="#x">4.5 Release notes</a>'), '4.5 Release notes')
})

test('sectionTitleHtml drops an empty anchor element', () => {
  assert.equal(
    sectionTitleHtml('<a class="anchor" href="#x"></a>Podman secrets'),
    'Podman secrets'
  )
})

test('collectHeadings indexes id to html and plain text, skipping headings without an id', () => {
  const html = [
    '<h2 id="_auto"><a class="anchor" href="#_auto"></a><a class="link" href="#_auto">1. Generated and user-provided</a></h2>',
    '<h3>No id here</h3>',
  ].join('\n')
  const headings = collectHeadings(html, new Map())
  assert.deepEqual([...headings.keys()], ['_auto'])
  assert.deepEqual(headings.get('_auto'), {
    html: 'Generated and user-provided',
    text: 'Generated and user-provided',
  })
})

test('htmlToPlainText strips tags and decodes entities', () => {
  assert.equal(htmlToPlainText('Use <code>&lt;name&gt;</code> &amp; more'), 'Use <name> & more')
  assert.equal(htmlToPlainText('&#8217;quoted&#8217;'), '\u2019quoted\u2019')
})

test('isRefspec accepts interdocument references only', () => {
  assert.equal(isRefspec('administration:ssl-certs.adoc#ssl-certs-podman-secrets'), true)
  assert.equal(isRefspec('installation-and-upgrade:network-requirements.adoc#ports'), true)
  assert.equal(isRefspec('Podman secrets'), false)
  assert.equal(isRefspec('ssl-certs.adoc'), false)
  assert.equal(isRefspec('#ports'), false)
})

test('rewriteXrefLabels replaces only an empty-label xref page anchor', () => {
  const html = [
    '<a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">administration:ssl-certs.adoc#ssl-certs-podman-secrets</a>',
    '<a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">Podman secrets</a>',
    '<a href="ssl-certs.html" class="xref page">SSL Certificates</a>',
    '<a href="#ssl-certs-podman-secrets">Podman secrets</a>',
  ].join('\n')
  const unresolved = new Set()
  const lookup = () => `Administration Guide${SEP}SSL Certificates${SEP}Podman secrets`
  const out = rewriteXrefLabels(html, lookup, unresolved).split('\n')
  assert.equal(
    out[0],
    `<a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">Administration Guide${SEP}SSL Certificates${SEP}Podman secrets</a>`
  )
  assert.equal(out[1], '<a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">Podman secrets</a>')
  assert.equal(out[2], '<a href="ssl-certs.html" class="xref page">SSL Certificates</a>')
  assert.equal(out[3], '<a href="#ssl-certs-podman-secrets">Podman secrets</a>')
  assert.deepEqual([...unresolved], [])
})

test('rewriteXrefLabels leaves the label alone and records it when the lookup fails', () => {
  const html = '<a href="ssl-certs.html#nope" class="xref page">administration:ssl-certs.adoc#nope</a>'
  const unresolved = new Set()
  assert.equal(rewriteXrefLabels(html, () => null, unresolved), html)
  assert.deepEqual([...unresolved], ['administration:ssl-certs.adoc#nope'])
})

test('rewriteXrefLabels ignores an unresolved resource anchor', () => {
  const html = '<a href="#administration:missing.adoc#x" class="xref unresolved">administration:missing.adoc#x</a>'
  const unresolved = new Set()
  assert.equal(rewriteXrefLabels(html, () => 'nope', unresolved), html)
  assert.deepEqual([...unresolved], [])
})

test('composeBreadcrumb drops missing segments', () => {
  assert.equal(composeBreadcrumb(['Guide', 'Page', 'Section'], SEP), `Guide${SEP}Page${SEP}Section`)
  assert.equal(composeBreadcrumb([null, 'Page', 'Section'], SEP), `Page${SEP}Section`)
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
node --test lib/antora/xref-titles-helpers.test.js
```

Expected: FAIL with `Cannot find module './xref-titles-helpers.js'`.

- [ ] **Step 3: Write the helpers**

Create `lib/antora/xref-titles-helpers.js`:

```js
'use strict'

const XREF_ANCHOR = /<a\b([^>]*)>([^<]*)<\/a>/g
const HEADING = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/g
const ID_ATTR = /\bid="([^"]+)"/
const CLASS_ATTR = /\bclass="([^"]*)"/
const EMPTY_ANCHOR = /<a class="(?:anchor|link)"[^>]*><\/a>/g
const LINK_ANCHOR = /<a class="link"[^>]*>([\s\S]*?)<\/a>/
const SECTNUM = /^\s*\d+(?:\.\d+)*\.\s+/
const REFSPEC = /^[a-z0-9][a-z0-9-]*:[^#\s<>]+\.adoc(?:#\S+)?$/
const NAV_TITLE = /^=\s+(?:\[\.title\]#.*?#:\s*)?(.+?)\s*$/m
const TAG = /<[^>]+>/g
const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g
const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
}

const decodeEntities = (text) =>
  text.replace(ENTITY, (match, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X'
        ? parseInt(name.slice(2), 16)
        : parseInt(name.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[name] ?? match
  })

const htmlToPlainText = (html) => decodeEntities(html.replace(TAG, ''))

const sectionTitleHtml = (inner) => {
  const link = LINK_ANCHOR.exec(inner)
  const fragment = link ? link[1] : inner.replace(EMPTY_ANCHOR, '')
  return fragment.replace(SECTNUM, '').trim()
}

const collectHeadings = (html, into) => {
  HEADING.lastIndex = 0
  let match
  while ((match = HEADING.exec(html))) {
    const id = ID_ATTR.exec(match[2])
    if (!id) continue
    const titleHtml = sectionTitleHtml(match[3])
    if (!titleHtml) continue
    into.set(id[1], { html: titleHtml, text: htmlToPlainText(titleHtml) })
  }
  return into
}

const isRefspec = (text) => REFSPEC.test(text.trim())

const rewriteXrefLabels = (html, lookup, unresolved) =>
  html.replace(XREF_ANCHOR, (whole, attrs, label) => {
    const classAttr = CLASS_ATTR.exec(attrs)
    if (!classAttr) return whole
    const tokens = classAttr[1].split(/\s+/)
    if (!tokens.includes('xref') || !tokens.includes('page') || tokens.includes('unresolved')) {
      return whole
    }
    const refspec = label.trim()
    if (!isRefspec(refspec)) return whole
    const replacement = lookup(refspec)
    if (replacement == null) {
      unresolved.add(refspec)
      return whole
    }
    return `<a${attrs}>${replacement}</a>`
  })

const guideTitleFromNav = (source) => {
  const match = NAV_TITLE.exec(source)
  return match ? match[1].trim() : null
}

const composeBreadcrumb = (segments, separator) =>
  segments.filter((segment) => segment != null && segment !== '').join(separator)

module.exports = {
  collectHeadings,
  composeBreadcrumb,
  decodeEntities,
  guideTitleFromNav,
  htmlToPlainText,
  isRefspec,
  rewriteXrefLabels,
  sectionTitleHtml,
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
node --test lib/antora/xref-titles-helpers.test.js
```

Expected: `ℹ pass 13`, `ℹ fail 0`.

- [ ] **Step 5: Commit**

```bash
git add lib/antora/xref-titles-helpers.js lib/antora/xref-titles-helpers.test.js
git commit -m "Add xref title helpers for the HTML breadcrumb"
```

---

### Task 2: Extension — catalog index and label rewrite

**Files:**
- Create: `lib/antora/xref-titles.js`
- Create: `lib/antora/xref-titles.test.js`

**Interfaces:**
- Consumes: `collectHeadings`, `composeBreadcrumb`, `guideTitleFromNav`, `rewriteXrefLabels` from Task 1.
- Produces:
  - `moduleKey(src: { component, version, module }): string` → `"component@version:module"`
  - `pageKey(src: { module, relative }): string` → `"module:relative"`
  - `collectGuides(contentCatalog): Map<string, string>` (module key → guide title)
  - `collectPages(contentCatalog): { pageTitles: Map<string, string|null>, headings: Map<string, Map<string, { html, text }>> }`
  - `rewriteCatalog(contentCatalog, facts: { guides, pageTitles, headings }, unresolved: Set<string>): void` (mutates `file.contents`)
  - `register()` — the Antora entry point
  - `SEPARATOR` = `' \u203a '`

- [ ] **Step 1: Write the failing test**

Create `lib/antora/xref-titles.test.js`:

```js
'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  SEPARATOR,
  collectGuides,
  collectPages,
  register,
  rewriteCatalog,
} = require('./xref-titles.js')

const page = ({ module = 'administration', relative, title, html }) => ({
  out: true,
  src: { component: 'docs', version: undefined, module, relative, family: 'page' },
  pub: { url: `/docs/${module}/${relative.replace(/\.adoc$/, '.html')}` },
  asciidoc: { xreftext: title },
  contents: Buffer.from(html),
})

const nav = ({ module = 'administration', source }) => ({
  out: false,
  src: { component: 'docs', version: undefined, module, relative: `nav-${module}-guide.adoc`, family: 'nav' },
  contents: Buffer.from(source),
})

const catalog = (files) => ({
  getFiles: () => files,
  resolveResource: (refspec) => {
    const [module, relative] = refspec.split(':')
    return files.find(
      (file) =>
        file.src.family === 'page' &&
        file.src.module === module &&
        file.src.relative === relative
    )
  },
})

const NAV_SOURCE = '= [.title]#{productname} {productnumber}#: Administration Guide\n\n* xref:ssl-certs.adoc[SSL Certificates]\n'

const SSL_CERTS_HTML = [
  '<h2 id="ssl-certs-podman-secrets"><a class="anchor" href="#ssl-certs-podman-secrets"></a><a class="link" href="#ssl-certs-podman-secrets">4. Podman secrets</a></h2>',
].join('\n')

const SELF_SIGNED_HTML = [
  '<p>See <a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">administration:ssl-certs.adoc#ssl-certs-podman-secrets</a>.</p>',
  '<p>Labelled <a href="ssl-certs.html#ssl-certs-podman-secrets" class="xref page">Podman secrets</a>.</p>',
  '<p>Missing <a href="ssl-certs.html#nope" class="xref page">administration:ssl-certs.adoc#nope</a>.</p>',
].join('\n')

const fixture = () => [
  nav({ source: NAV_SOURCE }),
  page({ relative: 'ssl-certs.adoc', title: 'SSL Certificates', html: SSL_CERTS_HTML }),
  page({ relative: 'ssl-certs-selfsigned.adoc', title: 'Generated SSL Certificates', html: SELF_SIGNED_HTML }),
]

test('collectGuides reads the guide title from the module nav file', () => {
  const guides = collectGuides(catalog(fixture()))
  assert.deepEqual([...guides.values()], ['Administration Guide'])
})

test('collectGuides ignores a second nav file of the same module', () => {
  const files = fixture().concat([nav({ source: '= Other Title\n' })])
  const guides = collectGuides(catalog(files))
  assert.deepEqual([...guides.values()], ['Administration Guide'])
})

test('collectPages records page titles and headings', () => {
  const { pageTitles, headings } = collectPages(catalog(fixture()))
  assert.equal(pageTitles.get('administration:ssl-certs.adoc'), 'SSL Certificates')
  assert.deepEqual(headings.get('administration:ssl-certs.adoc').get('ssl-certs-podman-secrets'), {
    html: 'Podman secrets',
    text: 'Podman secrets',
  })
})

test('rewriteCatalog rewrites the empty-label fragment xref only', () => {
  const files = fixture()
  const contentCatalog = catalog(files)
  const guides = collectGuides(contentCatalog)
  const facts = collectPages(contentCatalog)
  const unresolved = new Set()
  rewriteCatalog(contentCatalog, { guides, ...facts }, unresolved)
  const labels = files[2].contents.toString().match(/class="xref page">[^<]*</g)
  assert.deepEqual(labels, [
    `class="xref page">Administration Guide${SEPARATOR}SSL Certificates${SEPARATOR}Podman secrets<`,
    'class="xref page">Podman secrets<',
    'class="xref page">administration:ssl-certs.adoc#nope<',
  ])
  assert.deepEqual([...unresolved], ['administration:ssl-certs.adoc#nope'])
})

test('rewriteCatalog is idempotent', () => {
  const files = fixture()
  const contentCatalog = catalog(files)
  const facts = collectPages(contentCatalog)
  const guides = collectGuides(contentCatalog)
  rewriteCatalog(contentCatalog, { guides, ...facts }, new Set())
  const once = files[2].contents.toString()
  rewriteCatalog(contentCatalog, { guides, ...facts }, new Set())
  assert.equal(files[2].contents.toString(), once)
})

test('register rewrites every page on documentsConverted', () => {
  const files = fixture()
  const contentCatalog = catalog(files)
  const warnings = []
  let listener
  const context = {
    getLogger: () => ({ warn: (message) => warnings.push(message) }),
    on: (event, fn) => {
      assert.equal(event, 'documentsConverted')
      listener = fn
    },
  }
  register.call(context)
  listener({ contentCatalog })
  assert.match(
    files[2].contents.toString(),
    new RegExp(`Administration Guide${SEPARATOR}SSL Certificates${SEPARATOR}Podman secrets`)
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /administration:ssl-certs\.adoc#nope/)
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
node --test lib/antora/xref-titles.test.js
```

Expected: FAIL with `Cannot find module './xref-titles.js'`.

- [ ] **Step 3: Write the extension**

Create `lib/antora/xref-titles.js`:

```js
'use strict'

const {
  collectHeadings,
  composeBreadcrumb,
  guideTitleFromNav,
  rewriteXrefLabels,
} = require('./xref-titles-helpers.js')

const SEPARATOR = ' \u203a '

const moduleKey = ({ component, version, module }) => `${component}@${version}:${module}`

const pageKey = ({ module, relative }) => `${module}:${relative}`

const collectGuides = (contentCatalog) => {
  const guides = new Map()
  for (const file of contentCatalog.getFiles()) {
    if (file.src.family !== 'nav' || !file.contents) continue
    const key = moduleKey(file.src)
    if (guides.has(key)) continue
    const title = guideTitleFromNav(file.contents.toString())
    if (title) guides.set(key, title)
  }
  return guides
}

const collectPages = (contentCatalog) => {
  const pageTitles = new Map()
  const headings = new Map()
  for (const file of contentCatalog.getFiles()) {
    if (file.src.family !== 'page' || !file.out) continue
    const key = pageKey(file.src)
    pageTitles.set(key, file.asciidoc?.xreftext ?? null)
    headings.set(key, collectHeadings(file.contents ? file.contents.toString() : '', new Map()))
  }
  return { pageTitles, headings }
}

const rewriteCatalog = (contentCatalog, { guides, pageTitles, headings }, unresolved) => {
  for (const file of contentCatalog.getFiles()) {
    if (file.src.family !== 'page' || !file.out || !file.contents) continue
    const html = file.contents.toString()
    const lookup = (refspec) => {
      const hash = refspec.indexOf('#')
      if (hash === -1) return null
      const target = contentCatalog.resolveResource(refspec.slice(0, hash), file.src, 'page')
      if (!target || !target.out) return null
      const key = pageKey(target.src)
      const section = headings.get(key)?.get(refspec.slice(hash + 1))
      const pageTitle = pageTitles.get(key)
      if (!section || !pageTitle) return null
      return composeBreadcrumb([guides.get(moduleKey(target.src)), pageTitle, section.html], SEPARATOR)
    }
    const next = rewriteXrefLabels(html, lookup, unresolved)
    if (next !== html) file.contents = Buffer.from(next)
  }
}

const warnUnresolved = (logger, unresolved) => {
  const list = [...unresolved].sort().map((refspec) => `\n  ${refspec}`).join('')
  logger.warn(`xref-titles: no title for ${unresolved.size} fragment xref(s):${list}`)
}

module.exports = {
  SEPARATOR,
  collectGuides,
  collectPages,
  moduleKey,
  pageKey,
  register () {
    const logger = this.getLogger('xref-titles')
    this.on('documentsConverted', ({ contentCatalog }) => {
      const guides = collectGuides(contentCatalog)
      const facts = collectPages(contentCatalog)
      const unresolved = new Set()
      rewriteCatalog(contentCatalog, { guides, ...facts }, unresolved)
      if (unresolved.size) warnUnresolved(logger, unresolved)
    })
  },
  rewriteCatalog,
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
node --test lib/antora/xref-titles.test.js
```

Expected: `ℹ pass 6`, `ℹ fail 0`.

- [ ] **Step 5: Commit**

```bash
git add lib/antora/xref-titles.js lib/antora/xref-titles.test.js
git commit -m "Rewrite fragment xref labels as guide, page and section breadcrumbs"
```

---

### Task 3: Title map writer

**Files:**
- Modify: `lib/antora/xref-titles.js`
- Test: `lib/antora/xref-titles.test.js` (append)

**Interfaces:**
- Consumes: `collectGuides`, `collectPages` from Task 2.
- Produces:
  - `buildTitleMap({ product, lang, guides, pageTitles, headings }): object` — `{ schema: 1, product, lang, guides, pages }`, keys sorted
  - `writeTitleMap(file: string, map: object): void` — atomic, throws on failure
  - `isOn(value): boolean`
  - `register` additionally reads `playbook` and `siteAsciiDocConfig` from the listener variables and writes `<playbook.output.dir>/xref-titles.json`

- [ ] **Step 1: Write the failing test**

First replace the whole require block at the top of `lib/antora/xref-titles.test.js` with:

```js
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const {
  SEPARATOR,
  buildTitleMap,
  collectGuides,
  collectPages,
  isOn,
  register,
  rewriteCatalog,
  writeTitleMap,
} = require('./xref-titles.js')
```

Then append the new tests to the end of the file:

```js
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'xref-titles-'))

test('buildTitleMap sorts keys and projects plain text', () => {
  const files = fixture()
  const contentCatalog = catalog(files)
  const facts = collectPages(contentCatalog)
  const map = buildTitleMap({
    product: 'uyuni',
    lang: 'en',
    guides: collectGuides(contentCatalog),
    ...facts,
  })
  assert.deepEqual(Object.keys(map), ['schema', 'product', 'lang', 'guides', 'pages'])
  assert.equal(map.schema, 1)
  assert.equal(map.product, 'uyuni')
  assert.deepEqual(map.guides, { administration: 'Administration Guide' })
  assert.deepEqual(Object.keys(map.pages), [
    'administration:ssl-certs-selfsigned.adoc',
    'administration:ssl-certs.adoc',
  ])
  assert.deepEqual(map.pages['administration:ssl-certs.adoc'], {
    title: 'SSL Certificates',
    fragments: { 'ssl-certs-podman-secrets': 'Podman secrets' },
  })
})

test('buildTitleMap keeps headings containing markup as plain text', () => {
  const files = [
    page({
      relative: 'markup.adoc',
      title: 'Markup',
      html: '<h2 id="x"><a class="link" href="#x">1. Use <code>uyuni-setup</code></a></h2>',
    }),
  ]
  const map = buildTitleMap({ guides: new Map(), ...collectPages(catalog(files)) })
  assert.equal(map.pages['administration:markup.adoc'].fragments.x, 'Use uyuni-setup')
  assert.equal(map.product, null)
  assert.equal(map.lang, null)
})

test('writeTitleMap writes JSON with a trailing newline and no temp file', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'nested', 'xref-titles.json')
  writeTitleMap(file, { schema: 1 })
  assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "schema": 1\n}\n')
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['xref-titles.json'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('isOn accepts a boolean or the string true', () => {
  assert.equal(isOn(true), true)
  assert.equal(isOn('true'), true)
  assert.equal(isOn(false), false)
  assert.equal(isOn('false'), false)
  assert.equal(isOn(undefined), false)
})

test('register writes the map next to the site output', () => {
  const dir = tmpDir()
  const files = fixture()
  let listener
  const context = {
    getLogger: () => ({ warn: () => {} }),
    on: (event, fn) => {
      listener = fn
    },
  }
  register.call(context)
  listener({
    contentCatalog: catalog(files),
    playbook: { output: { dir } },
    siteAsciiDocConfig: { attributes: { 'uyuni-content': 'true', 'page-lang': 'en' } },
  })
  const map = JSON.parse(fs.readFileSync(path.join(dir, 'xref-titles.json'), 'utf8'))
  assert.equal(map.product, 'uyuni')
  assert.equal(map.lang, 'en')
  assert.equal(map.pages['administration:ssl-certs.adoc'].fragments['ssl-certs-podman-secrets'], 'Podman secrets')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('register warns instead of throwing when the map cannot be written', () => {
  const warnings = []
  const dir = tmpDir()
  const notADirectory = path.join(dir, 'not-a-directory')
  fs.writeFileSync(notADirectory, 'x')
  let listener
  const context = {
    getLogger: () => ({ warn: (message) => warnings.push(message) }),
    on: (event, fn) => {
      listener = fn
    },
  }
  register.call(context)
  listener({
    contentCatalog: catalog(fixture()),
    playbook: { output: { dir: notADirectory } },
    siteAsciiDocConfig: { attributes: {} },
  })
  assert.equal(warnings.filter((message) => message.includes('cannot write title map')).length, 1)
  assert.match(warnings.find((message) => message.includes('cannot write title map')), /cannot write title map/)
  fs.rmSync(dir, { recursive: true, force: true })
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
node --test lib/antora/xref-titles.test.js
```

Expected: FAIL — `buildTitleMap is not a function` (and the remaining new tests fail likewise).

- [ ] **Step 3: Add the map writer**

In `lib/antora/xref-titles.js`, three edits. First replace the file header — from
`'use strict'` down to and including the `const SEPARATOR = …` line — with:

```js
'use strict'

const { mkdirSync, renameSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const {
  collectHeadings,
  composeBreadcrumb,
  guideTitleFromNav,
  rewriteXrefLabels,
} = require('./xref-titles-helpers.js')

const SCHEMA = 1
const SEPARATOR = ' \u203a '
const MAP_NAME = 'xref-titles.json'
```

Add after `rewriteCatalog` (and before `warnUnresolved`):
```js
const isOn = (value) => value === true || String(value) === 'true'

const sortedByKey = (entries) =>
  Object.fromEntries(
    [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )

const buildTitleMap = ({ product, lang, guides, pageTitles, headings }) => ({
  schema: SCHEMA,
  product: product ?? null,
  lang: lang ?? null,
  guides: sortedByKey([...guides].map(([key, title]) => [key.slice(key.indexOf(':') + 1), title])),
  pages: sortedByKey(
    [...pageTitles].map(([key, title]) => [
      key,
      {
        title,
        fragments: sortedByKey(
          [...(headings.get(key) ?? new Map())].map(([id, heading]) => [id, heading.text])
        ),
      },
    ])
  ),
})

const writeTitleMap = (file, map) => {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`)
  renameSync(tmp, file)
}
```

Replace the entire `module.exports` block — from `module.exports = {` to the end
of the file — with:

```js
module.exports = {
  SEPARATOR,
  buildTitleMap,
  collectGuides,
  collectPages,
  isOn,
  moduleKey,
  pageKey,
  register () {
    const logger = this.getLogger('xref-titles')
    this.on('documentsConverted', ({ contentCatalog, playbook, siteAsciiDocConfig }) => {
      const guides = collectGuides(contentCatalog)
      const facts = collectPages(contentCatalog)
      const unresolved = new Set()
      rewriteCatalog(contentCatalog, { guides, ...facts }, unresolved)
      if (unresolved.size) warnUnresolved(logger, unresolved)
      const attributes = siteAsciiDocConfig?.attributes ?? {}
      const map = buildTitleMap({
        product: isOn(attributes['mlm-content']) ? 'mlm' : isOn(attributes['uyuni-content']) ? 'uyuni' : null,
        lang: attributes['page-lang'] ?? null,
        guides,
        ...facts,
      })
      const file = path.join(playbook.output.dir, MAP_NAME)
      try {
        writeTitleMap(file, map)
      } catch (error) {
        logger.warn(`xref-titles: cannot write title map to ${file}: ${error.message}`)
      }
    })
  },
  rewriteCatalog,
  writeTitleMap,
}
```

- [ ] **Step 4: Update the Task 2 register test**

The rewritten `register` reads `playbook` and `siteAsciiDocConfig` from the
listener variables, so the existing test must supply them. Replace the
`register.call(context)` / `listener({ contentCatalog })` lines of
`register rewrites every page on documentsConverted` with:

```js
  const dir = tmpDir()
  register.call(context)
  listener({
    contentCatalog,
    playbook: { output: { dir } },
    siteAsciiDocConfig: { attributes: {} },
  })
  fs.rmSync(dir, { recursive: true, force: true })
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
node --test lib/antora/xref-titles.test.js
```

Expected: `ℹ pass 12`, `ℹ fail 0`.

- [ ] **Step 6: Commit**

```bash
git add lib/antora/xref-titles.js lib/antora/xref-titles.test.js
git commit -m "Write a title map for the PDF xref converter"
```

---

### Task 4: Anchor extension paths at the repository root

**Files:**
- Modify: `internal/generate/generate.go`
- Modify: `internal/generate/templates.go`
- Test: `internal/generate/extensionpaths_test.go`

**Interfaces:**
- Consumes: `config.Config.Antora.Extensions`, `config.Config.AsciidocExtensions` (`[]string`).
- Produces: `resolveExtensionPaths(repoRoot string, exts []string) []string`; `SiteYML` gains the template fields `AntoraExtensions` and `AsciidocExtensions`.

- [ ] **Step 1: Write the failing test**

Create `internal/generate/extensionpaths_test.go`:

```go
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
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
go test ./internal/generate/ -run 'TestResolveExtensionPaths|TestSiteYMLAnchorsRelativeExtensionPaths' -v
```

Expected: FAIL — `undefined: resolveExtensionPaths`.

- [ ] **Step 3: Implement the helper and wire it into `SiteYML`**

In `internal/generate/generate.go`, add after `englishEditURL`:

```go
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
```

In `SiteYML`, replace the anonymous struct declaration with the following. The
two new fields are the longest names, so `gofmt` realigns every field of the
block; type this out rather than pasting two lines into the old alignment:

```go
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
```

and replace the literal's tail, again realigned:

```go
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
```

In `internal/generate/templates.go`, replace the two extension blocks of `siteYMLTemplate`:

```go
antora:
  extensions:
{{- range .AntoraExtensions}}
    - '{{.}}'
{{- end}}
asciidoc:
  extensions:
{{- range .AsciidocExtensions}}
    - '{{.}}'
{{- end}}
```

- [ ] **Step 4: Run the formatter and the tests**

```bash
gofmt -l internal/generate/generate.go internal/generate/templates.go internal/generate/extensionpaths_test.go
go test ./internal/generate/ -v
```

Expected: `gofmt -l` prints nothing (the three files are clean; `pdfnav.go`,
`xrefext.go` and `internal/config/config.go` are unformatted in the repository
already — do not touch them), and the test run ends with
`ok  github.com/uyuni-project/uyuni-docs/docbuild/internal/generate`, including
`TestResolveExtensionPaths`, `TestResolveExtensionPathsKeepsEmptyInputEmpty`,
`TestSiteYMLAnchorsRelativeExtensionPaths` and the existing edit-link tests.

- [ ] **Step 5: Commit**

```bash
git add internal/generate/generate.go internal/generate/templates.go internal/generate/extensionpaths_test.go
git commit -m "Anchor relative Antora extension paths at the repository root"
```

---

### Task 5: Register the extension and add the test target

**Files:**
- Modify: `config.yml`
- Modify: `Taskfile.yml`

**Interfaces:**
- Consumes: `lib/antora/xref-titles.js` (Tasks 1–3), `resolveExtensionPaths` (Task 4).
- Produces: a generated playbook that loads the extension; `task test:xref-titles`.

- [ ] **Step 1: Register the extension in `config.yml`**

Replace the `antora` block at the top of `config.yml` (lines 5–10) with:

```yaml
# --------------------------------------------------------------------------
# Antora extensions (applied to all builds)
# --------------------------------------------------------------------------
antora:
  extensions:
  # Resolves the text of interdocument xrefs that carry a fragment, using the
  # guide, page and section titles. Relative entries are anchored at the
  # repository root by docbuild when it generates the playbooks.
  - './lib/antora/xref-titles.js'
  - '@antora/lunr-extension'
```

- [ ] **Step 2: Add the Taskfile target**

In `Taskfile.yml`, after the `test:comment-pr` target, add:

```yaml
  test:xref-titles:
    desc: "[Dev] Run the unit tests for the lib/antora xref-titles extension"
    cmds:
      - node --test lib/antora/*.test.js
```

- [ ] **Step 3: Run the whole unit suite**

```bash
task test:xref-titles && go test ./...
```

Expected: both pass — `ℹ pass 25`, `ℹ fail 0` and `ok  github.com/uyuni-project/uyuni-docs/docbuild/...`.

- [ ] **Step 4: Regenerate the playbooks and confirm the entry**

```bash
task gen && grep -n -A4 '^antora:' translations/en/uyuni-website.site.yml
```

Expected: the first listed entry is an absolute
`/…/lib/antora/xref-titles.js`, followed by `'@antora/lunr-extension'`. `task gen`
runs `gen-all`, so every generated playbook is rewritten.

- [ ] **Step 5: Commit**

```bash
git add config.yml Taskfile.yml
git commit -m "Load the xref-titles extension in every build"
```

---

### Task 6: Verify on the real documentation and guard it in CI

**Files:**
- Create: `scripts/check_xref_titles.sh`
- Create: `scripts/xref_titles_allowlist.txt`
- Modify: `.github/workflows/tests.yml`

**Interfaces:**
- Consumes: a built site under `build/<lang>/docs`.
- Produces: `scripts/check_xref_titles.sh [dir]`, exit 1 with a list of offending refspecs.

- [ ] **Step 1: Build one product in English**

```bash
task draft:uyuni-website LANGUAGES=en 2>&1 | tail -20
```

Expected: the Antora build completes, and a `xref-titles:` warning lists every fragment whose title could not be resolved. Save that list.

- [ ] **Step 2: Inspect the result by hand**

```bash
grep -o '<a[^>]*class="xref page"[^>]*>[^<]*</a>' build/en/docs/administration/ssl-certs-selfsigned.html | head -5
cat build/en/xref-titles.json | head -20
```

Expected: fragment xrefs read like `Administration Guide › SSL Certificates › Podman secrets`; page-level and labelled xrefs are unchanged; the JSON starts with `"schema": 1`, `"product": "uyuni"`, `"lang": "en"`.

- [ ] **Step 3: Write the post-build check**

Create `scripts/check_xref_titles.sh`:

```bash
#!/usr/bin/env bash
# Fail when a published page still shows a raw interdocument xref as link text.
#
# The Antora extension lib/antora/xref-titles.js rewrites such links as
# "guide > page > section". Anything left over is either a known dead anchor
# (listed in xref_titles_allowlist.txt) or a regression.
#
# Usage: check_xref_titles.sh [site-directory]
set -u

dir="${1:-build/en/docs}"
here="$(cd "$(dirname "$0")" && pwd)"
allowlist="${here}/xref_titles_allowlist.txt"

if [ ! -d "${dir}" ] ; then
    echo "$0: no such directory: ${dir}" >&2
    exit 2
fi

found=$(
    grep -rhoE 'class="xref page">[a-z0-9][a-z0-9-]*:[^<]*\.adoc(#[^<]*)?<' "${dir}" \
    | sed -E 's/^class="xref page">//; s/<$//' \
    | sort -u
)

unexpected=$(printf '%s\n' "${found}" | grep -vxF -f "${allowlist}" | grep -v '^$' || true)

if [ -n "${unexpected}" ] ; then
    echo "$0: these xrefs still render their raw reference as link text:" >&2
    printf '%s\n' "${unexpected}" | sed 's/^/  /' >&2
    echo "$0: dead anchors belong in ${allowlist}; anything else is a regression." >&2
    exit 1
fi

echo "$0: no raw xref link text in ${dir}"
```

Then `chmod +x scripts/check_xref_titles.sh`.

- [ ] **Step 4: Seed the allowlist from the build**

Create `scripts/xref_titles_allowlist.txt`, starting from what Step 1 printed and Step 3 reports, one refspec per line, with a leading comment block:

```
# Interdocument xref fragments whose target anchor does not exist.
# Each entry is a dead link in the published site and belongs to a content fix,
# not to the tooling: the extension deliberately leaves the raw reference in
# place so the defect stays visible. Remove a line once its anchor exists.
administration:custom-channels.adoc#_custom_channel_synchronization
reference:systems/system-details/sd-configuration.adoc#sd-config-compare-files
reference:systems/system-details/sd-provisioning.adoc#sd-power-management
```

Add every other refspec the script reports after the build, then re-run:

```bash
bash scripts/check_xref_titles.sh build/en/docs
```

Expected: `check_xref_titles.sh: no raw xref link text in build/en/docs`, exit 0.

- [ ] **Step 5: Add the CI steps**

In `.github/workflows/tests.yml`, after the `Build toolchain binary and generate configs` step, insert:

```yaml
    - name: Run Node unit tests
      run: node --test lib/antora/*.test.js
```

After the `Build Uyuni documentation (English)` step, insert:

```yaml
    - name: Check xref titles (Uyuni)
      run: bash scripts/check_xref_titles.sh build/en/docs
```

After the `Build SUSE Multi-Linux Manager documentation (English)` step, insert:

```yaml
    - name: Check xref titles (SUSE Multi-Linux Manager)
      run: bash scripts/check_xref_titles.sh build/en/docs
```

- [ ] **Step 6: Commit**

```bash
git add scripts/check_xref_titles.sh scripts/xref_titles_allowlist.txt .github/workflows/tests.yml
git commit -m "Check that no page keeps a raw xref reference as link text"
```

---

### Task 7: Document the behaviour

**Files:**
- Modify: `docs/local-toolchain-setup.md`

**Interfaces:**
- Consumes: everything above.
- Produces: a documentation subsection; no code.

- [ ] **Step 1: Add the subsection**

In `docs/local-toolchain-setup.md`, inside `## 7. Build targets` (after the `### Build one book in several languages` block, before `## Troubleshooting`), add:

````markdown
### Xref titles in HTML

An interdocument xref with a fragment and no label renders as
`guide › page › section` in HTML, for example
`Administration Guide › SSL Certificates › Podman secrets` for
`xref:administration:ssl-certs.adoc#ssl-certs-podman-secrets[]`. All three
segments are real titles: the guide title comes from the
`= [.title]#{productname} {productnumber}#: …` line of the module nav file, the
page title from the page itself, and the section title from the rendered page.
Nothing is derived from an identifier.

The extension that does this, `lib/antora/xref-titles.js`, also writes
`build/<lang>/xref-titles.json`: guide, page and section titles keyed as the
Asciidoctor-PDF xref converter sees them. PDF output does not use it yet.

A fragment whose anchor does not exist keeps its raw reference as link text and
is reported in one warning per build, so a dead link stays visible. Known dead
anchors are listed in `scripts/xref_titles_allowlist.txt`; `tests.yml` fails the
build when a new one appears.

Run the unit tests with:

```bash
task test:xref-titles
```
````

- [ ] **Step 2: Check the rendered Markdown**

```bash
sed -n '/### Xref titles in HTML/,/task test:xref-titles/p' docs/local-toolchain-setup.md
```

Expected: the section appears once, with balanced code fences.

- [ ] **Step 3: Commit**

```bash
git add docs/local-toolchain-setup.md
git commit -m "Document how HTML xref titles are resolved"
```

---

## Verification

After Task 7, run the full local gate:

```bash
task test:xref-titles
go test ./...
task draft:uyuni-website LANGUAGES=en 2>&1 | tail -20
bash scripts/check_xref_titles.sh build/en/docs
```

All four must pass, and the `xref-titles:` warning must list only the refspecs in `scripts/xref_titles_allowlist.txt`.

## Out of Scope

PR 2 (separate): the Ruby PDF converter (`internal/generate/xrefext.go`) reads `xref-titles.json` and drops `title_case`, `MINOR_WORDS`, the `' Guide'` suffix and the filename fallback.
