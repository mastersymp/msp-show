// DMX output drivers: Enttec DMX USB Pro (serial), Art-Net and sACN (E1.31) over UDP.
// All drivers take a 512-byte Uint8Array frame per universe.
'use strict';

const dgram = require('dgram');
const crypto = require('crypto');
const { friendlyPortName, macUsbInfo, matchUsb, portKey } = require('./usb-names');

// ---------- Packet builders (pure, unit-tested) ----------

// Enttec DMX USB Pro "Output Only Send DMX Packet Request" (label 6).
function buildEnttecProPacket(frame) {
  const dataLen = 513; // start code + 512 slots
  const buf = Buffer.alloc(dataLen + 5);
  buf[0] = 0x7e;
  buf[1] = 6;
  buf[2] = dataLen & 0xff;
  buf[3] = (dataLen >> 8) & 0xff;
  buf[4] = 0x00; // DMX start code
  Buffer.from(frame.buffer, frame.byteOffset, 512).copy(buf, 5);
  buf[dataLen + 4] = 0xe7;
  return buf;
}

// Art-Net ArtDmx packet. universe = 15-bit port address (0-based).
function buildArtDmxPacket(frame, universe, sequence) {
  const buf = Buffer.alloc(18 + 512);
  buf.write('Art-Net\0', 0, 'ascii');
  buf.writeUInt16LE(0x5000, 8); // OpDmx
  buf[10] = 0; buf[11] = 14; // protocol version 14
  buf[12] = sequence & 0xff;
  buf[13] = 0; // physical
  buf[14] = universe & 0xff; // SubUni
  buf[15] = (universe >> 8) & 0x7f; // Net
  buf.writeUInt16BE(512, 16);
  Buffer.from(frame.buffer, frame.byteOffset, 512).copy(buf, 18);
  return buf;
}

// sACN / E1.31 data packet. universe is 1-63999.
function buildSacnPacket(frame, universe, sequence, cid, sourceName = 'MSP StageQ', priority = 100) {
  const buf = Buffer.alloc(638);
  // Root layer
  buf.writeUInt16BE(0x0010, 0);
  buf.writeUInt16BE(0x0000, 2);
  buf.write('ASC-E1.17\0\0\0', 4, 'ascii');
  buf.writeUInt16BE(0x7000 | (638 - 16), 16);
  buf.writeUInt32BE(0x00000004, 18);
  cid.copy(buf, 22, 0, 16);
  // Framing layer
  buf.writeUInt16BE(0x7000 | (638 - 38), 38);
  buf.writeUInt32BE(0x00000002, 40);
  buf.write(sourceName.slice(0, 63), 44, 'utf8');
  buf[108] = priority;
  buf.writeUInt16BE(0, 109); // sync address
  buf[111] = sequence & 0xff;
  buf[112] = 0; // options
  buf.writeUInt16BE(universe, 113);
  // DMP layer
  buf.writeUInt16BE(0x7000 | (638 - 115), 115);
  buf[117] = 0x02;
  buf[118] = 0xa1;
  buf.writeUInt16BE(0x0000, 119);
  buf.writeUInt16BE(0x0001, 121);
  buf.writeUInt16BE(513, 123);
  buf[125] = 0x00; // start code
  Buffer.from(frame.buffer, frame.byteOffset, 512).copy(buf, 126);
  return buf;
}

function sacnMulticastAddress(universe) {
  return `239.255.${(universe >> 8) & 0xff}.${universe & 0xff}`;
}

// ---------- Drivers ----------

class EnttecProDriver {
  constructor(path) {
    this.path = path;
    this.port = null;
    this.busy = false;
    this.error = null;
  }
  async open() {
    const { SerialPort } = require('serialport');
    await new Promise((resolve, reject) => {
      this.port = new SerialPort({ path: this.path, baudRate: 115200, autoOpen: false });
      this.port.open((err) => (err ? reject(err) : resolve()));
    });
    this.port.on('error', (e) => { this.error = e.message; });
    this.port.on('close', () => { this.error = this.error || 'Device disconnected'; });
  }
  send(frame) {
    if (!this.port || !this.port.isOpen || this.busy) return;
    this.busy = true;
    this.port.write(buildEnttecProPacket(frame), () => {
      this.port.drain(() => { this.busy = false; });
    });
  }
  close() {
    if (this.port && this.port.isOpen) this.port.close();
    this.port = null;
  }
}

class ArtNetDriver {
  constructor(host, universe) {
    this.host = host || '255.255.255.255';
    this.universe = universe || 0;
    this.seq = 1;
    this.sock = null;
    this.error = null;
  }
  async open() {
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', (e) => { this.error = e.message; });
    await new Promise((r) => this.sock.bind(0, r));
    this.sock.setBroadcast(true);
  }
  send(frame) {
    if (!this.sock) return;
    const pkt = buildArtDmxPacket(frame, this.universe, this.seq);
    this.seq = this.seq >= 255 ? 1 : this.seq + 1;
    this.sock.send(pkt, 6454, this.host, (e) => { if (e) this.error = e.message; });
  }
  close() { if (this.sock) this.sock.close(); this.sock = null; }
}

class SacnDriver {
  constructor(universe, host) {
    this.universe = Math.max(1, universe || 1);
    this.host = host || sacnMulticastAddress(this.universe);
    this.seq = 0;
    this.cid = crypto.randomBytes(16);
    this.sock = null;
    this.error = null;
  }
  async open() {
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', (e) => { this.error = e.message; });
    await new Promise((r) => this.sock.bind(0, r));
    try { this.sock.setMulticastTTL(8); } catch { /* ignore */ }
  }
  send(frame) {
    if (!this.sock) return;
    const pkt = buildSacnPacket(frame, this.universe, this.seq, this.cid);
    this.seq = (this.seq + 1) & 0xff;
    this.sock.send(pkt, 5568, this.host, (e) => { if (e) this.error = e.message; });
  }
  close() { if (this.sock) this.sock.close(); this.sock = null; }
}

// ---------- Output manager: owns the driver and a fixed-rate refresh loop ----------

class DmxOutputManager {
  constructor() {
    this.frame = new Uint8Array(512);
    this.driver = null;
    this.config = { type: 'none' };
    this.rateHz = 40;
    this.timer = null;
    this.framesSent = 0;
    this.lastError = null; // why the last connect failed, kept until the next good connect
    this.manualOff = false; // the person pressed Disconnect: don't reconnect by ourselves
    this.watchTimer = null;
    this.reconnecting = false;
  }

  static async listSerialPorts({ names = true } = {}) {
    try {
      const { SerialPort } = require('serialport');
      const [ports, usb] = await Promise.all([SerialPort.list(), names ? macUsbInfo() : []]);
      return ports.map((p) => ({
        path: p.path,
        name: friendlyPortName(p, matchUsb(p, usb)),
        manufacturer: p.manufacturer || '',
        serialNumber: p.serialNumber || '',
        vendorId: p.vendorId || '',
        productId: p.productId || '',
        likelyEnttec: (p.vendorId || '').toLowerCase() === '0403' || /enttec|ftdi/i.test(p.manufacturer || ''),
      }));
    } catch (e) {
      return [];
    }
  }

  async configure(config) {
    this.stopDriver();
    this.config = { ...config };
    this.manualOff = false;
    this.lastError = null;
    const { type } = config;
    try {
      this.deviceName = config.deviceName || '';
      if (type === 'enttec') {
        if (!config.serialPath) throw new Error('No USB interface chosen');
        // A USB interface that was unplugged and plugged back in can come back on a new port name:
        // look for the same device (serial number / name) if its old port has gone.
        const ports = await DmxOutputManager.listSerialPorts();
        let p = ports.find((x) => x.path === config.serialPath);
        if (!p) p = DmxOutputManager.findSameDevice(ports, config);
        if (!p) throw new Error('Not connected');
        this.config.serialPath = p.path;
        if (p.name) this.deviceName = p.name;
        this.driver = new EnttecProDriver(p.path);
      }
      else if (type === 'artnet') this.driver = new ArtNetDriver(config.host, Number(config.universe) || 0);
      else if (type === 'sacn') this.driver = new SacnDriver(Number(config.universe) || 1, config.host || undefined);
      else this.driver = null;
      if (this.driver) await this.driver.open();
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (this.driver) { try { this.driver.close(); } catch { /* ignore */ } }
      this.driver = null;
      this.lastError = /no such file|cannot open|not found|ENOENT/i.test(msg) ? 'Not connected' : msg;
      return this.status();
    }
    this.rateHz = Math.max(1, Math.min(44, Number(config.rateHz) || 40));
    this.timer = setInterval(() => this.tick(), Math.round(1000 / this.rateHz));
    return this.status();
  }

  setFrame(data) {
    const n = Math.min(512, data.length);
    for (let i = 0; i < n; i++) this.frame[i] = data[i];
  }

  tick() {
    if (!this.driver) return;
    this.driver.send(this.frame);
    this.framesSent++;
  }

  stopDriver() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.driver) {
      // Send one blackout frame on the way out so lights don't stick.
      try { this.driver.send(new Uint8Array(512)); } catch { /* ignore */ }
      const d = this.driver;
      setTimeout(() => { try { d.close(); } catch { /* ignore */ } }, 50);
    }
    this.driver = null;
  }

  // Same physical interface on a different port: match serial number, else the only port with its name.
  static findSameDevice(ports, config) {
    const key = portKey(config.serialPath);
    const bySerial = config.serialNumber && ports.find((x) => x.serialNumber && x.serialNumber === config.serialNumber);
    if (bySerial) return bySerial;
    const byKey = key && ports.find((x) => portKey(x.path) === key);
    if (byKey) return byKey;
    const named = config.deviceName ? ports.filter((x) => x.name === config.deviceName) : [];
    return named.length === 1 ? named[0] : null;
  }

  // Stop sending until the person connects again (or picks another interface).
  disconnect() {
    this.stopDriver();
    this.manualOff = true;
    this.lastError = 'Disconnected';
    return this.status();
  }

  // Every few seconds: notice a USB interface that went away (macOS doesn't always say), and
  // reconnect by itself when it comes back.
  startWatch(onChange, everyMs = 3000) {
    if (this.watchTimer) return;
    this.watchTimer = setInterval(() => this.watchOnce(onChange).catch(() => {}), everyMs);
  }
  stopWatch() { if (this.watchTimer) clearInterval(this.watchTimer); this.watchTimer = null; }
  async watchOnce(onChange) {
    if (this.config.type !== 'enttec' || this.reconnecting) return;
    const st = this.status();
    if (st.connected) {
      const ports = await DmxOutputManager.listSerialPorts({ names: false });
      if (!ports.some((x) => x.path === this.config.serialPath) && this.driver) {
        this.driver.error = 'Device disconnected';
        if (onChange) onChange(this.status());
      }
      return;
    }
    if (this.manualOff || !this.config.serialPath) return;
    const ports = await DmxOutputManager.listSerialPorts({ names: false });
    if (!ports.some((x) => x.path === this.config.serialPath) && !DmxOutputManager.findSameDevice(ports, this.config)) return;
    this.reconnecting = true;
    try {
      const res = await this.configure(this.config);
      if (onChange) onChange(res);
    } finally { this.reconnecting = false; }
  }

  status() {
    const driverErr = this.driver && this.driver.error;
    return {
      type: this.config.type,
      connected: !!this.driver && !driverErr,
      error: driverErr || (this.driver ? null : this.lastError) || null,
      manualOff: this.manualOff,
      framesSent: this.framesSent,
      deviceName: this.deviceName || '',
      config: this.config,
    };
  }
}

module.exports = {
  DmxOutputManager,
  buildEnttecProPacket,
  buildArtDmxPacket,
  buildSacnPacket,
  sacnMulticastAddress,
};
