"use strict";

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = __dirname;
const PORTS = [3000, 3001, 3002];

function fetchInfo(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/info",
        timeout: 700,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (_error) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

function isOurServer(info) {
  return Boolean(info && typeof info.joinUrl === "string" && info.joinUrl.includes("play.html"));
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = require("net").createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "0.0.0.0");
  });
}

async function findRunningPort() {
  for (const port of PORTS) {
    const info = await fetchInfo(port);
    if (isOurServer(info)) return port;
  }
  return null;
}

async function choosePort() {
  for (const port of PORTS) {
    if (await portFree(port)) return port;
  }
  return null;
}

function ensureDependencies() {
  if (fs.existsSync(path.join(ROOT, "node_modules", "express"))) return;
  const result = spawnSync("npm", ["install"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("Could not install the live game dependencies.");
  }
}

async function main() {
  if (process.env.PORT) {
    const child = spawn(process.execPath, ["server.js"], {
      cwd: ROOT,
      env: process.env,
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      process.exit(code || 0);
    });
    return;
  }

  const running = await findRunningPort();
  if (running) {
    const info = await fetchInfo(running);
    console.log(`Guessing Games Live already running`);
    console.log(`Host screen:  http://localhost:${running}/host.html`);
    console.log(`Player join:  http://localhost:${running}/play.html`);
    if (info && info.joinUrl) console.log(`Phone join:   ${info.joinUrl}`);
    return;
  }

  ensureDependencies();
  const port = await choosePort();
  if (!port) {
    throw new Error("Could not find a free port for the live game server.");
  }

  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || process.env.HOST_PASSWORD || "host",
    },
    stdio: "inherit",
  });

  child.on("exit", (code) => {
    process.exit(code || 0);
  });
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
