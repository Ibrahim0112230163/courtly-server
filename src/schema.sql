CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player','owner','admin')),
  blocked BOOLEAN NOT NULL DEFAULT false,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS courts (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  sport TEXT NOT NULL CHECK (sport IN ('Tennis','Badminton','Football','Basketball','Padel')),
  area TEXT NOT NULL,
  address TEXT NOT NULL,
  description TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price BETWEEN 500 AND 100000),
  image TEXT NOT NULL,
  amenities TEXT[] NOT NULL DEFAULT '{}',
  indoor BOOLEAN NOT NULL DEFAULT false,
  open_hour INTEGER NOT NULL DEFAULT 6 CHECK (open_hour BETWEEN 0 AND 22),
  close_hour INTEGER NOT NULL DEFAULT 23 CHECK (close_hour BETWEEN 1 AND 23),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (close_hour > open_hour)
);

CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY,
  player_id UUID NOT NULL REFERENCES users(id),
  court_id UUID NOT NULL REFERENCES courts(id),
  play_date DATE NOT NULL,
  hour INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 22),
  amount INTEGER NOT NULL CHECK (amount > 0),
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','approved','completed','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded')),
  stripe_session_id TEXT UNIQUE,
  checkout_expires_at TIMESTAMPTZ,
  hold_until TIMESTAMPTZ NOT NULL DEFAULT now() + interval '35 minutes',
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Database-level protection holds even when requests hit different API servers.
CREATE UNIQUE INDEX IF NOT EXISTS one_booking_per_slot
  ON bookings(court_id, play_date, hour) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS bookings_player ON bookings(player_id);
CREATE INDEX IF NOT EXISTS courts_owner ON courts(owner_id);
-- Additive migration for databases created by an earlier local version.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  booking_id UUID UNIQUE NOT NULL REFERENCES bookings(id),
  stripe_session_id TEXT UNIQUE NOT NULL,
  stripe_payment_intent TEXT,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL CHECK (status IN ('paid','refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
