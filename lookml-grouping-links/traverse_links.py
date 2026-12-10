# /// script
# requires-python = ">=3.12"
# ///
"""Traverse a `lkr parse lookml-to-links` JSON graph from a grouping or glossary term.

Run:
  uv run --script lookml-grouping-links/traverse_links.py \
    --links-json links.json --grouping Finance:Returns \
    --looker-base-url "$LOOKERSDK_BASE_URL"
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit

PEER_EDGE_TYPES = (
    "equivalent_measure",
    "filtered_measure",
    "similar_measure",
    "date_measure",
    "dimension_group",
    "used_in_query",
)


def _full_url(base_url: str, raw: str | None) -> str | None:
    if not raw:
        return None
    if not base_url or raw.startswith(("http://", "https://")):
        return raw
    parts = urlsplit(base_url.strip().rstrip("/"))
    if parts.port == 19999:
        host = parts.hostname or ""
        if ":" in host:
            host = f"[{host}]"
        base_url = urlunsplit((parts.scheme, host, parts.path.rstrip("/"), "", ""))
    return urljoin(base_url.rstrip("/") + "/", raw.lstrip("/"))


def traverse(data: dict, grouping_id: str, base_url: str = "") -> dict:
    entities = data.get("entities") or {}
    groupings = {g["id"]: g for g in entities.get("groupings") or [] if "id" in g}
    fields = {f["id"]: f for f in entities.get("fields") or [] if "id" in f}
    queries = {q["id"]: q for q in entities.get("explore_queries") or [] if "id" in q}
    if grouping_id not in groupings:
        raise ValueError(
            f"Grouping {grouping_id!r} not found. Available: {sorted(groupings)}"
        )

    children = sorted(g["id"] for g in groupings.values() if g.get("parent_id") == grouping_id)
    direct_fields = [f for f in fields.values() if grouping_id in (f.get("groupings") or [])]
    direct_ids = {f["id"] for f in direct_fields}
    direct_queries = [q for q in queries.values() if grouping_id in (q.get("groupings") or [])]

    cross_groupings = sorted(
        {
            gid
            for f in direct_fields
            for gid in (f.get("groupings") or [])
            if gid != grouping_id and gid in groupings
        }
    )

    neighbors: dict[str, list[dict[str, str]]] = defaultdict(list)
    seen: set[tuple[str, str, str]] = set()
    for edge in data.get("links") or []:
        lt = edge.get("link_type", "")
        if lt not in PEER_EDGE_TYPES:
            continue
        src, tgt = edge.get("source", ""), edge.get("target", "")
        if src in direct_ids:
            other, start = tgt, src
        elif tgt in direct_ids:
            other, start = src, tgt
        else:
            continue
        if (lt, start, other) in seen:
            continue
        seen.add((lt, start, other))
        neighbors[lt].append({"from": start, "to": other, "scope": edge.get("scope", "")})

    return {
        "grouping": grouping_id,
        "children": children,
        "cross_groupings": cross_groupings,
        "fields": [
            {
                "id": f["id"],
                "label": f.get("label_short") or f.get("label") or f.get("name"),
                "category": f.get("category"),
                "explore_url": _full_url(base_url, f.get("explore_url")),
                "lookml_link": _full_url(base_url, f.get("lookml_link")),
            }
            for f in sorted(direct_fields, key=lambda x: x["id"])
        ],
        "explore_queries": [
            {
                "id": q["id"],
                "label": q.get("label") or q.get("name"),
                "explore_url": _full_url(base_url, q.get("explore_url")),
            }
            for q in sorted(direct_queries, key=lambda x: x["id"])
        ],
        "neighbor_links": {k: sorted(v, key=lambda x: (x["from"], x["to"])) for k, v in sorted(neighbors.items())},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Traverse LookML grouping links JSON.")
    parser.add_argument("--links-json", required=True, type=Path)
    parser.add_argument("--grouping", required=True)
    parser.add_argument("--looker-base-url", default="")
    args = parser.parse_args()

    data = json.loads(args.links_json.read_text(encoding="utf-8"))
    print(json.dumps(traverse(data, args.grouping, args.looker_base_url), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
