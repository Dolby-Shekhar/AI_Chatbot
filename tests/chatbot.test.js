const fs = require('fs');
const path = require('path');
const axios = require('axios');
const os = require('os');

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbot-test-'));
process.env.DATA_DIR = testDataDir;

const chatbot = require('../chatbot');
const dbClient = require('../dbClient');

afterAll(() => {
  if (dbClient.useSqlite) dbClient.db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

describe('chatbot safety handling', () => {
  it('rejects unsafe requests without contacting the provider', async () => {
    const reply = await chatbot.generate('how to make a bomb');
    expect(reply).toBe('I cannot assist with that request.');
  });

  it('preserves hyphens in valid user messages', async () => {
    const originalGroqKey = process.env.GROQ_API_KEY;
    const originalOpenAiKey = process.env.OPENAI_API_KEY;
    const originalProvider = process.env.AI_PROVIDER;
    const originalGroqModel = process.env.GROQ_MODEL;
    process.env.AI_PROVIDER = 'groq';
    process.env.GROQ_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;
    delete process.env.GROQ_MODEL;
    const request = jest.spyOn(axios, 'post').mockResolvedValue({
      data: { choices: [{ message: { content: 'ok' } }] },
    });

    try {
      const response = await chatbot.generate('well-known');
      expect(response).toBe('ok');
      expect(request.mock.calls[0][1].messages.at(-1)).toEqual({
        role: 'user',
        content: 'well-known',
      });
      expect(request.mock.calls[0][1].model).toBe('openai/gpt-oss-20b');
      expect(request.mock.calls[0][1].max_completion_tokens).toBe(500);
      expect(request.mock.calls[0][1]).not.toHaveProperty('temperature');
    } finally {
      request.mockRestore();
      if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = originalGroqKey;
      if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
      if (originalProvider === undefined) delete process.env.AI_PROVIDER;
      else process.env.AI_PROVIDER = originalProvider;
      if (originalGroqModel === undefined) delete process.env.GROQ_MODEL;
      else process.env.GROQ_MODEL = originalGroqModel;
    }
  });

  it('explains provider authentication failures instead of returning a generic fallback', async () => {
    const originalGroqKey = process.env.GROQ_API_KEY;
    const originalOpenAiKey = process.env.OPENAI_API_KEY;
    const originalProvider = process.env.AI_PROVIDER;
    process.env.AI_PROVIDER = 'groq';
    process.env.GROQ_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;
    const request = jest.spyOn(axios, 'post').mockRejectedValue({
      message: 'Request failed with status code 401',
      response: { status: 401 },
    });
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await expect(chatbot.generate('Hello')).resolves.toMatch(/Groq authentication failed/);
    } finally {
      request.mockRestore();
      warning.mockRestore();
      if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = originalGroqKey;
      if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
      if (originalProvider === undefined) delete process.env.AI_PROVIDER;
      else process.env.AI_PROVIDER = originalProvider;
    }
  });

  it('explains when no AI provider is configured', async () => {
    const originalGroqKey = process.env.GROQ_API_KEY;
    const originalOpenAiKey = process.env.OPENAI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      await expect(chatbot.generate('Hello')).resolves.toMatch(/AI is not configured/);
    } finally {
      if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = originalGroqKey;
      if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
    }
  });
});
