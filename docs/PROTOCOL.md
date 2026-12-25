# Pairing and signaling (v1)

This describes the implemented version 1 format. It is an initial protocol,
not an independently audited security design.

## Pairing

The baby generates 32 cryptographically random bytes. Encode as unpadded,
canonical base64url. The pairing URL uses the same origin and pathname as the
app and has `#p=<secret>&r=<encoded relay URL>&s=<encoded STUN URL>`. All
values are fragment-only. An empty `s` selects LAN only; legacy links without
`s` use Cloudflare's STUN endpoint. Only STUN URLs are accepted, never TURN.
The parent reads the fragment into memory and immediately removes it with
`history.replaceState`. In-app scanning rejects links for a different origin
or pathname. A valid pairing connects immediately when its relay and STUN match
the configured or remembered settings (disabling STUN is also allowed). Changing
either server otherwise requires explicit approval before contact. The settings
are available in Options → Advanced.

Use HKDF-SHA-256 with the decoded secret as input keying material and an empty
salt. UTF-8 `info` labels are:

- `bambicam/room`: 16 output bytes, lowercase hex room ID.
- `bambicam/signal`: 32 output bytes, a nonextractable AES-256-GCM key.

All-zero input keying material gives room ID
`1c0f58ce513752a9a55d20eb2a344e27` (a test vector only, never a real pairing).

## One-tap pairing

The usual way to give the parent the secret above. Phones that have not paired
open a separate relay socket whose first frame is `{"lobby":"baby"}` or
`{"lobby":"parent"}`. The baby is listed only while its pairing panel is visible.

| From relay | Meaning |
| --- | --- |
| `{"type":"listed","code":"4821"}` | To the baby: its random code, new for each socket |
| `{"type":"nearby","babies":["<32 hex>"]}` | To parents: babies with the same source key, resent on change |
| `{"type":"linked"}` / `{"type":"ended"}` | To both: an introduction started or stopped |
| `gone`, `busy`, `slow-down` | To the parent: the request was not delivered |

The source key is the public IPv4 address or IPv6 /64. A parent sends
`{"ask":"<id or 4-digit code>"}`; an id works only for the same source key, a code
from anywhere. Either side sends `{"cancel":true}`. While linked, binary frames of
at most 512 bytes are forwarded between those two sockets only. They carry JSON:

1. Baby → parent: `{"commit"}`, SHA-256 of a new P-256 public key.
2. Parent → baby: `{"key"}`, its new P-256 public key.
3. Baby → parent: `{"key"}`. The parent rejects a key that does not match `commit`.
4. After **Allow**, baby → parent: `{"secret"}`, the 32-byte pairing secret.

Keys, hashes and ciphertext are unpadded base64url; public keys are 65-byte
uncompressed points. HKDF-SHA-256 takes the ECDH output, with
`<baby key>.<parent key>` as salt, and derives `bambicam/handover` (AES-256-GCM
key) and `bambicam/number` (big-endian 32-bit integer modulo 100, shown as two
digits). The handover key seals one message, with an all-zero IV. Both keys are
new for every request. The parent then joins the ordinary room for that secret.

## Relay transport

Connect to the configured WebSocket endpoint. The first frame is text JSON:
`{"join":"<32 lowercase hex characters>"}`. At most two sockets join a room.
The server responds with `{"type":"joined"}`. When there are two sockets, it
sends `{"type":"peer-joined"}` to both. On departure it sends
`{"type":"peer-left"}` to the remaining peer. These controls are untrusted;
they do not authenticate the other device. When a third socket is refused, current
members receive `{"type":"peer-rejected"}` at most once per ten seconds per room.
This advisory control neither authenticates the rejected peer nor interrupts the
existing media connection. Older clients ignore it. A socket can join only once.
Upgrades require an exact allowed Origin, including non-browser smoke clients.

Subsequent client frames are binary, at most 65,536 bytes. They are forwarded
unchanged, never echoed to the sender or stored for delivery to a later joiner.
Text frames after joining are rejected. Empty rooms are removed immediately
on socket close; dead connections are detected by the relay heartbeat. A socket
alone in its room for ten minutes closes with 1013, allowing the normal reconnect
backoff. Pongs and messages do not extend that deadline; pairing cancels it.

## Encrypted envelope

Each new media connection has a fresh random 16-byte session nonce and a send
counter starting at 1. Rejoining the relay while preserving an established media
connection does not create a new handshake. Byte offsets:

| Offset | Length    | Value                                             |
| ------ | --------- | ------------------------------------------------- |
| 0      | 1         | Version: `1`                                      |
| 1      | 1         | Sender role: `0` baby, `1` parent                 |
| 2      | 16        | Random sender session nonce                       |
| 18     | 4         | Unsigned big-endian send counter                  |
| 22     | 12        | Fresh random AES-GCM IV                           |
| 34     | remainder | Ciphertext followed by 16-byte authentication tag |

The first 22 bytes are AES-GCM additional authenticated data. Encrypt UTF-8
JSON with the derived signaling key, a fresh 96-bit IV for every message, and
a 128-bit tag. Never wrap a counter or reuse a channel object for a new media peer.
Outbound and inbound operations are serialized; WebSocket preserves ordering.

Receivers accept only the opposite role and increasing counters. They pin the
peer session after authenticating its first hello. Invalid authentication,
direction, session, shape, or counter fails the session closed. Packet loss,
reordering, forged relay controls, and replay can deny service; availability
against a malicious relay is not a guarantee.

## Freshness handshake

For a new media connection, both peers send encrypted `{"type":"hello"}` when
the relay reports a peer.
Each replies with encrypted `{"type":"ready","echo":"<peer session nonce>"}`;
the echoed nonce is unpadded base64url. A ready message is accepted only after
hello, with the pinned peer session and the receiver's own fresh nonce echoed.
No SDP/ICE is accepted before ready. A recorded hello can elicit a response,
but a recorded ready will not echo a new session's nonce, so it cannot authorize
an old SDP offer. The role byte prevents reflecting a device's own messages.

After ready, the baby sends `{"type":"offer","sdp":"..."}` and the parent
replies with `{"type":"answer","sdp":"..."}`. Both send ICE as
`{"type":"ice","candidate":<RTCIceCandidate.toJSON()>}`. Received candidates
are queued until the remote description has been applied. There is a single
offer/answer exchange per peer connection. Reconnection creates a fresh peer
connection and secure channel on both sides when the media connection fails.
Media uses WebRTC's DTLS-SRTP encryption; the encrypted,
authenticated SDP binds its fingerprints to the shared pairing secret.

## Peer control and media modes

Both clients create an ordered, reliable negotiated data channel named
`bambicam-control`, ID 0. It uses WebRTC's SCTP over DTLS; its certificate
fingerprint is authenticated by the same offer/answer exchange as media.
Audio, video and the data channel share a bundled transport. This channel never
passes through the signaling relay.

UTF-8 JSON messages (at most 128 characters accepted by the receiver):

- Baby → parent: `{"type":"mode","mode":"video"}`, with `mode` also accepting
  `reduced` or `audio`. Sent on channel open and after a successful track change.
  The parent does not accept mode messages from the signaling relay.
- Either peer → peer: `{"type":"stop"}` before explicit closure, best effort.
  Channel closure also causes the remote client to discard that media session.

The baby reserves send-only audio and video transceivers in its initial offer,
including for audio-only starts. Track replacement can therefore enable/disable
video without a new signaling exchange. The microphone stays attached during
manual video changes. Audio only replaces the video sender's track with `null`
and stops camera capture. Reduced video constrains capture to at most 640 × 360
at 10 fps. The parent suppresses the frozen-frame warning only for an explicit
audio-only mode received from its authenticated media peer.

The v1 pairing URL/encrypted envelope and relay format are unchanged. Reload
both devices for these features: older clients lack the peer control channel,
still tear down media on signaling loss and cannot display mode changes reliably.
Mixed-version outage resilience is not guaranteed.

## Lifecycle and limits

The baby rotates an unused secret after ten minutes, or on **New pairing code**.
After a successful media connection, automatic rotation is disabled for that
secret, including during outages. **Allow** also disables it and saves the secret
on the baby. Rotation deletes that saved copy and closes the old peer and socket
before joining the new room.

Relay loss retries with exponential backoff (1–15 seconds, plus up to 500 ms of
jitter). A full room retries too, allowing the server heartbeat to clear a stale
socket. Relay loss and untrusted `peer-left` controls do not close an established
media connection. The UI keeps the live state while noting that connection setup
is unavailable. Socket reconnection does not replace the existing peer or its
callbacks. Once established, incoming relay binary packets are ignored rather
than allowing a new arrival or replay to replace the authenticated peer.

Before media is established, a socket loss/peer departure discards the incomplete
handshake. A disconnected media path gets eight seconds to recover; failed ICE,
peer control-channel closure or a 25-second handshake timeout discards the media
peer and reconnects signaling. The next media session uses fresh challenges.
Explicit Stop and code rotation always close media, even without signaling.
Async work from closed peers/sockets is ignored. Initial authentication/protocol
errors fail closed. A relay can still prevent setup and recovery; preserving an
existing direct path does not guarantee availability against a malicious relay.

One-tap pairing, or **Remember this baby unit** after a QR scan, stores
`{version:1, secret, relay, stun, last}` under `bambicam.remembered.v1` in the
parent's localStorage. The baby stores the same fields plus `mode` under
`bambicam.baby.v1`. Loading validates the entry and starts the most recently used
role automatically, including baby capture in its saved mode. Forget removes that key and
stops the current parent. The app registers no service worker and keeps no offline
app cache. Legacy-worker cleanup removes only this app scope's worker and shell
caches, preserving remembered pairings. Stop cancels retries and
closes the remote tracks; stopping baby capture also stops the local tracks.

Knowing a room ID lets an attacker occupy a slot or deny service. Knowing the
QR secret lets a device authenticate as a peer. A two-socket cap is a limit,
not proof that a joining device is the intended parent. The web host, browser,
operating system, and physical devices are trusted. STUN is off by
default. When turned on, its operator sees IP addresses and discovery traffic but
no media. TURN is not used.
