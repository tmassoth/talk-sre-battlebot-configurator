// BattleBotForge Playground server.
//
// Serves the static playground UI and runs the authoritative arena simulation
// over WebSockets. Everything is mounted under /playground/ so the main
// frontend's nginx can proxy the whole path to this dedicated container.
//
// Multiplayer readiness: clients join an arena by id (default "main"). All
// sockets attached to the same arena receive the same state broadcasts, so
// bringing multiple customers together later only requires pointing them at
// the same arena id (e.g. via a future matchmaking/lobby service).

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { Arena } from "./arena.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3003);
const BASE_PATH = "/playground";

// ── Arena management ────────────────────────────────────────────────────────
const arenas = new Map(); // arenaId -> Arena

function getArena(id) {
  const arenaId = /^[a-z0-9-]{1,40}$/i.test(id) ? id : "main";
  let arena = arenas.get(arenaId);
  if (!arena) {
    arena = new Arena(arenaId, broadcastSnapshot);
    arenas.set(arenaId, arena);
  }
  return arena;
}

// socket bookkeeping: ws -> { arena, botId }
const sessions = new Map();

function broadcastSnapshot(arena) {
  const payload = JSON.stringify(arena.snapshot());
  for (const [ws, session] of sessions) {
    if (session.arena === arena && ws.readyState === ws.OPEN) {
      ws.send(payload);
    }
  }
}

function broadcastEvent(arena, event) {
  const payload = JSON.stringify(event);
  for (const [ws, session] of sessions) {
    if (session.arena === arena && ws.readyState === ws.OPEN) {
      ws.send(payload);
    }
  }
}

// ── HTTP app ────────────────────────────────────────────────────────────────
const app = express();

// Health endpoints (Kubernetes probes hit /playground/healthz through the
// service; /healthz is kept for direct container checks).
app.get(["/healthz", `${BASE_PATH}/healthz`], (_req, res) => {
  res.json({ status: "ok", arenas: arenas.size, bots: sessions.size });
});

// Static playground UI.
app.use(BASE_PATH, express.static(path.join(__dirname, "..", "public")));

// Convenience redirect when the container is accessed directly.
app.get("/", (_req, res) => res.redirect(`${BASE_PATH}/`));

const server = http.createServer(app);

// ── WebSocket arena protocol ────────────────────────────────────────────────
const wss = new WebSocketServer({ server, path: `${BASE_PATH}/ws` });

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const session = sessions.get(ws);

    switch (msg.type) {
      case "join": {
        if (session) return; // already joined
        const arena = getArena(String(msg.arena ?? "main"));
        const bot = arena.addBot(msg.bot ?? {});
        sessions.set(ws, { arena, botId: bot.id });
        ws.send(
          JSON.stringify({
            type: "welcome",
            playerId: bot.id,
            arena: arena.id,
            world: arena.snapshot().world,
          })
        );
        broadcastEvent(arena, {
          type: "playerJoined",
          playerId: bot.id,
          name: bot.name,
          botClass: bot.botClass,
          players: arena.bots.size,
        });
        console.log(`[arena:${arena.id}] ${bot.id} (${bot.name}) joined — ${arena.bots.size} bot(s) active`);
        break;
      }
      case "input": {
        if (session) session.arena.setInput(session.botId, msg);
        break;
      }
      default:
        break;
    }
  });

  ws.on("close", () => dropSession(ws));
  ws.on("error", () => dropSession(ws));
});

function dropSession(ws) {
  const session = sessions.get(ws);
  if (!session) return;
  sessions.delete(ws);
  session.arena.removeBot(session.botId);
  broadcastEvent(session.arena, {
    type: "playerLeft",
    playerId: session.botId,
    players: session.arena.bots.size,
  });
  console.log(`[arena:${session.arena.id}] ${session.botId} left — ${session.arena.bots.size} bot(s) active`);
  if (session.arena.bots.size === 0) {
    arenas.delete(session.arena.id);
  }
}

// Drop dead connections so abandoned bots leave the arena.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);
wss.on("close", () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`BattleBotForge Playground listening on :${PORT} (base path ${BASE_PATH})`);
});
