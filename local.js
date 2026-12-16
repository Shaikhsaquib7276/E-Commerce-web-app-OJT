// Dedicated local development replica set. Never touches the system MongoDB service.
const { spawn } = require("node:child_process"),
  fs = require("node:fs"),
  path = require("node:path"),
  { MongoClient } = require("mongodb");
async function local() {
  const dir = path.resolve("data/local-rs");
  fs.mkdirSync(dir, { recursive: true });
  const winRoot = path.join(
    process.env.ProgramFiles || "C:/Program Files",
    "MongoDB",
    "Server",
  );
  const binary =
    process.env.MONGOD_PATH ||
    (process.platform === "win32" && fs.existsSync(winRoot)
      ? path.join(
          winRoot,
          fs.readdirSync(winRoot).sort().at(-1),
          "bin",
          "mongod.exe",
        )
      : "mongod");
  const child = spawn(
    binary,
    [
      "--dbpath",
      dir,
      "--port",
      "27018",
      "--bind_ip",
      "127.0.0.1",
      "--replSet",
      "rs0",
      "--logpath",
      path.join(dir, "mongod.log"),
      "--logappend",
      ...(process.platform === "win32" ? [] : ["--nounixsocket"]),
    ],
    { stdio: "inherit" },
  );
  child.on("error", () => {
    console.error("Install MongoDB Community Server or set MONGOD_PATH.");
    process.exit(1);
  });
  child.on("exit", () => process.exit(child.exitCode || 0));
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill());
  const c = new MongoClient(
    "mongodb://127.0.0.1:27018/?directConnection=true",
    { serverSelectionTimeoutMS: 20000 },
  );
  try {
    await c.connect();
    const admin = c.db("admin");
    const config = await admin.command({ getCmdLineOpts: 1 });
    if (path.resolve(config.parsed.storage.dbPath) !== dir)
      throw Error("Port 27018 is already in use");
    if (!(await admin.command({ hello: 1 })).setName) {
      try {
        await admin.command({
          replSetInitiate: {
            _id: "rs0",
            members: [{ _id: 0, host: "127.0.0.1:27018" }],
          },
        });
      } catch (e) {
        if (e.code !== 23) throw e;
      }
    }
    for (let i = 0; i < 80; i++) {
      if ((await admin.command({ hello: 1 })).isWritablePrimary) {
        console.log(
          "Local MongoDB ready on port 27018. Keep this terminal open.",
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw Error("Replica set election timed out");
  } catch (e) {
    console.error(e.message);
    child.kill();
  } finally {
    await c.close();
  }
}
local();
