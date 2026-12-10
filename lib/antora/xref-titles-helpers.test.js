'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  breadcrumbSegments,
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

test('htmlToPlainText leaves no tag behind nested markup', () => {
  assert.equal(htmlToPlainText('<<b>script>alert(1)</b>'), 'script>alert(1)')
  assert.doesNotMatch(htmlToPlainText('<<<b>b>script>'), /<script/)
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

test('breadcrumbSegments names only what the link leaves behind', () => {
  const titles = { guide: 'Guide', page: 'Page', section: 'Section' }
  const at = (module, relative, extra = {}) => ({ component: 'docs', version: '5.2', module, relative, ...extra })
  assert.deepEqual(breadcrumbSegments(at('a', 'x.adoc'), at('a', 'x.adoc'), titles), ['Section'])
  assert.deepEqual(breadcrumbSegments(at('a', 'x.adoc'), at('a', 'y.adoc'), titles), ['Page', 'Section'])
  assert.deepEqual(breadcrumbSegments(at('a', 'x.adoc'), at('b', 'x.adoc'), titles), ['Guide', 'Page', 'Section'])
  assert.deepEqual(
    breadcrumbSegments(at('a', 'x.adoc'), at('a', 'x.adoc', { version: '5.1' }), titles),
    ['Guide', 'Page', 'Section']
  )
  assert.deepEqual(
    breadcrumbSegments(at('a', 'x.adoc'), at('a', 'x.adoc', { component: 'other' }), titles),
    ['Guide', 'Page', 'Section']
  )
})
