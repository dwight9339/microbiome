# Architecture

## Goals

1. **Content is data.** Scenes, creatures and behaviour live in packs, not code.
2. **Hardware-agnostic core.** Display size, pixel format, MCU, RTC and sensors
   are the platform's business. The core is plain C11 with no heap, no OS,
   and no SDK includes.
3. **Small and predictable.** Fixed-capacity pools, a pack read in place from
   flash, strip rendering instead of a framebuffer.

## The engine/host split

The host owns the main loop and hardware; the engine is a library it calls:

```c
mb_engine_init(&eng, pack, size, &cfg);   // cfg: display w/h, pixel format, seed, host callbacks
for (;;) {
    mb_engine_update(&eng, dt_ms, input_bits);              // logical inputs: MB_IN_LEFT...
    for (y = 0; y < H; y += STRIP)
        mb_engine_render_strip(&eng, y, STRIP, buf, stride); // native pixels, then DMA/blit
}
```

Host services are optional callbacks in `mb_host_t`:

| Callback | Used for | If absent |
| --- | --- | --- |
| `wall_time` | real time of day/date (RTC, NTP, OS) | simulated clock from the pack's `clock:` section |
| `read_sensor(name)` | world variables declared with `sensor: <name>` | the variable's own definition (markov, step...) |

Porting to a new device means writing those few functions plus a display
driver that can accept strips. Nothing in `core/` changes.

The four hosts in the tree:

| Host | What |
| --- | --- |
| `platform/sdl` | `mbsim`, the desktop simulator with hot reload and a debug overlay |
| `platform/headless` | `mbsnap`: PNGs, panoramas and `--info` dumps for CI, art review and agents |
| `platform/rp2350` | Pico 2 firmware |
| `platform/wasm` | The core compiled with `clang --target=wasm32`, freestanding (a six-function libc shim, no Emscripten). `mbw.c` exports a small C API; `microbiome.js` wraps it for browsers and Node. The pack and framebuffer live above `__heap_base` and linear memory grows to fit. Introspection crosses the boundary as JSON. CI checks it renders pixel-identically to `mbsnap`. |

### Introspection

Tools (the simulator overlay, `mbsnap --info`, the web viewer, the planned
[studio](studio.md)) use read-only queries in `mb.h` instead of poking at
`mb_engine_t`:

- `mb_actor_info`: name, state, feet, sprite rect, id, target, time in state,
  age, leaving.
- `mb_spawn_info`: whether each spawn rule is eligible, and if not, why
  (`MB_SPAWN_BLOCK_COND` with the failing variable, `_MAX`, `_COOLDOWN`,
  `_CAP`), plus `mb_spawn_next_tick_ms`.
- Variables: `mb_var_label`, `mb_var_value_label` (any value's enum label),
  `mb_var_pinned`; camera: `mb_camera_view`; clock: `mb_day_minute`, `mb_get_date`.

## Coordinates, scale, and resolution independence

- The **world** is a rectangle in *art pixels* (forest: 1280×300).
- The display shows a **viewport** of it: `view = display / scale`.
- `scale` is an integer (pixel art only looks right at integer scales). Auto
  picks the smallest scale whose viewport doesn't exceed the world:
  320×240 → 1× (320×240 view); 480×480 → 2× (240×240 view); 1920×1080 → 4×.
- The **camera** (Q8 fixed point) pans within the world and is clamped to it.
  If the world is smaller than the viewport, it's centred and letterboxed.

A larger or differently-shaped display therefore shows *more* or *less* of the
same world, never a stretched one, and packs don't need per-device art.

**Parallax.** Each layer has a horizontal/vertical scroll factor. The default
`auto` makes a layer's edges meet the world's edges at the extremes of camera
travel: `(layer_w - view_w) / (world_w - view_w)`. A narrow mountains layer
scrolls slowly, a world-sized layer moves 1:1, and a foreground wider than the
world moves faster than 1:1. Because it is computed at init from the actual
viewport, it adapts to any display.

## Rendering

```
for each display row:
    vy = row / scale
    if vy is new:  compose line[view_w] (8-bit palette indices):
                     clear → back layers (+ particles placed "above" them)
                     → actors sorted by feet-y (minus pixels under occluders
                       they're behind) → front layers → top particles
    expand line through the 256-entry LUT into native pixels, × scale horizontally
```

- Only a **strip** buffer is needed (RP2350: 2 × 320×16×2 B = 20 KiB,
  double-buffered so the CPU renders strip N+1 while DMA sends strip N).
- Index 0 is transparent in every image.
- The **LUT** maps palette index → native pixel (RGB565 BE/LE, XRGB8888). It's
  rebuilt about once per game-second by blending the two lighting keyframes
  around the current time, so day→dusk→night costs 256 lerps, not per-pixel work.
- On RP2350 the per-pixel functions are placed in SRAM via the `MB_HOT` hook
  (XIP flash execution would stall on cache misses).

## Simulation

All of this is driven by pack data:

- **Clock**: the host wall clock if available, else simulated (configurable day
  length and start). `mb_set_time_scale` fast-forwards for testing.
- **World variables** (`int32` blackboard, ≤ 32): built-ins `minute`, `hour`,
  `month`, `day`, plus pack-defined:
  - `step`: a step function of an earlier variable (e.g. `phase` from
    `minute`, `season` from `month`)
  - `markov`: a weighted Markov chain stepped every N game-minutes (weather)
  - `const`
  - any of them can be overridden by a host sensor.
- **Conditions**: AND of clauses over variables (`in`, `not`, `eq`, `lt`,
  `between` with wrap-around...), compiled to a table and deduplicated.
- **Spawning**: every interval, with some chance, one eligible spawn rule is
  picked by weight (condition true, under its `max`, cooldown expired). It
  spawns a group of 1..n at a world edge, a place, or off-camera.
- **Actors** run a weighted random **state machine**. A state has an animation,
  a movement (`idle`, `wander`, `seek <affordance>`, `exit`, `flee`), a
  duration, and weighted `next` states (optionally conditional).
  - **Reactions** are tag-based ("enter `alert` if any actor tagged
    `predator` is within 90 px"), so adding a species never requires editing
    the others.
  - **Despawning**: a `despawn_when` condition or a lifetime switches the
    actor to its `leave` state (walk off-screen, fly away, go into a burrow).
- **Places** are points in the world that offer **affordances** (`drink`,
  `perch`, `burrow`...). Actors seek affordances, not specific places, so new
  scenery works with existing animals.
- **Obstacles** are ellipses in a lane (a pond). Walkers route around them
  over a tiny visibility graph (start, target, and the corners of each
  obstacle's box). They follow the first leg and replan at each corner.
- **Colliders** are actor footprints: an ellipse round the feet. A walker
  treats another actor's footprint, grown by its own, as a small obstacle.
  Planning includes the few nearest ones on the straight line to its
  target, and each step is checked against all of them. A blocked walker
  replans, or waits if the other walker will go round instead (the later
  slot goes round). If the other stands on its target, it has arrived. If
  it is still blocked after a second, it stops, or walks through if it's
  leaving the world. Standing actors are never pushed.
- **Occluders** let actors pass behind painted scenery (a boulder, a trunk):
  a cropped 0/1 mask plus the y where the object meets the ground. When an
  actor's feet are above that base, its pixels under the mask are skipped, so
  the painting shows through. Feet-y is the depth, the same rule that orders
  actors among themselves. Occluders only affect drawing; obstacles keep
  walkers out of the object's footprint.
- **Motion** ripples painted water: inside a weight mask on a layer, each
  image row shifts sideways by `amp * weight * sin(time - row)`, taking
  pixels only from inside the mask so the shore stays still. It is computed
  while the row is drawn, so it needs no extra memory and no new art.
- **Particles**: snow, rain, fireflies and stars. They are world-space but
  wrapped to the viewport width, fade in and out with their condition, and can
  blink, wander and sway.
- **Camera autopilot**: after `idle_drift` seconds without input, the camera
  holds a framing and only occasionally glides to a clearly better one. It
  never follows an animal. Framings a quarter view apart (at most one view
  away) are scored by the animals in them: resting ones count more than moving
  ones, and leaving or fleeing ones don't count. A glide needs a clear win,
  runs at `drift_speed` (a few px/s) with an eased start and stop, and is
  followed by a hold of at least 3 minutes. The camera won't reverse
  direction within 8 minutes, and an empty scene stays put. The goal is a
  view that has changed when you look back, without you seeing it move.

## Pack binary format

`packc` emits one little-endian blob: a header with a section table
(offset+count per section), then fixed-size record arrays, a BLOB section
(pixels, variable tables) and a STRINGS section. All sections are 4-byte
aligned so the engine can cast pointers directly into memory-mapped flash.
`mb_pack_bind` range-checks every cross-reference once at load time, so the
hot paths index without checks. A malformed pack is rejected with an error,
never a crash.

`core/include/mb/pack_format.h` is the contract. Any struct change must be
mirrored in `tools/packc/packc.py` (struct formats and size asserts) and
`MB_PACK_VERSION` bumped.

## Budgets (RP2350, forest pack)

| | |
| --- | --- |
| Flash | ~1.5 MB of 4 MB (the pack is ~1.4 MB, almost all uncompressed 8bpp pixels) |
| SRAM | ~34 KB static: engine state 8.5 KB, strip buffers 20 KB |
| SPI | 320×240×2 B = 150 KB/frame. At 37.5 MHz that's ~33 ms (≈30 fps max); at 75 MHz ≈60 fps |

**Not yet measured on real hardware:** render time per frame, and the cost of
reading layer pixels through the XIP cache. The serial `stats` command prints
both once it's running.

## Roadmap / known gaps

- **Image compression.** Run-length encoding of transparent runs would shrink
  the mostly-empty foreground layer by about 90% and speed up rendering.
  Optionally 4bpp images.
- **Palette banks.** There is one global 255-colour palette today. Per-layer
  banks would allow richer art.
- **Lighting modifiers** by weather (overcast = desaturate), and backlight
  dimming at night (it would need a host `set_brightness` callback).
- **User events.** A/B buttons are plumbed through but unused. Dropping food
  would be a pack-defined "player-spawned actor" plus a `food` tag/affordance
  that animals already know how to seek, so it needs no special case.
- **Place occupancy** (one owl per branch), joint interactions (chase), and
  world wrap-around.
- Second RP2350 core: rendering could be split across both cores if profiling
  shows it's needed.
