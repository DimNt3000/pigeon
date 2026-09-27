# Pigeon

A small real-time chat application built with Node.js, Express and Socket.IO.
Multiple people can join a room with a name, send and receive messages
instantly, switch between rooms, see who is online, and see who is typing.
Messages persist in SQLite, so history survives server restarts.

![Pigeon in a desktop browser, with the room list and the people online on the left and a conversation with a typing indicator on the right](docs/screenshot-desktop.png)

There is also a React Native app for phones,
[pigeon-mobile](https://github.com/DimNt3000/pigeon-mobile), which connects to
this same server.

## Features

- Real-time messaging over WebSockets (with automatic fallback) via Socket.IO
- Join with a display name, no account needed
- Rooms: general, random and dev exist by default, any other name creates one
- Message history stored in SQLite (last 50 per room replayed on join)
- Online user list and live presence counter, scoped to the current room
- Typing indicator with a 1.5 second idle timeout
- Join and leave notifications
- Automatic reconnect that replays the room history, so missed messages appear
- Messages typed while the connection is down are held and sent on reconnect,
  with a count shown above the composer, rather than being lost
- Server-side input validation (trimming, length limits, room name sanitizing)
- XSS-safe rendering: all user content is inserted with `textContent`, never `innerHTML`

## Tech stack

- Node.js (message storage uses the built-in `node:sqlite` module, no native deps)
- Express (serves the static client)
- Socket.IO 4 (server and client, the client script is served by our own server, no CDN)
- Vanilla JavaScript, HTML and CSS on the front end, no build step

## Getting started

Requires Node.js 24 or newer, which ships the built-in `node:sqlite` module
this server uses for storage.

```
git clone https://github.com/DimNt3000/pigeon.git
cd pigeon
npm install
npm start
```

Then open http://localhost:3000 in two browser tabs, join with two different
names, and chat with yourself. Set the `PORT` environment variable to use a
different port.

## How it works

Identity is a `clientId` the client generates per browser tab or app session and
sends with every join. It is not stored anywhere, on the device or on the server
beyond the session, and it is not a login: it exists so that two people who pick
the same display name stay separate people, and so that a reconnect is
recognised as the same person rather than a departure and an arrival. Display
names are labels only, and are not unique.

Presence lives in memory (a `Map` of connected sockets to `{clientId, name, room}`),
messages live in `chat.db`, a SQLite database created next to `server.js` on
first run. Each Socket.IO room maps to a chat room; joins, messages, typing
and user lists are scoped to it. The room list shown to clients is the union
of the default rooms, the rooms that currently have people in them, and any
room with a message in the last 30 days, so a conversation from yesterday can
be found again after everyone has left. Older rooms drop off the list but keep
their history; typing the name brings it back.

Retention: nothing expires automatically. Delete `chat.db` while the server
is stopped to wipe all history.

The database runs in WAL mode, so you will also see `chat.db-wal` and
`chat.db-shm` next to it. That is normal, and all three are gitignored.

Failures are contained rather than fatal. An exception inside a socket handler
is caught and logged instead of ending the process, and if the database is
busy or unavailable the chat keeps running: joining still works without the
replay, and messages are still delivered live, they just are not stored. Watch
the server output for `Could not store message` if history ever looks short.

### Socket events

| Event          | Direction        | Payload                                  |
| -------------- | ---------------- | ---------------------------------------- |
| `join`         | client to server | `{clientId, name, room}`, ack returns `{clientId, username, room, history}` or `{error}`. Also used to switch rooms and to rejoin after a reconnect |
| `chat message` | client to server | message text                             |
| `chat message` | server to room   | `{clientId, user, text, time}`           |
| `typing`       | client to server | `true` or `false`                        |
| `typing`       | server to room   | `{clientId, user, isTyping}`             |
| `system`       | server to room   | `{text, time}` join and leave notices    |
| `users`        | server to room   | array of `{id, name}` in that room       |
| `rooms`        | server to all    | array of `{name, count}`                 |

## Project structure

```
server.js          Express + Socket.IO server, all chat logic
chat.db            SQLite message store, created on first run (gitignored)
public/
  index.html       Join screen and chat layout
  client.js        Socket.IO client, rendering, typing logic
  style.css        Mobile-first styles
  favicon.svg      App icon
docs/              Screenshots for this README
```

## Ideas for next steps

- Private messages between users
- Unread message count in the tab title
- Rate limiting per socket
- Automatic pruning of old messages per room

## License

MIT
