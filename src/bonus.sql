-- Additive, repeatable migrations. Triggers keep notifications and changes in
-- the same transaction as bookings, including webhooks and reservation expiry.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notifications BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS court_images (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES users(id),
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (octet_length(data) <= 1048576)
);
CREATE INDEX IF NOT EXISTS court_images_owner ON court_images(owner_id);
-- A real foreign key also protects against upload cleanup racing a court save.
ALTER TABLE courts ADD COLUMN IF NOT EXISTS uploaded_image_id UUID
  GENERATED ALWAYS AS (CASE WHEN image LIKE '/api/images/%' THEN substring(image FROM 13)::uuid ELSE NULL END) STORED
  REFERENCES court_images(id);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id),
  booking_id UUID NOT NULL REFERENCES bookings(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  recipient TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  email_status TEXT NOT NULL DEFAULT 'queued'
    CHECK (email_status IN ('queued','sent','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt_at TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  email_payload JSONB,
  provider_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id DESC);
CREATE INDEX IF NOT EXISTS notifications_queue ON notifications(next_attempt_at) WHERE email_status='queued';

CREATE TABLE IF NOT EXISTS realtime_versions (
  scope TEXT PRIMARY KEY,
  version BIGINT NOT NULL DEFAULT 1
);
CREATE OR REPLACE FUNCTION courtly_bump(target TEXT) RETURNS void AS $$
BEGIN
  INSERT INTO realtime_versions(scope) VALUES(target)
  ON CONFLICT(scope) DO UPDATE SET version=realtime_versions.version+1;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION courtly_booking_changed() RETURNS trigger AS $$
DECLARE
  venue courts%ROWTYPE;
  headline TEXT;
  detail TEXT;
BEGIN
  SELECT * INTO venue FROM courts WHERE id=NEW.court_id;
  -- Acquire shared revision locks in the same order for every booking change.
  PERFORM courtly_bump('public');
  PERFORM courtly_bump('admin');
  PERFORM courtly_bump('user:' || NEW.player_id);
  PERFORM courtly_bump('user:' || venue.owner_id);
  IF TG_OP='INSERT' THEN
    headline := 'Reservation saved';
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    headline := CASE NEW.status
      WHEN 'paid' THEN 'Payment received'
      WHEN 'approved' THEN 'Your game is confirmed'
      WHEN 'completed' THEN 'Game completed'
      WHEN 'cancelled' THEN 'Booking cancelled'
      ELSE 'Booking updated' END;
  ELSIF (NEW.play_date,NEW.hour,NEW.notes) IS DISTINCT FROM (OLD.play_date,OLD.hour,OLD.notes) THEN
    headline := 'Reservation updated';
  ELSE
    RETURN NEW;
  END IF;
  detail := venue.name || E'\n' || NEW.play_date::text || ' at ' ||
    lpad(NEW.hour::text,2,'0') || ':00 (Asia/Dhaka), one hour.' || E'\n' ||
    'Booking: ' || NEW.id || E'\n' || 'Status: ' || NEW.status ||
    '. Payment: ' || NEW.payment_status || '.' || E'\n' ||
    CASE WHEN NEW.status='pending' THEN 'Pay before the reservation expires. Owner approval follows verified payment.'
      WHEN NEW.status='paid' THEN 'Payment verified. Awaiting owner approval.'
      WHEN NEW.payment_status='refunded' THEN 'Your full sandbox payment has been refunded.'
      WHEN NEW.status='cancelled' THEN 'This reservation is no longer active.'
      WHEN NEW.status='approved' THEN 'Your host approved this booking. See you on court!'
      ELSE 'Thank you for playing with Courtly.' END;
  INSERT INTO notifications(user_id,booking_id,subject,body,recipient,email_status)
    SELECT id,NEW.id,headline,detail,email,
      CASE WHEN email_notifications AND NOT blocked THEN 'queued' ELSE 'skipped' END
    FROM users WHERE id IN (NEW.player_id,venue.owner_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS booking_bonus ON bookings;
CREATE TRIGGER booking_bonus AFTER INSERT OR UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION courtly_booking_changed();

CREATE OR REPLACE FUNCTION courtly_court_changed() RETURNS trigger AS $$
BEGIN
  PERFORM courtly_bump('public');
  PERFORM courtly_bump('admin');
  PERFORM courtly_bump('user:' || NEW.owner_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS court_bonus ON courts;
CREATE TRIGGER court_bonus AFTER INSERT OR UPDATE ON courts
  FOR EACH ROW EXECUTE FUNCTION courtly_court_changed();

CREATE OR REPLACE FUNCTION courtly_user_changed() RETURNS trigger AS $$
BEGIN
  PERFORM courtly_bump('public');
  PERFORM courtly_bump('admin');
  PERFORM courtly_bump('user:' || NEW.id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS user_bonus ON users;
CREATE TRIGGER user_bonus AFTER INSERT OR UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION courtly_user_changed();
