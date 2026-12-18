#!/bin/bash
# patch-content.sh
# Applies the fixes the docs repos' content needs for the Docusaurus 3 build.
# content/ is committed as a verbatim mirror of the docs repos (docs-sync/README.md); this script
# changes the build's own copy and is run before every build. Never commit what it changes:
# `node docs-sync/scripts/sync.mjs --verify` fails if content/ differs from the docs repos.

set -e

echo "Staging opcon-docs versions from the mirror..."

# Docusaurus reads a plugin's versions from <id>_versioned_docs, <id>_versioned_sidebars and
# <id>_versions.json next to docusaurus.config.js. docs-sync mirrors them with the rest of
# opcon-docs, under content/; copy them into app/ for the build.
VERSIONED_SRC="content/smatechnologies/opcon-docs"
if [ -f "$VERSIONED_SRC/versions.json" ]; then
  rm -rf app/opcon-docs_versioned_docs app/opcon-docs_versioned_sidebars
  cp -R "$VERSIONED_SRC/versioned_docs" app/opcon-docs_versioned_docs
  cp -R "$VERSIONED_SRC/versioned_sidebars" app/opcon-docs_versioned_sidebars
  cp "$VERSIONED_SRC/versions.json" app/opcon-docs_versions.json
  echo "  Staged: $(tr -d '[:space:]' < app/opcon-docs_versions.json)"
else
  echo "  $VERSIONED_SRC/versions.json is missing. Run: node docs-sync/scripts/sync.mjs --only opcon-docs" >&2
  exit 1
fi

echo "Patching versioned sidebar names for Docusaurus 3 compatibility..."

# Docusaurus 3 no longer accepts "version-X.Y/" prefix in versioned sidebar keys or doc IDs.
# Fix all sidebar files that contain the legacy prefix pattern, regardless of version number.
for FILE in app/opcon-docs_versioned_sidebars/version-*-sidebars.json \
            app/ibm-i-agent-docs_versioned_sidebars/version-*-sidebars.json; do
  if [ -f "$FILE" ]; then
    # Extract version from filename (e.g. version-26.0-sidebars.json -> 26.0)
    VERSION=$(basename "$FILE" | sed 's/version-\(.*\)-sidebars\.json/\1/')
    if grep -q "\"version-${VERSION}/" "$FILE"; then
      sed -i "s/\"version-${VERSION}\/mySidebar\"/\"mySidebar\"/g" "$FILE"
      sed -i "s/\"id\": \"version-${VERSION}\//\"id\": \"/g" "$FILE"
      echo "  Patched: $FILE"
    fi
  fi
done

echo "Patching invalid URLs in SSO configuration docs..."

# https://host:80443 has an invalid port (>65535) which causes MDX URL-parse errors.
SSO_FILE="Files/UI/Solution-Manager/Library/ServerOptions/Managing-SSO-Configurations.md"
for DIR in \
  "app/opcon-docs_versioned_docs/version-22.0" \
  "app/opcon-docs_versioned_docs/version-23.0" \
  "app/opcon-docs_versioned_docs/version-25.0" \
  "app/opcon-docs_versioned_docs/version-26.0" \
  "content/smatechnologies/opcon-docs/docs" \
  "content/smatechnologies/opcon-docs/opcon-docs/docs"; do
  FILE="$DIR/$SSO_FILE"
  if [ -f "$FILE" ]; then
    sed -i 's/\*\*https:\/\/host:80443\/login\/callback\*\*/`https:\/\/host:80443\/login\/callback`/g' "$FILE"
    sed -i 's/\*\*https:\/\/host:80443\*\*/`https:\/\/host:80443`/g' "$FILE"
    echo "  Patched: $FILE"
  fi
done

echo "Patching invalid angle-bracket URL in Jaspersoft connector docs..."

# http://<I.P.>:8080/... contains angle brackets which break MDX link parsing.
JASPER="content/smatechnologies/jaspersoft-connector-docs/docs/appendix-c.md"
if [ -f "$JASPER" ]; then
  sed -i 's/\[`http:\/\/<I\.P\.>:8080\/jasperserver-pro\/login\.html`\](http:\/\/<I\.P\.>:8080\/jasperserver-pro\/login\.html)/`http:\/\/<I.P.>:8080\/jasperserver-pro\/login.html`/g' "$JASPER"
  echo "  Patched: $JASPER"
fi

echo "Patching admonition syntax for Docusaurus 3 compatibility..."

# Docusaurus 3 requires lowercase admonition types and exactly three colons.
# Find all .md files in content/ and versioned_docs, fix known issues:
#   :::NOTE  -> :::note
#   :::CAUTION -> :::caution
#   :::WARNING -> :::warning
#   :::TIP -> :::tip
#   :::INFO -> :::info
#   :::DANGER -> :::danger
#   ::note (two colons) -> :::note  (three colons)
find content app/opcon-docs_versioned_docs app/ibm-i-agent-docs_versioned_docs \
  -name "*.md" -type f | while read -r FILE; do
  if grep -qE '^:::NOTE|^:::CAUTION|^:::WARNING|^:::TIP|^:::INFO|^:::DANGER|^::note|^::tip|^::warning|^::info|^::caution|^::danger' "$FILE" 2>/dev/null; then
    sed -i \
      -e 's/^:::NOTE$/:::note/' \
      -e 's/^:::CAUTION$/:::caution/' \
      -e 's/^:::WARNING$/:::warning/' \
      -e 's/^:::TIP$/:::tip/' \
      -e 's/^:::INFO$/:::info/' \
      -e 's/^:::DANGER$/:::danger/' \
      -e 's/^::note$/:::note/' \
      -e 's/^::tip$/:::tip/' \
      -e 's/^::warning$/:::warning/' \
      -e 's/^::info$/:::info/' \
      -e 's/^::caution$/:::caution/' \
      -e 's/^::danger$/:::danger/' \
      "$FILE"
    echo "  Patched admonitions: $FILE"
  fi
done

echo "Converting Pandoc RST table formats to GFM pipe tables..."

# Pandoc-generated content from FrameMaker/Word uses RST simple table syntax
# (space-aligned columns) and grid tables (+---+---+) that Docusaurus cannot render.
# convert-rst-tables.js converts them to GFM pipe tables.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$SCRIPT_DIR/convert-rst-tables.js" \
  content \
  app/opcon-docs_versioned_docs \
  app/ibm-i-agent-docs_versioned_docs

echo "Wrapping event type headings in backticks for correct TOC display..."

# Headings like '### $CALENDAR:ADD' contain special characters that cause
# Docusaurus's TOC to display only the text before the colon. Wrapping in
# backticks makes them inlineCode nodes, serialized in full by the TOC builder.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$SCRIPT_DIR/fix-event-headings.js" \
  content \
  app/opcon-docs_versioned_docs

echo "Setting MDX format for index pages with JSX card grids..."

# In Docusaurus 3, .md files are processed as CommonMark by default (not MDX).
# Index pages that use JSX inline styles (style={{...}}) need format: mdx
# to compile the JSX correctly. The mdx.format frontmatter key overrides the
# global markdown.format: 'detect' setting for individual files.
find content -name "index.md" -type f | while read -r FILE; do
  if grep -q "style={{" "$FILE" && ! grep -q "^mdx:" "$FILE"; then
    awk '/^---$/{c++; if(c==2){print "mdx:"; print "  format: mdx"}} {print}' "$FILE" > "${FILE}.tmp" && mv "${FILE}.tmp" "$FILE"
    echo "  Set mdx format: $FILE"
  fi
done

echo "Applying tracked file overrides from patches/..."

# Files in patches/ mirror the app/ directory structure and override
# the corresponding azcopy-downloaded files. Add subdirectories here
# as needed for future per-version overrides.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -d "$SCRIPT_DIR/patches" ]; then
  find "$SCRIPT_DIR/patches" -type f | while read -r PATCH_FILE; do
    REL="${PATCH_FILE#$SCRIPT_DIR/patches/}"
    TARGET="$REL"
    if [ -f "$TARGET" ] || [ -d "$(dirname "$TARGET")" ]; then
      cp "$PATCH_FILE" "$TARGET"
      echo "  Applied patch: $TARGET"
    fi
  done
fi

echo "Content patching complete."
