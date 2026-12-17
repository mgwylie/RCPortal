#!/usr/bin/env bash
# Builds RCPortal and assembles a self-contained deployment package (deploy/rcportal.zip) for Azure App Service
# (Linux, Node.js). The same package is deployed to the test and the production App Service; only their settings differ.
# Needs the shared CrawfishDimple code (npm run shared:fetch) – the CI workflow fetches it with SHARED_REPO_TOKEN.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/deploy/app"
rm -rf "$ROOT/deploy" && mkdir -p "$OUT"

[ -d "$ROOT/shared/crawfishdimple/server/src" ] || { echo "shared/crawfishdimple is missing: run npm run shared:fetch"; exit 1; }
npm --prefix "$ROOT" ci
node "$ROOT/scripts/shared.mjs" build
node "$ROOT/scripts/shared.mjs" check
npm --prefix "$ROOT" --workspace client run build
npm --prefix "$ROOT" --workspace server run build

cp -r "$ROOT/server/dist" "$OUT/dist"
cp -r "$ROOT/client/dist" "$OUT/public"
cp -r "$ROOT/docs/help" "$OUT/help"
# CrawfishDimple's PHMSA code (transpiled), its PHMSA form files and help – one codebase, pinned in shared/crawfishdimple.json
mkdir -p "$OUT/shared/crawfishdimple/server" "$OUT/shared/crawfishdimple/docs"
cp -r "$ROOT/shared/crawfishdimple/server/dist" "$OUT/shared/crawfishdimple/server/dist"
cp -r "$ROOT/shared/crawfishdimple/server/assets" "$OUT/shared/crawfishdimple/server/assets"
cp -r "$ROOT/shared/crawfishdimple/docs/help" "$OUT/shared/crawfishdimple/docs/help"
cp "$ROOT/shared/crawfishdimple/COMMIT" "$OUT/shared/crawfishdimple/COMMIT"
# PHMSA's historical incident files, loaded once when RCPortal owns its PHMSA database (PHMSA_DB_MODE=owned)
mkdir -p "$OUT/data/phmsa" && cp "$ROOT"/shared/crawfishdimple/reference/incident_gas_distribution_*.zip "$OUT/data/phmsa/" 2>/dev/null || true
# Outlook add-in manifests (test and production) – downloadable by administrators from /addin/
mkdir -p "$OUT/public/addin" && cp "$ROOT"/outlook-addin/manifest.*.xml "$OUT/public/addin/" 2>/dev/null || true

# the server's production dependencies (npm workspaces: install from the server's package.json alone)
node -e '
const p = require(process.argv[1]); delete p.devDependencies; delete p.scripts.dev; p.name = "rcportal";
p.overrides = require(process.argv[3]).overrides;  // the root package.json pins patched transitive dependencies
require("fs").writeFileSync(process.argv[2], JSON.stringify(p, null, 2));' "$ROOT/server/package.json" "$OUT/package.json" "$ROOT/package.json"
cp "$ROOT/package-lock.json" "$OUT/package-lock.json"
(cd "$OUT" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --package-lock=false && rm -f package-lock.json)

BUILD_NUMBER="${GITHUB_RUN_NUMBER:-local}" \
BUILD_COMMIT="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)}" \
BUILD_BRANCH="${GITHUB_REF_NAME:-$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)}" \
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ number: process.env.BUILD_NUMBER, builtAt: new Date().toISOString(), commit: process.env.BUILD_COMMIT, branch: process.env.BUILD_BRANCH, crawfishdimple: require("fs").readFileSync(process.argv[2], "utf8").trim() }, null, 1))' "$OUT/build-info.json" "$ROOT/shared/crawfishdimple/COMMIT"
cat "$OUT/build-info.json"
(cd "$OUT" && zip -qr "$ROOT/deploy/rcportal.zip" .)
echo "Package: $ROOT/deploy/rcportal.zip"
