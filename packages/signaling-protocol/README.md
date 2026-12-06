# @meet-sync/signaling-protocol

The messages exchanged between the web app and the signaling server, as [Zod](https://zod.dev) schemas
and TypeScript types, shared so both sides cannot drift apart. This file is the reference for the
WebSocket protocol; the REST endpoints are described in `apps/api/openapi.yaml`.

The package is compiled (`npm run build -w @meet-sync/signaling-protocol`). The root scripts that need it
(`test`, `typecheck`, `dev:api`, `dev:web`) build it first.

## What signaling is for

Audio and video travel directly between browsers (WebRTC) and never through the server. Before two
browsers can connect they must exchange small control messages: who is in the call, and the session
descriptions and network candidates needed to set up each connection. The server relays those messages
and decides who may take part; it never sees media.

## Joining a call

1. `POST /api/v1/ws-tickets` with `{ "meetingId": "<uuid>" }` and the access token. The server applies the
   join rule (host or invitee of a scheduled meeting, from 15 minutes before the start until the end) and
   answers `201 { "ticket": "...", "expiresInSeconds": 30 }`. A ticket works once.
2. `GET /api/v1/ice-servers` returns the `iceServers` for `RTCPeerConnection` (STUN, and TURN with
   credentials valid for one hour when a TURN server is configured).
3. Open `wss://<api host>/api/v1/ws?ticket=<ticket>`. Browsers cannot send an `Authorization` header on a
   WebSocket, which is why the short-lived ticket exists. The `Origin` must be one of the web app's origins.
4. Send `join`. The server checks access again (30 seconds may have passed) and answers `joined`.
5. The participant who just joined creates an offer for each person already in the room (the
   `peers` of `joined`) and sends it with `offer`. Existing participants only answer, so two offers never collide.

## Messages

All messages are JSON text. Every object is strict: an unknown field makes a message invalid.

### Client to server

| `type`          | Fields                                       | Meaning                                                       |
| --------------- | -------------------------------------------- | ------------------------------------------------------------- |
| `join`          | `media`: `"audio"` or `"video"`              | Enter the room. An audio meeting cannot be joined with video. |
| `leave`         |                                              | Leave and close the connection.                               |
| `offer`         | `to` (peer id), `sdp`                        | Relayed to the peer `to`.                                     |
| `answer`        | `to`, `sdp`                                  | Relayed to the peer `to`.                                     |
| `ice-candidate` | `to`, `candidate` (an `RTCIceCandidateInit`) | Relayed to the peer `to`.                                     |
| `media-state`   | `audioEnabled`, `videoEnabled`               | Mute and camera state, shown to the other participants.       |
| `set-block`     | `peerId`, `blocked`                          | Block or unblock the person behind a peer of the room.        |

### Server to client

| `type`             | Fields                                   | Meaning                                                        |
| ------------------ | ---------------------------------------- | -------------------------------------------------------------- |
| `joined`           | `selfId`, `peers`                        | Answer to `join`: your peer id and who is already in the room. |
| `peer-joined`      | `peer`                                   | Someone joined. They will send you an offer.                   |
| `peer-left`        | `peerId`                                 | Someone left or lost their connection.                         |
| `peer-media-state` | `peerId`, `audioEnabled`, `videoEnabled` | Someone muted or turned their camera on or off.                |
| `peer-block-state` | `peerId`, `blockedByYou`                 | You blocked or unblocked someone in the room (only to you).    |
| `offer`, `answer`  | `from`, `sdp`                            | Relayed from another participant.                              |
| `ice-candidate`    | `from`, `candidate`                      | Relayed from another participant.                              |
| `bye`              | `reason`                                 | The server is about to close the connection (see below).       |
| `error`            | `code`                                   | A message was refused (see below).                             |

A **peer** is a connection, identified by an id the server generates (`selfId`). A peer has `id`,
`displayName`, `media`, `audioEnabled` and `videoEnabled`, and `blockedByYou: true` only in the copy sent to
someone who blocked that person. User ids and email addresses are never sent.

**Blocking (ADR-008).** `set-block` names a peer of the caller's own room; the server finds the user behind
it (so clients still never learn user ids), saves or removes the block, and answers `peer-block-state` to every
connection of the caller. A peer outside the room, or the caller's own peer, gets `unknown_peer`. Blocks made
on the website reach an open call the same way. Nobody is ever told that they were blocked: `blockedByYou`
and `peer-block-state` go only to the person who blocked. A blocked person's chat is hidden by the blocker's
browser; their audio and video are not affected.

The sender of a relayed message (`from`) is always set by the server. A client that sends a `from` field,
or anything else the schema does not allow, is disconnected.

### Errors

| `code`            | Meaning                                                                     | Connection    |
| ----------------- | --------------------------------------------------------------------------- | ------------- |
| `invalid_message` | Not valid JSON, not a text message, or does not match the schema.           | closed (1008) |
| `rate_limited`    | Too many messages.                                                          | closed (1008) |
| `not_joined`      | A message other than `join` before joining.                                 | stays open    |
| `already_joined`  | A second `join`.                                                            | stays open    |
| `invalid_media`   | `join` with video in an audio meeting. Join again with audio.               | stays open    |
| `unknown_peer`    | `to` is not in your room (or is yourself).                                  | stays open    |
| `room_full`       | The room is at its limit (default 10 for audio, 4 for video).               | closed (4005) |
| `not_allowed`     | You may not join now: the meeting is over or cancelled, or you lost access. | closed (4004) |
| `server_error`    | Something failed on the server.                                             | closed (1011) |

### Why the server ends a connection (`bye`)

`replaced` (the same user joined again from another tab or after reconnecting; a user has one place per
meeting), `removed` (the host removed you, or you left the meeting through the API), `meeting_cancelled`,
`server_shutdown`.

### Close codes

`1000` normal, `1001` server shutting down, `1008` policy violation, `1009` message too big (limit 64 KiB),
`1011` server error, and for this application `4001` replaced, `4002` removed, `4003` meeting cancelled,
`4004` not allowed, `4005` room full. They are exported as `CLOSE_CODES`.

## Limits and behavior

- Messages larger than 64 KiB close the connection. Compression is off.
- Each connection may send a burst of about 400 messages and then about 200 per second. Setting up
  connections to nine peers sends dozens of candidates at once, which fits within that.
- A connection must send `join` within 10 seconds, and must answer the server's pings (every 30 seconds).
- Reconnecting is a new ticket and a new `join`; the older connection of the same user is replaced.
- Joining is refused after the meeting's end time, but people already in the call are not cut off.

## Chat in a call (not through the server)

Chat does not use this WebSocket. Each pair of participants creates a WebRTC data channel on the connection
they already share, so the text is end-to-end encrypted like the media and does not pass through the server (ADR-008).

- Both ends create the channel themselves, with `label: CHAT_CHANNEL_LABEL` (`"chat"`), `id: CHAT_CHANNEL_ID`
  (`0`), `negotiated: true` and `ordered: true`, **before** making the offer or applying the remote offer. With an
  agreed id there is nothing to announce and no race.
- A message is `{ "type": "chat", "text": "..." }` and nothing else. It names no sender: the sender is the peer
  the connection belongs to. `encodeChatMessage(text)` builds one (or returns null for an invalid text) and
  `parseChatMessage(data)` accepts only exactly that shape.
- Text: trimmed, 1 to `CHAT_MAX_LENGTH` (2000) characters, no control characters except the line break
  (`normalizeChatText`). Receivers refuse anything over `CHAT_MAX_RAW_LENGTH` before parsing.
- Rate: `CHAT_RATE` (a burst of 5, then one per second). Senders hold themselves to it and receivers drop the excess.

## Direct-message connection

A second WebSocket, `MESSAGING_PATH` (`/api/v1/ws/messages`), stays open while someone is signed in. Its ticket comes
from `POST /api/v1/message-tickets`. It only helps two browsers connect: no message can carry text.

- **Client sends:** `open {userId}`, `close {conversation}`, and the setup messages `offer`, `answer` and
  `ice-candidate`, each with a `conversation`.
- **Server sends:** `opened {conversation, userId, initiator}` to both people (the initiator makes the offer),
  `unavailable {userId}`, `closed {conversation}`, the setup messages, `requests-changed`, `bye {reason}` and
  `error {code}`.
- `unavailable` never says why: not accepted, blocked, offline, unknown and too many tries all look the same.
- A block closes the conversation, which looks like the other person going away.
- Each user has one connection: the newest replaces the older (`bye: replaced`, code 4001). Every connection ends
  after one hour (`bye: expired`, code 4006) and the client opens a new one.

The messages themselves use a data channel (`DIRECT_CHANNEL_LABEL`, `DIRECT_CHANNEL_ID`): `message {id, text}`, which
the receiver confirms with `received {id}`, and `typing`, which carries no text. `parseDirectMessage` accepts only these.

## Using it

```ts
import {
  parseServerMessage,
  SIGNALING_PATH,
  type ClientMessage,
} from '@meet-sync/signaling-protocol';

socket.send(JSON.stringify({ type: 'join', media: 'video' } satisfies ClientMessage));
socket.onmessage = (event) => {
  const message = parseServerMessage(String(event.data)); // null if it does not follow the protocol
  if (message?.type === 'joined') {
    /* message.selfId, message.peers */
  }
};
```
