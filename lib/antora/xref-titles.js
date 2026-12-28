'use strict'

// Antora extension: readable link text for interdocument xrefs with a fragment.
//
// `xref:administration:ssl-certs.adoc#some-anchor[]` has no label, and Antora
// only resolves link text for page-level references, so it renders the raw
// reference. On `documentsConverted` this extension replaces that text with a
// breadcrumb of real titles, naming only what the reader does not already have:
//
//   same page                  section
//   same guide, other page     page > section
//   other guide                guide > page > section
//
// A guide is a module of one component and version. Titles come from the page
// itself (page), the rendered headings (section) and the module nav file's
// `= [.title]#...#: Name` line (guide); nothing is derived from an identifier.
//
// A fragment with no matching heading keeps its raw text and is reported in one
// warning per build, so a dead link stays visible; scripts/check_xref_titles.sh
// fails CI on any raw reference left in the output.
//
// It also writes `<output dir>/xref-titles.json`, the same titles as plain text
// keyed by `module:page.adoc`, for the PDF xref converter (not used there yet).

const { mkdirSync, renameSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const {
  breadcrumbSegments,
  collectHeadings,
  composeBreadcrumb,
  escapeHtml,
  guideTitleFromNav,
  htmlToPlainText,
  rewriteXrefLabels,
} = require('./xref-titles-helpers.js')

const SCHEMA = 1
const SEPARATOR = ' \u203a '
const MAP_NAME = 'xref-titles.json'

const moduleKey = ({ component, version, module }) => `${component}@${version}:${module}`

const pageKey = ({ component, version, module, relative }) => `${component}@${version}:${module}:${relative}`

const withoutVersion = (key) => key.slice(key.indexOf(':') + 1)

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
      const segments = breadcrumbSegments(file.src, target.src, {
        guide: guides.has(moduleKey(target.src)) ? escapeHtml(guides.get(moduleKey(target.src))) : null,
        page: pageTitle,
        section: section.html,
      })
      return composeBreadcrumb(segments, SEPARATOR)
    }
    const next = rewriteXrefLabels(html, lookup, unresolved)
    if (next !== html) file.contents = Buffer.from(next)
  }
}

const isOn = (value) => value === true || String(value) === 'true'

const sortedByKey = (entries) =>
  Object.fromEntries(
    [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )

const buildTitleMap = ({ product, lang, guides, pageTitles, headings }) => ({
  schema: SCHEMA,
  product: product ?? null,
  lang: lang ?? null,
  guides: sortedByKey([...guides].map(([key, title]) => [withoutVersion(key), title])),
  pages: sortedByKey(
    [...pageTitles].map(([key, title]) => [
      withoutVersion(key),
      {
        title: title == null ? null : htmlToPlainText(title),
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

const warnUnresolved = (logger, unresolved) => {
  const list = [...unresolved].sort().map((refspec) => `\n  ${refspec}`).join('')
  logger.warn(`xref-titles: no title for ${unresolved.size} fragment xref(s):${list}`)
}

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
