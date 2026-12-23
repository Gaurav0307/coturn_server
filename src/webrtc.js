import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';

const STUN_BINDING_REQUEST = 0x0001;
const STUN_BINDING_SUCCESS = 0x0101;
const STUN_MAGIC_COOKIE = 0x2112a442;
const ATTR_MAPPED_ADDRESS = 0x0001;
const ATTR_XOR_MAPPED_ADDRESS = 0x0020;

/**
 * Generates RFC-compliant ephemeral TURN REST API credentials compatible with Coturn `use-auth-secret`.
 */
export function generateTurnRestCredentials({ secret, label = 'webrtc-user', ttlSeconds = 3600, nowSeconds } = {}) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('A static-auth-secret is required to generate ephemeral TURN credentials.');
  }
  const ttl = Math.max(60, Math.min(Number(ttlSeconds) || 3600, 60 * 60 * 24 * 30));
  const now = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  const expiry = now + ttl;
  const safeLabel = String(label || 'webrtc-user').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 40) || 'webrtc-user';
  const username = `${expiry}:${safeLabel}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');

  return {
    username,
    credential,
    ttlSeconds: ttl,
    expiresAt: new Date(expiry * 1000).toISOString(),
  };
}

export function buildIceServersSnippet({ host, listeningPort = 3478, tlsPort = 5349, includeTls = true, username, credential }) {
  const cleanHost = String(host || 'turn.example.com').trim();
  const stunUrl = `stun:${cleanHost}:${listeningPort}`;
  const turnUrls = [
    `turn:${cleanHost}:${listeningPort}?transport=udp`,
    `turn:${cleanHost}:${listeningPort}?transport=tcp`,
  ];
  if (includeTls) {
    turnUrls.push(`turns:${cleanHost}:${tlsPort}?transport=tcp`);
  }

  const iceServers = [
    { urls: stunUrl },
    {
      urls: turnUrls,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    },
  ];

  const jsSnippet = `// Browser WebRTC configuration
const rtcConfig = {
  iceServers: ${JSON.stringify(iceServers, null, 4)}
};

const peerConnection = new RTCPeerConnection(rtcConfig);`;

  const nodeSnippet = `// Node.js backend endpoint to issue ephemeral TURN credentials (use-auth-secret)
import crypto from 'node:crypto';

const TURN_SECRET = process.env.TURN_STATIC_AUTH_SECRET;
const TURN_HOST = ${JSON.stringify(cleanHost)};

export function createIceServers(userId, ttlSeconds = 3600) {
  const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
  const username = \`\${expiry}:\${userId}\`;
  const credential = crypto
    .createHmac('sha1', TURN_SECRET)
    .update(username)
    .digest('base64');

  return [
    { urls: \`stun:\${TURN_HOST}:${listeningPort}\` },
    {
      urls: ${JSON.stringify(turnUrls)},
      username,
      credential,
    },
  ];
}`;

  return { iceServers, jsSnippet, nodeSnippet };
}

export function buildStunBindingRequest(transactionId = crypto.randomBytes(12)) {
  const buf = Buffer.alloc(20);
  buf.writeUInt16BE(STUN_BINDING_REQUEST, 0);
  buf.writeUInt16BE(0, 2); // message length
  buf.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  transactionId.copy(buf, 8, 0, 12);
  return { packet: buf, transactionId };
}

export function parseStunBindingResponse(buffer, expectedTransactionId) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) {
    throw new Error('STUN response is too short.');
  }
  const messageType = buffer.readUInt16BE(0);
  const messageLength = buffer.readUInt16BE(2);
  const cookie = buffer.readUInt32BE(4);
  const txId = buffer.subarray(8, 20);

  if (messageType !== STUN_BINDING_SUCCESS) {
    throw new Error(`Unexpected STUN message type: 0x${messageType.toString(16)}`);
  }
  if (cookie !== STUN_MAGIC_COOKIE) {
    throw new Error('Invalid STUN magic cookie.');
  }
  if (expectedTransactionId && !txId.equals(expectedTransactionId)) {
    throw new Error('STUN transaction ID mismatch.');
  }

  let offset = 20;
  const end = Math.min(buffer.length, 20 + messageLength);
  let mappedAddress = null;

  while (offset + 4 <= end) {
    const attrType = buffer.readUInt16BE(offset);
    const attrLen = buffer.readUInt16BE(offset + 2);
    const valStart = offset + 4;
    const valEnd = valStart + attrLen;
    if (valEnd > buffer.length) break;

    if ((attrType === ATTR_XOR_MAPPED_ADDRESS || attrType === ATTR_MAPPED_ADDRESS) && attrLen >= 8) {
      const family = buffer.readUInt8(valStart + 1);
      if (family === 0x01) { // IPv4
        let port = buffer.readUInt16BE(valStart + 2);
        const ipBytes = Buffer.from(buffer.subarray(valStart + 4, valStart + 8));
        if (attrType === ATTR_XOR_MAPPED_ADDRESS) {
          port ^= (STUN_MAGIC_COOKIE >>> 16);
          const cookieBuf = Buffer.alloc(4);
          cookieBuf.writeUInt32BE(STUN_MAGIC_COOKIE, 0);
          for (let i = 0; i < 4; i++) ipBytes[i] ^= cookieBuf[i];
        }
        mappedAddress = {
          family: 'IPv4',
          address: `${ipBytes[0]}.${ipBytes[1]}.${ipBytes[2]}.${ipBytes[3]}`,
          port,
          attribute: attrType === ATTR_XOR_MAPPED_ADDRESS ? 'XOR-MAPPED-ADDRESS' : 'MAPPED-ADDRESS',
        };
        if (attrType === ATTR_XOR_MAPPED_ADDRESS) break;
      }
    }
    // Attributes are padded to 4-byte boundary
    offset = valEnd + ((4 - (attrLen % 4)) % 4);
  }

  return {
    type: 'Binding Success',
    mappedAddress,
  };
}

export function testStunServer(host, port = 3478, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socketType = net.isIPv6(host) ? 'udp6' : 'udp4';
    const socket = dgram.createSocket(socketType);
    const { packet, transactionId } = buildStunBindingRequest();
    const start = Date.now();
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        protocol: 'UDP STUN',
        host,
        port,
        rttMs: null,
        error: `Timed out after ${timeoutMs}ms waiting for STUN Binding Response.`,
      });
    }, timeoutMs);

    socket.once('error', (err) => {
      finish({
        ok: false,
        protocol: 'UDP STUN',
        host,
        port,
        rttMs: null,
        error: err.message,
      });
    });

    socket.once('message', (msg) => {
      const rttMs = Date.now() - start;
      try {
        const parsed = parseStunBindingResponse(msg, transactionId);
        finish({
          ok: true,
          protocol: 'UDP STUN',
          host,
          port,
          rttMs,
          mappedAddress: parsed.mappedAddress,
        });
      } catch (err) {
        finish({
          ok: false,
          protocol: 'UDP STUN',
          host,
          port,
          rttMs,
          error: err.message,
        });
      }
    });

    socket.send(packet, Number(port), host, (err) => {
      if (err) {
        finish({
          ok: false,
          protocol: 'UDP STUN',
          host,
          port,
          rttMs: null,
          error: err.message,
        });
      }
    });
  });
}

export function testTcpPort(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const start = Date.now();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      finish({ ok: true, protocol: 'TCP', host, port: Number(port), rttMs: Date.now() - start });
    });
    socket.once('timeout', () => {
      finish({ ok: false, protocol: 'TCP', host, port: Number(port), rttMs: null, error: `Timed out after ${timeoutMs}ms.` });
    });
    socket.once('error', (err) => {
      finish({ ok: false, protocol: 'TCP', host, port: Number(port), rttMs: null, error: err.message });
    });
    socket.connect(Number(port), host);
  });
}

export function generateFirewallRules(settings) {
  const listeningPort = Number(settings.listeningPort || 3478);
  const tlsPort = Number(settings.tlsListeningPort || 5349);
  const minPort = Number(settings.minPort || 49152);
  const maxPort = Number(settings.maxPort || 65535);
  const tlsEnabled = !settings.noTls;

  const ufw = [
    `sudo ufw allow ${listeningPort}/udp comment 'Coturn STUN/TURN UDP'`,
    `sudo ufw allow ${listeningPort}/tcp comment 'Coturn STUN/TURN TCP'`,
    ...(tlsEnabled ? [`sudo ufw allow ${tlsPort}/tcp comment 'Coturn TURNS TLS'`, `sudo ufw allow ${tlsPort}/udp comment 'Coturn TURNS DTLS'`] : []),
    `sudo ufw allow ${minPort}:${maxPort}/udp comment 'Coturn TURN relay range'`,
  ];

  const ufwRemove = [
    `sudo ufw delete allow ${listeningPort}/udp`,
    `sudo ufw delete allow ${listeningPort}/tcp`,
    ...(tlsEnabled ? [`sudo ufw delete allow ${tlsPort}/tcp`, `sudo ufw delete allow ${tlsPort}/udp`] : []),
    `sudo ufw delete allow ${minPort}:${maxPort}/udp`,
  ];

  const firewalld = [
    `sudo firewall-cmd --permanent --add-port=${listeningPort}/udp`,
    `sudo firewall-cmd --permanent --add-port=${listeningPort}/tcp`,
    ...(tlsEnabled ? [`sudo firewall-cmd --permanent --add-port=${tlsPort}/tcp`, `sudo firewall-cmd --permanent --add-port=${tlsPort}/udp`] : []),
    `sudo firewall-cmd --permanent --add-port=${minPort}-${maxPort}/udp`,
    'sudo firewall-cmd --reload',
  ];

  const iptables = [
    `sudo iptables -A INPUT -p udp --dport ${listeningPort} -j ACCEPT`,
    `sudo iptables -A INPUT -p tcp --dport ${listeningPort} -j ACCEPT`,
    ...(tlsEnabled ? [`sudo iptables -A INPUT -p tcp --dport ${tlsPort} -j ACCEPT`, `sudo iptables -A INPUT -p udp --dport ${tlsPort} -j ACCEPT`] : []),
    `sudo iptables -A INPUT -p udp --dport ${minPort}:${maxPort} -j ACCEPT`,
  ];

  const portsTable = [
    { protocol: 'UDP', port: `${listeningPort}`, purpose: 'STUN / TURN signaling & media' },
    { protocol: 'TCP', port: `${listeningPort}`, purpose: 'TURN over TCP (fallback)' },
    ...(tlsEnabled ? [
      { protocol: 'TCP', port: `${tlsPort}`, purpose: 'TURNS over TLS (strict firewalls)' },
      { protocol: 'UDP', port: `${tlsPort}`, purpose: 'TURNS over DTLS' },
    ] : []),
    { protocol: 'UDP', port: `${minPort}-${maxPort}`, purpose: 'TURN relayed media stream ports' },
  ];

  return { ufw, ufwRemove, firewalld, iptables, portsTable };
}
