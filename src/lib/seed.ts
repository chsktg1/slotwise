import { pool } from "./db";
import { SCHEMA_SQL } from "./schema";

/** Seed one demo business: a salon with two stylists, Mon-Sat 9:00-17:00. */
async function main(): Promise<void> {
  await pool.query(SCHEMA_SQL);
  await pool.query(`DELETE FROM businesses WHERE slug = 'demo-salon'`);
  const biz = await pool.query(
    `INSERT INTO businesses (name, slug, timezone)
     VALUES ('Demo Salon', 'demo-salon', 'America/New_York') RETURNING id`,
  );
  const businessId = Number(biz.rows[0].id);
  const svc = await pool.query(
    `INSERT INTO services (business_id, name, duration_minutes, price_cents)
     VALUES ($1, 'Haircut', 60, 4500), ($1, 'Consultation', 30, 0)
     RETURNING id, name`,
    [businessId],
  );
  const res = await pool.query(
    `INSERT INTO resources (business_id, name) VALUES ($1, 'Alex'), ($1, 'Jordan')
     RETURNING id`,
    [businessId],
  );
  for (const r of res.rows) {
    for (let weekday = 1; weekday <= 6; weekday++) {
      await pool.query(
        `INSERT INTO availability_windows (resource_id, weekday, start_time, end_time)
         VALUES ($1, $2, '09:00', '17:00')`,
        [r.id, weekday],
      );
    }
  }
  console.log(
    `seeded business ${businessId} with services ${svc.rows
      .map((s: { id: number }) => s.id)
      .join(", ")} and resources ${res.rows.map((r: { id: number }) => r.id).join(", ")}`,
  );
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
