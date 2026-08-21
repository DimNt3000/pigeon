const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const MAX_NAME_LENGTH = 24;
const MAX_ROOM_LENGTH = 20;
const MAX_MESSAGE_LENGTH = 500;
const HISTORY_SIZE = 50;
const DB_BUSY_TIMEOUT_MS = 5000;
const DEFAULT_ROOMS = ['general', 'random', 'dev'];

// Messages persist in SQLite so history survives restarts. Delete chat.db to wipe it.
// The timeout makes SQLite wait for a busy database instead of giving up at once,
// and WAL lets readers work while someone else writes, so an open DB browser or a
// second instance no longer stops the chat.
const db = new DatabaseSync(path.join(__dirname, 'chat.db'), { timeout: DB_BUSY_TIMEOUT_MS });
db.exec('PRAGMA journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL,
    user TEXT NOT NULL,
    text TEXT NOT NULL,
    time INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room, id);
`);
const insertMessage = db.prepare('INSERT INTO messages (room, user, text, time) VALUES (?, ?, ?, ?)');
const selectHistory = db.prepare('SELECT user, text, time FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?');

const app = express();
const server = http.createServer(app);
// Tight heartbeat so dead connections (network drops, abrupt closes) leave
// the presence map within ~15s instead of the 45s defaults.
const io = new Server(server, { pingInterval: 10000, pingTimeout: 5000 });

app.use(express.static(path.join(__dirname, 'public')));

const users = new Map(); // socket.id -> { name, room }

// Socket.IO does not catch exceptions thrown inside an event handler: one would
// reach the process as an uncaught exception and take the server down for
// everyone. Every handler goes through here, and a client waiting on an
// acknowledgement gets an answer instead of hanging.
function safely(handler) {
  return (...args) => {
    try {
      handler(...args);
    } catch (error) {
      console.error('Handler failed:', error);
      const ack = args[args.length - 1];
      if (typeof ack === 'function') ack({ error: 'Something went wrong on the server.' });
    }
  };
}

// Strings only. Converting instead would let a payload such as { toString: 1 }
// throw during conversion, which is exactly the kind of throw that used to be
// fatal. Anything else is treated as absent.
function clean(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

// Room names become slugs: lowercased, letters and digits kept (Greek
// included), everything else collapsed to hyphens. Empty results fall back
// to the first default room.
function cleanRoom(value) {
  const room = (typeof value === 'string' ? value : '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .slice(0, MAX_ROOM_LENGTH)
    .replace(/^-+|-+$/g, '');
  return room || DEFAULT_ROOMS[0];
}

// A database that is unavailable degrades the chat, it does not stop it: joining
// still works, only without the replay.
function historyFor(room) {
  try {
    return selectHistory.all(room, HISTORY_SIZE).reverse();
  } catch (error) {
    console.error(`Could not read history for #${room}:`, error.message);
    return [];
  }
}

// Storing is best effort too. The message still reaches everyone who is online;
// only the replay for later joiners loses it.
function persist(room, message) {
  try {
    insertMessage.run(room, message.user, message.text, message.time);
  } catch (error) {
    console.error('Could not store message:', error.message);
  }
}

// Presence is by distinct name, not by socket: the same person may briefly
// hold two connections (reconnects) and must not show up twice or produce
// stray join and leave notices.
function usersIn(room) {
  const names = new Set();
  for (const user of users.values()) {
    if (user.room === room) names.add(user.name);
  }
  return [...names];
}

function isPresent(room, name) {
  return usersIn(room).includes(name);
}

function roomList() {
  const occupants = new Map(DEFAULT_ROOMS.map((room) => [room, new Set()]));
  for (const { room, name } of users.values()) {
    if (!occupants.has(room)) occupants.set(room, new Set());
    occupants.get(room).add(name);
  }
  const rank = (name) => {
    const index = DEFAULT_ROOMS.indexOf(name);
    return index === -1 ? DEFAULT_ROOMS.length : index;
  };
  return [...occupants.entries()]
    .map(([name, names]) => ({ name, count: names.size }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

function emitUsers(room) {
  io.to(room).emit('users', usersIn(room));
}

function emitRooms() {
  io.emit('rooms', roomList());
}

io.on('connection', (socket) => {
  socket.emit('rooms', roomList());

  // First join and room switches share this handler: the client always sends
  // { name, room } and gets the canonical identity plus room history back.
  socket.on('join', safely((payload, ack) => {
    const username = clean(payload?.name, MAX_NAME_LENGTH);
    const room = cleanRoom(payload?.room);
    if (!username) {
      if (typeof ack === 'function') ack({ error: 'A name is required to join.' });
      return;
    }

    const previous = users.get(socket.id);
    if (previous && previous.name === username && previous.room === room) {
      // Reconnect with unchanged identity: replay history, no notifications.
      if (typeof ack === 'function') ack({ username, room, history: historyFor(room) });
      return;
    }

    const wasPresent = isPresent(room, username);

    if (previous) {
      socket.leave(previous.room);
      socket.to(previous.room).emit('typing', { user: previous.name, isTyping: false });
    }

    users.set(socket.id, { name: username, room });
    socket.join(room);

    if (previous && !isPresent(previous.room, previous.name)) {
      socket.to(previous.room).emit('system', { text: `${previous.name} left the chat`, time: Date.now() });
    }

    if (typeof ack === 'function') ack({ username, room, history: historyFor(room) });
    if (!wasPresent) {
      socket.to(room).emit('system', { text: `${username} joined the chat`, time: Date.now() });
    }

    if (previous) emitUsers(previous.room);
    emitUsers(room);
    emitRooms();
  }));

  socket.on('chat message', safely((text) => {
    const user = users.get(socket.id);
    const body = clean(text, MAX_MESSAGE_LENGTH);
    if (!user || !body) return;

    const message = { user: user.name, text: body, time: Date.now() };
    persist(user.room, message);
    io.to(user.room).emit('chat message', message);
  }));

  socket.on('typing', safely((isTyping) => {
    const user = users.get(socket.id);
    if (!user) return;
    socket.to(user.room).emit('typing', { user: user.name, isTyping: Boolean(isTyping) });
  }));

  socket.on('disconnect', safely(() => {
    const user = users.get(socket.id);
    if (!user) return;
    users.delete(socket.id);
    io.to(user.room).emit('typing', { user: user.name, isTyping: false });
    if (!isPresent(user.room, user.name)) {
      io.to(user.room).emit('system', { text: `${user.name} left the chat`, time: Date.now() });
    }
    emitUsers(user.room);
    emitRooms();
  }));
});

// Last resort. The handler wrapper above should keep exceptions from reaching
// this far, but a chat server should not vanish because of one unforeseen throw.
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception, staying up:', error);
});

server.listen(PORT, () => {
  console.log(`Pigeon chat server running at http://localhost:${PORT}`);
});
