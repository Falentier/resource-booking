import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


def connect():
    options = {"row_factory": dict_row}
    local_app_data = os.getenv("LOCALAPPDATA")
    if local_app_data and not os.getenv("PGPASSFILE"):
        passfile = Path(local_app_data) / "RoomBookingPostgres" / "pgpass.conf"
        if passfile.is_file():
            options["passfile"] = str(passfile)
    dsn = os.getenv(
        "DATABASE_URL",
        "host=127.0.0.1 port=55432 dbname=room_booking user=booking_app",
    )
    return psycopg.connect(dsn, **options)


def initialize():
    schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
    with connect() as conn:
        conn.execute(schema)


if __name__ == "__main__":
    initialize()
