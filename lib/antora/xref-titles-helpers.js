'use strict'

const XREF_ANCHOR = /<a\b([^>]*)>([^<]*)<\/a>/g
const HEADING = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/g
const ID_ATTR = /\bid="([^"]+)"/
const CLASS_ATTR = /\bclass="([^"]*)"/
const EMPTY_ANCHOR = /<a class="(?:anchor|link)"[^>]*><\/a>/g
const LINK_ANCHOR = /<a class="link"[^>]*>([\s\S]*?)<\/a>/
const SECTNUM = /^\s*\d+(?:\.\d+)*\.\s+/
// A reference with a fragment, as the author wrote it: any of the version@component:module:
// prefix parts may be absent. Without a fragment Antora has already resolved the link text.
const REFSPEC = /^(?:[^\s<>#:]+:){0,3}[^\s<>#:]+\.adoc#\S+$/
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
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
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

const FOOTNOTE = /<sup class="footnote[^"]*"[^>]*>[\s\S]*?<\/sup>/g
const EMPTY_LINK = /<a\b[^>]*><\/a>/g
const LINK = /<a\b[^>]*>([\s\S]*?)<\/a>/g

// The section title is reinserted inside the xref's own <a>, so it must not
// carry anchors, links or footnote markers of its own.
// Only numbered sections get a generated number; a floating or discrete heading
// (class="float") keeps whatever digits its author wrote.
const sectionTitleHtml = (inner, numbered = true) => {
  const link = LINK_ANCHOR.exec(inner)
  const fragment = link ? link[1] : inner.replace(EMPTY_ANCHOR, '')
  const title = fragment
    .replace(FOOTNOTE, '')
    .replace(EMPTY_LINK, '')
    .replace(LINK, '$1')
  return (numbered ? title.replace(SECTNUM, '') : title).trim()
}

const collectHeadings = (html, into) => {
  HEADING.lastIndex = 0
  let match
  while ((match = HEADING.exec(html))) {
    const id = ID_ATTR.exec(match[2])
    if (!id) continue
    const titleHtml = sectionTitleHtml(match[3], !CLASS_ATTR.test(match[2]))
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

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

const escapeHtml = (text) => text.replace(/[&<>]/g, (char) => HTML_ESCAPES[char])

// Attribute references and inline markup left in the title mean the plain text
// is not what readers see, so such a title is treated as missing.
const UNRENDERED_MARKUP = /[{}]|\[\.|\]#/

const guideTitleFromNav = (source) => {
  const match = NAV_TITLE.exec(source)
  const title = match ? match[1].trim() : null
  return title && !UNRENDERED_MARKUP.test(title) ? title : null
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
  escapeHtml,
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
