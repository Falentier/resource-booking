CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS resources (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    kind text NOT NULL,
    opening_time time NOT NULL DEFAULT '09:00',
    closing_time time NOT NULL DEFAULT '18:00',
    active boolean NOT NULL DEFAULT true,
    CHECK (opening_time < closing_time)
);

CREATE TABLE IF NOT EXISTS bookings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner text NOT NULL,
    resource_id integer NOT NULL REFERENCES resources (id),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    cancelled_at timestamptz,
    CHECK (starts_at < ends_at)
);

CREATE INDEX IF NOT EXISTS bookings_owner_idx ON bookings (owner);

CREATE TABLE IF NOT EXISTS booking_accounts (
    username text PRIMARY KEY,
    role text NOT NULL CHECK (role IN ('admin', 'renter')),
    password_hash text
);

ALTER TABLE booking_accounts ADD COLUMN IF NOT EXISTS credential_version bigint NOT NULL DEFAULT 0;
ALTER TABLE booking_accounts ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS booking_registration_requests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    phone text NOT NULL,
    national_id_last4 text NOT NULL CHECK (national_id_last4 ~ '^[0-9]{4}$'),
    password_hash text,
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    username text UNIQUE REFERENCES booking_accounts (username),
    CHECK ((status = 'approved' AND username IS NOT NULL AND password_hash IS NULL)
        OR (status <> 'approved' AND username IS NULL AND password_hash IS NOT NULL))
);

ALTER TABLE booking_registration_requests ADD COLUMN IF NOT EXISTS employee_id text;
CREATE UNIQUE INDEX IF NOT EXISTS registration_active_employee_id_idx
    ON booking_registration_requests (employee_id)
    WHERE employee_id IS NOT NULL AND status <> 'rejected';

INSERT INTO booking_accounts (username, role) VALUES ('alice','renter'), ('bob','renter')
ON CONFLICT (username) DO NOTHING;

INSERT INTO booking_accounts (username, role)
SELECT DISTINCT owner, 'renter' FROM bookings
ON CONFLICT (username) DO NOTHING;

ALTER TABLE resources ADD COLUMN IF NOT EXISTS maintenance boolean NOT NULL DEFAULT false;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS condition text CHECK (condition IN ('good', 'damaged'));
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reason text CHECK (char_length(reason) BETWEEN 1 AND 500);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT true;
-- Rejected rows are terminal and remain outside the approved occupancy constraint.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rejected_at timestamptz
    CHECK (rejected_at IS NULL OR (NOT approved AND cancelled_at IS NULL));

-- Replace either legacy exclusion constraint atomically, once per schema.
DO $$
BEGIN
    LOCK TABLE bookings IN ACCESS EXCLUSIVE MODE;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'bookings'::regclass
                   AND conname = 'bookings_approved_no_overlap') THEN
        ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_no_overlap,
        DROP CONSTRAINT IF EXISTS bookings_occupied_no_overlap,
        ADD CONSTRAINT bookings_approved_no_overlap EXCLUDE USING gist (
            resource_id WITH =,
            tstzrange(starts_at, greatest(starts_at, least(ends_at, returned_at)), '[)') WITH &&
        ) WHERE (approved AND cancelled_at IS NULL);
    END IF;
END $$;

INSERT INTO resources (name, kind)
VALUES ('Large Meeting Room', 'room'), ('Projector', 'equipment'), ('Company Car', 'vehicle'),
       ('Medium Meeting Room', 'room'), ('Projector 2B', 'equipment')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS chat_proposals (
    id uuid PRIMARY KEY,
    owner text NOT NULL,
    action text NOT NULL CHECK (action IN ('create', 'edit', 'cancel')),
    resource_id integer NOT NULL REFERENCES resources (id),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    booking_id bigint REFERENCES bookings (id),
    original_slot jsonb,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'),
    result jsonb,
    CHECK (starts_at < ends_at),
    CHECK ((action = 'create' AND booking_id IS NULL AND original_slot IS NULL)
        OR (action IN ('edit', 'cancel') AND booking_id IS NOT NULL AND original_slot IS NOT NULL))
);
