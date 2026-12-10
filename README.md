# Room and Equipment Booking

A React and TypeScript app for booking meeting rooms and equipment. FastAPI handles sign-in, availability, and booking changes. PostgreSQL stores reservations and prevents overlapping bookings on the same resource.

Renters can submit a request through the form or through Thai and English booking chat. An administrator approves the request to reserve the slot. The form and chat share the same booking rules.

## Design decisions, assumptions, and trade-offs

**Assumptions.** The demo runs locally on Windows for one organization with renter and admin roles. The organization has an admin who reviews requests. Booking dates and operating hours use Asia/Bangkok time. The booking interface uses weekday, one-hour slots and shows up to seven days ahead. [Booking rules](backend/app/bookings.py) · [Booking schedule](frontend/src/utils/bookingSchedule.ts)

- **Approval controls reservations.** Pending requests leave the slot open so renters can submit competing requests. PostgreSQL enforces the no-overlap rule when an admin approves one, including concurrent approval attempts. This adds PostgreSQL setup and means availability can change while a request is pending. [Booking service](backend/app/bookings.py) · [Database constraint](backend/app/schema.sql)
- **The form and chat share the booking rules.** Chat can prepare a draft from Thai or English text. FastAPI validates tool arguments and checks the booking rules, and the renter reviews the draft before submitting it for admin approval. The extra review step gives renters a chance to catch a misread date, time, or device. The form works without a model server. [Chat service](backend/app/chat.py)
- **The LoRA adapter ships separately.** The repository carries the trained adapter, and the base Typhoon weights are downloaded during optional chat setup. This keeps the clone small and lets the adapter be updated independently. Chat setup requires the model download and a local inference process. [Windows launcher](runtime/Start-Booking.ps1)

**Intentional simplifications.** The demo covers individual booking requests and in-app review. Recurring bookings, email notifications, and production hosting are outside its scope so setup and testing can focus on the approval workflow. MCP runs on localhost and exposes read-only tools so booking changes still go through the app's review flow. [MCP service](backend/app/booking_mcp.py)

## Run locally on Windows

### 1. Install both sets of dependencies

Open PowerShell **in the cloned repository root**, where you can see `requirements.txt`, `frontend/`, and `runtime/`. Install Python 3.12, Node.js 22 or newer with npm, and PostgreSQL with `btree_gist` available. The versions used to verify the app were Python 3.12.1, Node.js 24.19.0, npm 11.17.0, and PostgreSQL 19.0.

```powershell
python -m venv .\backend\.venv
& .\backend\.venv\Scripts\python.exe -m pip install -r .\requirements.txt
npm.cmd ci --prefix .\frontend
```

The Python command installs FastAPI and MCP into the environment the launcher uses. The npm command installs React and Vite from the lockfile. Both are required after cloning. If you see **Frontend dependencies are missing**, run the npm command above from the repository root. npm 11.17.0 may warn about the esbuild install script. On the tested Windows x64 setup, the install and build succeeded despite that warning. [Python dependencies](requirements.txt) · [Frontend dependencies](frontend/package.json) · [Frontend lockfile](frontend/package-lock.json)

### 2. Connect to PostgreSQL

**Use the existing project database on port 55432 if it is already set up.** The backend defaults to database `room_booking` and user `booking_app`. It can read the database password from `%LOCALAPPDATA%\RoomBookingPostgres\pgpass.conf`. Skip the fresh-server SQL and port 5432 example below. If you already set those example values in this PowerShell window, clear them so the backend uses its local defaults:

```powershell
Remove-Item Env:DATABASE_URL, Env:PGPASSWORD, Env:PGPASSFILE -ErrorAction SilentlyContinue
```

The PostgreSQL `booking_app` password connects the backend to the database. The `Admin2` password is for signing in to the website and is prompted for only when you create that account.

**Set up a fresh database only on a new installation.** Start your PostgreSQL server first. Open `psql.exe` as a PostgreSQL administrator, or open the SQL Shell installed with PostgreSQL. Run:

```sql
CREATE ROLE booking_app LOGIN;
\password booking_app
CREATE DATABASE room_booking OWNER booking_app;
\connect room_booking
CREATE EXTENSION IF NOT EXISTS btree_gist;
```

Enter a database password at the `\password` prompt. In the PowerShell terminal you’ll use for the backend, set the connection details. The example uses PostgreSQL’s standard port **5432**. Use your server’s actual port and provide its password through a PostgreSQL password file or the credential prompt below.

```powershell
$env:DATABASE_URL = 'host=127.0.0.1 port=5432 dbname=room_booking user=booking_app'
$dbPassword = Read-Host 'Enter the PostgreSQL booking_app password' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('booking_app', $dbPassword).Password
Remove-Variable dbPassword
```

### 3. Start the web app

**For a fresh clone, use the manual startup below.** It runs the booking form, admin workspace, and local MCP without setting up a language model. If ports **8000** or **5173** are already in use, see [Stop or switch checkouts](#stop-or-switch-checkouts).

In the PowerShell terminal that has your database configuration, start the backend. On a fresh database, run the setup command once to create **Admin2** and choose its password. If an admin account is already available, skip that command.

```powershell
cd backend
& .\.venv\Scripts\python.exe -m app.create_admin
& .\.venv\Scripts\python.exe -m app
```

Keep that terminal open. In a second PowerShell terminal at the repository root, start the frontend:

```powershell
npm.cmd run dev --prefix .\frontend -- --port 5173 --strictPort
```

Open [the booking app](http://127.0.0.1:5173) and sign in with your admin username and password. To try the renter flow, sign out, select **Create an account**, then sign back in as admin and approve that renter in **Registration requests**. [Interactive API docs](http://127.0.0.1:8000/docs)

**Using a prepared database with an existing admin?** On the machine that provisioned it, the operator can check `%LOCALAPPDATA%\RoomBookingPostgres\admin-demo-accounts.json` if it exists. It contains local demo credentials and is outside the clone. If you have local database setup access and need your own admin, run this from `backend/` and choose a password:

```powershell
& .\.venv\Scripts\python.exe -m app.create_admin --username ReviewAdmin
```

The command checks whether the name is taken before prompting. To change your own password, sign in and open **Profile**.

#### Password prompts and database errors

**Password input is invisible.** At `New password for Admin2:` and `Confirm password:`, PowerShell displays no letters, dots, or asterisks. Type the password and press Enter at each prompt. PostgreSQL's `\password` prompt in SQL Shell also hides what you type.

If setup or startup reports `password authentication failed for user "booking_app"`, PostgreSQL rejected the database login. Use the fix for your setup:

- **Existing project database on port 55432.** Clear stale connection settings in the same PowerShell terminal with `Remove-Item Env:DATABASE_URL, Env:PGPASSWORD, Env:PGPASSFILE -ErrorAction SilentlyContinue`. Then retry the command that failed.
- **Fresh PostgreSQL installation.** Check the port in `DATABASE_URL` and enter the database password you set with `\password booking_app` at the PostgreSQL credential prompt in step 2. Then retry backend setup.

### Optional: enable Booking Chat

Download the **Windows x64 (Vulkan)** archive from [llama.cpp b12969](https://github.com/ggml-org/llama.cpp/releases/tag/b12969) and extract it to `%LOCALAPPDATA%\RoomBookingLLM\b12969-vulkan`. Save the [official Typhoon 2.5 Qwen3 4B Q4_K_M weights](https://huggingface.co/typhoon-ai/typhoon2.5-qwen3-4b-gguf/blob/main/typhoon2.5-qwen3-4b-q4_k_m.gguf) as `%LOCALAPPDATA%\RoomBookingLLM\typhoon2.5-qwen3-4b-q4_k_m.gguf`. The [tool template](runtime/booking-tool-chat.jinja) and the LoRA adapter are included in the clone.

From the repository root in a separate PowerShell terminal, start llama.cpp:

```powershell
$modelDir = Join-Path $env:LOCALAPPDATA 'RoomBookingLLM'
$server = Join-Path $modelDir 'b12969-vulkan\llama-server.exe'
$model = Join-Path $modelDir 'typhoon2.5-qwen3-4b-q4_k_m.gguf'
$template = (Resolve-Path .\runtime\booking-tool-chat.jinja).Path
$adapter = (Resolve-Path .\model-fine-tuning\device-variants\adapter-r8\adapter-f16.gguf).Path
& $server --model $model --jinja --chat-template-file $template --lora $adapter --host 127.0.0.1 --port 8081 --alias typhoon-ai/typhoon2.5-qwen3-4b --ctx-size 8192 --parallel 1 --gpu-layers 99
```

Set both values in the **backend terminal** before starting or restarting FastAPI:

```powershell
$env:BOOKING_LLM_URL = 'http://127.0.0.1:8081/v1/chat/completions'
$env:BOOKING_LLM_MODEL = 'typhoon-ai/typhoon2.5-qwen3-4b'
```

For another OpenAI-compatible server, use its full chat completions URL, including the path, and the exact model ID it serves. Set `BOOKING_LLM_API_KEY` privately in the backend terminal if the server requires it.

### Optional: use the Windows launcher

Use the launcher on a **prepared Windows machine** with Python and Node dependencies installed, PostgreSQL 19 in the configured Windows path, the project database on port **55432** with its local password file, and the two downloaded chat assets above. The launcher uses the dedicated project database. On a custom PostgreSQL installation, use the manual setup.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\runtime\Start-Booking.ps1
```

Service logs are stored in `.booking-runtime/` inside the checkout. [Windows launcher](runtime/Start-Booking.ps1)

### Stop or switch checkouts

From the checkout that started the hidden services, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\runtime\Stop-Booking.ps1
```

This stops the FastAPI, Vite, and Typhoon processes recorded for that checkout. PostgreSQL continues running. The launcher refuses to reuse ports **8000**, **5173**, or **8081** if the listening process belongs to another checkout or was started outside the current launcher.

Stop manually started services with **Ctrl+C** in their terminals. For a hidden service started by an older launcher, use the PID from the port conflict message to identify it before stopping it:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8000,5173,8081 |
    Select-Object LocalPort, OwningProcess
Get-CimInstance Win32_Process -Filter 'ProcessId=REPLACE_WITH_PID' |
    Select-Object ProcessId, CommandLine
```

Replace `REPLACE_WITH_PID` with the number from the first command. Only after confirming it is the old booking service, use `Stop-Process -Id <PID>` with that number.

## Workflows

See the [architecture diagram](architecture/README.md) for the frontend, backend, chat, and MCP component relationships.

### Web booking

**Sign in → Choose a resource and time → Review and send → Admin approves or rejects → Track in My Bookings**

The React app sends requests through Vite's `/api` proxy in local development. FastAPI checks the caller's role and validates the request. PostgreSQL enforces the no-overlap rule when an admin approves a booking, so two renters can submit overlapping requests but only one can reserve the slot. [Booking rules](backend/app/bookings.py) · [Database schema](backend/app/schema.sql)

### Booking chatbot

**Send message → Redact and call Typhoon → Validate typed tools → Return checked options or a draft → Renter confirms**

The browser calls FastAPI. The backend redacts recognized sensitive data before calling Typhoon, validates typed tool arguments, and looks up availability or prepares a draft. The renter clicks to confirm a proposed action. A new booking then enters the same admin approval queue as a form request. A model failure leaves the form available. [Chat workflow](backend/app/chat.py) · [Model transport](backend/app/chat_model.py)

## Use the app

1. **Sign in** with a provisioned Admin account or approved renter account. Admin can search users and bookings, approve or reject requests, edit or cancel on behalf of a renter, check availability, and manage equipment.
2. **Book a resource.** Choose a listed room or equipment item, including equipment added by Admin. The date picker shows today and the next seven calendar days in Bangkok, with weekends disabled.
3. **Review and send a request.** Select an available one-hour slot or adjacent hours and enter a booking reason of up to 500 characters. Choose **Review request** to check the resource, date, time, and reason before sending. The request does not hold the slot.
4. **Approve and track.** Admin opens **Booking Requests** to approve a request and reserve the slot. **My Bookings** shows the current step on the Requested → Confirmed timeline. Changing a confirmed booking's time or resource releases its old slot and sends the change for approval.
5. **Cancel a booking.** From **My Bookings**, choose **Cancel**, then **Confirm cancellation**. The row stays in your history with a **Cancelled** status.

Edit and cancel controls are available for your own changeable upcoming bookings. A reason-only edit preserves the current approval state. An unapproved request expires at its start time. Declined and cancelled requests remain in history, and confirmed bookings become Completed when they end. Reloading the page clears the current sign-in.

## Connect an MCP client

Install the updated backend requirements and start FastAPI. If an older FastAPI instance is already running, restart it to load the MCP route. Sign in as a renter and open **MCP Connection**. Use the displayed endpoint, `http://127.0.0.1:8000/mcp`, and select **Streamable HTTP** in an MCP client running on the same computer.

Set the `Authorization` request header to `Bearer <renter-session-token>`. Obtain the token from the `access_token` field returned by `POST http://127.0.0.1:8000/api/auth/login` with `Content-Type: application/json` and a body such as `{"username":"your-renter","password":"your-password"}`. Keep the token in the client's private configuration. Tokens expire after eight hours and also become invalid on API restart unless you set and retain the same private `BOOKING_SESSION_SECRET`. The connection page copies only the endpoint.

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
npm.cmd --prefix .\frontend run build
```

The [evaluation harness](evaluation-harness/README.md) includes the current Booking Chat pass/fail report and the historical benchmark.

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

For the model download and startup commands, see [Enable Booking Chat](#optional-enable-booking-chat).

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
- The Windows launcher loads the [device-variants LoRA adapter](model-fine-tuning/device-variants/adapter-r8/adapter-f16.gguf), which continues training from the Thai lexicon checkpoint.
