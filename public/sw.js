// Shade service worker — the entire messaging surface lives here.
//
// A push arrives, a DECOY notification is shown. The real text rides along
// only in the notification's own `data` field (the "notification layer").
// Nothing is written to Cache, IndexedDB, or anywhere else:
//   - "Reveal" swaps the decoy for the real content.
//   - "Reply" (inline text input, Android Chrome) sends without opening the app.
//   - Tapping the body opens the app, which has nothing to show — by design.

const DECOYS = [
  ['Content update available', 'Tap to review recent changes.'],
  ['Sync completed', 'Your data is up to date.'],
  ['3 items need attention', 'Review them when convenient.'],
  ['Weekly summary ready', 'Your activity report has been generated.'],
  ['Storage check finished', 'No action required.'],
  ['Reminder', 'You have a pending task.'],
];

function decoy() {
  return DECOYS[Math.floor(Math.random() * DECOYS.length)];
}

// Identity is the one thing the SW must read (to address replies). It lives
// in IndexedDB, put there by the app page. Contacts are also recorded from
// incoming knocks so the recipient can knock back later — ids and names
// only, never message content.
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('shade', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('kv');
      req.result.createObjectStore('contacts', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(store, key) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function idbPut(store, value, key) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  }));
}

const REPLY_ACTION = { action: 'reply', type: 'text', title: 'Reply', placeholder: 'Whisper back…' };

self.addEventListener('push', (event) => {
  const msg = event.data?.json();
  if (!msg) return;

  const [title, body] = decoy();
  const work = (async () => {
    // Remember the sender as a contact (id + name only) so a chat started by
    // a knock can be knocked back later from the app.
    await idbPut('contacts', { id: msg.from, name: msg.fromName }).catch(() => {});

    // The real message exists ONLY inside this notification's data field.
    await self.registration.showNotification(title, {
      body,
      tag: `shade-${msg.from}-${Math.random().toString(36).slice(2)}`,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: msg,
      actions: [{ action: 'reveal', title: 'Enlarge' }, REPLY_ACTION],
    });
  })();
  event.waitUntil(work);
});

async function sendReply(toId, text) {
  const identity = await idbGet('kv', 'identity');
  if (!identity) throw new Error('not registered');
  const res = await fetch('/api/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      to: toId,
      from: identity.id,
      fromName: identity.name,
      kind: 'message',
      text,
    }),
  });
  return res.ok;
}

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const msg = n.data || {};

  if (event.action === 'reveal') {
    // Swap the decoy for the real content, still notification-layer only.
    n.close();
    const title = msg.kind === 'knock' ? `${msg.fromName} wants to chat` : msg.fromName;
    const body = msg.kind === 'knock' ? 'Reply here to start — nothing is stored.' : msg.text;
    event.waitUntil(self.registration.showNotification(title, {
      body,
      tag: n.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: msg,
      requireInteraction: true, // stays until read or dismissed — then it is gone forever
      actions: [REPLY_ACTION],
    }));
    return;
  }

  if (event.action === 'reply') {
    const text = (event.reply || '').trim();
    n.close();
    if (!text) return;
    event.waitUntil((async () => {
      let ok = false;
      try { ok = await sendReply(msg.from, text); } catch { /* fall through */ }
      await self.registration.showNotification(ok ? 'Sent' : 'Not delivered', {
        body: ok
          ? `Your whisper reached ${msg.fromName}.`
          : `${msg.fromName} is unreachable — the message was dropped, as promised.`,
        tag: n.tag,
        icon: '/icons/icon-192.png',
        silent: true,
      });
    })());
    return;
  }

  // Plain tap: open the app. It will be empty — the message was never stored.
  n.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((wins) => {
    for (const w of wins) if ('focus' in w) return w.focus();
    return self.clients.openWindow('/');
  }));
});
