// node --test site/test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUf2, toSectors, eraseRanges, FAMILY } from '../lib/uf2.js';
import { updateDevice, BOOT_FILTERS } from '../lib/picoboot.js';
import { FakeUsb } from './fake-usb.mjs';

function block(addr, payload, family, { blockNo = 0, numBlocks = 1, flags = 0x2000 } = {}) {
  const b = new Uint8Array(512);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x0a324655, true);
  v.setUint32(4, 0x9e5d5157, true);
  v.setUint32(8, flags, true);
  v.setUint32(12, addr, true);
  v.setUint32(16, 256, true);
  v.setUint32(20, blockNo, true);
  v.setUint32(24, numBlocks, true);
  v.setUint32(28, family, true);
  b.set(payload, 32);
  v.setUint32(508, 0x0ab16f30, true);
  return b;
}

// An image like the SDK's: E10 absolute block first, then pages from 0x10000000
// with a partial last sector and a gap (a second region at +64 KB).
function makeImage() {
  const pages = new Map();
  const blocks = [block(0x10ffff00, new Uint8Array(256).fill(0xef), FAMILY.ABSOLUTE, { flags: 0x2000 | 0x8000 })];
  const add = (addr) => {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = (addr >>> 8) + i * 7;
    pages.set(addr, p);
    blocks.push(block(addr, p, FAMILY.RP2350_ARM_S));
  };
  for (let a = 0x10000000; a < 0x10000000 + 5 * 4096 + 3 * 256; a += 256) add(a);
  for (let a = 0x10010000; a < 0x10010000 + 2 * 256; a += 256) add(a);
  const out = new Uint8Array(blocks.length * 512);
  blocks.forEach((b, i) => out.set(b, i * 512));
  return { bytes: out, pages };
}

function checkFlash(flash, pages) {
  const off = (a) => a - 0x10000000;
  for (const [addr, p] of pages) assert.deepEqual(flash.slice(off(addr), off(addr) + 256), p, `page ${addr.toString(16)}`);
  // rest of a touched sector is erased
  assert.equal(flash[off(0x10005000 + 3 * 256)], 0xff);
  assert.equal(flash[off(0x10010000 + 4095)], 0xff);
  // untouched sectors keep their old contents
  assert.equal(flash[off(0x10006000)], 0x5a);
  assert.equal(flash[off(0x10700000)], 0x5a);
}

test('parseUf2 skips the E10 block and picks the ARM image', () => {
  const { bytes, pages } = makeImage();
  const img = parseUf2(bytes);
  assert.equal(img.family, FAMILY.RP2350_ARM_S);
  assert.equal(img.pages.size, pages.size);
  assert.equal(img.start, 0x10000000);
  const sectors = toSectors(img.pages);
  assert.equal(sectors.length, 7);
  assert.deepEqual(eraseRanges(sectors), [{ addr: 0x10000000, size: 6 * 4096 }, { addr: 0x10010000, size: 4096 }]);
});

test('parseUf2 rejects RP2040 images and junk', () => {
  assert.throws(() => parseUf2(block(0x10000000, new Uint8Array(256), FAMILY.RP2040)), /RP2040/);
  assert.throws(() => parseUf2(new Uint8Array(100)), /isn't a UF2/);
  assert.throws(() => parseUf2(new Uint8Array(512)), /valid UF2/);
});

test('first update: restart, ask for bootloader permission, flash, verify, reboot', async () => {
  const usb = new FakeUsb();
  const { bytes, pages } = makeImage();
  const steps = [];
  let asked = 0;
  await updateDevice({
    usb, device: usb.running, uf2: bytes, waitMs: 300,
    onStep: (s) => steps.push(s),
    askForBootDevice: () => { asked++; return usb.requestDevice({ filters: BOOT_FILTERS }); },
  });
  assert.deepEqual(steps, ['restart', 'wait', 'permission', 'connect', 'flash', 'done']);
  assert.equal(asked, 1);
  assert.deepEqual(usb.log, ['reset-to-bootsel mask=1']);
  checkFlash(usb.boot.flash, pages);
  assert.ok(usb.boot.rebooted);
  assert.deepEqual(usb.boot.cmds.slice(0, 2), [0x01, 0x06]);
  assert.equal(usb.boot.cmds.at(-1), 0x0a);
});

test('later updates: bootloader already allowed, no extra prompt', async () => {
  const usb = new FakeUsb({ bootPermitted: true });
  const { bytes, pages } = makeImage();
  const steps = [];
  await updateDevice({
    usb, device: usb.running, uf2: bytes,
    onStep: (s) => steps.push(s),
    askForBootDevice: () => assert.fail('should not prompt'),
  });
  assert.deepEqual(steps, ['restart', 'wait', 'connect', 'flash', 'done']);
  checkFlash(usb.boot.flash, pages);
});

test('interrupted update can be finished from the bootloader', async () => {
  const usb = new FakeUsb({ bootPermitted: true });
  const { bytes, pages } = makeImage();
  usb.boot.failAfterWrites = 2;
  await assert.rejects(updateDevice({ usb, device: usb.running, uf2: bytes, askForBootDevice: async () => null }));
  assert.ok(!usb.boot.rebooted);
  // Plugged back in, it's still in (or back in) the bootloader.
  usb.boot.connected = true;
  usb.boot.pending = null;
  usb.boot.failAfterWrites = Infinity;
  const steps = [];
  await updateDevice({ usb, device: usb.boot, uf2: bytes, onStep: (s) => steps.push(s), askForBootDevice: async () => null });
  assert.deepEqual(steps, ['connect', 'flash', 'done']);
  checkFlash(usb.boot.flash, pages);
});

test('firmware without the reset interface gets a clear message', async () => {
  const usb = new FakeUsb({ resetInterface: false });
  await assert.rejects(
    updateDevice({ usb, device: usb.running, uf2: makeImage().bytes, askForBootDevice: async () => null }),
    /Hold BOOT, tap RESET/,
  );
});

test('progress reaches the total in every phase', async () => {
  const usb = new FakeUsb({ bootPermitted: true });
  const last = {};
  await updateDevice({
    usb, device: usb.running, uf2: makeImage().bytes, askForBootDevice: async () => null,
    onProgress: (p) => { last[p.phase] = p; },
  });
  for (const phase of ['erase', 'write', 'verify']) assert.equal(last[phase].done, last[phase].total, phase);
});
