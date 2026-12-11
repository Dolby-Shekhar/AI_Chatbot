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
    process.env.GROQ_API_KEY = 'test-key';
    delete process.env.OPENAI_API_KEY;
    const request = jest.spyOn(axios, 'post').mockResolvedValue({
      data: { choices: [{ message: { content: 'ok' } }] },
    });

    try {
      await chatbot.generate('well-known');
      expect(request.mock.calls[0][1].messages.at(-1)).toEqual({
        role: 'user',
        content: 'well-known',
      });
    } finally {
      request.mockRestore();
      if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = originalGroqKey;
      if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
    }
  });
});
