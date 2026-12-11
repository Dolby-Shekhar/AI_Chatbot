const fs = require('fs');
const path = require('path');
const os = require('os');
const axios = require('axios');

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-server-test-'));
process.env.DATA_DIR = testDataDir;
const originalGroqKey = process.env.GROQ_API_KEY;
const originalOpenAiKey = process.env.OPENAI_API_KEY;
process.env.GROQ_API_KEY = 'test-key';
delete process.env.OPENAI_API_KEY;
const aiRequest = jest.spyOn(axios, 'post').mockResolvedValue({
  data: { choices: [{ message: { content: 'Test response' } }] },
});

const request = require('supertest');
const { app } = require('../server');
const dbClient = require('../dbClient');

afterAll(() => {
  aiRequest.mockRestore();
  if (dbClient.useSqlite) dbClient.db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
  if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = originalGroqKey;
  if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
});

describe('API endpoints', () => {
  const header = { 'X-User-Id': 'test-user' };

  it('should return health status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('status', 'ok');
    expect(res.headers).toHaveProperty('content-security-policy');
    expect(res.headers['content-security-policy']).toContain('connect-src \'self\' https://cdn.jsdelivr.net ws: wss:');
  });

  it('should reject invalid bearer tokens instead of silently creating anonymous users', async () => {
    const res = await request(app)
      .get('/api/sessions')
      .set('Authorization', 'Bearer invalid-token');

    expect(res.statusCode).toBe(401);
  });

  it('should register and authenticate an account', async () => {
    const username = `test-user-${Date.now()}`;
    const credentials = { username, password: 'valid-test-password' };
    const registered = await request(app).post('/api/auth/register').send(credentials);
    const loggedIn = await request(app).post('/api/auth/login').send(credentials);

    expect(registered.statusCode).toBe(200);
    expect(registered.body.token).toBeTruthy();
    expect(loggedIn.statusCode).toBe(200);
    expect(loggedIn.body.userId).toBe(registered.body.userId);
  });

  it('should not accept a session ID that does not belong to the user', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(header)
      .send({ msg: 'Hello', sessionId: 'another-users-session' });

    expect(res.statusCode).toBe(404);
  });

  it('should return a client error for malformed JSON', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set('Content-Type', 'application/json')
      .send('{');

    expect(res.statusCode).toBe(400);
  });

  it('should create and list sessions', async () => {
    const res1 = await request(app)
      .post('/api/sessions/new')
      .set(header)
      .send();

    expect(res1.statusCode).toBe(200);
    expect(res1.body).toHaveProperty('sessionId');
    expect(res1.body).toHaveProperty('active', res1.body.sessionId);

    const res2 = await request(app)
      .get('/api/sessions')
      .set(header);

    expect(res2.statusCode).toBe(200);
    expect(res2.body).toHaveProperty('sessions');
    expect(res2.body.sessions).toContain(res1.body.sessionId);
    expect(res2.body).toHaveProperty('active', res1.body.sessionId);
  });

  it('should activate an existing session', async () => {
    const create = await request(app)
      .post('/api/sessions/new')
      .set(header)
      .send();

    const res = await request(app)
      .post(`/api/sessions/${create.body.sessionId}/activate`)
      .set(header)
      .send();

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('active', create.body.sessionId);
  });

  it('should create a chat message via REST endpoint', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(header)
      .send({ msg: 'Hello chatbot' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('message');
    expect(res.body).toHaveProperty('sessionId');
  });
});
