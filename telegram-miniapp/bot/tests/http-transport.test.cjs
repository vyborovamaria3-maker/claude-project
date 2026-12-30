const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');

test('patched dependencies preserve Bot API form and multipart transport', async () => {
  const { default: TelegramBot } = await import('node-telegram-bot-api');
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ url: req.url, body: Buffer.concat(chunks).toString(), type: req.headers['content-type'] });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const bot = new TelegramBot('123:fixture-only', {
    polling: false, baseApiUrl: `http://127.0.0.1:${server.address().port}`,
  });
  try {
    await bot.sendMessage(1, 'fixture-message');
    await bot.sendDocument(1, Buffer.from('fixture-document'), {}, {
      filename: 'fixture.txt', contentType: 'text/plain',
    });
    assert.equal(received.length, 2);
    assert.match(received[0].url, /\/sendMessage$/);
    assert.match(received[0].body, /fixture-message/);
    assert.match(received[1].url, /\/sendDocument$/);
    assert.match(received[1].type, /^multipart\/form-data; boundary=/);
    assert.match(received[1].body, /filename="fixture.txt"/);
    assert.match(received[1].body, /fixture-document/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
