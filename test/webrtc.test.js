import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import {
  buildIceServersSnippet,
  buildStunBindingRequest,
  generateFirewallRules,
  generateTurnRestCredentials,
  parseStunBindingResponse,
  testStunServer,
} from '../src/webrtc.js';

test('generateTurnRestCredentials matches RFC HMAC-SHA1 formula', () => {
  const secret = 'super-secret-coturn-key-123456';
  const creds = generateTurnRestCredentials({
    secret,
    label: 'alice',
    ttlSeconds: 3600,
    nowSeconds: 1700000000,
  });
  assert.equal(creds.username, '1700003600:alice');
  const expected = crypto.createHmac('sha1', secret).update('1700003600:alice').digest('base64');
  assert.equal(creds.credential, expected);
});

test('buildIceServersSnippet emits stun, turn udp/tcp, and turns urls', () => {
  const res = buildIceServersSnippet({
    host: 'turn.acme.io',
    listeningPort: 3478,
    tlsPort: 5349,
    includeTls: true,
    username: 'u',
    credential: 'c',
  });
  assert.equal(res.iceServers[0].urls, 'stun:turn.acme.io:3478');
  assert.ok(res.iceServers[1].urls.includes('turns:turn.acme.io:5349?transport=tcp'));
  assert.match(res.jsSnippet, /RTCPeerConnection/);
  assert.match(res.nodeSnippet, /createHmac\('sha1'/);
});

test('STUN Binding Request and XOR-MAPPED-ADDRESS roundtrip works against local UDP mock', async () => {
  const mockServer = dgram.createSocket('udp4');
  await new Promise((resolve) => mockServer.bind(0, '127.0.0.1', resolve));
  const { port } = mockServer.address();

  mockServer.on('message', (msg, rinfo) => {
    const txId = msg.subarray(8, 20);
    // Build minimal STUN Binding Success with XOR-MAPPED-ADDRESS (203.0.113.42:54321)
    const resp = Buffer.alloc(32);
    resp.writeUInt16BE(0x0101, 0); // Binding Success
    resp.writeUInt16BE(12, 2); // message length
    resp.writeUInt32BE(0x2112a442, 4); // magic cookie
    txId.copy(resp, 8);
    // Attribute header
    resp.writeUInt16BE(0x0020, 20); // XOR-MAPPED-ADDRESS
    resp.writeUInt16BE(8, 22);
    resp.writeUInt8(0x00, 24);
    resp.writeUInt8(0x01, 25); // IPv4
    resp.writeUInt16BE(54321 ^ 0x2112, 26);
    const ip = [203, 0, 113, 42];
    const cookie = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
    for (let i = 0; i < 4; i++) resp.writeUInt8(ip[i] ^ cookie[i], 28 + i);
    mockServer.send(resp, rinfo.port, rinfo.address);
  });

  try {
    const { packet, transactionId } = buildStunBindingRequest();
    assert.equal(packet.length, 20);
    assert.equal(transactionId.length, 12);
    const probe = await testStunServer('127.0.0.1', port, 2000);
    assert.equal(probe.ok, true);
    assert.equal(probe.mappedAddress.address, '203.0.113.42');
    assert.equal(probe.mappedAddress.port, 54321);
    assert.equal(probe.mappedAddress.attribute, 'XOR-MAPPED-ADDRESS');
  } finally {
    mockServer.close();
  }
});

test('parseStunBindingResponse rejects mismatched transaction ID', () => {
  const { packet, transactionId } = buildStunBindingRequest();
  packet.writeUInt16BE(0x0101, 0);
  const wrongTx = Buffer.alloc(12, 0xaa);
  assert.notDeepEqual(transactionId, wrongTx);
  assert.throws(() => parseStunBindingResponse(packet, wrongTx), /mismatch/);
});

test('generateFirewallRules covers configured ports and relay range', () => {
  const fw = generateFirewallRules({ listeningPort: 3479, tlsListeningPort: 5350, minPort: 50000, maxPort: 51000, noTls: false });
  assert.ok(fw.ufw.some((l) => l.includes('3479/udp')));
  assert.ok(fw.ufw.some((l) => l.includes('5350/tcp')));
  assert.ok(fw.ufw.some((l) => l.includes('50000:51000/udp')));
  assert.ok(fw.firewalld.some((l) => l.includes('50000-51000/udp')));
  assert.ok(fw.iptables.some((l) => l.includes('3479')));
});
