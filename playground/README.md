# BattleBotForge Playground

Browser arena where customers "experience their battlebot in action": after
configuring a bot, the **Experience your Battlebot in action** button on the
configure page redirects to `/playground/` with the chosen configuration in
the URL. The customer then drives their own bot with the arrow keys (WASD also
works).

Everything playground-related lives in this folder and runs in its **own
dedicated container**, independent of the configurator frontend/backends.

## Architecture

```
browser ──HTTP──▶ frontend nginx ──proxy /playground/──▶ playground container
   │                                                        ├─ express: static UI + /playground/healthz
   └─WebSocket /playground/ws──────────────────────────────▶└─ ws: authoritative arena simulation
```

* `server/index.js` — Express static hosting + WebSocket endpoint
  (`/playground/ws`), arena/session management, heartbeats.
* `server/arena.js` — authoritative physics simulation (30 Hz tick,
  20 Hz state broadcasts): per-class handling stats, wall bounces and
  bot-vs-bot collisions.
* `public/` — static client: canvas renderer, arrow-key input, HUD.

The server is the single source of truth. Clients only send their input state
(`{type:"input", up, down, left, right}`); the server integrates physics and
broadcasts snapshots to every socket in the arena.

## Multiplayer readiness (next step)

The design already anticipates bringing multiple customers together:

* **Shared arenas:** bots are grouped into arenas addressable by id
  (`?arena=<id>`, default `main`). Every client in the same arena receives the
  same state broadcasts — if two customers open the playground today, they
  already see and collide with each other.
* **Server-authoritative state:** inputs in, snapshots out. No client trusts
  another client, which is the prerequisite for fair fights.
* **Protocol:** `join` / `welcome` / `state` / `playerJoined` / `playerLeft`
  messages already carry player identity, so lobby/matchmaking UI can be added
  without protocol changes.
* **Scale-out note:** arena state is in-memory, so the deployment runs with
  `replicas: 1`. To scale beyond one pod later, either shard arenas across
  pods (sticky routing by arena id) or move arena state to a shared store
  (e.g. Redis pub/sub).

## Run locally

```bash
cd playground
npm install
npm start           # http://localhost:3003/playground/
```

With the configurator frontend running via Vite (`npm run dev` in
`frontend/`), `/playground` is proxied to `localhost:3003`, so the button on
the configure page works end-to-end in local dev.

## Container

```bash
docker build -t battlebot-playground .
docker run -p 3003:3003 battlebot-playground
```

Health endpoint: `GET /playground/healthz` (also `/healthz`).

## Arena configuration

Simulation constants are read from environment variables with validated local
defaults. In Kubernetes, the `battlebot-playground-config` ConfigMap in
`kubernetes.example/configmap.yaml` is injected into the playground Deployment.
The ConfigMap controls the world dimensions, tick/snapshot rates, wall and bot
restitution, coasting friction, and each bot class's acceleration, maximum
speed, turn speed, radius, and mass.

For example:

```bash
kubectl -n battlebot-playground edit configmap battlebot-playground-config
kubectl -n battlebot-playground rollout restart deployment/battlebot-playground
```

The restart is required because arena configuration is read once when the Node
process starts. Invalid or out-of-range numeric values fail startup rather than
silently producing unstable physics.

## Kubernetes

Manifests live in `../kubernetes.example/` (namespace `battlebot-playground`,
`Deployment` + `ClusterIP` service on port 3003). The frontend nginx proxies
`/playground/` — including the WebSocket upgrade — to
`battlebot-playground.battlebot-playground.svc.cluster.local:3003`.
`setup.sh` builds and pushes the `battlebot-playground` image alongside the
other images.
