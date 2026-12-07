"use strict";
const { parseCsv } = require("./timetable");
const DAYS = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7 };
const rows = text => { const a = parseCsv(text); if (!a.length) return []; const h = a[0].map(x => x.trim().toLowerCase()); return a.slice(1).map(r => Object.fromEntries(h.map((k,i)=>[k,(r[i]||"").trim()]))); };
const minute = s => { const m=/^(\d{1,2}):(\d{2})$/.exec(s); return m && +m[1]<24 && +m[2]<60 ? +m[1]*60 + +m[2] : null; };
function parseSources(classroomsCsv, occupiedCsv, startDate, endDate) {
 const rooms=[], slots=[], errors=[], names=new Set();
 for(const [i,r] of rows(classroomsCsv).entries()) { const name=(r.classroom||"").toUpperCase(),capacity=Number(r.seats),floor=Number(r.floor); if(!name||!Number.isInteger(capacity)||capacity<1||!Number.isInteger(floor)||!r.block||!r.type){errors.push({source:"classrooms",row:i+2,message:"Invalid classroom row."});continue;} const typ=r.type.toLowerCase(); rooms.push({name,capacity,floor,building:`Block ${r.block.toUpperCase()}`,type:/lab/.test(typ)?"Laboratory":/conference|meeting/.test(typ)?"Conference Room":/classroom|lecture/.test(typ)?"Classroom":"Other",equipment:(r.equipment||"").split(",").map(x=>x.trim()).filter(Boolean)}); names.add(name); }
 for(const [i,r] of rows(occupiedCsv).entries()) { const room=(r.classroom||"").toUpperCase(),weekday=DAYS[(r.day||"").toLowerCase()],pair=(r.hour||"").split("-").map(x=>x.trim()),startMinute=minute(pair[0]||""),endMinute=minute(pair[1]||""); if(!names.has(room)||!weekday||startMinute==null||endMinute==null||endMinute<=startMinute){errors.push({source:"occupied_rooms",row:i+2,message:`Invalid slot or unknown room ${room}.`});continue;} slots.push({key:`${room}:${weekday}:${startMinute}:${endMinute}`,room,weekday,startMinute,endMinute,startDate,endDate}); }
 return {rooms,slots,errors};
}
async function importSources(db, classroomsCsv, occupiedCsv, startDate, endDate) {
  const parsed = parseSources(classroomsCsv, occupiedCsv, startDate, endDate);
  await db.tx(async t => {
    const fp=[];
    const fvalues=parsed.rooms.map((r,i)=>{const n=i*5;fp.push(r.name,r.type,r.building,r.floor,r.capacity);return `('REAL-'||upper($${n+1}),$${n+1},$${n+2},$${n+3},$${n+4},$${n+5},'Active')`;});
    const saved=(await t.query(`INSERT INTO facilities(id,name,type,building,floor,capacity,status) VALUES ${fvalues.join(",")}
      ON CONFLICT (lower(name)) DO UPDATE SET type=EXCLUDED.type,building=EXCLUDED.building,floor=EXCLUDED.floor,capacity=EXCLUDED.capacity RETURNING id,name`,fp)).rows;
    const roomIds=new Map(saved.map(r=>[r.name.toUpperCase(),r.id]));
    const equipment=[...new Set(parsed.rooms.flatMap(r=>r.equipment))];
    if(equipment.length){const ep=[];const ev=equipment.map((e,i)=>{ep.push(e);return `($${i+1})`;});await t.query(`INSERT INTO equipment(name) VALUES ${ev.join(",")} ON CONFLICT (lower(name)) DO NOTHING`,ep);}
    const links=parsed.rooms.flatMap(r=>r.equipment.map(e=>[r.name,e]));
    for(let offset=0;offset<links.length;offset+=500){const batch=links.slice(offset,offset+500),lp=[];const lv=batch.map(([r,e],i)=>{const n=i*2;lp.push(r,e);return `($${n+1},$${n+2})`;});await t.query(`INSERT INTO facility_equipment(facility_id,equipment_id) SELECT f.id,e.id FROM (VALUES ${lv.join(",")}) v(room,equipment) JOIN facilities f ON lower(f.name)=lower(v.room) JOIN equipment e ON lower(e.name)=lower(v.equipment) ON CONFLICT DO NOTHING`,lp);}
    await t.query("DELETE FROM recurring_room_schedule WHERE source='occupied_rooms.csv'");
    const slots = [...new Map(parsed.slots.map(s => [s.key, s])).values()];
    for (let offset = 0; offset < slots.length; offset += 500) {
      const batch = slots.slice(offset, offset + 500), params = [];
      const values = batch.map((s, i) => {
        const n = i * 7; params.push(s.key, roomIds.get(s.room), s.weekday, s.startMinute, s.endMinute, s.startDate, s.endDate);
        return `($${n+1},$${n+2},$${n+3},$${n+4},$${n+5},$${n+6},$${n+7},'occupied_rooms.csv')`;
      });
      await t.query(`INSERT INTO recurring_room_schedule(schedule_key,facility_id,weekday,start_minute,end_minute,start_date,end_date,source) VALUES ${values.join(",")}
        ON CONFLICT(schedule_key) DO UPDATE SET start_date=EXCLUDED.start_date,end_date=EXCLUDED.end_date`, params);
    }
  });
  return {rooms:parsed.rooms.length,slots:parsed.slots.length,errors:parsed.errors};
}
module.exports={parseSources,importSources};
