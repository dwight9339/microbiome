// UF2 parsing for RP2350 firmware images.
//
// A UF2 file is a list of 512-byte blocks, each carrying 256 bytes for one
// flash page. RP2350 images built by the Pico SDK also start with one
// "absolute" block (RP2350-E10 workaround) that a flasher must skip.

export const FLASH_BASE = 0x10000000;
export const FLASH_MAX = 0x11000000; // 16 MB of XIP address space
export const PAGE_SIZE = 256;
export const SECTOR_SIZE = 4096;

export const FAMILY = {
  RP2040: 0xe48bff56,
  ABSOLUTE: 0xe48bff57,
  DATA: 0xe48bff58,
  RP2350_ARM_S: 0xe48bff59,
  RP2350_RISCV: 0xe48bff5a,
  RP2350_ARM_NS: 0xe48bff5b,
};

const MAGIC0 = 0x0a324655;
const MAGIC1 = 0x9e5d5157;
const MAGIC_END = 0x0ab16f30;
const FLAG_NOT_MAIN_FLASH = 0x00000001;
const FLAG_FAMILY_ID_PRESENT = 0x00002000;

// Families we will write, in order of preference.
const RP2350_FAMILIES = [FAMILY.RP2350_ARM_S, FAMILY.RP2350_RISCV, FAMILY.RP2350_ARM_NS];

/**
 * Parse a UF2 into the flash pages it writes.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{family: number, pages: Map<number, Uint8Array>, start: number, end: number, bytes: number}}
 */
export function parseUf2(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length === 0 || buf.length % 512 !== 0) {
    throw new Error("This isn't a UF2 file (its size isn't a multiple of 512 bytes).");
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const byFamily = new Map();
  const seen = new Set();

  for (let off = 0; off < buf.length; off += 512) {
    if (view.getUint32(off, true) !== MAGIC0 || view.getUint32(off + 4, true) !== MAGIC1 ||
        view.getUint32(off + 508, true) !== MAGIC_END) {
      throw new Error(`This isn't a valid UF2 file (bad block at byte ${off}).`);
    }
    const flags = view.getUint32(off + 8, true);
    const addr = view.getUint32(off + 12, true);
    const size = view.getUint32(off + 16, true);
    const family = view.getUint32(off + 28, true);
    if (!(flags & FLAG_FAMILY_ID_PRESENT) || (flags & FLAG_NOT_MAIN_FLASH)) continue;
    seen.add(family);
    if (size !== PAGE_SIZE || addr % PAGE_SIZE !== 0) continue;
    if (!byFamily.has(family)) byFamily.set(family, new Map());
    byFamily.get(family).set(addr, buf.slice(off + 32, off + 32 + PAGE_SIZE));
  }

  const family = RP2350_FAMILIES.find((f) => byFamily.has(f));
  if (family === undefined) {
    if (seen.has(FAMILY.RP2040)) throw new Error('This UF2 is for an RP2040 (Pico 1), not the Microbiome (RP2350).');
    throw new Error('This UF2 has no RP2350 firmware in it.');
  }
  const pages = byFamily.get(family);
  let start = Infinity, end = 0;
  for (const addr of pages.keys()) {
    if (addr < FLASH_BASE || addr + PAGE_SIZE > FLASH_MAX) {
      throw new Error(`This UF2 writes outside flash (0x${addr.toString(16)}).`);
    }
    start = Math.min(start, addr);
    end = Math.max(end, addr + PAGE_SIZE);
  }
  return { family, pages, start, end, bytes: pages.size * PAGE_SIZE };
}

/**
 * Group pages into 4 KB sectors. Pages the UF2 doesn't cover are 0xFF, which is
 * what they read as after the sector is erased.
 * @returns {Array<{addr: number, data: Uint8Array}>} sorted by address
 */
export function toSectors(pages) {
  const sectors = new Map();
  for (const [addr, data] of pages) {
    const base = addr - (addr % SECTOR_SIZE);
    if (!sectors.has(base)) sectors.set(base, new Uint8Array(SECTOR_SIZE).fill(0xff));
    sectors.get(base).set(data, addr - base);
  }
  return [...sectors.entries()].sort((a, b) => a[0] - b[0]).map(([addr, data]) => ({ addr, data }));
}

/** Merge adjacent sectors into erase ranges no bigger than maxBytes. */
export function eraseRanges(sectors, maxBytes = 64 * 1024) {
  const ranges = [];
  for (const { addr } of sectors) {
    const last = ranges[ranges.length - 1];
    if (last && last.addr + last.size === addr && last.size + SECTOR_SIZE <= maxBytes) last.size += SECTOR_SIZE;
    else ranges.push({ addr, size: SECTOR_SIZE });
  }
  return ranges;
}
