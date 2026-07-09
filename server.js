// Shade relay server.
//
// Stateless by design: the only thing kept (in memory) is the push
// subscription registry needed to route notifications. Message payloads are
// relayed straight into the Web Push send and never logged, queued, or
// persisted. If a recipient is unreachable the message is simply lost —
// that is the product contract, not a bug.

import express from 'express';
import webpush from 'web-push';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '.data');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const PORT = process.env.PORT || 3000;

// VAPID keys identify this relay to push services. Generated once on first
// boot and kept out of git (.data is ignored). The private key never leaves
// this file.
function loadOrCreateVapidKeys() {
  if (fs.existsSync(VAPID_FILE)) {
    return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
  }
  const keys = webpush.generateVAPIDKeys();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(VAPID_FILE, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

const vapidKeys = loadOrCreateVapidKeys();
webpush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
  vapidKeys.publicKey,
  vapidKeys.privateKey,
);

// id -> PushSubscription. In-memory on purpose: a restart drops the registry
// and every client re-registers on next app open (see app.js). No user data
// survives the process.
const subscriptions = new Map();

const app = express();
app.use(express.json({ limit: '8kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/vapid-public-key', (_req, res) => {
  res.json({ key: vapidKeys.publicKey });
});

app.post('/api/register', (req, res) => {
  const { id, subscription } = req.body || {};
  if (typeof id !== 'string' || !/^[a-f0-9-]{16,64}$/.test(id) || !subscription?.endpoint) {
    return res.status(400).json({ error: 'bad registration' });
  }
  subscriptions.set(id, subscription);
  res.json({ ok: true });
});

app.post('/api/send', async (req, res) => {
  const { to, from, fromName, kind, text } = req.body || {};
  if (typeof to !== 'string' || typeof from !== 'string') {
    return res.status(400).json({ error: 'missing addresses' });
  }
  if (!['knock', 'message'].includes(kind)) {
    return res.status(400).json({ error: 'bad kind' });
  }
  if (kind === 'message' && (typeof text !== 'string' || text.length === 0 || text.length > 2000)) {
    return res.status(400).json({ error: 'bad text' });
  }

  const sub = subscriptions.get(to);
  if (!sub) return res.status(404).json({ error: 'recipient unknown or re-registered elsewhere' });

  const payload = JSON.stringify({
    from,
    fromName: typeof fromName === 'string' ? fromName.slice(0, 60) : 'Someone',
    kind,
    text: kind === 'message' ? text : undefined,
  });

  try {
    // TTL 0 = deliver now or drop; nothing waits in a queue anywhere.
    await webpush.sendNotification(sub, payload, { TTL: 0, urgency: 'high' });
    res.json({ ok: true });
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      subscriptions.delete(to); // subscription expired — forget it
      return res.status(404).json({ error: 'recipient subscription expired' });
    }
    res.status(502).json({ error: 'push service rejected the message' });
  }
});

app.listen(PORT, () => {
  console.log(`Shade relay listening on http://localhost:${PORT}`);
});
