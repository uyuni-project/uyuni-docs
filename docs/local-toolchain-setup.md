# Local Toolchain Setup

This guide installs everything needed to build the documentation directly on your machine without a container.

**Supported platforms:** openSUSE Leap 15.6 / SUSE Linux Enterprise 15 SP6, openSUSE Tumbleweed, Ubuntu 24.04 LTS

---

## 1. Install Task

[Task](https://taskfile.dev) is the build runner that replaces Make.

```bash
sh -c "$(curl --location https://taskfile.dev/install.sh)" -- -d -b ~/.local/bin
```

The installer places the `task` binary in `~/.local/bin`. Make sure that directory is on your `$PATH`:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
```

> **openSUSE Leap 15.6 / Leap 16:** Do not install Task via `zypper` — the packaged version is too old (2.x).
> Always use the install script above.

Verify:
```bash
task --version
# Task version: v3.43.3 (or newer)
```

---

## 2. Install Go

The build system includes a Go binary (`cmd/docbuild`) that generates Antora configuration files.

**openSUSE / SLES:**
```bash
sudo zypper install go
```

**Ubuntu:**
```bash
sudo apt-get install -y golang-go
```

Or install the upstream binary (recommended for latest version):
```bash
GO_VERSION=1.24.3
curl -fsSL https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz | sudo tar -C /usr/local -xz
echo 'export PATH="/usr/local/go/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

Verify:
```bash
go version
# go version go1.24.3 linux/amd64 (or newer)
```

---

## 3. Install Node.js and Antora

Antora requires Node.js 18 or newer. Node.js 22 LTS is recommended.

**openSUSE / SLES:**
```bash
sudo zypper install nodejs22 npm22
```

**Ubuntu:**
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

Install Antora and extensions globally:
```bash
npm install -g \
    @antora/cli \
    @antora/site-generator \
    @antora/lunr-extension \
    @asciidoctor/tabs
```

Verify:
```bash
antora --version
```

---

## 4. Install Ruby and Asciidoctor PDF

**openSUSE / SLES:**
```bash
sudo zypper install ruby ruby-devel gcc make
```

**Ubuntu:**
```bash
sudo apt-get install -y ruby ruby-dev build-essential
```

Install Asciidoctor PDF and the Rouge syntax highlighter:
```bash
gem install asciidoctor-pdf rouge --no-document
```

Verify:
```bash
asciidoctor-pdf --version
```

---

## 5. Install po4a (for translation builds only)

You only need this if you work on translated builds.

**openSUSE / SLES:**
```bash
sudo zypper install po4a
```

**Ubuntu:**
```bash
sudo apt-get install -y po4a
```

---

## 6. Build the Go binary and generate configs

After cloning the repository, run these once:

```bash
task setup    # Compiles cmd/docbuild → .bin/docbuild
task gen      # Generates the site configs and xref-converter extension from config.yml
```

---

## 7. Build targets

Run `task` (no arguments) to see all available targets grouped by category.

```bash
# Full publish (HTML + PDFs + zips)
task publish:dsc            # MLM — documentation.suse.com
task publish:uyuni          # Uyuni — website
task publish:webui-mlm      # MLM WebUI
task publish:webui-uyuni    # Uyuni WebUI

# PDF builds
task pdf:mlm                # All MLM PDFs — all books, all languages
task pdf:uyuni              # All Uyuni PDFs — all books, all languages
task pdf:all                # All PDFs

# OBS packages
task obs:mlm                # OBS source packages for MLM
task obs:uyuni              # OBS source packages for Uyuni

# Validation
task validate:mlm           # Antora xref validation — MLM
task validate:uyuni         # Antora xref validation — Uyuni

# Cleanup
task clean                  # Remove build/, translations/, .cache/
```

### Limiting languages

Each task builds all four languages by default. `LANGUAGES=` selects fewer:

```bash
task pdf:mlm LANGUAGES=en
task publish:uyuni LANGUAGES="en ja"
```

`LANGUAGES=` selects the languages to build. The `translations` step always
processes all the languages, because po4a reads the `.po` files directly.

`LANGUAGES=` must give one language or more, and each name must be `en`, `ja`,
`zh_CN` or `ko`. An empty or incorrect value stops the build. `task --dry`
makes the same check.

`export LANGUAGES=en` sets the default for the subsequent commands. A
`LANGUAGES=` on the command line has a higher precedence.

### Controlling concurrency

PDF books and po4a both run one job for each core. `JOBS=` caps both:

```bash
task pdf:mlm LANGUAGES=en JOBS=4
```

More po4a jobs than translation configs gives no gain.

### Build one PDF book

Use the `pdf` task with `BOOK=`, `PRODUCT=`, and `LANGUAGES=` variables:

```bash
# Build the Administration Guide for MLM in English
task pdf BOOK=administration PRODUCT=mlm LANGUAGES=en

# Build the Installation and Upgrade Guide for Uyuni in Japanese
task pdf BOOK=installation-and-upgrade PRODUCT=uyuni LANGUAGES=ja

# Build one book in several languages
task pdf BOOK=administration PRODUCT=mlm LANGUAGES="en ja"
```

Without `LANGUAGES=` this builds the book in every language.

Available books: `installation-and-upgrade` `client-configuration` `administration` `reference` `retail` `common-workflows` `specialized-guides` `legal`

Available languages: `en` `ja` `zh_CN` `ko`

Output is written to `build/{lang}/pdf/`.

---

### Xref titles in HTML

An interdocument xref with a fragment and no label renders as a breadcrumb of
real titles. It names only as much of the target as the reader does not already
have:

| Link goes to | Link text |
|---|---|
| The same page | `section` |
| Another page of the same guide | `page › section` |
| Another guide | `guide › page › section` |

For example `xref:administration:ssl-certs.adoc#ssl-certs-podman-secrets[]`
renders as `Administration Guide › SSL Certificates › Podman secrets` from the
Reference Guide, and as `SSL Certificates › Podman secrets` from another
Administration Guide page. A guide is a module of one component and version.
The guide title comes from the `= [.title]#{productname} {productnumber}#: …`
line of the module nav file, the page title from the page itself, and the
section title from the rendered page. Nothing is derived from an identifier.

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

## Troubleshooting

**`antora: command not found`**
npm global binaries are not in your PATH. Add the npm global bin directory:
```bash
echo 'export PATH="$(npm -g bin):$PATH"' >> ~/.bashrc && source ~/.bashrc
```

**`asciidoctor-pdf: command not found`**
Ruby gem binaries are not in your PATH. Add:
```bash
echo 'export PATH="$(ruby -e "puts Gem.user_dir")/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

**Go build fails with `go.mod` errors**
Ensure you are at least on Go 1.22:
```bash
go version
```
If your distro ships an older version, install from [go.dev/dl](https://go.dev/dl/).
