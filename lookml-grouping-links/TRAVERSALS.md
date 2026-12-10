# Traversing Glossary Terms and LookML Grouping Links

This guide shows how to move from a Business Glossary term in Knowledge Catalog to the exact LookML fields, Quick Start queries, duplicate/filtered variants, and Looker Explore URLs published by `sync_kc.py`.

## Graph layout created by `sync_kc.py`

```text
GlossaryCategory (depth <= 3, e.g. Finance)
  └── GlossaryTerm (e.g. Finance:Returns)
        ├── definition EntryLink (SOURCE=field/query, TARGET=term, custom entry group)
        │     ├── lookml-field (with lookml-metadata aspect + full Looker URLs)
        │     └── lookml-explore-query (Explore Quick Start)
        ├── related EntryLink (term <-> term when sharing a field, @dataplex entry group)
        │     └── GlossaryTerm (e.g. Orders:Returns)
        └── related EntryLink (field/query <-> field/query, custom entry group)
              ├── equivalent_measure / filtered_measure / similar_measure
              ├── date_measure / dimension_group / used_in_query
              └── Looker-synced looker-explore / looker-view back-link
```

## Best practices

1. Keep glossary paths shallow and business-named (`Finance:Revenue`, `Orders:Returns`). `sync_kc.py` maps parent segments into `GlossaryCategory` (depth <= 3) and leaf segments into `GlossaryTerm`.
2. Tag shared metrics with multiple `grouping:` values (for example `["grouping:Finance:Returns", "grouping:Orders:Returns"]`). That creates cross-grouping term links automatically in `@dataplex` without duplicating fields.
3. Pair `grouping:` with `time:` on multi-date fact views so `date_measure` links point to the right date dimension (created vs shipped vs returned).
4. Start discovery with `searchEntries` (`semanticSearch: true`) to land on top-level `lookml-field`, `lookml-explore-query`, or `lookml-grouping` entries (or Glossary terms directly when `--no-grouping-entries` is used), then follow `definition` and `related` links rather than scanning raw tables.
5. For query building in agents, validate every candidate query against `lkr schema validate` before running it through Looker-managed MCP.

## Recipe 1: Traverse locally from `links.json`

Use [`traverse_links.py`](./traverse_links.py) (stdlib only) to inspect a grouping before syncing to Knowledge Catalog:

```bash
uv run --script lookml-grouping-links/traverse_links.py \
  --links-json links.json \
  --grouping Finance:Returns \
  --looker-base-url "$LOOKERSDK_BASE_URL"
```

This prints child groupings, `cross_groupings` sharing fields with that term, direct fields and Quick Starts (with full Looker URLs; `:19999` is stripped if present), and grouped neighbor links (`equivalent_measure`, `filtered_measure`, `similar_measure`, `date_measure`, `dimension_group`, `used_in_query`).

## Recipe 2: Search top-level LookML entries in Knowledge Catalog

```bash
curl -sS -X POST \
  "https://dataplex.googleapis.com/v1/projects/${GCP_PROJECT_ID}/locations/${DATAPLEX_LOCATION}:searchEntries" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "returned revenue",
    "pageSize": 10,
    "semanticSearch": true
  }'
```

`semanticSearch: true` runs hybrid/semantic matching across display names, descriptions, and entry aspects. You can narrow results with predicates like `system=LOOKER` or your custom entry type IDs (`lookml-field`, `lookml-explore-query`, `lookml-grouping`).

## Recipe 3: Follow `definition` and `related` EntryLinks

Dataplex `lookupEntryLinks` is a `GET` request with an empty body (`pageSize` is capped at `10`; paginate with `pageToken`).

1. Start from a Glossary term entry name (`TERM_ENTRY`) to find all linked fields and Quick Starts:

```bash
curl -sS -G \
  "https://dataplex.googleapis.com/v1/projects/${GCP_PROJECT_ID}/locations/${DATAPLEX_LOCATION}:lookupEntryLinks" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  --data-urlencode "entry=${TERM_ENTRY}" \
  --data-urlencode "entryLinkTypes=projects/dataplex-types/locations/global/entryLinkTypes/definition" \
  --data-urlencode "pageSize=10"
```

2. From any returned `lookml-field` entry name (`FIELD_ENTRY`), follow `related` links to find equivalent/filtered/date peers, Quick Starts, and the Looker-synced Explore/View entry:

```bash
curl -sS -G \
  "https://dataplex.googleapis.com/v1/projects/${GCP_PROJECT_ID}/locations/${DATAPLEX_LOCATION}:lookupEntryLinks" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  --data-urlencode "entry=${FIELD_ENTRY}" \
  --data-urlencode "entryLinkTypes=projects/dataplex-types/locations/global/entryLinkTypes/related" \
  --data-urlencode "pageSize=10"
```

## Recipe 4: Cross-grouping hop

To jump from one grouping to adjacent business domains (for example `Finance:Returns` to `Orders:Returns`), call `lookupEntryLinks` on `TERM_ENTRY` with `entryLinkTypes=projects/dataplex-types/locations/global/entryLinkTypes/related`. Term-to-term links live in the `@dataplex` entry group whenever two terms share at least one LookML field.
