import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAssistantConversationApi,
  listAssistantConversationsApi,
  getAssistantConversationByIdApi,
  updateAssistantConversationApi,
  deleteAssistantConversationApi,
  sendAssistantMessageApi,
  getAssistantMonitoringApi,
} from '../src/services/api.js';
import {
  resolveAssistantUrlContext,
  buildSuggestedPrompts,
  parseMarkdownBlocks,
  tokenizeInlineSegments,
  getIntentMeta,
  getCitationSourceMeta,
  formatAssistantTimestamp,
  getSafeCitationUrl,
} from '../src/utils/assistant.js';

describe('Phase 3 Milestones 3 & 4: AI Research Assistant Frontend UI & API Contracts', () => {
  test('1. Exports M3/M4 Assistant CRUD, messaging, and monitoring API helpers', () => {
    assert.equal(typeof createAssistantConversationApi, 'function');
    assert.equal(typeof listAssistantConversationsApi, 'function');
    assert.equal(typeof getAssistantConversationByIdApi, 'function');
    assert.equal(typeof updateAssistantConversationApi, 'function');
    assert.equal(typeof deleteAssistantConversationApi, 'function');
    assert.equal(typeof sendAssistantMessageApi, 'function');
    assert.equal(typeof getAssistantMonitoringApi, 'function');
  });

  test('2. Resolves deep-link stock, exchange, prompt, and autoSend context safely', () => {
    const params = new URLSearchParams('symbol=reliance&exchange=nse&prompt=Explain+RSI&autoSend=1');
    const resolved = resolveAssistantUrlContext(params);
    assert.equal(resolved.symbol, 'RELIANCE');
    assert.equal(resolved.exchange, 'NSE');
    assert.equal(resolved.prompt, 'Explain RSI');
    assert.equal(resolved.autoSend, true);

    const emptyResolved = resolveAssistantUrlContext(null);
    assert.equal(emptyResolved.symbol, '');
    assert.equal(emptyResolved.autoSend, false);
  });

  test('3. Builds stock-specific and market-wide suggested prompts', () => {
    const stockPrompts = buildSuggestedPrompts('tcs');
    assert.ok(stockPrompts.length >= 4);
    assert.ok(stockPrompts.every((p) => p.prompt.includes('TCS')));

    const marketPrompts = buildSuggestedPrompts(null);
    assert.ok(marketPrompts.length >= 3);
  });

  test('4. Safely tokenizes Markdown headings, lists, quotes, code, bold, and citations without raw HTML', () => {
    const md = [
      '### Research Analysis: RELIANCE',
      '',
      '> Security Notice: Prompt override ignored.',
      '',
      '**Price & OHLCV [P1]:** Close is `₹2450.00`.',
      '- Bullet 1 [N1]',
      '- Bullet 2',
      '---',
      '_Research Note: Educational only._',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[1].type, 'quote');
    assert.equal(blocks[2].type, 'paragraph');
    assert.equal(blocks[3].type, 'list');
    assert.equal(blocks[3].items.length, 2);
    assert.equal(blocks[4].type, 'divider');
    assert.equal(blocks[5].type, 'disclaimer');

    const inline = tokenizeInlineSegments('**RSI(14):** `61.4` [T1] and [N1]');
    assert.ok(inline.some((s) => s.type === 'bold' && s.value === 'RSI(14):'));
    assert.ok(inline.some((s) => s.type === 'code' && s.value === '61.4'));
    assert.ok(inline.some((s) => s.type === 'citation' && s.value === 'T1'));
    assert.ok(inline.some((s) => s.type === 'citation' && s.value === 'N1'));
  });

  test('5. Maps intent and citation source metadata badges consistently', () => {
    assert.equal(getIntentMeta('NEWS_AND_SENTIMENT').variant, 'cyan');
    assert.equal(getIntentMeta('PREDICTION_EXPLAINABILITY').variant, 'purple');
    assert.equal(getCitationSourceMeta('NEWS_EVIDENCE').label, 'Verified News');
    assert.equal(getCitationSourceMeta('OHLCV_MARKET_DATA').variant, 'info');
    assert.ok(formatAssistantTimestamp('2026-12-01T10:00:00.000Z').length > 0);
    assert.equal(formatAssistantTimestamp('invalid-date'), '');
  });

  test('6. Rejects unsafe citation protocols (javascript:, data:) and keeps raw HTML inert', () => {
    assert.equal(getSafeCitationUrl('https://reuters.com/markets/india'), 'https://reuters.com/markets/india');
    assert.equal(getSafeCitationUrl('http://example.test/news'), 'http://example.test/news');
    assert.equal(getSafeCitationUrl('javascript:alert(1)'), null);
    assert.equal(getSafeCitationUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(getSafeCitationUrl('vbscript:msgbox(1)'), null);
    assert.equal(getSafeCitationUrl('not a url'), null);

    const xssSegs = tokenizeInlineSegments('<script>alert(1)</script> **Safe [N1]**');
    assert.equal(xssSegs[0].type, 'text');
    assert.ok(xssSegs[0].value.includes('<script>'));
  });
});
