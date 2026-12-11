# Pyodide runtime bootstrap (globals injected by pyodide.ts: _wheel_urls, _lkr_version).
import importlib.util
import json
import sys
import types

import micropip

await micropip.install(list(_wheel_urls), deps=False)

# build_lookml_links() never runs parse_lookml() or sqlglot, so stub them along with package __init__
# files to skip unused runtime/CLI deps (typer, requests, structlog, questionary, looker_sdk, sqlglot).
sys.modules.setdefault("nodejs_wheel", types.ModuleType("nodejs_wheel"))


class _StubMod(types.ModuleType):
    def __getattr__(self, _name):
        return object


for _n in (
    "sqlglot",
    "sqlglot.exp",
    "sqlglot.dialects",
    "sqlglot.dialects.dialect",
    "sqlglot.errors",
    "sqlglot.optimizer",
    "sqlglot.optimizer.pushdown_projections",
    "sqlglot.optimizer.qualify",
    "sqlglot.tokens",
):
    sys.modules.setdefault(_n, _StubMod(_n))
sys.modules["sqlglot"].exp = sys.modules["sqlglot.exp"]
sys.modules["sqlglot.errors"].SqlglotError = Exception


def _stub_pkg(name):
    spec = importlib.util.find_spec(name)
    if not spec or not spec.submodule_search_locations:
        raise ImportError(
            f"Could not locate package {name} (expected lkr-dev-cli>={_lkr_version})"
        )
    mod = types.ModuleType(name)
    mod.__path__ = list(spec.submodule_search_locations)
    mod.__package__ = name
    sys.modules[name] = mod


_stub_pkg("lkr")
_stub_pkg("lkr.parse")

from lkr.parse.links import build_lookml_links
from lkr.parse.links_html import render_links_html  # noqa: F401 (called from pyodide.ts)


def _strip_none(obj):
    if isinstance(obj, dict):
        return {k: _strip_none(v) for k, v in obj.items() if v is not None}
    if isinstance(obj, list):
        return [_strip_none(v) for v in obj]
    return obj


def _normalize_api_payload(raw):
    data = _strip_none(raw)
    for exp in (data.get("lookml_model_explores") or {}).values():
        if not exp:
            continue
        fields = exp.get("fields") or {}
        for sec in ("dimensions", "measures", "filters", "parameters"):
            for f in fields.get(sec) or []:
                view = f.get("view") or f.get("name", "").split(".", 1)[0]
                f.setdefault("view", view)
                f.setdefault("original_view", view)
                f.setdefault("view_label", view)
                f.setdefault("scope", view)
                f.setdefault("label", f.get("name", ""))
                f.setdefault("label_short", f.get("label", ""))
        for tl in exp.get("turtle_looks") or []:
            tl.setdefault("label", tl.get("name", ""))
            tl.setdefault("label_short", tl.get("label", ""))
    return data


def _prepare_links(raw_json, project_name, tag_prefixes=None):
    payload = _normalize_api_payload(json.loads(raw_json))
    kwargs = {
        "include_data_dictionary": True,
        "project_name": project_name or None,
    }
    if tag_prefixes:
        kwargs["tag_prefixes"] = tuple(tag_prefixes)
    return build_lookml_links(payload, **kwargs)
