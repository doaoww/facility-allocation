"use strict";
const fs = require("fs");
const path = require("path");
const { connect, migrate } = require("../server/db");
const { seedIfEmpty, seedExtrasIfMissing } = require("../server/seed");
const { importSources } = require("../server/realSchedule");

async function main() {
  const envFile = path.join(__dirname, "..", ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const db = await connect();
  try {
    await migrate(db);
    await seedIfEmpty(db, Date.now());
    await seedExtrasIfMissing(db, Date.now());
    const dir = path.join(__dirname, "..", "data", "imports");
    const result = await importSources(db,
      fs.readFileSync(path.join(dir, "classrooms_updated.csv"), "utf8"),
      fs.readFileSync(path.join(dir, "occupied_rooms.csv"), "utf8"),
      new Date().toISOString().slice(0, 10), "2027-06-30");
    const rooms = (await db.query("SELECT count(1)::int AS n FROM facilities WHERE id LIKE 'REAL-%'")).rows[0].n;
    const slots = (await db.query("SELECT count(1)::int AS n FROM recurring_room_schedule WHERE source='occupied_rooms.csv'")).rows[0].n;
    console.log(JSON.stringify({ ...result, verifiedRooms: rooms, verifiedSlots: slots }));
  } finally { await db.close(); }
}

main().catch(e => { console.error("Real schedule import failed:", e.message); process.exitCode = 1; });
