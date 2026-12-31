"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const QRCode = require("qrcode");
const { Server } = require("socket.io");
const { Game } = require("./lib/game");

const ROOT = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const questions = JSON.parse(fs.readFileSync(path.join(ROOT, "questions.json"), "utf8"));

const PORT = Number(process.env.PORT) || config.port || 3000;
const HOST_PASSWORD = process.env.ADMIN_PASSWORD || process.env.HOST_PASSWORD || "";

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: true,
    methods: ["GET", "POST"],
  },
});

const game = new Game({ config, questions });
const hostTokens = new Set();
const socketsByPlayer = new Map();

app.use(express.json({ limit: "32kb" }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});
function noStore(_req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  next();
}

app.use("/css", noStore, express.static(path.join(ROOT, "css")));
app.use("/js", noStore, express.static(path.join(ROOT, "js")));
app.get("/og.jpg", (_req, res) => {
  res.sendFile(path.join(ROOT, "og.jpg"));
});

function isIPv4(net) {
  return net && (net.family === "IPv4" || net.family === 4) && !net.internal;
}

function isPrivateLan(ip) {
  return (
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
  );
}

function lanIPv4() {
  const nets = os.networkInterfaces();
  const wifi = [];
  const other = [];
  for (const [name, entries] of Object.entries(nets)) {
    for (const net of entries || []) {
      if (!isIPv4(net)) continue;
      if (/^(en|eth|wlan)\d*$/i.test(name) || name === "en0") wifi.push(net.address);
      else other.push(net.address);
    }
  }
  return wifi.find(isPrivateLan) || other.find(isPrivateLan) || wifi[0] || other[0] || "127.0.0.1";
}

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isSafeJoinUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.pathname === "/play" || url.pathname === "/play.html") &&
      !isLoopbackHost(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch (_error) {
    return false;
  }
}

function originBaseUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname && !isLoopbackHost(url.hostname)) {
      return url.origin;
    }
  } catch (_error) {
    return "";
  }
  return "";
}

function publicBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");

  const fromOrigin = originBaseUrl(req.headers.origin);
  if (fromOrigin) return fromOrigin;

  const protoHeader = req.headers["x-forwarded-proto"];
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || "http")
    .split(",")[0]
    .trim();
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host || "";
  const host = String(hostHeader).split(",")[0].trim();
  const hostname = host.split(":")[0];
  if (hostname && !isLoopbackHost(hostname) && hostname !== "0.0.0.0") {
    const defaultPort = proto === "https" ? "443" : "80";
    if (host.includes(":")) return `${proto}://${host}`;
    if (String(PORT) === defaultPort || process.env.NODE_ENV === "production") return `${proto}://${hostname}`;
    return `${proto}://${hostname}:${PORT}`;
  }
  return `http://${lanIPv4()}:${PORT}`;
}

function joinUrl(req) {
  const requested = req.query && req.query.u;
  if (isSafeJoinUrl(requested)) return String(requested);
  return `${publicBaseUrl(req)}/play.html`;
}

app.get("/api/info", (req, res) => {
  res.json({
    joinUrl: joinUrl(req),
    playerCount: game.connectedPlayers().length,
    phase: game.phase,
    questionTimeSeconds: config.questionTimeSeconds,
  });
});

app.get("/api/qr", async (req, res) => {
  try {
    const png = await QRCode.toBuffer(joinUrl(req), {
      type: "png",
      width: 360,
      margin: 1,
      color: { dark: "#0f0f0f", light: "#ffffff" },
    });
    res.set("Cache-Control", "no-store");
    res.type("png").send(png);
  } catch (error) {
    res.status(500).json({ error: "Could not create QR code." });
  }
});

app.get(["/", "/livegame.html"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(ROOT, "livegame.html"));
});

app.get(["/host", "/host.html"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(ROOT, "host.html"));
});

app.get(["/play", "/play.html"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(ROOT, "play.html"));
});

function isHost(socket) {
  return socket.data.role === "host" && hostTokens.has(socket.data.hostToken);
}

function emitHostState() {
  io.to("hosts").emit("state", game.hostState());
}

function emitPlayerState(playerId) {
  const socketId = socketsByPlayer.get(playerId);
  if (!socketId) return;
  io.to(socketId).emit("state", game.playerState(playerId));
}

function emitAllPlayers() {
  for (const playerId of game.players.keys()) {
    emitPlayerState(playerId);
  }
}

function broadcast() {
  emitHostState();
  emitAllPlayers();
}

function scheduleReveal() {
  game.clearTimer();
  const wait = Math.max(0, game.questionEndsAt - Date.now());
  game.timer = setTimeout(() => {
    if (game.phase === "question") {
      game.reveal();
      broadcast();
    }
  }, wait + 30);
}

function maybeRevealEarly() {
  if (game.phase === "question" && game.allConnectedAnswered()) {
    game.reveal();
    broadcast();
  }
}

io.on("connection", (socket) => {
  socket.on("host:auth", (payload, cb) => {
    const password = payload && payload.password;
    const existing = payload && payload.token;
    const okPassword =
      Boolean(HOST_PASSWORD) && typeof password === "string" && password === HOST_PASSWORD;
    const okToken = typeof existing === "string" && hostTokens.has(existing);

    if (!okPassword && !okToken) {
      if (typeof cb === "function") cb({ ok: false, error: "Wrong host password." });
      return;
    }

    const token = okToken ? existing : crypto.randomBytes(24).toString("hex");
    hostTokens.add(token);
    socket.data.role = "host";
    socket.data.hostToken = token;
    socket.join("hosts");
    if (typeof cb === "function") {
      cb({
        ok: true,
        token,
        joinUrl: null,
        state: game.hostState(),
      });
    }
  });

  socket.on("host:start", (_payload, cb) => {
    if (!isHost(socket)) return;
    const result = game.start();
    if (result.ok) {
      scheduleReveal();
      broadcast();
    }
    if (typeof cb === "function") cb(result);
  });

  socket.on("host:next", (_payload, cb) => {
    if (!isHost(socket)) return;
    let result;
    if (game.phase === "reveal") result = game.continueFromReveal();
    else if (game.phase === "leaderboard") result = game.continueFromLeaderboard();
    else result = { ok: false, error: "Nothing to continue." };

    if (result.ok) {
      if (game.phase === "question") scheduleReveal();
      broadcast();
    }
    if (typeof cb === "function") cb(result);
  });

  socket.on("host:again", (_payload, cb) => {
    if (!isHost(socket)) return;
    const result = game.playAgain();
    broadcast();
    if (typeof cb === "function") cb(result);
  });

  socket.on("player:join", (payload, cb) => {
    const result = game.addPlayer(payload && payload.nickname);
    if (!result.ok) {
      if (typeof cb === "function") cb(result);
      return;
    }
    socket.data.role = "player";
    socket.data.playerId = result.player.id;
    socketsByPlayer.set(result.player.id, socket.id);
    broadcast();
    if (typeof cb === "function") {
      cb({
        ok: true,
        playerId: result.player.id,
        token: result.player.token,
        state: game.playerState(result.player.id),
      });
    }
  });

  socket.on("player:rejoin", (payload, cb) => {
    const result = game.rejoinPlayer(payload && payload.playerId, payload && payload.token);
    if (!result.ok) {
      if (typeof cb === "function") cb(result);
      return;
    }
    socket.data.role = "player";
    socket.data.playerId = result.player.id;
    socketsByPlayer.set(result.player.id, socket.id);
    broadcast();
    if (typeof cb === "function") {
      cb({ ok: true, state: game.playerState(result.player.id) });
    }
  });

  socket.on("player:answer", (payload, cb) => {
    if (socket.data.role !== "player" || !socket.data.playerId) {
      if (typeof cb === "function") cb({ ok: false, error: "Join first." });
      return;
    }
    const result = game.submitAnswer(socket.data.playerId, payload && payload.choice);
    if (result.ok) {
      emitHostState();
      emitPlayerState(socket.data.playerId);
      maybeRevealEarly();
    }
    if (typeof cb === "function") cb(result);
  });

  socket.on("disconnect", () => {
    if (socket.data.role === "player" && socket.data.playerId) {
      const current = socketsByPlayer.get(socket.data.playerId);
      if (current === socket.id) {
        socketsByPlayer.delete(socket.data.playerId);
        game.markDisconnected(socket.data.playerId);
        if (game.phase === "question") maybeRevealEarly();
        broadcast();
      }
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const lan = lanIPv4();
  console.log(`Guessing Games Live running`);
  console.log(`Host screen:  http://localhost:${PORT}/host.html`);
  console.log(`Player join:  http://localhost:${PORT}/play.html`);
  console.log(`Phone join:   http://${lan}:${PORT}/play.html`);
});
