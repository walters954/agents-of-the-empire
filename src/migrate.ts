import { parseArgs } from "node:util";
import { databaseUrl,openPool } from "./server/pg-pool.ts";
import { loadBlobs, migrate, sameLegacySource } from "./server/migrate.ts";

const {values}=parseArgs({options:{
  "import-blob":{type:"boolean"}, "dry-run":{type:"boolean"}, "verify-source":{type:"boolean"},
}});
const connection=databaseUrl(process.env,true);
if(!connection)throw new Error("Set the unpooled Postgres connection in your environment.");
const pool=openPool(connection,1);
try{
  const importLegacy=values["import-blob"]||values["verify-source"];
  if(importLegacy&&!process.env.BLOB_READ_WRITE_TOKEN)throw new Error("The legacy Blob store is unavailable.");
  const data=importLegacy?await loadBlobs():undefined;
  if(values["verify-source"]){
    if(!data||!await sameLegacySource(pool,data))throw new Error("Source changed.");
    console.log("Verified original storage matches the imported snapshot.");
  }else{
    console.log(await migrate(pool,data,values["dry-run"]));
  }
}catch(error){
  const code=String((error as {code?:string}).code??"");
  console.error("Database operation failed. Check the direct URL, database permissions and source snapshot.",
    /^[A-Z0-9]{5}$/.test(code)?code:"");
  process.exitCode=1;
}finally{await pool.end();}
