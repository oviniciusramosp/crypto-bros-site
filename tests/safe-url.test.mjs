import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// app.js is a classic browser script; load only its URL / block-rendering helpers.
const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing function ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated function ${name}`);
}

function extractConst(name) {
  const m = source.match(new RegExp(`^const ${name} = [^;]+;`, 'm'));
  assert.ok(m, `missing const ${name}`);
  return m[0];
}

const context = vm.createContext({
  URL,
  URLSearchParams,
  location: { href: 'https://crypto-bros.com/', hostname: 'crypto-bros.com' },
});
vm.runInContext(
  [
    extractConst('SAFE_LINK_PROTOCOLS'),
    extractConst('SAFE_MEDIA_PROTOCOLS'),
    ...['escapeHtml', 'safeUrl', 'safeHref', 'safeMediaSrc', 'hostname', 'bookmarkHtml', 'imgUrl', 'richTextItemInner', 'internalNavAttr']
      .map(extractFunction),
    'const LINK_ICON_SVG = "";',
    'const NOTION_COLORS = {};',
    'function richText() { return ""; }',
    'function stripWriterMarkup(s) { return s; }',
    'function applyGlossaryToPlainText(s) { return escapeHtml(s); }',
    'function parseInternalHref() { return null; }',
  ].join('\n'),
  context,
);
const { safeHref, safeMediaSrc, bookmarkHtml, imgUrl, richTextItemInner } = context;

const hostile = [
  'javascript:alert(1)',
  'JavaScript:alert(1)',
  ' javascript:alert(1)',
  'java\nscript:alert(1)',
  '\tjavascript:alert(1)',
  'vbscript:msgbox(1)',
  'data:text/html,<script>alert(1)</script>',
];

test('safeHref keeps web, mail and internal links', () => {
  for (const url of ['https://example.com/a?b=1', 'http://example.com', 'mailto:hi@example.com', '/p/abc', '?view=library', '//example.com']) {
    assert.equal(safeHref(url), url);
  }
});

test('safeHref rejects script-capable and empty URLs', () => {
  for (const url of [...hostile, '', null, undefined]) assert.equal(safeHref(url), null, String(url));
});

test('safeMediaSrc only allows http(s) and relative sources', () => {
  assert.equal(safeMediaSrc('https://img.example.com/a.png'), 'https://img.example.com/a.png');
  assert.equal(safeMediaSrc('./assets/a.webp'), './assets/a.webp');
  for (const url of [...hostile, 'mailto:a@b.c']) assert.equal(safeMediaSrc(url), null, url);
});

test('bookmarkHtml never emits a link for a javascript: URL', () => {
  assert.equal(bookmarkHtml('javascript:alert(1)', []), '');
  assert.match(bookmarkHtml('https://example.com/x', []), /href="https:\/\/example\.com\/x"/);
});

test('imgUrl drops unsafe image sources', () => {
  assert.equal(imgUrl({ external: { url: 'javascript:alert(1)' } }), null);
  assert.equal(imgUrl({ file: { url: 'https://s3.example.com/a.png' } }), 'https://s3.example.com/a.png');
});

test('rich text links with javascript: URLs render as plain text', () => {
  const link = { type: 'text', plain_text: 'click', href: 'javascript:alert(1)', text: { content: 'click', link: { url: 'javascript:alert(1)' } } };
  assert.equal(richTextItemInner(link).html, 'click');
  const emoji = {
    type: 'mention',
    plain_text: ':x:',
    href: 'javascript:alert(1)',
    mention: { type: 'custom_emoji', custom_emoji: { url: 'https://img.example.com/x.png' } },
  };
  assert.doesNotMatch(richTextItemInner(emoji).html, /<a\b/);
  const safe = { ...link, href: 'https://example.com', text: { content: 'click', link: { url: 'https://example.com' } } };
  assert.match(richTextItemInner(safe).html, /<a href="https:\/\/example\.com" target="_blank"/);
});
