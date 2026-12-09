# Booking Chat evaluation v2

This suite checks the reported chat regressions through the FastAPI routes. It covers Thai device names, projector variants, newly added equipment, Company Car, the full catalog, Bangkok times, available slots, and the seven-day limit. It also verifies renter authentication and read-only tool discovery for the restored MCP connection.

Each run uses a fictional renter and resources in a temporary PostgreSQL schema. The runner deletes that schema on exit. Booking previews are checked without confirming them. The clock is fixed to the original QA date so the report can be reproduced.

## Run on Windows

Start PostgreSQL and use the repository's Python environment. If the environment lacks `httpx`, install it there for FastAPI's test client.

```powershell
$repo = (Get-Location).Path
$py = Join-Path $repo 'backend\.venv\Scripts\python.exe'
& $py -m pip install httpx==0.28.1
& $py -B -X utf8 .\evaluation-harness\booking-chat-v2\run.py --repo $repo
```

Run this from the repository root. The default database is the prepared local PostgreSQL on port 55432. For another database, set `TEST_DATABASE_URL` in the PowerShell session and use a test role that can create a schema. The app reads database credentials the same way as on startup.

Pass `--llm-url http://127.0.0.1:8081` to include the live model cases. Supply `--expected-adapter-sha` to verify that llama-server has the intended weights loaded at scale 1.0. The runner uses the app's checkout directly, so FastAPI and Vite do not need to be running.

Open `results.md` for the pass/fail table and `results.json` for actual replies, checks, timings, and model and code provenance. The default run skips model-backed cases when no model URL is supplied. A failed case returns exit code 1. Set `--output` to save a comparison run separately.
