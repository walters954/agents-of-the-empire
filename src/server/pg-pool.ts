import { Pool, type PoolClient } from "pg";
import { ApiError } from "../arena/protocol.ts";

// The Vercel integration uses a NEON_ prefix. The owner's Neon CLI export
// uses the ordinary variable names. Never put a connection URL in an error.
export function databaseUrl(env:NodeJS.ProcessEnv, direct=false){
  const configured=direct ? env.NEON_DATABASE_URL_UNPOOLED || env.DATABASE_URL_UNPOOLED || env.NEON_POSTGRES_URL_NON_POOLING :
    env.NEON_DATABASE_URL || env.DATABASE_URL || env.NEON_POSTGRES_URL;
  return configured?.trim() || undefined;
}
export function openPool(connection:string, max=5){
  let url:URL;
  try {url=new URL(connection);}catch{throw new Error("Invalid database configuration.");}
  if(!["postgresql:","postgres:"].includes(url.protocol))throw new Error("Use a Postgres connection URL.");
  const local=["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  if(!local)url.searchParams.set("sslmode","verify-full");
  const pool=new Pool({
    connectionString:url.toString(),enableChannelBinding:!local,
    max,connectionTimeoutMillis:10_000,idleTimeoutMillis:5000,allowExitOnIdle:true,
    application_name:"agents-of-the-empire",
  });
  // The next call replaces a disconnected idle client after autosuspend.
  pool.on("error",()=>console.warn("Database connection closed while idle."));
  return pool;
}

// All callbacks are database-only, with no external requests. Row versions
// also protect the game from retries after a transport error.
export async function transaction<T>(pool:Pool,work:(client:PoolClient)=>Promise<T>):Promise<T>{
  for(let attempt=0;attempt<6;attempt++){
    const client=await pool.connect();
    let broken=false;
    try{
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const result=await work(client);
      await client.query("COMMIT");
      return result;
    }catch(err){
      await client.query("ROLLBACK").catch(()=>{broken=true;});
      const code=(err as {code?:string}).code;
      if(code!=="40001"&&code!=="40P01"&&code!=="23505")throw err;
      // A racing credential, player or ticket creation can hit a unique
      // constraint before Postgres detects the serialization conflict.
      if(attempt===5&&code==="23505")throw new ApiError(409,"This player or invitation changed. Check status.");
    }finally{client.release(broken);}
    await new Promise(resolve=>setTimeout(resolve,10*(attempt+1)+Math.random()*20));
  }
  throw new ApiError(503,"The arena is busy. Please check status before retrying.");
}
