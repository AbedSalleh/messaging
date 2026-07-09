// Shade app page. Holds identity and contacts (ids + names, in IndexedDB so
// the service worker can address replies) — and deliberately nothing else.
// There is no message history because messages are never stored.

const $ = (sel) => document.querySelector(sel);

// ---- IndexedDB (shared schema with sw.js) ----------------------------------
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
const idb = {
  async get(store, key) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async put(store, value, key) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(store, 'readwrite').objectStore(store).put(value, key);
      r.onsuccess = () => res(); r.onerror = () => rej(r.error);
    });
  },
  async del(store, key) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(store, 'readwrite').objectStore(store).delete(key);
      r.onsuccess = () => res(); r.onerror = () => rej(r.error);
    });
  },
  async all(store) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
};

// ---- toast ------------------------------------------------------------------
let toastTimer;
function toast(text, isError = false) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---- identity & registration --------------------------------------------------
let identity = null;

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function register() {
  const name = $('#name').value.trim();
  if (!name) return toast('Pick a display name first', true);

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return toast('This browser has no push support', true);
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Notifications are required — Shade has no other channel', true);

  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;

  const { key } = await (await fetch('/api/vapid-public-key')).json();
  const subscription = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key),
  });

  identity = identity || { id: crypto.randomUUID() };
  identity.name = name;
  await idb.put('kv', identity, 'identity');

  const res = await fetch('/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: identity.id, subscription }),
  });
  if (!res.ok) return toast('Relay refused registration', true);

  $('#status').textContent = `Registered as ${name}. Install the app from the browser menu for the full experience.`;
  toast('Ready to whisper');
}

// ---- contacts & invites -------------------------------------------------------
function inviteLink() {
  const u = new URL(location.origin);
  u.hash = `add=${identity.id}:${encodeURIComponent(identity.name)}`;
  return u.toString();
}

function parseInvite(str) {
  const m = String(str).match(/#add=([a-f0-9-]{16,64}):(.+)$/);
  return m ? { id: m[1], name: decodeURIComponent(m[2]).slice(0, 60) } : null;
}

async function addContact(contact) {
  if (contact.id === identity?.id) return toast("That's your own link", true);
  await idb.put('contacts', contact);
  await renderContacts();
  toast(`Added ${contact.name}`);
}

async function renderContacts() {
  const list = await idb.all('contacts');
  const box = $('#contacts');
  if (!list.length) {
    box.innerHTML = '<p class="empty">No contacts yet. Swap invite links to pair.</p>';
    return;
  }
  box.innerHTML = '';
  for (const c of list) {
    const row = document.createElement('div');
    row.className = 'contact';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = c.name;
    const knock = document.createElement('button');
    knock.textContent = 'Knock';
    knock.onclick = () => send(c, 'knock');
    const whisper = document.createElement('button');
    whisper.className = 'ghost';
    whisper.textContent = 'Whisper';
    whisper.onclick = () => openComposer(c);
    const remove = document.createElement('button');
    remove.className = 'ghost';
    remove.textContent = '✕';
    remove.onclick = async () => { await idb.del('contacts', c.id); renderContacts(); };
    row.append(name, knock, whisper, remove);
    box.append(row);
  }
}

// ---- sending ------------------------------------------------------------------
async function send(contact, kind, text) {
  if (!identity) return toast('Enable notifications first', true);
  const res = await fetch('/api/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: contact.id, from: identity.id, fromName: identity.name, kind, text }),
  });
  if (res.ok) {
    toast(kind === 'knock' ? `Knocked on ${contact.name}'s shade` : 'Whisper sent — and already forgotten');
  } else if (res.status === 404) {
    toast(`${contact.name} is unreachable right now`, true);
  } else {
    toast('Delivery failed', true);
  }
}

let composerTarget = null;
function openComposer(contact) {
  composerTarget = contact;
  $('#composer-title').textContent = `Whisper to ${contact.name}`;
  $('#composer-text').value = '';
  $('#composer').showModal();
}

// ---- wire-up ---------------------------------------------------------------
$('#enable').onclick = () => register().catch((e) => toast(e.message, true));
$('#share').onclick = async () => {
  if (!identity) return toast('Enable notifications first', true);
  const link = inviteLink();
  if (navigator.share) {
    await navigator.share({ title: 'Add me on Shade', url: link }).catch(() => {});
  } else {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  }
};
$('#add').onclick = () => {
  const invite = parseInvite($('#paste').value.trim());
  if (!invite) return toast('Not a valid invite link', true);
  $('#paste').value = '';
  addContact(invite);
};
$('#composer-cancel').onclick = () => $('#composer').close();
$('#composer-send').onclick = async () => {
  const text = $('#composer-text').value.trim();
  if (!text) return;
  $('#composer').close();
  await send(composerTarget, 'message', text);
};

(async function init() {
  identity = await idb.get('kv', 'identity');
  if (identity) {
    $('#name').value = identity.name;
    $('#status').textContent = `Registered as ${identity.name}.`;
    // Re-register on every load: the relay keeps subscriptions in memory only.
    register().catch(() => {});
  }
  await renderContacts();

  // Opened via someone's invite link?
  const invite = parseInvite(location.hash);
  if (invite) {
    history.replaceState(null, '', '/');
    await addContact(invite);
  }
})();
