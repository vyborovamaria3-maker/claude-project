const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

// Run from either tg-collector or solana-launcher to exercise that workspace's
// actual installed GramJS -> htmlparser2 graph, without accounts or network.
const workspaceRequire = createRequire(path.join(process.cwd(), 'package.json'));
const telegramRequire = createRequire(workspaceRequire.resolve('telegram'));
const { HTMLParser } = telegramRequire('./extensions/html');

function entitiesOf(html) {
  const [text, entities] = HTMLParser.parse(html);
  return {
    text,
    entities: entities.map(({ className, offset, length, url, language, collapsed }) => ({
      className, offset, length,
      ...(url === undefined ? {} : { url }),
      ...(language === undefined ? {} : { language }),
      ...(collapsed === undefined ? {} : { collapsed }),
    })),
  };
}

test('GramJS preserves decoded text and UTF-16 formatting offsets', () => {
  assert.deepEqual(entitiesOf('<b>A &amp; B</b> <i>тест 🚀</i>'), {
    text: 'A & B тест 🚀',
    entities: [
      { className: 'MessageEntityBold', offset: 0, length: 5 },
      { className: 'MessageEntityItalic', offset: 6, length: 7 },
    ],
  });
});

test('GramJS preserves code language, decoded links and collapsed quotes', () => {
  const code = 'const n = 1 < 2;';
  assert.deepEqual(entitiesOf('<pre><code class="language-ts">const n = 1 &lt; 2;</code></pre>'), {
    text: code,
    entities: [{ className: 'MessageEntityPre', offset: 0, length: code.length, language: 'ts' }],
  });
  assert.deepEqual(entitiesOf('<a href="https://example.com/?a=1&amp;b=2">ссылка</a>'), {
    text: 'ссылка',
    entities: [{ className: 'MessageEntityTextUrl', offset: 0, length: 6, url: 'https://example.com/?a=1&b=2' }],
  });
  assert.deepEqual(entitiesOf('<blockquote expandable><b>hello</b></blockquote>'), {
    text: 'hello',
    entities: [
      { className: 'MessageEntityBold', offset: 0, length: 5 },
      { className: 'MessageEntityBlockquote', offset: 0, length: 5, collapsed: true },
    ],
  });
});

test('GramJS handles empty input and nested markup without changing text', () => {
  assert.deepEqual(entitiesOf(''), { text: '', entities: [] });
  const nested = '<span>'.repeat(2000) + '<b>ok</b>' + '</span>'.repeat(2000);
  assert.deepEqual(entitiesOf(nested), {
    text: 'ok',
    entities: [{ className: 'MessageEntityBold', offset: 0, length: 2 }],
  });
});
