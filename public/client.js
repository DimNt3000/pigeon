/* global io */
const socket = io();

const joinScreen = document.getElementById('join-screen');
const joinForm = document.getElementById('join-form');
const usernameInput = document.getElementById('username-input');
const roomInput = document.getElementById('room-input');
const roomChips = document.getElementById('room-chips');
const joinError = document.getElementById('join-error');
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

let username = null;
let room = null;
let latestRooms = [];
const typingUsers = new Set();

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

function renderMessage(message) {
  const item = document.createElement('li');
  item.className = 'message';
  if (message.user === username) item.classList.add('own');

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

function renderUsers(names) {
  userListEl.replaceChildren();
  for (const name of names) {
    const item = document.createElement('li');
    item.textContent = name;
    if (name === username) item.classList.add('self');
    userListEl.appendChild(item);
  }
  presenceText.textContent = `${names.length} online`;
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
    } else {
      button.addEventListener('click', () => join(username, name));
    }
    item.appendChild(button);
    roomListEl.appendChild(item);
  }
}

function renderTyping() {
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

  if (reveal) messageInput.focus();
}

function join(name, roomName) {
  if (!name) return;
  stopTyping();
  socket.emit('join', { name, room: roomName }, (response) => {
    if (response.error) {
      joinError.textContent = response.error;
      joinError.hidden = false;
      return;
    }
    applyJoin(response, { reveal: true });
  });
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
  socket.emit('chat message', text);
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

socket.on('typing', ({ user, isTyping: active }) => {
  if (user === username) return;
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
    socket.emit('join', { name: username, room }, (response) => {
      if (!response.error) applyJoin(response, { reveal: false });
    });
  } else {
    presenceText.textContent = 'Connected';
  }
});

socket.on('disconnect', () => {
  statusDot.dataset.state = 'offline';
  presenceText.textContent = 'Reconnecting';
  typingUsers.clear();
  renderTyping();
});
