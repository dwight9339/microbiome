// A fake WebUSB stack for tests: a running Microbiome (Pico SDK reset
// interface) that reboots into a fake RP2350 bootloader speaking PICOBOOT.

const toU8 = (d) => (d instanceof Uint8Array ? d : new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength));

function iface(number, cls, sub, proto, endpoints = []) {
  return { interfaceNumber: number, alternates: [{ interfaceClass: cls, interfaceSubclass: sub, interfaceProtocol: proto, endpoints }] };
}

class FakeDevice {
  constructor(usb, { productId, interfaces }) {
    this.usb = usb;
    this.vendorId = 0x2e8a;
    this.productId = productId;
    this.opened = false;
    this._config = { configurationValue: 1, interfaces };
    this.configuration = null;
    this.claimed = new Set();
    this.connected = true;
  }
  _alive() { if (!this.connected) throw Object.assign(new Error('device gone'), { name: 'NotFoundError' }); }
  async open() { this._alive(); this.opened = true; }
  async close() { this.opened = false; }
  async selectConfiguration() { this._alive(); this.configuration = this._config; }
  async claimInterface(n) {
    this._alive();
    if (!this.configuration?.interfaces.some((i) => i.interfaceNumber === n)) throw new Error(`no interface ${n}`);
    this.claimed.add(n);
  }
  _checkClaimed(n) { if (!this.claimed.has(n)) throw new Error(`interface ${n} not claimed`); }
}

export class FakeRunning extends FakeDevice {
  constructor(usb, { resetInterface = true } = {}) {
    const itfs = [iface(0, 0x02, 0x02, 0x00), iface(1, 0x0a, 0x00, 0x00)];
    if (resetInterface) itfs.push(iface(2, 0xff, 0x00, 0x01));
    super(usb, { productId: 0x0009, interfaces: itfs });
    this.productName = 'Pico';
  }
  async controlTransferOut(setup) {
    this._alive();
    this._checkClaimed(setup.index);
    if (setup.requestType === 'class' && setup.request === 1 && setup.index === 2) {
      this.usb.log.push(`reset-to-bootsel mask=${setup.value}`);
      this.connected = false;
      this.usb._disconnect(this);
      setTimeout(() => this.usb._connect(this.usb.boot), this.usb.bootDelayMs);
      throw Object.assign(new Error('transfer error'), { name: 'NetworkError' });
    }
    return { status: 'stall' };
  }
}

export class FakeBoot extends FakeDevice {
  constructor(usb, flashSize = 8 << 20) {
    const eps = [
      { endpointNumber: 3, direction: 'out', type: 'bulk' },
      { endpointNumber: 4, direction: 'in', type: 'bulk' },
    ];
    super(usb, { productId: 0x000f, interfaces: [iface(1, 0xff, 0x00, 0x00, eps)] });
    this.productName = 'RP2350 Boot';
    this.flash = new Uint8Array(flashSize).fill(0x5a); // stale old image
    this.pending = null; // { id, args, len, needData, readData, needAck }
    this.cmds = [];
    this.rebooted = false;
    this.failAfterWrites = Infinity;
  }
  _addr(a, n) {
    const off = a - 0x10000000;
    if (off < 0 || off + n > this.flash.length) throw new Error(`bad flash address ${a.toString(16)}`);
    return off;
  }
  async controlTransferOut(setup) {
    this._alive();
    this._checkClaimed(setup.index);
    if (setup.requestType === 'vendor' && setup.request === 0x41) { this.pending = null; return { status: 'ok' }; }
    return { status: 'stall' };
  }
  async controlTransferIn(setup) {
    this._alive();
    const v = new DataView(new ArrayBuffer(16));
    return { status: 'ok', data: v };
  }
  async transferOut(ep, data) {
    this._alive();
    if (ep !== 3) throw new Error('wrong OUT endpoint');
    const u = toU8(data);
    const p = this.pending;
    if (!p) {
      if (u.length !== 32) throw new Error(`command must be 32 bytes, got ${u.length}`);
      const v = new DataView(u.buffer, u.byteOffset, 32);
      if (v.getUint32(0, true) !== 0x431fd10b) throw new Error('bad magic');
      const id = v.getUint8(8), size = v.getUint8(9), len = v.getUint32(12, true);
      const a0 = v.getUint32(16, true), a1 = v.getUint32(20, true);
      this.cmds.push(id);
      const isIn = (id & 0x80) !== 0;
      this.pending = { id, size, len, a0, a1, isIn, needData: len > 0 && !isIn, readData: null };
      if (id === 0x84) this.pending.readData = this.flash.slice(this._addr(a0, a1), this._addr(a0, a1) + a1);
      if (!this.pending.needData) this._execute();
      return { status: 'ok', bytesWritten: 32 };
    }
    if (p.needData) {
      if (u.length !== p.len) throw new Error(`data phase length ${u.length} != ${p.len}`);
      p.data = u.slice();
      p.needData = false;
      this._execute();
      return { status: 'ok', bytesWritten: u.length };
    }
    if (p.isIn && p.readData === null) {
      if (u.length !== 0) throw new Error('expected zero-length ack');
      this.pending = null;
      return { status: 'ok', bytesWritten: 0 };
    }
    throw new Error(`unexpected OUT transfer during command 0x${p.id.toString(16)}`);
  }
  async transferIn(ep, length) {
    this._alive();
    if (ep !== 4) throw new Error('wrong IN endpoint');
    const p = this.pending;
    if (!p) throw new Error('IN with no command');
    if (p.isIn && p.readData) {
      const chunk = p.readData.slice(0, Math.min(length, 64 * 8));
      p.readData = p.readData.length > chunk.length ? p.readData.slice(chunk.length) : null;
      return { status: 'ok', data: new DataView(chunk.buffer) };
    }
    if (!p.isIn && !p.needData) {
      this.pending = null;
      return { status: 'ok', data: new DataView(new ArrayBuffer(0)) };
    }
    throw new Error('unexpected IN transfer');
  }
  _execute() {
    const p = this.pending;
    switch (p.id) {
      case 0x01: case 0x06: break;
      case 0x03:
        if (p.a0 % 4096 || p.a1 % 4096) throw new Error('erase not sector aligned');
        this.flash.fill(0xff, this._addr(p.a0, p.a1), this._addr(p.a0, p.a1) + p.a1);
        break;
      case 0x05: {
        if (p.a0 % 256 || p.a1 % 256) throw new Error('write not page aligned');
        if (--this.failAfterWrites < 0) { this.connected = false; throw new Error('unplugged'); }
        const off = this._addr(p.a0, p.a1);
        for (let i = 0; i < p.a1; i++) {
          if (this.flash[off + i] !== 0xff) throw new Error(`write to unerased flash at ${(p.a0 + i).toString(16)}`);
        }
        this.flash.set(p.data, off);
        break;
      }
      case 0x84: break;
      case 0x0a: this.rebooted = true; break;
      default: throw new Error(`unknown command 0x${p.id.toString(16)}`);
    }
  }
}

export class FakeUsb extends EventTarget {
  constructor({ bootPermitted = false, bootDelayMs = 50, resetInterface = true, bootNeedsGesture = false } = {}) {
    super();
    this.bootNeedsGesture = bootNeedsGesture;
    this.log = [];
    this.bootDelayMs = bootDelayMs;
    this.running = new FakeRunning(this, { resetInterface });
    this.boot = new FakeBoot(this);
    this.boot.connected = false;
    this.permitted = new Set([this.running]);
    if (bootPermitted) this.permitted.add(this.boot);
    this.present = new Set([this.running]);
  }
  _disconnect(d) { this.present.delete(d); }
  _connect(d) {
    d.connected = true;
    this.present.add(d);
    if (this.permitted.has(d)) {
      const e = new Event('connect');
      e.device = d;
      this.dispatchEvent(e);
    }
  }
  async getDevices() { return [...this.present].filter((d) => this.permitted.has(d)); }
  async requestDevice({ filters = [] } = {}) {
    // The chooser: the running device if asked for, else the bootloader.
    if (filters.some((f) => f.classCode === 0xff) && this.running.connected) return this.running;
    if (this.bootNeedsGesture) {
      this.bootNeedsGesture = false;
      throw Object.assign(new Error('Must be handling a user gesture to show a permission request.'), { name: 'SecurityError' });
    }
    if (this.boot.connected) { this.permitted.add(this.boot); return this.boot; }
    throw Object.assign(new Error('No device selected.'), { name: 'NotFoundError' });
  }
}
