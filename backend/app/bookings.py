from contextlib import nullcontext
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from psycopg.errors import ExclusionViolation

from .db import connect

BANGKOK = ZoneInfo("Asia/Bangkok")


class BookingError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def resource_for(conn, resource_id: int, *, for_booking: bool = False):
    query = "SELECT * FROM resources WHERE id = %s AND active"
    if for_booking:
        # Serialize writes to one resource before checking its overlap constraint.
        query += " FOR NO KEY UPDATE"
    resource = conn.execute(query, (resource_id,)).fetchone()
    if resource is None:
        raise BookingError(404, "resource_not_found", "Resource was not found.")
    return resource


def day_hours(resource, day: date):
    if day.weekday() >= 5:
        return None
    return (
        datetime.combine(day, resource["opening_time"], BANGKOK),
        datetime.combine(day, resource["closing_time"], BANGKOK),
    )


def validate_slot(resource, starts_at: datetime, ends_at: datetime, now: datetime):
    if resource["maintenance"]:
        raise BookingError(409, "resource_maintenance", "This resource is under maintenance.")
    if ends_at <= starts_at:
        raise BookingError(422, "invalid_interval", "End time must be after start time.")
    if starts_at <= now:
        raise BookingError(422, "past_start", "Start time must be in the future.")
    local_start = starts_at.astimezone(BANGKOK)
    local_end = ends_at.astimezone(BANGKOK)
    hours = day_hours(resource, local_start.date())
    if hours is None or local_start < hours[0] or local_end > hours[1]:
        raise BookingError(422, "outside_hours", "Booking must fit within Bangkok business hours.")


def list_resources():
    with connect() as conn:
        return conn.execute(
            "SELECT id, name, kind, opening_time, closing_time, maintenance FROM resources WHERE active ORDER BY id"
        ).fetchall()


def create_equipment(name: str):
    # Serialize inventory edits while checking names, including legacy rows with
    # different casing or padding. Existing inventory stays addressable by ID.
    with connect() as conn:
        conn.execute("LOCK TABLE resources IN SHARE ROW EXCLUSIVE MODE")
        row = conn.execute(
            """INSERT INTO resources (name, kind)
               SELECT %s, 'equipment'
               WHERE NOT EXISTS (
                   SELECT 1 FROM resources
                   WHERE lower(regexp_replace(name, '^[[:space:]]+|[[:space:]]+$', '', 'g')) = lower(%s)
               )
               RETURNING id, name, kind, opening_time, closing_time, maintenance""",
            (name, name),
        ).fetchone()
        if row is None:
            raise BookingError(409, "duplicate_resource", "A resource with this name already exists.")
        return row


def delete_equipment(resource_id: int):
    with connect() as conn:
        resource = resource_for(conn, resource_id, for_booking=True)
        if resource["kind"] != "equipment":
            raise BookingError(404, "resource_not_found", "Equipment was not found.")
        in_use = conn.execute(
            """SELECT 1 FROM bookings
               WHERE resource_id = %s AND cancelled_at IS NULL AND rejected_at IS NULL
                 AND least(ends_at, returned_at) > statement_timestamp()
                 AND (approved OR starts_at > statement_timestamp())
                 AND starts_at < least(ends_at, returned_at)
               LIMIT 1""",
            (resource_id,),
        ).fetchone()
        if in_use:
            raise BookingError(409, "equipment_in_use", "This equipment has an ongoing or upcoming booking.")
        conn.execute("UPDATE resources SET active = false WHERE id = %s", (resource_id,))


def availability(resource_id: int, day: date, *, conn=None, exclude_booking_id: int | None = None):
    with (connect() if conn is None else nullcontext(conn)) as db:
        # Read maintenance and occupied intervals from the same snapshot.
        if conn is None:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        resource = resource_for(db, resource_id)
        hours = day_hours(resource, day)
        if hours is None:
            return {"resource_id": resource_id, "date": day, "hours": None, "busy": [], "available": [],
                    "maintenance": resource["maintenance"]}
        opening, closing = hours
        rows = db.execute(
            """
            SELECT starts_at, least(ends_at, returned_at) AS ends_at FROM bookings
            WHERE resource_id = %s AND approved AND cancelled_at IS NULL
              AND id IS DISTINCT FROM %s
              AND starts_at < %s AND least(ends_at, returned_at) > %s
              AND starts_at < least(ends_at, returned_at)
            ORDER BY starts_at
            """,
            (resource_id, exclude_booking_id, closing, opening),
        ).fetchall()

    busy = []
    available = []
    cursor = max(opening, datetime.now(timezone.utc))
    for row in rows:
        start = max(opening, row["starts_at"])
        end = min(closing, row["ends_at"])
        if cursor < start:
            available.append({"starts_at": cursor.astimezone(BANGKOK), "ends_at": start.astimezone(BANGKOK)})
        busy.append({"starts_at": start.astimezone(BANGKOK), "ends_at": end.astimezone(BANGKOK)})
        cursor = max(cursor, end)
    if cursor < closing:
        available.append({"starts_at": cursor.astimezone(BANGKOK), "ends_at": closing})

    return {
        "resource_id": resource_id, "date": day,
        "hours": {"starts_at": opening, "ends_at": closing},
        "busy": busy, "available": [] if resource["maintenance"] else available,
        "maintenance": resource["maintenance"],
    }


def present(booking, now: datetime):
    if booking["rejected_at"] is not None:
        status = "rejected"
    elif booking["cancelled_at"] is not None:
        status = "cancelled"
    elif not booking["approved"]:
        status = "requested" if booking["starts_at"] > now else "expired"
    elif booking["returned_at"] is not None or booking["ends_at"] <= now:
        status = "completed"
    else:
        status = "confirmed"
    return {
        "id": booking["id"],
        "resource_id": booking["resource_id"],
        "starts_at": booking["starts_at"].astimezone(BANGKOK),
        "ends_at": booking["ends_at"].astimezone(BANGKOK),
        "status": status,
        "approved": booking["approved"],
        "reason": booking["reason"],
        "can_change": status in ("requested", "confirmed") and booking["starts_at"] > now,
    }


def list_bookings(owner: str):
    with connect() as conn:
        rows = conn.execute(
            """SELECT b.*,
                      CASE WHEN NOT r.active AND r.kind = 'equipment' THEN r.name END AS resource_name
               FROM bookings b JOIN resources r ON r.id = b.resource_id
               WHERE b.owner = %s ORDER BY b.starts_at, b.id""",
            (owner,),
        ).fetchall()
    now = datetime.now(timezone.utc)
    result = []
    for row in rows:
        booking = present(row, now)
        if row["resource_name"] is not None:
            booking["resource_name"] = row["resource_name"]
        result.append(booking)
    return result


def locked_booking(conn, owner: str | None, booking_id: int):
    query = "SELECT * FROM bookings WHERE id = %s"
    params = [booking_id]
    if owner is not None:
        lock_active_renter(conn, owner)
        query += " AND owner = %s"
        params.append(owner)
    booking = conn.execute(query + " FOR UPDATE", params).fetchone()
    if booking is None:
        raise BookingError(404, "booking_not_found", "Booking was not found.")
    return booking


def mutable_booking(conn, owner: str | None, booking_id: int):
    booking = locked_booking(conn, owner, booking_id)
    now = datetime.now(timezone.utc)
    require_changeable(booking, now)
    return booking, now


def require_changeable(booking, now):
    if not present(booking, now)["can_change"]:
        raise BookingError(409, "booking_locked", "This booking can no longer be changed.")


def lock_active_renter(conn, owner: str):
    # Account deletion takes a conflicting lock before cancelling future bookings.
    account = conn.execute(
        """SELECT 1 FROM booking_accounts
           WHERE username = %s AND role = 'renter' AND deleted_at IS NULL FOR SHARE""",
        (owner,),
    ).fetchone()
    if account is None:
        raise BookingError(401, "account_inactive", "Sign in required.")


def _slot_conflict():
    return BookingError(409, "slot_conflict", "This resource is already booked during that time.")


def require_available_slot(conn, resource_id, starts_at, ends_at, booking_id):
    conflict = conn.execute(
        """SELECT 1 FROM bookings
           WHERE resource_id = %s AND approved AND cancelled_at IS NULL
             AND id IS DISTINCT FROM %s
             AND tstzrange(starts_at, greatest(starts_at, least(ends_at, returned_at)), '[)')
                 && tstzrange(%s, %s, '[)')
           LIMIT 1""",
        (resource_id, booking_id, starts_at, ends_at),
    ).fetchone()
    if conflict:
        raise _slot_conflict()


def save_booking(owner: str | None, changes: dict, booking_id: int | None = None, *, conn=None):
    try:
        with (connect() if conn is None else nullcontext(conn)) as db:
            if owner is not None and booking_id is None:
                lock_active_renter(db, owner)
            original = {}
            if booking_id is not None:
                original, _ = mutable_booking(db, owner, booking_id)
            slot = original | changes
            resource = resource_for(db, slot["resource_id"], for_booking=True)
            now = datetime.now(timezone.utc)
            if booking_id is not None:
                require_changeable(original, now)
            validate_slot(resource, slot["starts_at"], slot["ends_at"], now)
            fields = (resource["id"], slot["starts_at"], slot["ends_at"])
            if original and all(original[key] == slot[key] for key in ("resource_id", "starts_at", "ends_at")):
                row = original
                if original["reason"] != slot["reason"]:
                    row = db.execute(
                        "UPDATE bookings SET reason = %s WHERE id = %s RETURNING *", (slot["reason"], booking_id)
                    ).fetchone()
            else:
                approved = booking_id is not None and owner is None and original["approved"]
                if not approved:
                    require_available_slot(db, *fields, booking_id)
                if booking_id is None:
                    row = db.execute(
                        """INSERT INTO bookings (resource_id, starts_at, ends_at, owner, reason, approved)
                           VALUES (%s, %s, %s, %s, %s, false) RETURNING *""",
                        (*fields, owner, slot.get("reason")),
                    ).fetchone()
                else:
                    row = db.execute(
                        """UPDATE bookings SET resource_id = %s, starts_at = %s, ends_at = %s, approved = %s, reason = %s
                           WHERE id = %s RETURNING *""",
                        (*fields, approved, slot["reason"], booking_id),
                    ).fetchone()
            if owner is None:
                return admin_view(row, resource, now)
        return present(row, now)
    except ExclusionViolation as exc:
        raise _slot_conflict() from exc


def approve_booking(booking_id: int):
    try:
        with connect() as conn:
            booking = locked_booking(conn, None, booking_id)
            if booking["approved"] and booking["cancelled_at"] is None:
                resource = conn.execute(
                    "SELECT * FROM resources WHERE id = %s", (booking["resource_id"],)
                ).fetchone()
                return admin_view(booking, resource, datetime.now(timezone.utc))

            require_changeable(booking, datetime.now(timezone.utc))
            resource = resource_for(conn, booking["resource_id"], for_booking=True)
            now = datetime.now(timezone.utc)
            require_changeable(booking, now)
            if resource["maintenance"]:
                raise BookingError(409, "resource_maintenance", "This resource is under maintenance.")
            row = conn.execute(
                "UPDATE bookings SET approved = true WHERE id = %s RETURNING *", (booking_id,)
            ).fetchone()
            return admin_view(row, resource, now)
    except ExclusionViolation as exc:
        raise _slot_conflict() from exc


def cancel_booking(owner: str | None, booking_id: int, *, conn=None):
    with (connect() if conn is None else nullcontext(conn)) as db:
        _, now = mutable_booking(db, owner, booking_id)
        row = db.execute(
            "UPDATE bookings SET cancelled_at = %s WHERE id = %s RETURNING *", (now, booking_id)
        ).fetchone()
        if owner is None:
            resource = db.execute("SELECT * FROM resources WHERE id = %s", (row["resource_id"],)).fetchone()
            return admin_view(row, resource, now)
    return present(row, now)


def reject_booking(booking_id: int):
    with connect() as conn:
        booking = locked_booking(conn, None, booking_id)
        now = datetime.now(timezone.utc)
        if present(booking, now)["status"] != "requested":
            raise BookingError(409, "booking_locked", "Only a requested booking can be rejected.")
        row = conn.execute(
            "UPDATE bookings SET rejected_at = %s WHERE id = %s RETURNING *", (now, booking_id)
        ).fetchone()
        resource = conn.execute("SELECT * FROM resources WHERE id = %s", (row["resource_id"],)).fetchone()
        return admin_view(row, resource, now)


def admin_view(booking, resource, now):
    row = present(booking, now)
    status = row["status"]
    if booking["returned_at"] is not None and status != "rejected":
        status = "returned"
    return {
        **row, "owner": booking["owner"], "resource_name": resource["name"], "kind": resource["kind"],
        "status": status,
        "can_approve": status == "requested" and not resource["maintenance"],
        "can_reject": status == "requested",
        "returned_at": booking["returned_at"], "condition": booking["condition"], "notes": booking["notes"],
        "maintenance": resource["maintenance"],
    }


def search_users(query: str):
    with connect() as conn:
        return conn.execute(
            """SELECT username, role FROM booking_accounts
               WHERE deleted_at IS NULL AND strpos(lower(username), lower(%s)) > 0
                 AND (username NOT IN ('alice', 'bob') OR role <> 'renter' OR password_hash IS NOT NULL)
               ORDER BY lower(username), username""",
            (query.strip(),),
        ).fetchall()


def search_bookings(query: str, owner: str | None, status: str | None = None):
    query = query.strip()
    with connect() as conn:
        now = datetime.now(timezone.utc)
        rows = conn.execute(
            """SELECT b.*, r.name, r.kind, r.maintenance FROM bookings b
               JOIN resources r ON r.id = b.resource_id
               WHERE (%s::text IS NULL OR b.owner = %s)
                 AND (NOT %s OR (NOT b.approved AND b.cancelled_at IS NULL
                                AND b.rejected_at IS NULL AND b.starts_at > %s))
                 AND (strpos(lower(b.owner), lower(%s)) > 0 OR strpos(lower(r.name), lower(%s)) > 0
                      OR b.id::text = %s)
               ORDER BY b.starts_at DESC, b.id DESC""",
            (owner or None, owner or None, status == "requested", now, query, query, query),
        ).fetchall()
    return [admin_view(row, row, now) for row in rows]
