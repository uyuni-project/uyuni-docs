#!/usr/bin/env bash
# Fail when a published page still shows a raw interdocument xref as link text.
#
# The Antora extension lib/antora/xref-titles.js rewrites such links as
# "guide > page > section". Anything left over is either a known dead anchor
# (listed in xref_titles_allowlist.txt) or a regression.
#
# Usage: check_xref_titles.sh [site-directory]
set -u

dir="${1:-build/en}"
here="$(cd "$(dirname "$0")" && pwd)"
allowlist="${here}/xref_titles_allowlist.txt"

if [ ! -d "${dir}" ] ; then
    echo "$0: no such directory: ${dir}" >&2
    exit 2
fi

# Antora uses the reference exactly as the author wrote it as link text, so the
# prefix may be absent (page.adoc#x), relative (./a/page.adoc#x) or carry a
# version and component (5.1@docs:module:page.adoc#x). Match any xref page link
# whose visible text is a single .adoc reference, whatever other attributes
# or roles the anchor has.
found=$(
    grep -rhoE '<a [^>]*class="xref page[^"]*"[^>]*>[^<[:space:]]+\.adoc(#[^<[:space:]]*)?<' "${dir}" \
    | sed -E 's/.*>([^<>]*)<$/\1/' \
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
