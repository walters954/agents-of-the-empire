// Database integration tests only run against a disposable local cluster.
// Reject connection string options that could redirect the driver elsewhere.
export function testDatabase():string|undefined {
  const value=process.env.EMPIRE_TEST_DATABASE_URL;
  if(!value)return;
  const url=new URL(value);
  const socket=url.searchParams.get("host");
  if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||
    !/^\/empire_test_[a-z0-9_]+$/.test(url.pathname)||url.password||url.hash||
    [...url.searchParams.keys()].some(k=>!["host","port"].includes(k)||url.searchParams.getAll(k).length!==1)||
    (socket!==null&&!/^\/(?:private\/)?tmp\/empire-pg\.[a-zA-Z0-9]+$/.test(socket))||
    (url.searchParams.has("port")&&!/^\d{1,5}$/.test(url.searchParams.get("port")!)))
    throw new Error("Use the disposable local Postgres test cluster.");
  return value;
}
