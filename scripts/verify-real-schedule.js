"use strict";
const fs=require("fs"),path=require("path");
const {connect}=require("../server/db");
const {parseSources}=require("../server/realSchedule");
async function main(){
 const root=path.join(__dirname,".."); if(fs.existsSync(path.join(root,".env"))) process.loadEnvFile(path.join(root,".env"));
 const dir=path.join(root,"data","imports"), rooms=fs.readFileSync(path.join(dir,"classrooms_updated.csv"),"utf8"), occupied=fs.readFileSync(path.join(dir,"occupied_rooms.csv"),"utf8");
 const source=parseSources(rooms,occupied,"2026-12-07","2027-06-30"), db=await connect();
 try { const r=await db.query("SELECT count(1)::int AS n FROM facilities WHERE name=ANY($1::text[])",[source.rooms.map(x=>x.name)]);
  const s=await db.query("SELECT count(1)::int AS n FROM recurring_room_schedule WHERE source='occupied_rooms.csv'");
  console.log(JSON.stringify({matchedClassrooms:r.rows[0].n,expectedClassrooms:source.rooms.length,weeklySlots:s.rows[0].n,expectedSlots:source.slots.length}));
 } finally { await db.close(); }
}
main().catch(e=>{console.error("Verification failed:",e.code||e.message);process.exitCode=1;});
