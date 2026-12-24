-- Optional local demo SQL: run after schema.sql and bonus.sql in a PostgreSQL client.
-- Prefer npm run seed; it supports DEMO_PASSWORD for deployed demo accounts.
-- Demo password for all three NEW accounts: CourtlyDemo123!
-- Existing accounts and their passwords are preserved.
BEGIN;

INSERT INTO users (id, name, email, password_hash, role)
VALUES
  (gen_random_uuid(), 'Alex Morgan', 'admin@courtly.local',
   '$2b$12$sFAK8RJvPU5eTdGrfS4pAuZqjfdTzwSy622BF1VEAiGnTNJFUiYwa', 'admin'),
  (gen_random_uuid(), 'Sam Rahman', 'owner@courtly.local',
   '$2b$12$sFAK8RJvPU5eTdGrfS4pAuZqjfdTzwSy622BF1VEAiGnTNJFUiYwa', 'owner'),
  (gen_random_uuid(), 'Jamie Khan', 'player@courtly.local',
   '$2b$12$sFAK8RJvPU5eTdGrfS4pAuZqjfdTzwSy622BF1VEAiGnTNJFUiYwa', 'player')
ON CONFLICT (email) DO NOTHING;

INSERT INTO courts (
  id, owner_id, name, sport, area, address, description,
  price, image, amenities, indoor, open_hour, close_hour
)
SELECT
  gen_random_uuid(),
  owner_account.id,
  venue.name,
  venue.sport,
  venue.area,
  'Road 12, ' || venue.area || ', Dhaka',
  venue.name || ' is a welcoming neighborhood space for friendly matches, focused practice, and your next great game. Arrive 10 minutes early and wear appropriate sports shoes.',
  venue.price,
  'https://images.unsplash.com/' || venue.photo || '?auto=format&fit=crop&w=1200&q=85',
  venue.amenities,
  venue.indoor,
  6,
  23
FROM users AS owner_account
CROSS JOIN (
  VALUES
    ('The Greenline Club', 'Tennis', 'Gulshan', 2400,
     'photo-1554068865-24cecd4e34b8', false,
     ARRAY['Floodlights', 'Parking', 'Changing rooms']),
    ('Baseline Social', 'Basketball', 'Banani', 1800,
     'photo-1546519638-68e109498ffc', false,
     ARRAY['Equipment rental', 'Drinking water', 'Parking']),
    ('The Rally Room', 'Badminton', 'Dhanmondi', 1200,
     'photo-1622279457486-62dcc4a431d6', true,
     ARRAY['Air conditioning', 'Equipment rental', 'Changing rooms']),
    ('Northside Turf', 'Football', 'Uttara', 3500,
     'photo-1526232761682-d26e03ac148e', false,
     ARRAY['Floodlights', 'Parking', 'Showers']),
    ('Padel & Co.', 'Padel', 'Gulshan', 2800,
     'photo-1622279457486-62dcc4a431d6', false,
     ARRAY['Equipment rental', 'Cafe', 'Changing rooms']),
    ('Open Court Collective', 'Tennis', 'Bashundhara', 2000,
     'photo-1595435934249-5df7ed86e1c0', false,
     ARRAY['Floodlights', 'Drinking water', 'Parking']),
    ('Shuttle House', 'Badminton', 'Banani', 1400,
     'photo-1622279457486-62dcc4a431d6', true,
     ARRAY['Air conditioning', 'Showers', 'Equipment rental']),
    ('The Weekend Pitch', 'Football', 'Dhanmondi', 3000,
     'photo-1459865264687-595d652de67e', false,
     ARRAY['Floodlights', 'Changing rooms', 'Cafe']),
    ('Eastside Hoops', 'Basketball', 'Uttara', 1600,
     'photo-1546519638-68e109498ffc', true,
     ARRAY['Parking', 'Drinking water', 'Changing rooms'])
) AS venue(name, sport, area, price, photo, indoor, amenities)
WHERE owner_account.email = 'owner@courtly.local'
  AND owner_account.role = 'owner'
  AND NOT EXISTS (
    SELECT 1 FROM courts AS existing
    WHERE existing.owner_id = owner_account.id
      AND existing.name = venue.name
  );

COMMIT;
