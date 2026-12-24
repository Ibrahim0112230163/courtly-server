import { Router } from "express";
import PDFDocument from "pdfkit";
import { authenticate } from "./auth.js";
import { one } from "./db.js";
import { assert, slotStart, uuid } from "./lib.js";

async function accessibleBooking(db, user, id) {
  const booking = await one(
    db,
    `SELECT b.*,b.play_date::text AS play_date,
    c.name AS court_name,c.address,c.owner_id,u.name AS player_name
    FROM bookings b JOIN courts c ON c.id=b.court_id JOIN users u ON u.id=b.player_id
    WHERE b.id=$1 AND ($2='admin' OR ($2='owner' AND c.owner_id=$3) OR ($2='player' AND b.player_id=$3))`,
    [uuid.parse(id), user.role, user.id],
  );
  assert(booking, 404, "Booking not found.");
  return booking;
}
export async function receiptPdf(booking, payment) {
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    info: { Title: "Courtly sandbox payment receipt" },
  });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.rect(0, 0, 595.28, 120).fill("#183f35");
  doc.fillColor("#ffffff").fontSize(30).text("courtly.", 48, 38);
  doc.fontSize(11).text("LESS PLANNING, MORE PLAYING", 48, 78);
  doc.fillColor("#183f35").fontSize(24).text("Payment receipt", 48, 155);
  doc
    .fontSize(10)
    .fillColor("#555555")
    .text("STRIPE SANDBOX - NO REAL MONEY CHARGED");
  doc.moveDown(2);
  const rows = [
    ["Receipt", payment.id],
    ["Booking", booking.id],
    ["Payment recorded", new Date(payment.created_at).toISOString()],
    ["Player", booking.player_name],
    ["Court", booking.court_name],
    ["Address", booking.address],
    [
      "Game time",
      `${booking.play_date}, ${String(booking.hour).padStart(2, "0")}:00 - ${String(booking.hour + 1).padStart(2, "0")}:00 (Asia/Dhaka)`,
    ],
    ["Booking status", booking.status],
    ["Payment status", payment.status],
  ];
  for (const [label, value] of rows) {
    doc.font("Helvetica-Bold").fillColor("#183f35").fontSize(10).text(label);
    doc
      .font("Helvetica")
      .fillColor("#333333")
      .fontSize(11)
      .text(String(value), { width: 499 });
    doc.moveDown(0.6);
  }
  const amount = `${payment.currency.toUpperCase()} ${(payment.amount / 100).toFixed(2)}`;
  doc
    .moveDown()
    .font("Helvetica-Bold")
    .fontSize(18)
    .fillColor("#183f35")
    .text(`Paid: ${amount}`);
  if (payment.status === "refunded") {
    doc
      .fontSize(12)
      .text(`Fully refunded: ${amount}`)
      .text(`Net paid: ${payment.currency.toUpperCase()} 0.00`);
  }
  doc
    .moveDown()
    .font("Helvetica")
    .fontSize(10)
    .fillColor("#555555")
    .text(
      "Generated from a server-verified payment record. This is a sandbox receipt, not a tax invoice. Payment alone does not indicate owner approval.",
    );
  doc.end();
  return done;
}
const stamp = (date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
const escapeText = (text) =>
  String(text)
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
// RFC 5545 limits content lines to 75 octets, without splitting UTF-8 characters.
function fold(line) {
  let result = "",
    size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 75) {
      result += "\r\n ";
      size = 1;
    }
    result += char;
    size += bytes;
  }
  return result;
}
export function bookingCalendar(booking) {
  const start = slotStart(booking.play_date, booking.hour);
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Courtly//Booking Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${booking.id}@courtly`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(new Date(start.getTime() + 3600000))}`,
    `SUMMARY:${escapeText(`Courtly: ${booking.court_name}`)}`,
    `LOCATION:${escapeText(booking.address)}`,
    `DESCRIPTION:${escapeText(`Confirmed court booking ${booking.id}. Game time is in Asia/Dhaka. Check your dashboard for changes or cancellations.`)}`,
    "STATUS:CONFIRMED",
    "BEGIN:VALARM",
    "TRIGGER:-PT1H",
    "ACTION:DISPLAY",
    "DESCRIPTION:Your Courtly game starts in one hour",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}
export function documentRoutes(db) {
  const router = Router();
  router.use(authenticate(db));
  router.get("/:id/receipt", async (req, res) => {
    const booking = await accessibleBooking(db, req.user, req.params.id);
    const payment = await one(
      db,
      "SELECT * FROM payments WHERE booking_id=$1",
      [booking.id],
    );
    assert(payment, 409, "A receipt is available after payment is verified.");
    const pdf = await receiptPdf(booking, payment);
    res.set(
      "Content-Disposition",
      `attachment; filename="courtly-receipt-${booking.id}.pdf"`,
    );
    res.type("application/pdf").send(pdf);
  });
  router.get("/:id/calendar", async (req, res) => {
    const booking = await accessibleBooking(db, req.user, req.params.id);
    assert(
      ["approved", "completed"].includes(booking.status),
      409,
      "Calendar downloads are available after owner approval.",
    );
    res.set(
      "Content-Disposition",
      `attachment; filename="courtly-game-${booking.id}.ics"`,
    );
    res.type("text/calendar").send(bookingCalendar(booking));
  });
  return router;
}
