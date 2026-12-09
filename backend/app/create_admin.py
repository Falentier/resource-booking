"""Create a local administrator without changing existing accounts."""

import argparse
from getpass import getpass
import re

from .auth import hash_password
from .db import connect, initialize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--username", default="Admin2")
    username = parser.parse_args().username.strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", username):
        parser.error("Use 1–64 letters, digits, periods, underscores or hyphens. Start with a letter or digit.")

    exists = "%s already exists. Use its current password or rerun with --username NEW_NAME."
    initialize()
    with connect() as conn:
        if conn.execute(
            "SELECT 1 FROM booking_accounts WHERE lower(username) = lower(%s)",
            (username,),
        ).fetchone():
            raise SystemExit(exists % username)

    password = getpass(f"New password for {username}: ")
    if not 8 <= len(password) <= 256:
        raise SystemExit("Use a password between 8 and 256 characters.")
    if password != getpass("Confirm password: "):
        raise SystemExit("Passwords did not match.")

    with connect() as conn:
        # Serialize username checks with registration approval and other admin creation.
        conn.execute("LOCK TABLE booking_accounts IN SHARE ROW EXCLUSIVE MODE")
        created = conn.execute(
            """
            INSERT INTO booking_accounts (username, role, password_hash)
            SELECT %s, 'admin', %s
            WHERE NOT EXISTS (
                SELECT 1 FROM booking_accounts WHERE lower(username) = lower(%s)
            )
            RETURNING username
            """,
            (username, hash_password(password), username),
        ).fetchone()

    if created is None:
        raise SystemExit(exists % username)
    print(f"Created {username}. Sign in with the password you just set.")


if __name__ == "__main__":
    main()
