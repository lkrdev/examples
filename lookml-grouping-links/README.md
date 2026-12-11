# LookML Grouping Links (Knowledge Catalog + Looker Extension)

Two-fold example built on `lkr parse lookml-to-links` (`lkr-dev-cli>=0.0.74`):

1. **Knowledge Catalog sync (`sync_kc.py`)** + example merge-to-main workflow (`.github/workflows/sync-lookml-kc.yml`) — promotes groupings, Explore Quick Start `query:` blocks, and LookML fields into first-class searchable Dataplex Knowledge Catalog entries, Business Glossary categories/terms, full Looker URLs, and `EntryLinks` back to Looker-synced Explore and View entries.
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

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env` and pass it to `uv run --env-file lookml-grouping-links/.env ...` (or `uvx --env-file ...`).

| Variable | `sync_kc.py` | `adk_agent/` | Extension build | Default / Notes |
| --- | --- | --- | --- | --- |
| `GCP_PROJECT_ID` | **Required** (or `--project`) | **Required** | — | Knowledge Catalog GCP project ID |
| `DATAPLEX_LOCATION` | Optional | Optional | — | `us-central1` |
| `GOOGLE_OAUTH_ACCESS_TOKEN` | Optional | Optional | — | Falls back to `gcloud auth print-access-token` |
| `GCP_PROJECT_NUMBER` | Optional | — | — | Skips lookup from EntryGroup `_entry` resource for `@dataplex` term links |
| `KC_GLOSSARY_ID` | Optional | — | — | `lookml-groupings` |
| `KC_ENTRY_GROUP_ID` | Optional | — | — | `lookml-groupings` |
| `KC_GROUPING_ENTRY_TYPE` | Optional | — | — | `lookml-grouping` (override e.g. `lookml-concept`; disable with `--no-grouping-entries`) |
| `LOOKERSDK_BASE_URL` | Optional | Optional | — | Expands relative URLs in `sync_kc.py`; derives `/mcp` if `LOOKER_MCP_URL` is unset (strips `:19999`) |
| `LOOKERSDK_CLIENT_ID` | — | **Required** | — | Used by `lkr schema` in `adk_agent/` (API key auth; omit if using `lkr` OAuth2) |
| `LOOKERSDK_CLIENT_SECRET` | — | **Required** | — | Used by `lkr schema` in `adk_agent/` (API key auth; omit if using `lkr` OAuth2) |
| `GOOGLE_API_KEY` | — | **Required** | — | Gemini API key for ADK |
| `LOOKER_MCP_URL` | — | **Required*** | — | `https://<instance>/mcp` (*derived from `LOOKERSDK_BASE_URL` if unset) |
| `LOOKER_MCP_TOKEN` | — | Optional | — | Static OAuth 2.1 bearer token (used only if API3 creds are unset; otherwise auto-minted via `/api/4.0/login`) |
| `ADK_MODEL` | — | Optional | — | `gemini-flash-latest` |
| `ADK_THINKING_BUDGET` | — | Optional | — | `0` (set `-1` for dynamic thinking) |
| `LOOKER_SKILLS_DIR` | — | Optional | — | Override skills dir (defaults to bundled `.agents/skills/`, containing `lookml-grouping-linking/SKILL.md`) |
| `LKR_DEV` | — | Optional | — | Set `1`/`true`/`yes` to pass `--dev` to `lkr` and align Looker MCP session to the `dev` workspace |
| `SCHEMA_CACHE_DIR` | — | Optional | — | `~/.cache/lookml-links-adk` |
| `SCHEMA_CACHE_TTL_SECONDS` | — | Optional | — | `3600` |
| `ADK_REFRESH_SCHEMAS` | — | Optional | — | Set `1` to bypass cached explore schemas |
| `ADK_SKIP_WARMUP` | — | Optional | — | Set `1` to skip startup `system=LOOKER` cache warmup |
| `LKR_VERSION` | — | — | Optional | `0.0.74` (build-time `DefinePlugin`) |
| `PYODIDE_CDN_BASE` | — | — | Optional | `https://cdn.lkr.dev/examples/pyodide/<.pyodide-version>` |

*(All `adk_agent/` and `sync_kc.py` variables can also come straight from your shell or `--env-file`. The browser extension itself uses no runtime GCP/Looker env vars.)*

---

## Part 1: Knowledge Catalog Sync (`sync_kc.py`)

### Why First-Class Entries?

Standard Looker → Knowledge Catalog sync leaves several LookML parameters unsearchable (buried in column annotations or unindexed Looker aspects):

| Standard Looker → KC Gap | What `sync_kc.py` Publishes |
| --- | --- |
| Field `label:` / `label_short` dropped; `tags:`, `filters:`, `sql:` in unsearchable column annotations | First-class `lookml-field` entry with `displayName = label_short \|\| label \|\| name`, searchable `description`, `dataplex-types.global.overview`, and entry-level `lookml-metadata` aspect |
| Explore Quick Start `query:` blocks not searchable (only `LookupContext` after selection) | First-class `lookml-explore-query` entry with `displayName = label`, dimensions/measures/pivots/filters in `description`, `overview`, and `lookml-metadata` |
| Grouping/glossary hierarchy & LookML `tags:` not searchable | Dataplex Business Glossary (`GlossaryCategory` up to depth 3 + `GlossaryTerm` leaves) **and** optional first-class `lookml-grouping` entries (override via `--grouping-entry-type` or disable via `--no-grouping-entries`) |
| Cross-explore/field/query links & relative URLs | `definition` `EntryLinks` (field/query → glossary term), `related` `EntryLinks` (peer measures/dates/queries, term ↔ term, and back-links to existing KC-synced `looker-explore` / `looker-view` entries via `searchEntries`), with **all relative URLs expanded to full URLs** via `--looker-base-url` (or `LOOKERSDK_BASE_URL`) |

> Note: `lkr parse lookml-to-links` JSON currently emits `label`, `label_short`, `description`, `filters`, `groupings`, `canonical_field`, `lookml_link`, `source_links`, `explore_url`, and `data_dictionary_url` (not raw field `synonyms` or `tags` yet).

### Run Locally

```bash
# Preview planned payloads without calling Dataplex
uv run --script lookml-grouping-links/sync_kc.py \
  --path ./path/to/lookml-project \
  --project my-gcp-project \
  --location us-central1 \
  --looker-base-url "$LOOKERSDK_BASE_URL" \
  --dry-run

# Live sync (uses gcloud auth print-access-token, or pass --gcp-token / GOOGLE_OAUTH_ACCESS_TOKEN)
uv run --script lookml-grouping-links/sync_kc.py \
  --path ./path/to/lookml-project \
  --project my-gcp-project \
  --location us-central1 \
  --glossary lookml-groupings \
  --entry-group lookml-groupings \
  --looker-base-url "$LOOKERSDK_BASE_URL"
```

You can also pass `--links-json links.json` instead of `--path` to reuse output from `lkr parse lookml-to-links`, or load defaults from a `.env` file via `uv run --env-file`:

```bash
uv run --env-file .env --script lookml-grouping-links/sync_kc.py --path ./path/to/lookml-project
```

Supported env defaults: `GCP_PROJECT_ID`, optional `GCP_PROJECT_NUMBER` (skips the lookup for `@dataplex` term entry names), `DATAPLEX_LOCATION`, `KC_GLOSSARY_ID`, `KC_ENTRY_GROUP_ID`, `KC_GROUPING_ENTRY_TYPE` (default `lookml-grouping`), and `LOOKERSDK_BASE_URL`. Pass `--no-grouping-entries` to skip custom grouping entries and link fields/queries directly to Glossary terms only. Pass `--prune` to delete stale managed entries and `EntryLinks` removed from LookML (never deletes Glossary terms; combine with `--dry-run` to preview stale items first). If `LOOKERSDK_BASE_URL` includes `:19999`, `sync_kc.py` strips `:19999` so generated browser links work (pass `--looker-base-url` explicitly to override).

### CI/CD Workflow (Merge to `main`)

Copy [`lookml-grouping-links/.github/workflows/sync-lookml-kc.yml`](./.github/workflows/sync-lookml-kc.yml) into `<your-lookml-repo>/.github/workflows/` and copy `sync_kc.py` into that repo (or adjust `SYNC_SCRIPT`). It uses keyless GCP Workload Identity Federation (`google-github-actions/auth@v2`), runs `uvx --from "lkr-dev-cli[parse]>=0.0.74" lkr parse lookml-to-links`, and syncs on push to `main` whenever `**.lkml` or `manifest.lkml` changes.

Required GitHub config:
- **Secrets:** `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`
- **Vars:** `LOOKER_BASE_URL`, optional `DATAPLEX_LOCATION` (default `us-central1`), `KC_GLOSSARY_ID`, `KC_ENTRY_GROUP_ID`

---

## Part 2: Looker Extension (`extension/`)

Runs `lkr.parse.links.build_lookml_links` + `render_links_html` directly inside Looker using Pyodide hosted on `cdn.lkr.dev` (zero backend server, zero duplicated SVG rendering).

![LookML Grouping Links Extension inside Looker](./slides/assets/extension-concept-map.png)

*Standalone `--format html` map generated by `lkr parse lookml-to-links`:*

![Standalone HTML Grouping Links Map](./slides/assets/concepts-html-map.png)

### How It Works

1. Connects via `@looker/extension-sdk` (`connectExtensionHost` + `LookerExtensionSDK.createClient`).
2. Lists projects (`all_projects`) and remembers the chosen project in `localStorage`.
3. Discovers models from `*.model.lkml` / `*.model` files via `all_project_files`.
4. Calls `all_lookml_models`, keeps matching models with at least one non-hidden explore, and fetches each non-hidden explore with `lookml_model_explore` (`Promise.allSettled`, so a broken explore mid-edit shows a warning pill instead of blanking the map).
5. Uses `swr` with `revalidateOnFocus: true`, `keepPreviousData: true`, and `focusThrottleInterval: 1000` so tabbing back from the LookML IDE refreshes with a thin top progress bar while keeping the previous map visible (and only swaps `srcDoc` when the HTML actually changes).
6. Injects `<base href="<hostUrl>/" target="_blank">` into the generated HTML so relative `/explore/...`, `/projects/...`, and `/extensions/...` links open directly on your Looker instance.
7. Includes a header **Tag prefix** selector (`All`, `grouping:`, `concept:`, `glossary:`) synced with the `?prefix=` URL query parameter (also accepts custom comma-separated prefixes like `?prefix=concept:,domain:`); changing it re-renders locally in Pyodide without re-fetching Looker's API.

### Install from CDN (`manifest.lkml`)

Drop [`extension/manifest.lkml`](./extension/manifest.lkml) into your Looker project to load the pre-built bundle directly from `cdn.lkr.dev` (published automatically on push to `main` via [`.github/workflows/deploy-lookml-grouping-links.yml`](../.github/workflows/deploy-lookml-grouping-links.yml)):

```lookml
project_name: "lookml-grouping-links"

application: lookml-grouping-links {
  label: "LookML Grouping Links"
  # Pin to a commit SHA in production: .../examples/lookml-grouping-links/<short_sha>/bundle.js
  url: "https://cdn.lkr.dev/examples/lookml-grouping-links/latest/bundle.js"
  # For self-hosted upload:
  # file: "dist/bundle.js"
  # For local dev with `npm run dev`:
  # url: "https://localhost:8080/bundle.js"
  mount_points: {
    standalone: yes
  }
  entitlements: {
    local_storage: yes
    new_window: yes
    use_iframes: yes
    core_api_methods: [
      "all_projects",
      "all_project_files",
      "all_lookml_models",
      "lookml_model_explore"
    ]
    external_api_urls: ["https://cdn.lkr.dev"]
  }
}
```

### Build Locally (Self-Hosted / Dev)

```bash
cd lookml-grouping-links/extension
npm install
npm run typecheck
npm run build
```

To self-host, uncomment `file: "dist/bundle.js"` in `manifest.lkml` and upload `dist/bundle.js` into your Looker project (or uncomment `url: "https://localhost:8080/bundle.js"` and run `npm run dev` for local HTTPS dev).

Optional build-time overrides:
- `LKR_VERSION=0.0.74` (default)
- `PYODIDE_CDN_BASE=https://cdn.lkr.dev/examples/pyodide/<version>` (defaults to repo root `.pyodide-version`)

### Pyodide CDN Mirror Workflow

[`.github/workflows/sync-pyodide.yml`](../.github/workflows/sync-pyodide.yml) pins Pyodide via repo root [`.pyodide-version`](../.pyodide-version) (`0.27.8`, Python 3.12), downloads `pyodide-core` + `micropip`/`packaging` + `lkr-dev-cli` + Pyodide's `pydantic`/`pydantic_core` wheels (`sqlglot` and `nodejs_wheel` are stubbed in browser), generates `wheels/index.json`, and uploads to GCS using the standard `/lkrdev-workflows` secrets (`CDN_BUCKET_NAME`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_PROJECT_ID`, `CDN_URL_MAP`, and `vars.CDN_HOST`).

---

## Part 3: Traversing Glossary Terms and Grouping Links

See [TRAVERSALS.md](./TRAVERSALS.md) for best practices and Knowledge Catalog REST recipes (`:searchEntries` and `GET :lookupEntryLinks`), or run the local helper directly against `links.json`:

```bash
uv run --script lookml-grouping-links/traverse_links.py \
  --links-json links.json \
  --grouping Finance:Returns \
  --looker-base-url "$LOOKERSDK_BASE_URL"
```

---

## Part 4: ADK Agent (`adk_agent/`)

Minimal `uv`-runnable Google ADK agent pairing Knowledge Catalog `:searchEntries` (auto-expanding the top 2 hits' links in parallel) + `GET :lookupEntryLinks`, cached per-explore `lkr schema` generation/in-process validation (with embedded filter and expression rules, plus optional `LOOKER_SKILLS_DIR` loading `lookml-grouping-linking/SKILL.md`), and Looker-managed MCP (`https://<instance>/mcp`, restricted to `query` + `get_field_value_suggestions`, auto-minting bearer tokens via `/api/4.0/login`):

```bash
# Start the ADK Web UI (pass the parent directory containing `adk_agent/`)
uv run --env-file .env --with "google-adk[mcp]" --with requests adk web lookml-grouping-links

# Or run from the terminal (interactive / single-shot)
uv run --env-file .env --with "google-adk[mcp]" --with requests adk run lookml-grouping-links/adk_agent
uv run --env-file .env --with "google-adk[mcp]" --with requests adk run lookml-grouping-links/adk_agent \
  "Using model <model>, find returned revenue for the last 12 months"
```

#### ADK Web Screenshots

*Comparison response grounded in Knowledge Catalog links (`equivalent_measure`, `filtered_measure`) with suggested follow-on questions:*

![ADK Web response comparing Total Sale Price 90d across order_items and returned_items](./assets/adk-web-response.png)

*`search_entities` event inspector showing auto-expanded peer links (`relation: "similar_measure"`):*

![ADK Web search_entities event JSON with auto-expanded KC links](./assets/adk-web-kc-search-event.png)

*Traces waterfall showing `search_entities` (`7.11s`), `lkr_schema_generate`, and in-process `lkr_schema_validate` (`2.16–3.62 ms`):*

![ADK Web Traces timeline showing sub-4ms in-process schema validation](./assets/adk-web-trace.png)

---

## Part 5: Slide Deck (`slides/`)

`presenterm` (`catppuccin-mocha`) walkthrough at [slides/talk.md](./slides/talk.md) (with exported [slides/talk.html](./slides/talk.html) and screenshots in `slides/assets/`):

```bash
presenterm -x --image-protocol sixel lookml-grouping-links/slides/talk.md
```

---

## FAQ

**Does `sync_kc.py` create Glossary terms, or expect them to already exist?**
- `sync_kc.py` creates them if missing and **reuses** existing ones if already present. Only Looker's native `looker-explore` / `looker-view` KC sync entries are expected ahead of time if you want back-links (`looker_backlinks: 0` otherwise).
- `adk_agent/` is read-only and expects entries and Glossary terms to already be synced.
- `extension/` doesn't touch Knowledge Catalog (reads Looker's API and renders locally in Pyodide).
- `traverse_links.py` runs offline against `links.json`.

**What if Glossary terms already exist before running `sync_kc.py`?**
- `sync_kc.py` reads existing categories and terms in `--glossary` before writing. It matches first by normalized hierarchy path (for example `Finance > Returns`), then by unambiguous `displayName` fallback (ambiguous duplicate display names are never guessed).
- Matched categories and terms are **reused as-is** (not PATCHed), so hand-authored descriptions and stewards aren't overwritten, and all `definition` / `related` `EntryLinks` point straight at the existing term entries.

**Why are Glossary categories capped at depth ≤ 3?**
- Dataplex Business Glossary limits category nesting to 3 levels. Parent groupings at depth 1–3 become `GlossaryCategory`; leaf groupings and anything at depth ≥ 4 become `GlossaryTerm` under the nearest category ancestor while keeping the full path in `description` and the optional grouping entry.

**Are dimensions and measures different custom entry types?**
- No — dimensions, measures, filters, and parameters all share **`lookml-field`**, distinguished by `category` and `field_type` inside the `lookml-metadata` aspect. The three custom entry types are `lookml-field`, `lookml-explore-query` (Quick Starts), and optional `lookml-grouping`.
- `definition` links connect `lookml-field` / `lookml-explore-query` → `GlossaryTerm`. `related` links connect peer fields/queries (`filtered_measure`, `similar_measure`, `equivalent_measure`, `date_measure`, `dimension_group`, `used_in_query`), `GlossaryTerm` ↔ `GlossaryTerm` in `@dataplex` when sharing a field, and optional back-links to Looker-synced `looker-explore` / `looker-view` entries. (`sql_depends_on` Field DAG edges are not synced yet.)

**If groupings are already Glossary terms, why keep `lookml-grouping`?**
- You don't strictly need it. Today it acts as a richer search card holding clickable multi-field Explore URLs, up to 40 member fields in `description`, the `lookml-metadata` aspect, parent-level nodes (since `GlossaryCategory` can't be targeted by `definition` links), and back-links to `looker-explore`. Override the ID with `--grouping-entry-type` (e.g. `lookml-concept`) or pass `--no-grouping-entries` to link fields and queries directly to Glossary terms only.

**Can I use a `.env` file and avoid looking up `project_number`?**
- Yes — both `uv run` and `uvx` support `--env-file .env` natively (no `.env` package needed). `sync_kc.py` reads `GCP_PROJECT_ID`, optional `GCP_PROJECT_NUMBER` (otherwise auto-resolved from the EntryGroup's `_entry` resource for `@dataplex` term refs), `DATAPLEX_LOCATION`, `KC_GLOSSARY_ID`, `KC_ENTRY_GROUP_ID`, `KC_GROUPING_ENTRY_TYPE`, and `LOOKERSDK_BASE_URL`.

**Which `lkrdev/cli` skills does `adk_agent/` load?**
- Bundled in `.agents/skills/` via `npx skills add lkrdev/cli --skill lookml-grouping-linking --copy -y` (`LOOKER_SKILLS_DIR` overrides the directory if set).

**What if `dataplex.googleapis.com` returns `HTTP 401 ACCESS_TOKEN_TYPE_UNSUPPORTED`?**
- Domain admin policy may block certain corporate accounts from calling Dataplex REST directly; authenticate with a domain account permitted for that project (e.g. your sandbox/Argolis admin account).

**Why does the same measure appear twice inside one grouping?**

![Shared view measure shown twice across two explores](./assets/shared-view-duplicate-label.jpg)

When two explores share the same base view (for example `explore: returned_items { from: order_items; sql_always_where: ${returned_items.status} = 'Returned' ;; }`), the map renders one card per explore (`Order Items` and `Returned Items`). Because each explore can apply its own `sql_always_where`, those two cards can return different numbers even though they share a LookML label.

**Fix:** extend the view for the filtered explore and re-label the measure (and tag it into the right grouping if needed):

```lookml
view: returned_order_items {
  extends: [order_items]

  measure: total_sale_price_90d {
    label: "Returned Sale Price 90d"
    description: "Sum of returned item sale prices from the last 90 days."
  }
}
```

Then point `explore: returned_items { from: returned_order_items ... }` at the extended view so the map and end-user UI clearly distinguish both metrics.
