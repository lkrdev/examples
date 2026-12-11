# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "requests>=2.31",
# ]
# ///
"""Publish `lkr parse lookml-to-links` output into Dataplex Knowledge Catalog (KC).

Addresses the standard Looker -> KC searchability gaps by promoting groupings,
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
    "grouping": "lookml-grouping",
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
    grouping_entry_type: str = ENTRY_TYPE_IDS["grouping"],
    include_grouping_entries: bool = True,
) -> dict[str, Any]:
    entities = data.get("entities") or {}
    groupings: list[dict[str, Any]] = list(entities.get("groupings") or [])
    explores: list[dict[str, Any]] = list(entities.get("explores") or [])
    queries: list[dict[str, Any]] = list(entities.get("explore_queries") or [])
    fields: list[dict[str, Any]] = list(entities.get("fields") or [])
    links: list[dict[str, Any]] = list(data.get("links") or [])

    glossary_name = f"projects/{project}/locations/{location}/glossaries/{glossary_id}"
    eg_name = f"projects/{project}/locations/{location}/entryGroups/{entry_group_id}"
    aspect_key = f"{project}.{location}.{META_ASPECT_ID}"
    explore_by_id = {e["id"]: e for e in explores if "id" in e}

    # Groupings with children at depth <= 3 become GlossaryCategories; leaves & depth >= 4 become GlossaryTerms.
    parent_ids = {c["parent_id"] for c in groupings if c.get("parent_id")}
    categories: list[dict[str, Any]] = []
    terms: list[dict[str, Any]] = []
    term_entry_by_cid: dict[str, str] = {}
    cat_name_by_cid: dict[str, str] = {}
    grouping_by_id = {c["id"]: c for c in groupings if "id" in c}

    def _nearest_cat_parent(cid: str | None) -> str:
        cur = grouping_by_id.get(cid) if cid else None
        while cur:
            if cur["id"] in cat_name_by_cid:
                return cat_name_by_cid[cur["id"]]
            cur = grouping_by_id.get(cur.get("parent_id") or "")
        return glossary_name

    for c in sorted(groupings, key=lambda x: (x.get("depth", 1), x.get("id", ""))):
        cid = c["id"]
        depth = int(c.get("depth", 1))
        path_parts = list(c.get("path") or [c.get("label", cid)])
        path_key = tuple(p.strip().lower() for p in path_parts)
        label_key = str(c.get("label", cid)).strip().lower()
        path_str = " > ".join(path_parts)
        exp_names = sorted((c.get("explores") or {}).keys())
        desc = f"LookML grouping: {path_str}. Explores: {', '.join(exp_names) or 'none'}."
        is_cat = cid in parent_ids and depth <= _MAX_GLOSSARY_CAT_DEPTH
        parent_res = _nearest_cat_parent(c.get("parent_id"))
        if is_cat:
            cat_id = _slug(cid, "cat")
            cat_name_by_cid[cid] = f"{glossary_name}/categories/{cat_id}"
            categories.append(
                {
                    "id": cat_id,
                    "grouping_id": cid,
                    "path_key": path_key,
                    "label_key": label_key,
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
            term_entry = (
                f"projects/{project}/locations/{location}/entryGroups/@dataplex/entries/{term_res}"
            )
            term_entry_by_cid[cid] = term_entry
            terms.append(
                {
                    "id": term_id,
                    "grouping_id": cid,
                    "path_key": path_key,
                    "label_key": label_key,
                    "term_entry": term_entry,
                    "body": {
                        "parent": parent_res,
                        "displayName": c.get("label", cid),
                        "description": desc,
                    },
                }
            )

    entry_type_ids = {
        **{k: v for k, v in ENTRY_TYPE_IDS.items() if k != "grouping"},
        **({"grouping": grouping_entry_type} if include_grouping_entries else {}),
    }

    def _entry_name(kind: str, raw_id: str) -> tuple[str, str]:
        eid = _slug(raw_id, kind)
        return eid, f"{eg_name}/entries/{eid}"

    def _entry_type(kind: str) -> str:
        return f"projects/{project}/locations/{location}/entryTypes/{entry_type_ids[kind]}"

    custom_entries: list[dict[str, Any]] = []
    entity_entry_name: dict[str, str] = {}
    explore_links_needed: list[tuple[str, str, str]] = []  # (src_entry, explore_id, view_name)

    if include_grouping_entries:
        for c in groupings:
            cid = c["id"]
            eid, ename = _entry_name("grouping", cid)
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
                f"LookML grouping {path_str}. "
                f"Explores: {', '.join(sorted((c.get('explores') or {}).keys()))}. "
                f"Fields: {', '.join(sorted(set(all_fields))[:40])}."
            )
            overview_md = f"## {c.get('label', cid)}\n\n**Path:** `{path_str}`\n\n### Explores\n" + (
                "\n".join(exp_lines) or "_None_"
            )
            custom_entries.append(
                {
                    "id": eid,
                    "kind": "grouping",
                    "raw_id": cid,
                    "body": {
                        "entryType": _entry_type("grouping"),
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
                                    "entity_kind": "grouping",
                                    "lookml_id": cid,
                                    "groupings": c.get("path") or [cid],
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
        c_list = q.get("groupings") or []
        desc = " ".join(
            part
            for part in (
                q.get("description") or "",
                f"LookML Explore Quick Start query on {q.get('explore_id', '')}.",
                f"Dimensions: {', '.join(dims)}." if dims else "",
                f"Measures: {', '.join(meas)}." if meas else "",
                f"Pivots: {', '.join(pivs)}." if pivs else "",
                f"Filters: {flt_txt}." if flt_txt else "",
                f"Groupings: {', '.join(c_list)}." if c_list else "",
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
                "groupings": c_list,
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
                                "groupings": c_list,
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
        c_list = f.get("groupings") or []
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
                f"Groupings: {', '.join(c_list)}." if c_list else "",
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
                "groupings": c_list,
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
                                "groupings": c_list,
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
        if lt == "grouping_link" and src_raw in entity_entry_name and tgt_raw in term_entry_by_cid:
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
        for cid in f.get("groupings") or []:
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
        "entry_types": entry_type_ids,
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
    for idx, arr_name in enumerate(("groupings", "dimensions", "measures"), start=len(fields) + 1):
        record_fields.append(
            {
                "name": arr_name,
                "type": "array",
                "index": idx,
                "arrayItems": {"name": "item", "type": "string"},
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

    @staticmethod
    def _already_exists(resp: requests.Response) -> bool:
        return resp.status_code == 409 or (
            resp.status_code == 400 and "already exists" in resp.text.lower()
        )

    def _request(self, method: str, url: str, **kwargs: Any) -> requests.Response:
        kwargs.setdefault("timeout", 30)
        for attempt in range(5):
            resp = self.session.request(method, url, **kwargs)
            if resp.status_code != 429:
                return resp
            retry_after = resp.headers.get("Retry-After", "")
            delay = float(retry_after) if retry_after.replace(".", "", 1).isdigit() else min(2**attempt, 16)
            time.sleep(delay)
        return self.session.request(method, url, **kwargs)

    def resolve_project_number(self, entry_group: str, entry_group_id: str, fallback: str) -> str:
        resp = self._request("GET", f"{API_BASE}/{entry_group}/entries/{entry_group_id}_entry")
        if resp.status_code == 200:
            try:
                resource = (resp.json().get("entrySource") or {}).get("resource") or ""
                if m := re.match(r"^projects/(\d+)/", resource):
                    return m.group(1)
            except ValueError:
                pass
        return fallback

    def _wait_lro(self, op: dict[str, Any]) -> None:
        name = op.get("name")
        if not name or "/operations/" not in name or op.get("done") is True:
            return
        for _ in range(60):
            time.sleep(5.0)
            resp = self._request("GET", f"{API_BASE}/{name}")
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
        resp = self._request("POST", create_url, json=body)
        if self._already_exists(resp):
            if not update_mask:
                return
            patch_url = f"{update_url}?updateMask={quote(update_mask, safe=',.')}"
            resp = self._request("PATCH", patch_url, json=body)
        if resp.status_code >= 400:
            raise RuntimeError(f"HTTP {resp.status_code} {create_url}: {resp.text[:400]}")
        if resp.text:
            self._wait_lro(resp.json())

    def create_entry_link(self, entry_group: str, link_id: str, body: Mapping[str, Any]) -> bool:
        url = f"{API_BASE}/{entry_group}/entryLinks?entryLinkId={quote(link_id, safe='')}"
        resp = self._request("POST", url, json=body)
        if self._already_exists(resp):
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

    def _list_paginated(self, url: str, key: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        page_token = ""
        for _ in range(50):
            params: dict[str, Any] = {"pageSize": 100}
            if page_token:
                params["pageToken"] = page_token
            resp = self._request("GET", url, params=params)
            if resp.status_code == 404:
                return []
            if resp.status_code >= 400:
                print(
                    f"warning: list failed for {url} (HTTP {resp.status_code})",
                    file=sys.stderr,
                )
                return []
            payload = resp.json()
            items.extend(payload.get(key) or [])
            page_token = payload.get("nextPageToken") or ""
            if not page_token:
                break
        return items

    def delete_resource(self, name: str) -> bool:
        resp = self._request("DELETE", f"{API_BASE}/{name}")
        if resp.status_code == 404:
            return False
        if resp.status_code >= 400:
            raise RuntimeError(f"HTTP {resp.status_code} DELETE {name}: {resp.text[:300]}")
        if resp.text:
            self._wait_lro(resp.json())
        return True

    def find_stale(
        self,
        eg_name: str,
        dataplex_eg: str,
        planned_entry_ids: set[str],
        planned_link_ids: set[str],
        managed_entry_types: set[str],
    ) -> tuple[list[str], list[str]]:
        """Return (stale_link_names, stale_entry_names) managed by sync_kc.py."""
        stale_links: list[str] = []
        for el in self._list_paginated(f"{API_BASE}/{eg_name}/entryLinks", "entryLinks"):
            name = el.get("name") or ""
            if name and name.rsplit("/", 1)[-1] not in planned_link_ids:
                stale_links.append(name)
        for el in self._list_paginated(f"{API_BASE}/{dataplex_eg}/entryLinks", "entryLinks"):
            name = el.get("name") or ""
            lid = name.rsplit("/", 1)[-1]
            if name and lid.startswith("rel-term-") and lid not in planned_link_ids:
                stale_links.append(name)
        stale_entries: list[str] = []
        for entry in self._list_paginated(f"{API_BASE}/{eg_name}/entries", "entries"):
            name = entry.get("name") or ""
            etype = str(entry.get("entryType") or "").rsplit("/", 1)[-1]
            if name and etype in managed_entry_types and name.rsplit("/", 1)[-1] not in planned_entry_ids:
                stale_entries.append(name)
        return sorted(stale_links), sorted(stale_entries)

    def discover_glossary(
        self, glossary_name: str
    ) -> tuple[dict[tuple[str, ...], str], dict[tuple[str, ...], str], dict[str, str]]:
        """Index existing Glossary categories/terms by normalized path and unambiguous displayName."""

        def _tail(name: str) -> str:
            return re.sub(r"^projects/[^/]+/", "", name)

        cats = self._list_paginated(f"{API_BASE}/{glossary_name}/categories", "categories")
        terms = self._list_paginated(f"{API_BASE}/{glossary_name}/terms", "terms")
        cat_by_tail = {_tail(c["name"]): c for c in cats if c.get("name")}
        glossary_tail = _tail(glossary_name)

        def _path_for(item: dict[str, Any]) -> tuple[str, ...]:
            parts = [str(item.get("displayName") or "").strip().lower()]
            parent = _tail(str(item.get("parent") or ""))
            seen: set[str] = set()
            while parent and parent != glossary_tail and parent in cat_by_tail and parent not in seen:
                seen.add(parent)
                cat = cat_by_tail[parent]
                parts.append(str(cat.get("displayName") or "").strip().lower())
                parent = _tail(str(cat.get("parent") or ""))
            return tuple(reversed(parts))

        cats_by_path = {_path_for(c): c["name"] for c in cats if c.get("name")}
        terms_by_path: dict[tuple[str, ...], str] = {}
        display_hits: dict[str, list[str]] = {}
        for t in terms:
            name = t.get("name")
            if not name:
                continue
            terms_by_path[_path_for(t)] = name
            dn = str(t.get("displayName") or "").strip().lower()
            if dn:
                display_hits.setdefault(dn, []).append(name)
        unique_display = {dn: names[0] for dn, names in display_hits.items() if len(names) == 1}
        return cats_by_path, terms_by_path, unique_display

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
            resp = self._request("POST", url, json=body)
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


def _planned_backlinks(
    plan: dict[str, Any],
    explores_map: dict[str, str],
    views_map: dict[str, str],
) -> list[tuple[str, tuple[str, str]]]:
    """Compute unique `(link_id, (a, b))` back-links to existing Looker-synced entries."""
    items: list[tuple[str, tuple[str, str]]] = []
    seen: set[tuple[str, str]] = set()
    for src_entry, exp_id, view_name in plan["explore_links_needed"]:
        exp_key = exp_id.lower()
        targets: list[str] = []
        if t_exp := explores_map.get(exp_key) or explores_map.get(exp_key.split("::", 1)[-1]):
            targets.append(t_exp)
        if view_name and (t_view := views_map.get(view_name.lower())):
            targets.append(t_view)
        for tgt in targets:
            pair = tuple(sorted((src_entry, tgt)))
            if pair in seen:
                continue
            seen.add(pair)
            items.append((_slug(f"back:{pair[0]}:{pair[1]}", "rel"), pair))
    return items


def _apply_plan(
    client: DataplexClient,
    plan: Mapping[str, Any],
    *,
    project: str,
    location: str,
    glossary_id: str,
    entry_group_id: str,
    project_number: str = "",
    prune: bool = False,
    grouping_entry_type: str = ENTRY_TYPE_IDS["grouping"],
) -> dict[str, Any]:
    parent = f"projects/{project}/locations/{location}"
    g_name = plan["glossary_name"]
    eg_name = plan["entry_group_name"]

    client.upsert(
        f"{API_BASE}/{parent}/glossaries?glossaryId={quote(glossary_id, safe='')}",
        f"{API_BASE}/{g_name}",
        {"displayName": glossary_id, "description": "LookML groupings synced from lkr parse lookml-to-links."},
        update_mask="displayName,description",
    )
    client.upsert(
        f"{API_BASE}/{parent}/entryGroups?entryGroupId={quote(entry_group_id, safe='')}",
        f"{API_BASE}/{eg_name}",
        {"displayName": entry_group_id, "description": "First-class LookML groupings, Quick Start queries, and fields."},
        update_mask="displayName,description",
    )
    client.upsert(
        f"{API_BASE}/{parent}/aspectTypes?aspectTypeId={META_ASPECT_ID}",
        f"{API_BASE}/{parent}/aspectTypes/{META_ASPECT_ID}",
        _aspect_type_body(),
        update_mask="displayName,description,metadataTemplate",
    )
    for kind, et_id in plan["entry_types"].items():
        display_word = (
            et_id.removeprefix("lookml-").capitalize() if kind == "grouping" else kind.capitalize()
        )
        client.upsert(
            f"{API_BASE}/{parent}/entryTypes?entryTypeId={et_id}",
            f"{API_BASE}/{parent}/entryTypes/{et_id}",
            {
                "displayName": f"LookML {display_word}",
                "requiredAspects": [{"type": f"{parent}/aspectTypes/{META_ASPECT_ID}"}],
            },
            update_mask="displayName,requiredAspects",
        )

    cats_by_path, terms_by_path, unique_term_display = client.discover_glossary(g_name)
    cat_remap: dict[str, str] = {}
    entry_remap: dict[str, str] = {}
    reused = {"categories": 0, "terms": 0}
    for kind in ("categories", "terms"):
        for item in plan[kind]:
            existing = (
                cats_by_path.get(item["path_key"])
                if kind == "categories"
                else terms_by_path.get(item["path_key"]) or unique_term_display.get(item["label_key"])
            )
            if existing:
                if kind == "categories":
                    cat_remap[f"{g_name}/categories/{item['id']}"] = existing
                else:
                    entry_remap[item["term_entry"]] = (
                        f"projects/{project}/locations/{location}/entryGroups/@dataplex/entries/{existing}"
                    )
                reused[kind] += 1
                continue
            body = {**item["body"], "parent": cat_remap.get(item["body"]["parent"], item["body"]["parent"])}
            param = "categoryId" if kind == "categories" else "termId"
            client.upsert(
                f"{API_BASE}/{g_name}/{kind}?{param}={item['id']}",
                f"{API_BASE}/{g_name}/{kind}/{item['id']}",
                body,
                update_mask="parent,displayName,description",
            )
    for entry in plan["entries"]:
        client.upsert(
            f"{API_BASE}/{eg_name}/entries?entryId={entry['id']}",
            f"{API_BASE}/{eg_name}/entries/{entry['id']}",
            entry["body"],
            update_mask="entrySource,aspects",
        )

    resolved_project_number = project_number.strip() or client.resolve_project_number(
        eg_name, entry_group_id, project
    )

    def _normalize_ref(name: str) -> str:
        if resolved_project_number != project and "/entryGroups/@dataplex/entries/" in name:
            return name.replace(f"projects/{project}/", f"projects/{resolved_project_number}/")
        return name

    planned_link_ids = {link["id"] for link in (*plan["definition_links"], *plan["related_links"])}
    for link in (*plan["definition_links"], *plan["related_links"]):
        body = {
            **link["body"],
            "entryReferences": [
                {**ref, "name": _normalize_ref(entry_remap.get(ref["name"], ref["name"]))}
                for ref in link["body"]["entryReferences"]
            ],
        }
        client.create_entry_link(link["entry_group"], link["id"], body)

    # Back-links to existing Looker-synced Explore and View entries discovered via searchEntries.
    explores_map, views_map = client.discover_looker_entries(project, location)
    backlinks = 0
    for link_id, pair in _planned_backlinks(plan, explores_map, views_map):
        planned_link_ids.add(link_id)
        ok = client.create_entry_link(
            eg_name,
            link_id,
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

    pruned_links = pruned_entries = 0
    if prune:
        if not plan["entries"]:
            print("warning: refusing --prune because planned entries list is empty", file=sys.stderr)
        else:
            dataplex_eg = f"projects/{project}/locations/{location}/entryGroups/@dataplex"
            stale_links, stale_entries = client.find_stale(
                eg_name,
                dataplex_eg,
                {entry["id"] for entry in plan["entries"]},
                planned_link_ids,
                set(plan["entry_types"].values()) | {grouping_entry_type},
            )
            for name in stale_links:
                if client.delete_resource(name):
                    pruned_links += 1
            for name in stale_entries:
                if client.delete_resource(name):
                    pruned_entries += 1

    return {
        "categories": len(plan["categories"]),
        "reused_categories": reused["categories"],
        "terms": len(plan["terms"]),
        "reused_terms": reused["terms"],
        "entries": len(plan["entries"]),
        "definition_links": len(plan["definition_links"]),
        "related_links": len(plan["related_links"]),
        "looker_backlinks": backlinks,
        "skipped_links": client.skipped_links,
        "pruned_links": pruned_links,
        "pruned_entries": pruned_entries,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--path", help="Path to local LookML project directory")
    src.add_argument("--links-json", help="Path to pre-generated `lkr parse lookml-to-links` JSON")
    parser.add_argument("--lkr-cmd", default="uvx --from lkr-dev-cli[parse]>=0.0.73 lkr", help="lkr CLI command prefix")
    parser.add_argument("--project-name", help="Optional LookML project name override for IDE links")
    parser.add_argument(
        "--project",
        default=os.environ.get("GCP_PROJECT_ID") or None,
        help="GCP project ID for Knowledge Catalog (defaults to GCP_PROJECT_ID)",
    )
    parser.add_argument(
        "--project-number",
        default=os.environ.get("GCP_PROJECT_NUMBER", ""),
        help="Optional numeric GCP project number for @dataplex term links (defaults to GCP_PROJECT_NUMBER)",
    )
    parser.add_argument(
        "--location",
        default=os.environ.get("DATAPLEX_LOCATION", "us-central1"),
        help="Dataplex location (defaults to DATAPLEX_LOCATION or us-central1)",
    )
    parser.add_argument(
        "--glossary",
        default=os.environ.get("KC_GLOSSARY_ID", "lookml-groupings"),
        help="Dataplex glossary ID (defaults to KC_GLOSSARY_ID or lookml-groupings)",
    )
    parser.add_argument(
        "--entry-group",
        default=os.environ.get("KC_ENTRY_GROUP_ID", "lookml-groupings"),
        help="Custom EntryGroup ID (defaults to KC_ENTRY_GROUP_ID or lookml-groupings)",
    )
    parser.add_argument(
        "--grouping-entry-type",
        default=os.environ.get("KC_GROUPING_ENTRY_TYPE", "lookml-grouping"),
        help="EntryType ID for optional grouping entries (defaults to KC_GROUPING_ENTRY_TYPE or lookml-grouping)",
    )
    parser.add_argument(
        "--grouping-entries",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Create custom grouping entries in addition to Glossary terms (use --no-grouping-entries to link directly to Glossary terms only)",
    )
    parser.add_argument(
        "--looker-base-url",
        default=os.environ.get("LOOKERSDK_BASE_URL", ""),
        help="Looker web base URL used to expand relative URLs (defaults to LOOKERSDK_BASE_URL)",
    )
    parser.add_argument("--gcp-token", help="Optional OAuth access token (else GOOGLE_OAUTH_ACCESS_TOKEN / gcloud)")
    parser.add_argument("--dry-run", action="store_true", help="Print planned payloads summary without mutating Dataplex")
    parser.add_argument(
        "--prune",
        action="store_true",
        help="Delete stale EntryLinks and managed entries removed from LookML (never deletes Glossary terms; combine with --dry-run to preview stale items)",
    )
    args = parser.parse_args(argv)
    if not args.project:
        parser.error("--project (or GCP_PROJECT_ID) is required")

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
        grouping_entry_type=args.grouping_entry_type,
        include_grouping_entries=args.grouping_entries,
    )
    summary = {
        "glossary": plan["glossary_name"],
        "entry_group": plan["entry_group_name"],
        "entry_types": list(plan["entry_types"].values()),
        "looker_base_url": base_url or "(relative)",
        "categories": len(plan["categories"]),
        "terms": len(plan["terms"]),
        "entries": len(plan["entries"]),
        "definition_links": len(plan["definition_links"]),
        "related_links": len(plan["related_links"]),
        "looker_backlink_candidates": len(plan["explore_links_needed"]),
    }

    if args.dry_run:
        out: dict[str, Any] = {
            "dry_run": True,
            "summary": summary,
            "sample_entry": plan["entries"][0] if plan["entries"] else None,
        }
        if args.prune:
            client = DataplexClient(_resolve_token(args.gcp_token))
            dataplex_eg = f"projects/{args.project}/locations/{args.location}/entryGroups/@dataplex"
            planned_link_ids = {
                link["id"] for link in (*plan["definition_links"], *plan["related_links"])
            }
            explores_map, views_map = client.discover_looker_entries(args.project, args.location)
            planned_link_ids.update(
                link_id for link_id, _ in _planned_backlinks(plan, explores_map, views_map)
            )
            stale_links, stale_entries = client.find_stale(
                plan["entry_group_name"],
                dataplex_eg,
                {entry["id"] for entry in plan["entries"]},
                planned_link_ids,
                set(plan["entry_types"].values()) | {args.grouping_entry_type},
            )
            out["stale_links"] = stale_links
            out["stale_entries"] = stale_entries
        print(json.dumps(out, indent=2))
        return 0

    client = DataplexClient(_resolve_token(args.gcp_token))
    applied = _apply_plan(
        client,
        plan,
        project=args.project,
        location=args.location,
        glossary_id=args.glossary,
        entry_group_id=args.entry_group,
        project_number=args.project_number,
        prune=args.prune,
        grouping_entry_type=args.grouping_entry_type,
    )
    print(json.dumps({"dry_run": False, "applied": applied}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
