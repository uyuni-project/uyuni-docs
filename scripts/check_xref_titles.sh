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
