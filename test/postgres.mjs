// Run each integration suite in a fresh database. Never use a configured
// database URL, an existing cluster or a TCP listener.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { tsImport } from "tsx/esm/api";

const root = fileURLToPath(new URL("../", import.meta.url));
const suites = ["src", "src/server"].flatMap(folder =>
  readdirSync(join(root, folder), {withFileTypes:true})
    .filter(file => file.isFile() && /^pg-.*\.test\.ts$/.test(file.name))
    .map(file => join(folder, file.name))).sort();
if (!suites.length) throw new Error("No Postgres integration tests found.");
const {gameSchema} = await tsImport("../src/server/pg-schema.ts", import.meta.url);
const {insightsSchema} = await tsImport("../src/server/pg-insights.ts", import.meta.url);

const directory = mkdtempSync("/tmp/empire-pg.");
const data = join(directory, "data");
const port = 5461;
const user = "empire_test";
// Child processes see no provider secrets, PG service settings or other
// connection variables from a local .env or the caller's environment.
const env = {PATH:process.env.PATH, HOME:directory, TMPDIR:directory, LC_ALL:"C"};
const options = {cwd:root, env, encoding:"utf8", stdio:["ignore","pipe","pipe"]};
let bin = "";
try { bin = execFileSync("pg_config", ["--bindir"], options).trim(); }
catch { /* A Postgres installation can also expose the tools on PATH directly. */ }
function run(tool, ...args) {
  const executable = bin && existsSync(join(bin,tool)) ? join(bin,tool) : tool;
  execFileSync(executable, args, options);
}
async function query(database, sql) {
  const client = new Client({host:directory, port, user, database, ssl:false, connectionTimeoutMillis:5000});
  try {
    await client.connect();
    await client.query(sql);
  } finally { await client.end(); }
}

let child, interrupted = false;
for (const signal of ["SIGINT","SIGTERM","SIGHUP"]) {
  process.on(signal, () => {
    interrupted = true;
    process.exitCode = signal === "SIGINT" ? 130 : 1;
    child?.kill("SIGTERM");
  });
}

try {
  chmodSync(directory, 0o700);
  run("initdb", "-D", data, "--no-instructions", "--auth-local=trust", "--auth-host=reject",
    "--encoding=UTF8", "--locale=C", "--username="+user);
  run("pg_ctl", "-D", data, "-l", join(directory,"server.log"), "-w", "-t", "30",
    "-o", `-k ${directory} -p ${port} -c listen_addresses='' -c unix_socket_permissions=0700`, "start");
  for (const [index,suite] of suites.entries()) {
    if (interrupted) break;
    const database = "empire_test_"+index;
    await query("postgres", "CREATE DATABASE "+database);
    // Leave schema_versions empty so migration tests can exercise a first run.
    await query(database, gameSchema+"\n"+insightsSchema);
    const url = new URL(`postgresql://${user}@localhost/${database}`);
    url.searchParams.set("host",directory);
    url.searchParams.set("port",String(port));
    if (interrupted) break;
    console.log("\nPostgres · "+suite);
    child = spawn(process.execPath, ["--import","tsx","--test",suite], {
      cwd:root, stdio:"inherit", env:{...env, EMPIRE_TEST_DATABASE_URL:url.href},
    });
    const [code] = await once(child,"exit");
    child = undefined;
    if (code !== 0 && !interrupted) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  const pid = join(data, "postmaster.pid");
  if (existsSync(pid)) {
    try { run("pg_ctl", "-D", data, "-w", "-t", "20", "-m", "fast", "stop"); }
    catch {
      if (existsSync(pid)) run("pg_ctl", "-D", data, "-w", "-t", "20", "-m", "immediate", "stop");
    }
  }
  if (existsSync(pid)) throw new Error("Temporary Postgres is still running in "+directory);
  rmSync(directory, {recursive:true, force:true, maxRetries:3});
}
