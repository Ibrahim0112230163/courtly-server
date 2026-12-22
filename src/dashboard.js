import { Router } from "express";
import { z } from "zod";
import { authenticate, allow } from "./auth.js";
import { one } from "./db.js";
import { assert, roleSchema, uuid } from "./lib.js";

export function dashboardRoutes(db) {
  const router = Router();
  router.use(authenticate(db));
  router.get("/stats", async (req, res) => {
    const role = req.user.role;
    const params = role === "admin" ? [] : [req.user.id];
    const where =
      role === "admin"
        ? "true"
        : role === "owner"
          ? "c.owner_id=$1"
          : "b.player_id=$1";
    const stats = await one(
      db,
      `SELECT count(*)::int AS total_bookings,
      count(*) FILTER(WHERE b.status IN ('paid','approved'))::int AS upcoming,
      count(*) FILTER(WHERE b.status='pending')::int AS pending,
      count(*) FILTER(WHERE b.status='completed')::int AS completed,
      coalesce(sum(b.amount) FILTER(WHERE b.payment_status='paid'),0)::int AS total_paid
      FROM bookings b JOIN courts c ON c.id=b.court_id WHERE ${where}`,
      params,
    );
    const courts = await one(
      db,
      `SELECT count(*)::int AS total FROM courts WHERE deleted_at IS NULL ${role === "owner" ? "AND owner_id=$1" : ""}`,
      role === "owner" ? params : [],
    );
    const monthly = (
      await db.query(
        `SELECT to_char(b.created_at,'YYYY-MM') AS month, count(*)::int AS bookings,
      coalesce(sum(b.amount) FILTER(WHERE b.payment_status='paid'),0)::int AS revenue
      FROM bookings b JOIN courts c ON c.id=b.court_id WHERE ${where} AND b.created_at>now()-interval '6 months'
      GROUP BY 1 ORDER BY 1`,
        params,
      )
    ).rows;
    let totalUsers;
    if (role === "admin")
      totalUsers = (await one(db, "SELECT count(*)::int AS total FROM users"))
        .total;
    res.json({
      ...stats,
      total_courts: courts.total,
      total_users: totalUsers,
      monthly,
    });
  });
  router.get("/users", allow("admin"), async (req, res) => {
    res.json({
      users: (
        await db.query(
          "SELECT id,name,email,role,blocked,created_at FROM users ORDER BY created_at DESC",
        )
      ).rows,
    });
  });
  router.patch("/users/:id", allow("admin"), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const changes = z
      .object({ role: roleSchema.optional(), blocked: z.boolean().optional() })
      .strict()
      .refine(
        (v) => v.role !== undefined || v.blocked !== undefined,
        "Provide a role or blocked status.",
      )
      .parse(req.body);
    assert(
      id !== req.user.id,
      409,
      "You cannot change your own admin permissions.",
    );
    const user = await db.transaction(async (tx) => {
      const current = await one(
        tx,
        "SELECT * FROM users WHERE id=$1 FOR UPDATE",
        [id],
      );
      assert(current, 404, "User not found.");
      if (changes.role && changes.role !== current.role) {
        const courts = await one(
          tx,
          "SELECT id FROM courts WHERE owner_id=$1 AND deleted_at IS NULL LIMIT 1",
          [id],
        );
        const booking = await one(
          tx,
          `SELECT b.id FROM bookings b JOIN courts c ON c.id=b.court_id
          WHERE (b.player_id=$1 OR c.owner_id=$1) AND b.status IN ('pending','paid','approved') LIMIT 1`,
          [id],
        );
        assert(
          !courts && !booking,
          409,
          "Resolve active courts and bookings before changing this role.",
        );
      }
      return one(
        tx,
        `UPDATE users SET role=coalesce($2,role),blocked=coalesce($3,blocked),session_version=session_version+1
        WHERE id=$1 RETURNING id,name,email,role,blocked,created_at`,
        [id, changes.role ?? null, changes.blocked ?? null],
      );
    });
    res.json({ user });
  });
  router.get("/payments", allow("admin"), async (req, res) => {
    res.json({
      payments: (
        await db.query(`SELECT p.*,c.name AS court_name,u.name AS player_name,u.email
      FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN courts c ON c.id=b.court_id JOIN users u ON u.id=b.player_id
      ORDER BY p.created_at DESC`)
      ).rows,
    });
  });
  return router;
}
