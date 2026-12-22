'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER = path.join(__dirname, '..', 'mt5-node', 'mcp-server.js');

function startServer(dir) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, MT5_FILES_DIR: dir },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let buf = '';
  const pending = [];
  child.stdout.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line && pending.length) pending.shift()(JSON.parse(line));
    }
  });
  return {
    child,
    send(msg) {
      if (msg.id === undefined) { // notification : aucune réponse attendue
        child.stdin.write(JSON.stringify(msg) + '\n');
        return Promise.resolve(null);
      }
      return new Promise(res => {
        pending.push(res);
        child.stdin.write(JSON.stringify(msg) + '\n');
      });
    },
    close() { child.kill(); }
  };
}

function fixtureDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smc-mt5-'));
  const candle = (t, o, h, l, c, v) => ({ time: t, open: o, high: h, low: l, close: c, tick_volume: v });
  const write = (name, obj) => fs.writeFileSync(path.join(dir, name), JSON.stringify(obj));
  write('smc_FX_Vol_20_M5.json', {
    symbol: 'FX Vol 20', timeframe: 'M5', updated: 1700000000,
    data: [candle(1700000000, 1.1, 1.2, 1.05, 1.15, 10),
           candle(1700000300, 1.15, 1.25, 1.1, 1.2, 12),
           candle(1700000600, 1.2, 1.3, 1.15, 1.25, 14)]
  });
  write('smc_FX_Vol_20_H1.json', {
    symbol: 'FX Vol 20', timeframe: 'H1', updated: 1700000600,
    data: [candle(1699996800, 1.0, 1.2, 0.95, 1.1, 100),
           candle(1700000400, 1.1, 1.35, 1.05, 1.3, 120)]
  });
  return dir;
}

function legacyDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smc-mt5-legacy-'));
  fs.writeFileSync(path.join(dir, 'smc_FX_Vol_20.json'), JSON.stringify({
    symbol: 'FX Vol 20', timeframe: 'M5', updated: 1700000000,
    data: [
      { time: 1700000000, open: 1.1, high: 1.2, low: 1.05, close: 1.15, tick_volume: 10 },
      { time: 1700000300, open: 1.15, high: 1.25, low: 1.1, close: 1.2, tick_volume: 12 },
      { time: 1700000600, open: 1.2, high: 1.3, low: 1.15, close: 1.25, tick_volume: 14 }
    ]
  }));
  return dir;
}

let id = 0;
async function rpc(srv, method, params) {
  return srv.send({ jsonrpc: '2.0', id: ++id, method, params: params || {} });
}

test('handshake MCP complet avec le serveur Node réel', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    const init = await rpc(srv, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test' } });
    assert.equal(init.result.serverInfo.name, 'smc-mt5-node');
    srv.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = await rpc(srv, 'tools/list');
    assert.equal(tools.result.tools.length, 1);
    assert.equal(tools.result.tools[0].name, 'mt5_query');
  } finally { srv.close(); }
});

test('copy_rates_from_pos renvoie les bougies du fichier JSON', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
      parameters: { timeframe: 'M5', start_pos: 0, count: 2 } } });
    assert.equal(res.result.isError, undefined);
    const out = JSON.parse(res.result.content[0].text);
    assert.equal(out.data.length, 2);
    assert.equal(out.data[1].close, 1.25);
  } finally { srv.close(); }
});

test('symbole absent => erreur explicite', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'Inconnu 1',
      parameters: { timeframe: 'M5', start_pos: 0, count: 10 } } });
    assert.equal(res.result.isError, true);
    const out = JSON.parse(res.result.content[0].text);
    assert.ok(out.error.includes('Inconnu 1'));
  } finally { srv.close(); }
});

test('operation inconnue => erreur', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'order_send', symbol: 'FX Vol 20' } });
    assert.equal(res.result.isError, true);
    const out = JSON.parse(res.result.content[0].text);
    assert.ok(out.error.includes('opération inconnue'));
  } finally { srv.close(); }
});

test('symbols_get liste les symboles exportés', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: { operation: 'symbols_get' } });
    const out = JSON.parse(res.result.content[0].text);
    assert.equal(out.data.length, 1);
    assert.equal(out.data[0].symbol, 'FX Vol 20');
  } finally { srv.close(); }
});

test('chaque période exportée est servie depuis son propre fichier', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const h1 = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
      parameters: { timeframe: 'H1', start_pos: 0, count: 10 } } });
    assert.equal(h1.result.isError, undefined);
    const out = JSON.parse(h1.result.content[0].text);
    assert.equal(out.data.length, 2);
    assert.equal(out.data[1].close, 1.3);
  } finally { srv.close(); }
});

test('période non exportée => erreur listant les périodes disponibles', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
      parameters: { timeframe: 'D1', start_pos: 0, count: 10 } } });
    assert.equal(res.result.isError, true);
    const out = JSON.parse(res.result.content[0].text);
    assert.ok(out.error.includes('D1'));
    assert.ok(out.error.includes('M5'));
    assert.ok(out.error.includes('H1'));
  } finally { srv.close(); }
});

test('fichier legacy mono-période : M5 servie, H1 refusée proprement', async () => {
  const dir = legacyDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const m5 = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
      parameters: { timeframe: 'M5', start_pos: 0, count: 2 } } });
    assert.equal(m5.result.isError, undefined);
    assert.equal(JSON.parse(m5.result.content[0].text).data.length, 2);
    const h1 = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
      parameters: { timeframe: 'H1', start_pos: 0, count: 10 } } });
    assert.equal(h1.result.isError, true);
    assert.ok(JSON.parse(h1.result.content[0].text).error.includes('H1'));
  } finally { srv.close(); }
});

test('symbol_info expose les périodes disponibles', async () => {
  const dir = fixtureDir();
  const srv = startServer(dir);
  try {
    await rpc(srv, 'initialize', {});
    const res = await rpc(srv, 'tools/call', { name: 'mt5_query', arguments: {
      operation: 'symbol_info', symbol: 'FX Vol 20' } });
    const out = JSON.parse(res.result.content[0].text);
    assert.equal(out.data.symbol, 'FX Vol 20');
    assert.ok(out.data.timeframes.includes('M5'));
    assert.ok(out.data.timeframes.includes('H1'));
  } finally { srv.close(); }
});

test('sanitizeSymbol sans exécution de code', async () => {
  const { sanitizeSymbol, handleMt5Query } = require(SERVER);
  assert.equal(sanitizeSymbol('FX Vol 20'), 'FX_Vol_20');
  const out = handleMt5Query({ operation: 'symbols_get' });
  assert.ok(Array.isArray(out.data));
});
