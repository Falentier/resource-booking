# Room and Equipment Booking

A React and TypeScript app for booking meeting rooms and equipment. FastAPI handles sign-in, availability, and booking changes. PostgreSQL stores reservations and prevents overlapping bookings on the same resource.

Renters can submit a request through the form or through Thai and English booking chat. An administrator approves the request to reserve the slot. The form and chat share the same booking rules.

## Workflows

### Web booking

**Sign in → Choose a resource and time → Review and send → Admin approves or rejects → Track in My Bookings**

The React app sends requests through Vite's `/api` proxy in local development. FastAPI checks the caller's role and validates the request. PostgreSQL enforces the no-overlap rule when an admin approves a booking, so two renters can submit overlapping requests but only one can reserve the slot. [Booking rules](backend/app/bookings.py) · [Database schema](backend/app/schema.sql)

### Booking chatbot

**Send message → Redact and call Typhoon → Validate typed tools → Return checked options or a draft → Renter confirms**

The browser calls FastAPI. The backend redacts recognized sensitive data before calling Typhoon, validates typed tool arguments, and looks up availability or prepares a draft. The renter clicks to confirm a proposed action. A new booking then enters the same admin approval queue as a form request. A model failure leaves the form available. [Chat workflow](backend/app/chat.py) · [Model transport](backend/app/chat_model.py)

## Run locally

On the configured Windows machine, start PostgreSQL, Typhoon, FastAPI, and Vite from the project root with one command:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Start-Booking.ps1
```

The launcher checks each service before starting the next and keeps the processes running in the background. It expects the configured PostgreSQL instance, installed project dependencies, local llama.cpp executable, base model, and tool template. It also verifies the bundled Thai-lexicon LoRA adapter before starting the app. Open [127.0.0.1:5173](http://127.0.0.1:5173). Service logs are under `%LOCALAPPDATA%\RoomBookingLLM`. [Windows launcher](Start-Booking.ps1)

For first-time setup, follow the steps below to run the form and admin workspace independently of the model server. The verified local versions and installation files are below.

| Part | Version and install file |
| --- | --- |
| Backend and MCP | Python 3.12.1, FastAPI 0.115.12, MCP SDK 1.30.0 and pinned Python dependencies in the root [requirements.txt](requirements.txt). |
| Frontend | Node.js 24.19.0 and npm 11.17.0. Run `npm ci` to install the exact versions in [package-lock.json](frontend/package-lock.json). |
| Database | PostgreSQL 19.0 with the `btree_gist` extension. Install PostgreSQL separately. |
| Booking chat | llama.cpp b12969 (Vulkan) and Typhoon 2.5 Qwen3 4B Q4_K_M with the pinned Thai lexicon LoRA adapter. The [Windows launcher](Start-Booking.ps1) checks the local files. |

### 1. Start PostgreSQL

The project's local PostgreSQL instance uses `127.0.0.1:55432` and the database `room_booking`. If it is already running, continue to step 2. To start the existing instance on this machine, run:

```powershell
& 'C:\Program Files\PostgreSQL\19\bin\pg_ctl.exe' start -D "$env:LOCALAPPDATA\RoomBookingPostgres\data" -l "$env:LOCALAPPDATA\RoomBookingPostgres\postgres.log" -w
```

On a different machine, create a PostgreSQL database and an owner login, then set `DATABASE_URL` in the backend terminal before step 2. The owner needs permission to install `btree_gist`, or an administrator can install it first. Set `PGPASSFILE` to use a PostgreSQL password file. If unset, the app looks for `%LOCALAPPDATA%\RoomBookingPostgres\pgpass.conf`. [Database configuration](backend/app/db.py)

### 2. Start FastAPI

From the project root in the first terminal:

```powershell
cd backend
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r ..\requirements.txt
& .\.venv\Scripts\python.exe -m app
```

The API initializes the database schema and demo resources on startup. Keep the terminal running. The interactive API docs are at [127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

For a fresh local database, open a second PowerShell terminal in `backend/` and create the **Admin2** account with one command:

```powershell
& .\.venv\Scripts\python.exe -m app.create_admin
```

Choose and confirm a password at the prompts, then sign in as **Admin2** to approve renter registrations. If you set `DATABASE_URL` for FastAPI, use the same value in this terminal. An existing `Admin2` account keeps its current password and role.

The one-command launcher assumes the database, model, tool template, and local dependencies have already been provisioned.

### 3. Start React

Open a second terminal from the project root:

```powershell
cd frontend
npm ci
npm run dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). The development server forwards `/api` requests to FastAPI.

## Use the app

1. **Sign in** with a provisioned Admin account or approved renter account. Admin can search users and bookings, approve or reject requests, edit or cancel on behalf of a renter, check availability, and manage equipment.
2. **Book a resource.** Choose a listed room or equipment item, including equipment added by Admin. The date picker shows today and the next seven calendar days in Bangkok, with weekends disabled.
3. **Review and send a request.** Select an available one-hour slot or adjacent hours and enter a booking reason of up to 500 characters. Choose **Review request** to check the resource, date, time, and reason before sending. The request does not hold the slot.
4. **Approve and track.** Admin opens **Booking Requests** to approve a request and reserve the slot. **My Bookings** shows the current step on the Requested → Confirmed timeline. Changing a confirmed booking's time or resource releases its old slot and sends the change for approval.
5. **Cancel a booking.** From **My Bookings**, choose **Cancel**, then **Confirm cancellation**. The row stays in your history with a **Cancelled** status.

Edit and cancel controls are available for your own changeable upcoming bookings. A reason-only edit preserves the current approval state. An unapproved request expires at its start time. Declined and cancelled requests remain in history, and confirmed bookings become Completed when they end. Reloading the page clears the current sign-in.

## Connect an MCP client

Install the updated backend requirements and start FastAPI. If an older FastAPI instance is already running, restart it to load the MCP route. Sign in as a renter and open **MCP Connection**. Use the displayed endpoint, `http://127.0.0.1:8000/mcp`, and select **Streamable HTTP** in an MCP client running on the same computer.

Set the `Authorization` request header to `Bearer <renter-session-token>`. Obtain the token from the `access_token` field returned by `POST http://127.0.0.1:8000/api/auth/login` with the renter's username and password. Keep the token in the client's private configuration. The connection page copies the endpoint and leaves the token private.

Use **List Tools** to check the connection. The endpoint offers three read-only tools.

| Tool | What it returns |
| --- | --- |
| `list_resources` | Active rooms and equipment |
| `get_availability` | Busy and available intervals for a resource and a Bangkok calendar date in `YYYY-MM-DD` format |
| `list_my_bookings` | The authenticated renter's booking history |

For booking changes, use the form or chat. New bookings still go through admin approval. Typhoon is optional for MCP, which uses the same booking services and PostgreSQL data as the form.

The local MCP integration passed ten simulated QA scenarios covering discovery, authentication, read-only tools, owner isolation, and the browser connection page. [MCP service](backend/app/booking_mcp.py)

## Build the frontend

From the project root:

```powershell
npm --prefix frontend run build
```

The local archive contains the backend regression suite. It uses temporary PostgreSQL schemas, and its standard chat tests simulate model responses.

## Account access

Admins can look up an account with `GET /api/admin/users/{username}`. The response includes the username and role. An approved registration supplies the email, employee ID, normalized phone number, and last four digits of the national ID. Unavailable fields are returned as `null`. The admin user list returns only usernames and roles. Registration details are kept outside the booking chatbot's tools.

New renters can select **Create an account** on the sign-in screen. Enter your employee ID, Thai national ID, phone number, email, and account password. The form shows accepted formats and displays each validation error under its field. An administrator assigns a username when approving the request under **Registration requests**. After approval, sign in with your email address or assigned username. Open **Profile** to see the username or change your password. [Account screens in Figma](https://www.figma.com/design/tpsoSulCFwePlxkWihKe3Q/Resource-Booking?node-id=67-18)

## Booking chat

Open **Booking chat** in the renter workspace. Try “จองห้องประชุมใหญ่วันจันทร์บ่ายสองถึงสี่” or “Is the large meeting room free on Monday afternoon?” The chat uses Bangkok time. It asks for missing details and shows a draft before creating, changing, or cancelling a booking. The existing form is available from the chat.

For Thai and English messages, the model supplies typed tool arguments and FastAPI checks the resource, Bangkok date, and time against the current catalog and booking rules. A model tool can ask for the exact equipment variant or a missing end time and carry that information across turns.

The chat accepts dates from today through seven days ahead in Bangkok. Ask for meeting room availability on a named day to see one-hour slots grouped by room. Selecting a slot opens the booking form with that room, date, and time already selected.

When a room tool receives a bare weekday, FastAPI uses the first matching Bangkok date, including today. Explicit dates are checked against the seven-day chat window. The form offers eight dates and disables weekends. Direct REST booking requests can target later dates subject to the normal future-time, business-hour, ownership and overlap checks.

Press Enter to send a chat message and Shift+Enter to add a line. Each availability option carries a room name, date and one-hour slots with resource ID and offset-aware timestamps. Choosing a slot fills the form. Sending a request in either the form or chat creates a Requested booking for admin review.

The launcher starts llama.cpp from `%LOCALAPPDATA%\RoomBookingLLM\b12969-vulkan\llama-server.exe`. It loads local Typhoon 2.5 4B weights (`typhoon2.5-qwen3-4b-q4_k_m.gguf`) and the tool template (`booking-tool-chat.jinja`) from `%LOCALAPPDATA%\RoomBookingLLM` with `--jinja --chat-template-file`. FastAPI calls `http://127.0.0.1:8081/v1/chat/completions`. Local operation needs no Composio key.

For an authenticated model endpoint, set `BOOKING_LLM_API_KEY` in the backend terminal. The browser only talks to FastAPI. A model timeout, invalid reply, or provider failure leaves the booking form usable.

### Model guardrails and body logs

Before sending a request to Typhoon, FastAPI masks common Thai national ID, phone, email, and credential patterns in conversation and tool data. The checks recognize Thai digits, several Unicode separators, and common token formats. They can miss names, addresses, unrecognized secrets, encoded or split identifiers, and identifying details inferred from context. They can also mask ordinary text that resembles an identifier. Avoid putting personal information or credentials in chat.

The model treats conversation history, resource names, and tool results as untrusted data. FastAPI enforces the booking tool allowlist, argument schemas, and renter ownership. Chat tools expose the resource catalog, availability, and the signed-in renter's bookings. Admin account and profile data have no chat tool. A model reply can still misunderstand a request or echo an injected instruction. Only the separate authenticated confirmation endpoint can turn a draft into a booking request for administrator review.

Body logging is off by default. Set `BOOKING_LLM_LOG_BODY=1` before running the backend to log the exact sanitized UTF-8 request body given to the HTTP transport and the exact UTF-8 response body it reads, including whitespace and provider error bodies. A request log records the attempted send even if the connection fails. HTTP headers are excluded. Response bodies are omitted when the configured transport key or a credential pattern is detected, or when the body cannot be inspected safely. Other bodies can still contain sensitive text. Use synthetic data, restrict access to the terminal and launcher log files, and remove diagnostic logs when they are no longer needed. [Model transport and logging](backend/app/chat_model.py)

### Follow one booking through the code

1. In `frontend/src/pages/renter/BookingChatPage.tsx`, follow the message to `api.chat()`. The browser sends the recent conversation and the response language to `POST /api/chat`.
2. In `backend/app/main.py`, follow `booking_chat()` to `chat.respond()`. Look for the loop that sends tool definitions to `chat_model.complete()`, checks the tool arguments, and reads availability or creates a draft.
3. Click the confirmation button and follow `POST /api/chat/confirm` to `chat.confirm()`. It locks the owner's draft, checks whether the original booking changed, and commits the booking and confirmation result together in PostgreSQL.

### Evaluate the running model

The local archive contains opt-in checks for Thai and English date interpretation, missing end times, and ambiguous projector names. These checks use an isolated database schema and the configured model endpoint.

The model can guess a missing end time or select the wrong projector. Check the proposed details before submitting. Stale edits require a fresh draft. If an overlapping booking has already been approved, the submission can fail with slot_conflict. Pending requests can overlap until an administrator approves one. Confirming a successful proposal again returns its stored result.

The local archive contains the fine-tuning fixtures, scripts, and historical evaluation results.

## Project layout

- Local credentials, planning notes, diagrams, and detailed reports are stored in the ignored `data_not_sent/` archive on the prepared machine.
- Figma prototypes are available for [booking](https://www.figma.com/proto/tpsoSulCFwePlxkWihKe3Q/Resource-Booking-Prototype?page-id=0%3A1&node-id=2-2) and [administration](https://www.figma.com/proto/tpsoSulCFwePlxkWihKe3Q/Admin-Review?page-id=51%3A2&node-id=51-3).
- [Renter pages](frontend/src/pages/renter/), [admin pages](frontend/src/pages/admin/), and [account pages](frontend/src/pages/account/) contain the React screens.
- [Backend routes](backend/app/main.py) and [database schema](backend/app/schema.sql) define the service.
- [Active Thai lexicon adapter](model-fine-tuning/thai-lexicon/adapter-r8/adapter-f16.gguf) is the GGUF file loaded by the Windows launcher.
