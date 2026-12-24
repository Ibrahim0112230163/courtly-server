import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticate, allow } from "./auth.js";
import { one } from "./db.js";
import { assert, courtSchema, dateSchema, uuid } from "./lib.js";
import { validateCourtImage } from "./images.js";

export function courtRoutes(db) {
  const router = Router();
  router.get("/", async (req, res) => {
    const q = z
      .object({
        search: z.string().trim().max(100).default(""),
        sport: z
          .enum(["", "Tennis", "Badminton", "Football", "Basketball", "Padel"])
          .default(""),
        area: z.string().max(80).default(""),
        indoor: z.enum(["", "true", "false"]).default(""),
        sort: z
          .enum(["newest", "price_asc", "price_desc", "name"])
          .default("newest"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        limit: z.coerce.number().int().min(1).max(24).default(6),
      })
      .parse(req.query);
    const params = [`%${q.search}%`, q.sport, q.area, q.indoor];
    const where = `c.deleted_at IS NULL AND u.blocked=false AND
      (c.name ILIKE $1 OR c.area ILIKE $1 OR c.sport ILIKE $1) AND ($2='' OR c.sport=$2)
      AND ($3='' OR c.area=$3) AND ($4='' OR c.indoor::text=$4)`;
    const order = {
      newest: "c.created_at DESC, c.id",
      price_asc: "c.price ASC, c.id",
      price_desc: "c.price DESC, c.id",
      name: "c.name ASC, c.id",
    }[q.sort];
    const count = await one(
      db,
      `SELECT count(*)::int AS total FROM courts c JOIN users u ON u.id=c.owner_id WHERE ${where}`,
      params,
    );
    const { rows } = await db.query(
      `SELECT c.* FROM courts c JOIN users u ON u.id=c.owner_id WHERE ${where} ORDER BY ${order} LIMIT $5 OFFSET $6`,
      [...params, q.limit, (q.page - 1) * q.limit],
    );
    const areas = (
      await db.query(
        `SELECT DISTINCT c.area FROM courts c JOIN users u ON u.id=c.owner_id WHERE c.deleted_at IS NULL AND u.blocked=false ORDER BY c.area`,
      )
    ).rows.map((row) => row.area);
    res.json({
      courts: rows,
      total: count.total,
      page: q.page,
      pages: Math.ceil(count.total / q.limit),
      areas,
    });
  });
  router.get("/mine", authenticate(db), allow("owner"), async (req, res) => {
    res.json({
      courts: (
        await db.query(
          "SELECT * FROM courts WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC",
          [req.user.id],
        )
      ).rows,
    });
  });
  router.get("/:id", async (req, res) => {
    const court = await one(
      db,
      `SELECT c.*, u.name AS owner_name FROM courts c JOIN users u ON u.id=c.owner_id
      WHERE c.id=$1 AND c.deleted_at IS NULL AND u.blocked=false`,
      [uuid.parse(req.params.id)],
    );
    assert(court, 404, "Court not found.");
    res.json({ court });
  });
  router.get("/:id/availability", async (req, res) => {
    const id = uuid.parse(req.params.id);
    const date = dateSchema.parse(req.query.date);
    const court = await one(
      db,
      "SELECT id FROM courts WHERE id=$1 AND deleted_at IS NULL",
      [id],
    );
    assert(court, 404, "Court not found.");
    const { rows } = await db.query(
      "SELECT hour FROM bookings WHERE court_id=$1 AND play_date=$2 AND status<>'cancelled'",
      [id, date],
    );
    res.json({ booked: rows.map((row) => row.hour) });
  });
  router.post("/", authenticate(db), allow("owner"), async (req, res) => {
    const c = courtSchema.parse(req.body);
    await validateCourtImage(db, c.image, req.user.id);
    const court = await one(
      db,
      `INSERT INTO courts(id,owner_id,name,sport,area,address,description,price,image,amenities,indoor,open_hour,close_hour)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [
        randomUUID(),
        req.user.id,
        c.name,
        c.sport,
        c.area,
        c.address,
        c.description,
        c.price,
        c.image,
        c.amenities,
        c.indoor,
        c.open_hour,
        c.close_hour,
      ],
    );
    res.status(201).json({ court });
  });
  router.put("/:id", authenticate(db), allow("owner"), async (req, res) => {
    const c = courtSchema.parse(req.body);
    await validateCourtImage(db, c.image, req.user.id);
    const court = await one(
      db,
      `UPDATE courts SET name=$3,sport=$4,area=$5,address=$6,description=$7,price=$8,image=$9,
      amenities=$10,indoor=$11,open_hour=$12,close_hour=$13 WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL RETURNING *`,
      [
        uuid.parse(req.params.id),
        req.user.id,
        c.name,
        c.sport,
        c.area,
        c.address,
        c.description,
        c.price,
        c.image,
        c.amenities,
        c.indoor,
        c.open_hour,
        c.close_hour,
      ],
    );
    assert(court, 404, "Court not found or not owned by you.");
    res.json({ court });
  });
  router.delete("/:id", authenticate(db), allow("owner"), async (req, res) => {
    await db.transaction(async (tx) => {
      const court = await one(
        tx,
        "SELECT * FROM courts WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE",
        [uuid.parse(req.params.id), req.user.id],
      );
      assert(court, 404, "Court not found or not owned by you.");
      const active = await one(
        tx,
        "SELECT id FROM bookings WHERE court_id=$1 AND status IN ('pending','paid','approved') LIMIT 1",
        [court.id],
      );
      assert(
        !active,
        409,
        "Resolve active bookings before deleting this court.",
      );
      await tx.query("UPDATE courts SET deleted_at=now() WHERE id=$1", [
        court.id,
      ]);
    });
    res.status(204).end();
  });
  return router;
}
