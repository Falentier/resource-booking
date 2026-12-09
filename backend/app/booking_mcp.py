from contextlib import asynccontextmanager
from datetime import date as Date
from ipaddress import ip_address
from typing import Any

from fastapi import HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from psycopg import OperationalError
from pydantic import PositiveInt
from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Receive, Scope, Send

from . import auth, bookings

PATH = "/mcp"
ENDPOINT = f"http://127.0.0.1:8000{PATH}"
READ_ONLY = ToolAnnotations(readOnlyHint=True, openWorldHint=False)


async def list_resources() -> list[dict[str, Any]]:
    """List active rooms and equipment, including their booking hours."""
    return jsonable_encoder(await run_in_threadpool(bookings.list_resources))


async def get_availability(resource_id: PositiveInt, date: Date) -> dict[str, Any]:
    """Look up the busy and available intervals for a resource on a Bangkok calendar date."""
    return jsonable_encoder(await run_in_threadpool(bookings.availability, resource_id, date))


async def list_my_bookings(ctx: Context) -> list[dict[str, Any]]:
    """List bookings belonging to the signed-in renter."""
    owner = ctx.request_context.request.state.booking_mcp_renter
    return jsonable_encoder(await run_in_threadpool(bookings.list_bookings, owner))


TOOLS = (list_resources, get_availability, list_my_bookings)


def status():
    return {
        "transport": "streamable-http",
        "endpoint": ENDPOINT,
        "tools": [tool.__name__ for tool in TOOLS],
    }


@asynccontextmanager
async def lifespan(app):
    # The SDK session manager is single-use. Build a fresh transport per lifespan.
    server = FastMCP(
        "Room and Equipment Booking",
        streamable_http_path=PATH,
        stateless_http=True,
        json_response=True,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["127.0.0.1:8000", "localhost:8000", "[::1]:8000"],
            allowed_origins=[ENDPOINT.removesuffix(PATH), "http://localhost:8000", "http://[::1]:8000"],
        ),
    )
    for tool in TOOLS:
        server.add_tool(tool, annotations=READ_ONLY)
    app.state.booking_mcp = server.streamable_http_app()
    async with server.session_manager.run():
        yield


def require_loopback(request: Request) -> None:
    if request.client is not None:
        try:
            if ip_address(request.client.host).is_loopback:
                return
        except ValueError:
            pass
    raise HTTPException(403, "Local access required")


class BookingMCPMiddleware:
    """Authenticate every transport request before handing it to the MCP SDK."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] not in (PATH, PATH + "/"):
            await self.app(scope, receive, send)
            return

        request = Request(scope)
        try:
            require_loopback(request)
            credentials = await auth.bearer(request)
            account = await run_in_threadpool(auth.current_account, credentials)
            request.state.booking_mcp_renter = auth.current_renter(account)
        except HTTPException as error:
            response = JSONResponse(
                {"detail": error.detail}, status_code=error.status_code, headers=error.headers
            )
            await response(scope, receive, send)
            return
        except OperationalError:
            response = JSONResponse({"detail": "Database is temporarily unavailable."}, status_code=503)
            await response(scope, receive, send)
            return

        await request.app.state.booking_mcp(scope, receive, send)
