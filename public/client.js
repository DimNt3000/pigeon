/* global io */
const socket = io();

const joinScreen = document.getElementById('join-screen');
const joinForm = document.getElementById('join-form');
const usernameInput = document.getElementById('username-input');
const roomInput = document.getElementById('room-input');
const roomChips = document.getElementById('room-chips');
const joinError = document.getElementById('join-error');
const joinSubmit = document.getElementById('join-submit');
const backButton = document.getElementById('back-button');
const chatScreen = document.getElementById('chat-screen');
const roomLabel = document.getElementById('room-label');
const switchButton = document.getElementById('switch-button');
const messagesList = document.getElementById('messages');
const messageForm = document.getElementById('message-form');
const messageInput = document.getElementById('message-input');
const roomListEl = document.getElementById('room-list');
const userListEl = document.getElementById('user-list');
const presenceText = document.getElementById('presence-text');
const statusDot = document.getElementById('status-dot');
const typingLine = document.getElementById('typing-line');

// Identifies this tab for as long as it is open, nothing more. It is what tells
// two people who picked the same display name apart, and what lets a reconnect
// be recognised as the same person. Nothing is stored on the device.
const myId = crypto.randomUUID
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

let username = null;
let room = null;
let latestRooms = [];
const typingUsers = new Set();

// Messages typed while the connection is down. Socket.IO would happily buffer
// them, but it flushes that buffer before we get a chance to rejoin, so the
// server would receive them from a socket it has no record of and drop them
// without a word. We hold them here instead and send them once we are back in
// the room. Switching rooms needs an acknowledgement, which cannot arrive while
// offline, so everything queued here belongs to the room we are still in.
const outbox = [];
const MAX_OUTBOX = 50;
const JOIN_TIMEOUT_MS = 5000;
let joinedHere = false;
let joining = false;

const TYPING_IDLE_MS = 1500;
let typingTimer = null;
let isTyping = false;

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isNearBottom() {
  return messagesList.scrollHeight - messagesList.scrollTop - messagesList.clientHeight < 120;
}

function scrollToBottom() {
  messagesList.scrollTop = messagesList.scrollHeight;
}

function appendItem(item) {
  const stick = isNearBottom();
  messagesList.appendChild(item);
  if (stick) scrollToBottom();
}

// Live messages carry the author's id, so a same-named stranger is never
// mistaken for you. Messages stored before ids existed have none, and fall back
// to matching by name.
function isOwn(message) {
  return message.clientId ? message.clientId === myId : message.user === username;
}

function renderMessage(message) {
  const item = document.createElement('li');
  item.className = 'message';
  if (isOwn(message)) item.classList.add('own');

  const meta = document.createElement('p');
  meta.className = 'meta';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = message.user;
  const time = document.createElement('time');
  time.dateTime = new Date(message.time).toISOString();
  time.textContent = formatTime(message.time);
  meta.append(name, time);

  const text = document.createElement('p');
  text.className = 'text';
  text.textContent = message.text;

  item.append(meta, text);
  appendItem(item);
}

function renderSystem(event) {
  const item = document.createElement('li');
  item.className = 'system';
  item.textContent = `${event.text} at ${formatTime(event.time)}`;
  appendItem(item);
}

// One entry per person, so two people sharing a name both appear, and only the
// one that is actually you is marked as such.
function renderUsers(people) {
  userListEl.replaceChildren();
  for (const { id, name } of people) {
    const item = document.createElement('li');
    item.textContent = name;
    if (id === myId) item.classList.add('self');
    userListEl.appendChild(item);
  }
  presenceText.textContent = `${people.length} online`;
}

function renderRooms() {
  // Chips on the join screen: click to fill the room field.
  roomChips.replaceChildren();
  for (const { name, count } of latestRooms) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'room-chip';
    chip.textContent = count > 0 ? `#${name} (${count})` : `#${name}`;
    chip.addEventListener('click', () => {
      roomInput.value = name;
      usernameInput.value.trim() ? joinForm.requestSubmit() : usernameInput.focus();
    });
    roomChips.appendChild(chip);
  }

  // Sidebar list: click to switch directly.
  roomListEl.replaceChildren();
  for (const { name, count } of latestRooms) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'room-button';
    button.textContent = count > 0 ? `#${name} (${count})` : `#${name}`;
    if (name === room) {
      button.classList.add('current');
      button.disabled = true;
      button.setAttribute('aria-current', 'true');
    } else if (!socket.connected) {
      // Switching needs an answer from the server, so offer nothing that would
      // quietly do nothing when pressed.
      button.disabled = true;
      button.title = 'Not connected';
    } else {
      button.addEventListener('click', () => join(username, name));
    }
    item.appendChild(button);
    roomListEl.appendChild(item);
  }
}

function renderTyping() {
  // Queued messages matter more than who is typing, and nobody can be typing at
  // us while we are offline anyway.
  if (outbox.length) {
    typingLine.dataset.state = 'pending';
    typingLine.textContent = outbox.length === 1
      ? 'Waiting to send 1 message'
      : `Waiting to send ${outbox.length} messages`;
    return;
  }
  delete typingLine.dataset.state;

  const names = [...typingUsers];
  if (names.length === 0) {
    typingLine.textContent = '';
  } else if (names.length === 1) {
    typingLine.textContent = `${names[0]} is typing`;
  } else if (names.length === 2) {
    typingLine.textContent = `${names[0]} and ${names[1]} are typing`;
  } else {
    typingLine.textContent = 'Several people are typing';
  }
}

// Only true once the server has confirmed us into a room on this connection.
// Between the socket connecting and the rejoin being acknowledged the server
// has no record of us yet, so that window counts as offline too.
function canSend() {
  return socket.connected && joinedHere;
}

function sendOrQueue(text) {
  if (canSend()) {
    socket.emit('chat message', text);
    return true;
  }
  if (outbox.length < MAX_OUTBOX) outbox.push(text);
  renderTyping();
  return false;
}

function flushOutbox() {
  while (outbox.length && canSend()) socket.emit('chat message', outbox.shift());
  renderTyping();
}

function stopTyping() {
  clearTimeout(typingTimer);
  typingTimer = null;
  if (isTyping) {
    isTyping = false;
    socket.emit('typing', false);
  }
}

function applyJoin(response, { reveal }) {
  username = response.username;
  room = response.room;
  joinedHere = true;
  roomLabel.textContent = `#${room}`;
  typingUsers.clear();
  renderTyping();
  // Swap screens before rendering. A hidden list has no layout, so scrolling it
  // would do nothing and the view would open on the oldest message instead of
  // the newest. Both happen in one task, so there is no flash of an empty chat.
  if (reveal) {
    joinScreen.hidden = true;
    chatScreen.hidden = false;
  }

  messagesList.replaceChildren();
  for (const message of response.history) renderMessage(message);
  scrollToBottom();
  renderRooms();
  flushOutbox();

  if (reveal) messageInput.focus();
}

function setJoining(active) {
  joining = active;
  joinSubmit.disabled = active;
  joinSubmit.textContent = active ? 'Joining' : 'Join the chat';
}

function showJoinError(text) {
  joinError.textContent = text;
  joinError.hidden = false;
}

function join(name, roomName) {
  if (!name || joining) return;
  stopTyping();
  joinError.hidden = true;
  setJoining(true);
  // With a timeout the callback always runs, so a server that is stopped or
  // unreachable produces an answer instead of a button that does nothing.
  socket.timeout(JOIN_TIMEOUT_MS).emit(
    'join',
    { clientId: myId, name, room: roomName },
    (err, response) => {
      setJoining(false);
      if (err) {
        showJoinError(socket.connected
          ? 'The server did not answer. Try again.'
          : 'Cannot reach the server. Check that it is running, then try again.');
        return;
      }
      if (response.error) {
        showJoinError(response.error);
        return;
      }
      applyJoin(response, { reveal: true });
    }
  );
}

joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = usernameInput.value.trim();
  if (!name) return;
  join(name, roomInput.value);
});

backButton.addEventListener('click', () => {
  joinScreen.hidden = true;
  chatScreen.hidden = false;
  messageInput.focus();
});

switchButton.addEventListener('click', () => {
  usernameInput.value = username;
  roomInput.value = room;
  joinError.hidden = true;
  backButton.hidden = false;
  chatScreen.hidden = true;
  joinScreen.hidden = false;
  roomInput.focus();
});

messageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;
  sendOrQueue(text);
  stopTyping();
  messageInput.value = '';
  messageInput.focus();
});

messageInput.addEventListener('input', () => {
  if (messageInput.value === '') {
    stopTyping();
    return;
  }
  if (!isTyping) {
    isTyping = true;
    socket.emit('typing', true);
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(stopTyping, TYPING_IDLE_MS);
});

socket.on('chat message', (message) => {
  typingUsers.delete(message.user);
  renderTyping();
  renderMessage(message);
});

socket.on('system', renderSystem);

socket.on('users', renderUsers);

socket.on('rooms', (rooms) => {
  latestRooms = rooms;
  renderRooms();
});

socket.on('typing', ({ clientId, user, isTyping: active }) => {
  if (clientId === myId) return;
  if (active) {
    typingUsers.add(user);
  } else {
    typingUsers.delete(user);
  }
  renderTyping();
});

socket.on('connect', () => {
  statusDot.removeAttribute('data-state');
  if (username) {
    // Rejoin after a reconnect; the ack replays history so missed messages appear.
    socket.emit('join', { clientId: myId, name: username, room }, (response) => {
      if (!response.error) applyJoin(response, { reveal: false });
    });
  } else {
    presenceText.textContent = 'Connected';
  }
});

socket.on('disconnect', () => {
  statusDot.dataset.state = 'offline';
  presenceText.textContent = 'Reconnecting';
  // The next connection gets a new socket id, so the server will not know us
  // again until the rejoin is acknowledged.
  joinedHere = false;
  typingUsers.clear();
  renderTyping();
  renderRooms(); // the room buttons cannot work until we are back
});
