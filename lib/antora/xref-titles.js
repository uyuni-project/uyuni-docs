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
