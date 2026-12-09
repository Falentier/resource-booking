"""Create the local Admin2 account for a fresh booking database."""

from getpass import getpass

from .auth import hash_password
from .db import connect, initialize


def main():
    password = getpass("New password for Admin2: ")
    if not 8 <= len(password) <= 256:
        raise SystemExit("Use a password between 8 and 256 characters.")
    if password != getpass("Confirm password: "):
        raise SystemExit("Passwords did not match.")

    initialize()
    with connect() as conn:
        created = conn.execute(
            """
            INSERT INTO booking_accounts (username, role, password_hash)
            VALUES (%s, 'admin', %s)
            ON CONFLICT (username) DO NOTHING
            RETURNING username
            """,
            ("Admin2", hash_password(password)),
        ).fetchone()

    if created is None:
        raise SystemExit("Admin2 already exists. Its password and role were left unchanged.")
    print("Created Admin2. Sign in with the password you just set.")


if __name__ == "__main__":
    main()
