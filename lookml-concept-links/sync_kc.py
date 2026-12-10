# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "requests>=2.31",
# ]
# ///
"""Publish `lkr parse lookml-to-links` output into Dataplex Knowledge Catalog (KC).

Addresses the standard Looker -> KC searchability gaps by promoting concepts,
Explore Quick Start `query:` blocks, and LookML fields (dimensions, measures,
filters, parameters) into first-class KC entries with entry-level aspects,
Business Glossary categories/terms, full Looker URLs, and EntryLinks back to
existing Looker-synced Explore and View entries.

Run:
  uv run --script sync_kc.py --path ./lookml --project my-gcp-proj --location us-central1 --dry-run
  uv run --script sync_kc.py --links-json links.json --project my-gcp-proj --location us-central1
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

import requests

API_BASE = "https://dataplex.googleapis.com/v1"
DEF_LINK_TYPE = "projects/dataplex-types/locations/global/entryLinkTypes/definition"
REL_LINK_TYPE = "projects/dataplex-types/locations/global/entryLinkTypes/related"
OVERVIEW_ASPECT = "dataplex-types.global.overview"
META_ASPECT_ID = "lookml-metadata"
ENTRY_TYPE_IDS = {
    "concept": "lookml-concept",
    "query": "lookml-explore-query",
    "field": "lookml-field",
}
DIRECT_REL_EDGE_TYPES = frozenset(
    {
        "filtered_measure",
        "similar_measure",
        "equivalent_measure",
        "date_measure",
        "used_in_query",
        "dimension_group",
    }
)
_SAFE_ID_RE = re.compile(r"[^a-z0-9-]+")
_MAX_GLOSSARY_CAT_DEPTH = 3


def _slug(raw: str, prefix: str = "") -> str:
    """Deterministic RFC-1035-safe Dataplex resource ID (<=63 chars)."""
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]
    body = _SAFE_ID_RE.sub("-", raw.lower()).strip("-")
    head = f"{prefix}-{body}" if prefix else body
    head = head.strip("-") or "item"
    return f"{head[:54].rstrip('-')}-{digest}"


def _normalize_base_url(raw: str) -> str:
    base = raw.strip().rstrip("/")
    if not base:
        return ""
    parts = urlsplit(base)
    if parts.port == 19999:
        host = parts.hostname or ""
        if ":" in host:
            host = f"[{host}]"
        print(
            f"note: stripping API port :19999 from {base} for browser links; pass --looker-base-url to override",
            file=sys.stderr,
        )
        base = urlunsplit((parts.scheme, host, parts.path.rstrip("/"), "", ""))
    return base


def _full_url(base_url: str, raw: str | None) -> str | None:
    if not raw:
        return None
    if raw.startswith(("http://", "https://")) or not base_url:
        return raw
    return urljoin(f"{base_url}/", raw.lstrip("/"))


def _resolve_token(explicit: str | None) -> str:
    token = (explicit or os.environ.get("GOOGLE_OAUTH_ACCESS_TOKEN") or "").strip()
    if token:
        return token
    try:
        proc = subprocess.run(
            ["gcloud", "auth", "print-access-token"],
            check=True,
            capture_output=True,
            text=True,
        )
        return proc.stdout.strip()
    except (FileNotFoundError, subprocess.CalledProcessError) as e:
        raise RuntimeError(
            "Failed to resolve Google Cloud access token. Ensure 'gcloud' is installed "
            "and authenticated, or set GOOGLE_OAUTH_ACCESS_TOKEN."
        ) from e


def _load_links(args: argparse.Namespace) -> dict[str, Any]:
    if args.links_json:
        return json.loads(Path(args.links_json).read_text(encoding="utf-8"))
    cmd = [
        *shlex.split(args.lkr_cmd),
        "parse",
        "lookml-to-links",
        "--path",
        args.path,
        "--exclude-hidden",
        "--include-data-dictionary",
    ]
    if args.project_name:
        cmd.extend(["--project-name", args.project_name])
    proc = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return json.loads(proc.stdout)


def _format_filters(filters: Any) -> str:
    if isinstance(filters, Mapping):
        return ", ".join(f"{k}: {v}" for k, v in filters.items())
    if isinstance(filters, Sequence) and not isinstance(filters, str):
        return ", ".join(
            f"{f.get('field')}: {f.get('condition')}" for f in filters if isinstance(f, Mapping)
        )
    return ""


def _md_link(label: str, url: str | None) -> str:
    return f"[{label}]({url})" if url else label


def _build_plan(
    data: Mapping[str, Any],
    *,
    project: str,
    location: str,
    glossary_id: str,
    entry_group_id: str,
    base_url: str,
) -> dict[str, Any]:
    entities = data.get("entities") or {}
    concepts: list[dict[str, Any]] = list(entities.get("concepts") or [])
    explores: list[dict[str, Any]] = list(entities.get("explores") or [])
    queries: list[dict[str, Any]] = list(entities.get("explore_queries") or [])
    fields: list[dict[str, Any]] = list(entities.get("fields") or [])
    links: list[dict[str, Any]] = list(data.get("links") or [])

    glossary_name = f"projects/{project}/locations/{location}/glossaries/{glossary_id}"
    eg_name = f"projects/{project}/locations/{location}/entryGroups/{entry_group_id}"
    aspect_key = f"{project}.{location}.{META_ASPECT_ID}"
    explore_by_id = {e["id"]: e for e in explores if "id" in e}

    # Concepts with children at depth <= 3 become GlossaryCategories; leaves & depth >= 4 become GlossaryTerms.
    parent_ids = {c["parent_id"] for c in concepts if c.get("parent_id")}
    categories: list[dict[str, Any]] = []
    terms: list[dict[str, Any]] = []
    term_entry_by_cid: dict[str, str] = {}
    cat_name_by_cid: dict[str, str] = {}
    concept_by_id = {c["id"]: c for c in concepts if "id" in c}

    def _nearest_cat_parent(cid: str | None) -> str:
        cur = concept_by_id.get(cid) if cid else None
        while cur:
            if cur["id"] in cat_name_by_cid:
                return cat_name_by_cid[cur["id"]]
            cur = concept_by_id.get(cur.get("parent_id") or "")
        return glossary_name

    for c in sorted(concepts, key=lambda x: (x.get("depth", 1), x.get("id", ""))):
        cid = c["id"]
        depth = int(c.get("depth", 1))
        path_str = " > ".join(c.get("path") or [c.get("label", cid)])
        exp_names = sorted((c.get("explores") or {}).keys())
        desc = f"LookML concept: {path_str}. Explores: {', '.join(exp_names) or 'none'}."
        is_cat = cid in parent_ids and depth <= _MAX_GLOSSARY_CAT_DEPTH
        parent_res = _nearest_cat_parent(c.get("parent_id"))
        if is_cat:
            cat_id = _slug(cid, "cat")
            cat_name_by_cid[cid] = f"{glossary_name}/categories/{cat_id}"
            categories.append(
                {
                    "id": cat_id,
                    "concept_id": cid,
                    "body": {
                        "parent": parent_res,
                        "displayName": c.get("label", cid),
                        "description": desc,
                    },
                }
            )
        else:
            term_id = _slug(cid, "term")
            term_res = f"{glossary_name}/terms/{term_id}"
            term_entry_by_cid[cid] = (
                f"projects/{project}/locations/{location}/entryGroups/@dataplex/entries/{term_res}"
            )
            terms.append(
                {
                    "id": term_id,
                    "concept_id": cid,
                    "body": {
                        "parent": parent_res,
                        "displayName": c.get("label", cid),
                        "description": desc,
                    },
                }
            )

    def _entry_name(kind: str, raw_id: str) -> tuple[str, str]:
        eid = _slug(raw_id, kind)
        return eid, f"{eg_name}/entries/{eid}"

    def _entry_type(kind: str) -> str:
        return f"projects/{project}/locations/{location}/entryTypes/{ENTRY_TYPE_IDS[kind]}"

    custom_entries: list[dict[str, Any]] = []
    entity_entry_name: dict[str, str] = {}
    explore_links_needed: list[tuple[str, str, str]] = []  # (src_entry, explore_id, view_name)

    for c in concepts:
        cid = c["id"]
        eid, ename = _entry_name("concept", cid)
        entity_entry_name[cid] = ename
        path_str = " > ".join(c.get("path") or [c.get("label", cid)])
        exp_lines: list[str] = []
        exp_urls: list[str] = []
        all_fields: list[str] = []
        for ex_id, proj in sorted((c.get("explores") or {}).items()):
            url = _full_url(base_url, proj.get("explore_url"))
            if url:
                exp_urls.append(url)
            f_list = proj.get("fields") or []
            all_fields.extend(f_list)
            exp_lines.append(f"- {_md_link(ex_id, url)} ({len(f_list)} fields)")
            explore_links_needed.append((ename, ex_id, ""))
        primary_url = exp_urls[0] if exp_urls else base_url
        desc = (
            f"LookML concept {path_str}. "
            f"Explores: {', '.join(sorted((c.get('explores') or {}).keys()))}. "
            f"Fields: {', '.join(sorted(set(all_fields))[:40])}."
        )
        overview_md = f"## {c.get('label', cid)}\n\n**Path:** `{path_str}`\n\n### Explores\n" + (
            "\n".join(exp_lines) or "_None_"
        )
        custom_entries.append(
            {
                "id": eid,
                "kind": "concept",
                "raw_id": cid,
                "body": {
                    "entryType": _entry_type("concept"),
                    "entrySource": {
                        "displayName": c.get("label", cid),
                        "description": desc,
                        "system": "LOOKER",
                        "platform": "LookML",
                        "resource": primary_url,
                        "location": location,
                    },
                    "aspects": {
                        OVERVIEW_ASPECT: {"data": {"content": overview_md}},
                        aspect_key: {
                            "data": {
                                "entity_kind": "concept",
                                "lookml_id": cid,
                                "concepts": c.get("path") or [cid],
                                "explore_url": primary_url or "",
                            }
                        },
                    },
                },
            }
        )

    for q in queries:
        qid = q["id"]
        eid, ename = _entry_name("query", qid)
        entity_entry_name[qid] = ename
        q_url = _full_url(base_url, q.get("explore_url"))
        ide_url = _full_url(base_url, q.get("lookml_link"))
        dims = q.get("dimensions") or []
        meas = q.get("measures") or []
        pivs = q.get("pivots") or []
        flt_txt = _format_filters(q.get("filters"))
        c_list = q.get("concepts") or []
        desc = " ".join(
            part
            for part in (
                q.get("description") or "",
                f"LookML Explore Quick Start query on {q.get('explore_id', '')}.",
                f"Dimensions: {', '.join(dims)}." if dims else "",
                f"Measures: {', '.join(meas)}." if meas else "",
                f"Pivots: {', '.join(pivs)}." if pivs else "",
                f"Filters: {flt_txt}." if flt_txt else "",
                f"Concepts: {', '.join(c_list)}." if c_list else "",
            )
            if part
        )
        link_md = " · ".join(
            x
            for x in (
                _md_link("Run Explore Query", q_url) if q_url else "",
                _md_link("LookML IDE", ide_url) if ide_url else "",
            )
            if x
        )
        overview_md = f"## {q.get('label', q['name'])}\n\n{desc}\n\n{link_md}".strip()
        custom_entries.append(
            {
                "id": eid,
                "kind": "query",
                "raw_id": qid,
                "concepts": c_list,
                "body": {
                    "entryType": _entry_type("query"),
                    "entrySource": {
                        "displayName": q.get("label") or q.get("name", qid),
                        "description": desc,
                        "system": "LOOKER",
                        "platform": "LookML",
                        "resource": q_url or ide_url or base_url,
                        "location": location,
                    },
                    "aspects": {
                        OVERVIEW_ASPECT: {"data": {"content": overview_md}},
                        aspect_key: {
                            "data": {
                                "entity_kind": "explore_query",
                                "lookml_id": qid,
                                "explore_id": q.get("explore_id") or "",
                                "concepts": c_list,
                                "dimensions": dims,
                                "measures": meas,
                                "filters": flt_txt,
                                "explore_url": q_url or "",
                                "lookml_link": ide_url or "",
                            }
                        },
                    },
                },
            }
        )
        explore_links_needed.append((ename, q.get("explore_id", ""), ""))

    for f in fields:
        fid = f["id"]
        eid, ename = _entry_name("field", fid)
        entity_entry_name[fid] = ename
        display = f.get("label_short") or f.get("label") or f.get("name") or fid
        f_url = _full_url(base_url, f.get("explore_url"))
        ide_url = _full_url(base_url, f.get("lookml_link"))
        dd_url = _full_url(base_url, f.get("data_dictionary_url"))
        flt_txt = _format_filters(f.get("filters"))
        c_list = f.get("concepts") or []
        ref_links = [
            f"- {sl.get('kind')}: {_md_link(f'{sl.get('file')}:{sl.get('line')}', _full_url(base_url, sl.get('lookml_link')))}"
            for sl in (f.get("source_links") or [])
        ]
        desc = " ".join(
            part
            for part in (
                f.get("description") or "",
                f"Label: {f['label']}." if f.get("label") and f["label"] != display else "",
                f"LookML {f.get('category', '')}:{f.get('field_type', '')} {f.get('name', '')} in {f.get('explore_id', '')}.",
                f"Canonical: {f.get('canonical_field', '')}." if f.get("canonical_field") else "",
                f"Filters: {flt_txt}." if flt_txt else "",
                f"Concepts: {', '.join(c_list)}." if c_list else "",
            )
            if part
        )
        link_md = " · ".join(
            x
            for x in (
                _md_link("Explore Field", f_url) if f_url else "",
                _md_link("LookML IDE", ide_url) if ide_url else "",
                _md_link("Data Dictionary", dd_url) if dd_url else "",
            )
            if x
        )
        exp_dd_url = _full_url(base_url, (explore_by_id.get(f.get("explore_id", "")) or {}).get("data_dictionary_url"))
        if not dd_url and exp_dd_url:
            link_md = " · ".join(x for x in (link_md, _md_link("Explore Data Dictionary", exp_dd_url)) if x)
        overview_md = f"## {display}\n\n{desc}\n\n{link_md}".strip()
        if len(ref_links) > 1:
            overview_md += "\n\n### Refinement Chain\n" + "\n".join(ref_links)
        custom_entries.append(
            {
                "id": eid,
                "kind": "field",
                "raw_id": fid,
                "concepts": c_list,
                "body": {
                    "entryType": _entry_type("field"),
                    "entrySource": {
                        "displayName": display,
                        "description": desc,
                        "system": "LOOKER",
                        "platform": "LookML",
                        "resource": f_url or ide_url or base_url,
                        "location": location,
                    },
                    "aspects": {
                        OVERVIEW_ASPECT: {"data": {"content": overview_md}},
                        aspect_key: {
                            "data": {
                                "entity_kind": "field",
                                "lookml_id": fid,
                                "explore_id": f.get("explore_id") or "",
                                "category": f.get("category") or "",
                                "field_type": f.get("field_type") or "",
                                "canonical_field": f.get("canonical_field") or "",
                                "concepts": c_list,
                                "filters": flt_txt,
                                "explore_url": f_url or "",
                                "lookml_link": ide_url or "",
                                "data_dictionary_url": dd_url or "",
                            }
                        },
                    },
                },
            }
        )
        explore_links_needed.append(
            (ename, f.get("explore_id", ""), f.get("original_view") or f.get("view") or "")
        )

    # EntryLinks: definition (field/query -> glossary term) + related (entity graph + term peers)
    def_links: list[dict[str, Any]] = []
    rel_links: list[dict[str, Any]] = []
    seen_el: set[tuple[str, str, str]] = set()

    for edge in links:
        lt = edge.get("link_type")
        src_raw, tgt_raw = edge.get("source", ""), edge.get("target", "")
        if lt == "concept_link" and src_raw in entity_entry_name and tgt_raw in term_entry_by_cid:
            s, t = entity_entry_name[src_raw], term_entry_by_cid[tgt_raw]
            if (DEF_LINK_TYPE, s, t) not in seen_el:
                seen_el.add((DEF_LINK_TYPE, s, t))
                def_links.append(
                    {
                        "id": _slug(f"{src_raw}->{tgt_raw}", "def"),
                        "entry_group": eg_name,
                        "body": {
                            "entryLinkType": DEF_LINK_TYPE,
                            "entryReferences": [
                                {"name": s, "type": "SOURCE"},
                                {"name": t, "type": "TARGET"},
                            ],
                        },
                    }
                )
        elif (
            lt in DIRECT_REL_EDGE_TYPES
            and src_raw in entity_entry_name
            and tgt_raw in entity_entry_name
        ):
            s, t = sorted((entity_entry_name[src_raw], entity_entry_name[tgt_raw]))
            if (REL_LINK_TYPE, s, t) not in seen_el:
                seen_el.add((REL_LINK_TYPE, s, t))
                rel_links.append(
                    {
                        "id": _slug(f"{lt}:{s}:{t}", "rel"),
                        "entry_group": eg_name,
                        "body": {
                            "entryLinkType": REL_LINK_TYPE,
                            "entryReferences": [
                                {"name": s, "type": "UNSPECIFIED"},
                                {"name": t, "type": "UNSPECIFIED"},
                            ],
                        },
                    }
                )

    # Term <-> term `related` links when two glossary terms share a LookML field.
    dataplex_eg = f"projects/{project}/locations/{location}/entryGroups/@dataplex"
    fields_by_term: dict[str, set[str]] = {}
    for f in fields:
        for cid in f.get("concepts") or []:
            if cid in term_entry_by_cid:
                fields_by_term.setdefault(cid, set()).add(f["id"])
    term_cids = sorted(fields_by_term)
    for i, a in enumerate(term_cids):
        for b in term_cids[i + 1 :]:
            if fields_by_term[a] & fields_by_term[b]:
                s, t = sorted((term_entry_by_cid[a], term_entry_by_cid[b]))
                if (REL_LINK_TYPE, s, t) not in seen_el:
                    seen_el.add((REL_LINK_TYPE, s, t))
                    rel_links.append(
                        {
                            "id": _slug(f"term:{a}:{b}", "rel"),
                            "entry_group": dataplex_eg,
                            "body": {
                                "entryLinkType": REL_LINK_TYPE,
                                "entryReferences": [
                                    {"name": s, "type": "UNSPECIFIED"},
                                    {"name": t, "type": "UNSPECIFIED"},
                                ],
                            },
                        }
                    )

    return {
        "glossary_name": glossary_name,
        "entry_group_name": eg_name,
        "categories": categories,
        "terms": terms,
        "entries": custom_entries,
        "definition_links": def_links,
        "related_links": rel_links,
        "explore_links_needed": explore_links_needed,
    }


def _aspect_type_body() -> dict[str, Any]:
    fields = [
        ("entity_kind", "string"),
        ("lookml_id", "string"),
        ("explore_id", "string"),
        ("category", "string"),
        ("field_type", "string"),
        ("canonical_field", "string"),
        ("filters", "string"),
        ("explore_url", "string"),
        ("lookml_link", "string"),
        ("data_dictionary_url", "string"),
    ]
    record_fields = [
        {"name": name, "type": typ, "index": idx}
        for idx, (name, typ) in enumerate(fields, start=1)
    ]
    for idx, arr_name in enumerate(("concepts", "dimensions", "measures"), start=len(fields) + 1):
        record_fields.append(
            {
                "name": arr_name,
                "type": "array",
                "index": idx,
                "arrayItems": {"type": "string"},
            }
        )
    return {
        "displayName": "LookML Metadata",
        "description": "Entry-level searchable metadata emitted by lkr parse lookml-to-links.",
        "metadataTemplate": {
            "name": "LookmlMetadata",
            "type": "record",
            "recordFields": record_fields,
        },
    }


class DataplexClient:
    def __init__(self, token: str) -> None:
        self.session = requests.Session()
        self.session.headers.update(
            {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        )
        self.skipped_links = 0

    def _wait_lro(self, op: dict[str, Any]) -> None:
        name = op.get("name")
        if not name or op.get("done") is True:
            return
        for _ in range(60):
            time.sleep(5.0)
            resp = self.session.get(f"{API_BASE}/{name}", timeout=30)
            resp.raise_for_status()
            cur = resp.json()
            if cur.get("done"):
                if "error" in cur:
                    raise RuntimeError(f"Dataplex operation failed: {cur['error']}")
                return
        raise TimeoutError(f"Dataplex operation timed out: {name}")

    def upsert(
        self,
        create_url: str,
        update_url: str,
        body: Mapping[str, Any],
        *,
        update_mask: str | None = None,
    ) -> None:
        resp = self.session.post(create_url, json=body, timeout=30)
        if resp.status_code == 409:
            if not update_mask:
                return
            patch_url = f"{update_url}?updateMask={quote(update_mask, safe=',.')}"
            resp = self.session.patch(patch_url, json=body, timeout=30)
        if resp.status_code >= 400:
            raise RuntimeError(f"HTTP {resp.status_code} {create_url}: {resp.text[:400]}")
        if resp.text:
            self._wait_lro(resp.json())

    def create_entry_link(self, entry_group: str, link_id: str, body: Mapping[str, Any]) -> bool:
        url = f"{API_BASE}/{entry_group}/entryLinks?entryLinkId={quote(link_id, safe='')}"
        resp = self.session.post(url, json=body, timeout=30)
        if resp.status_code == 409:
            return True
        if resp.status_code in (400, 403, 404):
            self.skipped_links += 1
            if self.skipped_links <= 5:
                print(
                    f"warning: skipped entryLink {link_id} (HTTP {resp.status_code}): {resp.text[:220]}",
                    file=sys.stderr,
                )
            return False
        resp.raise_for_status()
        return True

    def discover_looker_entries(
        self, project: str, location: str
    ) -> tuple[dict[str, str], dict[str, str]]:
        """Discover existing Looker-synced Explore and View entry names via searchEntries."""
        url = f"{API_BASE}/projects/{quote(project, safe='')}/locations/{quote(location, safe='')}:searchEntries"
        explores_map: dict[str, str] = {}
        views_map: dict[str, str] = {}
        page_token = ""
        # ponytail: single-region searchEntries scan capped at 10 pages; add aspect/system filters if large instances exceed 1,000 Looker entries.
        for _ in range(10):
            body: dict[str, Any] = {"query": "system=LOOKER", "pageSize": 100}
            if page_token:
                body["pageToken"] = page_token
            resp = self.session.post(url, json=body, timeout=30)
            if resp.status_code >= 400:
                print(
                    f"warning: searchEntries failed (HTTP {resp.status_code}); skipping Looker back-links",
                    file=sys.stderr,
                )
                return {}, {}
            payload = resp.json()
            for hit in payload.get("results") or []:
                dp = hit.get("dataplexEntry") or {}
                name = dp.get("name") or ""
                etype = (dp.get("entryType") or "").lower()
                fqn = (dp.get("fullyQualifiedName") or "").lower()
                src = dp.get("entrySource") or {}
                display = (src.get("displayName") or "").lower()
                if not name:
                    continue
                if "looker-explore" in etype:
                    tail = fqn.rsplit("/", 1)[-1]
                    if "::" in tail:
                        explores_map[tail.split(":", 1)[-1]] = name
                    if m := re.search(r"models/([^/]+)/explores/([^/?#]+)", fqn):
                        explores_map[f"{m.group(1)}::{m.group(2)}"] = name
                        explores_map.setdefault(m.group(2), name)
                    elif display:
                        explores_map.setdefault(display, name)
                elif "looker-view" in etype:
                    tail = fqn.rsplit("/", 1)[-1].rsplit(":", 1)[-1].rsplit(".", 1)[-1]
                    if tail:
                        views_map[tail] = name
                    if display:
                        views_map.setdefault(display, name)
            page_token = payload.get("nextPageToken") or ""
            if not page_token:
                break
        return explores_map, views_map


def _apply_plan(
    client: DataplexClient,
    plan: Mapping[str, Any],
    *,
    project: str,
    location: str,
    glossary_id: str,
    entry_group_id: str,
) -> dict[str, int]:
    parent = f"projects/{project}/locations/{location}"
    g_name = plan["glossary_name"]
    eg_name = plan["entry_group_name"]

    client.upsert(
        f"{API_BASE}/{parent}/glossaries?glossaryId={quote(glossary_id, safe='')}",
        f"{API_BASE}/{g_name}",
        {"displayName": glossary_id, "description": "LookML concepts synced from lkr parse lookml-to-links."},
        update_mask="displayName,description",
    )
    client.upsert(
        f"{API_BASE}/{parent}/entryGroups?entryGroupId={quote(entry_group_id, safe='')}",
        f"{API_BASE}/{eg_name}",
        {"displayName": entry_group_id, "description": "First-class LookML concepts, Quick Start queries, and fields."},
        update_mask="displayName,description",
    )
    client.upsert(
        f"{API_BASE}/{parent}/aspectTypes?aspectTypeId={META_ASPECT_ID}",
        f"{API_BASE}/{parent}/aspectTypes/{META_ASPECT_ID}",
        _aspect_type_body(),
        update_mask="displayName,description,metadataTemplate",
    )
    for kind, et_id in ENTRY_TYPE_IDS.items():
        client.upsert(
            f"{API_BASE}/{parent}/entryTypes?entryTypeId={et_id}",
            f"{API_BASE}/{parent}/entryTypes/{et_id}",
            {
                "displayName": f"LookML {kind.capitalize()}",
                "requiredAspects": [{"type": f"{parent}/aspectTypes/{META_ASPECT_ID}"}],
            },
            update_mask="displayName,requiredAspects",
        )

    for cat in plan["categories"]:
        client.upsert(
            f"{API_BASE}/{g_name}/categories?categoryId={cat['id']}",
            f"{API_BASE}/{g_name}/categories/{cat['id']}",
            cat["body"],
            update_mask="parent,displayName,description",
        )
    for term in plan["terms"]:
        client.upsert(
            f"{API_BASE}/{g_name}/terms?termId={term['id']}",
            f"{API_BASE}/{g_name}/terms/{term['id']}",
            term["body"],
            update_mask="parent,displayName,description",
        )
    for entry in plan["entries"]:
        client.upsert(
            f"{API_BASE}/{eg_name}/entries?entryId={entry['id']}",
            f"{API_BASE}/{eg_name}/entries/{entry['id']}",
            entry["body"],
            update_mask="entrySource,aspects",
        )

    for link in (*plan["definition_links"], *plan["related_links"]):
        client.create_entry_link(link["entry_group"], link["id"], link["body"])

    # Back-links to existing Looker-synced Explore and View entries discovered via searchEntries.
    explores_map, views_map = client.discover_looker_entries(project, location)
    backlinks = 0
    seen_bl: set[tuple[str, str]] = set()
    for src_entry, exp_id, view_name in plan["explore_links_needed"]:
        exp_key = exp_id.lower()
        targets: list[str] = []
        if t_exp := explores_map.get(exp_key) or explores_map.get(exp_key.split("::", 1)[-1]):
            targets.append(t_exp)
        if view_name and (t_view := views_map.get(view_name.lower())):
            targets.append(t_view)
        for tgt in targets:
            pair = tuple(sorted((src_entry, tgt)))
            if pair in seen_bl:
                continue
            seen_bl.add(pair)
            ok = client.create_entry_link(
                eg_name,
                _slug(f"back:{pair[0]}:{pair[1]}", "rel"),
                {
                    "entryLinkType": REL_LINK_TYPE,
                    "entryReferences": [
                        {"name": pair[0], "type": "UNSPECIFIED"},
                        {"name": pair[1], "type": "UNSPECIFIED"},
                    ],
                },
            )
            if ok:
                backlinks += 1

    return {
        "categories": len(plan["categories"]),
        "terms": len(plan["terms"]),
        "entries": len(plan["entries"]),
        "definition_links": len(plan["definition_links"]),
        "related_links": len(plan["related_links"]),
        "looker_backlinks": backlinks,
        "skipped_links": client.skipped_links,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--path", help="Path to local LookML project directory")
    src.add_argument("--links-json", help="Path to pre-generated `lkr parse lookml-to-links` JSON")
    parser.add_argument("--lkr-cmd", default="uvx --from lkr-dev-cli>=0.0.71 lkr", help="lkr CLI command prefix")
    parser.add_argument("--project-name", help="Optional LookML project name override for IDE links")
    parser.add_argument("--project", required=True, help="GCP project ID for Knowledge Catalog")
    parser.add_argument("--location", default="us-central1", help="Dataplex location")
    parser.add_argument("--glossary", default="lookml-concepts", help="Dataplex glossary ID")
    parser.add_argument("--entry-group", default="lookml-concepts", help="Custom EntryGroup ID")
    parser.add_argument(
        "--looker-base-url",
        default=os.environ.get("LOOKERSDK_BASE_URL", ""),
        help="Looker web base URL used to expand relative URLs (defaults to LOOKERSDK_BASE_URL)",
    )
    parser.add_argument("--gcp-token", help="Optional OAuth access token (else GOOGLE_OAUTH_ACCESS_TOKEN / gcloud)")
    parser.add_argument("--dry-run", action="store_true", help="Print planned payloads summary without calling Dataplex")
    args = parser.parse_args(argv)

    base_url = _normalize_base_url(args.looker_base_url)
    if not base_url:
        print("warning: --looker-base-url / LOOKERSDK_BASE_URL not set; URLs will remain relative", file=sys.stderr)

    data = _load_links(args)
    plan = _build_plan(
        data,
        project=args.project,
        location=args.location,
        glossary_id=args.glossary,
        entry_group_id=args.entry_group,
        base_url=base_url,
    )
    summary = {
        "glossary": plan["glossary_name"],
        "entry_group": plan["entry_group_name"],
        "looker_base_url": base_url or "(relative)",
        "categories": len(plan["categories"]),
        "terms": len(plan["terms"]),
        "entries": len(plan["entries"]),
        "definition_links": len(plan["definition_links"]),
        "related_links": len(plan["related_links"]),
        "looker_backlink_candidates": len(plan["explore_links_needed"]),
    }

    if args.dry_run:
        print(json.dumps({"dry_run": True, "summary": summary, "sample_entry": plan["entries"][0] if plan["entries"] else None}, indent=2))
        return 0

    client = DataplexClient(_resolve_token(args.gcp_token))
    applied = _apply_plan(
        client,
        plan,
        project=args.project,
        location=args.location,
        glossary_id=args.glossary,
        entry_group_id=args.entry_group,
    )
    print(json.dumps({"dry_run": False, "applied": applied}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
