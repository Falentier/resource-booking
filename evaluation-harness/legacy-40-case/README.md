# Historical 40-case benchmark

This folder preserves the original Thai and English dataset, checksum, runner, and results. The saved run passed 33 of 40 cases. Use the [current harness](../booking-chat-v2/README.md) for a new checkout.

The historical runner requires a disposable copy of the original QA database, including the recorded resource IDs, and a running API connected to that database. It adds temporary accounts and booking fixtures. Run it from the repository root only against that QA setup.

```powershell
& .\backend\.venv\Scripts\python.exe -B -X utf8 .\evaluation-harness\legacy-40-case\run_harness.py --legacy-fixtures --output .\evaluation-harness\legacy-40-case\rerun-results.json
```
