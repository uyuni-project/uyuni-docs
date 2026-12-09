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
