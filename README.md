# Shade

An ephemeral, notification-layer messenger for Android. Messages are **never
stored** — not on the server, not in the app. They exist only inside the
Android notification shade, disguised until you enlarge them, and gone forever
once dismissed.

## The concept

1. You receive a **decoy notification** ("Sync completed", "Reminder", …).
2. Tap **Enlarge** → the decoy is swapped for the real message — still only a
   notification.
3. Tap **Reply** → type your answer inline in the shade (Android Chrome
   inline-reply). The app never opens.
4. Tap the notification body itself → the app opens **empty**. There is
   nothing to show, because nothing was ever stored.
5. Dismiss the notification → the message is gone, unrecoverable.

### Starting a chat (the cold-start problem)

Replies can only happen on notifications — so how does a conversation begin?
The app itself can *send* but never *display*:

- **Pair** by swapping invite links (Web Share / clipboard).
- **Knock**: send a content-free "X wants to chat" ping. The recipient's
  inline reply is the first real message.
- **Whisper**: compose a one-off message in the app. It's sent once and
  immediately forgotten on the sender's side too.

## What the relay keeps

Only an **in-memory map of user id → push subscription**, needed to route
notifications. Messages are relayed straight into a Web Push send with
`TTL: 0` (deliver now or drop) and are never logged, queued, or persisted.
Restarting the server wipes the registry; clients silently re-register on
next app open.

## Running it

```bash
npm install
npm run icons   # generates PWA icons (no image deps needed)
npm start       # http://localhost:3000
```

VAPID keys are generated automatically on first boot into `.data/vapid.json`
(git-ignored).

### Testing on an Android phone

Web Push requires a secure context. Options:

- **adb reverse** (easiest with a dev phone):
  `adb reverse tcp:3000 tcp:3000`, then open `http://localhost:3000` in
  Chrome on the phone — `localhost` counts as secure.
- Or put the server behind any HTTPS reverse proxy / tunnel you trust.

Then: open the app on two phones (or a phone + desktop Chrome for the
sender), set a name, **Enable notifications**, swap invite links, and knock.
Install via Chrome's "Add to Home screen" for the standalone experience.

## Honest limitations

- **Android Chrome only.** Inline notification replies are not available on
  iOS or most desktop browsers. Desktop Chrome can send but shows
  notifications expanded with no Enlarge step.
- **Best-effort delivery.** `TTL: 0` means an offline recipient simply never
  gets the message. That is the product contract.
- **The decoy/enlarge step is emulated.** Web notifications can't render
  different collapsed vs. expanded layouts, so "Enlarge" is an action button
  that swaps the decoy for the real content. For true
  collapsed-decoy/expanded-real layouts, wrap this PWA in a TWA with a small
  native notification module (custom `RemoteViews` + `RemoteInput`).
- **The OS can still leak.** Android's Notification History setting,
  notification-listener apps (wearables), lock-screen previews, and
  screenshots all see the revealed content. "We never store it" ≠ "it can
  never be recovered from the device".
