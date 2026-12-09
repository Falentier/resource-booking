# Booking Chat evaluation and harness

Start with the [current evaluation](booking-chat-v2/README.md). It runs against an isolated PostgreSQL schema and can exercise Typhoon with the deployed LoRA adapter.

| Evaluation | Coverage | Results |
| --- | --- | --- |
| [Booking Chat v2](booking-chat-v2/README.md) | Reported chat regressions, live room and equipment bookings, MCP | [Pass/fail table](booking-chat-v2/results.md) · [Detailed results](booking-chat-v2/results.json) |
| [Historical 40-case benchmark](legacy-40-case/README.md) | Thai and English prompts evaluated on the original QA database | [Recorded results](legacy-40-case/evaluation_results.json) |
