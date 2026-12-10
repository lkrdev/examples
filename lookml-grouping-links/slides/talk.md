---
title: "LookML Links"
sub_title: "Making LookML metrics, relationships, and Quick Starts easier to find\n[CLI parse docs](https://www.lkr.dev/docs/tools/cli/parse/)"
author: "Bryan Weber, Looker Technical Solutions Consultant"
date: "2026-12-10"
theme:
  name: catppuccin-mocha
  override:
    intro_slide:
      title:
        font_size: 1
    slide_title:
      font_size: 1
options:
  implicit_slide_ends: false
  end_slide_shorthand: false
  strict_front_matter_parsing: true
---

<!--
speaker_note: |
  Start with why this matters: analysts and Knowledge Catalog searchEntities
  struggle when LookML labels, filters, and Quick Starts stay buried inside views.
  This walkthrough shows how one CLI command turns LookML into searchable catalog
  entries, interactive HTML maps, and a live Looker extension.
-->

`lkr parse lookml-to-links` introduction
===

- Standard LookML APIs expose metadata, not links
- Knowledge Catalog `searchEntities` sees limited view/explore fields
- `LookupContext` only runs after search

<!-- new_line -->

| Standard Looker -> KC gap | Added by `lookml-to-links` |
| --- | --- |
| Labels dropped; filters buried | Top-level field entries |
| Quick Start `query:` hidden | Top-level query entries |
| `grouping:` / `glossary:` unindexed | Glossary tree + grouping entries |
| Relative URLs; no cross-explore links | Typed links + full Looker URLs |

<!--
speaker_note: |
  Standard sync works for basic table discovery, but when views and explores are
  dropped into Knowledge Catalog, searchEntities only sees a small set of metadata
  and LookupContext happens after search. Top-level field, query, and grouping
  entries carry labels, descriptions, filters, groupings, and direct Looker links
  so people can find a metric and jump straight to it.
-->

<!-- end_slide -->

One parser, three outputs
===

```text
 Looker API (live / --dev)       Local *.lkml repo
 all_lookml_models +             (CI/CD on merge
 lookml_model_explore             to main)
           │                           │
           ▼                           ▼
 ┌───────────────────────────────────────────────────┐
 │          lkr parse lookml-to-links                │
 │          --api-json -   OR   --path ./lookml      │
 └──────────┬──────────────────┬──────────────────┬──┘
            ▼                  ▼                  ▼
         JSON output          --format html     Looker extension
    -> Knowledge Catalog      standalone map      live in browser
```

<!-- new_line -->

- Same links in search, docs, and Looker
- Edit LookML once; no second UI to maintain

<!--
speaker_note: |
  Lead with the why: teams want one place to define groupings (right in LookML) and
  have catalog search, shareable maps, and the Looker dev loop stay in sync. Using
  the same parser behind the scenes guarantees those three views never drift.
-->

<!-- end_slide -->

API-first workflow (optional `--dev`)
===

<!-- column_layout: [1, 1] -->

<!-- column: 0 -->

**Pull from API**

```bash {1,4|2-3,5|all}
export PROJECT=<project> MODEL=<model>
lkr --dev code-mode sandbox -c "$PY" \
  -v model_name="$MODEL" \
| lkr parse lookml-to-links \
  --api-json - --exclude-hidden
```

<!-- column: 1 -->

**Why API-first?**

- Uses compiled LookML
- Picks up dev edits (`lkr --dev`)
- No repo clone needed

**Local option (CI/CD)**

```bash
lkr parse lookml-to-links \
  --path ./lookml \
  --exclude-hidden
```

<!-- reset_layout -->

> [!TIP]
> Use global `lkr --dev`.

<!--
speaker_note: |
  lkr parse lookml-to-links reads --api-json - or local files; it never calls Looker
  directly. Pulling compiled metadata avoids drift from extends, refinements, and
  joins. Returning a dict from code-mode sandbox without printing outputs raw JSON.
-->

<!-- end_slide -->

Example: fetch explores and parse links
===

```bash
export PROJECT=<project> MODEL=<model>
lkr parse lookml-to-links --api-json lookml_api.json \
  --project-name "$PROJECT" --exclude-hidden -o links.json
```

Expected output:

```text
entities: groupings=9, explores=2, fields=65
links:    filtered=40, similar=19, equivalent=1,
          date=23, dimension_group=28, peer=251
```

> [!NOTE]
> Add `lkr --dev` when reading from your dev branch.

<!--
speaker_note: |
  Static example from a real model (no live blob on the slide). Today code-mode
  sandbox returns SDK Enum dicts that need unwrapping before --api-json; once
  to_primitive() emits plain strings (or parse adds an API flag), this pipes in
  one line.
-->

<!-- end_slide -->

Example: `--format html`
===

```bash
lkr parse lookml-to-links \
  --api-json lookml_api.json \
  --project-name "$PROJECT" \
  --exclude-hidden --format html -o links.html
```

![image:width:72%](assets/concepts-html-map.png)

<!--
speaker_note: |
  Writes a self-contained HTML file you can open directly in any browser with no
  server needed. Also supports --include-link-type, --exclude-link-type,
  --tag-prefix, --time-tag-prefix, --include-data-dictionary, and --no-direct-links.
-->

<!-- end_slide -->

LookML: groupings, time, and Quick Starts
===

<!-- column_layout: [1, 1] -->

<!-- column: 0 -->

**View tags and timeframes**

```lkml {3|6|11-12,16-18|all}
dimension: status {
  sql: ${TABLE}.status ;;
  tags: ["glossary:Orders:Status"]
}
dimension_group: created {
  timeframes: [date, week, month]
  sql: ${TABLE}.created_at ;;
}
measure: total_sale_price {
  type: sum; sql: ${sale_price} ;;
  tags: ["time:created",
    "grouping:Finance:Revenue"]
}
measure: returned_sale_price {
  filters: [status: "Returned"]
  tags: ["time:returned",
    "grouping:Finance:Returns",
    "grouping:Orders:Returns"]
}
```

<!-- column: 1 -->

**Explore Quick Start query**

```lkml
explore: order_items {
  label: "Order Items"

  query: revenue_and_returns {
    description: "Rev & returns."
    dimensions: [created_month]
    measures: [
      count,
      total_sale_price,
      returned_count,
      returned_sale_price
    ]
    filters: [
      created_date: "12 months"
    ]
    limit: 24
  }
}
```

<!-- reset_layout -->

`grouping:`/`glossary:` -> trees · 2+ tags -> Cross-Grouping · `query:` -> Used in Query

<!--
speaker_note: |
  Everything stays in LookML with no sidecar YAML to maintain. Adding two grouping:
  tags to returned_sale_price links Finance:Returns and Orders:Returns together.
-->

<!-- end_slide -->

LookML: date filters and PoP
===

```lkml
measure: total_sale_price_90d {
  type: sum
  sql: ${sale_price} ;;
  filters: [created_date: "90 days"]
  tags: ["grouping:Finance:Revenue"]
}
measure: total_sale_price_prev_mo {
  type: period_over_period
  based_on: total_sale_price
  based_on_time: created_month
  period: month
  kind: previous
}
```

<!-- new_line -->

> [!WARNING]
> In `period_over_period`, omit the view prefix (write `total_sale_price`,
> not `order_items.total_sale_price`) so `from:` explores still validate.

<!--
speaker_note: |
  Date filters and period-over-period measures link automatically to their base
  measure and date field. Using unqualified field names in based_on and
  based_on_time prevents validation errors when an explore aliases the view with
  from:.
-->

<!-- end_slide -->

Different link types
===

| Pill | Connects |
| --- | --- |
| <span style="color: #ea580c">●</span> Filtered Measure | Same column + agg, different `filters:` |
| <span style="color: #2563eb">●</span> Similar Measure | Same column, different agg / PoP base |
| <span style="color: #0d9488">●</span> Equivalent Measure | Same column, agg, filters (incl. bare joins) |
| <span style="color: #7c3aed">●</span> Date Measure | `time:` tag, PoP time, date filter |
| <span style="color: #db2777">●</span> Cross-Grouping | Two groupings on one field |
| <span style="color: #64748b">●</span> Dimension Group | Sibling timeframes across explores |
| <span style="color: #d97706">●</span> Grouping Peer | Fields in same grouping |
| <span style="color: #4f46e5">●</span> Used in Query | Fields in Explore Quick Start |

<!-- new_line -->

> [!TIP]
> Use `--exclude-link-type` to hide noisy types (e.g. `grouping_peer`).

<!--
speaker_note: |
  Group measures and dimensions under these link types to catch duplicates, find
  filtered variants, and see which groupings share fields. JSON output also emits
  parent-child grouping, field-to-grouping, and explore links.
-->

<!-- end_slide -->

Knowledge Catalog sync and CI/CD
===

<!-- column_layout: [2, 3] -->

<!-- column: 0 -->

**What it publishes**

- Glossary (depth <= 3, reused)
- Optional `lookml-grouping`
- Quick Starts + `lookml-field`
- Full URLs + EntryLinks
- `uv run --env-file .env`

<!-- column: 1 -->

**Merge-to-main workflow**

```yaml
on:
  push:
    branches: [main]
    paths: ["**.lkml", "manifest.lkml"]
  workflow_dispatch:
    inputs:
      dry_run: { type: boolean }

# Keyless WIF auth, then:
- run: |
    uvx --from "lkr-dev-cli>=${VER}" \
      lkr parse lookml-to-links \
      --path . --exclude-hidden \
      -o /tmp/links.json
- run: |
    uv run --script sync_kc.py \
      --links-json /tmp/links.json \
      --looker-base-url "$BASE_URL"
```

<!-- reset_layout -->

<!--
speaker_note: |
  Run on merge to main so catalog entries stay current whenever someone edits a
  tag, filter, or Quick Start. Strips API port :19999 for browser URLs, uses keyless
  GCP Workload Identity Federation, and supports dry-run dispatch.
-->

<!-- end_slide -->

ADK flow: catalog search to Looker MCP
===

```text
  User question
        │
        ▼
  search_entities (:searchEntries, semanticSearch=true)
        │
        ▼
  lookup_entry_links (GET :lookupEntryLinks)
        │
        ▼
  lkr schema context + generate (cached per explore)
        │
        ▼
  lkr schema validate (must return valid=true)
        │
        ▼
  Looker-managed MCP (https://<instance>/mcp) -> run query
```

<!-- new_line -->

- Catalog finds the right fields; schemas stop invented names
- Looker-managed MCP enforces the user's OAuth permissions

<!--
speaker_note: |
  Why this sequence matters: semantic/hybrid catalog search narrows down the right
  metrics and Quick Starts, cached per-explore JSON Schemas keep the agent grounded
  on real field names and types, lkr schema validate catches bad filters before a
  warehouse query runs, and Looker-managed MCP runs the query under OAuth 2.1.
-->

<!-- end_slide -->

ADK startup: cache explore schemas
===

- Scans Knowledge Catalog for `system=LOOKER` explores once
- Runs `lkr schema generate` only on miss or stale entry

```python
def _cache_is_fresh(entry, kc_update_time=""):
    if os.environ.get("ADK_REFRESH_SCHEMAS") == "1":
        return False
    if kc_update_time and (
        entry.get("kc_update_time") != kc_update_time
    ):
        return False
    age = time.time() - float(entry.get("generated_at", 0))
    return age < CACHE_TTL_SECONDS
```

<!-- new_line -->

- `SCHEMA_CACHE_DIR` defaults to `~/.cache/lookml-links-adk`
- `SCHEMA_CACHE_TTL_SECONDS` defaults to `3600` (1 hour)
- `ADK_SKIP_WARMUP=1` skips startup scan

<!--
speaker_note: |
  Why cache on disk: generating schemas for every explore on every CLI run is slow.
  Comparing Knowledge Catalog's updateTime busts only changed explores with zero
  extra API calls; the TTL covers LookML edits pushed before KC re-syncs, and
  ADK_REFRESH_SCHEMAS=1 forces a full rebuild.
-->

<!-- end_slide -->

ADK query rules and `adk web`
===

- Built-in filter rules: `"12 months"`, `"-Cancelled"`, `"NOT NULL"`
- Built-in expression rules: lowercase functions, `AND`/`OR`/`NOT`
- Optional `LOOKER_SKILLS_DIR` loads full `lkrdev/cli` skills

<!-- new_line -->

```bash
# Web UI (pass parent folder of adk_agent/)
uv run --env-file .env --with "google-adk[mcp]" --with requests \
  adk web lookml-grouping-links

# CLI single-shot
uv run --env-file .env --with "google-adk[mcp]" --with requests \
  adk run lookml-grouping-links/adk_agent \
  "Using model <model>, find returned revenue for the last 12 months"
```

<!--
speaker_note: |
  Filter and expression rules are embedded right in the agent prompt so it works
  even without LOOKER_SKILLS_DIR. When LOOKER_SKILLS_DIR is set, it loads
  lookml-grouping-linking, looker-filters, looker-expressions, and lkr-code-mode in
  full. Set LOOKER_MCP_URL (or LOOKERSDK_BASE_URL) and LOOKER_MCP_TOKEN before run.
-->

<!-- end_slide -->

Looker extension architecture
===

<!-- column_layout: [1, 1] -->

<!-- column: 0 -->

**Looker app shell**

- Looker Extension SDK
- No chatty timeout
- URL-synced project picker
- Discovery:
  - Model files
  - Active models
  - Compiled explores
- Focus refresh, no flicker
- Pending explore list

<!-- column: 1 -->

**In-browser map runtime**

- Self-hosted on `cdn.lkr.dev`
- Skips unused SQL parser
- Fixes fetch URL handling
- CSP nonce support
- Zoom and fit-to-bounds
- Opens links in new tab

<!-- reset_layout -->

<!--
speaker_note: |
  Why run this inside Looker: developers can tweak LookML, tab back, and see the
  updated map with no backend server. Looker's sandboxed iframe has an opaque origin
  and blocks popups, so the runtime captures script.nonce and routes clicks through
  openBrowserWindow.
-->

<!-- end_slide -->

Live Looker extension
===

![image:width:88%](assets/extension-concept-map.png)

Live `concepts` · `Equivalent Measure: 1` · Zoom dock · Direct Looker links

<!--
speaker_note: |
  Real screenshot inside Looker dev mode with Bare Total Sale Price selected.
  Explore Field, LookML IDE, and Data Dictionary links open in a new browser tab
  via the extension host instead of hitting sandbox blocks.
-->

<!-- end_slide -->

Quickstart and references
===

```bash
export LOOKERSDK_BASE_URL="https://your-instance.looker.app"
export LOOKERSDK_CLIENT_ID="your_client_id"
export LOOKERSDK_CLIENT_SECRET="your_client_secret"
```

OAuth2: https://www.lkr.dev/docs/tools/cli/#oauth2-prerequisites

<!-- new_line -->

- Setup, env defaults, and FAQ (README)
- Knowledge Catalog sync script + CI workflow
- Traversal guide (`TRAVERSALS.md`) + `traverse_links.py`
- ADK agent (`adk web`) + `lookup_entry_links` + Looker MCP
- Looker extension (`npm run typecheck && npm run build`)
- Immutable CDN mirror workflow

<!--
speaker_note: |
  Defaults to API key auth; link above covers OAuth2 prerequisites. Everything lives
  under lookml-grouping-links/ in this repo.
-->
