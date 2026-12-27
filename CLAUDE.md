# Cycle Indoors — working notes

Browser-based indoor cycling app: structured workouts, FTMS trainer control,
BLE sensors, a GPS route as the course you ride, `.fit` export. Frontend only,
no backend yet.

**Read `README.md` for what the app does and how it is laid out.** This file is
for the things the code and the README do not say.

## Commands

```sh
npm run dev      # http://127.0.0.1:5173 — run it in your own terminal, Ctrl+C stops it
npm test         # ~1600 checks in ~10 s, no browser needed; must be green before any deploy
npm test -- ble  # only the files whose name contains `ble`; --verbose lists every check
npm run build    # tsc --noEmit + vite build into dist/
npm run catalog:build             # content/ → .catalog/, no upload
npm run catalog:sync -- --dry-run # what a publish to R2 would do; real sync drops the flag
```

`content/` (the owner's raw workouts/routes/plans) and `.catalog/` are
gitignored. Never commit either, and never sync to R2 without being asked: it
publishes to the owner's public bucket.

The dev server is sometimes left running detached from a previous session.
`lsof -ti:5173 | xargs kill` stops it.

## Build phases

1. UI on a simulated trainer — **done**
2. Real Web Bluetooth connections — **done**
3. FTMS trainer control (ERG + simulation) — **done**
4. Polish, then a backend — **current**

Strava upload is built (Settings panel, summary button, opt-in auto-upload) —
deliberately without persistence, at the owner's choice. In progress: the
content catalog and Library (OpenSpec change `add-content-catalog`). Its
phases are all built: the catalog, its R2 publishing, the Library tab, My
library (IndexedDB), plans as folders, done marks and following a plan.
Integration checks remain. After that: ride persistence (a
reload still destroys an in-progress or not-yet-uploaded ride), then ride
history.

Work on this project is delivered in numbered phases. Finish one completely —
code, tests and docs — before starting the next, rather than leaving several
half-built. Ask clarifying questions before starting something large.

## Versioning

Settings shows `beta <version>` (`src/core/version.ts`). The number lives
only in `package.json`'s `version`; `APP_STAGE` holds the `beta` label.

- Every change delivered to `main` bumps the patch: `0.5.0` → `0.5.1`.
- A big change (a new tab, a new kind of storage, a finished phase) bumps
  the minor instead, `0.5.x` → `0.6.0`. Say so in its proposal; the owner
  confirms.
- `beta` stays until the owner drops it.
- Bump with `npm version <x.y.z> --no-git-tag-version`, so
  `package-lock.json` follows.

## Verification constraints

**The whole suite is designed to need no browser**, which is what makes it
runnable in CI. Verify headlessly, and never claim anything about how the app
*looks* unless you have actually rendered it and seen it. What the suite does
verify:

- `tests/*.test.ts` bundle with esbuild (`scripts/test.mjs`) and run in Node.
- DOM tests boot the real UI in jsdom (`tests/dom-setup.ts`), which stubs canvas
  and gives every element a 320x200 box so Leaflet's zoom maths works.
- BLE is tested against `tests/fake-gatt.ts`, a stand-in GATT stack. Real
  trainers have never been connected to this code.
- The Strava relay (`relay/src/index.ts`) and client (`src/activity/strava.ts`)
  are tested against stand-in `fetch`es; Strava itself is never called. The
  real flow has been checked by hand only up to the relay's code exchange.
- Every test file runs in its own Node process, several at once, so no globals
  leak between files. Within one file, `dom-setup.ts` installs jsdom's `Blob`,
  which Node's `FormData` rejects; the Strava tests put Node's `Blob` back.
- Never let a test wait out a real timeout: a silent meter needs its
  `crankTimeoutMs` / `zeroTimeoutMs` shortened (two forgotten ones cost 90 s a
  run). Wait with `until`, not a fixed sleep, unless the time itself is what
  is being tested.
- FIT encoding and decoding are validated against Garmin's own `@garmin/fitsdk`,
  which independently confirms field numbers, scaling and CRC. Keep doing that
  for any new FIT field — it is the only thing standing between a plausible
  file and one Strava rejects.

Prefer extracting pure functions and testing those over asserting on rendered
output. `xForDistance`/`distanceForX` in `src/ui/elevation-graph.ts` exist as a
pair precisely so the drawing code and the hit test cannot drift apart.

## Traps

- **Speed units differ by layer, deliberately.** `Telemetry.speed` is km/h
  (what sensors report, what the dashboard shows); `TrackPoint.speed` is m/s
  (what GPX and FIT store). Both are documented at their definitions. Check
  before converting.
- **On a route, speed is not the sensors' speed.** `SessionSnapshot.speed` and
  `Sample.speed` are the virtual speed from power + route gradient
  (`stepSpeed` in `physics.ts`). `live.speed` is still the raw sensor value.
  Read `snapshot.speed` for anything the rider sees or the FIT records.
- **`effectiveGrade` is the road, not what the trainer is sent.** In a virtual
  gear the session sends `brakeGrade` (`src/session/gears.ts`) instead, worked
  out from the gear and cadence; the screen shows the road's. It undoes the
  trainer's own sum, so it and the 0x11 command must share `SIM_CRR`/`SIM_CW`.
  Whether a gear is in force is decided once, by `snapshot.gear`. With shifting
  on, speed comes from power even without a route.
- **FTMS Indoor Bike Data bit 0 is inverted** — "More Data": instantaneous
  speed is present when the bit is *clear*. A test packet got this wrong before
  the parser did.
- **The power comparison never reads `hub.snapshot()`.** The snapshot
  holds one merged power, and a meter set to Cadence only (`hub.restrict`)
  has its power dropped before it gets there. `PowerComparison`
  (`src/devices/power-recorder.ts`) listens to the two devices'
  `onTelemetry` directly and bins by arrival time, not a timer. Its
  arithmetic is pure, in `src/devices/power-compare.ts`. The CSV is the
  raw seconds, with no carry-over; the stats and graph use the aligned rows.
- **Cadence only lives in the known-device record** (`cycle-indoors.ble-known.v1`,
  `pair.ts`), not in settings: per browser, kept on re-pair (`rememberIn`),
  gone on Forget. Every place that registers a device calls
  `applyRememberedUse` straight after, before connecting.
- **One GATT operation at a time per device.** Every control-point exchange is a
  single slot in one queue (`FtmsControlPoint`). Splitting "request control"
  from "send target" let commands interleave and delivered targets out of
  order. Do not add a second write path.
- **Chrome returns the same characteristic object after a reconnect**, so
  notification listeners stack up and every packet gets handled twice. They are
  scoped to the link with an `AbortController` in `BleDevice`.
- **The ride screen's graphs repaint only when their redraw key changes**
  (`drawKey` in `ProfileGraph` and `ElevationGraph`). The session ticks every
  frame, so without the key both canvases repaint 60+ times a second. Any
  new input a graph draws must join its key, or it goes stale on screen; a
  change the snapshot cannot show (settings) calls `invalidate()`. The
  elevation area and outline are drawn from `binColumns` (one entry per pixel
  column), never point by point: a 27k-point route was 5–12k fills a paint.
  `tests/ride-render-cost.test.ts` guards this.
- **Lap wraps teleport the rider** to the course start, so altitude deltas over
  8 m/s are discarded when totalling ascent, in both `computeMetrics` and the
  FIT exporter.

- **Strava's consent page lets the rider untick "upload activities"** and
  still sends a code. Check the granted scope before exchanging it; Strava
  reports scopes comma-separated in the redirect and space-separated in the
  token reply.
- **Strava refresh tokens rotate**, and the old one dies at once. Every
  refresh goes through `exclusive` (a Web Lock) and re-reads storage first,
  or two tabs refreshing together log the rider out.
- **The catalog is built with the app's own parsers**, through `loadFile`, in
  Node with jsdom's `DOMParser` (`scripts/catalog/main.ts`). Do not add a
  Node-side XML parser for speed: the index's duration/TSS/ascent would drift
  from what the ride shows. `tests/catalog-parity.test.ts` guards this.
- **Catalog files are keyed by content hash** (`files/<sha256>.<ext>`), and
  sync uploads `index.json` *after* every file and deletes *after* the index.
  Reordering either lets riders fetch an index that points at missing files.
  Sync's diff is against the bucket's own index; files orphaned by a failed
  run are never listed there and so are never cleaned up (harmless).
- **A plan is a folder, ordered at build time** (`sortPlan` in
  `src/catalog/build.ts`): by sub-folder, then by the titles' `N.M` sequence
  when *every* title in the plan has one, else by file name, all in natural
  order. Both cases occur in the owner's plans; check the real `content/`
  before changing the rule. The order is fixed in the index. Never sort plan workouts again in the app, and
  never sort ids with plain `<`: `_10_` would land before `_2_`. Many Zwift
  plan files (rest days, swims, runs) have no blocks and are reported as
  problems on every build; that is expected, not a regression.
- **`import.meta.env` does not exist outside Vite**: code under `src/` that
  the suite or the catalog script imports must read it as
  `import.meta.env?.X` (see `src/catalog/config.ts`).
- **One IndexedDB database, `cycle-indoors`** (`src/library/db.ts`), now at
  version 3: `files` (My library, keyed by SHA-256), `plan` (the followed
  plan), `done` (done marks, keyed by Library entry key), `rides` (the ride
  log, keyed by start time) and `refs` (My library files known from a
  restored backup but not on this device, keyed by SHA-256). Versions 1 and
  2 are in real browsers; the upgrade handler only creates missing stores,
  so it keeps their data. A new feature that needs storage, such as ride
  persistence, bumps `DB_VERSION` and adds its stores in the upgrade
  handler; it must not open a second database.
- **Done marks are keyed by Library entry** (`catalog:workout:<path>`,
  `builtin:<id>`, `mine:<sha256>`), not by file hash, so renaming a catalog
  file resets its mark. The summary learns which entry was ridden from
  `src/library/loaded.ts`, a `WeakMap` keyed by the parsed `Workout`: any
  new load replaces the session's workout object, so never copy or rebuild
  a `Workout` between loading and finishing, or the offer silently
  disappears. The store never rejects on
  open: a refused browser gets `UNAVAILABLE_STORE`, and the UI says so.
  Tests use `fake-indexeddb`'s `IDBFactory` passed in explicitly, never its
  `auto` import, which would leak a global into every later test file.
- **Backups are a profile of references, never bytes** (`src/backup/`). A
  backup holds done marks, the followed plan, personal settings, the ride
  log and My library as `StoredRef`s (no `bytes`). Never add Strava tokens:
  they rotate, and a restored copy would log the other browser out. Never
  add the recovery key either.
- **Restore is a full replace in one transaction** (`replaceProfile` in
  `db.ts`), never a merge, at the owner's choice. It deletes My library
  files the backup does not reference. The transaction aborts explicitly
  on any error, because a put that throws would otherwise let the writes
  before it commit. Backing up is just as blunt: the vault's `PUT` has no
  preconditions, so the last backup wins.
- **Settings are personal or device-only** (`DEVICE_SETTINGS` in
  `settings.ts`). `tests/backup-profile.test.ts` lists every key, so a new
  setting fails the suite until it is put on one side on purpose.
- **Rider data is edited on Profile and survives Settings' reset**
  (`RIDER_SETTINGS` in `settings.ts`). A new setting shown on Profile goes in
  that list too, or Reset to defaults wipes a value that is not on its page.
- **Step days with `addDays`** (`src/profile/days.ts`), never by adding
  86,400,000 ms: when the clocks change that repeats a date or skips one.
- **FTP and weight history is recorded by Profile's fields** (`save` in
  `rider-data.ts`), not by `settings.patch`: a restored backup patches FTP too
  and is no change. New code that changes FTP must record it itself.
- **Catalog state, entries and loading live in `LibrarySource`**
  (`src/library/source.ts`), one instance shared by the Library and Profile.
  Never load a file from a view: its one guard is what stops two loads at once.
- **The recovery key's check symbols are a weighted sum mod 1021, not a
  hash.** That guarantees every single-symbol typo and every swap of
  neighbours is caught; a 10-bit hash let about one in a thousand through.
  The suite tries them all.
- **The vault bucket (`cycle-indoors-vault`) is private and separate from
  the public catalog bucket.** Never point the vault at the catalog bucket,
  and never give it r2.dev access. `vault/` is a separate Worker from
  `relay/`, which stays stateless.
- **A phone's command names a result, never a button** (`gear+`, `pause`; no
  "plus" or "toggle"), so one that crosses a block change does nothing instead
  of the wrong thing. `applyCommand` (`src/remote/host.ts`) is the only place a
  command becomes a `Session` call; add new ones there and to `COMMANDS`.
- **Never compare the laptop's and the phone's clocks.** A command echoes the
  laptop's own timestamp plus the time the phone waited (`commandAge`).
- **`src/remote/protocol.ts` is bundled into the `remote/` Worker too**: it
  must import nothing, and a change to it means deploying the Worker first. The
  room must not use storage or logs, and `src/remote/main.ts` must never pull
  in `session/` or `devices/` (`tests/startup-bundle.test.ts`).
- **Reading from an R2 bucket that does not exist returns `403: Forbidden`**,
  not a 404 (confirmed 2026-10-25: the same login read fine once the bucket
  was created). A 403 can also mean a login without R2 access. A missing *object* is "The
  specified key does not exist." — the sync treats only that as an empty
  bucket.

- **Two themes, and the 3D window is in neither.** `<html data-theme>`
  holds the resolved theme (`src/core/theme.ts`); `index.html` repeats the
  rule inline so a light page never flashes dark. Every 2D colour is a CSS
  token defined in both sets at the top of `styles.css`, or a field of
  `GraphPalette` (`src/ui/graph-palette.ts`) for canvases; a new literal
  colour shows as a dark patch in light. The dark token set is also pinned
  on `.scene-dialog`, and `drawWorkoutGraph`/`drawElevationProfile` default
  to `DARK_GRAPH`, which is what keeps the 3D window and the saved summary
  images dark without either knowing about themes. So never pass a palette
  from `summary-image.ts` or `route-scene-view.ts`, and a graph whose
  colours follow the theme must add `currentTheme()` to its `drawKey`. Zone,
  gradient and map colours are deliberately the same in both themes.
- **Only `src/scene/render/` may import `three`.** It is a separate
  ~135 KB gzipped chunk, fetched when a 3D view first opens; one stray import
  elsewhere pulls it into the main bundle (`grep -rn "from 'three'" src`). The
  window and its tests talk to the renderer only through
  `src/scene/render/types.ts`, which never imports it.
- **The suite cannot create WebGL**, so it never sees the 3D view drawn.
  Every spatial rule (where the road is, what repeats, what keeps clear of
  it, how high the land is, how the rider and camera move) belongs in a pure
  `src/scene/` module; the renderer only draws what they decide, and the
  window is tested with a fake renderer. The 3D suites were cut back on
  purpose (2026-11-15) to the rules that fail silently: shared tile edges, a
  repeated stretch drawn once, the drawn gradient cap, and a long route
  staying light. Everything else is judged by the owner in a real browser;
  do not grow them back without being asked. Claims about how it looks need
  a real browser.
- **The 3D view's heights are not the ride's.** `view-profile.ts` fits drawn
  heights within ±20% and 2 points per 10 m; readouts, the climb banner and
  playback speed read `course.at(d)`. The window builds its own `Course` and
  never touches `courseStore` or the session.
- **A repeated stretch is drawn by its first pass** (`passes.ts`): the rider
  on a later pass rides `px/pz/ph`, the drawn line, not the GPS line. So
  chunks are chosen by distance in space, not along the route, and scenery
  clearance is measured against the drawn lines.
- **Shared vertices are bit-identical only by construction.** Ground tiles
  and road chunks (`src/scene/mesh/`) round every horizontal coordinate to
  1/256 m (`quantise` in `ground.ts`), subtract one integer origin shared by
  the whole scene, and are drawn with an identity matrix; a re-base shifts
  the buffers in place (`shiftPositions`). Never position a piece by its own
  group offset or build it relative to its own origin: the two sides of a
  seam would round differently and crack. Normals at a tile edge come from a
  border ring for the same reason.
- **"Drawn height" is the mesh, not a function.** `drawnHeightAt`
  interpolates the 10 m lattice on the tiles' own diagonal, and `surfaceAt`
  adds the verge and road triangles exactly as `road-mesh.ts` splits them
  (both sides on the same diagonal, corners rounded). Scenery, the camera
  and skirts use these, never `latticeHeight` between lattice points. A
  change to how either mesh splits a quad must change these too. No suite
  catches a mismatch any more: it shows as floating or buried scenery.
- **A pond never changes a lattice point within `POND_UNTOUCHABLE`
  (about 20 m) of any pass**: the road's footprint, flat zone, edge skirt
  and the floating check 1 m past the edge read those. A verge reads
  further, to about 34 m (`VERGE_READS`), so `vergeWidth` cuts the verge
  to 0 on any side whose reach a pond changes; the road edge then meets
  the ground as it does wherever no verge fits. Change either distance and
  the seams must be checked again in a browser with ponds on.
- **Ponds sit by the road on purpose.** At 100–400 m the owner found
  none, and even at 30–60 m they were 0–12 px tall: the eye is 1.5 scene
  units over land drawn up to 4× taller, and the window shows only ±46°
  across, so a pond is seen ahead and at a slant. Visibility rests on:
  - the level coming from the road-side (untouchable) shore, not the
    lowest shore anywhere;
  - the rest of the shore brought to a low ring just above the water;
  - only nearly level road (`BANK_SPREAD`, `MAX_SLOPE`) getting ponds;
  - a sight lane kept clear of scenery.

  A pond's level comes from the lattice *before* ponds, so neighbours
  closer than `separation` are both dropped; the decision reads only the neighbours'
  provisional ponds, so it never depends on the order cells are asked in.
  The ground has ponds only when `buildGround` is given the route's `Land`.
- **`forEachSegmentNear` and `forEachRoadNear` are not re-entrant**: they
  share visited marks and scratch arrays. Collect hits first, then do
  anything that searches again (a verge ring, a lattice height).

## Decisions worth not re-litigating

- `setResistance` is **deliberately unimplemented**: FTMS defines the target as
  a `uint8` at 0.1 resolution, which cannot express the 0–100 ranges trainers
  advertise, and implementations disagree. ERG and simulation cover everything.
- The simulated trainer and strap are **off by default** and folded away under a
  disclosure, and are never auto-started when real hardware is known. The
  simulated power meter (`MockPowerMeter`) is added only by its own button
  and never on load; it reads low on purpose, for the power comparison. Invented
  numbers must never be mistakable for a sensor.
- The mini map **does not keep the rider centred**: it eases the marker every
  frame and only pans once the rider leaves a dead zone. Pinning to the centre
  means the whole world moves on every update, which reads as jitter. It also
  uses the SVG renderer, not canvas, because canvas layers visibly shift
  against the tiles during a pan.
- Leaflet is **lazy-loaded** and the map is not offered at all without a route.
- Elevation is smoothed over a 30 m window before gradient and ascent are
  computed; raw GPS altitude is unusable for gradient.
- A workout running out **does not end the ride** — it hands over to free
  riding until the rider presses Finish.
- Strava approval opens in a **pop-up, not a redirect**, so the in-memory ride
  is never navigated away from, and the callback reports over a
  `BroadcastChannel`, not `window.opener`, which a COOP header would sever.
  Auto-upload never opens the pop-up itself.
- Strava tokens are in their own `localStorage` key, **not in settings**, so
  "Reset to defaults" does not disconnect.
- `base` in `vite.config.ts` comes from `BASE_PATH` so GitHub Pages can serve
  from a subpath; it stays `/` locally.

## Seams for later work

- `src/devices/types.ts` — `Device` and `TrainerControl`. A Wahoo or Tacx
  adapter implements the same two methods over its own proprietary control
  point and nothing above it changes.
- `src/session/session.ts` — owns every trainer write and throttles them
  (one per 500 ms, latest wins). New control paths belong here, not in the UI.
- `src/activity/fit-export.ts` — already produces an upload-ready activity, so
  the Strava integration needs no new encoding.
- `src/catalog/` — the content catalog. `build.ts` is pure (files in, index
  + hashed files out) and `sync.ts` takes a `BucketRunner`, so both run in
  the suite; only `scripts/catalog/main.ts` touches the disk and Wrangler.
  `summary.ts` is meant for the browser too (My library), so a file reads the
  same wherever it is listed.
- `relay/` — the Strava relay (Cloudflare Worker), already deployed and
  verified with a real authorization code; `src/activity/strava.ts` is its
  only caller. Strava requires `client_secret` for
  the code exchange *and* every refresh (access tokens last 6 h, refresh tokens
  rotate) and has no PKCE, so this is not optional. It also forwards a fixed
  set of Strava API calls (upload, upload status, athlete, deauthorize) with
  the rider's own bearer, because Strava is blocked in some countries while
  Cloudflare is not: once connected, the browser never calls `strava.com`, so
  only Connect needs a VPN there. Forwarded, never stored or logged; the relay
  stays stateless and tokens stay in the browser. Add a route to the fixed
  list rather than proxying a path pattern. Never put the secret
  anywhere but `wrangler secret put` or the gitignored `relay/.dev.vars`.
  Strava's API base moves to `https://api-v3.strava.com` from 2027-01-04;
  that is `STRAVA_API_BASE` in the relay, not an app change.
