/* global DOMPurify */

const chatDiv = document.getElementById('chat');
const input = document.getElementById('input');
const typingDiv = document.getElementById('typing');
const sessionsDiv = document.getElementById('sessions');
const authStatus = document.getElementById('auth-status');
const authForm = document.getElementById('auth-form');
const authLogoutBtn = document.getElementById('logout-btn');
const connectionStatus = document.getElementById('connection-status');
const welcomeDiv = document.getElementById('welcome');
const sessionCount = document.getElementById('session-count');
const sessionsEmpty = document.getElementById('sessions-empty');
const activeSessionName = document.getElementById('active-session-name');
const typingLabel = document.getElementById('typing-label');
const historyDialog = document.getElementById('history-dialog');
const historyDetail = document.getElementById('history-detail');
const sidebarScrim = document.getElementById('sidebar-scrim');
const menuToggle = document.getElementById('menu-toggle');
const composerForm = document.getElementById('composer-form');
const conversationScroll = document.getElementById('conversation-scroll');

let ws = null;
let jwtToken = localStorage.getItem('chatbot_jwt') || '';
let authUsername = localStorage.getItem('chatbot_username') || '';
let userId = localStorage.getItem('chatbot_user_id');
if (!userId) {
  userId = 'anon_' + Math.random().toString(36).substring(2, 15) + Date.now();
  localStorage.setItem('chatbot_user_id', userId);
}
let currentSession = localStorage.getItem('chatbot_session') || 'default';
let isSearchMode = false;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 5;
let autoScroll = true;
let pendingMessages = [];
const searchCache = new Map();
const SEARCH_CACHE_TTL = 5 * 60 * 1000;
let currentTheme = localStorage.getItem('chatbot_theme') === 'light' ? 'light' : 'dark';

setTheme(currentTheme);
initApp();

function getHeaders(useJson = true) {
  const headers = { 'X-User-Id': userId };
  if (jwtToken) {
    headers.Authorization = 'Bearer ' + jwtToken;
  }
  if (useJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

// Fetch wrapper: if the server rejects our saved token (e.g. the JWT secret
// changed after a deploy), clear it, fall back to anonymous mode, and retry once.
async function apiFetch(url, options = {}) {
  const hadToken = Boolean(jwtToken);
  const res = await fetch(url, options);
  if (res.status === 401 && hadToken && jwtToken) {
    jwtToken = '';
    authUsername = '';
    localStorage.removeItem('chatbot_jwt');
    localStorage.removeItem('chatbot_username');
    updateAuthUI();
    addMessage('Your session expired. Continuing in anonymous mode — please log in again.', 'ai');
    reconnectWebSocket();
    const headers = { ...(options.headers || {}) };
    delete headers.Authorization;
    return fetch(url, { ...options, headers });
  }
  return res;
}

function initApp() {
  updateAuthUI();
  saveSession();
  updateWelcome();
  initWebSocket();
  loadSessions();
}

function updateAuthUI() {
  if (jwtToken) {
    authStatus.textContent = authUsername || 'Authenticated user';
    authLogoutBtn.style.display = 'inline-flex';
    authForm.style.display = 'none';
    document.querySelector('.account-avatar').textContent = (authUsername || 'U')
      .charAt(0)
      .toUpperCase();
  } else {
    authStatus.textContent = 'Anonymous mode';
    authLogoutBtn.style.display = 'none';
    authForm.style.display = '';
    document.querySelector('.account-avatar').textContent = 'L';
  }
}

function saveSession() {
  localStorage.setItem('chatbot_session', currentSession);
}

function setConnectionStatus(state) {
  if (!connectionStatus) return;
  connectionStatus.className = 'connection-pill ' + state;
  const label = connectionStatus.querySelector('.status-text');
  if (!label) return;

  const labels = {
    connected: 'Online',
    disconnected: 'Offline',
    connecting: 'Connecting...',
  };

  label.textContent = labels[state] || 'Connecting...';
}

function attemptReconnect() {
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    setConnectionStatus('disconnected');
    return;
  }

  reconnectAttempts += 1;
  setConnectionStatus('connecting');
  const delay = Math.min(1000 * reconnectAttempts, 10000);
  window.setTimeout(() => initWebSocket(), delay);
}

async function registerUser() {
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!username || !password) {
    addMessage('Please enter a username and password to register.', 'error');
    return;
  }
  setLoading(true);
  try {
    const res = await apiFetch('/api/auth/register', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Registration failed');
    jwtToken = data.token;
    authUsername = username;
    localStorage.setItem('chatbot_jwt', jwtToken);
    localStorage.setItem('chatbot_username', authUsername);
    updateAuthUI();
    addMessage('Registered successfully. Welcome, ' + username + '!', 'ai');
    reconnectWebSocket();
    loadSessions();
  } catch (e) {
    addMessage('Registration failed: ' + e.message, 'error');
  } finally {
    setLoading(false);
  }
}

async function loginUser() {
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!username || !password) {
    addMessage('Please enter a username and password to log in.', 'error');
    return;
  }
  setLoading(true);
  try {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');
    jwtToken = data.token;
    authUsername = username;
    localStorage.setItem('chatbot_jwt', jwtToken);
    localStorage.setItem('chatbot_username', authUsername);
    updateAuthUI();
    addMessage('Logged in successfully. Welcome back, ' + username + '!', 'ai');
    reconnectWebSocket();
    loadSessions();
  } catch (e) {
    addMessage('Login failed: ' + e.message, 'error');
  } finally {
    setLoading(false);
  }
}

function logoutUser() {
  jwtToken = '';
  authUsername = '';
  localStorage.removeItem('chatbot_jwt');
  localStorage.removeItem('chatbot_username');
  updateAuthUI();
  addMessage('You are now signed out. Anonymous mode is active.', 'ai');
  reconnectWebSocket();
  loadSessions();
}

function reconnectWebSocket() {
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch (e) {
      console.debug('WebSocket close error', e && e.message);
    }
    ws = null;
  }
  initWebSocket();
}

function initWebSocket() {
  if (ws && ws.readyState !== WebSocket.CLOSED) {
    ws.onclose = null;
    ws.close();
  }
  setConnectionStatus('connecting');
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const tokenParam = jwtToken ? '&token=' + encodeURIComponent(jwtToken) : '';
  ws = new WebSocket(
    protocol + '//' + location.host + '?x-user-id=' + encodeURIComponent(userId) + tokenParam
  );

  ws.onmessage = (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      addMessage('Received an invalid response from the server.', 'error');
      return;
    }
    if (data.type === 'chunk') {
      appendToLastMessage(data.content);
    } else if (data.type === 'done') {
      typingDiv.style.display = 'none';
      finishLastMessage();
      playSound();
      if (pendingMessages.length > 0) pendingMessages.shift();
      retryPendingMessages();
    } else if (data.type === 'error') {
      typingDiv.style.display = 'none';
      addMessage('Error: ' + data.content, 'error');
      if (pendingMessages.length > 0) pendingMessages.shift();
      retryPendingMessages();
    }
  };

  ws.onopen = () => {
    setConnectionStatus('connected');
    reconnectAttempts = 0;
    loadSessions();
    retryPendingMessages();
  };

  ws.onclose = () => {
    setConnectionStatus('disconnected');
    attemptReconnect();
  };

  ws.onerror = () => {
    setConnectionStatus('disconnected');
  };
}

function retryPendingMessages() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (pendingMessages.length === 0) return;
  ws.send(JSON.stringify({ msg: pendingMessages[0], sessionId: currentSession }));
}

function doSend() {
  const msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  input.style.height = 'auto';

  if (isSearchMode) {
    addMessage(msg, 'user');
    searchWeb(msg);
    return;
  }

  addMessage(msg, 'user');
  typingDiv.style.display = 'flex';
  pendingMessages.push(msg);

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ msg, sessionId: currentSession }));
  } else {
    addMessage('Message queued: will send when connection is restored.', 'ai');
  }
}

const debouncedSend = debounce(doSend, 200);

function send() {
  debouncedSend();
}

function toggleSearch() {
  isSearchMode = !isSearchMode;
  const btn = document.getElementById('searchBtn');
  btn.classList.toggle('active', isSearchMode);
  btn.setAttribute('aria-pressed', String(isSearchMode));
  input.placeholder = isSearchMode ? 'Search the web...' : 'Ask anything, or start with an idea...';
}

async function searchWeb(query) {
  const cached = searchCache.get(query);
  if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL) {
    addMessage('🔍 ' + cached.result, 'ai');
    return;
  }

  try {
    const res = await apiFetch('/api/search?q=' + encodeURIComponent(query), {
      headers: getHeaders(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Search failed');
    const result = data.result || 'No results found.';
    searchCache.set(query, { result, timestamp: Date.now() });
    addMessage('🔍 ' + result, 'ai');
  } catch (e) {
    addMessage('Search error: ' + e.message, 'error');
  }
}

async function loadSessions() {
  try {
    const res = await apiFetch('/api/sessions', { headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load sessions');

    renderSessions(data.sessions || [], data.active);
    if (data.active) {
      currentSession = data.active;
      saveSession();
      setActiveSessionTitle(data.sessions || [], data.active);
      await loadChats(currentSession);
    }
  } catch (e) {
    console.error('Load sessions error:', e);
  }
}

async function getSessions() {
  const res = await apiFetch('/api/sessions', { headers: getHeaders() });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to load conversations');
  return data.sessions || [];
}

function setActiveSessionTitle(sessions, sessionId) {
  const index = sessions.indexOf(sessionId);
  activeSessionName.textContent =
    index < 0 ? 'A fresh start' : `Conversation ${sessions.length - index}`;
}

function renderSessions(sessions = [], activeSession) {
  sessionsDiv.innerHTML = '';
  sessionCount.textContent = String(sessions.length);
  sessionsEmpty.style.display = sessions.length ? 'none' : 'block';

  sessions.forEach((sessionId, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'session-item' + (sessionId === activeSession ? ' active' : '');
    button.setAttribute('aria-current', sessionId === activeSession ? 'page' : 'false');
    button.title = `Conversation ${sessions.length - index}`;
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.75A2.75 2.75 0 0 1 7.75 3h8.5A2.75 2.75 0 0 1 19 5.75v8.5A2.75 2.75 0 0 1 16.25 17H10l-5 4V5.75Z"/></svg>';
    const label = document.createElement('span');
    label.className = 'session-label';
    label.textContent = `Conversation ${sessions.length - index}`;
    button.appendChild(label);
    button.addEventListener('click', () => switchSession(sessionId));
    sessionsDiv.appendChild(button);
  });
}

async function newSession() {
  try {
    const res = await apiFetch('/api/sessions/new', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create session');
    currentSession = data.sessionId;
    saveSession();
    chatDiv.innerHTML = '';
    conversationScroll.scrollTop = 0;
    updateWelcome();
    activeSessionName.textContent = 'A fresh start';
    await loadSessions();
    closeSidebar();
    input.focus();
  } catch (e) {
    showToast('Could not start a new conversation: ' + e.message, true);
  }
}

async function switchSession(sessionId) {
  try {
    const res = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/activate', {
      method: 'POST',
      headers: getHeaders(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to switch conversation');
    currentSession = sessionId;
    saveSession();
    const sessions = await getSessions();
    renderSessions(sessions, currentSession);
    setActiveSessionTitle(sessions, currentSession);
    await loadChats(sessionId);
    closeSidebar();
  } catch (e) {
    showToast('Could not open that conversation: ' + e.message, true);
  }
}

async function loadChats(sid) {
  try {
    const res = await apiFetch('/api/chats?session=' + encodeURIComponent(sid), {
      headers: getHeaders(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load conversation');
    chatDiv.innerHTML = '';
    conversationScroll.scrollTop = 0;
    for (const chat of data.chats || []) {
      addMessage(chat.user, 'user', chat.timestamp);
      addMessage(chat.ai, 'ai', chat.timestamp);
    }
    updateWelcome();
  } catch (e) {
    console.error('Load chats error:', e);
    showToast('Could not load conversation history.', true);
  }
}

async function showHistory() {
  try {
    const res = await apiFetch('/api/chats?session=' + encodeURIComponent(currentSession), {
      headers: getHeaders(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load conversation details');
    const count = data.chats?.length || 0;
    const summary = data.summary || 'None';
    historyDetail.textContent = `${count} ${count === 1 ? 'message' : 'messages'} in this conversation.\n\nSummary: ${summary}`;
    historyDialog.showModal();
  } catch (e) {
    showToast('Could not load conversation details: ' + e.message, true);
  }
}

async function exportChats() {
  setLoading(true);
  try {
    const res = await apiFetch('/api/chats/export', { headers: getHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Export failed');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'chat-export-' + Date.now() + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Your conversation export is ready.');
  } catch (e) {
    showToast('Export failed: ' + e.message, true);
  } finally {
    setLoading(false);
  }
}

async function uploadFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('file', file);
  typingDiv.style.display = 'flex';
  typingLabel.textContent = 'Reading your file';
  try {
    const res = await apiFetch('/api/analyze', {
      method: 'POST',
      headers: { ...getHeaders(false) },
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    if (data.analysis) {
      addMessage('📄 ' + file.name, 'user');
      addMessage(data.analysis, 'ai');
    } else {
      throw new Error(data.error || 'Upload failed');
    }
  } catch (e) {
    showToast('File analysis failed: ' + e.message, true);
  } finally {
    typingDiv.style.display = 'none';
    typingLabel.textContent = 'Luma is thinking';
    event.target.value = '';
  }
}

async function clearChat() {
  if (!confirm('Clear all messages in this session? This cannot be undone.')) return;
  try {
    const res = await apiFetch('/api/chats/clear?session=' + encodeURIComponent(currentSession), {
      method: 'POST',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Unable to clear this conversation');
    chatDiv.innerHTML = '';
    conversationScroll.scrollTop = 0;
    updateWelcome();
    showToast('Conversation cleared.');
  } catch (e) {
    showToast('Could not clear this conversation: ' + e.message, true);
  }
}

function copyMessage(text) {
  navigator.clipboard
    .writeText(text)
    .then(() => {
      showToast('Copied to clipboard.');
    })
    .catch(() => {
      showToast('Could not copy this message.', true);
    });
}

function setLoading(loading) {
  if (loading) {
    typingDiv.style.display = 'flex';
    typingLabel.textContent = 'Just a moment';
  } else {
    typingDiv.style.display = 'none';
    typingLabel.textContent = 'Luma is thinking';
  }
}

function addMessage(msg, cls = 'ai', timestamp = null) {
  welcomeDiv.style.display = 'none';
  const div = document.createElement('div');
  div.className = 'message ' + cls;
  const content = document.createElement('div');
  content.className = 'message-content';
  content.innerHTML = sanitizeHtml(formatMarkdown(msg));
  div.appendChild(content);
  if (cls === 'user' || cls === 'ai') {
    addTimestamp(div, timestamp || new Date());
  }
  if (cls === 'ai') {
    addCopyButton(div, msg);
  }
  chatDiv.appendChild(div);
  if (autoScroll) conversationScroll.scrollTop = conversationScroll.scrollHeight;
}

function appendToLastMessage(text) {
  welcomeDiv.style.display = 'none';
  let last = chatDiv.lastElementChild;
  if (!last || !last.classList.contains('ai')) {
    last = document.createElement('div');
    last.className = 'message ai';
    chatDiv.appendChild(last);
  }
  let content = last.querySelector('.message-content');
  if (!content) {
    content = document.createElement('div');
    content.className = 'message-content';
    last.appendChild(content);
  }
  const raw = formatMarkdown((content.textContent || '') + text);
  const safe = sanitizeHtml(raw);
  content.innerHTML = safe;
  if (autoScroll) conversationScroll.scrollTop = conversationScroll.scrollHeight;
}

function addCopyButton(message, text) {
  const copyBtn = document.createElement('button');
  copyBtn.className = 'copy-btn';
  copyBtn.type = 'button';
  copyBtn.textContent = '⧉';
  copyBtn.title = 'Copy response';
  copyBtn.setAttribute('aria-label', 'Copy response');
  copyBtn.onclick = () => copyMessage(text);
  message.appendChild(copyBtn);
}

function finishLastMessage() {
  const last = chatDiv.lastElementChild;
  if (last && last.classList.contains('ai')) {
    addTimestamp(last, new Date());
    if (!last.querySelector('.copy-btn')) {
      addCopyButton(last, last.querySelector('.message-content')?.textContent || '');
    }
  }
}

function addTimestamp(message, timestamp) {
  if (message.querySelector('.timestamp')) return;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return;
  const time = document.createElement('time');
  time.className = 'timestamp';
  time.dateTime = date.toISOString();
  time.textContent = formatTime(date);
  message.appendChild(time);
}

function updateWelcome() {
  welcomeDiv.style.display = chatDiv.children.length ? 'none' : 'flex';
}

function sanitizeHtml(html) {
  if (typeof DOMPurify !== 'undefined') {
    return DOMPurify.sanitize(html);
  }
  const container = document.createElement('div');
  container.innerHTML = html;
  return container.textContent || '';
}

function formatMarkdown(text) {
  if (!text) return '';
  let html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  html = html
    .replace(/^### (.*$)/gm, '<h3>$1</h3>')
    .replace(/^## (.*$)/gm, '<h2>$1</h2>')
    .replace(/^# (.*$)/gm, '<h1>$1</h1>')
    .replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>')
    .replace(/`(.*?)`/g, '<code>$1</code>')
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    )
    .replace(/^- (.*$)/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/gs, '<ul>$1</ul>')
    .replace(/\n/g, '<br>');
  return html;
}

function setTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = currentTheme;
  localStorage.setItem('chatbot_theme', currentTheme);
}

function toggleDark() {
  setTheme(currentTheme === 'dark' ? 'light' : 'dark');
  showToast(`${currentTheme === 'dark' ? 'Dark' : 'Light'} appearance enabled.`);
}

function usePrompt(prompt) {
  input.value = prompt;
  input.focus();
  input.dispatchEvent(new Event('input'));
}

function showToast(message, isError = false) {
  const region = document.getElementById('toast-region');
  const toast = document.createElement('div');
  toast.className = 'toast' + (isError ? ' error' : '');
  toast.textContent = message;
  region.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3500);
}

function toggleSidebar() {
  const open = document.body.classList.toggle('sidebar-open');
  menuToggle.setAttribute('aria-expanded', String(open));
  menuToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
}

function closeSidebar() {
  document.body.classList.remove('sidebar-open');
  menuToggle.setAttribute('aria-expanded', 'false');
  menuToggle.setAttribute('aria-label', 'Open navigation');
}

function playSound() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    oscillator.frequency.value = 800;
    oscillator.type = 'sine';
    gainNode.gain.value = 0.1;
    oscillator.start();
    oscillator.stop(audioCtx.currentTime + 0.1);
  } catch (e) {
    console.debug('playSound error', e && e.message);
  }
}

function debounce(func, wait) {
  let timeout;
  return function (...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

window.send = send;
window.searchWeb = searchWeb;
window.switchSession = switchSession;
window.showHistory = showHistory;
window.exportChats = exportChats;
window.uploadFile = uploadFile;
window.toggleDark = toggleDark;
window.toggleEmojiPicker = toggleEmojiPicker;
window.insertEmoji = insertEmoji;
window.usePrompt = usePrompt;
window.registerUser = registerUser;
window.loginUser = loginUser;
window.logoutUser = logoutUser;
window.newSession = newSession;

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'n') {
    e.preventDefault();
    newSession();
  }
  if (e.ctrlKey && e.key === 'k') {
    e.preventDefault();
    toggleSearch();
  }
  if (e.key === 'Escape') {
    if (isSearchMode) toggleSearch();
    closeSidebar();
    if (historyDialog.open) historyDialog.close();
  }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    clearChat();
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'm') {
    e.preventDefault();
    toggleVoice();
  }
});

menuToggle.addEventListener('click', toggleSidebar);
sidebarScrim.addEventListener('click', closeSidebar);
composerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  send();
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    send();
  }
});
input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 190) + 'px';
});

conversationScroll.addEventListener('scroll', () => {
  const { scrollTop, scrollHeight, clientHeight } = conversationScroll;
  autoScroll = scrollTop + clientHeight >= scrollHeight - 50;
});

window.addEventListener('online', () => {
  setConnectionStatus('connected');
  reconnectWebSocket();
});

window.addEventListener('offline', () => {
  setConnectionStatus('disconnected');
  addMessage('You are offline. Messages will be sent when reconnected.', 'ai');
});

let recognition = null;
let isListening = false;
function initVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    addMessage('Voice input not supported in this browser.', 'error');
    return null;
  }
  const rec = new SpeechRecognition();
  rec.continuous = false;
  rec.interimResults = true;
  rec.lang = 'en-US';
  rec.onresult = (event) => {
    let transcript = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      if (event.results[i].isFinal) {
        transcript += event.results[i][0].transcript;
      }
    }
    if (transcript) input.value = transcript;
  };
  rec.onend = () => {
    isListening = false;
    document.getElementById('voice-status').style.display = 'none';
  };
  rec.onerror = (e) => {
    addMessage('Voice error: ' + e.error, 'error');
    isListening = false;
    document.getElementById('voice-status').style.display = 'none';
  };
  return rec;
}

function toggleVoice() {
  if (!recognition) {
    recognition = initVoice();
    if (!recognition) return;
  }
  if (isListening) {
    recognition.stop();
    isListening = false;
  } else {
    recognition.start();
    isListening = true;
    document.getElementById('voice-status').style.display = 'block';
    document.getElementById('voice-status').classList.add('listening');
  }
}

const emojis = [
  '😀',
  '😂',
  '😊',
  '😍',
  '🤔',
  '😎',
  '😭',
  '😡',
  '👍',
  '👎',
  '❤️',
  '🎉',
  '🔥',
  '💯',
  '✨',
  '👏',
  '🙌',
  '💪',
  '🤝',
  '🙏',
  '👋',
  '🚗',
  '🐕',
  '🍕',
  '🍔',
  '🍟',
  '🌮',
  '🍺',
  '☕',
  '⚽',
  '🏀',
  '🎮',
  '🎵',
  '📱',
  '💻',
  '🔧',
  '🚀',
  '⭐',
  '🌙',
  '☀️',
  '🌈',
  '💧',
  '❄️',
  '🔥',
  '💰',
  '🏆',
  '🎯',
  '📚',
  '💡',
  '🔒',
  '🌐',
];

function toggleEmojiPicker() {
  const picker = document.getElementById('emoji-picker');
  const visible = picker.style.display !== 'none';
  if (visible) {
    picker.style.display = 'none';
    return;
  }
  picker.innerHTML = emojis.map((e) => `<span onclick="insertEmoji('${e}')">${e}</span>`).join('');
  picker.style.display = 'grid';
}

function insertEmoji(emoji) {
  input.value += emoji;
  input.focus();
  document.getElementById('emoji-picker').style.display = 'none';
}
