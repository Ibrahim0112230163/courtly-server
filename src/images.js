import express, { Router } from "express";
import { randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import sharp from "sharp";
import { authenticate, allow } from "./auth.js";
import { one } from "./db.js";
import { assert, uuid } from "./lib.js";

export const uploadedImagePattern = /^\/api\/images\/[0-9a-f-]{36}$/;
export async function validateCourtImage(db, image, ownerId) {
  if (!uploadedImagePattern.test(image)) return;
  const row = await one(
    db,
    "SELECT id FROM court_images WHERE id=$1 AND owner_id=$2",
    [uuid.parse(image.split("/").at(-1)), ownerId],
  );
  assert(row, 400, "Choose a photo uploaded by your account.");
}

export function imageRoutes(db) {
  const router = Router();
  router.get("/:id", async (req, res) => {
    const row = await one(db, "SELECT data FROM court_images WHERE id=$1", [
      uuid.parse(req.params.id),
    ]);
    assert(row, 404, "Photo not found.");
    res.set("Cache-Control", "public, max-age=86400, immutable");
    res.type("image/webp").send(Buffer.from(row.data));
  });
  router.post(
    "/",
    authenticate(db),
    allow("owner"),
    rateLimit({
      windowMs: 60000,
      limit: 10,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      keyGenerator: (req) => req.user.id,
      message: {
        message: "Please wait a minute before uploading more photos.",
      },
    }),
    express.raw({
      type: ["image/jpeg", "image/png", "image/webp"],
      limit: "5mb",
    }),
    async (req, res) => {
      assert(
        Buffer.isBuffer(req.body) && req.body.length,
        400,
        "Choose a JPEG, PNG or WebP photo up to 5 MB.",
      );
      let data;
      try {
        const input = sharp(req.body, {
          limitInputPixels: 20000000,
          failOn: "warning",
        });
        const metadata = await input.metadata();
        assert(
          ["jpeg", "png", "webp"].includes(metadata.format) && !metadata.pages,
          400,
          "Choose a still JPEG, PNG or WebP photo.",
        );
        // Re-encoding strips EXIF/GPS metadata and prevents serving supplied bytes.
        data = await input
          .rotate()
          .resize(1600, 1200, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer();
      } catch {
        assert(
          false,
          400,
          "This photo could not be read. Use a still JPEG, PNG or WebP up to 20 megapixels.",
        );
      }
      assert(
        data.length <= 1048576,
        400,
        "This photo is too detailed. Try a smaller image.",
      );
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
          req.user.id,
        ]);
        // Clean abandoned uploads before enforcing the per-owner storage quota.
        await tx.query(
          `DELETE FROM court_images i WHERE owner_id=$1 AND created_at<now()-interval '1 day'
        AND NOT EXISTS(SELECT 1 FROM courts c WHERE c.image='/api/images/' || i.id::text)`,
          [req.user.id],
        );
        const usage = await one(
          tx,
          "SELECT coalesce(sum(octet_length(data)),0)::int AS bytes FROM court_images WHERE owner_id=$1",
          [req.user.id],
        );
        assert(
          usage.bytes + data.length <= 20 * 1048576,
          409,
          "Photo storage is full. Remove unused photos or try again after a day.",
        );
        await tx.query(
          "INSERT INTO court_images(id,owner_id,data) VALUES($1,$2,$3)",
          [id, req.user.id, data],
        );
      });
      res.status(201).json({ image: `/api/images/${id}` });
    },
  );
  router.delete("/:id", authenticate(db), allow("owner"), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const deleted = await one(
      db,
      `DELETE FROM court_images WHERE id=$1 AND owner_id=$2
      AND NOT EXISTS(SELECT 1 FROM courts WHERE image=$3) RETURNING id`,
      [id, req.user.id, `/api/images/${id}`],
    );
    assert(deleted, 409, "Only your unused photos can be removed.");
    res.status(204).end();
  });
  return router;
}
