# Enclosure (concept v1)

Parametric CadQuery enclosure for prototype 1, updated for the narrower carrier
and confirmed direct-soldered modules. Current outer dimensions are approximately
**105.7 mm wide, 86.9 mm tall, 24.1 mm slab depth**, with a 44.7 mm deep desk
footprint and 12 degree backward lean.

## Build and inspect

From the repository root, using a project-local environment:

    python -m venv build/enclosure-venv
    build/enclosure-venv/Scripts/python.exe -m pip install -r hardware/enclosure/requirements.txt
    build/enclosure-venv/Scripts/python.exe hardware/enclosure/enclosure.py --check --freecad
    build/enclosure-venv/Scripts/python.exe hardware/enclosure/render.py

On Linux/macOS use build/enclosure-venv/bin/python instead.
Before rebuilding after PCB changes, save and re-export the board STEP (for example
with ../prototype_1/kicad_check.bat). The model rejects an older STEP or an outline
that does not match the PCB, instead of silently moving selected stale parts.

The STEP files open directly in FreeCAD (File > Import). Parts are exported in
the un-tilted assembly frame: PCB front surface at Z=0, X right, Y up, Z forward.
The preview images rotate the complete assembly into its standing position.
STLs retain the same assembly frame; choose print orientation in the slicer.

## FreeCAD assembly

The --freecad option also builds **out/microbiome_assembly.FCStd**. It uses an
installed FreeCAD Python interpreter, automatically discovered under Program Files
on Windows. Override it with --freecad-python PATH or the FREECAD_PYTHON environment
variable. The export runs offscreen and does not open a visible FreeCAD window.
Without --freecad, the STEP/STL build does not require FreeCAD.

Open the FCStd directly in FreeCAD. It contains named, colored groups for the two
enclosure halves, the PCB and modules, all five caps, all four spacers, and the
battery envelope. Select the front bezel or rear shell and press Space to hide it
and inspect the interior. All geometry is embedded; no STEP/BREP files are needed
to reopen or share the document.

Electronics are imported from the PCB STEP using the same normalization and
2.6 mm direct-solder gaps as the previews and interference checks. The original,
unmodified PCB STEP is also embedded in the Electronics group's OriginalPCBSTEP
property, with its SHA-256 recorded in SourceSHA256.

This is a positioned inspection assembly using native App::Part containers and
Part::Feature solids, without kinematic joints or an editable CadQuery feature
history. It retains the same device coordinate frame as the generated part STEP
files. Regenerate it after PCB/enclosure edits. Export validation reopens the FCStd
and checks all component solids, volumes, positions, colors, and the embedded STEP.

## What follows the PCB

- Outline width, height, centre and nominal thickness come from Edge.Cuts/general.
- Display mounting holes and window position follow J2, including the offset
  of the active area within the module.
- USB opening height follows J1; the opening stays in the left wall.
- Slide-switch opening X follows SW6; the opening stays in the top wall.
- Button caps/guides and speaker pocket/grille follow their footprints.
- The Feather BOOT key hole follows J1 (BOOT_OFFSET, from Adafruit's board file).

The current layout uses a rectangular outline, J2 at 90 degrees and J1/SW6 at
0 degrees. Other outline types or module orientations require updating the
feature geometry; unsupported orientations fail explicitly.

## Parts

| File | Qty | What |
| --- | --- | --- |
| rear_shell | 1 | Tilted body, flared foot, battery saddles and end stops, board bosses, speaker tower, D-pad holes, BOOT key hole |
| front_bezel | 1 | Screen frame and locating tongue, joined by a connecting shoulder; two bottom tabs hook behind the front lip and four snaps click into the rear shell |
| button_cap | 5 | Rear D-pad caps; friction-fit onto the tact-switch plungers |
| display_spacer | 4 | Stand-offs between carrier and display module |

Outputs are STEP/STL files plus six preview PNGs in out/.
All four printable parts must each be one valid connected solid.

## Fit verification

The --check option writes out/fit_check.json and fails on overlaps greater than
0.01 mm3. It checks both enclosure halves against the electronics, battery,
spacers, caps and each other; the battery and spacers against electronics; and
caps at rest plus 0.6 mm inward motion against the case. Switch-actuator contact
while pressing is intentional and excluded from the pressed-cap collision check, and
the cap socket wall gripping the plunger is excluded from the rest check (the socket
floor and stem are still checked).
Boolean-operation failures are errors, not silently treated as a clear fit.

Two assembly moves are checked as well: the pack (plus BATT_INSERT_CLR, 0.2 mm per side)
is swept from outside the shell into its saddles with the board out, and the bezel is swung
shut on its bottom tabs with everything else in place. The swing leaves out the snap bumps,
which are meant to rub; a separate check requires all four to catch when the closed bezel is
pulled forward. Snap force is not modelled.

This is a rigid CAD fit check. It does not model wires, solder fillets, USB cable
insertion, print tolerances or switch force/travel, and it is not an electrical
or electronics-to-electronics clearance sign-off. Verify those on a fit print.

## Confirmed assembly

Both modules are soldered directly onto 2.54 mm pin headers, with header plastic
providing a **2.6 mm carrier-to-module gap** (DISPLAY_GAP and FEATHER_GAP).
No tall female sockets are included in this stack-up.

## Assembly order

1. Put the battery in first, with the board out: pass it between the speaker tower and the
   front lip, then down between the end stops into the saddles. The lead leaves the left
   end (seen from the screen side) through the notch in that stop.
2. Press the button caps onto the switches, plug the battery lead into the Feather, and
   lower the board into the shell.
3. Fit the spacers, display screws and then the bezel: hook its two bottom tabs behind the
   front lip with the top tilted about 12 degrees towards you, then swing the top shut until
   it clicks.

The front lip stops at BEZEL_Y0 (-45), just above the foot crease, so that the pack fits past
the speaker tower. The battery cannot be changed with the board fitted.

To open the bezel, put a fingernail or flat tool in the notch at the top centre of the seam and
ease the top forward. The snaps grip by SNAP_H - FIT (0.25 mm nominal), so they depend on the
printer: reduce SNAP_H to 0.3 if the bezel won't click shut, or increase it to 0.5 if it's loose.
Only the bezel needs reprinting to go lower; the rear-shell grooves follow SNAP_H, so going
higher means reprinting both.

Print the bezel face down. The tabs reach 2.5 mm past its bottom edge, about 1.8 mm above the
bed, and may need a little support.

## Battery restraint

The saddles and end stops locate the pack, with 0.5 mm of play at each end. Thin, soft
closed-cell foam takes up the rest: there is about 0.55 mm behind the pack, 0.55 mm between it
and the bezel, and 1.0 mm between it and the bottom edge of the carrier. Foam along the
carrier edge also keeps the board from rubbing the battery wrap. It should press only lightly
on the pack. Don't use hot glue on the cell.

## Button caps

The caps press onto the 3.5 mm round plungers of SW1-SW5 (CAP_SOCKET_D, 2.2 mm deep).
The socket floor rests on the plunger tip, which leaves the flange 0.9 mm off the
inside of the rear wall, so the switch is not preloaded. The flange still keeps a cap
captive if it works loose. Print them rear face down; no supports are needed.

Press the caps onto the switches before fitting the board, then lower the board into
the rear shell with the caps going through the D-pad holes. The holes (CAP_HOLE_D) are
fixed independently of the cap, so changing cap parameters never changes the rear shell.
The shaft (CAP_D 7.0) has 0.5 mm per side in the 8.0 mm hole, because the switch, not
the hole, locates the cap.

If a cap falls off, reduce CAP_SOCKET_D to 3.4; if it won't go on or splits, increase it to 3.6.

## Feather BOOT access

A 3.2 mm countersunk hole in the rear wall, behind the Feather's BOOT button (SW2; RESET is
the one nearer the USB-C), takes a 2 or 2.5 mm hex key or a straightened paperclip. Inside,
a guide tube stops 1 mm above the switch, so the key can only land on BOOT. The fit check
pushes a 2.5 mm key through the hole and requires it to reach the actuator without touching
anything else.

To add it to an already printed shell, drill 3.2 mm from the outside, 20.5 mm in from the
USB-side outer face and 23.5 mm down from the top outer face (no guide tube in that case).

## Remaining assumptions and next iteration

- The battery envelope is a 19 mm diameter x 68 mm cylinder (measured pack); the JST-PH lead
  and any local bulge are not modelled.
- M3 x 12 screws through the display mounting holes into M3 heat-set inserts.
- Wall 2.4 mm and fit clearance 0.15 mm per side need printer-specific confirmation.
- Add Feather RESET access,
  cable routing/strain relief and rubber-foot recesses.
- The slide-switch actuator still needs a cap (it sits about 1 mm below the thumb scoop).
