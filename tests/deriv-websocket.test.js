'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('const D={ws:null');
const end = html.indexOf('const tdKey=', start);
assert.notEqual(start, -1, 'Deriv WebSocket section exists');
assert.notEqual(end, -1, 'Deriv WebSocket section has an end marker');
const derivSource = html.slice(start, end);

function createHarness() {
  const sockets = [];
  const timers = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.readyState = 1;
      sockets.push(this);
    }

    send(message) {
      this.sent.push(JSON.parse(message));
    }

    open() {
      this.onopen();
    }

    message(data) {
      this.onmessage({ data: JSON.stringify(data) });
    }

    drop() {
      this.readyState = 3;
      this.onclose();
    }
  }

  const context = vm.createContext({
    window: {},
    document: { getElementById: () => ({}) },
    console: { warn() {}, log() {} },
    WebSocket: FakeWebSocket,
    DERIV_WS: 'wss://unit-test.invalid/public',
    DERIV_MAP: {},
    TF_SEC: {},
    SYMBOLS: {},
    conn() {},
    status() {},
    $: () => ({ value: '', textContent: '', classList: { add() {}, remove() {} } }),
    load: () => ({}),
    sleep: () => Promise.resolve(),
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: timer => { if (timer) timer.cleared = true; },
    setInterval: () => ({}),
    clearInterval() {},
    Date,
    Map,
    Set,
    Promise,
    JSON,
    Error,
    Math,
  });
  vm.runInContext(derivSource, context, { filename: 'index.html:deriv-websocket' });
  vm.runInContext('loadDerivSymbols = async function () {};', context);
  return { context, sockets, timers };
}

async function connect(harness) {
  const result = vm.runInContext('derivConnect()', harness.context);
  const socket = harness.sockets.at(-1);
  socket.open();
  assert.equal(await result, true);
  return socket;
}

test('rejects outstanding requests immediately when Deriv closes the socket', async () => {
  const harness = createHarness();
  const socket = await connect(harness);
  const request = vm.runInContext(
    'derivReq({ticks_history:"R_10",end:"latest"},15000)',
    harness.context,
  );
  assert.equal(vm.runInContext('D.pending.size', harness.context), 1);

  socket.drop();

  await assert.rejects(request, /Connexion Deriv interrompue/);
  assert.equal(vm.runInContext('D.pending.size', harness.context), 0);
});

test('re-subscribes active tick streams after reconnecting', async () => {
  const harness = createHarness();
  vm.runInContext('D.ticks.set("R_10", function () {});', harness.context);
  const firstSocket = await connect(harness);
  const firstSubscription = firstSocket.sent.find(message => message.ticks === 'R_10');
  assert.ok(firstSubscription, 'initial tick subscription is sent');
  firstSocket.message({ req_id: firstSubscription.req_id, msg_type: 'tick', tick: { symbol: 'R_10', quote: 100 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(vm.runInContext('D.subscribed.has("R_10")', harness.context), true);

  firstSocket.drop();
  assert.equal(vm.runInContext('D.subscribed.size', harness.context), 0);

  const reconnectTimer = harness.timers.find(timer => timer.delay === 5000 && !timer.cleared);
  assert.ok(reconnectTimer, 'automatic reconnect is scheduled');
  reconnectTimer.callback();
  const secondSocket = harness.sockets.at(-1);
  assert.notEqual(secondSocket, firstSocket);
  secondSocket.open();

  assert.ok(
    secondSocket.sent.some(message => message.ticks === 'R_10' && message.subscribe === 1),
    'active tick subscription is restored on the new socket',
  );
});

test('subscribes and dispatches market ticks for the analysis chart', async () => {
  const harness = createHarness();
  const ticks = [];
  vm.runInContext('D.chartTicks.set("R_25", function (price, epoch) { window.chartTick = [price, epoch]; });', harness.context);
  const socket = await connect(harness);
  const subscription = socket.sent.find(message => message.ticks === 'R_25');
  assert.ok(subscription, 'chart symbol is subscribed');

  socket.message({ msg_type: 'tick', tick: { symbol: 'R_25', quote: '123.45', epoch: 1700000000 } });
  assert.deepEqual(
    Array.from(vm.runInContext('window.chartTick', harness.context)),
    [123.45, 1700000000],
  );
});
