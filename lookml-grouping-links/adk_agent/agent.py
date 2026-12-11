# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "google-adk[mcp]",
#   "requests>=2.31",
# ]
# ///
"""Minimal Google ADK agent: Knowledge Catalog search -> `lkr schema` -> Looker-managed MCP.

Flow:
  1. `search_entities` (`:searchEntries`) finds top-level LookML fields, Quick Starts, and groupings.
  2. `lookup_entry_links` (`GET :lookupEntryLinks`) follows `definition` / `related` / cross-grouping
     links and resolves peer metadata (`lookml-metadata` aspect) so one hop gives full context.
  3. `lkr_schema_generate` loads and caches the minified, valid per-explore JSON Schema.
  4. `lkr_schema_validate` checks the query JSON (must pass before running).
  5. Looker-managed MCP (`query`, plus `get_field_value_suggestions` when needed) runs the query.

Environment variables (pass via `uv run --env-file .env`):
  GOOGLE_API_KEY              Gemini API key (required)
  GCP_PROJECT_ID              GCP project ID for Knowledge Catalog (required)
  DATAPLEX_LOCATION           Dataplex location (default: "us-central1")
  GOOGLE_OAUTH_ACCESS_TOKEN   Optional explicit GCP token (else `gcloud auth print-access-token`)
  LOOKER_MCP_URL              Looker MCP endpoint (derived from LOOKERSDK_BASE_URL + /mcp if unset)
  LOOKERSDK_BASE_URL          Looker base URL (required for /api/4.0/login & `lkr`)
  LOOKERSDK_CLIENT_ID         Looker API3 client ID (auto-mints & refreshes MCP token)
  LOOKERSDK_CLIENT_SECRET     Looker API3 client secret
  LOOKER_MCP_TOKEN            Optional static OAuth bearer token (used if API3 creds are unset)
  LKR_DEV                     Set to 1 to pass `--dev` to `lkr` and use Looker dev workspace
  LOOKER_SKILLS_DIR           Optional path to lkrdev-cli `skills/` dir
  ADK_MODEL                   Gemini model override (default: "gemini-flash-latest")
  ADK_THINKING_BUDGET         Thinking token budget (default: "0"; set "-1" for dynamic)
  SCHEMA_CACHE_DIR            On-disk schema cache dir (default: ~/.cache/lookml-links-adk)
  SCHEMA_CACHE_TTL_SECONDS    Cache TTL in seconds (default: 3600)
  ADK_REFRESH_SCHEMAS         Set to 1 to bypass cached schemas
  ADK_SKIP_WARMUP             Set to 1 to skip startup schema warmup

Run:
  # Web UI (recommended — pass the parent directory containing `adk_agent/`)
  uv run --env-file lookml-grouping-links/.env --with "google-adk[mcp]" \
    adk web --reload_agents --port 8000 lookml-grouping-links

  # Single-shot CLI
  uv run --env-file lookml-grouping-links/.env --with "google-adk[mcp]" \
    adk run lookml-grouping-links/adk_agent \
    "Show me monthly returned revenue and returned item count for the last 12 months"
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

import jsonschema
import requests
from google.adk.agents import LlmAgent
from google.adk.planners import BuiltInPlanner
from google.adk.tools.mcp_tool import McpToolset
from google.adk.tools.mcp_tool.mcp_session_manager import (
    StreamableHTTPConnectionParams,
)
from google.genai import types

API_BASE = "https://dataplex.googleapis.com/v1"
CACHE_DIR = Path(
    os.environ.get("SCHEMA_CACHE_DIR", str(Path.home() / ".cache" / "lookml-links-adk"))
)
CACHE_TTL_SECONDS = int(os.environ.get("SCHEMA_CACHE_TTL_SECONDS", "3600"))
# ponytail: inject only the grouping-linking skill; QUERY_RULES already covers filter/expression basics
# without paying 65KB/turn for looker-filters, looker-expressions, and irrelevant lkr-code-mode.
SKILL_FILES = ("lookml-grouping-linking/SKILL.md",)
_LINK_REL_RE = re.compile(
    r"^(?:def|rel-(filtered-measure|equivalent-measure|similar-measure|date-measure|used-in-query|dimension-group|grouping-peer|term))-"
)
_MCP_ALLOWED_TOOLS = ["query", "get_field_value_suggestions"]
_ENTRY_CACHE: dict[str, dict[str, Any]] = {}
_ENTRY_BY_ID: dict[str, str] = {}
_LINKS_CACHE: dict[tuple[str, str], dict[str, Any]] = {}
_MCP_TOKEN_CACHE: dict[str, Any] = {"token": "", "expires_at": 0.0}
_WARMED = False

QUERY_RULES = """
Mandatory workflow:
1. Call search_entities once (auto-expands the top 2 hits' KC links in parallel — relation types + peer metadata). Only call lookup_entry_links if you need links for another hit not already expanded.
2. Use the model and explore from KC directly (format `model::explore`). Never treat a view name as an explore name or call Looker MCP discovery tools.
3. Call lkr_schema_generate(model, explore) ONLY for the target explore(s) you plan to query — skip unrelated explores.
4. Call lkr_schema_validate(model, explore, query_json) and fix every error until valid=true.
   - If a KC field is rejected by lkr_schema_validate, do NOT silently substitute dynamic_fields or a different measure; report the exact mismatch.
5. Only after valid=true, execute the query with Looker MCP `query`.
   - Batch requested metrics into one query per explore; do not run redundant verification queries once requested explores return valid rows.
   - Call `get_field_value_suggestions` ONLY when filtering a string dimension whose exact literal value isn't already confirmed by KC or the schema.
   - If Looker MCP returns HTTP 401/403, stop immediately and report the auth error; do not retry.
6. Report returned rows, errors, and catalog links truthfully.

Disambiguation & follow-on links:
- If the request specifies a clear metric and timeframe (or matches a Quick Start), run the query immediately and note any alternate KC-linked explore (e.g. `order_items` vs `returned_items`) in the answer — only pause to ask instead of querying when the request is genuinely underspecified (e.g. missing timeframe or metric).
- After answering a data question, suggest 1–3 brief follow-on questions grounded in real KC-linked fields, groupings, dates, or Quick Starts you retrieved.

Filter expressions (query body "filters", NO outer LookML quotes):
- Dates: "12 months", "this year", "30 days", "YYYY/MM/DD to YYYY/MM/DD".
- Strings: "Complete", "A,B" (OR, no space after comma unless literal), "%cancel%".
- Exclusions & nulls: "-Cancelled", "-Cancelled,-Returned", "NULL", "-NULL", "NOT NULL".

Looker expressions (only if explicitly requested):
- Lowercase functions: round(), if(), is_null(), concat(), coalesce(); UPPERCASE AND/OR/NOT.
""".strip()


def _is_dev() -> bool:
    return os.environ.get("LKR_DEV", "").strip().lower() in ("1", "true", "yes")


def _gcp_location() -> str:
    return os.environ.get("DATAPLEX_LOCATION", "us-central1").strip()


def _gcp_token() -> str:
    token = os.environ.get("GOOGLE_OAUTH_ACCESS_TOKEN", "").strip()
    if token:
        return token
    try:
        res = subprocess.run(
            ["gcloud", "auth", "print-access-token"],
            check=True,
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(
            "Set GOOGLE_OAUTH_ACCESS_TOKEN or authenticate with `gcloud auth login`."
        ) from exc
    return res.stdout.strip()


def _looker_mcp_url() -> str:
    explicit = os.environ.get("LOOKER_MCP_URL", "").strip()
    if explicit:
        return explicit
    base = os.environ.get("LOOKERSDK_BASE_URL", "").strip().rstrip("/")
    if not base:
        raise RuntimeError("Set LOOKER_MCP_URL or LOOKERSDK_BASE_URL.")
    parts = urlsplit(base)
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    netloc = host if parts.port == 19999 else parts.netloc
    return urlunsplit((parts.scheme, netloc, "/mcp", "", ""))


def _mcp_header_provider(_ctx: Any = None) -> dict[str, str]:
    """Return Bearer auth headers, auto-minting/refreshing via `/api/4.0/login` when API3 creds exist."""
    now = time.time()
    base = os.environ.get("LOOKERSDK_BASE_URL", "").strip().rstrip("/")
    client_id = os.environ.get("LOOKERSDK_CLIENT_ID", "").strip()
    client_secret = os.environ.get("LOOKERSDK_CLIENT_SECRET", "").strip()
    if base and client_id and client_secret:
        if _MCP_TOKEN_CACHE["token"] and now < _MCP_TOKEN_CACHE["expires_at"]:
            return {"Authorization": f"Bearer {_MCP_TOKEN_CACHE['token']}"}
        resp = requests.post(
            f"{base}/api/4.0/login",
            data={"client_id": client_id, "client_secret": client_secret},
            timeout=15,
        )
        resp.raise_for_status()
        body = resp.json()
        token = body["access_token"]
        if _is_dev():
            # Align Looker MCP session workspace with `lkr --dev` without exposing `dev_mode` MCP tool.
            requests.patch(
                f"{base}/api/4.0/session",
                headers={"Authorization": f"Bearer {token}"},
                json={"workspace_id": "dev"},
                timeout=15,
            ).raise_for_status()
        _MCP_TOKEN_CACHE["token"] = token
        _MCP_TOKEN_CACHE["expires_at"] = now + max(60, int(body.get("expires_in", 3600)) - 60)
        return {"Authorization": f"Bearer {token}"}
    if static_token := os.environ.get("LOOKER_MCP_TOKEN", "").strip():
        return {"Authorization": f"Bearer {static_token}"}
    return {}


def _clean_stderr(stderr: str) -> str:
    lines = [
        ln.strip()
        for ln in stderr.splitlines()
        if ln.strip()
        and "Using API key authentication" not in ln
        and not ln.lstrip().startswith(("╭", "│", "╰", "❱"))
    ]
    return "\n".join(lines[-5:])[:1000]


def _run_lkr(args: list[str], *, max_chars: int = 24000) -> dict[str, Any]:
    cmd = ["lkr", *(["--dev"] if _is_dev() else []), *args]
    try:
        res = subprocess.run(
            cmd, check=False, capture_output=True, text=True, timeout=60
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return {"error": f"Failed to run {' '.join(cmd)}: {exc}"}
    stdout = res.stdout.strip()
    if res.returncode != 0:
        # `lkr schema validate` writes failure JSON to stdout while INFO logs go to stderr.
        if stdout:
            try:
                return {"error": json.loads(stdout)}
            except json.JSONDecodeError:
                return {"error": stdout[:2000]}
        return {"error": _clean_stderr(res.stderr) or f"exit {res.returncode}"}
    return {"output": stdout[:max_chars] if max_chars else stdout}


def _kc_request(
    method: str,
    suffix: str,
    *,
    json_body: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
) -> dict[str, Any] | str:
    """Call a Dataplex project/location (or full entry path) REST endpoint."""
    project = os.environ.get("GCP_PROJECT_ID", "").strip()
    if not project and not suffix.startswith("projects/"):
        return "GCP_PROJECT_ID is not set."
    url = (
        f"{API_BASE}/{suffix}"
        if suffix.startswith("projects/")
        else f"{API_BASE}/projects/{quote(project, safe='')}/locations/{quote(_gcp_location(), safe='')}{suffix}"
    )
    try:
        token = _gcp_token()
    except RuntimeError as exc:
        return f"GCP token error: {exc}"
    try:
        resp = requests.request(
            method,
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
            json=json_body,
            params=params,
            timeout=30,
        )
    except requests.RequestException as exc:
        return f"{suffix} request failed: {exc}"
    if resp.status_code >= 400:
        return f"{suffix} HTTP {resp.status_code}: {resp.text[:300]}"
    try:
        return resp.json()
    except ValueError as exc:
        return f"{suffix} returned invalid JSON: {exc}"


def _kc_search(body: dict[str, Any]) -> dict[str, Any] | str:
    """POST to Dataplex `:searchEntries`; returns JSON dict or error string."""
    return _kc_request("POST", ":searchEntries", json_body=body)


def _link_relation(link_name: str, fallback_type: str) -> str:
    tail = link_name.rsplit("/", 1)[-1]
    if m := _LINK_REL_RE.match(tail):
        rel = (m.group(1) or "definition").replace("-", "_")
        return "cross_grouping" if rel == "term" else rel
    return fallback_type.rsplit("/", 1)[-1]


def _remember_entry_id(entry_name: str) -> str:
    short_id = entry_name.rsplit("/", 1)[-1]
    _ENTRY_BY_ID[short_id] = entry_name
    return short_id


def _get_entry_summary(entry_name: str) -> dict[str, Any]:
    """Fetch and cache compact metadata for a KC entry (`view=ALL`)."""
    short_id = _remember_entry_id(entry_name)
    if entry_name in _ENTRY_CACHE:
        return _ENTRY_CACHE[entry_name]
    if "/glossaries/" in entry_name:
        summary = {"id": short_id, "entry_type": "glossary-term"}
        _ENTRY_CACHE[entry_name] = summary
        return summary
    payload = _kc_request("GET", entry_name, params={"view": "ALL"})
    if isinstance(payload, str):
        return {"id": short_id}
    src = payload.get("entrySource") or {}
    meta: dict[str, Any] = {}
    for ak, av in (payload.get("aspects") or {}).items():
        if ak.endswith(".lookml-metadata") and isinstance(av, dict) and isinstance(av.get("data"), dict):
            meta = av["data"]
            break
    summary = {
        "id": short_id,
        "entry_type": str(payload.get("entryType") or "").rsplit("/", 1)[-1],
        "display_name": src.get("displayName"),
        **{
            k: meta[k]
            for k in ("explore_id", "canonical_field", "category", "field_type", "filters", "concepts")
            if meta.get(k)
        },
    }
    if not summary.get("canonical_field") and src.get("description"):
        summary["description"] = str(src["description"])[:220]
    _ENTRY_CACHE[entry_name] = summary
    return summary


def _concept_stub_to_term(entry_name: str) -> str | None:
    """Map an unlinked `concept-*` wrapper entry to its sibling `term-*` glossary entry."""
    m = re.match(
        r"^(projects/[^/]+/locations/[^/]+)/entryGroups/([^/]+)/entries/concept-(.+)$",
        entry_name,
    )
    if not m:
        return None
    prefix, group_id, slug = m.groups()
    return f"{prefix}/entryGroups/@dataplex/entries/{prefix}/glossaries/{group_id}/terms/term-{slug}"


def _fetch_entry_links(entry: str, link_type: str) -> tuple[list[dict[str, Any]] | None, str]:
    """Auto-paginate up to 3 pages of Dataplex `GET :lookupEntryLinks` (`pageSize=10` API cap)."""
    raw_links: list[dict[str, Any]] = []
    page_token = ""
    for _ in range(3):
        params: dict[str, Any] = {"entry": entry, "pageSize": 10}
        if link_type:
            params["entryLinkTypes"] = (
                link_type
                if "/" in link_type
                else f"projects/dataplex-types/locations/global/entryLinkTypes/{link_type}"
            )
        if page_token:
            params["pageToken"] = page_token
        payload = _kc_request("GET", ":lookupEntryLinks", params=params)
        if isinstance(payload, str):
            return None, payload
        raw_links.extend(payload.get("entryLinks") or [])
        page_token = payload.get("nextPageToken") or ""
        if not page_token:
            break
    return raw_links, ""


def lookup_entry_links(
    entry: str,
    link_type: str = "",
) -> dict[str, Any]:
    """Follow Dataplex `GET :lookupEntryLinks` (auto-paged), resolving compact peer metadata."""
    resolved = _ENTRY_BY_ID.get(entry, entry)
    lt = link_type.strip()
    cache_key = (resolved, lt)
    if cache_key in _LINKS_CACHE:
        return _LINKS_CACHE[cache_key]
    raw_links, err = _fetch_entry_links(resolved, lt)
    if raw_links is None:
        return {"error": err}
    if not raw_links and (term_entry := _concept_stub_to_term(resolved)):
        term_links, term_err = _fetch_entry_links(term_entry, lt)
        if term_links:
            resolved = term_entry
            raw_links = term_links
        elif term_err:
            err = term_err
    high_signal: list[tuple[str, dict[str, Any]]] = []
    peer_count = 0
    for el in raw_links:
        rel = _link_relation(str(el.get("name") or ""), str(el.get("entryLinkType") or ""))
        if rel == "grouping_peer":
            peer_count += 1
            continue
        high_signal.append((rel, el))
    peer_names = list(
        dict.fromkeys(
            r["name"]
            for _, el in high_signal
            for r in (el.get("entryReferences") or [])
            if r.get("name") and r["name"] != resolved
        )
    )
    # ponytail: capped thread pool for peer metadata lookups (<=30 links); cached per process.
    peers: dict[str, dict[str, Any]] = {}
    if peer_names:
        with ThreadPoolExecutor(max_workers=6) as pool:
            peers = dict(zip(peer_names, pool.map(_get_entry_summary, peer_names)))
    links = [
        {
            "relation": rel,
            "peers": [
                peers[r["name"]]
                for r in (el.get("entryReferences") or [])
                if r.get("name") and r["name"] != resolved and r["name"] in peers
            ],
        }
        for rel, el in high_signal
    ]
    out: dict[str, Any] = {
        "entry_id": _remember_entry_id(resolved),
        "count": len(links),
        "entry_links": links,
    }
    if peer_count:
        out["omitted_grouping_peers"] = peer_count
    _LINKS_CACHE[cache_key] = out
    return out


def search_entities(
    query: str,
    page_size: int = 6,
    page_token: str = "",
    expand_top: int = 2,
) -> dict[str, Any]:
    """Search Knowledge Catalog entries (`:searchEntries`) and expand the top hits' links in parallel."""
    body: dict[str, Any] = {
        "query": query,
        "pageSize": max(1, min(page_size, 20)),
        "semanticSearch": True,
    }
    if pt := page_token.strip():
        body["pageToken"] = pt
    payload = _kc_search(body)
    if isinstance(payload, str):
        return {"error": payload}
    hits = []
    for item in payload.get("results") or []:
        entry = item.get("dataplexEntry") or {}
        src = entry.get("entrySource") or {}
        full_name = str(entry.get("name") or "")
        hits.append(
            {
                "id": _remember_entry_id(full_name),
                "entry_type": str(entry.get("entryType") or "").rsplit("/", 1)[-1],
                "display_name": src.get("displayName"),
                "description": str(src.get("description") or "")[:300],
            }
        )
    to_expand = [h for h in hits[: max(0, min(expand_top, 3))] if h["id"]]
    if to_expand:
        with ThreadPoolExecutor(max_workers=len(to_expand)) as pool:
            expanded = list(pool.map(lambda h: lookup_entry_links(h["id"]), to_expand))
        for h, link_res in zip(to_expand, expanded):
            if "entry_links" in link_res:
                h["links"] = link_res["entry_links"]
                if n_omit := link_res.get("omitted_grouping_peers"):
                    h["omitted_grouping_peers"] = n_omit
    out: dict[str, Any] = {"query": query, "count": len(hits), "results": hits}
    if npt := payload.get("nextPageToken"):
        out["next_page_token"] = npt
    return out


def _cache_path(model: str, explore: str) -> Path:
    parts = [re.sub(r"[^A-Za-z0-9._-]", "_", p) for p in (model, explore)]
    return CACHE_DIR / f"{parts[0]}__{parts[1]}.json"


def _cache_is_fresh(entry: dict[str, Any], kc_update_time: str = "") -> bool:
    if os.environ.get("ADK_REFRESH_SCHEMAS") == "1":
        return False
    if kc_update_time and entry.get("kc_update_time") != kc_update_time:
        return False
    if bool(entry.get("dev")) != _is_dev():
        return False
    try:
        age = time.time() - float(entry.get("generated_at", 0))
    except (ValueError, TypeError):
        return False
    return age < CACHE_TTL_SECONDS


def _read_cached_schema(model: str, explore: str, kc_update_time: str = "") -> dict[str, Any] | None:
    path = _cache_path(model, explore)
    if not path.is_file():
        return None
    try:
        entry = json.loads(path.read_text(encoding="utf-8"))
        # Refuse stale or corrupted truncated JSON from older runs.
        json.loads(entry["schema"])
    except (OSError, KeyError, TypeError, json.JSONDecodeError):
        return None
    if not isinstance(entry, dict) or not _cache_is_fresh(entry, kc_update_time):
        return None
    return entry


def _write_cached_schema(model: str, explore: str, schema_text: str, kc_update_time: str = "") -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        path = _cache_path(model, explore)
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        payload = {
            "model": model,
            "explore": explore,
            "dev": _is_dev(),
            "kc_update_time": kc_update_time,
            "generated_at": time.time(),
            "schema": schema_text,
        }
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        tmp.replace(path)
    except OSError as exc:
        print(f"[lookml_links_agent] Warning: failed to write schema cache: {exc}")


def _parse_explore_pair(dp: dict[str, Any]) -> tuple[str, str] | None:
    fqn = str(dp.get("fullyQualifiedName") or "")
    src = dp.get("entrySource") or {}
    resource = str(src.get("resource") or "")
    for candidate in (fqn, resource):
        if m := re.search(r"models/([^/]+)/explores/([^/?#]+)", candidate):
            return m.group(1), m.group(2)
        tail = candidate.rsplit("/", 1)[-1]
        if "::" in tail:
            left, right = tail.split("::", 1)
            model = left.rsplit(":", 1)[-1].rsplit(".", 1)[-1]
            if model and right:
                return model, right
    return None


def _list_kc_explores() -> list[tuple[str, str, str]]:
    """Return `(model, explore, update_time)` tuples from Knowledge Catalog."""
    found: list[tuple[str, str, str]] = []
    page_token = ""
    # ponytail: capped at 10 pages (1,000 Looker entries); refine search query if instance exceeds that.
    for _ in range(10):
        body: dict[str, Any] = {
            "query": "system=LOOKER",
            "pageSize": 100,
            "semanticSearch": False,
        }
        if page_token:
            body["pageToken"] = page_token
        payload = _kc_search(body)
        if isinstance(payload, str):
            print(f"[lookml_links_agent] warmup search stopped: {payload[:160]}")
            break
        for hit in payload.get("results") or []:
            dp = hit.get("dataplexEntry") or {}
            if "looker-explore" not in str(dp.get("entryType") or "").lower():
                continue
            if pair := _parse_explore_pair(dp):
                found.append((pair[0], pair[1], str(dp.get("updateTime") or "")))
        page_token = payload.get("nextPageToken") or ""
        if not page_token:
            break
    return found


def _compact_schema_view(model: str, explore: str, schema: dict[str, Any]) -> dict[str, Any]:
    """Project only fields and filter types needed for query authoring (~2KB vs ~23KB full schema)."""
    body_props = ((schema.get("properties") or {}).get("body") or {}).get("properties") or {}
    fields = ((body_props.get("fields") or {}).get("items") or {}).get("enum") or []
    filters = {
        k: str(v.get("$ref") or v.get("type") or "").rsplit("/", 1)[-1].removesuffix("FilterExpression")
        for k, v in ((body_props.get("filters") or {}).get("properties") or {}).items()
    }
    return {
        "model": model,
        "explore": explore,
        "fields": fields,
        "filters": filters,
        "sorts": "list of '<field> asc|desc' strings",
        "limit": "string (default '500')",
    }


def _get_or_generate_schema(
    model: str, explore: str, kc_update_time: str = ""
) -> dict[str, Any]:
    if cached := _read_cached_schema(model, explore, kc_update_time):
        return {"cached": True, "schema": json.loads(cached["schema"])}
    res = _run_lkr(["schema", "generate", "--model", model, "--explore", explore], max_chars=0)
    if "output" in res:
        try:
            parsed = json.loads(res["output"])
            compact = json.dumps(parsed, separators=(",", ":"))
        except json.JSONDecodeError as exc:
            return {"error": f"lkr schema generate returned invalid JSON: {exc}"}
        _write_cached_schema(model, explore, compact, kc_update_time)
        return {"cached": False, "schema": parsed}
    return res


def warm_explore_schemas(callback_context: Any = None) -> None:
    """Warm on-disk per-explore JSON Schemas once per ADK process using KC updateTime."""
    del callback_context
    global _WARMED
    if _WARMED or os.environ.get("ADK_SKIP_WARMUP") == "1":
        return
    _WARMED = True
    if not os.environ.get("GCP_PROJECT_ID", "").strip():
        return
    try:
        explores = _list_kc_explores()
    except (RuntimeError, requests.RequestException) as exc:
        print(f"[lookml_links_agent] explore schema warmup skipped: {exc}")
        return
    hits = generated = errors = 0
    for model, explore, kc_update_time in explores:
        res = _get_or_generate_schema(model, explore, kc_update_time)
        if res.get("cached"):
            hits += 1
        elif "schema" in res:
            generated += 1
        else:
            errors += 1
    if hits or generated or errors:
        print(
            f"[lookml_links_agent] explore schema cache: "
            f"hits={hits} generated={generated} errors={errors}"
        )


def lkr_schema_generate(model: str, explore: str) -> dict[str, Any]:
    """Load the compact allowed fields/filters for one model+explore (caches full schema on disk)."""
    res = _get_or_generate_schema(model, explore)
    if "schema" not in res:
        return res
    return {"cached": res["cached"], **_compact_schema_view(model, explore, res["schema"])}


def lkr_schema_validate(model: str, explore: str, query_json: str) -> dict[str, Any]:
    """Validate a query JSON payload in-process against the cached JSON Schema (0 CLI cold-start)."""
    if not isinstance(query_json, str):
        payload = query_json
    else:
        try:
            payload = json.loads(query_json)
        except json.JSONDecodeError as exc:
            return {"valid": False, "errors": [f"Invalid JSON query payload: {exc}"]}
    if not isinstance(payload, dict):
        return {"valid": False, "errors": ["Query payload must be a JSON object."]}
    res = _get_or_generate_schema(model, explore)
    if "schema" not in res:
        return {"valid": False, "errors": [res.get("error", "Schema unavailable.")]}
    body = dict(payload["body"] if isinstance(payload.get("body"), dict) else payload)
    if "explore" in body and "view" not in body:
        body["view"] = body.pop("explore")
    if isinstance(body.get("limit"), int) and not isinstance(body.get("limit"), bool):
        body["limit"] = str(body["limit"])
    normalized = {
        "body": {"model": model, "view": explore, **body},
        "result_format": payload.get("result_format", "json"),
    }
    validator = jsonschema.Draft202012Validator(res["schema"])
    errs = [
        f"{'.'.join(str(p) for p in e.absolute_path) or '$'}: {e.message}"
        for e in validator.iter_errors(normalized)
    ]
    return {"valid": not errs, "errors": errs, "normalized_query": normalized}


def _skill_notes() -> str:
    skills_dir = os.environ.get("LOOKER_SKILLS_DIR", "").strip()
    if not skills_dir:
        return ""
    chunks = []
    for rel in SKILL_FILES:
        p = Path(skills_dir) / rel
        if p.is_file():
            chunks.append(f"\n--- {rel} ---\n{p.read_text(encoding='utf-8')}")
    return "\n".join(chunks)


# Looker-managed MCP server (Streamable HTTP at /mcp; restricted to query + value suggestions).
looker_mcp = McpToolset(
    connection_params=StreamableHTTPConnectionParams(
        url=_looker_mcp_url(),
        timeout=30.0,
    ),
    header_provider=_mcp_header_provider,
    tool_filter=_MCP_ALLOWED_TOOLS,
    tool_list_cache_ttl_seconds=300.0,
)

_INSTRUCTION = (
    "You answer Looker data questions using Knowledge Catalog, lkr schema, and Looker-managed MCP.\n\n"
    + QUERY_RULES
    + _skill_notes()
)


def _instruction(_ctx: Any) -> str:
    # Callable InstructionProvider sets bypass_state_injection=True so `{var}` in SKILL.md stays literal,
    # and injects today's date dynamically so no-query answers never anchor to a stale year.
    return f"Today's date is {date.today().isoformat()}.\n\n{_INSTRUCTION}"


# ponytail: default thinking_budget=0 cut core6 latency -30% with 8/8 pass; set ADK_THINKING_BUDGET=-1 for dynamic.
_tb = os.environ.get("ADK_THINKING_BUDGET", "0").strip()
_planner = (
    BuiltInPlanner(thinking_config=types.ThinkingConfig(thinking_budget=int(_tb)))
    if _tb
    else None
)

root_agent = LlmAgent(
    name="lookml_links_agent",
    model=os.environ.get("ADK_MODEL", "gemini-flash-latest"),
    description="Searches Knowledge Catalog, resolves linked LookML metadata, validates queries with lkr schema, and runs Looker-managed MCP queries.",
    instruction=_instruction,
    planner=_planner,
    tools=[
        search_entities,
        lookup_entry_links,
        lkr_schema_generate,
        lkr_schema_validate,
        looker_mcp,
    ],
    before_agent_callback=warm_explore_schemas,
)
