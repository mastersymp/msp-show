'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { friendlyPortName, parseIoreg, matchUsb } = require('../src/usb-names');

const IOREG = `+-o ultraDMX MAX@01100000  <class IOUSBHostDevice, id 0x100000abc, registered, matched, active, busy 0 (1 ms), retain 30>
    {
      "idProduct" = 148
      "USB Product Name" = "ultraDMX MAX"
      "USB Vendor Name" = "DMXking.com"
      "idVendor" = 8137
      "USB Serial Number" = "001A19380D36"
    }

+-o USB Keyboard@01200000  <class IOUSBHostDevice>
    {
      "idProduct" = 591
      "USB Product Name" = "Apple Keyboard"
      "idVendor" = 1452
    }
`;

test('reads USB device names from ioreg', () => {
  const d = parseIoreg(IOREG);
  assert.equal(d.length, 2);
  assert.deepEqual(d[0], { product: 'ultraDMX MAX', vendor: 'DMXking.com', serial: '001A19380D36', vendorId: '1fc9', productId: '0094', ports: [] });
});

test('a usbmodem port gets its device name instead of the port id', () => {
  const port = { path: '/dev/tty.usbmodem001A19380D361', manufacturer: 'DMXking.com', vendorId: '1fc9', productId: '0094', serialNumber: '001A19380D36' };
  const usb = matchUsb(port, parseIoreg(IOREG));
  assert.equal(friendlyPortName(port, usb), 'DMXking ultraDMX MAX');
});

test('names without OS details', () => {
  assert.equal(friendlyPortName({ path: '/dev/cu.usbmodem1', vendorId: '1fc9', productId: '0094' }), 'DMXking ultraDMX MAX');
  assert.equal(friendlyPortName({ path: '/dev/cu.usbserial-EN1', manufacturer: 'ENTTEC', vendorId: '0403', productId: '6001' }), 'Enttec DMX USB Pro');
  assert.equal(friendlyPortName({ path: '/dev/cu.usbserial-A1', manufacturer: 'DMXking.com', vendorId: '0403', productId: '6001' }), 'DMXking interface');
  assert.equal(friendlyPortName({ path: '/dev/cu.usbserial-A2', manufacturer: 'FTDI', vendorId: '0403', productId: '6001' }), 'FTDI USB-DMX interface');
  assert.equal(friendlyPortName({ path: 'COM3', friendlyName: 'USB Serial Device (COM3)' }), 'USB Serial Device');
  assert.equal(friendlyPortName({ path: '/dev/cu.Bluetooth' }), '');
});

test('matches a port to its USB device through the serial port listed under it', () => {
  const out = `+-o Widget@01100000  <class IOUSBHostDevice>
    {
      "idProduct" = 1
      "USB Product Name" = "ultraDMX MAX"
      "USB Vendor Name" = "DMXking.com"
      "idVendor" = 4660
    }
    +-o IOSerialBSDClient  <class IOSerialBSDClient>
        {
          "IOCalloutDevice" = "/dev/cu.usbmodemXYZ1"
          "IODialinDevice" = "/dev/tty.usbmodemXYZ1"
        }
`;
  const devs = parseIoreg(out);
  assert.deepEqual(devs[0].ports, ['usbmodemXYZ1']);
  const port = { path: '/dev/tty.usbmodemXYZ1' };
  assert.equal(friendlyPortName(port, matchUsb(port, devs)), 'DMXking ultraDMX MAX');
});
