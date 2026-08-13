# Pigeon

A small real-time chat application built with Node.js, Express and Socket.IO.
Multiple people can join with a name, send and receive messages instantly, see
who is online, and see who is typing.

## Features

- Real-time messaging over WebSockets (with automatic fallback) via Socket.IO
- Join with a display name, no account needed
- Online user list and live presence counter
- Typing indicator with a 1.5 second idle timeout
- Join and leave notifications
- Last 50 messages kept in memory and replayed to new joiners
- Automatic reconnect with a visible connection status
- Server-side input validation (trimming, length limits)
- XSS-safe rendering: all user content is inserted with `textContent`, never `innerHTML`

## Tech stack

- Node.js
- Express (serves the static client)
- Socket.IO 4 (server and client, the client script is served by our own server, no CDN)
- Vanilla JavaScript, HTML and CSS on the front end, no build step

## Getting started

```
npm install
npm start
```

Then open http://localhost:3000 in two browser tabs, join with two different
names, and chat with yourself. Set the `PORT` environment variable to use a
different port.

## How it works

The server keeps two pieces of state in memory: a `Map` of connected sockets to
usernames, and an array with the last 50 messages. Everything is lost on
restart, by design. There is no database and nothing is written to disk.

### Socket events

| Event          | Direction        | Payload                                  |
| -------------- | ---------------- | ---------------------------------------- |
| `join`         | client to server | `name`, ack returns `{username, history}` or `{error}` |
| `chat message` | client to server | message text                             |
| `chat message` | server to all    | `{user, text, time}`                     |
| `typing`       | client to server | `true` or `false`                        |
| `typing`       | server to others | `{user, isTyping}`                       |
| `system`       | server to others | `{text, time}` join and leave notices    |
| `users`        | server to all    | array of usernames                       |

## Project structure

```
server.js          Express + Socket.IO server, all chat logic
public/
  index.html       Join screen and chat layout
  client.js        Socket.IO client, rendering, typing logic
  style.css        Mobile-first styles
  favicon.svg      App icon
```

## Ideas for next steps

- Multiple rooms or channels
- Persist messages in SQLite or Redis
- Private messages between users
- Unread message count in the tab title
- Rate limiting per socket

## License

MIT
