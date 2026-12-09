"""Evaluate the booking chat route via an isolated FastAPI test client."""

import argparse
import hashlib
import json
import os
import secrets
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from time import perf_counter
from unittest.mock import patch
from urllib.parse import urlsplit
from urllib.request import urlopen
from uuid import uuid4
from zoneinfo import ZoneInfo


HERE = Path(__file__).resolve().parent
BANGKOK = ZoneInfo("Asia/Bangkok")


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def model_provenance(url, expected_hash):
    parsed = urlsplit(url)
    if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("Use a local llama-server base URL.")
    with urlopen(url + "/v1/models", timeout=5) as response:
        model = json.load(response)["data"][0]["id"]
    with urlopen(url + "/lora-adapters", timeout=5) as response:
        adapters = [
            {"file": Path(item["path"]).name, "scale": item["scale"],
             "sha256": sha256(path) if (path := Path(item["path"])).is_file() else None}
            for item in json.load(response)
        ]
    if expected_hash and not any(
        item["sha256"] == expected_hash.lower() and item["scale"] == 1.0 for item in adapters
    ):
        raise ValueError("The running model does not report the expected adapter at scale 1.0.")
    return {"url": url, "model": model, "adapters": adapters}


def repository_provenance(repo):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()

    return {
        "name": repo.name,
        "revision": git("rev-parse", "HEAD"),
        "dirty": bool(git("status", "--porcelain")),
        "chat_source_sha256": sha256(repo / "backend/app/chat.py"),
    }


def score(case, status, result, model_calls, booking_unchanged, resources):
    message = result.get("message", "")
    proposal = result.get("proposal") or {}
    checks = {
        "HTTP 200": status == 200,
        "reply kind": result.get("kind") == case["kind"],
        "expected message": all(text in message for text in case.get("contains", [])),
        "excluded message": all(text not in message for text in case.get("excludes", [])),
        "no booking saved by chat preview": booking_unchanged,
    }
    if case["kind"] == "proposal":
        checks["proposal action and resource"] = (
            proposal.get("action") == "create" and proposal.get("resource_name") == case["resource"]
        )
        checks["exact Bangkok times"] = (
            proposal.get("starts_at"), proposal.get("ends_at")
        ) == (case["start"], case["end"])
    else:
        checks["no unexpected proposal"] = not proposal
    options = result.get("availability", [])
    if rule := case.get("availability"):
        checks["exact dates and resource"] = (
            [option["date"] for option in options] == rule["dates"]
            and all(option["resource_name"] == rule["resource"] for option in options)
        )
        slots = [slot for option in options for slot in option["slots"]]
        checks["real slots for that resource on every date"] = (
            bool(options) and all(option["slots"] for option in options)
            and all(slot["resource_id"] == resources.get(rule["resource"]) for slot in slots)
        )
        checks["occupied slot excluded"] = all(slot["starts_at"] != rule.get("busy_start") for slot in slots)
    else:
        checks["no unexpected availability"] = not options
    if case.get("live"):
        checks["called the real model"] = model_calls > 0
    return checks


def mcp_checks(client, headers):
    version = "2025-06-18"
    tool_names = {"list_resources", "get_availability", "list_my_bookings"}
    transport_headers = {"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": version}
    initialization = {
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": version, "capabilities": {},
                   "clientInfo": {"name": "booking-chat-evaluation", "version": "2"}},
    }
    unauthorized = client.post("/mcp", headers=transport_headers, json=initialization)
    request_headers = {**headers, **transport_headers}
    initialize = client.post("/mcp", headers=request_headers, json=initialization)
    listing = client.post("/mcp", headers=request_headers, json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    status = client.get("/api/mcp/status", headers=headers)
    tools = listing.json().get("result", {}).get("tools", []) if listing.status_code == 200 else []
    return {
        "unauthenticated MCP returns HTTP 401": unauthorized.status_code == 401,
        "renter can initialize MCP": initialize.status_code == 200
        and initialize.json().get("result", {}).get("protocolVersion") == version,
        "renter can discover the three read-only tools": {tool["name"] for tool in tools} == tool_names
        and all(tool.get("annotations", {}).get("readOnlyHint") for tool in tools),
        "renter sees the connection status and tool list": status.status_code == 200
        and status.json().get("transport") == "streamable-http" and set(status.json().get("tools", [])) == tool_names,
        "booking API available": client.get("/api/resources", headers=headers).status_code == 200,
    }


def evaluate(repo, suite, model):
    sys.path.insert(0, str(repo / "backend"))
    from fastapi.testclient import TestClient
    from psycopg import sql
    from psycopg.conninfo import make_conninfo
    from app import bookings, chat
    from app.auth import hash_password
    from app.db import connect, initialize
    from app.main import app

    reference = datetime.fromisoformat(suite["reference_bangkok"]).astimezone(BANGKOK)
    base_dsn = os.environ.get(
        "TEST_DATABASE_URL", "host=127.0.0.1 port=55432 dbname=room_booking user=booking_app"
    )
    schema = "booking_chat_eval_" + uuid4().hex
    settings = {"DATABASE_URL": base_dsn, "BOOKING_SESSION_SECRET": secrets.token_hex(32)}
    model_calls = 0
    complete = chat.chat_model.complete
    results = []

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return reference.astimezone(tz) if tz else reference.replace(tzinfo=None)

    def model_call(*args, **kwargs):
        nonlocal model_calls
        model_calls += 1
        if model is None:
            raise chat.chat_model.ModelUnavailable("Live model disabled for this evaluation.")
        return complete(*args, **kwargs)

    with patch.dict(os.environ, settings):
        os.environ.pop("BOOKING_LLM_API_KEY", None)
        os.environ.pop("BOOKING_LLM_LOG_BODY", None)
        if model:
            os.environ["BOOKING_LLM_MODEL"] = model["model"]
            os.environ["BOOKING_LLM_URL"] = model["url"] + "/v1/chat/completions"
        with connect() as conn:
            conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        try:
            os.environ["DATABASE_URL"] = make_conninfo(base_dsn, options=f"-csearch_path={schema},public")
            initialize()
            password = secrets.token_hex(16)
            with connect() as conn:
                conn.execute(
                    "INSERT INTO booking_accounts(username,role,password_hash) VALUES (%s,'renter',%s)",
                    ("chat_qa", hash_password(password)),
                )
                for resource in ("Speaker01", "Conference Camera"):
                    conn.execute("INSERT INTO resources(name,kind) VALUES (%s,'equipment')", (resource,))
                conn.execute(
                    """INSERT INTO bookings (owner, resource_id, starts_at, ends_at, approved)
                       SELECT 'qa_fixture', id, %s, %s, true FROM resources WHERE name = 'Projector 2B'""",
                    ("2026-12-14T11:00:00+07:00", "2026-12-14T12:00:00+07:00"),
                )
            with (
                patch.object(chat, "datetime", FrozenDateTime),
                patch.object(bookings, "datetime", FrozenDateTime),
                patch.object(chat.chat_model, "complete", model_call),
                TestClient(app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000)) as client,
            ):
                login = client.post("/api/auth/login", json={"username": "chat_qa", "password": password})
                if login.status_code != 200:
                    raise RuntimeError(f"Fictional renter setup returned HTTP {login.status_code}.")
                headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
                resources = {row["name"]: row["id"] for row in client.get("/api/resources", headers=headers).json()}
                baseline = client.get("/api/bookings", headers=headers).json()
                for case in suite["cases"]:
                    if case.get("live") and not model:
                        results.append({"id": case["id"], "status": "SKIP", "prompt": case["prompt"],
                                        "reason": "No live model URL supplied."})
                        print(f"{case['id']} SKIP", flush=True)
                        continue
                    model_calls = 0
                    started = perf_counter()
                    response = client.post("/api/chat", headers=headers, json={
                        "language": case["language"], "messages": [{"role": "user", "content": case["prompt"]}],
                    })
                    actual = response.json()
                    unchanged = client.get("/api/bookings", headers=headers).json() == baseline
                    checks = score(case, response.status_code, actual, model_calls, unchanged, resources)
                    if proposal := actual.get("proposal"):
                        proposal.pop("id", None)
                    status = "PASS" if all(checks.values()) else "FAIL"
                    results.append({"id": case["id"], "status": status, "prompt": case["prompt"],
                                    "http_status": response.status_code, "model_calls": model_calls,
                                    "seconds": round(perf_counter() - started, 2), "checks": checks, "actual": actual})
                    print(f"{case['id']} {status}", flush=True)
                checks = mcp_checks(client, headers)
                status = "PASS" if all(checks.values()) else "FAIL"
                results.append({"id": "MCP-RESTORED", "status": status, "prompt": "Check renter MCP connection and tools",
                                "checks": checks})
                print(f"MCP-RESTORED {status}", flush=True)
        finally:
            os.environ["DATABASE_URL"] = base_dsn
            with connect() as conn:
                conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
    return results


def write_report(path, report):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    counts = report["counts"]
    lines = [
        "# Booking Chat evaluation",
        "",
        f"**{counts['PASS']} passed · {counts['FAIL']} failed · {counts['SKIP']} skipped**",
        "",
        f"Bangkok reference time `{report['reference_bangkok']}`",
        "",
        "| Case | Result | Request | Failed checks or skip reason |",
        "| --- | --- | --- | --- |",
    ]
    for case in report["cases"]:
        notes = case.get("reason") or ", ".join(name for name, passed in case.get("checks", {}).items() if not passed)
        lines.append(f"| {case['id']} | {case['status']} | {case['prompt'].replace('|', '&#124;')} | {notes} |")
    path.with_suffix(".md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path, help="Booking repository to evaluate")
    parser.add_argument("--llm-url", help="Local llama-server base URL to enable model-backed cases")
    parser.add_argument("--expected-adapter-sha", help="Require this adapter SHA-256 at scale 1.0")
    parser.add_argument("--output", type=Path, default=HERE / "results.json")
    args = parser.parse_args()
    if args.expected_adapter_sha and not args.llm_url:
        parser.error("--expected-adapter-sha requires --llm-url.")
    repo = args.repo.resolve()
    suite_path = HERE / "cases.json"
    suite = json.loads(suite_path.read_text(encoding="utf-8"))
    model = model_provenance(args.llm_url.rstrip("/"), args.expected_adapter_sha) if args.llm_url else None
    report = {"repository": repository_provenance(repo), "model": model,
              "dataset_sha256": sha256(suite_path), "reference_bangkok": suite["reference_bangkok"]}
    results = evaluate(repo, suite, model)
    report["cases"] = results
    report["counts"] = {status: sum(item["status"] == status for item in results)
                        for status in ("PASS", "FAIL", "SKIP")}
    write_report(args.output, report)
    print(f"Report written to {args.output.resolve()}")
    return int(bool(report["counts"]["FAIL"]))


if __name__ == "__main__":
    raise SystemExit(main())
