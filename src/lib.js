import { z } from "zod";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function assert(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}
export const uuid = z.string().uuid();
export const roleSchema = z.enum(["player", "owner", "admin"]);
export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters.")
  .max(72)
  .refine(
    (value) => Buffer.byteLength(value, "utf8") <= 72,
    "Password must be at most 72 UTF-8 bytes.",
  );
export const registrationSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    email: z.email().toLowerCase().max(254),
    password: passwordSchema,
  })
  .strict();
export const courtSchema = z
  .object({
    name: z.string().trim().min(3).max(100),
    sport: z.enum(["Tennis", "Badminton", "Football", "Basketball", "Padel"]),
    area: z.string().trim().min(2).max(80),
    address: z.string().trim().min(5).max(200),
    description: z.string().trim().min(30).max(3000),
    price: z.number().int().min(500).max(100000),
    image: z
      .string()
      .max(2000)
      .refine(
        (v) =>
          /^https:\/\/images\.unsplash\.com\/[^\s]+$/.test(v) ||
          /^\/api\/images\/[0-9a-f-]{36}$/.test(v),
        "Upload a photo or use an images.unsplash.com image URL.",
      ),
    amenities: z.array(z.string().trim().min(2).max(40)).max(8),
    indoor: z.boolean(),
    open_hour: z.number().int().min(0).max(22),
    close_hour: z.number().int().min(1).max(23),
  })
  .strict()
  .refine(
    (v) => v.close_hour > v.open_hour,
    "Closing time must be after opening time.",
  );
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const date = new Date(v + "T00:00:00Z");
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v
    );
  }, "Enter a valid date.");
export const slotSchema = z
  .object({
    play_date: dateSchema,
    hour: z.number().int().min(0).max(22),
    notes: z.string().trim().max(500).default(""),
  })
  .strict();
// All venues use Asia/Dhaka (UTC+06:00); the browser timezone is irrelevant.
export function slotStart(date, hour) {
  return new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+06:00`);
}
export function validateSlot(court, date, hour) {
  const start = slotStart(date, hour).getTime();
  assert(
    start > Date.now() + 60 * 60 * 1000,
    400,
    "Book at least one hour before play.",
  );
  assert(
    start < Date.now() + 90 * 86400000,
    400,
    "Bookings open up to 90 days ahead.",
  );
  assert(
    hour >= court.open_hour && hour < court.close_hour,
    400,
    "The court is closed at that time.",
  );
}
export function safeUser(user) {
  const { id, name, email, role, blocked, created_at } = user;
  return { id, name, email, role, blocked, created_at };
}
