// Friendly names for USB DMX interfaces, so the app can say "DMXking ultraDMX MAX"
// instead of "tty.usbmodem001A19380D361".
'use strict';

const { execFile } = require('child_process');

// Known interfaces by USB vendor:product id (lower-case hex, no 0x).
const KNOWN = {
  '1fc9:0094': 'DMXking ultraDMX MAX',
  '0403:6001': null, // FTDI chip: used by Enttec DMX USB Pro, DMXking ultraDMX Micro / Pro and others; name from the maker string
};

const hex = (v) => (v == null || v === '' ? '' : (typeof v === 'number' ? v.toString(16) : String(v).replace(/^0x/i, '')).toLowerCase().padStart(4, '0'));

// Pure: pick the best name from what the system tells us. `usb` is extra info from the OS
// (product / vendor strings) when available.
function friendlyPortName(p, usb = {}) {
  const vid = hex(p.vendorId), pid = hex(p.productId);
  const maker = String(usb.vendor || p.manufacturer || '').replace(/\.com$/i, '').replace(/\s+(inc|ltd|llc|gmbh)\.?$/i, '').trim();
  const product = String(usb.product || '').trim();
  if (product) {
    if (maker && !new RegExp(maker.split(/\s/)[0], 'i').test(product)) return `${/dmxking/i.test(maker) ? 'DMXking' : maker} ${product}`;
    return product;
  }
  if (p.friendlyName) return String(p.friendlyName).replace(/\s*\(COM\d+\)\s*$/i, '');
  const known = KNOWN[`${vid}:${pid}`];
  if (known) return known;
  if (/dmxking/i.test(maker)) return 'DMXking interface';
  if (/enttec/i.test(maker)) return 'Enttec DMX USB Pro';
  if (vid === '0403') return maker && !/^ftdi$/i.test(maker) ? `${maker} (FTDI)` : 'FTDI USB-DMX interface';
  if (maker) return maker;
  return '';
}

// macOS: product / vendor strings for USB devices, from ioreg (fast, no extra modules).
function macUsbInfo() {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve([]);
    const run = (cls) => new Promise((res) => execFile('ioreg', ['-r', '-c', cls, '-l', '-w0'], { timeout: 2000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => res(err || !out ? [] : parseIoreg(out))));
    // IOUSBHostDevice on current macOS; IOUSBDevice on older systems.
    run('IOUSBHostDevice').then((d) => (d.length ? d : run('IOUSBDevice'))).then(resolve, () => resolve([]));
  });
}

function parseIoreg(out) {
  const devs = [];
  for (const block of String(out).split(/\n(?=\+-o )/)) {
    const get = (k) => { const m = block.match(new RegExp(`"${k}" = (?:"([^"]*)"|(\\d+))`)); return m ? (m[1] ?? Number(m[2])) : undefined; };
    const product = get('USB Product Name') ?? get('kUSBProductString');
    if (product === undefined) continue;
    // The device's serial port(s) appear further down its block (IOSerialBSDClient).
    const ports = [...block.matchAll(/"IO(?:Callout|Dialin)Device" = "([^"]+)"/g)].map((m) => portKey(m[1]));
    devs.push({ product, vendor: get('USB Vendor Name') ?? get('kUSBVendorString') ?? '', serial: get('USB Serial Number') ?? get('kUSBSerialNumberString') ?? '', vendorId: hex(get('idVendor')), productId: hex(get('idProduct')), ports: [...new Set(ports)] });
  }
  return devs;
}

// "/dev/tty.usbmodem123" and "/dev/cu.usbmodem123" are the same device.
const portKey = (path) => String(path || '').replace(/^.*\//, '').replace(/^(tty|cu)\./, '');

// Match a serial port to the USB device it belongs to.
function matchUsb(p, devs) {
  const vid = hex(p.vendorId), pid = hex(p.productId);
  const sn = String(p.serialNumber || '');
  const key = portKey(p.path);
  return devs.find((d) => d.ports && d.ports.includes(key))
    || devs.find((d) => sn && d.serial && (d.serial === sn || p.path.includes(d.serial)))
    || devs.find((d) => d.serial && p.path.includes(d.serial.slice(0, 10)))
    || (vid && devs.filter((d) => d.vendorId === vid && d.productId === pid).length === 1 ? devs.find((d) => d.vendorId === vid && d.productId === pid) : null)
    || {};
}

module.exports = { friendlyPortName, macUsbInfo, parseIoreg, matchUsb, portKey };
