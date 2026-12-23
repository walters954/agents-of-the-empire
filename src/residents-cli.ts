import { cancelLegacy, legacyGames } from "./server/legacy-minimax.ts";
import { databaseUrl, openPool } from './server/pg-pool.ts';
import { budgetReport } from './server/resident-budget.ts';
import { runResidents } from './server/resident-worker.ts';
import { startMind } from './server/resident-mind.ts';
import { residentSchedule, residents } from './arena/residents.ts';

async function main(){
  const [command='status',value,flag]=process.argv.slice(2);
  if(command==='help'){
    console.log('npm run residents -- status | pause | enable --confirm | cap USD --confirm | tick --confirm | legacy | cancel-legacy ID:VERSION --confirm');
    return;
  }
  const url=databaseUrl(process.env);
  if(!url)throw new Error('Database required.');
  const pool=openPool(url);
  try{
    if(command==='legacy'){console.table(await legacyGames(pool,Date.now()));return;}
    if(command==='cancel-legacy'&&flag==='--confirm'){
      await cancelLegacy(pool,value,Date.now());
      console.log('Recorded no contest.');
      return;
    }
    if(command==='pause')await pool.query('UPDATE empire.resident_control SET enabled=false');
    else if(command==='enable'&&value==='--confirm')await pool.query('UPDATE empire.resident_control SET enabled=true');
    else if(command==='cap'&&flag==='--confirm'&&/^\d{1,4}(\.\d{1,2})?$/.test(value)&&Number(value)<=1000)
      await pool.query('UPDATE empire.resident_control SET daily_cap=$1',[value]);
    else if(command==='tick'&&value==='--confirm')await runResidents(pool,{key:process.env.AI_GATEWAY_API_KEY??'',
      think:startMind(process.env.EMPIRE_ORIGIN??'http://localhost:3000',process.env.CRON_SECRET??'')});
    else if(command!=='status')throw new Error('Invalid command.');
    const now=Date.now();
    const {rows:[control]}=await pool.query('SELECT enabled,daily_cap FROM empire.resident_control');
    const {rows:jobs}=await pool.query('SELECT job,status,attempts,updated_at FROM empire.resident_jobs ORDER BY updated_at DESC LIMIT 20');
    const {rows:games}=await pool.query(`SELECT id,azure,ember,summary->>'residentStatus' AS status,summary->>'index' AS turn
      FROM empire.matches WHERE NOT finished AND summary ? 'resident' ORDER BY updated_at`);
    console.log(JSON.stringify({control,residents,next:residentSchedule(now),usage:await budgetReport(pool,now),games,jobs},null,2));
  }finally{await pool.end();}
}
main().catch(()=>{console.error('Resident operation failed. Check command, database configuration and migration. See npm run residents -- help.');process.exitCode=1;});
