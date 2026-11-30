// Arena — authoritative server-side simulation of one battlebot arena.
//
// Design notes (multiplayer readiness):
//   * The arena holds *any* number of bots. In step 1 a single customer drives
//     their own bot, but every connected client already shares the same arena
//     instance — when multiple customers join later, they immediately see and
//     bump into each other without protocol changes.
//   * The server is the single source of truth: clients only send inputs
//     (arrow-key state), the server integrates physics and broadcasts
//     snapshots. This prevents cheating and keeps all clients consistent.
//   * Arenas are addressable by id (see ArenaManager in index.js), so future
//     matchmaking can spin up private arenas per fight.

const configNumber = (name, fallback, { min, max, integer = false } = {}) => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    (integer && !Number.isInteger(value)) ||
    (min !== undefined && value < min) ||
    (max !== undefined && value > max)
  ) {
    const expected = integer ? "an integer" : "a number";
    const range =
      min === undefined ? (max === undefined ? "" : ` <= ${max}`) :
      max === undefined ? ` >= ${min}` :
      ` between ${min} and ${max}`;
    throw new Error(`${name} must be ${expected}${range}; received "${raw}"`);
  }
  return value;
};

export const ARENA_CONFIG = Object.freeze({
  worldWidth: configNumber("ARENA_WORLD_WIDTH", 1280, { min: 320, max: 4096, integer: true }),
  worldHeight: configNumber("ARENA_WORLD_HEIGHT", 760, { min: 240, max: 4096, integer: true }),
  tickRate: configNumber("ARENA_TICK_RATE", 30, { min: 1, max: 120 }),
  snapshotRate: configNumber("ARENA_SNAPSHOT_RATE", 20, { min: 1, max: 120 }),
  wallRestitution: configNumber("ARENA_WALL_RESTITUTION", 0.45, { min: 0, max: 1 }),
  botRestitution: configNumber("ARENA_BOT_RESTITUTION", 0.6, { min: 0, max: 1 }),
  friction: configNumber("ARENA_FRICTION", 2.2, { min: 0, max: 20 }),
});

export const WORLD = Object.freeze({
  width: ARENA_CONFIG.worldWidth,
  height: ARENA_CONFIG.worldHeight,
});

// Handling characteristics per bot class — mirrors the configurator catalog.
const CLASS_STATS = {
  flipper: {
    accel: configNumber("ARENA_FLIPPER_ACCEL", 460, { min: 1, max: 2000 }),
    maxSpeed: configNumber("ARENA_FLIPPER_MAX_SPEED", 310, { min: 1, max: 2000 }),
    turnSpeed: configNumber("ARENA_FLIPPER_TURN_SPEED", 3.6, { min: 0.1, max: 20 }),
    radius: configNumber("ARENA_FLIPPER_RADIUS", 26, { min: 5, max: 100 }),
    mass: configNumber("ARENA_FLIPPER_MASS", 1.0, { min: 0.1, max: 20 }),
  },
  spinner: {
    accel: configNumber("ARENA_SPINNER_ACCEL", 380, { min: 1, max: 2000 }),
    maxSpeed: configNumber("ARENA_SPINNER_MAX_SPEED", 350, { min: 1, max: 2000 }),
    turnSpeed: configNumber("ARENA_SPINNER_TURN_SPEED", 3.0, { min: 0.1, max: 20 }),
    radius: configNumber("ARENA_SPINNER_RADIUS", 28, { min: 5, max: 100 }),
    mass: configNumber("ARENA_SPINNER_MASS", 1.1, { min: 0.1, max: 20 }),
  },
  hammer: {
    accel: configNumber("ARENA_HAMMER_ACCEL", 330, { min: 1, max: 2000 }),
    maxSpeed: configNumber("ARENA_HAMMER_MAX_SPEED", 260, { min: 1, max: 2000 }),
    turnSpeed: configNumber("ARENA_HAMMER_TURN_SPEED", 2.6, { min: 0.1, max: 20 }),
    radius: configNumber("ARENA_HAMMER_RADIUS", 30, { min: 5, max: 100 }),
    mass: configNumber("ARENA_HAMMER_MASS", 1.3, { min: 0.1, max: 20 }),
  },
};
const DEFAULT_STATS = CLASS_STATS.flipper;

let nextBotId = 1;

export class Arena {
  constructor(id, onSnapshot) {
    this.id = id;
    this.bots = new Map(); // botId -> bot
    this.onSnapshot = onSnapshot; // (arena) => void, broadcasts state
    this.tickTimer = null;
    this.snapshotTimer = null;
    this.lastTick = 0;
  }

  addBot(config) {
    const id = `bot-${nextBotId++}`;
    const stats = CLASS_STATS[config.botClass] ?? DEFAULT_STATS;
    const bot = {
      id,
      name: sanitizeName(config.name) || `Pilot ${id.replace("bot-", "#")}`,
      botClass: CLASS_STATS[config.botClass] ? config.botClass : "flipper",
      colorHex: sanitizeColor(config.colorHex),
      colorLabel: String(config.colorLabel ?? "").slice(0, 40),
      weaponLabel: String(config.weaponLabel ?? "").slice(0, 60),
      powerClass: config.powerClass === "electric" ? "electric" : "kinetic",
      stats,
      // Spawn at a free spot so bots never overlap on entry.
      ...this.findSpawn(stats.radius),
      heading: Math.random() * Math.PI * 2,
      vx: 0,
      vy: 0,
      input: { up: false, down: false, left: false, right: false },
      joinedAt: Date.now(),
    };
    this.bots.set(id, bot);
    this.ensureRunning();
    return bot;
  }

  removeBot(botId) {
    this.bots.delete(botId);
    if (this.bots.size === 0) this.stop();
  }

  setInput(botId, input) {
    const bot = this.bots.get(botId);
    if (!bot) return;
    bot.input = {
      up: !!input.up,
      down: !!input.down,
      left: !!input.left,
      right: !!input.right,
    };
  }

  findSpawn(radius) {
    for (let attempt = 0; attempt < 32; attempt++) {
      const x = radius + 60 + Math.random() * (WORLD.width - 2 * (radius + 60));
      const y = radius + 60 + Math.random() * (WORLD.height - 2 * (radius + 60));
      let clear = true;
      for (const other of this.bots.values()) {
        const dx = other.x - x;
        const dy = other.y - y;
        if (Math.hypot(dx, dy) < other.stats.radius + radius + 80) {
          clear = false;
          break;
        }
      }
      if (clear) return { x, y };
    }
    return { x: WORLD.width / 2, y: WORLD.height / 2 };
  }

  ensureRunning() {
    if (this.tickTimer) return;
    this.lastTick = Date.now();
    this.tickTimer = setInterval(() => this.tick(), 1000 / ARENA_CONFIG.tickRate);
    this.snapshotTimer = setInterval(
      () => this.onSnapshot(this),
      1000 / ARENA_CONFIG.snapshotRate,
    );
  }

  stop() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.snapshotTimer) clearInterval(this.snapshotTimer);
    this.tickTimer = null;
    this.snapshotTimer = null;
  }

  tick() {
    const now = Date.now();
    const dt = Math.min((now - this.lastTick) / 1000, 0.1);
    this.lastTick = now;

    for (const bot of this.bots.values()) {
      const { input, stats } = bot;

      // Rotation.
      if (input.left) bot.heading -= stats.turnSpeed * dt;
      if (input.right) bot.heading += stats.turnSpeed * dt;

      // Thrust along the heading (reverse at 60% power).
      let thrust = 0;
      if (input.up) thrust += stats.accel;
      if (input.down) thrust -= stats.accel * 0.6;
      bot.vx += Math.cos(bot.heading) * thrust * dt;
      bot.vy += Math.sin(bot.heading) * thrust * dt;

      // Friction when coasting.
      const damping = Math.max(0, 1 - ARENA_CONFIG.friction * dt);
      bot.vx *= damping;
      bot.vy *= damping;

      // Clamp speed.
      const speed = Math.hypot(bot.vx, bot.vy);
      if (speed > stats.maxSpeed) {
        bot.vx = (bot.vx / speed) * stats.maxSpeed;
        bot.vy = (bot.vy / speed) * stats.maxSpeed;
      }

      bot.x += bot.vx * dt;
      bot.y += bot.vy * dt;

      // Arena walls.
      const r = stats.radius;
      if (bot.x < r) {
        bot.x = r;
        bot.vx = Math.abs(bot.vx) * ARENA_CONFIG.wallRestitution;
      } else if (bot.x > WORLD.width - r) {
        bot.x = WORLD.width - r;
        bot.vx = -Math.abs(bot.vx) * ARENA_CONFIG.wallRestitution;
      }
      if (bot.y < r) {
        bot.y = r;
        bot.vy = Math.abs(bot.vy) * ARENA_CONFIG.wallRestitution;
      } else if (bot.y > WORLD.height - r) {
        bot.y = WORLD.height - r;
        bot.vy = -Math.abs(bot.vy) * ARENA_CONFIG.wallRestitution;
      }
    }

    // Bot-vs-bot collisions (already active — multiplayer fights will reuse
    // this as the basis for damage resolution later).
    const bots = [...this.bots.values()];
    for (let i = 0; i < bots.length; i++) {
      for (let j = i + 1; j < bots.length; j++) {
        resolveCollision(bots[i], bots[j]);
      }
    }
  }

  snapshot() {
    return {
      type: "state",
      arena: this.id,
      world: WORLD,
      bots: [...this.bots.values()].map((b) => ({
        id: b.id,
        name: b.name,
        botClass: b.botClass,
        colorHex: b.colorHex,
        weaponLabel: b.weaponLabel,
        powerClass: b.powerClass,
        x: Math.round(b.x * 10) / 10,
        y: Math.round(b.y * 10) / 10,
        heading: Math.round(b.heading * 1000) / 1000,
        radius: b.stats.radius,
        speed: Math.round(Math.hypot(b.vx, b.vy)),
      })),
    };
  }
}

function resolveCollision(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 0.001;
  const minDist = a.stats.radius + b.stats.radius;
  if (dist >= minDist) return;

  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = minDist - dist;
  const totalMass = a.stats.mass + b.stats.mass;

  // Separate proportionally to mass.
  a.x -= nx * overlap * (b.stats.mass / totalMass);
  a.y -= ny * overlap * (b.stats.mass / totalMass);
  b.x += nx * overlap * (a.stats.mass / totalMass);
  b.y += ny * overlap * (a.stats.mass / totalMass);

  // Elastic-ish impulse exchange along the collision normal.
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const velAlongNormal = rvx * nx + rvy * ny;
  if (velAlongNormal > 0) return;
  const impulse =
    (-(1 + ARENA_CONFIG.botRestitution) * velAlongNormal) /
    (1 / a.stats.mass + 1 / b.stats.mass);
  a.vx -= (impulse * nx) / a.stats.mass;
  a.vy -= (impulse * ny) / a.stats.mass;
  b.vx += (impulse * nx) / b.stats.mass;
  b.vy += (impulse * ny) / b.stats.mass;
}

function sanitizeName(name) {
  return String(name ?? "")
    .replace(/[^\p{L}\p{N} _.'-]/gu, "")
    .trim()
    .slice(0, 24);
}

function sanitizeColor(hex) {
  const value = String(hex ?? "");
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : "#1a56db";
}
