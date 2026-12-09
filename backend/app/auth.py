import hashlib
import hmac
import os
import re
import secrets
from datetime import datetime
from typing import Annotated, Literal

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from itsdangerous import BadData, URLSafeTimedSerializer
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from .db import connect


class Account(BaseModel):
    username: str
    role: Literal["admin", "renter"]


class AccountDetails(Account):
    email: str | None
    employee_id: str | None
    phone: str | None
    national_id_last4: str | None


def account_details(username: str) -> AccountDetails:
    with connect() as conn:
        row = conn.execute(
            """SELECT a.username, a.role, r.email, r.employee_id, r.phone, r.national_id_last4
               FROM booking_accounts a
               LEFT JOIN booking_registration_requests r ON r.username = a.username AND r.status = 'approved'
               WHERE a.username = %s AND a.deleted_at IS NULL""",
            (username,),
        ).fetchone()
    if row is None:
        raise HTTPException(404, "Account not found.")
    return AccountDetails(**row)


def delete_renter(username: str) -> None:
    with connect() as conn:
        account = conn.execute(
            "SELECT role, deleted_at FROM booking_accounts WHERE username = %s FOR NO KEY UPDATE",
            (username,),
        ).fetchone()
        if account is None:
            raise HTTPException(404, "Account not found.")
        if account["role"] != "renter":
            raise HTTPException(409, {"code": "account_not_renter", "message": "Only renter accounts can be deleted."})
        if account["deleted_at"] is not None:
            return
        deleted_at = conn.execute(
            """UPDATE booking_accounts
               SET deleted_at = statement_timestamp(), password_hash = NULL,
                   credential_version = credential_version + 1
               WHERE username = %s RETURNING deleted_at""",
            (username,),
        ).fetchone()["deleted_at"]
        conn.execute(
            """UPDATE bookings SET cancelled_at = %s
               WHERE owner = %s AND starts_at > %s AND cancelled_at IS NULL
                 AND rejected_at IS NULL AND returned_at IS NULL""",
            (deleted_at, username, deleted_at),
        )


class AuthenticatedAccount(Account):
    credential_version: int


class Login(BaseModel):
    username: str = Field(max_length=254, pattern=r"^[^\x00]*$")
    password: SecretStr = Field(max_length=256)

    @model_validator(mode="before")
    @classmethod
    def accept_email_field(cls, value):
        if isinstance(value, dict) and "username" not in value and "email" in value:
            return {**value, "username": value["email"]}
        return value


class Registration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    employee_id: str
    national_id: SecretStr
    phone: str = Field(max_length=32)
    email: str = Field(max_length=254)
    password: SecretStr = Field(min_length=8, max_length=256)

    @field_validator("employee_id")
    @classmethod
    def normalize_employee_id(cls, value: str) -> str:
        value = value.strip()
        if len(value) > 32 or not re.fullmatch(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*", value):
            raise ValueError("Enter up to 32 letters, digits or hyphens, such as EMP-001.")
        return value.upper()

    @field_validator("national_id")
    @classmethod
    def validate_national_id(cls, value: SecretStr) -> SecretStr:
        digits = value.get_secret_value()
        if re.fullmatch(r"[0-9]{13}", digits):
            total = sum(int(digit) * weight for digit, weight in zip(digits[:12], range(13, 1, -1)))
            if int(digits[-1]) == (11 - total % 11) % 10:
                return value
        raise ValueError("Enter a 13-digit Thai national ID with a valid checksum.")

    @field_validator("phone")
    @classmethod
    def normalize_phone(cls, value: str) -> str:
        phone = re.sub(r"[ ()-]", "", value.strip())
        if phone.startswith("+66"):
            number = phone[3:]
        elif phone.startswith("0"):
            number = phone[1:]
        else:
            number = ""
        if not re.fullmatch(r"(?:[1-7][0-9]{7}|[6-9][0-9]{8})", number):
            raise ValueError("Enter a valid Thai phone number.")
        return "+66" + number

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        email = value.strip().lower()
        local, _, domain = email.partition("@")
        atom = r"[a-z0-9!#$%&'*+/=?^_`{|}~-]+"
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if (len(local) > 64 or not re.fullmatch(rf"{atom}(?:\.{atom})*", local)
                or not re.fullmatch(rf"{label}(?:\.{label})+", domain)):
            raise ValueError("Enter a valid email address.")
        return email


class RegistrationPending(BaseModel):
    status: Literal["pending"] = "pending"


class RegistrationApproval(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        return value.lower()


class RegistrationRequest(BaseModel):
    id: int
    employee_id: str | None
    email: str
    phone: str
    national_id_last4: str
    created_at: datetime
    status: Literal["pending", "approved", "rejected"]
    username: str | None = None


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: SecretStr = Field(max_length=256)
    new_password: SecretStr = Field(min_length=8, max_length=256)


# Local demo identities. Set stable configuration before running multiple workers.
DEMO_USERS = {
    "Test2": os.getenv("BOOKING_ALICE_PASSWORD", "2222"),
    "Test3": os.getenv("BOOKING_BOB_PASSWORD", "3333"),
}
signer = URLSafeTimedSerializer(
    os.getenv("BOOKING_SESSION_SECRET") or secrets.token_urlsafe(32),
    salt="room-booking-session",
)
bearer = HTTPBearer(auto_error=False)
REGISTRATION_FIELDS = "id, employee_id, email, phone, national_id_last4, created_at, status, username"


def password_digest(password: str, salt: str) -> str:
    return hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**15,
                          r=8, p=1, maxmem=64*1024*1024).hex()


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    return salt + ":" + password_digest(password, salt)


def password_matches(password: str, encoded: str | None, username: str | None) -> bool:
    if encoded:
        salt, digest = encoded.split(":")
        return hmac.compare_digest(digest, password_digest(password, salt))
    if username in DEMO_USERS:
        return hmac.compare_digest(DEMO_USERS[username].encode(), password.encode())
    return False


def login_account(username: str, password: str):
    with connect() as conn:
        row = conn.execute(
            """SELECT a.username, a.role, a.password_hash, a.credential_version, r.email, r.status, 0 AS priority
               FROM booking_accounts a
               LEFT JOIN booking_registration_requests r ON r.username = a.username
               WHERE a.username = %s AND a.deleted_at IS NULL
               UNION ALL
               SELECT a.username, a.role, coalesce(a.password_hash, r.password_hash),
                      a.credential_version, r.email, r.status, 1 AS priority
               FROM booking_registration_requests r
               LEFT JOIN booking_accounts a ON a.username = r.username
               WHERE r.email = %s AND a.deleted_at IS NULL
               ORDER BY priority LIMIT 1""",
            (username, username.strip().lower()),
        ).fetchone()
    if not row or not password_matches(password, row["password_hash"], row["username"]):
        raise HTTPException(401, "Invalid username or password", {"WWW-Authenticate": "Bearer"})
    if row["status"] == "pending":
        raise HTTPException(403, {"code": "registration_pending", "message": "Registration is awaiting approval."})
    if row["status"] == "rejected":
        raise HTTPException(403, {"code": "registration_rejected", "message": "Registration was rejected."})
    return {
        "access_token": signer.dumps([row["username"], row["credential_version"]]),
        "token_type": "bearer", "username": row["username"], "role": row["role"], "email": row["email"],
    }


def current_account(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> AuthenticatedAccount:
    if credentials is not None:
        try:
            session = signer.loads(credentials.credentials, max_age=8 * 60 * 60)
        except BadData:
            session = None
        if isinstance(session, str):
            session = [session, 0]
        match session:
            case [str(username), int(version)]:
                with connect() as conn:
                    row = conn.execute(
                        "SELECT username, role, credential_version FROM booking_accounts "
                        "WHERE username = %s AND credential_version = %s AND deleted_at IS NULL", (username, version),
                    ).fetchone()
                if row:
                    return AuthenticatedAccount(**row)
    raise HTTPException(401, "Sign in required", {"WWW-Authenticate": "Bearer"})


def register_account(registration: Registration):
    encoded = hash_password(registration.password.get_secret_value())
    last4 = registration.national_id.get_secret_value()[-4:]
    with connect() as conn:
        request = conn.execute(
            """INSERT INTO booking_registration_requests (employee_id, email, phone, national_id_last4, password_hash)
               SELECT %s, %s, %s, %s, %s
               WHERE NOT EXISTS (SELECT 1 FROM booking_accounts WHERE lower(username) = %s)
               ON CONFLICT DO NOTHING RETURNING id""",
            (registration.employee_id, registration.email, registration.phone, last4, encoded, registration.email),
        ).fetchone()
        if not request:
            conflicts = conn.execute(
                """SELECT
                   EXISTS (SELECT 1 FROM booking_registration_requests WHERE email = %s)
                   OR EXISTS (SELECT 1 FROM booking_accounts WHERE lower(username) = %s) AS email,
                   EXISTS (SELECT 1 FROM booking_registration_requests
                           WHERE employee_id = %s AND status <> 'rejected') AS employee_id""",
                (registration.email, registration.email, registration.employee_id),
            ).fetchone()
            messages = {"email": "This email is already registered.",
                        "employee_id": "This employee ID already has a registration."}
            errors = {field: message for field, message in messages.items() if conflicts[field]}
            field = next(iter(errors), "email")
            raise HTTPException(409, {"code": f"duplicate_{field}", "message": messages[field], "field_errors": errors})
    return RegistrationPending()


def list_registration_requests():
    with connect() as conn:
        return conn.execute(
            f"SELECT {REGISTRATION_FIELDS} FROM booking_registration_requests "
            "WHERE status = 'pending' ORDER BY created_at, id",
        ).fetchall()


def review_registration(id: int, status: Literal["approved", "rejected"], *, username: str | None = None):
    with connect() as conn:
        request = conn.execute(
            "SELECT status, password_hash FROM booking_registration_requests WHERE id = %s FOR UPDATE", (id,),
        ).fetchone()
        if not request:
            raise HTTPException(404, "Registration request not found.")
        if request["status"] != "pending":
            raise HTTPException(409, {"code": "registration_already_reviewed", "message": "Registration was already reviewed."})
        password_hash = request["password_hash"]
        if status == "approved":
            # Serialize account inserts while checking names against legacy accounts.
            conn.execute("LOCK TABLE booking_accounts IN SHARE ROW EXCLUSIVE MODE")
            account = conn.execute(
                """INSERT INTO booking_accounts (username, role, password_hash)
                   SELECT %s, 'renter', %s
                   WHERE NOT EXISTS (SELECT 1 FROM booking_accounts WHERE lower(username) = %s)
                   RETURNING username""",
                (username, password_hash, username),
            ).fetchone()
            if account is None:
                raise HTTPException(409, {"code": "duplicate_username", "message": "This username is already in use."})
            password_hash = None
        return conn.execute(
            f"UPDATE booking_registration_requests SET status = %s, username = %s, password_hash = %s "
            f"WHERE id = %s RETURNING {REGISTRATION_FIELDS}", (status, username, password_hash, id),
        ).fetchone()


def change_password(account: AuthenticatedAccount, change: PasswordChange):
    with connect() as conn:
        row = conn.execute(
            "SELECT password_hash FROM booking_accounts "
            "WHERE username = %s AND credential_version = %s AND deleted_at IS NULL FOR UPDATE",
            (account.username, account.credential_version),
        ).fetchone()
        if not row:
            raise HTTPException(401, "Sign in required", {"WWW-Authenticate": "Bearer"})
        if not password_matches(change.current_password.get_secret_value(), row["password_hash"], account.username):
            raise HTTPException(401, {"code": "incorrect_current_password", "message": "Current password is incorrect."})
        conn.execute(
            "UPDATE booking_accounts SET password_hash = %s, credential_version = credential_version + 1 "
            "WHERE username = %s", (hash_password(change.new_password.get_secret_value()), account.username),
        )


def current_renter(account: Annotated[Account, Depends(current_account)]) -> str:
    if account.role != "renter":
        raise HTTPException(403, "Renter access required")
    return account.username


def current_admin(account: Annotated[Account, Depends(current_account)]) -> str:
    if account.role != "admin":
        raise HTTPException(403, "Administrator access required")
    return account.username
