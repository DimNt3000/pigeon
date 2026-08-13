const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_NAME_LENGTH = 24;
const MAX_MESSAGE_LENGTH = 500;
const HISTORY_SIZE = 50;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const users = new Map(); // socket.id -> username
const history = []; // last HISTORY_SIZE chat messages, in memory only

function clean(value, maxLength) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function userList() {
  return [...users.values()];
}

io.on('connection', (socket) => {
  socket.on('join', (name, ack) => {
    const username = clean(name, MAX_NAME_LENGTH);
    if (!username) {
      if (typeof ack === 'function') ack({ error: 'A name is required to join.' });
      return;
    }

    const isRejoin = users.has(socket.id);
    users.set(socket.id, username);

    if (typeof ack === 'function') ack({ username, history });
    if (!isRejoin) {
      socket.broadcast.emit('system', { text: `${username} joined the chat`, time: Date.now() });
    }
    io.emit('users', userList());
  });

  socket.on('chat message', (text) => {
    const username = users.get(socket.id);
    const body = clean(text, MAX_MESSAGE_LENGTH);
    if (!username || !body) return;

    const message = { user: username, text: body, time: Date.now() };
    history.push(message);
    if (history.length > HISTORY_SIZE) history.shift();
    io.emit('chat message', message);
  });

  socket.on('typing', (isTyping) => {
    const username = users.get(socket.id);
    if (!username) return;
    socket.broadcast.emit('typing', { user: username, isTyping: Boolean(isTyping) });
  });

  socket.on('disconnect', () => {
    const username = users.get(socket.id);
    if (!username) return;
    users.delete(socket.id);
    socket.broadcast.emit('typing', { user: username, isTyping: false });
    socket.broadcast.emit('system', { text: `${username} left the chat`, time: Date.now() });
    io.emit('users', userList());
  });
});

server.listen(PORT, () => {
  console.log(`Pigeon chat server running at http://localhost:${PORT}`);
});
