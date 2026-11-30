// BattleBotForge Playground client.
//
// Reads the configured bot from the URL query (set by the configurator's
// "Experience your Battlebot in action" button), joins the shared arena over
// WebSocket, sends arrow-key input, and renders server state snapshots.
//
// Multiplayer readiness: the renderer draws *every* bot in the snapshot, not
// just the local one. The `arena` query param lets future matchmaking put
// several customers into the same (or a private) arena.

const params = new URLSearchParams(location.search);

const botConfig = {
  name: params.get("name") || "Test Pilot",
  botClass: params.get("class") || "flipper",
  classLabel: params.get("classLabel") || "Flipper",
  colorHex: params.get("color") || "#1a56db",
  colorLabel: params.get("colorLabel") || "Forge Blue",
  weaponLabel: params.get("weapon") || "Standard weapon",
  powerClass: params.get("power") || "kinetic",
  powerLabel: params.get("powerLabel") || "Kinetic",
};
const arenaId = params.get("arena") || "main";

// ── Sidebar / HUD ───────────────────────────────────────────────────────────
document.getElementById("bot-swatch").style.background = botConfig.colorHex;
document.getElementById("bot-name").textContent = botConfig.name;
document.getElementById("bot-class").textContent = `${botConfig.classLabel} chassis`;
document.getElementById("bot-weapon").textContent = botConfig.weaponLabel;
document.getElementById("bot-power").textContent = `${botConfig.powerLabel} power`;

const connStatus = document.getElementById("conn-status");
const playerCount = document.getElementById("player-count");
const hudSpeed = document.getElementById("hud-speed");
const hudHeading = document.getElementById("hud-heading");
const overlay = document.getElementById("overlay");
const overlayTitle = document.getElementById("overlay-title");
const overlayText = document.getElementById("overlay-text");

function setStatus(cls, text) {
  connStatus.className = `pill ${cls}`;
  connStatus.textContent = text;
}

// ── WebSocket connection ────────────────────────────────────────────────────
let ws = null;
let playerId = null;
let world = { width: 1280, height: 760 };
let latestState = { bots: [] };
let reconnectDelay = 1000;

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/playground/ws`);

  ws.addEventListener("open", () => {
    setStatus("pill-ok", "connected");
    overlay.classList.add("hidden");
    reconnectDelay = 1000;
    ws.send(JSON.stringify({ type: "join", arena: arenaId, bot: botConfig }));
  });

  ws.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (msg.type) {
      case "welcome":
        playerId = msg.playerId;
        world = msg.world ?? world;
        break;
      case "state":
        latestState = msg;
        world = msg.world ?? world;
        playerCount.textContent = `${msg.bots.length} bot${msg.bots.length === 1 ? "" : "s"} in arena`;
        break;
      case "playerJoined":
      case "playerLeft":
        playerCount.textContent = `${msg.players} bot${msg.players === 1 ? "" : "s"} in arena`;
        break;
    }
  });

  ws.addEventListener("close", () => {
    setStatus("pill-err", "disconnected");
    overlayTitle.textContent = "Connection lost";
    overlayText.textContent = "Trying to reconnect…";
    overlay.classList.remove("hidden");
    playerId = null;
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 10000);
  });

  ws.addEventListener("error", () => ws.close());
}

connect();

// ── Input handling ──────────────────────────────────────────────────────────
const input = { up: false, down: false, left: false, right: false };
const KEYMAP = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  // WASD as a bonus, same semantics.
  KeyW: "up",
  KeyS: "down",
  KeyA: "left",
  KeyD: "right",
};

function sendInput() {
  if (ws && ws.readyState === WebSocket.OPEN && playerId) {
    ws.send(JSON.stringify({ type: "input", ...input }));
  }
}

window.addEventListener("keydown", (e) => {
  const dir = KEYMAP[e.code];
  if (!dir) return;
  e.preventDefault();
  if (!input[dir]) {
    input[dir] = true;
    sendInput();
  }
});

window.addEventListener("keyup", (e) => {
  const dir = KEYMAP[e.code];
  if (!dir) return;
  e.preventDefault();
  if (input[dir]) {
    input[dir] = false;
    sendInput();
  }
});

// Release all keys when the tab loses focus so the bot doesn't run away.
window.addEventListener("blur", () => {
  let changed = false;
  for (const key of Object.keys(input)) {
    if (input[key]) {
      input[key] = false;
      changed = true;
    }
  }
  if (changed) sendInput();
});

// ── Rendering ───────────────────────────────────────────────────────────────
const canvas = document.getElementById("arena");
const ctx = canvas.getContext("2d");

function draw() {
  requestAnimationFrame(draw);

  canvas.width = world.width;
  canvas.height = world.height;

  // Floor.
  ctx.fillStyle = "#10141f";
  ctx.fillRect(0, 0, world.width, world.height);

  // Grid.
  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= world.width; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, world.height);
    ctx.stroke();
  }
  for (let y = 0; y <= world.height; y += 80) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(world.width, y);
    ctx.stroke();
  }

  // Center mark.
  ctx.strokeStyle = "rgba(26,86,219,0.35)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(world.width / 2, world.height / 2, 90, 0, Math.PI * 2);
  ctx.stroke();

  // Arena walls.
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, world.width - 6, world.height - 6);

  for (const bot of latestState.bots) {
    drawBot(bot, bot.id === playerId);
  }
}

const spinPhase = { t: 0 };
setInterval(() => (spinPhase.t += 0.4), 33);

function drawBot(bot, isSelf) {
  const { x, y, heading, radius, colorHex, botClass, name } = bot;

  ctx.save();
  ctx.translate(x, y);

  // Highlight ring around the player's own bot.
  if (isSelf) {
    ctx.beginPath();
    ctx.arc(0, 0, radius + 10, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(26,86,219,0.8)";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.rotate(heading);

  // Chassis.
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = colorHex;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Weapon decoration per class.
  if (botClass === "spinner") {
    ctx.save();
    ctx.rotate(spinPhase.t);
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 4;
    for (let i = 0; i < 3; i++) {
      ctx.rotate((Math.PI * 2) / 3);
      ctx.beginPath();
      ctx.moveTo(radius * 0.4, 0);
      ctx.lineTo(radius * 1.15, 0);
      ctx.stroke();
    }
    ctx.restore();
  } else if (botClass === "hammer") {
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillRect(radius * 0.2, -4, radius * 1.1, 8);
    ctx.fillRect(radius * 1.1, -10, 10, 20);
  } else {
    // Flipper wedge.
    ctx.beginPath();
    ctx.moveTo(radius * 0.3, -radius * 0.7);
    ctx.lineTo(radius * 1.25, 0);
    ctx.lineTo(radius * 0.3, radius * 0.7);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fill();
  }

  // Direction indicator.
  ctx.beginPath();
  ctx.moveTo(radius * 0.45, 0);
  ctx.lineTo(radius * 0.1, -radius * 0.25);
  ctx.lineTo(radius * 0.1, radius * 0.25);
  ctx.closePath();
  ctx.fillStyle = "rgba(0,0,0,0.5)";
  ctx.fill();

  ctx.restore();

  // Name label (not rotated).
  ctx.save();
  ctx.translate(x, y);
  ctx.font = "600 13px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillStyle = isSelf ? "#9db9f5" : "rgba(255,255,255,0.75)";
  ctx.fillText(name, 0, -(radius + 16));
  ctx.restore();

  // HUD for own bot.
  if (isSelf) {
    hudSpeed.textContent = `${bot.speed}`;
    const deg = Math.round((((heading * 180) / Math.PI) % 360 + 360) % 360);
    hudHeading.textContent = `${deg}°`;
  }
}

draw();
