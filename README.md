# Cycle Indoors

A browser-based indoor cycling app. Ride structured workouts with a smart
trainer in ERG or simulation mode, read power and heart rate from Bluetooth
sensors, ride a GPS route as the course, and export the ride as a `.fit`
activity or send it to Strava.

Inspired by [Auuki](https://auuki.com/) ([source](https://github.com/dvmarinoff/Auuki)).

## Running it

```sh
npm install
npm run dev        # http://127.0.0.1:5173
npm test           # ~1600 checks in ~10 s, no browser needed
npm run build      # typecheck + production build into dist/
```

Pairing sensors needs Chrome, Edge or another Chromium browser. Web Bluetooth
does not exist in Safari or Firefox, and it only runs over `https` or on
`localhost`/`127.0.0.1`.

## Features

### Riding

- **Workouts** from `.zwo` (Zwift) or `.fit` files, by file picker or drag and
  drop, plus six built-in workouts and a published catalog.
- **Live ride view**: tiles for power, target, heart rate, cadence and time,
  with a workout profile coloured by power zone and your power and heart rate
  drawn over it. Block targets are shown in watts and % FTP.
- **ERG with control**: nudge the target with bias, or type exact watts for
  the current block. Free riding holds either a gradient or a power you set.
- **Virtual shifting** (Settings, off by default): 24 gears while riding a
  gradient, on any FTMS trainer with an ordinary cassette. No Cog and no
  shifter needed. See [Virtual shifting](#virtual-shifting).
- **Phone remote**: press **Phone** on the ride screen and scan the code to
  shift, change ERG bias, switch ERG / Free, pause, lap and finish from your
  phone. See [Phone remote](#phone-remote).
- **The workout ending does not end the ride.** It hands over to free riding
  until you press Finish.
- **The clock only moves forward.** Only next block (`▶|`) and `+30s` move it,
  so a stray tap cannot send you back.
- **Built for a long ride**: the screen is kept awake, and the ride keeps
  going in a background tab.
- **Shortcuts**: Space (start/pause), ↑/↓ (bias), →/← or Page Up/Page Down
  (harder/easier gear), `L` (lap), `M` (map), `W` (workout panel).
- **Your own training zones** (Profile → Edit power zones / Edit heart-rate
  zones, each a pop-up): 7 power zones and 5 heart-rate zones. Each one shows
  its range in % of FTP or max HR and in watts or bpm. They start as the standard formula (power 55/75/90/105/120/150 %
  of FTP, heart rate 60/70/80/90 % of max HR). Set any zone's upper bound in %
  and the next zone starts there. Bounds are kept as %, so a new FTP moves the
  watts with it. Reset to formula undoes your edits for one table. The ride
  screen, the summary and the Strava description use your zones; the Library
  keeps the standard ones.

### Trainer and sensors

- **FTMS smart trainers**: ERG targets and simulation (gradient) mode over the
  FTMS control point.
- **Heart rate straps, power meters and speed/cadence sensors.** When two
  devices report the same thing, a dedicated sensor beats the trainer's
  estimate.
- **Cadence only.** A power meter's row on the Devices tab can be set to
  Cadence only: the app then takes just its cadence, and power (and speed)
  come from the trainer. It switches at once, mid-ride too, and is
  remembered per meter in this browser until you Forget the meter. It is
  not a setting, so a backup does not carry it.
- **Power comparison** (Settings) records a trainer's and a power meter's
  power side by side, to decide which to trust. Start it and ride; it keeps
  recording if you switch tabs or ride a workout, and never changes the
  ride. Live: both 3 s powers and their difference. After Stop: a graph of
  both and their difference, and stats: averages, mean and mean absolute
  difference, the trainer's delay (allowed for in the stats), a linear fit
  (slope and offset) and the difference per 50 W band. The result stays
  until the next test or a reload, and downloads as CSV; nothing is stored.
- **Reconnects on its own** after a dropped link, and pushes the current target
  to the trainer again.
- **Spin-down calibration** for trainers that support it, from the Devices tab.
- **Zero a power meter** (offset compensation) from its row on the Devices
  tab, when the meter says it supports it, between rides only. The row shows
  the offset the meter reported and how far it moved since the last zero,
  and says "Not zeroed today" until it has been zeroed that day. The last
  zero is remembered per meter in this browser, like Cadence only.
- **A power meter's crank length**, on its row, for meters that let it be
  read and set: shown when it connects, and changed between rides by
  writing the new length into the meter, which is read back to confirm. The
  app stores nothing; the length lives in the meter. A meter that measures
  torque (spider, axle) says its power does not depend on it.
- **Bluetooth log**: with Debug tools on in Settings, you can download every
  packet exchanged, to diagnose a misbehaving trainer.
- A **simulated trainer and strap** for trying the app without hardware. They
  are off by default, so invented numbers are never mistaken for a sensor.
  A **simulated power meter** can be added beside them, on its own button,
  to try Cadence only, zeroing, crank length and the power comparison; it
  reads a few percent below the simulated trainer, zeroes with a made-up
  offset, starts at a 172.5 mm crank length, and is not kept after a
  reload.

### Routes

- **A `.gpx` or `.fit` route becomes the course.** The elevation profile sits
  under the power graph, with live gradient and metres climbed, and the route
  shows on a draggable corner map.
- **Follow route**: while riding free, the trainer gets the road's gradient.
- **Speed from physics**: on a route, speed comes from your power, weight and
  the gradient, so climbs are ridden at climbing speed even in ERG.
- **Route smoother** (Settings, or Smooth on any Library route) takes GPS
  noise and sudden ramps out of the elevation. Choose a preset or set limits,
  compare before and after, then ride the result or download it as `.gpx`.
- **Route 3D preview** (off by default: turn on *Route 3D preview* in
  Settings, then 3D view on any Library route): the route ridden in
  pixelated 3D on simulated power, seen first person from the saddle, with
  climbs, bends and repeated roads drawn once. The land changes along the
  way, between fields, meadow, farmland, woods, forest, heath and rocky upland,
  chosen from the route's height and gradient, with ponds beside the road
  where it runs nearly level, their water from about 20 m off it. Near the
  rider, grass, flowers and stones dot the ground, and reeds edge the ponds.
  A Season choice (Spring, Summer, Autumn, Winter) changes only colours
  and which trees are bare: autumn leaves, winter snow with the road kept
  clear, bare broadleaf trees and frozen ponds. Nothing moves, and it opens
  in Summer every time. It is all made up from the route alone, so it will
  often be wrong for the real place, and nothing about the route leaves the
  browser to build it.

### Library

- **One place for everything**: built-in workouts, the published catalog and
  My library, with search and filters by duration, distance, ascent and tags.
- **My library**: every file you load is kept in the browser and listed after
  a reload.
- **Training plans**: follow one, mark workouts done, and the next undone
  workout is offered as **Up next**. Click a workout in a plan to open it in
  place and see its profile, description and blocks before you ride it.
- **3D view** on a route's details (shown only with the Route 3D preview
  setting on) opens the Route 3D preview in a window of its own. It is a preview: it never changes the ride's course, the session
  or the trainer, so it works mid-ride too. Play rides it at 80–450 W through
  the ride's own physics, at 1×, 4× or 16×; click the profile to jump.

### After the ride

- **Summary**: power, NP, IF, TSS, heart rate, climb and how closely you held
  the target. The whole ride is drawn on the workout graph, with your power and
  heart rate over the blocks, and a route ride gets its elevation profile
  underneath. Separate charts show time in your power zones and heart-rate
  zones, as set on the Profile tab.
- **Images**: Save graph image and Save stats image write PNGs of the graph
  and of every number, for sharing. Strava does not accept images from apps,
  so to put them on the activity you add them on Strava yourself.
- **`.fit` export.** A route ride carries its GPS track, so Strava draws the
  map.
- **Strava upload**, by button or automatically on finish, once connected in
  Settings. The activity's description names the route and the workout, then
  lists the summary's numbers and time in your zones. Strava's own zone
  charts on the activity use the zones in your Strava account, not these.
  A route ride goes up as a Virtual Ride with its map; a ride without a route
  as an indoor (trainer) ride. Route rides uploaded before this was fixed went
  up as trainer rides, which Strava shows without a map: edit the activity on
  strava.com and untick the indoor/trainer option to bring the map back.
  Only connecting needs `strava.com` itself to be reachable: after that,
  uploads go through the app's relay, so where Strava is blocked a VPN is
  needed for Connect and not for each upload.

### Profile

- **Ride history**: a calendar with a square for every day of the last 12
  months, or of an earlier year. The more you rode that day the darker the
  square, in steps at 30, 60 and 90 minutes. Press a day to see its rides.
- **Totals** for this week, month and year. Weeks start on Monday.
- **Streak and weekly goal**: how many weeks in a row have a ride, and this
  week's ride time against a goal you set in hours. The current week never
  breaks a streak before it is over.
- **My rides**: a log of every finished ride's numbers, newest first. **Ride
  same session** loads the same workout and route again.
- **Fitness and form**: *fitness* is your average daily TSS over about six
  weeks, *fatigue* the same over about one, and *form* is fitness less fatigue
  as the day starts: above zero you are fresh, well below it you are tired.
  Only rides logged in this app count, and fitness reads low for the first 42
  days.
- **Personal records**: longest time and distance, most ascent, highest TSS,
  best 5 and 20 min power. Press one to see its ride. Best power starts with
  rides finished in 0.9.0 or later.
- **FTP and weight history**: each change is kept by day and drawn as a graph,
  from 0.9.0 on.
- **Rider**: your FTP, max heart rate, weights and training zones, and your
  FTP in W/kg. Reset to defaults in Settings leaves all of these alone.

### Backup

Settings → Backup stores your profile, encrypted, so you can move it to
another browser. The profile is your done marks, followed plan, personal
settings (training zones, weekly goal, FTP and weight history included), ride log and My library references. It is locked with a recovery
key that only you hold. **Lose the key and the backup is gone.** Restoring
**replaces** the profile on that device; it does not merge.

### Theme

Settings → Theme switches the app between **Dark** (the default), **Light**
and **System**, which follows the device's light or dark setting and changes
with it, mid-ride included. Zone, gradient and map colours are the same in
both themes. The Route 3D preview and the saved summary images always stay
dark. The choice belongs to the device, so a backup does not carry it.

### Virtual shifting

Leave the chain on one gear and let the app change the brake instead:

1. Shift the bike to a gear with a straight chain and leave it there.
2. In Settings, turn on **Virtual shifting** and enter that gear's chainring
   and sprocket teeth. Nothing is assumed; there are no gears until both are in.
3. Ride free with **Grade**, on the slider or following a route. Shift with
   − / +, →/← or Page Up/Page Down. A Bluetooth page turner that sends those
   keys works too.

There are 24 gears, from 0.75 to 5.5, each about 9% harder than the last. You
start in the one nearest your real gear. The Target tile shows the gear next to
the road's gradient. In ERG, or holding watts, the trainer holds the power
whatever the gear, so shifting does nothing there.

**Which real gear?** The virtual gears are the same whichever you pick, but the
flywheel turns at the real gear's speed. A low one such as 34/34 is quiet and
suits steep climbs at low power, but has little momentum, and many trainers
cannot brake hard at low speed. If hard gears all feel alike, use a smaller
sprocket, such as 34/17 or 50/17.

With shifting on and no route loaded, speed comes from your power, because the
flywheel's speed no longer matches the gear you are riding.

### Phone remote

Press **Phone** on the ride screen and scan the QR code with the phone's
camera. A page with large buttons opens; there is nothing to install, and it
works on iPhone and Android, because only the laptop uses Bluetooth.

- **− / +** shift gears while a virtual gear is in use, and change bias by 1%
  in an ERG block. The phone names which. Otherwise they are off and say why.
- **ERG** and **Free** switch the mode, as the laptop's toggle does. The
  workout clock keeps running in Free, and Free stays on until you press ERG.
  Without a workout both are off.
- **Pause / Resume**, **Lap**, and **Finish**, which must be held for 1.5 s.
  After a finished ride, the next one is started on the laptop.
- The phone shows the gear or bias, the target, the ride timer and a countdown
  to when the block ends, and keeps its screen on while the page is open.

Both devices need internet. If the connection drops, the ride and the laptop's
own controls carry on, both sides reconnect by themselves, and taps that arrive
more than 2 seconds late are dropped. One phone works at a time. Anyone with
the link can press those buttons, until you press **Disconnect** or close the
tab.

The Phone button appears only where the remote service is set up
([docs/deploy.md](docs/deploy.md#phone-remote)).

### Version

The bottom of the Settings tab shows the app's version, such as `beta 0.5.0`,
so a report from a ride can be matched to the deploy it came from. The number
lives in `package.json`.

## What leaves the browser

Nothing, unless you send a ride to Strava, make a backup or connect a phone. A Strava upload
goes through the app's relay (`relay/`), which passes the `.fit` and your
Strava access token on to Strava and keeps neither. A connected
phone and the laptop talk through the app's remote service (`remote/`): button
presses one way; the ride's state, mode, gear or bias, target, timer and
when the block ends the other.
No power, heart rate or position is sent, and the service stores and logs
nothing. Settings are kept
in `localStorage`, and My library, done marks and the ride log in IndexedDB.
**The ride itself lives only in memory** until you download or upload it, so
reloading the page loses an unsaved ride.

## Not here yet

Ride persistence across a reload, reopening an old ride's graphs, calendar scheduling of
plans, accounts, uploads to anything but Strava, and steering.

## Layout

```
src/
  core/        event bus, formatting, power/HR zones, settings store, theme
  workout/     workout model, .zwo parser, .fit workout parser, built-in workouts
  fit/         FIT binary layer: CRC, profile tables, decoder, encoder
  activity/    track and course model, GPX and FIT activity read/write,
               elevation smoothing, Strava client
  session/     the ride engine (state machine, recorder, trainer commands),
               virtual gears, metrics, spin-down calibration, power meter zeroing
  devices/     Device/TrainerControl interfaces, hub, physics, simulated rider,
               power comparison (trainer vs power meter)
  devices/ble/ Web Bluetooth: parsers, GATT transport with reconnect, pairing,
               FTMS and Cycling Power control points, Bluetooth log
  ui/          app shell, ride view, graphs, mini map, summary, settings,
               devices, route smoother, power comparison, Library, Profile,
               Route 3D preview window
  scene/       Route 3D preview: route geometry, drawn heights, repeated
               passes, kinds of land and their colours, made-up ground,
               ponds, scenery and ground details, mesh builders, the
               first-person view, playback and chunking, all pure;
               render/ is the only code that imports three.js, loaded
               on first use
  catalog/     content catalog: index format, summaries, builder, sync, client
  library/     Library entries, search and filters, loading, the IndexedDB store
  profile/     what the ride log adds up to: calendar, totals, streak,
               records, training load, FTP and weight history
  ride-log/    the ride log's entry for a finished ride
  backup/      recovery key, encryption, the profile, the vault client
  remote/      phone remote: messages, connection, the laptop's end, the
               phone's page (its own small app, from remote.html)
public/        copied verbatim into the build: strava-callback.html
relay/         Strava relay (tokens and forwarded API calls), a Cloudflare Worker
remote/        phone remote service, a Cloudflare Worker; stores nothing
vault/         encrypted backup store, a Cloudflare Worker over a private R2 bucket
scripts/       test runner, catalog build/sync
tests/         Node-run suites, including full app boots in jsdom
samples/       a workout and a route to try the loaders on
```

## Extension points

- `src/devices/types.ts` defines `Device` and `TrainerControl`. Bluetooth and
  simulated devices both implement `Device`, so the session and UI never learn
  where the numbers came from. A Wahoo or Tacx adapter would implement
  `TrainerControl` over its own control point, and nothing above it would
  change.
- `src/session/session.ts` owns every trainer write and throttles them (one
  per 500 ms, latest value wins). New control paths belong there, not in the
  UI.

## Documentation

- [docs/deploy.md](docs/deploy.md): the Strava relay, the backup vault and
  the phone remote (what they do, and how to deploy them).
- [docs/catalog.md](docs/catalog.md): the content catalog, covering the
  `content/` layout, training plans as folders, and publishing to R2.
- [docs/testing.md](docs/testing.md): what each test suite covers.
- `openspec/specs/`: the detailed behaviour of each feature.

## Credits

Route tiles © OpenStreetMap contributors, dark basemap © CARTO. FIT is a Garmin
specification; the encoder and decoder here are written from the public profile.
