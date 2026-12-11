const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('dgram');
const { buildEnttecProPacket, buildArtDmxPacket, buildSacnPacket, DmxOutputManager } = require('../src/dmx-output');

const frame = new Uint8Array(512); frame[0] = 255; frame[511] = 7;

test('Enttec Pro packet framing', () => {
  const p = buildEnttecProPacket(frame);
  assert.equal(p.length, 518);
  assert.deepEqual([...p.slice(0, 5)], [0x7e, 6, 0x01, 0x02, 0]);
  assert.equal(p[5], 255); assert.equal(p[516], 7); assert.equal(p[517], 0xe7);
});

test('Art-Net ArtDmx packet', () => {
  const p = buildArtDmxPacket(frame, 0x123, 9);
  assert.equal(p.toString('ascii', 0, 7), 'Art-Net'); assert.equal(p[7], 0);
  assert.equal(p.readUInt16LE(8), 0x5000); assert.equal(p[11], 14); assert.equal(p[12], 9);
  assert.equal(p[14], 0x23); assert.equal(p[15], 0x01); assert.equal(p.readUInt16BE(16), 512);
  assert.equal(p[18], 255); assert.equal(p.length, 530);
});

test('sACN packet layout', () => {
  const p = buildSacnPacket(frame, 7, 3, Buffer.alloc(16, 1));
  assert.equal(p.length, 638);
  assert.equal(p.toString('ascii', 4, 13), 'ASC-E1.17');
  assert.equal(p.readUInt16BE(16) & 0x0fff, 622);
  assert.equal(p.readUInt16BE(38) & 0x0fff, 600);
  assert.equal(p.readUInt16BE(115) & 0x0fff, 523);
  assert.equal(p.readUInt16BE(113), 7); assert.equal(p[111], 3);
  assert.equal(p[117], 2); assert.equal(p[118], 0xa1); assert.equal(p.readUInt16BE(123), 513);
  assert.equal(p[126], 255); assert.equal(p[637], 7);
});

test('Art-Net output reaches a listener at the refresh rate', async () => {
  const rx = dgram.createSocket('udp4');
  await new Promise((r) => rx.bind(0, '127.0.0.1', r));
  const port = rx.address().port;
  const got = [];
  rx.on('message', (m) => got.push(m));
  const mgr = new DmxOutputManager();
  // Point the driver at our listener port by patching the send target.
  const st = await mgr.configure({ type: 'artnet', host: '127.0.0.1', universe: 0 });
  assert.equal(st.error, null);
  const orig = mgr.driver.sock.send.bind(mgr.driver.sock);
  mgr.driver.sock.send = (pkt, _p, host, cb) => orig(pkt, port, host, cb);
  mgr.setFrame(frame);
  await new Promise((r) => setTimeout(r, 300));
  mgr.stopDriver();
  rx.close();
  assert.ok(got.length >= 8, `received ${got.length}`);
  assert.equal(got[0][18], 255);
});

test('Enttec configure with a missing port reports an error instead of throwing', async () => {
  const mgr = new DmxOutputManager();
  const st = await mgr.configure({ type: 'enttec', serialPath: '/dev/does-not-exist' });
  assert.ok(st.error);
  assert.equal(st.connected, false);
});
