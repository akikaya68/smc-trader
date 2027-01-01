'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractInlineFn(name) {
  const idx = html.indexOf('function ' + name + '(');
  let i = html.indexOf('{', idx), depth = 0;
  for (let j = i; j < html.length; j++) {
    if (html[j] === '{') depth++;
    else if (html[j] === '}' && --depth === 0) return new Function('return (' + html.slice(idx, j + 1) + ')')();
  }
  throw new Error('Function not found: ' + name);
}

test('bullish order block becomes bearish BB only after a close below its boundary', () => {
  const orderBlocks = extractInlineFn('orderBlocks');
  const candles = [
    { open: 9, close: 10, high: 10.5, low: 8.8 },
    { open: 10, close: 9, high: 10.2, low: 8.5 },
    { open: 9, close: 10, high: 11, low: 8.9 },
    { open: 9, close: 8.4, high: 9.2, low: 8.1 },
  ];
  const result = orderBlocks(candles, { events: [{ dir: 'bull', index: 2 }] });
  assert.equal(result.active.length, 0);
  assert.equal(result.breakers.length, 1);
  assert.equal(result.breakers[0].type, 'bear');
  assert.equal(result.breakers[0].sourceType, 'bull');
  assert.equal(result.breakers[0].brokenIndex, 3);

  candles[3].close = 9;
  const wickOnly = orderBlocks(candles, { events: [{ dir: 'bull', index: 2 }] });
  assert.equal(wickOnly.active.length, 1, 'a wick through the zone does not confirm a breaker');
  assert.equal(wickOnly.breakers.length, 0);
});

test('bearish order block becomes bullish BB when price closes above it', () => {
  const orderBlocks = extractInlineFn('orderBlocks');
  const candles = [
    { open: 10, close: 9, high: 10.5, low: 8.8 },
    { open: 9, close: 10, high: 11, low: 8.9 },
    { open: 10, close: 9, high: 10.8, low: 8.5 },
    { open: 10, close: 11.2, high: 11.5, low: 9.8 },
  ];
  const result = orderBlocks(candles, { events: [{ dir: 'bear', index: 2 }] });
  assert.equal(result.active.length, 0);
  assert.equal(result.breakers.length, 1);
  assert.equal(result.breakers[0].type, 'bull');
  assert.equal(result.breakers[0].sourceType, 'bear');
});

test('an inverted FVG is reported as IFVG until price closes back through it', () => {
  const fvgState = extractInlineFn('fvgState');
  const candles = [
    { open: 99, high: 100, low: 98, close: 100 },
    { open: 100, high: 103, low: 100, close: 103 },
    { open: 103, high: 104, low: 101, close: 104 },
    { open: 100, high: 100.5, low: 98, close: 99.5 },
  ];
  const result = fvgState(candles);
  assert.equal(result.active.length, 0);
  assert.equal(result.inverse.length, 1);
  assert.equal(result.inverse[0].type, 'bear');
  assert.equal(result.inverse[0].sourceType, 'bull');

  candles[3].close = 100.5;
  assert.equal(fvgState(candles).inverse.length, 0, 'partial fill is not an IFVG');
  candles[3].close = 99.5;
  candles.push({ open: 99.5, high: 102, low: 99, close: 101.5 });
  assert.equal(fvgState(candles).inverse.length, 0, 'invalidated IFVG is no longer active');
});

test('bearish FVG becomes bullish IFVG after a close above the gap', () => {
  const fvgState = extractInlineFn('fvgState');
  const candles = [
    { open: 104.5, high: 105, low: 104, close: 104 },
    { open: 104, high: 104, low: 101, close: 101 },
    { open: 101, high: 100, low: 99, close: 99.5 },
    { open: 103, high: 105, low: 102, close: 104.5 },
  ];
  const result = fvgState(candles);
  assert.equal(result.inverse.length, 1);
  assert.equal(result.inverse[0].type, 'bull');
  assert.equal(result.inverse[0].sourceType, 'bear');
});
