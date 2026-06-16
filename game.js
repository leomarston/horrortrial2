// =============================================================================
//  THE FOREST  —  a minimal first-person horror chase
//  Two assets only:  assets/forest.glb (world) + assets/monster.glb (enemy).
//  No menu, no HUD. Just an FPS camera and something that hunts you.
// =============================================================================

import * as THREE from 'three';
import { GLTFLoader } from './vendor/jsm/loaders/GLTFLoader.js';
import { PointerLockControls } from './vendor/jsm/controls/PointerLockControls.js';

// -----------------------------------------------------------------------------
//  Tunables — every gameplay/feel knob lives here.
// -----------------------------------------------------------------------------
const CONFIG = {
  // Player
  EYE_HEIGHT:          1.7,   // metres — first-person camera height
  WALK_SPEED:          3.4,   // m/s
  SPRINT_SPEED:        6.6,   // m/s — sprinting is the only way to truly escape
  PLAYER_RADIUS:       0.4,   // keeps the camera off the boundary wall

  // World
  FOREST_TARGET_SIZE:  80,    // largest horizontal footprint, in metres
  BOUNDARY_MARGIN:     0.88,  // fraction of the floor the player may roam

  // Monster
  MONSTER_HEIGHT:      3.0,   // metres tall — deliberately taller than you
  MONSTER_SPEED:       3.85,  // m/s — a touch faster than your walk, slower than sprint
  DETECT_RANGE:        30,    // sees you (starts chasing) within this distance
  LOSE_RANGE:          42,    // gives up beyond this (hysteresis: > DETECT_RANGE)
  CATCH_DISTANCE:      2.4,   // caught → jumpscare → respawn
  TURN_RATE:           2.6,   // rad/s — how fast it rotates to face you
  // If the monster runs BACKWARDS at you, flip this to Math.PI (one-line fix).
  YAW_OFFSET:          0,

  // Atmosphere
  FOG_COLOR:           0x0a0f0c,
  FOG_DENSITY:         0.028,
};

// -----------------------------------------------------------------------------
//  DOM handles
// -----------------------------------------------------------------------------
const appEl     = document.getElementById('app');
const overlayEl = document.getElementById('overlay');
const overlayTx = document.getElementById('overlay-text');
const fadeEl    = document.getElementById('fade');

// -----------------------------------------------------------------------------
//  Renderer
// -----------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
appEl.appendChild(renderer.domElement);

// -----------------------------------------------------------------------------
//  Scene + fog
// -----------------------------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(CONFIG.FOG_COLOR);
scene.fog = new THREE.FogExp2(CONFIG.FOG_COLOR, CONFIG.FOG_DENSITY);

// -----------------------------------------------------------------------------
//  Camera (the player's eyes) + first-person controls
// -----------------------------------------------------------------------------
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 600);
camera.position.set(0, CONFIG.EYE_HEIGHT, 0);
scene.add(camera); // must be in the graph so the flashlight (a child) lights the scene

const controls = new PointerLockControls(camera, renderer.domElement);

// -----------------------------------------------------------------------------
//  Lighting — dim moonlit forest + a camera-mounted flashlight
// -----------------------------------------------------------------------------
const hemi = new THREE.HemisphereLight(0x223044, 0x0a0d08, 0.35);
scene.add(hemi);

const moon = new THREE.DirectionalLight(0x8fa6c8, 0.55);
moon.position.set(-40, 70, 30);
moon.castShadow = true;
moon.shadow.mapSize.set(2048, 2048);
moon.shadow.camera.near = 1;
moon.shadow.camera.far = 220;
moon.shadow.camera.left = -60;
moon.shadow.camera.right = 60;
moon.shadow.camera.top = 60;
moon.shadow.camera.bottom = -60;
moon.shadow.bias = -0.0004;
scene.add(moon);

// Flashlight: a spotlight parented to the camera so it always points where you look.
const flashlight = new THREE.SpotLight(0xfff0d8, 6.0, 55, Math.PI / 6, 0.45, 1.2);
flashlight.position.set(0, 0, 0.2);
flashlight.castShadow = true;
flashlight.shadow.mapSize.set(1024, 1024);
flashlight.shadow.camera.near = 0.5;
flashlight.shadow.camera.far = 60;
const flashlightTarget = new THREE.Object3D();
flashlightTarget.position.set(0, 0, -1); // one unit ahead of the camera
camera.add(flashlight);
camera.add(flashlightTarget);
flashlight.target = flashlightTarget;

// -----------------------------------------------------------------------------
//  Input
// -----------------------------------------------------------------------------
const keys = { forward: false, back: false, left: false, right: false, sprint: false };

window.addEventListener('keydown', (e) => setKey(e.code, true));
window.addEventListener('keyup',   (e) => setKey(e.code, false));

function setKey(code, down) {
  switch (code) {
    case 'KeyW': case 'ArrowUp':    keys.forward = down; break;
    case 'KeyS': case 'ArrowDown':  keys.back    = down; break;
    case 'KeyA': case 'ArrowLeft':  keys.left    = down; break;
    case 'KeyD': case 'ArrowRight': keys.right   = down; break;
    case 'ShiftLeft': case 'ShiftRight': keys.sprint = down; break;
  }
}

// Click anywhere to grab the mouse (required by the browser for FPS look).
overlayEl.addEventListener('click', () => { if (assetsReady && !game.dead) controls.lock(); });
controls.addEventListener('lock',   () => overlayEl.classList.add('hidden'));
controls.addEventListener('unlock', () => { if (!game.dead) showOverlay('Paused', 'Click to continue'); });

// -----------------------------------------------------------------------------
//  Game state
// -----------------------------------------------------------------------------
const game = {
  started: false,
  dead: false,
  // World bounds derived from the forest floor (filled in after load).
  bound: { minX: -30, maxX: 30, minZ: -30, maxZ: 30 },
  groundY: 0,        // fallback ground height
  lastGroundY: 0,    // last successful raycast result (used if a ray misses)
  rayTop: 50,        // Y from which we cast downward to sample the terrain
  spawn: new THREE.Vector3(0, CONFIG.EYE_HEIGHT, 0),
};

let assetsReady = false;

// Monster runtime
const monster = {
  root: null,
  mixer: null,
  actions: { idle: null, walk: null, jumpscare: null },
  current: null,
  state: 'idle', // 'idle' | 'chase' | 'caught'
  home: new THREE.Vector3(),
};

// Scratch vector (avoid per-frame allocation)
const _flat = new THREE.Vector3();

// -----------------------------------------------------------------------------
//  Terrain following — the forest floor rolls, so we sample its true height by
//  casting a ray straight down at any (x, z). Used for the camera and monster.
// -----------------------------------------------------------------------------
const floorMeshes = [];
const _downRay = new THREE.Raycaster();
const _downDir = new THREE.Vector3(0, -1, 0);
const _rayOrigin = new THREE.Vector3();

function groundHeightAt(x, z) {
  if (!floorMeshes.length) return null;
  _rayOrigin.set(x, game.rayTop, z);
  _downRay.set(_rayOrigin, _downDir);
  _downRay.far = game.rayTop + 50;
  const hits = _downRay.intersectObjects(floorMeshes, false);
  return hits.length ? hits[0].point.y : null;
}

// -----------------------------------------------------------------------------
//  Asset loading
// -----------------------------------------------------------------------------
const loader = new GLTFLoader();

function loadForest() {
  return new Promise((resolve, reject) => {
    loader.load('./assets/forest.glb', (gltf) => {
      const forest = gltf.scene;

      // 1) Scale so the largest horizontal dimension == FOREST_TARGET_SIZE.
      let box = new THREE.Box3().setFromObject(forest);
      const size = box.getSize(new THREE.Vector3());
      const scale = CONFIG.FOREST_TARGET_SIZE / Math.max(size.x, size.z);
      forest.scale.setScalar(scale);

      // 2) Re-measure, then recenter on origin (XZ) and rest on y = 0.
      box = new THREE.Box3().setFromObject(forest);
      const center = box.getCenter(new THREE.Vector3());
      forest.position.x -= center.x;
      forest.position.z -= center.z;
      forest.position.y -= box.min.y;

      // 3) Material/shadow pass:
      //    - alpha-blended foliage cards -> alpha-test cutout (crisp, no sorting glitches)
      //    - collect the "Floor" mesh(es): they define the walkable area AND the
      //      terrain we raycast against (the floor is NOT flat — it rolls ~4 m).
      const floorBox = new THREE.Box3();
      let foundFloor = false;

      forest.traverse((child) => {
        if (!child.isMesh) return;
        child.castShadow = true;
        child.receiveShadow = true;

        const mats = Array.isArray(child.material) ? child.material : [child.material];
        let isFloor = false;
        for (const m of mats) {
          if (!m) continue;
          if (m.transparent && m.map) {  // foliage cards -> cutout (keep double-sided look)
            m.alphaTest = 0.5;
            m.transparent = false;
            m.depthWrite = true;
          }
          if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
          if ((m.name || '').toLowerCase().includes('floor')) isFloor = true;
        }
        if (isFloor) {
          child.updateWorldMatrix(true, false);
          floorBox.expandByObject(child);
          floorMeshes.push(child);
          foundFloor = true;
          child.castShadow = false; // ground doesn't need to cast
        }
      });

      scene.add(forest);
      scene.updateMatrixWorld(true); // make floor world matrices current for raycasting

      // 4) Derive play boundary from the floor footprint (fallback: whole model).
      const area = foundFloor ? floorBox : new THREE.Box3().setFromObject(forest);
      const ac = area.getCenter(new THREE.Vector3());
      const halfX = (area.max.x - area.min.x) * 0.5 * CONFIG.BOUNDARY_MARGIN;
      const halfZ = (area.max.z - area.min.z) * 0.5 * CONFIG.BOUNDARY_MARGIN;
      game.bound = {
        minX: ac.x - halfX, maxX: ac.x + halfX,
        minZ: ac.z - halfZ, maxZ: ac.z + halfZ,
      };

      // Raycast origin sits above the highest point of the terrain.
      game.rayTop = area.max.y + 25;
      const gy = groundHeightAt(ac.x, ac.z);
      game.groundY = gy !== null ? gy : area.max.y;
      game.lastGroundY = game.groundY;
      game.spawn.set(ac.x, game.groundY + CONFIG.EYE_HEIGHT, ac.z);

      resolve();
    }, undefined, reject);
  });
}

function loadMonster() {
  return new Promise((resolve, reject) => {
    loader.load('./assets/monster.glb', (gltf) => {
      const root = gltf.scene;

      // Scale to MONSTER_HEIGHT and drop its feet to the ground.
      let box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const scale = CONFIG.MONSTER_HEIGHT / size.y;
      root.scale.setScalar(scale);

      box = new THREE.Box3().setFromObject(root);
      const center = box.getCenter(new THREE.Vector3());
      // Center horizontally inside its own group, feet at local y = 0.
      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= box.min.y;

      // Wrap in a pivot we move/rotate around the world.
      const pivot = new THREE.Group();
      pivot.add(root);
      scene.add(pivot);

      root.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.frustumCulled = false; } });

      // Animations: map by name (clip names look like "...|walk", "...|idle", etc.).
      monster.mixer = new THREE.AnimationMixer(root);
      for (const clip of gltf.animations) {
        const name = clip.name.toLowerCase();
        const action = monster.mixer.clipAction(clip);
        if (name.includes('walk')) monster.actions.walk = action;
        else if (name.includes('idle')) monster.actions.idle = action;
        else if (name.includes('jumpscare')) monster.actions.jumpscare = action;
      }
      // Fallbacks so something always plays.
      if (!monster.actions.idle) monster.actions.idle = monster.mixer.clipAction(gltf.animations[0]);
      if (!monster.actions.walk) monster.actions.walk = monster.actions.idle;
      if (monster.actions.jumpscare) {
        monster.actions.jumpscare.setLoop(THREE.LoopOnce, 1);
        monster.actions.jumpscare.clampWhenFinished = true;
      }

      monster.root = pivot;
      playMonster('idle');
      resolve();
    }, undefined, reject);
  });
}

// Crossfade helper for monster animation states.
function playMonster(name) {
  const next = monster.actions[name];
  if (!next || next === monster.current) return;
  next.reset().play();
  if (monster.current) monster.current.crossFadeTo(next, 0.3, false);
  monster.current = next;
}

// -----------------------------------------------------------------------------
//  Place monster + player at the start of a life.
// -----------------------------------------------------------------------------
function resetPositions() {
  // Player back to spawn (centre of the clearing).
  camera.position.copy(game.spawn);

  // Monster to a far corner of the play area, idling on the ground.
  const hx = game.bound.maxX - 3;
  const hz = game.bound.maxZ - 3;
  const hgy = groundHeightAt(hx, hz);
  monster.home.set(hx, hgy !== null ? hgy : game.groundY, hz);
  monster.root.position.copy(monster.home);
  monster.state = 'idle';
  playMonster('idle');
}

// -----------------------------------------------------------------------------
//  Death / respawn
// -----------------------------------------------------------------------------
function caught() {
  if (game.dead) return;
  game.dead = true;
  monster.state = 'caught';

  // Snap to face the victim and play the jumpscare.
  faceTarget(camera.position, 1.0);
  if (monster.actions.jumpscare) {
    monster.actions.jumpscare.reset();
    if (monster.current) monster.current.crossFadeTo(monster.actions.jumpscare, 0.12, false);
    monster.actions.jumpscare.play();
    monster.current = monster.actions.jumpscare;
  }

  fadeEl.classList.add('show'); // fade to black over the jumpscare

  setTimeout(() => {
    controls.unlock();
    resetPositions();
    fadeEl.classList.remove('show');
    game.dead = false;
    showOverlay('You were caught', 'Click to run again');
  }, 2200);
}

// -----------------------------------------------------------------------------
//  Overlay helper
// -----------------------------------------------------------------------------
function showOverlay(text, sub) {
  overlayTx.innerHTML = sub ? `${text}<span class="sub">${sub}</span>` : text;
  overlayEl.classList.remove('hidden');
}

// -----------------------------------------------------------------------------
//  Monster facing helper — rotates the pivot's yaw toward a world point.
// -----------------------------------------------------------------------------
function faceTarget(targetPos, t) {
  _flat.set(targetPos.x - monster.root.position.x, 0, targetPos.z - monster.root.position.z);
  if (_flat.lengthSq() < 1e-6) return;
  const desired = Math.atan2(_flat.x, _flat.z) + CONFIG.YAW_OFFSET;
  // Shortest-path interpolation around the circle.
  let diff = desired - monster.root.rotation.y;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  monster.root.rotation.y += diff * THREE.MathUtils.clamp(t, 0, 1);
}

// -----------------------------------------------------------------------------
//  Per-frame updates
// -----------------------------------------------------------------------------
function updatePlayer(dt) {
  if (!controls.isLocked || game.dead) return; // frozen during the jumpscare
  const speed = (keys.sprint ? CONFIG.SPRINT_SPEED : CONFIG.WALK_SPEED) * dt;
  const f = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0);
  const r = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);

  if (f || r) {
    const inv = 1 / Math.hypot(f, r); // normalise so diagonals aren't faster
    controls.moveForward(f * inv * speed);
    controls.moveRight(r * inv * speed);
  }

  // Clamp inside the forest floor so the player can never walk off the edge.
  const p = camera.position;
  const m = CONFIG.PLAYER_RADIUS;
  p.x = THREE.MathUtils.clamp(p.x, game.bound.minX + m, game.bound.maxX - m);
  p.z = THREE.MathUtils.clamp(p.z, game.bound.minZ + m, game.bound.maxZ - m);

  // Follow the (uneven) ground instead of floating at a fixed height.
  const gy = groundHeightAt(p.x, p.z);
  if (gy !== null) game.lastGroundY = gy;
  p.y = game.lastGroundY + CONFIG.EYE_HEIGHT;
}

function updateMonster(dt) {
  if (!monster.root || game.dead) return;

  // Horizontal distance to the player.
  _flat.set(camera.position.x - monster.root.position.x, 0, camera.position.z - monster.root.position.z);
  const dist = _flat.length();

  switch (monster.state) {
    case 'idle':
      // Only "sees" you if you're close enough.
      if (dist <= CONFIG.DETECT_RANGE) { monster.state = 'chase'; playMonster('walk'); }
      break;

    case 'chase':
      if (dist > CONFIG.LOSE_RANGE) {            // you got far enough away — it forgets you
        monster.state = 'idle';
        playMonster('idle');
        break;
      }
      if (dist <= CONFIG.CATCH_DISTANCE) { caught(); break; }

      faceTarget(camera.position, CONFIG.TURN_RATE * dt); // turn toward you
      _flat.normalize();                                  // step toward you
      monster.root.position.addScaledVector(_flat, CONFIG.MONSTER_SPEED * dt);
      const mgy = groundHeightAt(monster.root.position.x, monster.root.position.z);
      monster.root.position.y = mgy !== null ? mgy : game.groundY; // keep feet on terrain
      break;
  }

  monster.mixer.update(dt);
}

// -----------------------------------------------------------------------------
//  Main loop
// -----------------------------------------------------------------------------
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05); // clamp huge frames (e.g. tab refocus)
  if (game.started) {
    updatePlayer(dt);
    updateMonster(dt);
  }
  renderer.render(scene, camera);
}

// -----------------------------------------------------------------------------
//  Resize
// -----------------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// -----------------------------------------------------------------------------
//  Optional debug handle — exposed only when the URL contains "?debug".
//  Lets tooling inspect terrain sampling and drive the AI; no effect in play.
// -----------------------------------------------------------------------------
if (location.search.includes('debug')) {
  window.__game = { game, monster, CONFIG, camera, controls, groundHeightAt, updatePlayer, updateMonster, resetPositions };
}

// -----------------------------------------------------------------------------
//  Boot
// -----------------------------------------------------------------------------
animate();

Promise.all([loadForest(), loadMonster()])
  .then(() => {
    resetPositions();
    game.started = true;
    assetsReady = true;
    showOverlay('The Forest', 'Click to look around · WASD to move · Shift to sprint');
  })
  .catch((err) => {
    console.error(err);
    showOverlay('Failed to load assets', 'Run from a local web server (see README)');
  });
