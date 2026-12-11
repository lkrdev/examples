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
  2. `lookup_entry_links` (`GET :lookupEntryLinks`) follows `definition` / `related` / cross-grouping links.
  3. `lkr_schema_context` finds the right model/explore and modeled fields.
  4. `lkr_schema_generate` loads the exact per-explore JSON Schema.
  5. `lkr_schema_validate` checks the query JSON (must pass before running).
  6. Looker-managed MCP (`https://<instance>/mcp`) runs the validated query.

Prerequisites:
  - Enable desired tools and register an OAuth client in Looker Admin
    (Admin -> Platform -> Model Context Protocol).
  - Install `lkr` on PATH with Looker API credentials configured.

Run with `uv` + `--env-file` + `adk run`:
  # .env
  #   GOOGLE_API_KEY=your_gemini_api_key
  #   GCP_PROJECT_ID=your-gcp-project
  #   DATAPLEX_LOCATION=us-central1
  #   LOOKER_MCP_URL=https://your-instance.looker.app/mcp
  #   LOOKER_MCP_TOKEN=your_oauth_access_token
  #   LOOKERSDK_BASE_URL=https://your-instance.looker.app
  #   LOOKERSDK_CLIENT_ID=your_client_id
  #   LOOKERSDK_CLIENT_SECRET=your_client_secret
  #   LOOKER_SKILLS_DIR=/path/to/lkrdev-cli/skills  # optional; injects SKILL.md files

  # Web UI (recommended — pass the parent directory containing `adk_agent/`)
  uv run --env-file .env --with "google-adk[mcp]" --with requests adk web lookml-grouping-links

  # Interactive CLI
  uv run --env-file .env --with "google-adk[mcp]" --with requests adk run lookml-grouping-links/adk_agent

  # Single-shot query
  uv run --env-file .env --with "google-adk[mcp]" --with requests adk run lookml-grouping-links/adk_agent \
    "Using model <model>, find returned revenue for the last 12 months"
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

import requests
from google.adk.agents import LlmAgent
from google.adk.tools.mcp_tool import McpToolset
from google.adk.tools.mcp_tool.mcp_session_manager import (
    StreamableHTTPConnectionParams,
)

API_BASE = "https://dataplex.googleapis.com/v1"
CACHE_DIR = Path(
    os.environ.get("SCHEMA_CACHE_DIR", str(Path.home() / ".cache" / "lookml-links-adk"))
)
CACHE_TTL_SECONDS = int(os.environ.get("SCHEMA_CACHE_TTL_SECONDS", "3600"))
SKILL_FILES = (
    "lookml-grouping-linking/SKILL.md",
    "looker-filters/SKILL.md",
    "looker-expressions/SKILL.md",
    "lkr-code-mode/SKILL.md",
)
_WARMED = False

QUERY_RULES = """
Mandatory workflow:
1. Call search_entities to find top-level LookML fields, Quick Starts, and groupings.
2. Call lookup_entry_links on glossary terms or fields to inspect definition, related, and cross-grouping links.
3. Call lkr_schema_context(model, prompt) to pick the best explore and modeled fields.
4. Call lkr_schema_generate(model, explore) to inspect the exact allowed fields and types.
5. Prefer modeled fields over dynamic_fields; never invent field names.
6. Call lkr_schema_validate(model, explore, query_json) and fix every error until valid=true.
7. Only after valid=true, execute the query via the Looker-managed MCP tool.
8. Report only returned rows, errors, and catalog links.

Filter expressions (query body "filters", NO outer LookML quotes):
- Dates: "12 months", "this year", "30 days", "2025/01/01 to 2025/12/31".
- Strings: "Complete", "A,B" (OR, no space after comma unless literal), "%cancel%".
- Exclusions & nulls: "-Cancelled", "-Cancelled,-Returned", "NULL", "-NULL", "NOT NULL".

Looker expressions (filter_expression / dynamic_fields):
- Lowercase functions: round(), if(), is_null(), concat(), coalesce() (no nullif or CASE WHEN).
- UPPERCASE logic: AND, OR, NOT. Unquoted booleans/null: yes, no, null.
- Leading zero on decimals (0.95, not .95); double quotes for string literals.
- matches_filter(${view.field}, `30 days`) uses backticks (SQL-pushdown contexts only).
""".strip()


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
        return ""
    parts = urlsplit(base)
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    netloc = host if parts.port == 19999 else parts.netloc
    return urlunsplit((parts.scheme, netloc, "/mcp", "", ""))


def _run_lkr(args: list[str]) -> dict[str, Any]:
    use_dev = os.environ.get("LKR_DEV", "").strip().lower() in ("1", "true", "yes")
    cmd = ["lkr", *(["--dev"] if use_dev else []), *args]
    try:
        res = subprocess.run(
            cmd, check=False, capture_output=True, text=True, timeout=60
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return {"error": f"Failed to run {' '.join(cmd)}: {exc}"}
    if res.returncode != 0:
        return {"error": (res.stderr or res.stdout).strip()[:2000]}
    return {"output": res.stdout.strip()[:24000]}


def _kc_request(
    method: str,
    suffix: str,
    *,
    json_body: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
) -> dict[str, Any] | str:
    """Call a Dataplex project/location REST endpoint; returns JSON dict or error string."""
    project = os.environ.get("GCP_PROJECT_ID", "").strip()
    if not project:
        return "GCP_PROJECT_ID is not set."
    location = os.environ.get("DATAPLEX_LOCATION", "global").strip()
    url = (
        f"{API_BASE}/projects/{quote(project, safe='')}"
        f"/locations/{quote(location, safe='')}{suffix}"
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


def lookup_entry_links(
    entry: str,
    link_type: str = "",
    page_size: int = 10,
) -> dict[str, Any]:
    """Follow Dataplex `GET :lookupEntryLinks` (definition, related, or cross-grouping links)."""
    params: dict[str, Any] = {
        "entry": entry,
        "pageSize": max(1, min(page_size, 10)),
    }
    if lt := link_type.strip():
        params["entryLinkTypes"] = (
            lt
            if "/" in lt
            else f"projects/dataplex-types/locations/global/entryLinkTypes/{lt}"
        )
    payload = _kc_request("GET", ":lookupEntryLinks", params=params)
    if isinstance(payload, str):
        return {"error": payload}
    links = [
        {
            "name": el.get("name"),
            "link_type": str(el.get("entryLinkType") or "").rsplit("/", 1)[-1],
            "entries": [r.get("name") for r in (el.get("entryReferences") or [])],
        }
        for el in (payload.get("entryLinks") or [])
    ]
    return {"entry": entry, "count": len(links), "entry_links": links}


def search_entities(query: str, page_size: int = 10) -> dict[str, Any]:
    """Search Knowledge Catalog entries (calls Dataplex REST `:searchEntries`)."""
    payload = _kc_search({"query": query, "pageSize": page_size, "semanticSearch": True})
    if isinstance(payload, str):
        return {"error": payload}
    hits = []
    for item in payload.get("results") or []:
        entry = item.get("dataplexEntry") or {}
        src = entry.get("entrySource") or {}
        hits.append(
            {
                "name": entry.get("name"),
                "entry_type": entry.get("entryType"),
                "display_name": src.get("displayName"),
                "description": src.get("description"),
                "aspects": list((entry.get("aspects") or {}).keys()),
            }
        )
    return {"query": query, "count": len(hits), "results": hits}


def lkr_schema_context(model: str, prompt: str) -> dict[str, Any]:
    """Find matching explores, fields, Quick Starts, and joins via `lkr schema context`."""
    args = ["schema", "context", "--model", model, "--prompt", prompt]
    if project := os.environ.get("GCP_PROJECT_ID", "").strip():
        args.extend(
            [
                "--kc-project",
                project,
                "--kc-location",
                os.environ.get("DATAPLEX_LOCATION", "global").strip(),
            ]
        )
    return _run_lkr(args)


def _cache_path(model: str, explore: str) -> Path:
    parts = [re.sub(r"[^A-Za-z0-9._-]", "_", p) for p in (model, explore)]
    return CACHE_DIR / f"{parts[0]}__{parts[1]}.json"


def _cache_is_fresh(entry: dict[str, Any], kc_update_time: str = "") -> bool:
    if os.environ.get("ADK_REFRESH_SCHEMAS") == "1":
        return False
    if kc_update_time and entry.get("kc_update_time") != kc_update_time:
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
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(entry, dict) or not _cache_is_fresh(entry, kc_update_time):
        return None
    return entry


def _write_cached_schema(model: str, explore: str, schema_text: str, kc_update_time: str = "") -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        payload = {
            "model": model,
            "explore": explore,
            "kc_update_time": kc_update_time,
            "generated_at": time.time(),
            "schema": schema_text,
        }
        _cache_path(model, explore).write_text(json.dumps(payload), encoding="utf-8")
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


def _get_or_generate_schema(
    model: str, explore: str, kc_update_time: str = ""
) -> dict[str, Any]:
    if cached := _read_cached_schema(model, explore, kc_update_time):
        return {"cached": True, "output": cached["schema"]}
    res = _run_lkr(["schema", "generate", "--model", model, "--explore", explore])
    if "output" in res:
        _write_cached_schema(model, explore, res["output"], kc_update_time)
        return {"cached": False, "output": res["output"]}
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
        elif "output" in res:
            generated += 1
        else:
            errors += 1
    if hits or generated or errors:
        print(
            f"[lookml_links_agent] explore schema cache: "
            f"hits={hits} generated={generated} errors={errors}"
        )


def lkr_schema_generate(model: str, explore: str) -> dict[str, Any]:
    """Load the strict JSON Schema for one model+explore (uses cache, else `lkr schema generate`)."""
    return _get_or_generate_schema(model, explore)


def lkr_schema_validate(model: str, explore: str, query_json: str) -> dict[str, Any]:
    """Validate a query JSON payload via `lkr schema validate` before executing."""
    if not isinstance(query_json, str):
        try:
            query_json = json.dumps(query_json)
        except (TypeError, ValueError) as exc:
            return {"valid": False, "error": f"Failed to serialize query payload: {exc}"}
    else:
        try:
            json.loads(query_json)
        except json.JSONDecodeError as exc:
            return {"valid": False, "error": f"Invalid JSON query payload: {exc}"}
    return _run_lkr(
        [
            "schema",
            "validate",
            "--model",
            model,
            "--explore",
            explore,
            "--query",
            query_json,
        ]
    )


def _skill_notes() -> str:
    # ponytail: optional local SKILL.md injection; wire full skills loader if you want on-demand loading.
    skills_dir = os.environ.get("LOOKER_SKILLS_DIR", "").strip()
    if not skills_dir:
        return ""
    chunks = []
    for rel in SKILL_FILES:
        p = Path(skills_dir) / rel
        if p.is_file():
            chunks.append(f"\n--- {rel} ---\n{p.read_text(encoding='utf-8')}")
    return "\n".join(chunks)


_mcp_headers = (
    {"Authorization": f"Bearer {token}"}
    if (token := os.environ.get("LOOKER_MCP_TOKEN", "").strip())
    else {}
)

# Looker-managed MCP server (Streamable HTTP at /mcp; tools enabled in Looker Admin).
looker_mcp = McpToolset(
    connection_params=StreamableHTTPConnectionParams(
        url=_looker_mcp_url(),
        headers=_mcp_headers,
        timeout=30.0,
    ),
)

_INSTRUCTION = (
    "You answer Looker questions using Knowledge Catalog, lkr schema, and Looker-managed MCP.\n\n"
    + QUERY_RULES
    + _skill_notes()
)


def _instruction(_ctx: Any) -> str:
    # Callable InstructionProvider sets bypass_state_injection=True so `{var}` in SKILL.md stays literal.
    return _INSTRUCTION


root_agent = LlmAgent(
    name="lookml_links_agent",
    model=os.environ.get("ADK_MODEL", "gemini-flash-latest"),
    description="Searches Knowledge Catalog, validates explore schemas with lkr schema, and runs queries via Looker-managed MCP.",
    instruction=_instruction,
    tools=[
        search_entities,
        lookup_entry_links,
        lkr_schema_context,
        lkr_schema_generate,
        lkr_schema_validate,
        looker_mcp,
    ],
    before_agent_callback=warm_explore_schemas,
)
