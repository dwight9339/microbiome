# Microbiome Worlds (site)

The web app gift recipients use to update their Microbiome. Right now it's
the update flow only; the world catalog comes next.

## How one-click updates work

Chrome and Edge can talk to USB devices (WebUSB). The page:

1. Sends the Pico SDK's "reboot to BOOTSEL" request to the running firmware's
   reset interface (on by default with `pico_enable_stdio_usb` in SDK 2.x).
   Mass storage is turned off for that boot, so no drive pops up.
2. Talks PICOBOOT to the RP2350 ROM bootloader: exclusive access, erase the
   sectors the UF2 covers, write them, read them back and compare, reboot.

Both USB interfaces carry Microsoft OS 2.0 descriptors, so Windows needs no
driver. The first time, Chrome asks permission twice (the device, then its
bootloader); after that an update is one click. The bootloader is in ROM, so
an interrupted update can always be retried.

Safari and Firefox have no WebUSB; they will get a download link instead.

## Files

| Path | What |
| --- | --- |
| `lib/uf2.js` | UF2 parsing (skips the RP2350-E10 absolute block), sector and erase-range planning |
| `lib/picoboot.js` | Reset request, PICOBOOT client, `flashImage`, and `updateDevice` (the whole flow) |
| `update.html`, `update.js` | Test page: pick a `.uf2`, click Update |
| `test/` | `node --test site/test/*.test.mjs` runs the flow against a fake USB device |
| `build-standalone.mjs` | Writes `dist/microbiome-update-test.html`, one file you can double-click |

## Try it on a device

    node site/build-standalone.mjs
    # open site/dist/microbiome-update-test.html in Chrome or Edge

or serve the folder (`python -m http.server` in `site/`) and open
`http://localhost:8000/update.html`.
