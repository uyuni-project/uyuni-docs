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

// Strip until stable: a single pass turns `<<b>script>` into `<script>`.
const stripTags = (html) => {
  let previous
  let text = html
  do {
    previous = text
    text = text.replace(TAG, '')
  } while (text !== previous)
  return text
}

const htmlToPlainText = (html) => decodeEntities(stripTags(html))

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

const sameModule = (a, b) =>
  a.component === b.component && a.version === b.version && a.module === b.module

const samePage = (a, b) => sameModule(a, b) && a.relative === b.relative

// Name only as much of the target as the reader does not already have: the
// guide when the link leaves its module, the page when it leaves its page.
const breadcrumbSegments = (source, target, { guide, page, section }) => {
  if (samePage(source, target)) return [section]
  if (sameModule(source, target)) return [page, section]
  return [guide, page, section]
}

const composeBreadcrumb = (segments, separator) =>
  segments.filter((segment) => segment != null && segment !== '').join(separator)

module.exports = {
  breadcrumbSegments,
  collectHeadings,
  composeBreadcrumb,
  decodeEntities,
  guideTitleFromNav,
  htmlToPlainText,
  isRefspec,
  rewriteXrefLabels,
  sectionTitleHtml,
}
