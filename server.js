const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const multer = require('multer');
const axios = require('axios');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const cors = require('cors');
const crypto = require('crypto');
require('dotenv').config();

// Configuration
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const JWT_SECRET = process.env.JWT_SECRET || (
  process.env.NODE_ENV === 'production' ? '' : crypto.randomBytes(32).toString('hex')
);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be a valid TCP port');
}
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}
if (ALLOWED_ORIGINS.includes('*')) {
  throw new Error('ALLOWED_ORIGINS must list explicit origins; wildcard origins are not supported');
}

const chatbot = require('./chatbot.js');
const dbClient = require('./dbClient');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 16 * 1024, perMessageDeflate: false });

// File upload config
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 1 }
});

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// User ID middleware - extracts or generates userId for privacy
function getUserId(req, res, next) {
  // Prefer Authorization bearer token
  const auth = req.headers['authorization'];
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7);
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (typeof payload.sub !== 'string' || !payload.sub) {
        return res.status(401).json({ error: 'Invalid authentication token' });
      }
      req.userId = payload.sub;
      return next();
    } catch {
      return res.status(401).json({ error: 'Invalid authentication token' });
    }
  }

  const userId = req.headers['x-user-id'] || req.query['x-user-id'];
  if (!userId) {
    // Generate anonymized user ID if not provided
    req.userId = 'anon_' + crypto.randomBytes(8).toString('hex');
  } else {
    if (typeof userId !== 'string' || userId.length > 256) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }
    // Sanitize and validate userId
    req.userId = 'user_' + crypto.createHash('sha256').update(userId).digest('hex').slice(0, 16);
  }
  return next();
}

app.set('trust proxy', 1);
app.use(getUserId);

// Initialize chatbot with DB client
chatbot.init(dbClient);

app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-ID', req.id);
  next();
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'", 'https://cdn.jsdelivr.net', 'ws:', 'wss:'],
    },
  },
}));

app.use(compression());
app.use((req, res, next) => cors({
  origin(origin, callback) {
    const sameOrigin = origin && origin === `${req.protocol}://${req.get('host')}`;
    if (!origin || sameOrigin || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    return callback(Object.assign(new Error('Origin not allowed'), { status: 403 }));
  },
  credentials: false,
})(req, res, next));

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', apiLimiter);

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// REST API endpoints - user private
app.get('/api/sessions', asyncHandler(async (req, res) => {
  await dbClient.ensureUser(req.userId);
  const sessions = await dbClient.getSessions(req.userId);
  const active = await dbClient.getActiveSession(req.userId);
  res.json({ sessions, active, userId: req.userId });
}));

app.post('/api/sessions/new', asyncHandler(async (req, res) => {
  await dbClient.ensureUser(req.userId);
  const sessionId = await dbClient.createSession(req.userId);
  res.json({ sessionId, active: sessionId });
}));

app.post('/api/sessions/:sessionId/activate', asyncHandler(async (req, res) => {
  const { sessionId } = req.params;
  if (!sessionId || sessionId === 'new') return res.status(400).json({ error: 'Invalid session ID' });
  const sessions = await dbClient.getSessions(req.userId);
  if (!sessions.includes(sessionId)) return res.status(404).json({ error: 'Session not found' });
  await dbClient.setActiveSession(req.userId, sessionId);
  res.json({ success: true, active: sessionId });
}));

app.get('/api/chats', asyncHandler(async (req, res) => {
  const sessionId = req.query.session || undefined;
  const chats = await dbClient.getChats(req.userId, sessionId);
  const summary = await dbClient.getSummary(req.userId);
  res.json({ chats, summary });
}));

app.post('/api/chats/clear', asyncHandler(async (req, res) => {
  const sessionId = req.query.session || undefined;
  await dbClient.clearChats(req.userId, sessionId);
  res.json({ success: true });
}));

app.post('/api/chat', asyncHandler(async (req, res) => {
  const { msg, sessionId } = req.body || {};
  if (!msg || typeof msg !== 'string') {
    return res.status(400).json({ error: 'msg is required' });
  }

  await dbClient.ensureUser(req.userId);
  const activeSession = await dbClient.getActiveSession(req.userId);
  const targetSession = sessionId || activeSession;
  const sessions = await dbClient.getSessions(req.userId);
  if (!sessions.includes(targetSession)) return res.status(404).json({ error: 'Session not found' });
  const response = await chatbot.generate(msg, null, req.userId, targetSession);
  res.json({ message: response, sessionId: targetSession });
}));

app.get('/api/me', asyncHandler(async (req, res) => {
  await dbClient.ensureUser(req.userId);
  const active = await dbClient.getActiveSession(req.userId);
  res.json({ userId: req.userId, active });
}));

app.get('/api/chats/export', asyncHandler(async (req, res) => {
  const data = await dbClient.exportChats(req.userId);
  res.json({ ...data, userId: req.userId });
}));

app.post('/api/analyze', upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file && (typeof req.body?.text !== 'string' || !req.body.text.trim())) {
    return res.status(400).json({ error: 'No file or text provided' });
  }

  let content;
  if (req.file) {
    if (req.file.mimetype === 'text/plain' || req.file.mimetype === 'text/markdown') {
      content = req.file.buffer.toString('utf8');
    } else if (req.file.mimetype.startsWith('image/')) {
      content = `[Image uploaded: ${req.file.originalname}]`;
    } else {
      return res.status(400).json({ error: 'Unsupported file type' });
    }
  } else {
    content = req.body.text;
  }

  const analysis = await chatbot.analyzeContent(content);
  res.json({ analysis });
}));

app.get('/api/search', asyncHandler(async (req, res) => {
  const query = req.query.q;
  if (typeof query !== 'string' || !query.trim() || query.length > 256) {
    return res.status(400).json({ error: 'Query must be between 1 and 256 characters' });
  }

  const response = await axios.get('https://api.duckduckgo.com/', {
    params: { q: query, format: 'json', no_html: 1, skip_disambig: 1 },
    timeout: 5000,
  });

  const data = response.data;
  const result = data.AbstractText || data.RelatedTopics?.[0]?.Text || 'No result found';
  res.json({ query, result, source: data.AbstractSource });
}));

function getAccountDetails(body) {
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return { error: 'Username must be 3-32 characters (letters, numbers, ., _, or -)' };
  }
  if (Buffer.byteLength(password, 'utf8') < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return { error: 'Password must be between 8 and 72 bytes' };
  }
  return { username, password };
}

app.post('/api/auth/register', asyncHandler(async (req, res) => {
  const { username, password } = req.body || {};
  const account = getAccountDetails({ username, password });
  if (account.error) return res.status(400).json({ error: account.error });
  const userId = 'user_' + crypto.createHash('sha256').update(account.username).digest('hex').slice(0, 16);
  const hash = await bcrypt.hash(account.password, 12);
  if (!(await dbClient.createUser(userId, hash))) {
    return res.status(409).json({ error: 'User already exists' });
  }
  const token = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, userId });
}));

app.post('/api/auth/login', asyncHandler(async (req, res) => {
  const account = getAccountDetails(req.body);
  if (account.error) return res.status(400).json({ error: account.error });
  const userId = 'user_' + crypto.createHash('sha256').update(account.username).digest('hex').slice(0, 16);
  const row = await dbClient.getUser(userId);
  const hash = row ? row.password_hash : null;
  if (!hash || !(await bcrypt.compare(account.password, hash))) {
    return res.status(401).json({ error: 'invalid credentials' });
  }
  const token = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, userId });
}));

// WebSocket handling with user-isolated session support
wss.on('connection', (ws, req) => {
  const forwardedProtocol = req.headers['x-forwarded-proto'] || 'http';
  const requestOrigin = `${forwardedProtocol}://${req.headers.host || 'localhost'}`;
  const origin = req.headers.origin;
  if (origin && origin !== requestOrigin && !ALLOWED_ORIGINS.includes(origin)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }

  const urlObj = new URL(req.url, requestOrigin);
  const token = urlObj.searchParams.get('token');
  const userIdParam = urlObj.searchParams.get('x-user-id');
  let userIdHash = 'anon_' + crypto.randomBytes(8).toString('hex');

  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Invalid token subject');
      userIdHash = payload.sub;
    } catch {
      ws.close(1008, 'Invalid authentication token');
      return;
    }
  } else if (userIdParam) {
    if (userIdParam.length > 256) {
      ws.close(1008, 'Invalid user ID');
      return;
    }
    userIdHash = 'user_' + crypto.createHash('sha256').update(userIdParam).digest('hex').slice(0, 16);
  }

  const ready = dbClient.ensureUser(userIdHash);
  ready.catch((error) => {
    console.error('WebSocket user initialization failed:', error.message);
    ws.close(1011, 'Unable to initialize user session');
  });
  let busy = false;

  ws.on('message', async (data) => {
    if (busy) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'error', content: 'Please wait for the current response to finish.' }));
      }
      return;
    }
    busy = true;
    try {
      await ready;
      const payload = JSON.parse(data.toString());
      const { msg, sessionId } = payload;
      if (typeof msg !== 'string' || !msg.trim() || msg.length > 5000) {
        throw new Error('Message must be between 1 and 5000 characters');
      }
      if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length > 128)) {
        throw new Error('Invalid session ID');
      }

      let targetSession = sessionId || await dbClient.getActiveSession(userIdHash);
      const sessions = await dbClient.getSessions(userIdHash);
      if (!sessions.includes(targetSession)) {
        targetSession = await dbClient.createSession(userIdHash, targetSession);
      }

      let fullResponse = '';
      await chatbot.generate(msg, (chunk) => {
        fullResponse += chunk;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'chunk', content: chunk }));
        }
      }, userIdHash, targetSession);

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'done', content: fullResponse }));
      }
    } catch (e) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'error', content: e.message }));
      }
    } finally {
      busy = false;
    }
  });
});

app.use((err, req, res, _next) => {
  console.error('Server error:', err && err.message);
  const status = Number(err.status || err.statusCode);
  if (res.headersSent) return res.end();
  if (err.name === 'MulterError') {
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.message });
  }
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: err.message });
  }
  return res.status(500).json({ error: 'Internal server error' });
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
  process.exit(1);
});

// Uncaught exception handler
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err.message);
  process.exit(1);
});

// Start server
const startServer = async () => {
  await dbClient.init();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, resolve);
  });
  console.log(`Chatbot listening on port ${PORT}`);
  return server;
};

if (require.main === module) {
  startServer();
}

module.exports = { app, server, startServer };
