import os
from datetime import date, time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Request, Response
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from psycopg import OperationalError
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, PositiveInt, StringConstraints, model_validator

from . import auth, booking_mcp, bookings, chat
from .auth import Account, current_account, current_admin, current_renter

app = FastAPI(title="Room and Equipment Booking", lifespan=booking_mcp.lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv(
        "BOOKING_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
    ).split(","),
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)
app.add_middleware(booking_mcp.BookingMCPMiddleware)

SignedIn = Annotated[auth.AuthenticatedAccount, Depends(current_account)]
Renter = Annotated[str, Depends(current_renter)]
Admin = Annotated[str, Depends(current_admin)]
BookingReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$")]


class CreateBooking(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resource_id: PositiveInt
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    reason: BookingReason


class EditBooking(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resource_id: PositiveInt | None = None
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    reason: BookingReason | None = None

    @model_validator(mode="after")
    def check_changes(self):
        changes = self.model_dump(exclude_unset=True)
        if not changes or any(value is None for value in changes.values()):
            raise ValueError("Provide at least one field to change. Values cannot be null.")
        return self


class Token(Account):
    access_token: str
    token_type: Literal["bearer"]
    email: str | None = None


class Resource(BaseModel):
    id: int
    name: str
    kind: str
    opening_time: time
    closing_time: time
    maintenance: bool


class Interval(BaseModel):
    starts_at: AwareDatetime
    ends_at: AwareDatetime


class Availability(BaseModel):
    resource_id: int
    date: date
    hours: Interval | None
    busy: list[Interval]
    available: list[Interval]


class AdminAvailability(Availability):
    maintenance: bool


BookingStatus = Literal["requested", "expired", "confirmed", "cancelled", "completed", "rejected"]


class Booking(Interval):
    id: int
    resource_id: int
    status: BookingStatus
    approved: bool
    reason: str | None = None
    can_change: bool


class RenterBooking(Booking):
    resource_name: str | None = None


class AdminBooking(Booking):
    owner: str
    resource_name: str
    kind: str
    status: BookingStatus | Literal["returned"]
    can_approve: bool
    can_reject: bool
    returned_at: AwareDatetime | None
    condition: Literal["good", "damaged"] | None
    notes: str | None
    maintenance: bool


class CreateEquipment(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, pattern=r"^[^\x00]+$")


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: list[ChatMessage] = Field(min_length=1, max_length=16)
    language: Literal["th", "en"] = "en"

    @model_validator(mode="after")
    def require_user_message(self):
        if self.messages[-1].role != "user":
            raise ValueError("The final message must come from the user.")
        return self


class ChatConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    proposal_id: UUID


@app.exception_handler(bookings.BookingError)
async def booking_error(_: Request, error: bookings.BookingError):
    return JSONResponse(
        status_code=error.status,
        content={"detail": {"code": error.code, "message": str(error)}},
    )


@app.exception_handler(OperationalError)
async def database_error(_: Request, error: OperationalError):
    return JSONResponse(
        status_code=503,
        content={"detail": {"code": "database_unavailable", "message": "Database is temporarily unavailable."}},
    )


@app.exception_handler(RequestValidationError)
async def request_validation_error(request: Request, error: RequestValidationError):
    route = request.scope.get("route")
    if route is not None and route.path == "/api/auth/register":
        guidance = {
            "employee_id": "Enter up to 32 letters or digits, with optional hyphens between them.",
            "national_id": "Enter the 13 digits exactly as shown on your Thai national ID card. The check digit must match.",
            "phone": "Enter a Thai phone number starting with 0 or +66.",
            "email": "Enter an email address in the format name@example.com.",
            "password": "Use 8 to 256 characters.",
        }
        field_errors = {
            item["loc"][-1]: "This field is required." if item["type"] == "missing" else guidance[item["loc"][-1]]
            for item in error.errors() if item["loc"] and item["loc"][-1] in guidance
        }
        return JSONResponse(status_code=422, content={
            "detail": {"code": "invalid_auth_input", "message": "Check your registration details.", "field_errors": field_errors},
        })
    if route is not None and route.path.startswith("/api/auth/"):
        return JSONResponse(status_code=422, content={
            "detail": {"code": "invalid_auth_input", "message": "Check the required fields and their formats."},
        })
    return await request_validation_exception_handler(request, error)


@app.post("/api/auth/login", response_model=Token, response_model_exclude_none=True)
def login(payload: auth.Login):
    return auth.login_account(payload.username, payload.password.get_secret_value())


@app.post("/api/auth/register", status_code=201, response_model=auth.RegistrationPending)
def register(payload: auth.Registration):
    return auth.register_account(payload)


@app.post("/api/auth/password", status_code=204)
def update_password(payload: auth.PasswordChange, user: SignedIn):
    auth.change_password(user, payload)
    return Response(status_code=204)


@app.post("/api/chat")
def booking_chat(payload: ChatRequest, user: Renter):
    return chat.respond(user, [message.model_dump() for message in payload.messages], payload.language)


@app.post("/api/chat/confirm", response_model=Booking)
def confirm_chat_booking(payload: ChatConfirmation, user: Renter):
    return chat.confirm(user, payload.proposal_id)


@app.get("/api/resources", response_model=list[Resource])
def resources(user: SignedIn):
    return bookings.list_resources()


@app.get("/api/resources/{resource_id}/availability", response_model=Availability)
def availability(resource_id: PositiveInt, date: date, user: SignedIn):
    return bookings.availability(resource_id, date)


@app.get("/api/bookings", response_model=list[RenterBooking], response_model_exclude_unset=True)
def list_bookings(user: Renter):
    return bookings.list_bookings(user)


@app.get("/api/mcp/status", dependencies=[Depends(booking_mcp.require_loopback)])
def mcp_status(user: Renter):
    return booking_mcp.status()


@app.post("/api/bookings", status_code=201, response_model=Booking)
def create_booking(payload: CreateBooking, user: Renter):
    return bookings.save_booking(user, payload.model_dump())


@app.patch("/api/bookings/{booking_id}", response_model=Booking)
def update_booking(booking_id: PositiveInt, payload: EditBooking, user: Renter):
    return bookings.save_booking(user, payload.model_dump(exclude_unset=True), booking_id)


@app.post("/api/bookings/{booking_id}/cancel", response_model=Booking)
def cancel_booking(booking_id: PositiveInt, user: Renter):
    return bookings.cancel_booking(user, booking_id)


@app.get("/api/admin/users", response_model=list[Account])
def admin_users(admin: Admin, q: str = ""):
    return bookings.search_users(q)


@app.get("/api/admin/users/{username}", response_model=auth.AccountDetails)
def admin_user_details(username: str, admin: Admin, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return auth.account_details(username)


@app.delete("/api/admin/users/{username}", status_code=204)
def admin_delete_user(username: str, admin: Admin):
    auth.delete_renter(username)
    return Response(status_code=204)


@app.get("/api/admin/registration-requests", response_model=list[auth.RegistrationRequest])
def registration_requests(admin: Admin):
    return auth.list_registration_requests()


@app.post("/api/admin/registration-requests/{id}/approve", response_model=auth.RegistrationRequest)
def approve_registration(id: PositiveInt, payload: auth.RegistrationApproval, admin: Admin):
    return auth.review_registration(id, "approved", username=payload.username)


@app.post("/api/admin/registration-requests/{id}/reject", response_model=auth.RegistrationRequest)
def reject_registration(id: PositiveInt, admin: Admin):
    return auth.review_registration(id, "rejected")


@app.get("/api/admin/bookings", response_model=list[AdminBooking])
def admin_bookings(admin: Admin, q: str = "", owner: str | None = None, status: Literal["requested"] | None = None):
    """Search by username, resource name, or booking ID. Filter by exact owner or requested status."""
    return bookings.search_bookings(q, owner, status)


@app.post("/api/admin/bookings/{id}/approve", response_model=AdminBooking)
def admin_approve(id: PositiveInt, admin: Admin):
    return bookings.approve_booking(id)


@app.post("/api/admin/bookings/{id}/reject", response_model=AdminBooking)
def admin_reject_booking(id: PositiveInt, admin: Admin):
    return bookings.reject_booking(id)


@app.patch("/api/admin/bookings/{id}", response_model=AdminBooking)
def admin_edit(id: PositiveInt, payload: EditBooking, admin: Admin):
    return bookings.save_booking(None, payload.model_dump(exclude_unset=True), id)


@app.post("/api/admin/bookings/{id}/cancel", response_model=AdminBooking)
def admin_cancel(id: PositiveInt, admin: Admin):
    return bookings.cancel_booking(None, id)


@app.post(
    "/api/admin/resources", status_code=201, response_model=Resource,
    responses={
        401: {"description": "Sign-in required"},
        403: {"description": "Administrator access required"},
        409: {"description": "An inventory name matches after trimming and ignoring case (duplicate_resource)"},
    },
)
def admin_create_resource(payload: CreateEquipment, admin: Admin):
    """Add equipment with weekday booking hours of 09:00 to 18:00 in Bangkok."""
    return bookings.create_equipment(payload.name)


@app.delete("/api/admin/resources/{id}", status_code=204)
def admin_delete_resource(id: PositiveInt, admin: Admin):
    bookings.delete_equipment(id)
    return Response(status_code=204)


@app.get("/api/admin/resources/{id}/availability", response_model=AdminAvailability)
def admin_availability(id: PositiveInt, date: date, admin: Admin):
    return bookings.availability(id, date)
