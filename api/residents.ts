import { timingSafeEqual } from 'node:crypto';
import { gameStore } from '../src/server/runtime.ts';
import { PgStore } from '../src/server/postgres.ts';
import { runResidents } from '../src/server/resident-worker.ts';
import { startMind } from '../src/server/resident-mind.ts';

// No parameters, credentials or operational figures in the response. Vercel
// Cron sets the Authorization header from CRON_SECRET on production calls.
export default {
  async fetch(req:Request){
    const {CRON_SECRET,AI_GATEWAY_API_KEY,VERCEL_ENV,VERCEL_PROJECT_PRODUCTION_URL}=process.env;
    const auth=Buffer.from(req.headers.get('authorization')??'');
    const expected=Buffer.from(`Bearer ${CRON_SECRET}`);
    if(req.method!=='GET'||!CRON_SECRET||auth.length!==expected.length||!timingSafeEqual(auth,expected))
      return new Response(null,{status:403});
    if(VERCEL_ENV!=='production'||!AI_GATEWAY_API_KEY||!VERCEL_PROJECT_PRODUCTION_URL||!(gameStore instanceof PgStore))return new Response(null,{status:503});
    try{
      await runResidents(gameStore.pool,{key:AI_GATEWAY_API_KEY,think:startMind('https://'+VERCEL_PROJECT_PRODUCTION_URL,CRON_SECRET),
        trace:entry=>console.log(JSON.stringify(entry))});
      return new Response(null,{status:204});
    }catch(error){
      console.error(JSON.stringify({event:'resident-worker-failed',code:String((error as {code?:string}).code??'unknown')}));
      return new Response(null,{status:503});
    }
  },
};
