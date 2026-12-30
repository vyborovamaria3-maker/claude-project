import test from 'node:test';
import assert from 'node:assert/strict';
import { createMiniAppBot } from '../dist/bot.js';

test('commands and WebApp data use the injected transport without starting polling', async t => {
  const requests = [];
  let delivered;
  let updateId = 0;
  const bot = createMiniAppBot({ token: '123456:' + 'A'.repeat(40), webappUrl: 'https://miniapp.example.test' }, {
    polling: false,
    request: { fetch: async (input, init) => {
      const encoded = String(init.body);
      const body = encoded.startsWith('{') ? JSON.parse(encoded) : Object.fromEntries(new URLSearchParams(encoded));
      const request = { url: String(input), body };
      requests.push(request);
      delivered?.();
      return new Response(JSON.stringify({ ok: true, result: { message_id: requests.length,
        date: 0, chat: { id: 7001, type: 'private' }, text: request.body.text } }), {
        headers: { 'content-type': 'application/json' },
      });
    } },
  });
  t.after(() => bot.stopPolling());
  assert.equal(requests.length, 0, 'construction/import must not start a provider request');
  const dispatch = async message => {
    let timer;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Fixture handler did not send a response')), 1000);
        delivered = resolve;
        bot.processUpdate({ update_id: ++updateId, message: { message_id: updateId, date: 0,
          chat: { id: 7001, type: 'private' }, from: { id: 7001, is_bot: false, first_name: 'Fixture' }, ...message } });
      });
    } finally { clearTimeout(timer); }
  };
  await dispatch({ text: '/start' });
  assert.equal(Number(requests[0].body.chat_id), 7001);
  const keyboard = typeof requests[0].body.reply_markup === 'string'
    ? JSON.parse(requests[0].body.reply_markup) : requests[0].body.reply_markup;
  assert.equal(keyboard.inline_keyboard[0][0].web_app.url, 'https://miniapp.example.test');
  await dispatch({ text: '/help' });
  assert.equal(requests[1].body.parse_mode, 'HTML');
  await dispatch({ text: '/status' });
  assert.match(requests[2].body.text, /7001/);
  await dispatch({ web_app_data: { button_text: 'Fixture', data: JSON.stringify({ action: 'payment_initiated' }) } });
  assert.equal(requests.length, 4);
  assert.ok(requests.every(request => request.url.endsWith('/sendMessage')));
});

test('polling error logging never includes provider error text or token URLs', t => {
  const bot = createMiniAppBot({ token: '123456:' + 'A'.repeat(40), webappUrl: 'https://miniapp.example.test' });
  const log = t.mock.method(console, 'error', () => {});
  bot.emit('polling_error', new Error('fixture-private-token-url'));
  assert.ok(!JSON.stringify(log.mock.calls).includes('fixture-private-token-url'));
});

test('a provider rejection is contained without leaking its private URL', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const bot = createMiniAppBot({ token: '123456:' + 'A'.repeat(40), webappUrl: 'https://miniapp.example.test' }, {
    polling: false, request: { fetch: async () => { throw new Error('fixture-private-provider-url'); } },
  });
  bot.processUpdate({ update_id: 50, message: { message_id: 50, date: 0,
    chat: { id: 7001, type: 'private' }, text: '/help' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(log.mock.calls.length, 1);
  assert.equal(log.mock.calls[0].arguments[0], 'Telegram response failed');
  assert.ok(!JSON.stringify(log.mock.calls).includes('fixture-private-provider-url'));
});
