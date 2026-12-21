// One-click firmware updates for the Microbiome over WebUSB (Chrome / Edge).
//
// 1. The running firmware (Pico SDK stdio_usb) has a small vendor "reset"
//    interface. A class request on it reboots the RP2350 into its ROM
//    bootloader without anyone pressing BOOT.
// 2. In the bootloader, the ROM's PICOBOOT interface erases, writes and reads
//    flash. We write the new image, read it back to verify, and reboot.
//
// Both interfaces carry Microsoft OS 2.0 descriptors, so Windows binds WinUSB
// to them automatically; macOS, Linux and ChromeOS need nothing either.
//
// The bootloader lives in ROM: an interrupted update leaves the device in the
// bootloader (or bootable via the BOOT key), never bricked.

import { parseUf2, toSectors, eraseRanges, SECTOR_SIZE } from './uf2.js';

export const RPI_VID = 0x2e8a;
export const PID_RP2350_BOOT = 0x000f;

// Pico SDK reset interface: vendor class, subclass 0, protocol 1.
const RESET_ITF = { cls: 0xff, sub: 0x00, proto: 0x01 };
const RESET_REQUEST_BOOTSEL = 0x01;
const BOOTSEL_DISABLE_MASS_STORAGE = 0x01; // no drive pops up during the update

// PICOBOOT interface: vendor class, subclass 0, protocol 0, two bulk endpoints.
const PICOBOOT_ITF = { cls: 0xff, sub: 0x00, proto: 0x00 };
const PICOBOOT_MAGIC = 0x431fd10b;
const PICOBOOT_IF_RESET = 0x41;
const PICOBOOT_IF_CMD_STATUS = 0x42;
const PC = {
  EXCLUSIVE_ACCESS: 0x01,
  FLASH_ERASE: 0x03,
  READ: 0x84,
  WRITE: 0x05,
  EXIT_XIP: 0x06,
  REBOOT2: 0x0a,
};
const EXCLUSIVE = 1;
const REBOOT2_TYPE_NORMAL = 0x0;

/** Chooser filters: a running Microbiome, or one already in its bootloader. */
export const DEVICE_FILTERS = [
  { vendorId: RPI_VID, classCode: RESET_ITF.cls, subclassCode: RESET_ITF.sub, protocolCode: RESET_ITF.proto },
  { vendorId: RPI_VID, productId: PID_RP2350_BOOT },
];
export const BOOT_FILTERS = [{ vendorId: RPI_VID, productId: PID_RP2350_BOOT }];

export const isBootDevice = (d) => d.vendorId === RPI_VID && d.productId === PID_RP2350_BOOT;

export function webUsbAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.usb;
}

function findInterface(device, { cls, sub, proto }) {
  for (const itf of device.configuration?.interfaces ?? []) {
    const alt = itf.alternates[0];
    if (alt.interfaceClass === cls && alt.interfaceSubclass === sub && alt.interfaceProtocol === proto) {
      return { number: itf.interfaceNumber, alt };
    }
  }
  return null;
}

async function openDevice(device) {
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
}

export function hasResetInterface(device) {
  return !!findInterface(device, RESET_ITF);
}

/** Ask the running firmware to reboot into the bootloader. */
export async function rebootToBootloader(device) {
  await openDevice(device);
  const itf = findInterface(device, RESET_ITF);
  if (!itf) {
    throw new Error("This device's firmware can't be restarted from the browser. Hold BOOT, tap RESET, then try again.");
  }
  await device.claimInterface(itf.number);
  try {
    await device.controlTransferOut({
      requestType: 'class', recipient: 'interface',
      request: RESET_REQUEST_BOOTSEL, value: BOOTSEL_DISABLE_MASS_STORAGE, index: itf.number,
    });
  } catch {
    // Expected: the device resets before it can finish the request.
  }
  try { await device.close(); } catch { /* already gone */ }
}

/**
 * Wait for a bootloader device this page already has permission for.
 * Resolves null on timeout. (Devices without permission are invisible to the
 * page; the caller then has to show the chooser.)
 */
export function waitForBootDevice(usb, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (d) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      usb.removeEventListener('connect', onConnect);
      resolve(d);
    };
    const onConnect = (e) => { if (isBootDevice(e.device)) finish(e.device); };
    const check = async () => {
      const d = (await usb.getDevices()).find(isBootDevice);
      if (d) finish(d);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const poll = setInterval(check, 500);
    usb.addEventListener('connect', onConnect);
    check();
  });
}

export class PicobootError extends Error {}

/** Minimal PICOBOOT client: enough to erase, write, read and reboot. */
export class Picoboot {
  constructor(device) {
    this.device = device;
    this.token = 1;
  }

  async connect() {
    await openDevice(this.device);
    const itf = findInterface(this.device, PICOBOOT_ITF);
    if (!itf) throw new PicobootError('The bootloader has no PICOBOOT interface.');
    this.itf = itf.number;
    for (const ep of itf.alt.endpoints) {
      if (ep.type !== 'bulk') continue;
      if (ep.direction === 'in') this.inEp = ep.endpointNumber;
      else this.outEp = ep.endpointNumber;
    }
    if (this.inEp === undefined || this.outEp === undefined) throw new PicobootError('PICOBOOT endpoints not found.');
    await this.device.claimInterface(this.itf);
    // Clear any half-finished command left by an earlier attempt.
    await this.device.controlTransferOut({
      requestType: 'vendor', recipient: 'interface', request: PICOBOOT_IF_RESET, value: 0, index: this.itf,
    });
  }

  async status() {
    const r = await this.device.controlTransferIn({
      requestType: 'vendor', recipient: 'interface', request: PICOBOOT_IF_CMD_STATUS, value: 0, index: this.itf,
    }, 16);
    const v = r.data;
    return { token: v.getUint32(0, true), code: v.getUint32(4, true), cmd: v.getUint8(8), inProgress: v.getUint8(9) };
  }

  async fail(what) {
    let detail = '';
    try { const s = await this.status(); detail = ` (status ${s.code})`; } catch { /* device gone */ }
    throw new PicobootError(`${what} failed${detail}.`);
  }

  /**
   * Send one command. args: little-endian u32 values (or a raw Uint8Array).
   * For IN commands (id & 0x80) returns the data read.
   */
  async command(id, args, { transferLength = 0, data = null, argSize } = {}) {
    const cmd = new DataView(new ArrayBuffer(32));
    cmd.setUint32(0, PICOBOOT_MAGIC, true);
    cmd.setUint32(4, this.token++, true);
    cmd.setUint8(8, id);
    let size = 0;
    if (args instanceof Uint8Array) {
      new Uint8Array(cmd.buffer, 16, 16).set(args);
      size = args.length;
    } else {
      args.forEach((v, i) => cmd.setUint32(16 + i * 4, v >>> 0, true));
      size = args.length * 4;
    }
    cmd.setUint8(9, argSize ?? size);
    cmd.setUint32(12, transferLength, true);

    const name = `Command 0x${id.toString(16)}`;
    let r = await this.device.transferOut(this.outEp, cmd.buffer);
    if (r.status !== 'ok') return this.fail(name);

    let result = null;
    const isIn = (id & 0x80) !== 0;
    if (transferLength) {
      if (isIn) {
        result = new Uint8Array(transferLength);
        let got = 0;
        while (got < transferLength) {
          r = await this.device.transferIn(this.inEp, transferLength - got);
          if (r.status !== 'ok' || !r.data || r.data.byteLength === 0) return this.fail(name);
          result.set(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength), got);
          got += r.data.byteLength;
        }
      } else {
        r = await this.device.transferOut(this.outEp, data);
        if (r.status !== 'ok') return this.fail(name);
      }
    }
    // The acknowledgement is a zero-length packet in the opposite direction.
    if (isIn) r = await this.device.transferOut(this.outEp, new Uint8Array(0));
    else r = await this.device.transferIn(this.inEp, 64);
    if (r.status !== 'ok') return this.fail(name);
    return result;
  }

  exclusive() { return this.command(PC.EXCLUSIVE_ACCESS, new Uint8Array([EXCLUSIVE])); }
  exitXip() { return this.command(PC.EXIT_XIP, []); }
  erase(addr, size) { return this.command(PC.FLASH_ERASE, [addr, size]); }
  write(addr, data) { return this.command(PC.WRITE, [addr, data.length], { transferLength: data.length, data }); }
  read(addr, size) { return this.command(PC.READ, [addr, size], { transferLength: size }); }
  async reboot(delayMs = 500) {
    try {
      await this.command(PC.REBOOT2, [REBOOT2_TYPE_NORMAL, delayMs, 0, 0]);
    } catch {
      // The device may drop off the bus before acknowledging; that's success too.
    }
    try { await this.device.close(); } catch { /* gone */ }
  }
}

/**
 * Write a parsed UF2 image through PICOBOOT, verify it, and reboot.
 * onProgress({phase: 'erase'|'write'|'verify', done, total})
 */
export async function flashImage(pb, image, onProgress = () => {}) {
  const sectors = toSectors(image.pages);
  const ranges = eraseRanges(sectors);
  const total = sectors.length * SECTOR_SIZE;

  await pb.exclusive();
  await pb.exitXip();

  let done = 0;
  for (const { addr, size } of ranges) {
    await pb.erase(addr, size);
    done += size;
    onProgress({ phase: 'erase', done, total });
  }
  done = 0;
  for (const { addr, data } of sectors) {
    await pb.write(addr, data);
    done += data.length;
    onProgress({ phase: 'write', done, total });
  }
  done = 0;
  for (const { addr, data } of sectors) {
    const back = await pb.read(addr, data.length);
    for (let i = 0; i < data.length; i++) {
      if (back[i] !== data[i]) {
        throw new PicobootError(`Verification failed at 0x${(addr + i).toString(16)}. Nothing was started; try the update again.`);
      }
    }
    done += data.length;
    onProgress({ phase: 'verify', done, total });
  }
  await pb.reboot();
}

/**
 * The whole update, from "user clicked Update" to "device is running the new
 * image". askForBootDevice() must show the chooser for the bootloader
 * (navigator.usb.requestDevice({filters: BOOT_FILTERS})) from a user gesture;
 * it's only called the first time, before Chrome remembers the bootloader.
 *
 * @param {object} o
 * @param {USB} o.usb navigator.usb
 * @param {USBDevice} o.device the device the user picked (running or bootloader)
 * @param {ArrayBuffer|Uint8Array|object} o.uf2 UF2 bytes, or a parseUf2() result
 * @param {(step: string) => void} [o.onStep]
 * @param {(p: object) => void} [o.onProgress]
 * @param {() => Promise<USBDevice>} o.askForBootDevice
 */
export async function updateDevice({ usb, device, uf2, onStep = () => {}, onProgress, askForBootDevice, waitMs = 8000 }) {
  const image = uf2.pages ? uf2 : parseUf2(uf2);
  let boot = device;
  if (!isBootDevice(device)) {
    onStep('restart');
    await rebootToBootloader(device);
    onStep('wait');
    boot = await waitForBootDevice(usb, waitMs);
    if (!boot) {
      onStep('permission');
      boot = await askForBootDevice();
      if (!boot) throw new Error('The update was cancelled before anything was written.');
    }
  }
  onStep('connect');
  const pb = new Picoboot(boot);
  await pb.connect();
  onStep('flash');
  await flashImage(pb, image, onProgress);
  onStep('done');
}
