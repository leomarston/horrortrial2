# The Forest 🌲👹

A minimal first-person **horror chase** built with [Three.js](https://threejs.org/).
No menus, no HUD — just an FPS camera in a dark forest and a monster that hunts you.

When the monster **sees** you (you get close enough) it turns and **walks** toward
you using its skeletal walk animation. Sprint to break line of sight; get far
enough away and it loses you and returns to idle. Let it reach you and it
**jumpscares**, the screen fades, and you respawn.

## Controls

| Action | Key |
| --- | --- |
| Look | Mouse (click once to capture the cursor) |
| Move | `W` `A` `S` `D` / arrow keys |
| Sprint | `Shift` |
| Release cursor | `Esc` |

> The single click prompt exists only because browsers require a user gesture to
> enter pointer-lock (mouse-look). There is no other UI.

## Run it

GLB models are fetched over HTTP, so you must serve the folder (opening
`index.html` via `file://` is blocked by browser security). Everything is
**fully self-contained** — Three.js is vendored locally, textures are embedded
in the models, and **no internet connection is required**.

```bash
npm start                  # runs server.js (zero dependencies), then open http://localhost:8000/
# …or, without Node:
python3 -m http.server 8000
```

## Deploy on Railway

The included `server.js` is a tiny zero-dependency static server that listens on
`process.env.PORT`, so it works on Railway out of the box:

1. Create a new Railway service from this GitHub repo.
2. Railway auto-detects Node and runs `npm start` — no build step, no env vars needed.

The server binds to `0.0.0.0:$PORT` and serves `index.html` at `/`.

## How it works

- **`assets/forest.glb`** — scaled to an ~80 m clearing, rested on `y = 0`. The
  walkable boundary is derived from the model's actual **Floor** mesh, so you can
  never wander off the edge. Foliage cards are rendered as alpha-test cutouts.
- **`assets/monster.glb`** — normalised to ~3 m tall (it towers over you). Its four
  clips (`idle`, `walk`, `Jumpscare`, `Hit`) drive a small AI state machine:
  `idle → chase → caught`, with hysteresis so detection doesn't flicker.
- **`game.js`** — all gameplay. Every feel/balance knob lives in the `CONFIG`
  block at the top (speeds, detection range, monster height, fog, etc.).

> If the monster ever appears to run **backwards** at you, set
> `CONFIG.YAW_OFFSET` to `Math.PI` in `game.js` — that's the only orientation
> assumption that can't be verified without rendering.

## Project layout

```
index.html        # canvas, import-map, minimal prompts
game.js           # the whole game
assets/           # forest.glb, monster.glb (textures embedded)
vendor/           # Three.js r160 (core + GLTFLoader + PointerLockControls)
```

## Asset credits (CC-BY 4.0)

Both models are used under the [Creative Commons Attribution 4.0](http://creativecommons.org/licenses/by/4.0/) license:

- **Forest** by [rhfqcntrkf](https://sketchfab.com/rhfqcntrkf) —
  <https://sketchfab.com/3d-models/forest-9153c2b370934758bf14c395abe36b27>
- **Zoonomaly Monster 8 Rig** by [NO.DONT.EAT.ME.CASEOH](https://sketchfab.com/NO.DONT.EAT.ME.CASEOH) —
  <https://sketchfab.com/3d-models/zoonomaly-monster-8-rig-f745ac65faed433ea8ac7aa999294919>
