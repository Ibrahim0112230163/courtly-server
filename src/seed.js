import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import bcrypt from "bcryptjs";
import { createDatabase, migrate, one } from "./db.js";

export async function seed(db) {
  if (await one(db, "SELECT id FROM users WHERE email='owner@courtly.local'"))
    return;
  const password = process.env.DEMO_PASSWORD || "CourtlyDemo123!";
  if (process.env.NODE_ENV === "production" && !process.env.DEMO_PASSWORD)
    throw new Error(
      "Set a unique DEMO_PASSWORD before seeding a deployed demo.",
    );
  const hash = await bcrypt.hash(password, 12);
  const owner = randomUUID();
  await db.transaction(async (tx) => {
    for (const [role, name, id] of [
      ["admin", "Alex Morgan", randomUUID()],
      ["owner", "Sam Rahman", owner],
      ["player", "Jamie Khan", randomUUID()],
    ]) {
      await tx.query(
        "INSERT INTO users(id,name,email,password_hash,role) VALUES($1,$2,$3,$4,$5)",
        [id, name, `${role}@courtly.local`, hash, role],
      );
    }
    const courts = [
      [
        "The Greenline Club",
        "Tennis",
        "Gulshan",
        2400,
        "photo-1554068865-24cecd4e34b8",
        false,
        ["Floodlights", "Parking", "Changing rooms"],
      ],
      [
        "Baseline Social",
        "Basketball",
        "Banani",
        1800,
        "photo-1546519638-68e109498ffc",
        false,
        ["Equipment rental", "Drinking water", "Parking"],
      ],
      [
        "The Rally Room",
        "Badminton",
        "Dhanmondi",
        1200,
        "photo-1622279457486-62dcc4a431d6",
        true,
        ["Air conditioning", "Equipment rental", "Changing rooms"],
      ],
      [
        "Northside Turf",
        "Football",
        "Uttara",
        3500,
        "photo-1526232761682-d26e03ac148e",
        false,
        ["Floodlights", "Parking", "Showers"],
      ],
      [
        "Padel & Co.",
        "Padel",
        "Gulshan",
        2800,
        "photo-1622279457486-62dcc4a431d6",
        false,
        ["Equipment rental", "Cafe", "Changing rooms"],
      ],
      [
        "Open Court Collective",
        "Tennis",
        "Bashundhara",
        2000,
        "photo-1595435934249-5df7ed86e1c0",
        false,
        ["Floodlights", "Drinking water", "Parking"],
      ],
      [
        "Shuttle House",
        "Badminton",
        "Banani",
        1400,
        "photo-1622279457486-62dcc4a431d6",
        true,
        ["Air conditioning", "Showers", "Equipment rental"],
      ],
      [
        "The Weekend Pitch",
        "Football",
        "Dhanmondi",
        3000,
        "photo-1459865264687-595d652de67e",
        false,
        ["Floodlights", "Changing rooms", "Cafe"],
      ],
      [
        "Eastside Hoops",
        "Basketball",
        "Uttara",
        1600,
        "photo-1546519638-68e109498ffc",
        true,
        ["Parking", "Drinking water", "Changing rooms"],
      ],
    ];
    for (const [name, sport, area, price, image, indoor, amenities] of courts) {
      await tx.query(
        `INSERT INTO courts(id,owner_id,name,sport,area,address,description,price,image,amenities,indoor)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          randomUUID(),
          owner,
          name,
          sport,
          area,
          `Road 12, ${area}, Dhaka`,
          `A little less scrolling. A little more ${sport.toLowerCase()}. ${name} is a welcoming neighborhood space for friendly matches, focused practice, and your next great game. Bring your people, find your rhythm, and make the most of a well-maintained court in ${area}. Arrive 10 minutes early and wear appropriate sports shoes.`,
          price,
          `https://images.unsplash.com/${image}?auto=format&fit=crop&w=1200&q=85`,
          amenities,
          indoor,
        ],
      );
    }
  });
  console.log("Seeded 9 example courts and player/owner/admin demo accounts.");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const db = await createDatabase();
  try {
    await migrate(db);
    await seed(db);
  } finally {
    await db.close();
  }
}
