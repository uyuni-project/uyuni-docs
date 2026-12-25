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
  const key = 'docs@undefined:administration:ssl-certs.adoc'
  assert.equal(pageTitles.get(key), 'SSL Certificates')
  assert.deepEqual(headings.get(key).get('ssl-certs-podman-secrets'), {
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
    `class="xref page">SSL Certificates${SEPARATOR}Podman secrets<`,
    'class="xref page">Podman secrets<',
    'class="xref page">administration:ssl-certs.adoc#nope<',
  ])
  assert.deepEqual([...unresolved], ['administration:ssl-certs.adoc#nope'])
})

const rewriteAll = (files) => {
  const contentCatalog = catalog(files)
  rewriteCatalog(
    contentCatalog,
    { guides: collectGuides(contentCatalog), ...collectPages(contentCatalog) },
    new Set()
  )
}

const REF = '<a href="x.html#ssl-certs-podman-secrets" class="xref page">administration:ssl-certs.adoc#ssl-certs-podman-secrets</a>'

test('rewriteCatalog names the guide only when the link leaves its module', () => {
  const files = [
    ...fixture(),
    nav({ module: 'reference', source: '= [.title]#{productname} {productnumber}#: Reference Guide\n' }),
    page({ module: 'reference', relative: 'overview.adoc', title: 'Overview', html: `<p>${REF}</p>` }),
  ]
  rewriteAll(files)
  assert.match(
    files[4].contents.toString(),
    new RegExp(`>Administration Guide${SEPARATOR}SSL Certificates${SEPARATOR}Podman secrets<`)
  )
})

test('rewriteCatalog gives only the section for a link to its own page', () => {
  const files = [
    nav({ source: NAV_SOURCE }),
    page({
      relative: 'ssl-certs.adoc',
      title: 'SSL Certificates',
      html: `${SSL_CERTS_HTML}\n<p>${REF}</p>`,
    }),
  ]
  rewriteAll(files)
  assert.match(files[1].contents.toString(), />Podman secrets<\/a>/)
  assert.doesNotMatch(files[1].contents.toString(), /SSL Certificates\s*›/)
})

test('rewriteCatalog treats another version of the same module as another guide', () => {
  const files = fixture()
  files[2].src.version = '5.1'
  const contentCatalog = {
    ...catalog(files),
    resolveResource: () => files[1],
  }
  rewriteCatalog(
    contentCatalog,
    { guides: collectGuides(catalog(files)), ...collectPages(catalog(files)) },
    new Set()
  )
  assert.match(
    files[2].contents.toString(),
    new RegExp(`>Administration Guide${SEPARATOR}SSL Certificates${SEPARATOR}Podman secrets<`)
  )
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
  const dir = tmpDir()
  register.call(context)
  listener({
    contentCatalog,
    playbook: { output: { dir } },
    siteAsciiDocConfig: { attributes: {} },
  })
  fs.rmSync(dir, { recursive: true, force: true })
  assert.match(
    files[2].contents.toString(),
    new RegExp(`class="xref page">SSL Certificates${SEPARATOR}Podman secrets<`)
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /administration:ssl-certs\.adoc#nope/)
})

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

test('buildTitleMap writes page titles as plain text', () => {
  const pageTitles = new Map([['docs@5.1:administration:live-patching.adoc', 'Live Patching on SLES&#160;12 &amp; <code>mgr</code>']])
  const map = buildTitleMap({ guides: new Map(), pageTitles, headings: new Map() })
  assert.equal(map.pages['administration:live-patching.adoc'].title, 'Live Patching on SLES\u00a012 & mgr')
})

test('rewriteCatalog keeps the titles of two versions of one page apart', () => {
  const old = page({ relative: 'ssl-certs.adoc', title: 'Old SSL', html: SSL_CERTS_HTML.replace('Podman secrets', 'Old secrets') })
  old.src.version = '5.0'
  const current = page({ relative: 'ssl-certs.adoc', title: 'New SSL', html: SSL_CERTS_HTML })
  current.src.version = '5.1'
  const source = page({ module: 'reference', relative: 'a.adoc', title: 'A', html: `<p>${REF}</p>` })
  source.src.version = '5.1'
  const files = [old, current, source]
  const contentCatalog = { ...catalog(files), resolveResource: (spec, from) =>
    files.find((f) => f.src.version === from.version && f.src.module === 'administration') }
  rewriteCatalog(contentCatalog, { guides: new Map(), ...collectPages(contentCatalog) }, new Set())
  assert.match(source.contents.toString(), />New SSL \u203a Podman secrets</)
})

test('rewriteCatalog escapes the guide title', () => {
  const files = [
    nav({ source: '= [.title]#{productname} {productnumber}#: Install & <Upgrade>\n' }),
    page({ relative: 'ssl-certs.adoc', title: 'SSL Certificates', html: SSL_CERTS_HTML }),
    nav({ module: 'reference', source: '= [.title]#{productname} {productnumber}#: Reference Guide\n' }),
    page({ module: 'reference', relative: 'overview.adoc', title: 'Overview', html: `<p>${REF}</p>` }),
  ]
  rewriteAll(files)
  assert.match(files[3].contents.toString(), />Install &amp; &lt;Upgrade&gt; \u203a SSL Certificates/)
})
