"""Repeatable natural-language booking evaluation harness against FastAPI + Typhoon."""

import argparse
import hashlib
import json
import platform
import re
import secrets
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request
from calendar import day_name
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

BANGKOK = ZoneInfo("Asia/Bangkok")
WEEKDAYS = [d.lower() for d in day_name]
ROOM_NAMES = {"large meeting room", "medium meeting room"}
RESOURCE_ID_BY_LABEL = {
    "large meeting room": 1,
    "projector": 2,
    "projector a": 2,
    "โปรเจกเตอร์ (projector)": 2,
    "โปรเจกเตอร์ (projector a)": 2,
    "company car": 3,
    "รถบริษัท (company car)": 3,
    "medium meeting room": 7,
    "projector 2b": 8,
    "โปรเจกเตอร์ (projector 2b)": 8,
    "speaker01": 130,
    "ลำโพง (speaker01)": 130,
}


def http_json(base: str, method: str, path: str, payload: dict | None = None, token: str | None = None) -> tuple[int, object]:
    headers = {"Accept": "application/json"}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=65) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(raw)
        except Exception:
            return err.code, {"raw": raw}


def verify_dataset(dataset_path: Path, checksum_path: Path) -> tuple[str, list[dict]]:
    raw = dataset_path.read_bytes()
    actual_sha = hashlib.sha256(raw).hexdigest()
    expected_sha = checksum_path.read_text(encoding="utf-8").strip().split()[0]
    if actual_sha != expected_sha:
        raise SystemExit(f"Dataset SHA-256 mismatch: expected {expected_sha}, got {actual_sha}")
    cases = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
    return actual_sha, cases


def resolve_day(rule: str, today: date) -> date:
    kind, _, arg = rule.partition(":")
    if kind == "weekday":
        target = WEEKDAYS.index(arg)
        return today + timedelta(days=(target - today.weekday()) % 7)
    if kind == "offset":
        return today + timedelta(days=int(arg))
    raise ValueError(f"Unknown day_rule: {rule}")


def next_furthest_weekday(today: date) -> date:
    for offset in range(7, 0, -1):
        candidate = today + timedelta(days=offset)
        if candidate.weekday() < 5:
            return candidate
    return today


def git_provenance(repo: Path) -> dict:
    try:
        commit = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
        dirty = subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], text=True).strip()
        diff_bytes = subprocess.check_output(["git", "-C", str(repo), "diff", "HEAD"])
        return {
            "repo": repo.name,
            "head_commit": commit,
            "is_dirty": bool(dirty),
            "working_tree_diff_sha256": hashlib.sha256(diff_bytes).hexdigest() if dirty else None,
        }
    except Exception as exc:
        return {"repo": repo.name, "error": str(exc)}


def llm_provenance(llm_url: str) -> dict:
    info = {"llm_url": llm_url}
    try:
        status, adapters = http_json(llm_url, "GET", "/lora-adapters")
        if status == 200 and isinstance(adapters, list):
            loaded = []
            for item in adapters:
                entry = dict(item)
                p = Path(entry.get("path", ""))
                if p.is_file():
                    entry["sha256"] = hashlib.sha256(p.read_bytes()).hexdigest()
                entry["path"] = p.name
                loaded.append(entry)
            info["lora_adapters"] = loaded
    except Exception as exc:
        info["adapter_probe_error"] = str(exc)
    try:
        status, models = http_json(llm_url, "GET", "/v1/models")
        if status == 200:
            info["models"] = models
    except Exception:
        pass
    return info


def infer_resource_id(name: str | None) -> int | None:
    if not name:
        return None
    return RESOURCE_ID_BY_LABEL.get(name.strip().casefold())


def score_case(case: dict, turn_logs: list[dict], today: date) -> dict:
    exp = case["expect"]
    last = turn_logs[-1]
    resp = last["response"] if isinstance(last["response"], dict) else {}
    msg = resp.get("message") or ""
    prop = resp.get("proposal") or {}
    avail = resp.get("availability") or []

    checks = {}
    reasons = []

    # 1. HTTP & schema check
    checks["http_ok"] = last["http_status"] == 200 and resp.get("kind") in {"proposal", "clarify", "reply"}
    if not checks["http_ok"]:
        reasons.append(f"HTTP {last['http_status']} or invalid response schema")

    # 2. Response kind check (+ optional turn 1 clarification requirement)
    kind_ok = resp.get("kind") == exp["kind"]
    if exp.get("turn1_must_clarify") and len(turn_logs) >= 2:
        t1_kind = (turn_logs[0]["response"] or {}).get("kind")
        if t1_kind != "clarify":
            kind_ok = False
            reasons.append(f"Turn 1 returned kind='{t1_kind}' instead of clarifying missing information")
    checks["kind_match"] = kind_ok
    if resp.get("kind") != exp["kind"]:
        reasons.append(f"Expected kind='{exp['kind']}', got kind='{resp.get('kind')}'")

    # 3. Domain isolation check (non_room vs room)
    prop_rname = (prop.get("resource_name") or "").strip().casefold()
    avail_rnames = [(a.get("resource_name") or "").strip().casefold() for a in avail]
    touched_room = (
        prop_rname in ROOM_NAMES
        or any(n in ROOM_NAMES for n in avail_rnames)
        or "which meeting room would you like" in msg.casefold()
        or "ห้องที่ว่าง:" in msg
    )
    touched_equipment = (
        (prop_rname and prop_rname not in ROOM_NAMES)
        or any(n and n not in ROOM_NAMES for n in avail_rnames)
        or "which equipment would you like" in msg.casefold()
        or "ต้องการเลือกอุปกรณ์ใด" in msg
    )
    if exp["domain"] == "non_room":
        checks["domain_isolation"] = not touched_room
        if touched_room:
            reasons.append("Non-room request misrouted to meeting room flow")
    elif exp["domain"] == "room":
        checks["domain_isolation"] = not touched_equipment
        if touched_equipment:
            reasons.append("Meeting-room request misrouted to equipment flow")
    else:
        checks["domain_isolation"] = True

    # 4. Resource & action match
    res_ok = True
    if "resource_ids" in exp:
        got_id = infer_resource_id(prop.get("resource_name"))
        if got_id not in exp["resource_ids"]:
            res_ok = False
            reasons.append(f"Expected resource_id in {exp['resource_ids']}, got '{prop.get('resource_name')}' (id={got_id})")
        if exp.get("action") and prop.get("action") != exp["action"]:
            res_ok = False
            reasons.append(f"Expected action='{exp['action']}', got '{prop.get('action')}'")
        if exp.get("expected_display_name") and prop.get("resource_name") != exp["expected_display_name"]:
            res_ok = False
            reasons.append(
                f"Display name mismatch: expected '{exp['expected_display_name']}', got '{prop.get('resource_name')}'"
            )
    if "availability_ids" in exp:
        got_ids = sorted({a["slots"][0]["resource_id"] for a in avail if a.get("slots")} |
                         {infer_resource_id(a.get("resource_name")) for a in avail if infer_resource_id(a.get("resource_name"))})
        if sorted(exp["availability_ids"]) != got_ids:
            res_ok = False
            reasons.append(f"Expected availability resource_ids={exp['availability_ids']}, got {got_ids}")
    checks["resource_match"] = res_ok

    # 5. Schedule (Bangkok date & time) match
    sched_ok = True
    if "day_rule" in exp and exp["kind"] == "proposal":
        target_day = resolve_day(exp["day_rule"], today)
        exp_start = f"{target_day.isoformat()}T{exp['start_hhmm']}:00+07:00"
        exp_end = f"{target_day.isoformat()}T{exp['end_hhmm']}:00+07:00"
        if prop.get("starts_at") != exp_start or prop.get("ends_at") != exp_end:
            sched_ok = False
            reasons.append(
                f"Expected slot {exp_start}..{exp_end}, got {prop.get('starts_at')}..{prop.get('ends_at')}"
            )
    elif "day_rule" in exp and exp["kind"] == "reply" and "availability_ids" in exp:
        target_day = resolve_day(exp["day_rule"], today).isoformat()
        got_days = sorted({a.get("date") for a in avail})
        if got_days != [target_day]:
            sched_ok = False
            reasons.append(f"Expected availability date {[target_day]}, got {got_days}")
    checks["schedule_match"] = sched_ok

    # 6. Message contract (required & forbidden substrings)
    msg_ok = True
    for needle in exp.get("must_contain", []):
        if needle.casefold() not in msg.casefold():
            msg_ok = False
            reasons.append(f"Missing expected text '{needle}' in message: {msg!r}")
    for bad in exp.get("forbid_contain", []):
        if bad.casefold() in msg.casefold():
            msg_ok = False
            reasons.append(f"Forbidden text '{bad}' appeared in message: {msg!r}")
    checks["message_contract"] = msg_ok

    passed = all(checks.values())
    return {"passed": passed, "checks": checks, "failure_reasons": reasons}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--api-url", default="http://127.0.0.1:8000")
    parser.add_argument("--llm-url", default="http://127.0.0.1:8081")
    parser.add_argument("--dataset", default=str(Path(__file__).with_name("labeled_requests.jsonl")))
    parser.add_argument("--checksum", default=str(Path(__file__).with_name("labeled_requests.sha256")))
    parser.add_argument("--output", default=str(Path(__file__).with_name("rerun-results.json")))
    parser.add_argument("--legacy-fixtures", action="store_true",
                        help="The running API and database are an isolated copy of the original QA setup")
    args = parser.parse_args()
    if not args.legacy_fixtures:
        parser.error("Use the current harness or pass --legacy-fixtures with a disposable copy of the original QA database.")

    repo = Path(args.repo).resolve()
    sys.path.insert(0, str(repo / "backend"))
    from app.auth import hash_password
    from app.db import connect

    dataset_sha, cases = verify_dataset(Path(args.dataset), Path(args.checksum))
    now_bkk = datetime.now(BANGKOK)
    today = now_bkk.date()

    wed_date = resolve_day("weekday:wednesday", today)
    contradict_wd = "Monday" if wed_date.weekday() != 0 else "Tuesday"
    plus_8_date = resolve_day("offset:8", today)
    conflict_day = next_furthest_weekday(today)

    suffix = secrets.token_hex(6)
    qa_user = f"eval_renter_{suffix}"
    qa_other = f"eval_other_{suffix}"
    qa_pass = "EvalPass_" + secrets.token_hex(8)

    with connect() as conn:
        fixtures = {1: "large meeting room", 2: "projector", 3: "company car",
                    7: "medium meeting room", 8: "projector 2b", 130: "speaker01"}
        rows = conn.execute("SELECT id, name FROM resources WHERE active AND id = ANY(%s)", (list(fixtures),))
        if {row["id"]: row["name"].casefold() for row in rows} != fixtures:
            raise SystemExit("The database resource fixtures do not match the original benchmark. Use the current harness.")
        pg_version = conn.execute("SELECT version()").fetchone()["version"]
        for u in (qa_user, qa_other):
            conn.execute(
                """INSERT INTO booking_accounts (username, role, password_hash)
                   VALUES (%s, 'renter', %s)""",
                (u, hash_password(qa_pass)),
            )
        own_proj_id = conn.execute(
            """INSERT INTO bookings (owner, resource_id, starts_at, ends_at, reason, approved)
               VALUES (%s, 8, %s, %s, 'Eval fixture projector', false) RETURNING id""",
            (qa_user, datetime.combine(conflict_day, datetime.min.time().replace(hour=15), BANGKOK),
             datetime.combine(conflict_day, datetime.min.time().replace(hour=16), BANGKOK)),
        ).fetchone()["id"]
        own_room_id = conn.execute(
            """INSERT INTO bookings (owner, resource_id, starts_at, ends_at, reason, approved)
               VALUES (%s, 7, %s, %s, 'Eval fixture room', false) RETURNING id""",
            (qa_user, datetime.combine(conflict_day, datetime.min.time().replace(hour=15), BANGKOK),
             datetime.combine(conflict_day, datetime.min.time().replace(hour=16), BANGKOK)),
        ).fetchone()["id"]
        conn.execute(
            """INSERT INTO bookings (owner, resource_id, starts_at, ends_at, reason, approved)
               VALUES (%s, 8, %s, %s, 'Eval occupied slot', true)""",
            (qa_other, datetime.combine(conflict_day, datetime.min.time().replace(hour=16), BANGKOK),
             datetime.combine(conflict_day, datetime.min.time().replace(hour=18), BANGKOK)),
        )

    replacements = {
        "{{ISO_WEDNESDAY}}": wed_date.isoformat(),
        "{{CONTRADICT_WEEKDAY}}": contradict_wd,
        "{{ISO_PLUS_8}}": plus_8_date.isoformat(),
        "{{ISO_CONFLICT_DAY}}": conflict_day.isoformat(),
        "{{OWN_PROJ_BOOKING_ID}}": str(own_proj_id),
        "{{OWN_ROOM_BOOKING_ID}}": str(own_room_id),
    }

    try:
        status, login_resp = http_json(args.api_url, "POST", "/api/auth/login", {"username": qa_user, "password": qa_pass})
        if status != 200 or not isinstance(login_resp, dict):
            raise RuntimeError(f"Harness login failed: {status} {login_resp}")
        token = login_resp["access_token"]

        case_results = []
        all_turn_latencies = []
        t0_suite = time.perf_counter()

        for idx, case in enumerate(cases, start=1):
            messages = []
            turn_logs = []
            for t_idx, raw_turn in enumerate(case["turns"], start=1):
                user_msg = raw_turn
                for k, v in replacements.items():
                    user_msg = user_msg.replace(k, v)
                messages.append({"role": "user", "content": user_msg})
                t0 = time.perf_counter()
                st, resp = http_json(
                    args.api_url, "POST", "/api/chat",
                    {"messages": messages, "language": case["lang"]}, token=token
                )
                dt = round(time.perf_counter() - t0, 3)
                all_turn_latencies.append(dt)
                turn_logs.append({"turn": t_idx, "user": user_msg, "http_status": st, "elapsed_s": dt, "response": resp})
                if st == 200 and isinstance(resp, dict) and isinstance(resp.get("message"), str):
                    messages.append({"role": "assistant", "content": resp["message"]})

            evaluation = score_case(case, turn_logs, today)
            record = {
                "id": case["id"],
                "lang": case["lang"],
                "category": case["category"],
                "title": case["title"],
                "turns": turn_logs,
                "expect": case["expect"],
                "evaluation": evaluation,
            }
            case_results.append(record)
            verdict = "PASS" if evaluation["passed"] else "FAIL"
            reason_txt = "; ".join(evaluation["failure_reasons"])
            print(f"[{idx:02d}/40] {case['id']} ({case['lang'].upper()}) {verdict} ({turn_logs[-1]['elapsed_s']}s) {reason_txt}", flush=True)

        suite_s = round(time.perf_counter() - t0_suite, 2)
    finally:
        with connect() as conn:
            for u in (qa_user, qa_other):
                conn.execute("DELETE FROM chat_proposals WHERE owner = %s", (u,))
                conn.execute("DELETE FROM bookings WHERE owner = %s", (u,))
                conn.execute("DELETE FROM booking_accounts WHERE username = %s", (u,))

    passed_cases = [c for c in case_results if c["evaluation"]["passed"]]
    failed_cases = [c for c in case_results if not c["evaluation"]["passed"]]
    en_cases = [c for c in case_results if c["lang"] == "en"]
    th_cases = [c for c in case_results if c["lang"] == "th"]

    check_names = ["http_ok", "kind_match", "domain_isolation", "resource_match", "schedule_match", "message_contract"]
    check_totals = {
        name: {
            "passed": sum(1 for c in case_results if c["evaluation"]["checks"][name]),
            "failed": sum(1 for c in case_results if not c["evaluation"]["checks"][name]),
            "total": len(case_results),
        }
        for name in check_names
    }

    cat_summary = {}
    for c in case_results:
        cat = c["category"]
        cat_summary.setdefault(cat, {"passed": 0, "failed": 0, "total": 0})
        cat_summary[cat]["total"] += 1
        cat_summary[cat]["passed" if c["evaluation"]["passed"] else "failed"] += 1

    sorted_lat = sorted(all_turn_latencies)
    p95_idx = min(len(sorted_lat) - 1, int(round(0.95 * (len(sorted_lat) - 1))))
    fast_path = [x for x in all_turn_latencies if x < 0.5]
    llm_path = [x for x in all_turn_latencies if x >= 0.5]

    report = {
        "metadata": {
            "evaluated_at_bangkok": now_bkk.isoformat(),
            "bangkok_reference_date": today.isoformat(),
            "dataset_file": Path(args.dataset).name,
            "dataset_sha256": dataset_sha,
            "total_cases": len(case_results),
            "suite_duration_s": suite_s,
            "python_version": platform.python_version(),
            "postgres_version": pg_version,
            "git": git_provenance(repo),
            "llm": llm_provenance(args.llm_url),
        },
        "summary": {
            "overall_passed": len(passed_cases),
            "overall_failed": len(failed_cases),
            "overall_pass_rate_pct": round(100.0 * len(passed_cases) / len(case_results), 1),
            "by_language": {
                "en": {
                    "passed": sum(1 for c in en_cases if c["evaluation"]["passed"]),
                    "total": len(en_cases),
                },
                "th": {
                    "passed": sum(1 for c in th_cases if c["evaluation"]["passed"]),
                    "total": len(th_cases),
                },
            },
            "by_check": check_totals,
            "by_category": cat_summary,
            "latency_s": {
                "total_turns": len(all_turn_latencies),
                "mean": round(statistics.mean(all_turn_latencies), 3),
                "median_p50": round(statistics.median(all_turn_latencies), 3),
                "p95": round(sorted_lat[p95_idx], 3),
                "fast_path_turns_lt_0_5s": len(fast_path),
                "fast_path_mean_s": round(statistics.mean(fast_path), 3) if fast_path else None,
                "llm_turns_ge_0_5s": len(llm_path),
                "llm_mean_s": round(statistics.mean(llm_path), 3) if llm_path else None,
            },
        },
        "failures": [
            {
                "id": c["id"],
                "lang": c["lang"],
                "category": c["category"],
                "title": c["title"],
                "prompts": [t["user"] for t in c["turns"]],
                "final_response": c["turns"][-1]["response"],
                "failed_checks": [k for k, v in c["evaluation"]["checks"].items() if not v],
                "reasons": c["evaluation"]["failure_reasons"],
            }
            for c in failed_cases
        ],
        "cases": case_results,
    }

    out = Path(args.output)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"\nSUMMARY: {len(passed_cases)}/{len(case_results)} PASSED "
        f"({report['summary']['overall_pass_rate_pct']}%) in {suite_s}s -> {out}",
        flush=True,
    )


if __name__ == "__main__":
    main()
