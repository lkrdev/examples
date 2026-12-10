# LookML Concept Links (Knowledge Catalog + Looker Extension)

Two-fold example built on `lkr parse lookml-to-links` (`lkr-dev-cli>=0.0.71`):

1. **Knowledge Catalog sync (`sync_kc.py`)** + example merge-to-main workflow (`.github/workflows/sync-lookml-kc.yml`) — promotes concepts, Explore Quick Start `query:` blocks, and LookML fields into first-class searchable Dataplex Knowledge Catalog entries, Business Glossary categories/terms, full Looker URLs, and `EntryLinks` back to Looker-synced Explore and View entries.
2. **Looker Extension (`extension/`)** — TypeScript React shell using `@looker/extension-sdk` (not `@looker/extension-sdk-react`), `swr` (re-fetch on tab focus with a non-flickering loading bar), and self-hosted Pyodide running `lkr.parse.links` + `render_links_html()` directly in the browser.

---

## Looker CLI Authentication

All CLI examples below assume **Looker API key auth** (`LOOKERSDK_BASE_URL`, `LOOKERSDK_CLIENT_ID`, `LOOKERSDK_CLIENT_SECRET`):

```bash
export LOOKERSDK_BASE_URL="https://your-instance.looker.app"
export LOOKERSDK_CLIENT_ID="your_client_id"
export LOOKERSDK_CLIENT_SECRET="your_client_secret"
```

Prefer OAuth2 instead of API keys? See [OAuth2 prerequisites](https://www.lkr.dev/docs/tools/cli/#oauth2-prerequisites).

---

## Part 1: Knowledge Catalog Sync (`sync_kc.py`)

### Why First-Class Entries?

Standard Looker → Knowledge Catalog sync leaves several LookML parameters unsearchable (buried in column annotations or unindexed Looker aspects):

| Standard Looker → KC Gap | What `sync_kc.py` Publishes |
| --- | --- |
| Field `label:` / `label_short` dropped; `tags:`, `filters:`, `sql:` in unsearchable column annotations | First-class `lookml-field` entry with `displayName = label_short \|\| label \|\| name`, searchable `description`, `dataplex-types.global.overview`, and entry-level `lookml-metadata` aspect |
| Explore Quick Start `query:` blocks not searchable (only `LookupContext` after selection) | First-class `lookml-explore-query` entry with `displayName = label`, dimensions/measures/pivots/filters in `description`, `overview`, and `lookml-metadata` |
| Concept/glossary hierarchy & LookML `tags:` not searchable | Dataplex Business Glossary (`GlossaryCategory` up to depth 3 + `GlossaryTerm` leaves) **and** first-class `lookml-concept` entries |
| Cross-explore/field/query links & relative URLs | `definition` `EntryLinks` (field/query → glossary term), `related` `EntryLinks` (peer measures/dates/queries, term ↔ term, and back-links to existing KC-synced `looker-explore` / `looker-view` entries via `searchEntries`), with **all relative URLs expanded to full URLs** via `--looker-base-url` (or `LOOKERSDK_BASE_URL`) |

> Note: `lkr parse lookml-to-links` JSON currently emits `label`, `label_short`, `description`, `filters`, `concepts`, `canonical_field`, `lookml_link`, `source_links`, `explore_url`, and `data_dictionary_url` (not raw field `synonyms` or `tags` yet).

### Run Locally

```bash
# Preview planned payloads without calling Dataplex
uv run --script lookml-concept-links/sync_kc.py \
  --path ./path/to/lookml-project \
  --project my-gcp-project \
  --location us-central1 \
  --looker-base-url "$LOOKERSDK_BASE_URL" \
  --dry-run

# Live sync (uses gcloud auth print-access-token, or pass --gcp-token / GOOGLE_OAUTH_ACCESS_TOKEN)
uv run --script lookml-concept-links/sync_kc.py \
  --path ./path/to/lookml-project \
  --project my-gcp-project \
  --location us-central1 \
  --glossary lookml-concepts \
  --entry-group lookml-concepts \
  --looker-base-url "$LOOKERSDK_BASE_URL"
```

You can also pass `--links-json links.json` instead of `--path` to reuse output from `lkr parse lookml-to-links`. If `LOOKERSDK_BASE_URL` includes `:19999`, `sync_kc.py` strips `:19999` so generated browser links work (pass `--looker-base-url` explicitly to override).

### CI/CD Workflow (Merge to `main`)

Copy [`lookml-concept-links/.github/workflows/sync-lookml-kc.yml`](./.github/workflows/sync-lookml-kc.yml) into `<your-lookml-repo>/.github/workflows/` and copy `sync_kc.py` into that repo (or adjust `SYNC_SCRIPT`). It uses keyless GCP Workload Identity Federation (`google-github-actions/auth@v2`), runs `uvx --from "lkr-dev-cli>=0.0.71" lkr parse lookml-to-links`, and syncs on push to `main` whenever `**.lkml` or `manifest.lkml` changes.

Required GitHub config:
- **Secrets:** `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`
- **Vars:** `LOOKER_BASE_URL`, optional `DATAPLEX_LOCATION` (default `us-central1`), `KC_GLOSSARY_ID`, `KC_ENTRY_GROUP_ID`

---

## Part 2: Looker Extension (`extension/`)

Runs `lkr.parse.links.build_lookml_links` + `render_links_html` directly inside Looker using Pyodide hosted on `cdn.lkr.dev` (zero backend server, zero duplicated SVG rendering).

### How It Works

1. Connects via `@looker/extension-sdk` (`connectExtensionHost` + `LookerExtensionSDK.createClient`).
2. Lists projects (`all_projects`) and remembers the chosen project in `localStorage`.
3. Discovers models from `*.model.lkml` / `*.model` files via `all_project_files`.
4. Calls `all_lookml_models`, keeps matching models with at least one non-hidden explore, and fetches each non-hidden explore with `lookml_model_explore` (`Promise.allSettled`, so a broken explore mid-edit shows a warning pill instead of blanking the map).
5. Uses `swr` with `revalidateOnFocus: true`, `keepPreviousData: true`, and `focusThrottleInterval: 1000` so tabbing back from the LookML IDE refreshes with a thin top progress bar while keeping the previous map visible (and only swaps `srcDoc` when the HTML actually changes).
6. Injects `<base href="<hostUrl>/" target="_blank">` into the generated HTML so relative `/explore/...`, `/projects/...`, and `/extensions/...` links open directly on your Looker instance.

### Build & Install

```bash
cd lookml-concept-links/extension
npm install
npm run typecheck
npm run build
```

Upload `manifest.lkml` and `dist/bundle.js` into a Looker project (or uncomment `url: "https://localhost:8080/bundle.js"` in `manifest.lkml` and run `npm run dev` for local HTTPS dev).

Optional build-time overrides:
- `LKR_VERSION=0.0.71` (default)
- `PYODIDE_CDN_BASE=https://cdn.lkr.dev/examples/pyodide/<version>` (defaults to repo root `.pyodide-version`)

### Pyodide CDN Mirror Workflow

[`.github/workflows/sync-pyodide.yml`](../.github/workflows/sync-pyodide.yml) pins Pyodide via repo root [`.pyodide-version`](../.pyodide-version) (`0.27.8`, Python 3.12), downloads `pyodide-core` + `micropip`/`packaging` + `lkr-dev-cli` + Pyodide's `pydantic`/`pydantic_core` wheels (`sqlglot` and `nodejs_wheel` are stubbed in browser), generates `wheels/index.json`, and uploads to GCS using the standard `/lkrdev-workflows` secrets (`CDN_BUCKET_NAME`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_PROJECT_ID`, `CDN_URL_MAP`, and `vars.CDN_HOST`).
