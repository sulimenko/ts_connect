'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..', '..');

const baseGlobals = {
  AbortController,
  Array,
  Boolean,
  Date,
  Error,
  JSON,
  Map,
  Math,
  Number,
  Object,
  Promise,
  RegExp,
  Set,
  String,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
  clearTimeout,
  console,
  setTimeout,
};

function makeTraceId(prefix = 'tr') {
  return `${prefix}-test`;
}

function makeLib(overrides = {}) {
  return {
    utils: {
      normalizeAction: () => null,
      resolveTraceId: ({ traceId = null, requestId = null, prefix = 'tr' } = {}) => {
        for (const value of [traceId, requestId]) {
          if (typeof value !== 'string') continue;
          const trimmed = value.trim();
          if (trimmed) return trimmed;
        }
        return makeTraceId(prefix);
      },
      traceLog: () => {},
      ...overrides.utils,
    },
    ts: {
      ...overrides.ts,
    },
    stream: {
      ...overrides.stream,
    },
  };
}

function loadExpressionModule(relativePath, globals = {}) {
  const filePath = path.join(repoRoot, relativePath);
  const source = fs.readFileSync(filePath, 'utf8');
  const context = vm.createContext({
    ...baseGlobals,
    ...globals,
  });
  return new vm.Script(source, { filename: filePath }).runInContext(context);
}

function loadUtils() {
  return loadExpressionModule('application/lib/utils.js', {
    DomainError: class DomainError extends Error {
      constructor(code) {
        super(code);
        this.code = code;
        this.name = 'DomainError';
      }
    },
    config: {
      ts: {
        url: {
          protocol: 'https',
          live: 'live',
          sim: 'sim',
          domen: '.example',
        },
      },
    },
  });
}

const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

test('options.chain strips riskFreeRate from snapshot and stream requests', async () => {
  const snapshotCalls = [];
  const streamCalls = [];

  const api = loadExpressionModule('application/api/options/chain.js', {
    DomainError: class DomainError extends Error {
      constructor(code) {
        super(code);
        this.code = code;
        this.name = 'DomainError';
      }
    },
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({}),
        },
      },
    },
    lib: makeLib({
      ts: {
        optionChain: async (payload) => {
          snapshotCalls.push(payload);
          return { ok: true };
        },
      },
      stream: {
        optionChain: async (payload) => {
          streamCalls.push(payload);
          return { ok: true };
        },
      },
    }),
  });

  await api.method({
    symbol: 'TSLA',
    expiration: '2026-06-18',
    range: 94,
    riskFreeRate: 0,
    priceCenter: 123.45,
    strikeRange: 'NearTheMoney',
  });
  assert.equal(snapshotCalls.length, 1);
  assert.equal(snapshotCalls[0].data.riskFreeRate, undefined);
  assert.equal(snapshotCalls[0].data.strikeProximity, 94);
  assert.equal(snapshotCalls[0].data.priceCenter, 123.45);

  await api.method({
    symbol: 'TSLA',
    expiration: '2026-06-18',
    range: 94,
    riskFreeRate: 0,
    priceCenter: 123.45,
    strikeRange: 'NearTheMoney',
    stream: true,
  });
  assert.equal(streamCalls.length, 1);
  assert.equal(streamCalls[0].data.riskFreeRate, undefined);
  assert.equal(streamCalls[0].data.strikeProximity, 94);
  assert.equal(streamCalls[0].data.priceCenter, 123.45);

  await api.method({
    symbol: 'TSLA',
    range: 20,
    priceCenter: 123.45,
    strikeRange: 'All',
  });
  await api.method({
    symbol: 'TSLA',
    range: 20,
    priceCenter: 123.45,
    strikeRange: 'All',
    stream: true,
  });

  assert.equal(snapshotCalls[1].data.strikeProximity, 1000);
  assert.equal(snapshotCalls[1].data.priceCenter, undefined);
  assert.equal(streamCalls[1].data.strikeProximity, 1000);
  assert.equal(streamCalls[1].data.priceCenter, undefined);

  await api.method({
    symbol: 'TSLA',
    range: 0,
    priceCenter: 123.45,
    strikeRange: 'All',
  });
  await api.method({
    symbol: 'TSLA',
    range: 0,
    priceCenter: 123.45,
    strikeRange: 'All',
    stream: true,
  });

  assert.equal(snapshotCalls[2].data.strikeProximity, 1000);
  assert.equal(snapshotCalls[2].data.priceCenter, undefined);
  assert.equal(streamCalls[2].data.strikeProximity, 1000);
  assert.equal(streamCalls[2].data.priceCenter, undefined);
});

test('stream helper builds stream key from cleaned option chain payload', async () => {
  let buildStreamKeyArgs = null;
  let subscribeArgs = null;

  const helper = loadExpressionModule('application/lib/stream/optionChain.js', {
    lib: makeLib(),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: (args) => {
              buildStreamKeyArgs = args;
              return 'chains-key';
            },
          }),
        },
        streams: {
          subscribe: async (args) => {
            subscribeArgs = args;
            return args.key;
          },
        },
      },
    },
  });

  const result = await helper({
    client: {},
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
    symbol: 'TSLA',
    data: {
      strikeProximity: 94,
      spreadType: 'Single',
      strikeInterval: 1,
      enableGreeks: true,
      strikeRange: 'All',
      optionType: 'All',
      priceCenter: 123.45,
    },
  });

  assert.equal(result, 'chains-key');
  assert.ok(buildStreamKeyArgs);
  assert.equal(buildStreamKeyArgs.group, 'chains');
  assert.equal(buildStreamKeyArgs.symbol, 'TSLA');
  assert.equal(buildStreamKeyArgs.data.riskFreeRate, undefined);
  assert.equal(subscribeArgs.key, 'chains-key');
});

test('option chain Failed/Internal server error is retryable before terminal cleanup', async () => {
  const lib = { utils: loadUtils(), ts: {} };
  lib.ts.readOptionChain = loadExpressionModule('application/lib/ts/readOptionChain.js', { lib });
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', { lib });
  let reconnectCalls = 0;
  const stopReasons = [];
  const errors = [];
  const statuses = [];

  const instance = {
    ...streamFactory({
      live: true,
      endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
      tokens: { access: 'token' },
      onData: () => {},
      onError: () => {},
      onStatus: (status) => statuses.push(status),
      retryPolicy: {
        packetErrors: {
          failedInternalServerError: {
            retryable: true,
            maxRetries: 2,
          },
        },
      },
    }),
    shouldReconnect: true,
    checkTimeout() {},
    scheduleReconnect: async (args) => {
      reconnectCalls += 1;
      assert.equal(args.maxRetries, 2);
    },
    stopStream(reason = 'unknown') {
      stopReasons.push(reason);
      this.shouldReconnect = false;
    },
  };

  const packet = {
    Error: 'Failed',
    Message: 'Internal server error',
    Symbol: 'TSLA',
  };

  const result = instance.handlePacket(packet, null, (error) => errors.push(error));

  assert.equal(result, false);
  assert.equal(reconnectCalls, 1);
  assert.deepEqual(stopReasons, []);
  assert.equal(errors.length, 0);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].state, 'recovering');
  assert.equal(statuses[0].retryAttempt, 1);
  assert.equal(statuses[0].maxRetries, 2);

  for (const control of [{ Heartbeat: 1 }, { StreamStatus: 'EndSnapshot' }, { Status: 'OK' }, { Legs: [] }]) {
    instance.handlePacket(
      control,
      () => {},
      () => {},
    );
  }
  assert.equal(statuses.length, 1);
  assert.equal(instance.packetRetryAttempt, 1);

  const delivered = [];
  const option = { Legs: [{ Symbol: 'TSLA280121C00100000', Expiration: '2028-01-21T00:00:00Z', OptionType: 'Call' }] };
  instance.handlePacket(
    option,
    (packet) => delivered.push(packet),
    () => {},
  );
  assert.equal(delivered[0], option);
  assert.equal(statuses[1].state, 'active');
  assert.equal(instance.packetRetryAttempt, 0);

  assert.equal(
    instance.handlePacket(packet, null, (error) => errors.push(error)),
    false,
  );
  assert.equal(
    instance.handlePacket(packet, null, (error) => errors.push(error)),
    false,
  );
  assert.equal(
    instance.handlePacket(packet, null, (error) => errors.push(error)),
    false,
  );

  assert.equal(reconnectCalls, 3);
  assert.deepEqual(stopReasons, ['permanent-error']);
  assert.deepEqual(
    statuses.map((status) => status.retryAttempt),
    [1, 0, 1, 2],
  );
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'Failed');
  assert.equal(errors[0].permanent, true);
  assert.equal(errors[0].retryable, false);
  assert.equal(errors[0].exhausted, true);
});

test('unknown packet errors stay transient without bounded retry exhaustion', async () => {
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {});
  const retryPolicy = { packetErrors: { failedInternalServerError: { retryable: true, maxRetries: 0 } } };
  const statuses = [];
  const errors = [];
  const stops = [];
  let reconnectCalls = 0;

  const instance = {
    ...streamFactory({
      live: true,
      endpoint: ['marketdata', 'stream', 'quotes', 'TSLA'],
      tokens: { access: 'token' },
      onData: () => {},
      onError: () => {},
      onStatus: (status) => statuses.push(status),
      retryPolicy,
    }),
    checkTimeout() {},
    scheduleReconnect: async () => {
      reconnectCalls += 1;
    },
    stopStream(reason = 'unknown') {
      stops.push(reason);
      this.shouldReconnect = false;
    },
  };

  const result = instance.handlePacket(
    { Error: 'SomeTransient', Message: 'temporary', Legs: [{ Symbol: 'SHOULD_NOT_LEAK' }], Bid: '1.20', Ask: '1.30' },
    null,
    (error) => errors.push(error),
  );

  assert.equal(result, false);
  assert.equal(reconnectCalls, 1);
  assert.equal(errors.length, 0);
  assert.deepEqual(stops, []);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].retryAttempt, null);
  assert.equal(statuses[0].maxRetries, null);
  assert.equal(statuses[0].terminal, false);
  assert.equal(statuses[0].retryable, true);
  assert.equal(JSON.stringify(statuses[0]).includes('SHOULD_NOT_LEAK'), false);
  instance.handlePacket({ Error: 'Failed', Message: 'Failed to retrieve quotes for positions' }, null, (error) => errors.push(error));
  assert.equal(reconnectCalls, 2);
  assert.equal(errors.length, 0);
  assert.equal(statuses[1].state, 'recovering');
  assert.equal(statuses[1].terminal, false);
});

test('managed chain control packets exhaust bounded retries without closing an independent physical stream', async () => {
  const h = await makeChainLifecycle();
  const consumers = [new EventEmitter(), new EventEmitter()];
  const statuses = [];
  const errors = [[], []];
  consumers[0].on('stream/status', (event) => statuses.push(event));
  consumers.forEach((consumer, index) => consumer.on('stream/error', (event) => errors[index].push(event)));
  const subscribing = Promise.all(consumers.map((consumer) => h.managed(consumer)));
  await h.flush();
  h.requests[0].respond();
  const [first, second] = await subscribing;
  assert.equal(first.streamKey, second.streamKey);
  assert.equal(second.subscribers, 2);

  const snapshot = h.snapshot();
  await h.flush();
  const independent = h.requests[1];
  independent.respond();
  await h.flush();
  assert.equal(h.active(), 2);

  let request = h.requests[0];
  let reconnects = 0;
  for (const attempt of [1, 2, 3]) {
    if (attempt > 1) {
      for (const control of [{ Heartbeat: attempt }, { StreamStatus: 'EndSnapshot' }, { Status: 'OK' }, { Legs: [] }]) {
        request.packet(control);
      }
      await h.flush();
      assert.equal(statuses.length, attempt - 1);
      assert.equal((await h.managed(consumers[0], 'touch')).recovering, true);
    }
    request.packet({
      Error: 'Failed',
      Message: 'Internal server error',
      Legs: [{ Symbol: 'SHOULD_NOT_LEAK' }],
      Bid: '1.20',
      Ask: '1.30',
    });
    await h.flush();
    assert.equal(request.signal.aborted, true);
    assert.equal(independent.signal.aborted, false);
    assert.equal(independent.closed, false);
    if (attempt === 3) break;

    assert.equal(errors[0].length, 0);
    assert.equal(statuses.at(-1).retryAttempt, attempt);
    assert.equal(statuses.at(-1).maxRetries, 2);
    assert.equal(statuses.at(-1).streamKey, first.streamKey);
    const touched = await h.managed(consumers[1], 'touch');
    assert.equal(touched.subscribers, 2);
    assert.equal(touched.streamKey, first.streamKey);
    const timer = h.timers.findLast((item) => !item.cleared && item.delay === 5000 * attempt);
    assert.ok(timer);
    timer.cleared = true;
    const connecting = timer.fn();
    reconnects += 1;
    await h.flush();
    request = h.requests.at(-1);
    request.respond();
    await connecting;
    await h.flush();
  }

  assert.equal(reconnects, 2);
  assert.deepEqual(
    statuses.map((status) => status.retryAttempt),
    [1, 2],
  );
  for (const events of errors) {
    assert.equal(events.length, 1);
    assert.equal(events[0].terminal, true);
    assert.equal(events[0].retryable, false);
    assert.equal(events[0].resubscribeRequired, true);
    assert.equal(events[0].error.permanent, true);
    assert.equal(events[0].error.reconnectable, false);
    assert.equal(events[0].error.streamStopped, true);
  }
  assert.equal(h.streams.entries.chains.size, 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 1);
  assert.equal((await h.managed(consumers[0], 'touch')).resubscribeRequired, true);
  assert.equal(h.timers.filter((timer) => !timer.cleared && timer.delay === 10000).length, 0);
  assert.equal(JSON.stringify({ statuses, errors }).includes('SHOULD_NOT_LEAK'), false);
  const cleanups = h.logs.filter(([event]) => event === 'stream/chains terminal cleanup done').length;
  assert.equal(cleanups, 1);
  console.log(
    `T-211 synthetic replay: reconnects=${reconnects}, terminal=${errors[0].length}, managed cleanup=${cleanups}, unrelated aborts=0`,
  );

  independent.packet();
  independent.packet({
    Legs: [{ Symbol: 'CRWV280121C00075000', Expiration: '2028-01-21T00:00:00Z', OptionType: 'Call' }],
  });
  assert.equal((await snapshot).strikes, 2);
  assert.equal(h.active(), 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 0);
});

test('stream read terminated by socket close is transient and does not log unexpected error', async () => {
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {});
  const warnings = [];
  const errors = [];
  let reconnectCalls = 0;

  const instance = {
    ...streamFactory({
      live: true,
      endpoint: ['marketdata', 'stream', 'quotes', 'TSLA'],
      tokens: { access: 'token' },
      onData: () => {},
      onError: () => {},
    }),
    scheduleReconnect: async () => {
      reconnectCalls += 1;
    },
  };

  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args) => warnings.push(args);
  console.error = (...args) => errors.push(args);

  try {
    await instance.processStream(
      {
        read: async () => {
          throw new TypeError('terminated');
        },
      },
      null,
      null,
      { aborted: false },
    );
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }

  assert.equal(reconnectCalls, 1);
  assert.equal(
    errors.some((args) => args[0] === 'Unexpected stream error:'),
    false,
  );
  assert.equal(
    warnings.some((args) => args[0] === 'Transient stream close:'),
    true,
  );
});

test('controlled stream stops do not reconnect', async () => {
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {});

  for (const reason of ['manual', 'unsubscribe', 'idle', 'client.close']) {
    let reconnectCalls = 0;
    let aborted = false;

    const instance = {
      ...streamFactory({
        live: true,
        endpoint: ['marketdata', 'stream', 'quotes', 'TSLA'],
        tokens: { access: 'token' },
        onData: () => {},
        onError: () => {},
      }),
      abortController: {
        signal: {
          get aborted() {
            return aborted;
          },
        },
        abort: () => {
          aborted = true;
        },
      },
      scheduleReconnect: async () => {
        reconnectCalls += 1;
      },
    };

    instance.stopStream(reason);

    await instance.processStream(
      {
        read: async () => {
          throw Object.assign(new Error('abort'), { name: 'AbortError' });
        },
      },
      null,
      null,
      { aborted: true },
    );

    assert.equal(instance.shouldReconnect, false);
    assert.equal(instance.stopReason, reason);
    assert.equal(reconnectCalls, 0);
  }
});

test('transient stream reconnect uses one bounded timer', async () => {
  const timers = [];
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    setTimeout: (fn, delay) => {
      const timer = { fn, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout: () => {},
  });

  let aborts = 0;
  const instance = streamFactory({
    live: true,
    endpoint: ['marketdata', 'stream', 'quotes', 'TSLA'],
    tokens: { access: 'token' },
    onData: () => {},
    onError: () => {},
  });
  instance.abortController = {
    signal: { aborted: false },
    abort: () => {
      aborts += 1;
    },
  };

  await instance.scheduleReconnect();
  await instance.scheduleReconnect();

  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 5000);
  assert.equal(instance.reconnectDelay, 10000);
  assert.equal(aborts, 1);

  instance.reconnectTimer = null;
  instance.reconnectDelay = instance.maxReconnectDelay;
  await instance.scheduleReconnect();

  assert.equal(timers.length, 2);
  assert.equal(timers[1].delay, instance.maxReconnectDelay);
  assert.equal(instance.reconnectDelay, instance.maxReconnectDelay);
});

test('initial HTTP stream failure is normalized and does not start reconnect', async () => {
  const timers = [];
  const responses = [
    {
      headers: new Map([
        ['retry-after', '5'],
        ['x-request-id', 'req-1'],
        ['authorization', 'secret'],
      ]),
      body: 'Concurrent stream capacity exceeded Bearer secret-token',
    },
    { headers: new Map(), body: 'Stream quota exceeded' },
  ];
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    fetch: async () => {
      const response = responses.shift();
      return {
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        headers: response.headers,
        text: async () => response.body,
      };
    },
    lib: {
      utils: {
        constructURL: () => 'https://live.example/v2/stream/matrix/changes/TSLA',
        traceLog: () => {},
      },
    },
    setTimeout: (fn, delay) => {
      const timer = { fn, delay };
      timers.push(timer);
      return timer;
    },
  });
  const errors = [];
  const instance = streamFactory({
    domain: 'https://live.example',
    live: true,
    endpoint: ['stream', 'matrix', 'changes', 'TSLA'],
    tokens: { access: 'token' },
    onError: (error) => errors.push(error),
  });

  await assert.rejects(instance.initiateStream(), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.statusText, 'Forbidden');
    assert.equal(error.body, 'Concurrent stream capacity exceeded Bearer [REDACTED]');
    assert.equal(error.headers['retry-after'], '5');
    assert.equal(error.headers['x-request-id'], 'req-1');
    assert.equal(error.headers.authorization, undefined);
    assert.equal(error.classification, 'capacity');
    assert.equal(error.permanent, false);
    assert.equal(error.retryable, true);
    assert.equal(error.reconnectable, false);
    return true;
  });
  await assert.rejects(instance.initiateStream(), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.statusText, 'Forbidden');
    assert.equal(error.body, 'Stream quota exceeded');
    assert.equal(error.classification, 'capacity');
    assert.equal(error.permanent, false);
    assert.equal(error.retryable, true);
    assert.equal(error.reconnectable, false);
    return true;
  });
  assert.equal(errors.length, 0);
  assert.equal(timers.length, 0);
  assert.equal(instance.classifyHttpError({ status: 401 }), 'authorization');
  assert.equal(instance.classifyHttpError({ status: 403, body: 'not entitled' }), 'entitlement');
  assert.equal(instance.classifyHttpError({ status: 400, body: 'invalid request' }), 'invalid');
  assert.equal(instance.classifyHttpError({ status: 503 }), 'transient');
  assert.equal(instance.classifyHttpError({ status: 503, headers: { 'retry-after': '5' } }), 'transient');
  assert.equal(instance.classifyHttpError({ status: 503, body: 'Concurrent stream capacity exceeded' }), 'capacity');
  assert.equal(instance.classifyHttpError({ status: 503, body: 'Stream quota exceeded' }), 'capacity');
  assert.equal(instance.classifyHttpError({ status: 429 }), 'capacity');
  for (const body of [
    'Stream quota exceeded',
    'STREAM QUOTA EXCEEDED',
    'stream   quota   exceeded',
    'Stream quota exceeded.',
    'stream-quota reached',
    'quota exceeded',
    'stream quota reached',
    'quota limit reached',
  ]) {
    assert.equal(instance.classifyHttpError({ status: 403, body }), 'capacity', body);
  }
  for (const body of ['Forbidden', 'quota information unavailable']) {
    assert.equal(instance.classifyHttpError({ status: 403, body }), 'forbidden', body);
  }
  for (const body of ['not entitled to market depth', 'permission denied', 'permission denied: stream quota exceeded']) {
    assert.equal(instance.classifyHttpError({ status: 403, body }), 'entitlement', body);
  }
  assert.equal(instance.classifyHttpError({ status: 401, body: 'Stream quota exceeded' }), 'authorization');
  for (const header of ['x-ratelimit-remaining', 'ratelimit-remaining', 'rate-limit-remaining']) {
    assert.equal(instance.classifyHttpError({ status: 403, headers: { [header]: '0' } }), 'capacity');
  }
  assert.equal(instance.classifyHttpError({ status: 403 }), 'forbidden');
});

test('reconnect HTTP outcomes stop capacity and permanent retries while transient recovers', async () => {
  const cases = [
    { status: 429, classification: 'capacity', outcome: 'queued' },
    { status: 403, body: 'Concurrent stream capacity exceeded', classification: 'capacity', outcome: 'queued' },
    { status: 401, classification: 'authorization', outcome: 'failed' },
    { status: 403, body: 'not entitled', classification: 'entitlement', outcome: 'failed' },
    { status: 403, classification: 'forbidden', outcome: 'failed' },
    { status: 400, body: 'invalid request', classification: 'invalid', outcome: 'failed' },
    { status: 503, body: 'Concurrent stream capacity exceeded', classification: 'capacity', outcome: 'queued' },
    { status: 503, headers: { 'retry-after': '5' }, classification: 'transient', outcome: 'recovering' },
  ];

  for (const item of cases) {
    const timers = [];
    const statuses = [];
    const errors = [];
    const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
      fetch: async () => ({
        ok: false,
        status: item.status,
        statusText: 'Failure',
        headers: new Map(Object.entries(item.headers ?? {})),
        text: async () => item.body ?? '',
      }),
      lib: { utils: { constructURL: () => 'https://live.example/stream', traceLog: () => {} } },
      setTimeout: (fn, delay) => {
        const timer = { fn, delay, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (timer) => {
        if (timer) timer.cleared = true;
      },
    });
    const instance = streamFactory({
      domain: 'https://live.example',
      live: true,
      endpoint: ['stream', 'matrix', 'changes', 'TSLA'],
      tokens: { access: 'token' },
      onError: (error) => errors.push(error),
      onStatus: (status) => statuses.push(status),
    });
    instance.timeoutHeartbeat = { heartbeat: true };
    instance.reconnectTimer = { reconnect: true };

    await instance.initiateStream({ reconnect: true, generation: 0 });

    assert.equal(item.classification, (statuses[0]?.error ?? errors[0]).classification);
    assert.equal(instance.timeoutHeartbeat, null);
    if (item.outcome === 'recovering') {
      assert.equal(statuses[0].state, 'recovering');
      assert.equal(errors.length, 0);
      assert.ok(instance.reconnectTimer);
      assert.equal(instance.shouldReconnect, true);
    } else {
      assert.equal(statuses[0]?.state ?? 'failed', item.outcome);
      assert.equal(errors.length, item.outcome === 'failed' ? 1 : 0);
      assert.equal(instance.reconnectTimer, null);
      assert.equal(instance.shouldReconnect, false);
    }
  }
});

test('successful reconnect returns stream status to active', async () => {
  const statuses = [];
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    fetch: async () => ({ ok: true, body: { getReader: () => ({}) } }),
    lib: { utils: { constructURL: () => 'https://live.example/stream', traceLog: () => {} } },
  });
  const instance = streamFactory({
    domain: 'https://live.example',
    live: true,
    endpoint: ['stream', 'matrix', 'changes', 'TSLA'],
    tokens: { access: 'token' },
    onStatus: (status) => statuses.push(status),
  });
  instance.processStream = async () => {};
  instance.reconnectDelay = 40000;

  await instance.initiateStream({ reconnect: true, generation: 0 });

  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].state, 'active');
  assert.equal(instance.reconnectDelay, 40000);
  instance.handlePacket({ Heartbeat: 1 });
  assert.equal(instance.reconnectDelay, 5000);
  instance.stopStream('test.cleanup');
});

test('stopped stream generation cancels reconnect before the next connection', async () => {
  const timers = [];
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  });
  const instance = streamFactory({
    live: true,
    endpoint: ['stream', 'matrix', 'changes', 'TSLA'],
    tokens: { access: 'token' },
  });
  let connects = 0;
  instance.initiateStream = async () => {
    connects += 1;
  };

  await instance.scheduleReconnect();
  assert.equal(timers.length, 1);
  instance.stopStream('unsubscribe');
  await timers[0].fn();
  assert.equal(connects, 0);
});

test('GoAway reconnects while INVALID SYMBOL remains permanent stop', async () => {
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {});
  const stopReasons = [];
  const statuses = [];
  let reconnectCalls = 0;

  const instance = {
    ...streamFactory({
      live: true,
      endpoint: ['marketdata', 'stream', 'quotes', 'TSLA'],
      tokens: { access: 'token' },
      onData: () => {},
      onError: () => {},
      onStatus: (status) => statuses.push(status),
    }),
    scheduleReconnect: async () => {
      reconnectCalls += 1;
    },
    stopStream(reason = 'unknown') {
      stopReasons.push(reason);
      this.shouldReconnect = false;
      this.stopReason = reason;
    },
  };

  assert.equal(instance.handlePacket({ StreamStatus: 'GoAway' }, null, null), false);
  assert.equal(reconnectCalls, 1);
  assert.deepEqual(stopReasons, []);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].state, 'recovering');
  assert.equal(statuses[0].reason, 'upstream.GoAway');
  assert.equal(statuses[0].retryAttempt, null);
  assert.equal(statuses[0].maxRetries, null);
  assert.equal(statuses[0].retryable, true);
  assert.equal(statuses[0].terminal, false);
  assert.equal(statuses[0].active, true);
  assert.equal(statuses[0].resubscribeRequired, false);
  assert.equal(instance.packetRetryAttempt, 0);

  instance.shouldReconnect = true;
  const errors = [];
  assert.equal(
    instance.handlePacket({ Error: 'INVALID SYMBOL', Message: 'bad symbol', Symbol: 'BAD' }, null, (error) => errors.push(error)),
    false,
  );
  assert.equal(reconnectCalls, 1);
  assert.deepEqual(stopReasons, ['permanent-error']);
  assert.equal(errors[0].code, 'INVALID SYMBOL');
  assert.equal(errors[0].upstreamMessage, 'bad symbol');
  assert.equal(errors[0].details, 'bad symbol');
  assert.equal(errors[0].symbol, 'BAD');
  assert.equal(errors[0].permanent, true);
  assert.equal(errors[0].reconnectable, false);
  assert.equal(errors[0].streamStopped, true);
  assert.equal(errors[0].packet, undefined);
  assert.equal(statuses.length, 1);
});

test('serializeError preserves upstream error metadata', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', {});

  const packetResult = streams.serializeError({
    Error: 'Failed',
    Message: 'Internal server error',
    Symbol: 'TSLA',
  });

  assert.equal(packetResult.message, 'Failed: Internal server error');
  assert.equal(packetResult.error, 'Failed');
  assert.equal(packetResult.details, 'Internal server error');
  assert.equal(packetResult.upstreamMessage, 'Internal server error');
  assert.equal(packetResult.symbol, 'TSLA');

  const error = Object.assign(new Error('boom'), {
    code: 'EBOOM',
    details: 'more detail',
    upstreamMessage: 'upstream detail',
    symbol: 'TSLA',
  });
  const errorResult = streams.serializeError(error);

  assert.equal(errorResult.message, 'boom');
  assert.equal(errorResult.code, 'EBOOM');
  assert.equal(errorResult.error, 'EBOOM');
  assert.equal(errorResult.details, 'more detail');
  assert.equal(errorResult.upstreamMessage, 'upstream detail');
  assert.equal(errorResult.symbol, 'TSLA');
});

test('managed stream touch reports resubscribe state explicitly', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
  });
  const clientA = new EventEmitter();
  const clientB = new EventEmitter();

  const missing = streams.touch({ kind: 'chains', key: 'missing-key', client: clientA });
  assert.equal(missing.active, false);
  assert.equal(missing.resubscribeRequired, true);
  assert.equal(missing.reason, 'missing');

  await streams.subscribe({
    kind: 'chains',
    key: 'chains-key',
    client: clientA,
    start: async () => ({ stop: async () => {} }),
  });

  const inactive = streams.touch({ kind: 'chains', key: 'chains-key', client: clientB });
  assert.equal(inactive.active, false);
  assert.equal(inactive.resubscribeRequired, true);
  assert.equal(inactive.reason, 'not-subscribed');

  const active = streams.touch({ kind: 'chains', key: 'chains-key', client: clientA });
  assert.equal(active.active, true);
  assert.equal(active.resubscribeRequired, false);

  await streams.unsubscribe({
    kind: 'chains',
    key: 'chains-key',
    client: clientA,
    reason: 'test.cleanup',
  });
});

test('managed stream subscribe registers the client before synchronous startup emit', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
  });
  const client = new EventEmitter();
  let received = null;
  let startCalls = 0;

  client.on('stream/levelII', (packet) => {
    received = packet;
  });

  const result = await streams.subscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client,
    metadata: { symbol: 'TSLA' },
    start: async ({ emit }) => {
      startCalls += 1;
      emit('stream/levelII', { instrument: 'TSLA', price: 12.34 });
      return {
        stop: async () => {},
      };
    },
  });

  assert.equal(startCalls, 1);
  assert.equal(result.active, true);
  assert.equal(result.subscribers, 1);
  assert.equal(result.created, true);
  assert.equal(result.subscribed, true);
  assert.equal(result.metadata.symbol, 'TSLA');
  assert.deepEqual(received, { instrument: 'TSLA', price: 12.34 });

  await streams.unsubscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client,
    reason: 'test.cleanup',
  });
});

test('managed stream startup failure cleans up listeners and registry entries', async () => {
  const clears = [];
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
    clearTimeout: (timer) => {
      clears.push(timer);
    },
  });
  const client = new EventEmitter();
  let startCalls = 0;

  await assert.rejects(
    streams.subscribe({
      kind: 'quotes',
      key: 'quotes-key',
      client,
      idleMs: 1000,
      start: async () => {
        startCalls += 1;
        throw new Error('startup boom');
      },
    }),
    /startup boom/,
  );

  assert.equal(startCalls, 1);
  assert.equal(streams.getEntry({ kind: 'quotes', key: 'quotes-key' }), null);
  assert.equal(client.listenerCount('close'), 0);
  assert.equal(clears.length, 1);
});

test('managed stream concurrent subscribe shares one startup promise', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
  });
  const clientA = new EventEmitter();
  const clientB = new EventEmitter();
  let startCalls = 0;
  let stopCalls = 0;
  let resolveUpstream = null;

  const upstreamReady = new Promise((resolve) => {
    resolveUpstream = resolve;
  });

  const first = streams.subscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client: clientA,
    start: async () => {
      startCalls += 1;
      return upstreamReady;
    },
  });

  const second = streams.subscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client: clientB,
    start: async () => {
      startCalls += 1;
      return upstreamReady;
    },
  });

  const entry = streams.getEntry({ kind: 'matrix', key: 'matrix-key' });
  assert.ok(entry);
  assert.equal(entry.state, 'starting');
  assert.equal(entry.subscribers.size, 2);
  assert.equal(startCalls, 1);

  resolveUpstream({
    stop: async () => {
      stopCalls += 1;
    },
  });

  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(firstResult.active, true);
  assert.equal(secondResult.active, true);
  assert.equal(firstResult.subscribers, 2);
  assert.equal(secondResult.subscribers, 2);
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'matrix-key' }).state, 'active');

  await streams.unsubscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client: clientA,
    reason: 'test.cleanup',
  });
  assert.equal(stopCalls, 0);
  assert.ok(streams.getEntry({ kind: 'matrix', key: 'matrix-key' }));
  await streams.unsubscribe({
    kind: 'matrix',
    key: 'matrix-key',
    client: clientB,
    reason: 'test.cleanup',
  });
  assert.equal(stopCalls, 1);
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'matrix-key' }), null);
});

test('matrix quota startup queues until the shared drain frees capacity', async () => {
  let attempts = 0;
  const lowTimers = [];
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    fetch: async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          headers: new Map(),
          text: async () => 'Stream quota exceeded',
        };
      }
      return { ok: true, body: { getReader: () => ({}) } };
    },
    lib: { utils: { constructURL: () => 'https://live.example/v2/stream/matrix/changes/MSFT', traceLog: () => {} } },
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      lowTimers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  });
  const stream = streamFactory({
    domain: 'https://live.example',
    live: true,
    endpoint: ['stream', 'matrix', 'changes', 'MSFT'],
    tokens: { access: 'token' },
    onData: () => {},
    onError: () => {},
  });
  stream.processStream = async () => {};

  const streams = loadExpressionModule('application/domain/ts/streams.js', { lib: makeLib() });
  const activeClient = new EventEmitter();
  const queuedClient = new EventEmitter();
  await streams.subscribe({
    kind: 'matrix',
    key: 'active',
    client: activeClient,
    start: async () => ({ stop: async () => {} }),
  });

  const queued = await streams.subscribe({
    kind: 'matrix',
    key: 'quota',
    client: queuedClient,
    start: async () => {
      await stream.initiateStream();
      return { stop: async () => stream.stopStream('test.cleanup') };
    },
  });

  const entry = streams.getEntry({ kind: 'matrix', key: 'quota' });
  assert.equal(queued.state, 'queued');
  assert.equal(queued.active, false);
  assert.equal(queued.upstreamReady, false);
  assert.ok(entry);
  assert.equal(entry.subscribers.size, 1);
  assert.equal(stream.reconnectTimer, null);
  assert.equal(lowTimers.length, 0);

  await streams.unsubscribe({ kind: 'matrix', key: 'active', client: activeClient });
  if (streams.matrixDrain) await streams.matrixDrain;

  assert.equal(attempts, 2);
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'quota' }), entry);
  assert.equal(entry.state, 'active');
  assert.equal(entry.upstreamReady, true);
  assert.equal(entry.subscribers.size, 1);
  await streams.unsubscribe({ kind: 'matrix', key: 'quota', client: queuedClient });
});

test('matrix capacity queue is FIFO, single-flight, and skips cancelled entries', async () => {
  const timers = [];
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  });
  const clients = [new EventEmitter(), new EventEmitter(), new EventEmitter(), new EventEmitter()];
  const calls = [];
  const capacity = Object.assign(new Error('capacity'), { classification: 'capacity', status: 429 });
  const attempts = { B: 0, C: 0, D: 0 };
  const start = (key) => async () => {
    calls.push(key);
    attempts[key] += 1;
    if (attempts[key] <= (key === 'B' ? 2 : 1)) throw capacity;
    return { stop: async () => {} };
  };

  await streams.subscribe({ kind: 'matrix', key: 'A', client: clients[0], start: async () => ({ stop: async () => {} }) });
  const queuedB = await streams.subscribe({ kind: 'matrix', key: 'B', client: clients[1], start: start('B') });
  await streams.subscribe({ kind: 'matrix', key: 'C', client: clients[2], start: start('C') });
  await streams.subscribe({ kind: 'matrix', key: 'D', client: clients[3], start: start('D') });

  assert.equal(queuedB.active, false);
  assert.equal(queuedB.upstreamReady, false);
  assert.equal(queuedB.state, 'queued');
  assert.deepEqual(
    Array.from(streams.matrixQueue, (entry) => entry.key),
    ['B', 'C', 'D'],
  );
  await streams.unsubscribe({ kind: 'matrix', key: 'D', client: clients[3] });
  assert.deepEqual(
    Array.from(streams.matrixQueue, (entry) => entry.key),
    ['B', 'C'],
  );

  await streams.unsubscribe({ kind: 'matrix', key: 'A', client: clients[0] });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'B' }).state, 'queued');
  assert.equal(timers.filter((timer) => !timer.cleared && timer.delay < 30000).length, 1);
  assert.deepEqual(calls, ['B', 'C', 'D', 'B']);

  if (streams.matrixDrain) await streams.matrixDrain;
  await timers.find((timer) => !timer.cleared && timer.delay < 30000).fn();
  if (streams.matrixDrain) await streams.matrixDrain;
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'B' }).state, 'active');
  assert.deepEqual(
    Array.from(streams.matrixQueue, (entry) => entry.key),
    ['C'],
  );

  clients[2].emit('close');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(streams.getEntry({ kind: 'matrix', key: 'C' }), null);
  assert.equal(calls.filter((key) => key === 'C').length, 1);
  assert.equal(streams.matrixQueue.length, 0);
  await streams.unsubscribe({ kind: 'matrix', key: 'B', client: clients[1] });
});

test('matrix permanent startup classes fail without entering capacity queue', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', { lib: makeLib() });
  for (const [classification, status] of [
    ['authorization', 401],
    ['entitlement', 403],
    ['invalid', 400],
    ['forbidden', 403],
  ]) {
    const client = new EventEmitter();
    const error = Object.assign(new Error(classification), { classification, status, permanent: true });
    await assert.rejects(
      streams.subscribe({ kind: 'matrix', key: classification, client, start: async () => Promise.reject(error) }),
      new RegExp(classification),
    );
    assert.equal(streams.getEntry({ kind: 'matrix', key: classification }), null);
    assert.equal(client.listenerCount('close'), 0);
  }
  assert.equal(streams.matrixQueue.length, 0);
});

test('matrix reconnect capacity moves the active entry to the shared queue once', async () => {
  const timers = [];
  const events = [];
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  });
  const client = new EventEmitter();
  const emit = client.emit.bind(client);
  client.emit = (eventName, payload) => {
    events.push({ eventName, payload });
    return emit(eventName, payload);
  };
  let notifyStatus = null;
  let stops = 0;

  await streams.subscribe({
    kind: 'matrix',
    key: 'matrix-reconnect',
    client,
    start: async (callbacks) => {
      notifyStatus = callbacks.notifyStatus;
      return {
        stop: async () => {
          stops += 1;
        },
      };
    },
  });
  const staleStatus = notifyStatus;
  const capacity = Object.assign(new Error('capacity'), { classification: 'capacity', status: 429, retryable: true });

  await notifyStatus({ state: 'queued', reason: 'upstream.capacity', active: false, retryable: true, terminal: false, error: capacity });
  await staleStatus({ state: 'active', reason: 'stale', active: true });

  const entry = streams.getEntry({ kind: 'matrix', key: 'matrix-reconnect' });
  assert.ok(entry);
  assert.equal(entry.state, 'queued');
  assert.equal(entry.upstreamReady, false);
  assert.equal(entry.upstream, null);
  assert.equal(stops, 1);
  assert.deepEqual(
    Array.from(streams.matrixQueue, (queued) => queued.key),
    ['matrix-reconnect'],
  );
  assert.ok(streams.matrixProbe);
  assert.equal(timers.filter((timer) => !timer.cleared && timer.delay < 30000).length, 1);
  assert.equal(
    events.some(({ eventName }) => eventName === 'stream/error'),
    false,
  );
  assert.equal(events.at(-1).payload.state, 'queued');

  await streams.unsubscribe({ kind: 'matrix', key: 'matrix-reconnect', client, reason: 'test.cleanup' });
  assert.equal(client.listenerCount('close'), 0);
});

test('managed streams keep one close listener per client and clean all entries', async () => {
  const streams = loadExpressionModule('application/domain/ts/streams.js', { lib: makeLib() });
  const client = new EventEmitter();
  let stops = 0;
  const stop = async () => {
    stops += 1;
  };

  for (let index = 0; index < 20; index += 1) {
    await streams.subscribe({
      kind: 'matrix',
      key: `matrix-${index}`,
      client,
      start: async () => ({ stop }),
    });
  }

  assert.equal(client.listenerCount('close'), 1);
  await streams.unsubscribeAll({ client, reason: 'client.close' });
  assert.equal(client.listenerCount('close'), 0);
  assert.equal(streams.getBucket({ kind: 'matrix' }).size, 0);
  assert.equal(stops, 20);
});

test('TradeStation client stores matrix stream only after successful startup', async () => {
  const created = [];
  const factory = loadExpressionModule('application/domain/ts/client.js', {
    lib: {
      ts: {
        stream: () => {
          const stream = {
            initiateStream: async () => {
              throw Object.assign(new Error('Forbidden'), { status: 403, classification: 'capacity' });
            },
            stopStream: () => {},
          };
          created.push(stream);
          return stream;
        },
      },
    },
  });
  const client = await factory();

  await assert.rejects(
    client.streamMatrix({
      endpoint: ['stream', 'matrix', 'changes', 'TSLA'],
      symbol: 'TSLA',
      data: {},
      onData: () => {},
      onError: () => {},
    }),
    /Forbidden/,
  );
  assert.equal(created.length, 1);
  assert.deepEqual(Object.keys(client.streams.matrix), []);
});

test('symbol helpers normalize display and internal option formats idempotently', async () => {
  const utils = loadUtils();

  const display = utils.makeSymbol('CRWV 280121C80');
  const internal = utils.makeSymbol('CRWV280121C00080000');
  const stock = utils.makeSymbol('MSFT');

  assert.equal(display.symbol, 'CRWV280121C00080000');
  assert.equal(internal.symbol, 'CRWV280121C00080000');
  assert.equal(stock.symbol, 'MSFT');
  assert.equal(utils.normalizePositionSymbol(display.symbol), 'CRWV280121C00080000');
  assert.equal(utils.normalizePositionSymbol(internal.symbol), 'CRWV280121C00080000');
  assert.equal(utils.makeSymbol(display.symbol).symbol, 'CRWV280121C00080000');
  assert.equal(utils.makeTSSymbol(display.symbol, display.type), 'CRWV 280121C80');
  assert.equal(utils.makeTSSymbol(internal.symbol, internal.type), 'CRWV 280121C80');
  assert.equal(utils.makeTSSymbol(stock.symbol, stock.type), 'MSFT');
});

test('readOptionChain and positions share the same canonical option symbol contract', async () => {
  const utils = loadUtils();
  const readOptionChain = loadExpressionModule('application/lib/ts/readOptionChain.js', {
    lib: {
      utils,
    },
  });
  const positions = loadExpressionModule('application/domain/ts/positions.js', {
    lib: { utils },
  });

  const option = readOptionChain({
    message: {
      Legs: [
        {
          Symbol: 'CRWV 280121C80',
          Expiration: '2028-01-21T00:00:00Z',
          OptionType: 'Call',
          StrikePrice: 80,
        },
      ],
      Ask: '1.25',
      Bid: '1.15',
      PreviousClose: '1.20',
      Delta: '0.5',
      Gamma: '0.02',
      Theta: '-0.01',
      Vega: '0.05',
      ImpliedVolatility: '0.25',
      DailyOpenInterest: 10,
      Last: '1.22',
      Volume: 100,
    },
  });

  assert.ok(option);
  assert.equal(option.symbol_raw, 'CRWV280121C00080000');
  assert.equal(option.strike, '00080000');
  assert.equal(option.symbol_external, 'CRWV 280121C80');
  assert.equal(option.source, 'TS');
  assert.equal(option.underlying_symbol, 'CRWV');
  assert.equal(option.strike_price, 80);
  assert.equal(option.option_metadata.Symbol, 'CRWV 280121C80');
  assert.equal(option.option_metadata.StrikePrice, 80);

  positions.setPosition({
    account: 'A1',
    symbol: 'CRWV 280121C80',
    data: {
      AccountID: 'A1',
      Symbol: 'CRWV 280121C80',
      Quantity: '2',
      AssetType: 'OPT',
      PositionID: 'P1',
      AveragePrice: '1.10',
    },
  });

  const byDisplay = positions.getPosition({ account: 'A1', symbol: 'CRWV 280121C80' });
  const byInternal = positions.getPosition({ account: 'A1', symbol: 'CRWV280121C00080000' });
  assert.equal(byDisplay.get('Quantity'), '2');
  assert.equal(byInternal.get('Quantity'), '2');
  assert.equal(positions.clearPosition({ account: 'A1', symbol: 'CRWV280121C00080000' }), true);
  assert.equal(positions.getPosition({ account: 'A1', symbol: 'CRWV 280121C80' }), null);
});

test('positions refresh clears state only after an authoritative snapshot', async () => {
  const utils = loadUtils();
  const positions = loadExpressionModule('application/domain/ts/positions.js', {
    lib: { utils },
  });
  const position = { AccountID: 'A1', Symbol: 'MSFT', Quantity: '2' };
  positions.setPosition({ account: 'A1', symbol: 'MSFT', data: position });
  let response = { Errors: [] };
  const api = loadExpressionModule('application/api/account/positions.js', {
    domain: {
      ts: {
        clients: { getClient: async () => ({ tokens: { access: 'token' } }) },
        positions,
      },
    },
    lib: { utils, ts: { send: async () => response } },
  });

  await assert.rejects(api.method({ contracts: [{ account: 'A1', live: true }] }), /Invalid positions response/);
  assert.equal(positions.getPosition({ account: 'A1', symbol: 'MSFT' }).get('Quantity'), '2');

  response = { Errors: [{ Message: 'Unavailable' }], Positions: [] };
  await assert.rejects(api.method({ contracts: [{ account: 'A1', live: true }] }), /Positions refresh failed/);
  assert.equal(positions.getPosition({ account: 'A1', symbol: 'MSFT' }).get('Quantity'), '2');

  response = { Errors: [], Positions: [] };
  assert.equal((await api.method({ contracts: [{ account: 'A1', live: true }] })).length, 0);
  assert.equal(positions.getPosition({ account: 'A1', symbol: 'MSFT' }), null);
});

test('readOptionChain keeps structurally valid rows with missing quotes and greeks', async () => {
  const utils = loadUtils();
  const readOptionChain = loadExpressionModule('application/lib/ts/readOptionChain.js', {
    lib: { utils },
  });

  const option = readOptionChain({
    message: {
      Legs: [
        {
          Symbol: 'CRWV 280121P75',
          Expiration: '2028-01-21T00:00:00Z',
          OptionType: 'Put',
        },
      ],
    },
  });

  assert.ok(option);
  assert.equal(option.symbol_raw, 'CRWV280121P00075000');
  assert.equal(option.strike, '00075000');
  assert.equal(option.type, 'P');
  assert.equal(option.ask, null);
  assert.equal(option.bid, null);
  assert.equal(option.trade_price, null);
  assert.equal(option.delta, null);
  assert.equal(option.gamma, null);
  assert.equal(option.theta, null);
  assert.equal(option.vega, null);
});

test('quote snapshots reject failed or malformed responses and preserve partial null quotes', async () => {
  const traces = [];
  const utils = { ...loadUtils(), traceLog: (entry) => traces.push(entry) };
  let fetchResponse;
  const send = loadExpressionModule('application/lib/ts/send.js', { lib: { utils }, fetch: () => fetchResponse() });
  const readQuote = loadExpressionModule('application/lib/ts/readQuote.js', { lib: { utils } });
  const api = loadExpressionModule('application/api/marketdata/quotes.js', {
    DomainError: class DomainError extends Error {},
    domain: { ts: { clients: { getClient: async () => ({ tokens: { access: 'test' } }) } } },
    lib: { utils, ts: { send, readQuote } },
  });
  const request = { instruments: [{ symbol: 'MSFT' }, { symbol: 'AAPL' }] };
  for (const response of [
    new Response('gateway timeout', { status: 504 }),
    new TypeError('fetch failed'),
    {},
    { Quotes: [{ Symbol: 'MSFT', Bid: {} }] },
    { Quotes: [], Errors: [{ Symbol: 'MSFT' }] },
  ]) {
    traces.length = 0;
    fetchResponse = async () => {
      if (response instanceof Error) throw response;
      return response instanceof Response ? response : new Response(JSON.stringify(response));
    };
    await assert.rejects(api.method(request));
    for (const phase of ['ts.request.done', 'api.done']) {
      const trace = traces.find((entry) => entry.phase === phase);
      assert.equal(trace.extra.status, 'error');
      assert.ok(trace.extra.errorCount > 0);
    }
  }
  for (const partial of [true, false]) {
    traces.length = 0;
    fetchResponse = async () =>
      new Response(
        JSON.stringify({
          Quotes: partial ? [{ Symbol: 'MSFT', Bid: null, Ask: '0', PreviousClose: null }] : [],
          Errors: [{ Symbol: 'AAPL', Error: 'NoData', Message: 'no data available' }],
        }),
      );
    const rows = await api.method(request);
    assert.equal(Array.isArray(rows), true);
    assert.deepEqual(Object.keys(rows[0]), ['symbol', 'instrument', 'data', 'quote']);
    assert.equal(rows[0].quote.bid, null);
    assert.equal(rows[0].data.prev_close_price, null);
    assert.equal(rows[0].quote.ask, partial ? '0.00' : null);
    assert.equal(rows[1].quote.ask, null);
    assert.equal(rows[1].data.lp, null);
    const done = traces.find((entry) => entry.phase === 'api.done');
    assert.equal(done.extra.status, partial ? 'partial' : 'no_data');
    assert.equal(done.extra.errorCount, 1);
  }
});

test('marketdata quotes and order execution use the shared symbol formatter', async () => {
  const utils = loadUtils();
  const limitKey = 'limit_price';
  const readQuote = loadExpressionModule('application/lib/ts/readQuote.js', {
    lib: { utils },
  });
  const quotesApiCalls = [];
  const quotesApi = loadExpressionModule('application/api/marketdata/quotes.js', {
    DomainError: class DomainError extends Error {
      constructor(code) {
        super(code);
        this.code = code;
        this.name = 'DomainError';
      }
    },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({ tokens: { access: 'token' } }),
        },
      },
    },
    lib: {
      utils,
      ts: {
        send: async (payload) => {
          quotesApiCalls.push(payload);
          return {
            Errors: [],
            result: {
              Quotes: [
                {
                  Symbol: 'CRWV 280121C80',
                  Ask: '1.30',
                  AskSize: 1,
                  Bid: '1.20',
                  BidSize: 2,
                  Last: '1.25',
                  LastSize: 3,
                  TradeTime: '2028-01-21T10:00:00Z',
                  PreviousClose: '1.15',
                  Volume: 4,
                },
                {
                  Symbol: 'MSFT',
                  Ask: '10.30',
                  AskSize: 5,
                  Bid: '10.20',
                  BidSize: 6,
                  Last: '10.25',
                  LastSize: 7,
                  TradeTime: '2028-01-21T10:00:00Z',
                  PreviousClose: '10.15',
                  Volume: 8,
                },
              ],
            },
          };
        },
        readQuote,
      },
    },
  });

  const optionInstrument = { symbol: 'CRWV 280121C80' };
  optionInstrument['asset_category'] = 'OPT';
  const stockInstrument = { symbol: 'MSFT' };
  stockInstrument['asset_category'] = 'STK';

  const rows = await quotesApi.method({
    instruments: [optionInstrument, stockInstrument],
  });

  assert.equal(quotesApiCalls.length, 1);
  assert.equal(quotesApiCalls[0].endpoint[2], 'CRWV 280121C80,MSFT');
  assert.equal(rows[0].symbol, 'CRWV280121C00080000');
  assert.equal(rows[0].data.symbol, 'CRWV280121C00080000');
  assert.equal(rows[1].symbol, 'MSFT');

  const orderCalls = [];
  const orderApi = loadExpressionModule('application/api/orderexecution/order.js', {
    lib: {
      utils,
      ts: {
        placeorder: async (payload) => {
          orderCalls.push(payload);
          return { Orders: [{ Status: 'OK' }] };
        },
      },
    },
    api: {
      account: {
        positions: async () => [],
      },
    },
  });

  await orderApi.method({
    contract: { account: 'A1', live: true },
    instrument: { symbol: 'CRWV280121C00080000', type: 'OPT' },
    qty: 1,
    type: 'Limit',
    tif: 'GTC',
    [limitKey]: '1.25',
  });

  assert.equal(orderCalls.length, 1);
  assert.equal(orderCalls[0].data.Symbol, 'CRWV 280121C80');
});

test('placeorder normalizes instrument type before getAction for option closes', async () => {
  const utils = loadUtils();
  const sendCalls = [];
  const placeorder = loadExpressionModule('application/lib/ts/placeorder.js', {
    domain: {
      ts: {
        positions: {
          getPosition: () => {
            const position = new Map();
            position.set('Quantity', '2');
            return position;
          },
          clearPosition: () => {},
        },
        clients: {
          getClient: async () => ({
            tokens: { access: 'token' },
          }),
        },
      },
    },
    lib: {
      utils,
      ts: {
        send: async (payload) => {
          sendCalls.push(payload);
          return { Orders: [{ Status: 'OK' }] };
        },
      },
    },
  });

  const optionInstrument = { symbol: 'CRWV280121C00080000' };
  optionInstrument['asset_category'] = 'OPT';

  await placeorder({
    data: {
      AccountID: 'A1',
      Symbol: 'CRWV 280121C80',
      OrderType: 'Limit',
      TimeInForce: { Duration: 'GTC' },
      Route: 'Intelligent',
    },
    qty: -1,
    instrument: optionInstrument,
    live: true,
  });

  assert.equal(sendCalls.length, 1);
  assert.equal(sendCalls[0].data.TradeAction, 'SELLTOCLOSE');
});

test('placeorder keeps broker position after accepted and rejected full-close submissions', async () => {
  const utils = loadUtils();
  const responses = [{ Orders: [{ Status: 'OK' }] }, { Orders: [{ Error: 'FAILED', Message: 'Order rejected.' }] }];

  for (const response of responses) {
    let clears = 0;
    const placeorder = loadExpressionModule('application/lib/ts/placeorder.js', {
      domain: {
        ts: {
          positions: {
            getPosition: () => new Map([['Quantity', '2']]),
            clearPosition: () => clears++,
          },
          clients: { getClient: async () => ({ tokens: { access: 'token' } }) },
        },
      },
      lib: {
        utils,
        ts: { send: async () => response },
      },
    });

    assert.equal(
      await placeorder({
        data: {
          AccountID: 'A1',
          Symbol: 'MSFT',
          OrderType: response.Orders[0].Status === 'OK' ? 'Limit' : 'StopMarket',
          TimeInForce: { Duration: 'GTC' },
          Route: 'Intelligent',
        },
        qty: -2,
        instrument: { symbol: 'MSFT', type: 'STK' },
        live: true,
      }),
      response,
    );
    assert.equal(clears, 0);
  }
});

test('order refreshes positions once and recalculates stock and option close actions', async () => {
  const utils = loadUtils();
  const cases = [
    {
      instrument: { symbol: 'MSFT', type: 'STK' },
      qty: 1,
      initial: -2,
      position: null,
      message: 'You are short 0 shares!',
      actions: ['BUYTOCOVER', 'Buy'],
    },
    {
      instrument: { symbol: 'MSFT', type: 'STK' },
      qty: -1,
      initial: 2,
      position: null,
      message: 'You are long 0 shares!',
      actions: ['Sell', 'SELLSHORT'],
      topLevel: true,
    },
    { instrument: { symbol: 'MSFT', type: 'STK' }, qty: -1, position: 2, actions: ['SELLSHORT', 'Sell'] },
    { instrument: { symbol: 'MSFT', type: 'STK' }, qty: 1, position: -2, actions: ['Buy', 'BUYTOCOVER'] },
    {
      instrument: { symbol: 'CRWV280121C00080000', type: 'OPT' },
      qty: 1,
      position: -2,
      actions: ['BUYTOOPEN', 'BUYTOCLOSE'],
      topLevel: true,
    },
    { instrument: { symbol: 'CRWV280121C00080000', type: 'OPT' }, qty: -1, position: 2, actions: ['SELLTOOPEN', 'SELLTOCLOSE'] },
  ];

  for (const item of cases) {
    let current = item.initial ? new Map([['Quantity', String(item.initial)]]) : null;
    let refreshes = 0;
    const actions = [];
    const positions = {
      getPosition: () => current,
      clearPosition: () => {},
    };
    const placeorder = loadExpressionModule('application/lib/ts/placeorder.js', {
      domain: {
        ts: {
          positions,
          clients: { getClient: async () => ({ tokens: { access: 'token' } }) },
        },
      },
      lib: {
        utils,
        ts: {
          send: async ({ data }) => {
            actions.push(data.TradeAction);
            if (actions.length === 1) {
              const failure = { Message: item.message || 'Order failed. Reason: You are long this position.' };
              return item.topLevel ? { Errors: [failure] } : { Orders: [{ Error: 'FAILED', ...failure }] };
            }
            return { Orders: [{ Status: 'OK' }] };
          },
        },
      },
    });
    const order = loadExpressionModule('application/api/orderexecution/order.js', {
      DomainError: class DomainError extends Error {},
      lib: { utils, ts: { placeorder } },
      api: {
        account: {
          positions: async () => {
            refreshes++;
            current = item.position === null ? null : new Map([['Quantity', String(item.position)]]);
            return [];
          },
        },
      },
    });

    await order.method({
      contract: { account: 'A1', live: true },
      instrument: item.instrument,
      qty: item.qty,
      type: 'Market',
    });

    assert.deepEqual(actions, item.actions);
    assert.equal(refreshes, 1);
  }
});

test('order recovery is bounded and excludes broker capacity, locate, and tick restrictions', async () => {
  const utils = loadUtils();
  const existingBuyOrders = 'Order failed. Reason: Boxed positions are not permitted. There are existing orders to buy.';
  const existingSellOrders = existingBuyOrders.replace('to buy', 'to sell');
  const staleFailure = { Error: 'FAILED', Message: 'You are long 0 shares!' };
  const responses = [
    { Orders: [{ Error: 'FAILED', Message: 'Order failed. Reason: Existing working orders use all available closing capacity.' }] },
    { Orders: [{ Error: 'FAILED', Message: 'Order failed. Reason: You are long 200 shares with 200 remaining on sell orders!' }] },
    { Errors: [{ Message: 'Order failed. Reason: You are short 200 shares with 200 remaining on buy orders!' }] },
    { Orders: [{ Error: 'FAILED', Message: existingBuyOrders }] },
    { Errors: [{ Message: existingSellOrders }] },
    { Error: 'FAILED', Message: existingBuyOrders, Orders: [staleFailure] },
    { Error: 'FAILED', Message: existingSellOrders, Errors: [staleFailure] },
    { Error: 'UNKNOWN', Message: 'Unexpected broker response', Errors: [staleFailure] },
    { Orders: [{ OrderID: 'O1', Message: 'Order sent' }, staleFailure], Errors: [staleFailure] },
    { Orders: [{ Error: 'FAILED', Message: 'SL0350 Security not easy to borrow. Short Locate is required.' }] },
    { Orders: [{ Error: 'FAILED', Message: 'Order failed. Reason: Invalid price increment.' }] },
  ];

  for (const response of responses) {
    let calls = 0;
    let refreshes = 0;
    const order = loadExpressionModule('application/api/orderexecution/order.js', {
      DomainError: class DomainError extends Error {},
      lib: {
        utils,
        ts: {
          placeorder: async () => {
            calls++;
            return response;
          },
        },
      },
      api: { account: { positions: async () => refreshes++ } },
    });

    const result = await order.method({
      contract: { account: 'A1', live: true },
      instrument: { symbol: 'MSFT', type: 'STK' },
      qty: -1,
      type: 'Market',
    });

    assert.equal(calls, 1);
    assert.equal(refreshes, 0);
    assert.equal(result, response);
  }

  let calls = 0;
  let refreshes = 0;
  const order = loadExpressionModule('application/api/orderexecution/order.js', {
    DomainError: class DomainError extends Error {},
    lib: {
      utils,
      ts: {
        placeorder: async () => {
          calls++;
          return { Orders: [staleFailure] };
        },
      },
    },
    api: { account: { positions: async () => refreshes++ } },
  });

  await order.method({
    contract: { account: 'A1', live: true },
    instrument: { symbol: 'MSFT', type: 'STK' },
    qty: -1,
    type: 'Market',
  });

  assert.equal(calls, 2);
  assert.equal(refreshes, 1);
});

test('order defensively reads TradeStation response collections', async () => {
  const utils = loadUtils();
  for (const response of [null, {}, { Orders: null, Errors: null }, { Errors: [{ Message: 'transport detail' }] }]) {
    let refreshes = 0;
    const order = loadExpressionModule('application/api/orderexecution/order.js', {
      DomainError: class DomainError extends Error {},
      lib: { utils, ts: { placeorder: async () => response } },
      api: { account: { positions: async () => refreshes++ } },
    });

    assert.equal(
      await order.method({
        contract: { account: 'A1', live: true },
        instrument: { symbol: 'MSFT', type: 'STK' },
        qty: 1,
        type: 'Market',
      }),
      response,
    );
    assert.equal(refreshes, 0);
  }
});

test('order validates required prices and preserves finite numeric strings', async () => {
  class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
  }
  const utils = loadUtils();
  const limitKey = 'limit_price';
  const stopKey = 'stop_price';
  const calls = [];
  const order = loadExpressionModule('application/api/orderexecution/order.js', {
    DomainError,
    lib: {
      utils,
      ts: {
        placeorder: async (payload) => {
          calls.push(payload);
          return { Orders: [{ Status: 'OK' }] };
        },
      },
    },
    api: { account: { positions: async () => [] } },
  });
  const base = {
    contract: { account: 'A1', live: true },
    instrument: { symbol: 'MSFT', type: 'STK' },
    qty: 1,
  };
  const invalid = [
    { type: 'Limit', code: 'ELIMITPRICE' },
    { type: 'StopMarket', code: 'ESTOPPRICE' },
    { type: 'StopLimit', [stopKey]: '10.5', code: 'ELIMITPRICE' },
    { type: 'StopLimit', [limitKey]: '10.25', code: 'ESTOPPRICE' },
    { type: 'Limit', [limitKey]: 'not-a-number', code: 'ELIMITPRICE' },
  ];

  for (const item of invalid) {
    const result = await order.method({ ...base, ...item });
    assert(result instanceof DomainError);
    assert.equal(result.code, item.code);
  }
  assert.equal(calls.length, 0);

  await order.method({ ...base, type: 'Limit', [limitKey]: '10.25' });
  await order.method({ ...base, type: 'StopMarket', [stopKey]: '10.50' });
  await order.method({ ...base, type: 'StopLimit', [limitKey]: '10.25', [stopKey]: '10.50' });
  await order.method({ ...base, type: 'Market' });

  assert.equal(calls[0].data.LimitPrice, '10.25');
  assert.equal(calls[1].data.StopPrice, '10.50');
  assert.equal(calls[2].data.LimitPrice, '10.25');
  assert.equal(calls[2].data.StopPrice, '10.50');
  assert.equal(calls.length, 4);
});

test('order rejects invalid quantities before submission and preserves signed integer strings', async () => {
  class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
  }
  const calls = [];
  const order = loadExpressionModule('application/api/orderexecution/order.js', {
    DomainError,
    lib: {
      utils: loadUtils(),
      ts: {
        placeorder: async (payload) => {
          calls.push(payload);
          return { Orders: [{ Status: 'OK' }] };
        },
      },
    },
    api: { account: { positions: async () => [] } },
  });
  const base = {
    contract: { account: 'A1', live: true },
    instrument: { symbol: 'MSFT', type: 'STK' },
    type: 'Market',
  };

  assert.equal(order.errors.EQUANTITY, 'A finite non-zero integer quantity is required');
  for (const qty of [0, -0, '', ' ', 'invalid', Infinity, -Infinity, NaN, 1.5, '1.5', null, undefined]) {
    const result = await order.method({ ...base, qty });
    assert(result instanceof DomainError);
    assert.equal(result.code, 'EQUANTITY');
  }
  assert.equal(calls.length, 0);

  await order.method({ ...base, qty: '2' });
  await order.method({ ...base, qty: '-3' });

  assert.deepEqual(
    calls.map(({ qty }) => qty),
    [2, -3],
  );
});

test('stream matrix rejects empty or malformed instruments and uses the first valid instrument', async () => {
  const utils = loadUtils();
  const DomainError = class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
      this.name = 'DomainError';
    }
  };
  let buildStreamKeyArgs = null;
  let subscribeArgs = null;

  const matrixApi = loadExpressionModule('application/api/stream/matrix.js', {
    DomainError,
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: (args) => {
              buildStreamKeyArgs = args;
              return 'matrix-key';
            },
          }),
        },
        streams: {
          subscribe: async (args) => {
            subscribeArgs = args;
            return { ok: true };
          },
        },
      },
    },
    lib: { utils },
  });

  const emptyResult = await matrixApi.method({ instruments: [] });
  assert.ok(emptyResult instanceof DomainError);
  assert.equal(emptyResult.code, 'EINSTRUMENTS');

  const malformedResult = await matrixApi.method({ instruments: [{}] });
  assert.ok(malformedResult instanceof DomainError);
  assert.equal(malformedResult.code, 'EINSTRUMENTS');

  const invalidFirst = await matrixApi.method({
    instruments: [{ symbol: '' }, { symbol: 'CRWV 280121C80' }],
  });

  assert.equal(invalidFirst.ok, true);
  assert.ok(buildStreamKeyArgs);
  assert.equal(buildStreamKeyArgs.symbol, 'CRWV 280121C80');
  assert.ok(subscribeArgs);
  assert.equal(subscribeArgs.key, 'matrix-key');
  assert.equal(subscribeArgs.metadata.symbol, 'CRWV 280121C80');
  assert.equal(typeof subscribeArgs.start, 'function');
  assert.equal(subscribeArgs.metadata.owner, 'metaterminal');
});

test('stream matrix emits canonical levelII packets while routing by tsSymbol', async () => {
  const utils = loadUtils();
  let streamMatrixArgs = null;
  let emitted = null;

  const matrixApi = loadExpressionModule('application/api/stream/matrix.js', {
    DomainError: class DomainError extends Error {
      constructor(code) {
        super(code);
        this.code = code;
        this.name = 'DomainError';
      }
    },
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: () => 'matrix-key',
            streamMatrix: async (args) => {
              streamMatrixArgs = args;
              await args.onData({ AskSize: 2, BidSize: 0, Price: 12.34 });
              return 'registered-key';
            },
            stopStoredStream: async () => {},
          }),
        },
        streams: {
          subscribe: async ({ start }) => {
            await start({
              notifyError: () => {},
              emit: (eventName, payload) => {
                emitted = { eventName, payload };
              },
            });
            return { ok: true };
          },
        },
      },
    },
    lib: { utils },
  });

  await matrixApi.method({
    instruments: [{ symbol: 'CRWV 280121C80' }],
  });

  assert.ok(streamMatrixArgs);
  assert.equal(streamMatrixArgs.endpoint.join('/'), 'stream/matrix/changes/CRWV 280121C80');
  assert.equal(streamMatrixArgs.symbol, 'CRWV 280121C80');
  assert.ok(emitted);
  assert.equal(emitted.eventName, 'stream/levelII');
  assert.equal(emitted.payload.instrument.symbol, 'CRWV280121C00080000');
  assert.equal(emitted.payload.instrument.asset_category, 'OPT');
  assert.equal(emitted.payload.instrument.source, 'TS');
  assert.equal(emitted.payload.instrument.listing_exchange, 'TS');
  assert.equal(emitted.payload.instrument.currency, 'USD');
  assert.equal(emitted.payload.symbol, undefined);
  assert.equal(emitted.payload.type, 'ask');
  assert.equal(emitted.payload.size, 2);
});

test('matrix NO_DATA reaches subscribers and cleans startup and active upstreams', async () => {
  for (const [symbol, startup] of [
    ['NBIS 261023P190', true],
    ['PINS 270115C22', false],
  ]) {
    const timers = new Set();
    const globals = {
      setTimeout: (fn) => {
        const timer = { fn };
        timers.add(timer);
        return timer;
      },
      clearTimeout: (timer) => timers.delete(timer),
    };
    const utils = loadUtils();
    let deliver = null;
    const packet = { Error: 'Failed', Message: 'rpc error: code = InvalidArgument desc = no data available', Symbol: symbol };
    const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
      ...globals,
      lib: { utils },
      fetch: async () => ({
        ok: true,
        body: {
          getReader: () => ({
            read: () =>
              new Promise((resolve) => {
                deliver = () => resolve({ done: false, value: new TextEncoder().encode(`${JSON.stringify(packet)}\n`) });
                if (startup) deliver();
              }),
          }),
        },
      }),
    });
    const factory = loadExpressionModule('application/domain/ts/client.js', { lib: { utils, ts: { stream: streamFactory } } });
    const tsClient = await factory();
    const streams = loadExpressionModule('application/domain/ts/streams.js', { ...globals, lib: makeLib() });
    const client = new EventEmitter();
    const events = [];
    client.on('stream/error', (payload) => events.push(payload));
    const matrixApi = loadExpressionModule('application/api/stream/matrix.js', {
      DomainError: class DomainError extends Error {},
      context: { client },
      domain: { ts: { clients: { getClient: async () => tsClient }, streams } },
      lib: { utils },
    });
    const result = await matrixApi.method({ instruments: [{ symbol }] });
    if (!startup) deliver();
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.streamKey, result.streamKey);
    assert.equal(event.kind, 'matrix');
    assert.equal(event.metadata.symbol, symbol);
    assert.equal(event.state, 'failed');
    assert.equal(event.active, false);
    assert.equal(event.resubscribeRequired, true);
    assert.equal(event.terminal, true);
    assert.equal(event.retryable, false);
    assert.equal(event.error.code, 'NO_DATA');
    assert.equal(event.error.classification, 'no_data');
    assert.equal(event.error.streamStopped, true);
    assert.equal(streams.getBucket({ kind: 'matrix' }).size, 0);
    assert.equal(Object.keys(tsClient.streams.matrix).length, 0);
    assert.equal(streams.clients.size, 0);
    assert.equal(client.listenerCount('close'), 0);
    assert.equal(timers.size, 0);
  }
});

test('stream matrix permanent reconnect error cleans managed and stored state', async () => {
  const utils = loadUtils();
  const streams = loadExpressionModule('application/domain/ts/streams.js', { lib: makeLib() });
  const client = new EventEmitter();
  let handlers = null;
  let stored = true;
  const tsClient = {
    buildStreamKey: () => 'matrix-key',
    streamMatrix: async (args) => {
      handlers = args;
      return 'matrix-key';
    },
    stopStoredStream: async () => {
      stored = false;
    },
  };
  const matrixApi = loadExpressionModule('application/api/stream/matrix.js', {
    DomainError: class DomainError extends Error {},
    context: { client },
    domain: { ts: { clients: { getClient: async () => tsClient }, streams } },
    lib: { utils },
  });

  await matrixApi.method({ instruments: [{ symbol: 'TSLA' }] });
  assert.ok(streams.getEntry({ kind: 'matrix', key: 'matrix-key' }));
  const error = Object.assign(new Error('Forbidden'), {
    classification: 'forbidden',
    permanent: true,
    terminal: true,
    streamStopped: true,
  });
  handlers.onError(error);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(streams.getEntry({ kind: 'matrix', key: 'matrix-key' }), null);
  assert.equal(stored, false);
  assert.equal(client.listenerCount('close'), 0);
  assert.equal(streams.matrixQueue.length, 0);
  assert.equal(streams.matrixProbe, null);
});

test('stream quotes keeps batch keys stable and guards public input', async () => {
  const utils = loadUtils();
  const readQuote = loadExpressionModule('application/lib/ts/readQuote.js', {
    lib: { utils },
  });
  const DomainError = class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
      this.name = 'DomainError';
    }
  };
  let subscribeArgs = null;
  let streamQuotesArgs = null;
  let unsubscribeArgs = null;
  let touchArgs = null;
  let emitted = null;

  const quotesApi = loadExpressionModule('application/api/stream/quotes.js', {
    DomainError,
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            streamQuotes: async (args) => {
              streamQuotesArgs = args;
              await args.onData({
                Symbol: 'CRWV 280121C80',
                Ask: '1.30',
                AskSize: 1,
                Bid: '1.20',
                BidSize: 2,
                Last: '1.25',
                LastSize: 3,
                TradeTime: '2028-01-21T10:00:00Z',
                PreviousClose: '1.15',
                Volume: 4,
              });
              return 'quotes-registered-key';
            },
            stopStoredStream: async () => {},
          }),
        },
        streams: {
          subscribe: async (args) => {
            subscribeArgs = args;
            await args.start({
              notifyError: () => {},
              emit: (eventName, payload) => {
                emitted = { eventName, payload };
              },
            });
            return { ok: true };
          },
          unsubscribe: async (args) => {
            unsubscribeArgs = args;
            return { ok: true, kind: args.kind, streamKey: args.key, removed: true };
          },
          touch: async (args) => {
            touchArgs = args;
            return { ok: true, kind: args.kind, streamKey: args.key, active: true };
          },
        },
      },
    },
    lib: {
      utils,
      ts: {
        readQuote,
      },
    },
  });

  const emptyResult = await quotesApi.method({ instruments: null });
  assert.ok(emptyResult instanceof DomainError);
  assert.equal(emptyResult.code, 'EINSTRUMENTS');

  const invalidAction = await quotesApi.method({ action: 'restart', instruments: [] });
  assert.ok(invalidAction instanceof DomainError);
  assert.equal(invalidAction.code, 'EACTION');

  const subscribeResult = await quotesApi.method({
    instruments: [{ symbol: 'MSFT' }, { symbol: 'CRWV 280121C80' }, { symbol: 'MSFT' }],
  });

  assert.deepEqual(subscribeResult, { ok: true });
  assert.ok(subscribeArgs);
  assert.equal(subscribeArgs.key, 'CRWV 280121C80,MSFT');
  assert.ok(streamQuotesArgs);
  assert.equal(streamQuotesArgs.endpoint.join('/'), 'marketdata/stream/quotes/CRWV 280121C80,MSFT');
  assert.equal(streamQuotesArgs.trace.scope, 'stream/quotes');
  assert.ok(emitted);
  assert.equal(emitted.eventName, 'stream/quote');
  assert.equal(emitted.payload.instrument.symbol, 'CRWV280121C00080000');
  assert.equal(emitted.payload.instrument.asset_category, 'OPT');
  assert.equal(emitted.payload.instrument.source, 'TS');
  assert.equal(emitted.payload.instrument.listing_exchange, 'TS');
  assert.equal(emitted.payload.instrument.currency, 'USD');
  assert.equal(emitted.payload.data.symbol, undefined);
  assert.equal(emitted.payload.symbol, undefined);

  const unsubscribeResult = await quotesApi.method({
    instruments: null,
    action: 'unsubscribe',
    streamKey: 'quotes-key',
  });

  assert.deepEqual(unsubscribeResult, { ok: true, kind: 'quotes', streamKey: 'quotes-key', removed: true });
  assert.ok(unsubscribeArgs);
  assert.equal(unsubscribeArgs.key, 'quotes-key');

  const touchResult = await quotesApi.method({
    instruments: [],
    action: 'touch',
    streamKey: 'quotes-key',
  });

  assert.deepEqual(touchResult, { ok: true, kind: 'quotes', streamKey: 'quotes-key', active: true });
  assert.ok(touchArgs);
  assert.equal(touchArgs.key, 'quotes-key');
});

test('stream addBarchart normalizes symbol contract and rejects empty symbol', async () => {
  const utils = loadUtils();
  const DomainError = class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
      this.name = 'DomainError';
    }
  };
  let buildStreamKeyArgs = null;
  let streamChartsArgs = null;

  const barchartApi = loadExpressionModule('application/api/stream/addBarchart.js', {
    DomainError,
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: (args) => {
              buildStreamKeyArgs = args;
              return 'charts-key';
            },
            streamCharts: async (args) => {
              streamChartsArgs = args;
              return 'charts-registered-key';
            },
            stopStoredStream: async () => {},
          }),
        },
        streams: {
          subscribe: async (args) => {
            await args.start({
              notifyError: () => {},
              emit: () => {},
            });
            return { ok: true };
          },
          unsubscribe: async () => ({ ok: true }),
          touch: async () => ({ ok: true }),
        },
      },
    },
    lib: { utils },
  });

  const invalidResult = await barchartApi.method({ symbol: '   ' });
  assert.ok(invalidResult instanceof DomainError);
  assert.equal(invalidResult.code, 'ESYMBOL');

  const subscribeResult = await barchartApi.method({
    symbol: 'CRWV280121C00080000',
    period: 3600,
    limit: 100,
  });

  assert.deepEqual(subscribeResult, { ok: true });
  assert.ok(buildStreamKeyArgs);
  assert.equal(buildStreamKeyArgs.symbol, 'CRWV 280121C80');
  assert.ok(streamChartsArgs);
  assert.equal(streamChartsArgs.endpoint.join('/'), 'marketdata/stream/barcharts/CRWV 280121C80');
  assert.equal(streamChartsArgs.symbol, 'CRWV 280121C80');
  assert.equal(streamChartsArgs.data.interval, '60');
  assert.equal(streamChartsArgs.data.unit, 'Minute');
  assert.equal(streamChartsArgs.data.barsback, '100');
  assert.equal(streamChartsArgs.data.sessiontemplate, 'USEQ24Hour');
  assert.equal((await barchartApi.method({ symbol: 'CRWV280121C00080000', streamKey: 'another-subscription' })).code, 'ESTREAMKEY');
});

test('stream addBarchart preserves raw TS bars and rejects malformed and control packets', async () => {
  const utils = loadUtils();
  const events = [];
  let onData = null;
  const bar = Object.freeze({
    Open: '1.25',
    High: '1.50',
    Low: '1.10',
    Close: '1.40',
    Epoch: 1792159200000,
    TimeStamp: '2026-10-16T14:00:00Z',
    IsRealtime: true,
    IsEndOfHistory: false,
    OpenInterest: '17',
  });

  const barchartApi = loadExpressionModule('application/api/stream/addBarchart.js', {
    DomainError: class DomainError extends Error {
      constructor(code) {
        super(code);
        this.code = code;
        this.name = 'DomainError';
      }
    },
    context: { client: {} },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: () => 'charts-key',
            streamCharts: async (args) => {
              onData = args.onData;
              return 'charts-registered-key';
            },
            stopStoredStream: async () => {},
          }),
        },
        streams: {
          subscribe: async ({ start }) => {
            await start({
              notifyError: () => {},
              emit: (eventName, payload) => {
                events.push({ eventName, payload });
              },
            });
            return { ok: true };
          },
          unsubscribe: async () => ({ ok: true }),
          touch: async () => ({ ok: true }),
        },
      },
    },
    lib: { utils },
  });

  const result = await barchartApi.method({
    symbol: 'RDW 270115C10',
    period: '3600',
    limit: 100,
  });

  assert.deepEqual(result, { ok: true });
  onData(bar);
  const emitted = events[0];
  assert.ok(emitted);
  assert.equal(emitted.eventName, 'stream/barchart');
  assert.equal(emitted.payload.streamKey, 'charts-key');
  assert.equal(emitted.payload.period, 3600);
  assert.equal(emitted.payload.bar, bar);
  assert.equal(Object.hasOwn(emitted.payload.bar, 'TotalVolume'), false);
  assert.equal(emitted.payload.instrument.symbol, 'RDW270115C00010000');
  assert.equal(emitted.payload.instrument.asset_category, 'OPT');
  assert.equal(emitted.payload.instrument.source, 'TS');
  assert.equal(emitted.payload.instrument.listing_exchange, 'TS');
  assert.equal(emitted.payload.instrument.currency, 'USD');
  assert.equal(emitted.payload.symbol, undefined);
  const zeroVolumeBar = Object.freeze({ ...bar, Open: 0, High: 0, Low: 0, Close: 0, TotalVolume: '0' });
  onData(zeroVolumeBar);
  assert.equal(events[1].payload.bar, zeroVolumeBar);

  for (const packet of [null, [], 'bar', {}, { Open: 1 }, { StreamStatus: 'GoAway' }, { Heartbeat: 1 }]) onData(packet);
  for (const field of ['Open', 'High', 'Low', 'Close', 'Epoch']) {
    const missing = { ...bar };
    delete missing[field];
    onData(missing);
    for (const value of [null, '', ' ', true, [], {}, 'NaN', NaN, Infinity]) onData({ ...bar, [field]: value });
  }
  for (const Epoch of [0, -1, 1.5, '1792159200000', Number.MAX_SAFE_INTEGER + 1]) onData({ ...bar, Epoch });
  for (const control of [{ StreamStatus: 'Unknown' }, { Error: 'NO_DATA' }, { Heartbeat: 0 }, { Status: 'Unknown' }]) {
    onData({ ...bar, ...control });
  }
  assert.equal(events.length, 2);
});

test('stream addBarchart owns exact keys and manages recovery and permanent errors', async () => {
  const utils = loadUtils();
  const timers = new Map();
  const connections = [];
  let clock = 0;
  const globals = {
    setTimeout: (fn, delay) => {
      const timer = { fn, at: clock + delay };
      timers.set(timer, timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
  };
  const flush = async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  };
  const streamFactory = loadExpressionModule('application/lib/ts/stream.js', {
    ...globals,
    lib: { utils },
    fetch: async (url, { signal }) => {
      const connection = { url, signal, deliver: null };
      connections.push(connection);
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: () =>
              new Promise((resolve) => {
                connection.deliver = (packet) => resolve({ done: false, value: new TextEncoder().encode(`${JSON.stringify(packet)}\n`) });
              }),
          }),
        },
      };
    },
  });
  const factory = loadExpressionModule('application/domain/ts/client.js', { lib: { utils, ts: { stream: streamFactory } } });
  const tsClient = await factory();
  const streams = loadExpressionModule('application/domain/ts/streams.js', { ...globals, lib: makeLib() });
  const client = new EventEmitter();
  const otherClient = new EventEmitter();
  const errors = [];
  const statuses = [];
  const bars = [];
  client.on('stream/error', (payload) => errors.push(payload));
  client.on('stream/status', (payload) => statuses.push(payload));
  client.on('stream/barchart', (payload) => bars.push(payload));
  const apiFor = (subscriber) =>
    loadExpressionModule('application/api/stream/addBarchart.js', {
      DomainError: class DomainError extends Error {
        constructor(code) {
          super(code);
          this.code = code;
        }
      },
      context: { client: subscriber },
      domain: { ts: { clients: { getClient: async () => tsClient }, streams } },
      lib: { utils },
    });
  const api = apiFor(client);
  const otherApi = apiFor(otherClient);
  try {
    const first = await api.method({ symbol: 'RDW 270115C10', period: 3600 });
    const key = first.streamKey;
    const duplicate = await api.method({ symbol: 'RDW270115C00010000', period: '3600', streamKey: key });
    await otherApi.method({ symbol: 'RDW 270115C10', period: 3600 });
    assert.equal(duplicate.streamKey, key);
    assert.equal(duplicate.created, false);
    assert.equal(connections.length, 1);
    assert.equal((await api.method({ symbol: 'RDW 270115C10', period: 60, streamKey: key })).code, 'ESTREAMKEY');
    const second = await api.method({ symbol: 'TSLA 270115C400', period: 60 });
    assert.notEqual(second.streamKey, key);
    assert.equal(connections.length, 2);
    assert.equal((await otherApi.method({ action: 'unsubscribe', streamKey: key })).removed, true);
    assert.equal(connections[0].signal.aborted, false);
    assert.equal((await otherApi.method({ action: 'unsubscribe', streamKey: key })).removed, false);
    assert.equal((await api.method({ action: 'touch', streamKey: key })).active, true);

    connections[0].deliver({ StreamStatus: 'GoAway' });
    await flush();
    const recovering = await api.method({ action: 'touch', streamKey: key });
    assert.equal(recovering.recovering, true);
    assert.equal(recovering.resubscribeRequired, false);
    assert.equal(statuses.at(-1).terminal, false);
    assert.equal(errors.length, 0);
    clock += 10000;
    for (const timer of Array.from(timers.values())) {
      if (timer.at <= clock && timers.delete(timer)) await timer.fn();
    }
    assert.equal(connections.length, 3);
    assert.equal((await api.method({ action: 'touch', streamKey: key })).active, true);
    assert.equal(statuses.at(-1).state, 'active');
    const bar = { Open: '10', High: '12', Low: '9', Close: '11', Epoch: 1792159200000, TotalVolume: '0' };
    connections[1].deliver(bar);
    connections[2].deliver(bar);
    await flush();
    assert.equal(bars.length, 2);
    assert.equal(bars.find((event) => event.streamKey === key).period, 3600);
    const tsla = bars.find((event) => event.streamKey === second.streamKey);
    assert.equal(tsla.period, 60);
    assert.equal(tsla.instrument.symbol, 'TSLA270115C00400000');
    assert.equal(tsla.instrument.source, 'TS');
    assert.deepEqual(tsla.bar, bar);

    for (const packet of [
      { Error: 'NO_DATA' },
      { Error: 'Failed', Message: 'rpc error: code = InvalidArgument desc = no data available' },
      { Error: 'INVALID SYMBOL', Message: 'bad symbol' },
    ]) {
      const subscription = await api.method({ symbol: 'RDW 270115C10', period: 3600 });
      connections.at(-1).deliver(packet);
      await flush();
      assert.equal(errors.at(-1).streamKey, subscription.streamKey);
      assert.equal(errors.at(-1).terminal, true);
      assert.equal(errors.at(-1).error.reconnectable, false);
      assert.equal(errors.at(-1).error.code, packet.Error === 'INVALID SYMBOL' ? 'INVALID SYMBOL' : 'NO_DATA');
      assert.equal((await api.method({ action: 'touch', streamKey: subscription.streamKey })).active, false);
      assert.equal((await api.method({ action: 'unsubscribe', streamKey: subscription.streamKey })).removed, false);
      assert.equal((await api.method({ action: 'touch', streamKey: second.streamKey })).active, true);
      const count = connections.length;
      clock += 10000;
      for (const timer of Array.from(timers.values())) {
        if (timer.at <= clock && timers.delete(timer)) await timer.fn();
      }
      assert.equal(connections.length, count);
    }
    assert.equal(errors.length, 3);
    assert.equal((await api.method({ action: 'unsubscribe', streamKey: second.streamKey })).removed, true);
    assert.equal((await api.method({ action: 'unsubscribe', streamKey: second.streamKey })).removed, false);
    assert.equal(connections[1].signal.aborted, true);
  } finally {
    await streams.unsubscribeAll({ client });
    await streams.unsubscribeAll({ client: otherClient });
  }
  assert.equal(timers.size, 0);
  assert.equal(client.listenerCount('close'), 0);
  assert.equal(otherClient.listenerCount('close'), 0);
});

test('stream optionChain emits root instrument payload while preserving chain symbols', async () => {
  const utils = loadUtils();
  const debugCalls = [];
  let emitted = null;
  let now = 0;
  let streamChainsArgs = null;
  const timers = [];
  let stopHandle = null;

  const optionChain = loadExpressionModule('application/lib/stream/optionChain.js', {
    Date: {
      now: () => now,
    },
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
    console: {
      debug: (...args) => debugCalls.push(args),
      error: () => {},
      info: () => {},
      warn: () => {},
    },
    lib: {
      utils,
      ts: {
        readOptionChain: loadExpressionModule('application/lib/ts/readOptionChain.js', {
          lib: { utils },
        }),
      },
    },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: () => 'chains-key',
            streamChains: async (args) => {
              streamChainsArgs = args;
              await args.onData({
                Legs: [
                  {
                    Symbol: 'CRWV280121C00080000',
                    Expiration: '2028-01-19T00:00:00Z',
                    OptionType: 'Call',
                  },
                ],
                Ask: '1.30',
                AskSize: 1,
                Bid: '1.20',
                BidSize: 2,
                Delta: '0.1',
                Gamma: '0.2',
                PreviousClose: '1.15',
                DailyOpenInterest: 10,
                TheoreticalValue: '1.25',
                Theta: '0.3',
                Last: '1.10',
                Vega: '0.4',
                ImpliedVolatility: '0.5',
                Volume: 11,
              });
              await args.onData({
                Legs: [{ Symbol: 'CRWV 280121P75', Expiration: '2028-01-19T00:00:00Z', OptionType: 'Put' }],
              });
              return 'chains-registered-key';
            },
            stopStoredStream: async () => {},
          }),
        },
        streams: {
          subscribe: async ({ start }) => {
            stopHandle = await start({
              emit: (eventName, payload) => {
                if (!emitted) emitted = { eventName, payload };
              },
              notifyError: () => {},
            });
            return { ok: true };
          },
          unsubscribe: async () => ({ ok: true }),
          touch: async () => ({ ok: true }),
        },
      },
    },
  });

  const result = await optionChain({
    client: {},
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'CRWV'],
    symbol: 'CRWV',
    data: {
      strikeProximity: 2,
      optionType: 'All',
    },
  });

  assert.deepEqual(result, { ok: true });
  assert.ok(streamChainsArgs);
  assert.equal(streamChainsArgs.endpoint.join('/'), 'marketdata/stream/options/chains/CRWV');
  assert.ok(emitted);
  assert.equal(emitted.eventName, 'stream/chain');
  assert.equal(emitted.payload.instrument.symbol, 'CRWV');
  assert.equal(emitted.payload.instrument.asset_category, 'STK');
  assert.equal(emitted.payload.instrument.source, 'TS');
  assert.equal(emitted.payload.instrument.listing_exchange, 'TS');
  assert.equal(emitted.payload.instrument.currency, 'USD');
  assert.equal(emitted.payload.symbol, undefined);
  assert.equal(emitted.payload.chain['00080000'].C.symbol_raw, 'CRWV280121C00080000');
  assert.equal(timers[0].delay, 15000);
  now = 42;
  await stopHandle.stop({ reason: 'test.cleanup' });

  const statsCall = debugCalls.find((args) => args[0] === 'stream/chains observed stats');
  assert.ok(statsCall);
  const stats = JSON.parse(JSON.stringify(statsCall[1]));
  for (const key of [
    'observedStrikes',
    'observedLegs',
    'minStrike',
    'maxStrike',
    'minStrikeValue',
    'maxStrikeValue',
    'firstStrikes',
    'lastStrikes',
    'durationMs',
  ]) {
    assert.ok(Object.hasOwn(stats, key));
  }
  assert.equal(stats.phase, 'test.cleanup');
  assert.equal(stats.observedStrikes, 2);
  assert.equal(stats.observedLegs, 2);
  assert.equal(stats.minStrike, '00075000');
  assert.equal(stats.maxStrike, '00080000');
  assert.equal(stats.minStrikeValue, 75);
  assert.equal(stats.maxStrikeValue, 80);
  assert.deepEqual(stats.firstStrikes, ['00075000', '00080000']);
  assert.deepEqual(stats.lastStrikes, ['00075000', '00080000']);
  assert.equal(JSON.stringify(stats).includes('CRWV280121C00080000'), false);
  assert.equal(JSON.stringify(debugCalls).includes('"Legs"'), false);
  assert.equal(JSON.stringify(debugCalls).includes('"Bid"'), false);
  assert.equal(JSON.stringify(debugCalls).includes('"Ask"'), false);
});

test('stream optionChain error lifecycle cleans terminal streams and keeps transient streams', async () => {
  const utils = loadUtils();
  const debugCalls = [];
  const errorCalls = [];
  const stops = [];
  const handlers = [];
  const statusHandlers = [];
  const streams = loadExpressionModule('application/domain/ts/streams.js', {
    lib: makeLib(),
    console: {
      debug: (...args) => debugCalls.push(args),
      error: (...args) => errorCalls.push(args),
      info: () => {},
      warn: () => {},
    },
  });
  const clients = [new EventEmitter(), new EventEmitter()];
  const events = [];

  for (const [index, client] of clients.entries()) {
    client.emit = (eventName, payload) => {
      events.push({ eventName, payload, entryPresent: Boolean(streams.getEntry({ kind: 'chains', key: `chains-key-${index}` })) });
      return EventEmitter.prototype.emit.call(client, eventName, payload);
    };
  }

  const optionChain = loadExpressionModule('application/lib/stream/optionChain.js', {
    console: {
      debug: (...args) => debugCalls.push(args),
      error: (...args) => errorCalls.push(args),
      info: () => {},
      warn: () => {},
    },
    lib: {
      utils,
      ts: {
        readOptionChain: loadExpressionModule('application/lib/ts/readOptionChain.js', {
          lib: { utils },
        }),
      },
    },
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            buildStreamKey: ({ data }) => `chains-key-${data.case}`,
            streamChains: async ({ onError, onStatus }) => {
              handlers.push(onError);
              statusHandlers.push(onStatus);
              return `chains-key-${handlers.length - 1}`;
            },
            stopStoredStream: async (args) => {
              stops.push(args);
            },
          }),
        },
        streams,
      },
    },
  });

  for (const index of [0, 1]) {
    const result = await optionChain({
      client: clients[index],
      endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
      symbol: 'TSLA',
      data: { case: index, expiration: '2028-01-21', optionType: 'All' },
    });
    assert.equal(result.active, true);
  }

  const terminal = Object.assign(new Error('Failed: Internal server error'), {
    code: 'Failed',
    upstreamMessage: 'Internal server error',
    permanent: true,
    streamStopped: true,
    reconnectable: false,
  });
  handlers[0](terminal);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(events[0].eventName, 'stream/error');
  assert.equal(events[0].entryPresent, true);
  assert.equal(events[0].payload.streamKey, 'chains-key-0');
  assert.equal(events[0].payload.metadata.expiration, '2028-01-21');
  assert.equal(events[0].payload.state, 'failed');
  assert.equal(events[0].payload.resubscribeRequired, true);
  assert.equal(events[0].payload.terminal, true);
  assert.equal(streams.getEntry({ kind: 'chains', key: 'chains-key-0' }), null);
  assert.equal(stops[0].group, 'chains');
  assert.equal(stops[0].key, 'chains-key-0');
  assert.equal(stops[0].reason, 'upstream.Failed');
  assert.equal(streams.touch({ kind: 'chains', key: 'chains-key-0', client: clients[0] }).resubscribeRequired, true);

  statusHandlers[1]({
    state: 'recovering',
    reason: 'upstream.Failed',
    active: true,
    resubscribeRequired: false,
    retryable: true,
    terminal: false,
    retryAttempt: 1,
    maxRetries: 2,
    error: Object.assign(new Error('Failed Internal server error'), {
      code: 'Failed',
      upstreamMessage: 'Internal server error',
    }),
  });
  await Promise.resolve();
  assert.ok(streams.getEntry({ kind: 'chains', key: 'chains-key-1' }));
  assert.equal(events[1].eventName, 'stream/status');
  assert.equal(events[1].payload.streamKey, 'chains-key-1');
  assert.equal(events[1].payload.state, 'recovering');
  assert.equal(events[1].payload.active, true);
  assert.equal(events[1].payload.resubscribeRequired, false);
  assert.equal(streams.touch({ kind: 'chains', key: 'chains-key-1', client: clients[1] }).recovering, true);
  await optionChain({
    client: clients[1],
    action: 'touch',
    streamKey: 'chains-key-1',
    symbol: 'TSLA',
    data: { case: 1, expiration: '2028-01-21', optionType: 'All' },
  });
  await optionChain({
    client: clients[1],
    action: 'unsubscribe',
    streamKey: 'chains-key-1',
    symbol: 'TSLA',
    data: { case: 1, expiration: '2028-01-21', optionType: 'All' },
  });

  const labels = debugCalls.map((args) => args[0]);
  const lifecycle = [
    'action start',
    'action done',
    'subscribe requested',
    'subscribe result',
    'touch requested',
    'touch result',
    'unsubscribe requested',
    'unsubscribe result',
    'upstream start',
    'upstream ready',
    'upstream error',
    'terminal cleanup start',
    'terminal cleanup done',
    'stop requested',
    'stop done',
    'observed stats',
  ];
  for (const label of lifecycle.map((item) => `stream/chains ${item}`)) {
    assert.equal(labels.includes(label), true, label);
  }

  const serialized = JSON.stringify(debugCalls);
  assert.equal(serialized.includes('"Legs":'), false);
  assert.equal(serialized.includes('"Bid":'), false);
  assert.equal(serialized.includes('"Ask":'), false);
  assert.equal(errorCalls.length, 1);
  assert.equal(errorCalls[0][0], 'stream chain error:');
});

test('stream clear returns removed entries and total count', async () => {
  const utils = loadUtils();
  let unsubscribeAllArgs = null;

  const clearApi = loadExpressionModule('application/api/stream/clear.js', {
    context: { client: {} },
    domain: {
      ts: {
        streams: {
          unsubscribeAll: async (args) => {
            unsubscribeAllArgs = args;
            return [{ kind: 'quotes', key: 'quotes-key', removed: true }];
          },
        },
      },
    },
    lib: { utils },
  });

  const result = await clearApi.method({ traceId: 'trace-1' });

  assert.ok(result);
  assert.equal(result.total, 1);
  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].kind, 'quotes');
  assert.equal(result.removed[0].key, 'quotes-key');
  assert.equal(result.removed[0].removed, true);
  assert.ok(unsubscribeAllArgs);
  assert.equal(unsubscribeAllArgs.reason, 'clear');
});

test('marketdata barcharts returns EINSTRUMENT for null or empty instrument input', async () => {
  const DomainError = class DomainError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
      this.name = 'DomainError';
    }
  };

  const barcharts = loadExpressionModule('application/api/marketdata/barcharts.js', {
    DomainError,
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            tokens: { access: 'token' },
          }),
        },
        barcharts: {
          fetch: async () => {
            throw new Error('fetch should not be called');
          },
        },
      },
    },
    lib: {
      utils: loadUtils(),
    },
  });

  const nullResult = await barcharts.method({ instrument: null });
  assert.ok(nullResult instanceof DomainError);
  assert.equal(nullResult.code, 'EINSTRUMENT');

  const emptyResult = await barcharts.method({ instrument: { symbol: '' } });
  assert.ok(emptyResult instanceof DomainError);
  assert.equal(emptyResult.code, 'EINSTRUMENT');
});

async function makeChainLifecycle() {
  const requests = [];
  const timers = [];
  const logs = [];
  const globals = {
    console: { debug: (...args) => logs.push(args), log() {}, warn() {}, error() {} },
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
  };
  const lib = { utils: loadUtils(), ts: {} };
  lib.ts.readOptionChain = loadExpressionModule('application/lib/ts/readOptionChain.js', { lib });
  lib.ts.stream = loadExpressionModule('application/lib/ts/stream.js', {
    ...globals,
    lib,
    fetch: (url, { signal }) =>
      new Promise((resolve, reject) => {
        let controller;
        const request = { signal, opened: false, closed: false };
        const body = new ReadableStream({
          start: (value) => {
            controller = value;
          },
          cancel: () => {
            request.closed = true;
          },
        });
        signal.addEventListener(
          'abort',
          () => {
            if (request.opened && !request.closed) {
              controller.close();
              request.closed = true;
            }
          },
          { once: true },
        );
        request.reject = reject;
        request.respond = () => {
          request.opened = true;
          resolve({ ok: true, body });
        };
        request.packet = (
          message = {
            Legs: [{ Symbol: 'CRWV280121C00080000', Expiration: '2028-01-21T00:00:00Z', OptionType: 'Call' }],
          },
        ) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
        requests.push(request);
      }),
  });
  const client = await loadExpressionModule('application/domain/ts/client.js', { ...globals, lib })();
  const streams = loadExpressionModule('application/domain/ts/streams.js', { ...globals, lib });
  const domain = { ts: { clients: { getClient: async () => client }, streams } };
  const args = {
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'CRWV'],
    symbol: 'CRWV',
    data: { expiration: '2028-01-21', strikeProximity: 1, optionType: 'Call' },
  };
  const managed = loadExpressionModule('application/lib/stream/optionChain.js', { ...globals, domain, lib });
  const snapshot = loadExpressionModule('application/lib/ts/optionChain.js', { ...globals, domain, lib });
  return {
    client,
    streams,
    requests,
    timers,
    logs,
    managed: (consumer, action = 'subscribe') => managed({ ...args, client: consumer, action }),
    snapshot: () => snapshot(args),
    flush: async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    },
    active: () => requests.filter((request) => request.opened && !request.closed).length,
  };
}

test('managed chains multiplex while same-parameter snapshots complete or fail independently', async () => {
  const h = await makeChainLifecycle();
  const first = new EventEmitter();
  const second = new EventEmitter();
  const events = [];
  second.on('stream/chain', (packet) => events.push(packet));
  const subscribing = Promise.all([h.managed(first), h.managed(second)]);
  await h.flush();
  assert.equal(h.requests.length, 1);
  h.requests[0].respond();
  const [a, b] = await subscribing;
  assert.equal(a.streamKey, b.streamKey);
  assert.equal(b.subscribers, 2);
  assert.equal(h.streams.entries.chains.size, 1);

  for (const fail of [false, true]) {
    const pending = h.snapshot();
    const outcome = pending.catch((error) => error);
    await h.flush();
    const request = h.requests.at(-1);
    request.respond();
    await h.flush();
    assert.equal(h.active(), 2);
    if (fail) {
      request.packet({ Error: 'INVALID SYMBOL', Message: 'bad symbol' });
    } else {
      request.packet();
      await h.flush();
      request.packet({
        Legs: [{ Symbol: 'CRWV280121C00075000', Expiration: '2028-01-21T00:00:00Z', OptionType: 'Call' }],
      });
    }
    const result = await outcome;
    if (fail) {
      assert.equal(result.code, 'INVALID SYMBOL');
    } else {
      assert.equal(result.strikes, 2);
      assert.equal(result.metadata.reason, 'complete');
    }
    assert.equal(request.closed, true);
    assert.equal(h.active(), 1);
    const delivered = events.length;
    h.requests[0].packet();
    await h.flush();
    assert.equal(events.length, delivered + 1);
    assert.equal(events.at(-1).streamKey, a.streamKey);
  }
  await h.managed(first, 'unsubscribe');
  const touched = await h.managed(second, 'touch');
  assert.equal(touched.active, true);
  assert.equal(touched.subscribers, 1);
  assert.equal(touched.streamKey, a.streamKey);
  assert.equal(h.active(), 1);
  await h.managed(second, 'unsubscribe');
  assert.equal(h.active(), 0);
  assert.equal(h.streams.entries.chains.size, 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 0);
});

test('snapshot timeout and client close release pending and late HTTP chain responses', async () => {
  const h = await makeChainLifecycle();
  const pending = h.snapshot();
  await h.flush();
  const request = h.requests[0];
  h.timers.find((timer) => timer.delay === 5000).fn();
  assert.equal((await pending).metadata.reason, 'timeout');
  assert.equal(request.signal.aborted, true);
  request.respond();
  await h.flush();
  assert.equal(h.active(), 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 0);

  const failure = new Error('connection failed');
  const failed = h.snapshot();
  const rejected = assert.rejects(failed, (error) => error === failure);
  await h.flush();
  h.requests[1].reject(failure);
  await rejected;
  assert.equal(Object.keys(h.client.streams.chains).length, 0);

  const consumer = new EventEmitter();
  const subscribing = h.managed(consumer);
  await h.flush();
  const late = h.requests[2];
  await h.client.close();
  assert.equal(late.signal.aborted, true);
  late.respond();
  await assert.rejects(subscribing, /cancelled/);
  assert.equal(h.active(), 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 0);
  assert.equal(h.streams.entries.chains.size, 0);
  await assert.rejects(h.snapshot(), /closed/);
  assert.equal(h.requests.length, 3);
});

test('late managed startup cleanup cannot close a newer subscription with the same streamKey', async () => {
  const h = await makeChainLifecycle();
  const consumer = new EventEmitter();
  const events = [];
  consumer.on('stream/chain', (packet) => events.push(packet));
  const old = h.managed(consumer);
  await h.flush();
  await h.managed(consumer, 'unsubscribe');
  const newer = h.managed(consumer);
  await h.flush();
  h.requests[1].respond();
  const subscribed = await newer;
  h.requests[0].respond();
  await old;
  assert.equal(h.requests[0].closed, true);
  assert.equal(h.active(), 1);
  h.requests[1].packet();
  await h.flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].streamKey, subscribed.streamKey);
  assert.equal((await h.managed(consumer, 'touch')).active, true);
  await h.managed(consumer, 'unsubscribe');
  assert.equal(h.active(), 0);
  assert.equal(Object.keys(h.client.streams.chains).length, 0);
});

test('optionChain rejects object errors with a readable message', async () => {
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    lib: makeLib({
      ts: {
        readOptionChain: () => null,
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            stopStoredStream: async () => {},
            streamChains: async ({ onError }) => {
              onError({
                Error: 'Failed',
                Message: 'Internal server error',
                Symbol: 'TSLA',
              });
              return 'chains-key';
            },
          }),
        },
      },
    },
  });

  await assert.rejects(
    () =>
      helper({
        endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
        symbol: 'TSLA',
        data: {
          strikeProximity: 94,
          optionType: 'All',
        },
      }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Failed: Internal server error');
      assert.equal(error.code, 'Failed');
      assert.equal(error.details, 'Internal server error');
      assert.equal(error.upstreamMessage, 'Internal server error');
      assert.equal(error.symbol, 'TSLA');
      return true;
    },
  );
});

test('optionChain snapshot times out with no option packets', async () => {
  let timer = null;
  let keys = null;
  let resolveKey = null;
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    setTimeout: (fn) => {
      timer = () => fn();
      return 1;
    },
    clearTimeout: () => {},
    lib: makeLib({
      ts: {
        readOptionChain: () => null,
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            stopStoredStream: async ({ key }) => {
              keys = key;
            },
            streamChains: () =>
              new Promise((resolve) => {
                resolveKey = resolve;
              }),
          }),
        },
      },
    },
  });

  const pending = helper({
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
    symbol: 'TSLA',
    data: {
      strikeProximity: 0,
      optionType: 'All',
    },
  });

  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  timer();
  const result = await pending;
  resolveKey('chains-key');
  await Promise.resolve();

  assert.equal(result.strikes, 0);
  assert.deepEqual(Object.keys(result.chain), []);
  assert.equal(result.metadata.actualStrikes, 0);
  assert.equal(result.metadata.actualLegs, 0);
  assert.equal(result.metadata.partial, true);
  assert.equal(result.metadata.reason, 'timeout');
  assert.equal(keys, 'chains-key');
});

test('optionChain invalid packets still timeout and clean up stream', async () => {
  let timer = null;
  const keys = [];
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    setTimeout: (fn) => {
      timer = () => fn();
      return 1;
    },
    clearTimeout: () => {},
    lib: makeLib({
      ts: {
        readOptionChain: () => null,
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            stopStoredStream: async ({ key }) => {
              keys.push(key);
            },
            streamChains: async ({ onData }) => {
              onData({ Error: 'bad row' });
              return 'chains-key';
            },
          }),
        },
      },
    },
  });

  const pending = helper({
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'TSLA'],
    symbol: 'TSLA',
    data: {
      strikeProximity: 0,
      optionType: 'All',
    },
  });

  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  timer();
  const result = await pending;
  timer();

  assert.equal(result.strikes, 0);
  assert.deepEqual(Object.keys(result.chain), []);
  assert.equal(result.metadata.reason, 'timeout');
  assert.deepEqual(keys, ['chains-key']);
});

test('optionChain returns partial metadata instead of masking incomplete chain', async () => {
  const utils = loadUtils();
  const sent = [];
  let now = 0;
  let timer = null;
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    Date: {
      now: () => now,
    },
    setTimeout: (fn) => {
      timer = fn;
      return 1;
    },
    clearTimeout: () => {},
    lib: makeLib({
      utils,
      ts: {
        readOptionChain: loadExpressionModule('application/lib/ts/readOptionChain.js', {
          lib: { utils },
        }),
        send: async (args) => {
          sent.push(args);
          return {
            Strikes: [
              ['70', '75'],
              ['75', '80'],
            ],
          };
        },
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            tokens: { access: 'token' },
            stopStoredStream: async () => {},
            streamChains: async ({ onData }) => {
              onData({
                Legs: [{ Symbol: 'CRWV 280121C80', Expiration: '2028-01-21T00:00:00Z', OptionType: 'Call' }],
              });
              return 'chains-key';
            },
          }),
        },
      },
    },
  });

  const pending = helper({
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'CRWV'],
    symbol: 'CRWV',
    data: {
      strikeProximity: 0,
      strikeRange: 'All',
      strikeInterval: 1,
      optionType: 'All',
      expiration: '2028-01-21',
    },
  });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  now = 15000;
  timer();
  const result = await pending;

  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint.join('/'), 'marketdata/options/strikes/CRWV');
  assert.equal(result.symbol, 'CRWV');
  assert.equal(result.expiration, '2028-01-21');
  assert.equal(result.strikes, 1);
  assert.deepEqual(Object.keys(result.chain), ['00080000']);
  assert.equal(result.chain['00080000'].C.symbol_raw, 'CRWV280121C00080000');
  assert.equal(result.chain['00080000'].P, undefined);
  assert.equal(result.metadata.expectedStrikes, 3);
  assert.equal(result.metadata.actualStrikes, 1);
  assert.equal(result.metadata.expectedLegsPerStrike, 2);
  assert.equal(result.metadata.actualLegs, 1);
  assert.equal(result.metadata.partial, true);
  assert.equal(result.metadata.source, 'stream-snapshot');
  assert.equal(result.metadata.reason, 'timeout');
  assert.equal(result.metadata.requested.strikeRange, 'All');
  assert.equal(result.metadata.requested.strikeProximity, 0);
});

test('optionChain All waits for idle and keeps chain limited to real packets', async () => {
  const utils = loadUtils();
  let now = 0;
  const timers = [];
  let onDataRef = null;
  const row = (Symbol, OptionType) => ({
    Legs: [{ Symbol, Expiration: '2028-01-21T00:00:00Z', OptionType }],
  });
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    Date: {
      now: () => now,
    },
    setTimeout: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) timer.cleared = true;
    },
    lib: makeLib({
      utils,
      ts: {
        readOptionChain: loadExpressionModule('application/lib/ts/readOptionChain.js', {
          lib: { utils },
        }),
        send: async () => ({
          Strikes: [['70', '75', '80', '85']],
        }),
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            tokens: { access: 'token' },
            stopStoredStream: async () => {},
            streamChains: async ({ onData }) => {
              onDataRef = onData;
              onData(row('CRWV 280121C80', 'Call'));
              return 'chains-key';
            },
          }),
        },
      },
    },
  });

  const pending = helper({
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'CRWV'],
    symbol: 'CRWV',
    data: {
      strikeRange: 'All',
      strikeInterval: 1,
      optionType: 'All',
      expiration: '2028-01-21',
    },
  });

  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(timers[0].delay, 5000);

  const fire = (timer) => {
    timer.cleared = true;
    timer.fn();
  };

  now = 5000;
  onDataRef(row('CRWV 280121P75', 'Put'));
  fire(timers.find((item) => !item.cleared));
  await Promise.resolve();

  assert.equal(timers[timers.length - 1].delay, 1500);
  now = 6500;
  fire(timers.find((item) => !item.cleared));
  const result = await pending;

  assert.equal(result.strikes, 2);
  assert.deepEqual(Object.keys(result.chain).sort(), ['00075000', '00080000']);
  assert.equal(result.metadata.expectedStrikes, 4);
  assert.equal(result.metadata.actualStrikes, 2);
  assert.equal(result.metadata.partial, true);
  assert.equal(result.metadata.reason, 'idle');
});

test('optionChain preserves call-only and put-only strikes while marking missing legs partial', async () => {
  const utils = loadUtils();
  const debugCalls = [];
  let timer = null;
  const helper = loadExpressionModule('application/lib/ts/optionChain.js', {
    setTimeout: (fn) => {
      timer = () => fn();
      return 1;
    },
    clearTimeout: () => {},
    console: {
      debug: (...args) => debugCalls.push(args),
      error: () => {},
      info: () => {},
      warn: () => {},
    },
    lib: makeLib({
      utils,
      ts: {
        readOptionChain: loadExpressionModule('application/lib/ts/readOptionChain.js', {
          lib: { utils },
        }),
      },
    }),
    domain: {
      ts: {
        clients: {
          getClient: async () => ({
            stopStoredStream: async () => {},
            streamChains: async ({ onData }) => {
              onData({
                Legs: [
                  {
                    Symbol: 'CRWV 280121C80',
                    Expiration: '2028-01-21T00:00:00Z',
                    OptionType: 'Call',
                  },
                ],
              });
              onData({
                Legs: [
                  {
                    Symbol: 'CRWV 280121P75',
                    Expiration: '2028-01-21T00:00:00Z',
                    OptionType: 'Put',
                  },
                ],
              });
              return 'chains-key';
            },
          }),
        },
      },
    },
  });

  const pending = helper({
    endpoint: ['marketdata', 'stream', 'options', 'chains', 'CRWV'],
    symbol: 'CRWV',
    data: {
      strikeProximity: 2,
      strikeRange: 'NearTheMoney',
      optionType: 'All',
    },
  });
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  timer();
  const result = await pending;

  assert.equal(result.strikes, 2);
  assert.equal(result.chain['00080000'].C.symbol_raw, 'CRWV280121C00080000');
  assert.equal(result.chain['00075000'].P.symbol_raw, 'CRWV280121P00075000');
  assert.equal(result.metadata.expectedStrikes, 4);
  assert.equal(result.metadata.actualStrikes, 2);
  assert.equal(result.metadata.actualLegs, 2);
  assert.equal(result.metadata.partial, true);
  assert.equal(result.metadata.reason, 'timeout');

  assert.equal(debugCalls.length, 1);
  assert.equal(debugCalls[0][0], 'options/chain snapshot stats');
  const stats = JSON.parse(JSON.stringify(debugCalls[0][1]));
  for (const key of ['actualStrikes', 'expectedStrikes', 'minStrike', 'maxStrike', 'firstStrikes', 'lastStrikes']) {
    assert.ok(Object.hasOwn(stats, key));
  }
  assert.equal(stats.actualStrikes, 2);
  assert.equal(stats.actualLegs, 2);
  assert.equal(stats.minStrike, '00075000');
  assert.equal(stats.maxStrike, '00080000');
  assert.deepEqual(stats.lastStrikes, ['00075000', '00080000']);
});

test('brokerage streams start once and update orders and positions', async () => {
  const utils = loadUtils();
  const positions = loadExpressionModule('application/domain/ts/positions.js', {
    lib: { utils },
  });
  const orderState = loadExpressionModule('application/domain/ts/orders.js', {});
  const queued = [];
  const streams = [];
  const stopped = [];
  const contracts = [
    { account: 11827414, live: true },
    { account: '11827414', live: true },
  ];

  const factory = loadExpressionModule('application/domain/ts/client.js', {
    domain: {
      queue: {
        addTask: (task) => queued.push(task),
      },
      ts: {
        orders: orderState,
        positions,
      },
    },
    lib: {
      utils,
      ptfin: {
        getContract: async () => contracts,
      },
      ts: {
        orders: async () => ({ errors: [], orders: [] }),
        stream: ({ endpoint, onData }) => {
          const stream = {
            endpoint,
            onData,
            state: 'starting',
            shouldReconnect: true,
            initiateStream: async () => {},
            stopStream: async (reason) => {
              stream.state = 'stopped';
              stream.shouldReconnect = false;
              stopped.push({ endpoint, reason });
            },
          };
          streams.push(stream);
          return stream;
        },
      },
    },
  });

  const client = await factory();
  client.tokens.access = 'token';

  assert.equal(await client.syncBrokerageStreams({ name: 'ptfin' }), true);
  assert.equal(streams.length, 2);
  assert.deepEqual(streams.map((stream) => stream.endpoint.join('/')).sort(), [
    'brokerage/stream/accounts/11827414/orders',
    'brokerage/stream/accounts/11827414/positions',
  ]);

  assert.equal(await client.syncBrokerageStreams({ name: 'ptfin' }), true);
  assert.equal(streams.length, 2);

  const orders = streams.find((stream) => stream.endpoint.at(-1) === 'orders');
  orders.onData({ StreamStatus: 'EndSnapshot' });
  orders.onData({ OrderID: 'O1', AccountID: '11827414', Status: 'Filled', Legs: [{ Symbol: 'TSLA' }] });
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].endpoint[0], 'response');
  assert.equal(queued[0].data.type, 'order');
  assert.equal(queued[0].data.data.OrderID, 'O1');
  assert.equal(queued[0].data.data.AccountID, '11827414');
  assert.equal(queued[0].data.data.Status, 'Filled');

  const positionStream = streams.find((stream) => stream.endpoint.at(-1) === 'positions');
  positionStream.onData({
    AccountID: '11827414',
    Symbol: 'CRWV 280121C80',
    Quantity: '3',
    AssetType: 'OPT',
  });
  positionStream.onData({ StreamStatus: 'EndSnapshot' });

  assert.equal(queued.length, 2);
  assert.equal(queued[1].data.type, 'position');
  assert.equal(queued[1].data.data.event, 'snapshot');
  assert.equal(queued[1].data.data.positions[0].symbol, 'CRWV280121C00080000');

  const position = positions.getPosition({
    account: 11827414,
    symbol: 'CRWV280121C00080000',
  });
  assert.equal(position.get('Quantity'), '3');

  positionStream.onData({
    AccountID: '11827414',
    Symbol: 'CRWV 280121C80',
    Quantity: 0,
    AssetType: 'OPT',
  });
  assert.equal(
    positions.getPosition({
      account: 11827414,
      symbol: 'CRWV280121C00080000',
    }),
    null,
  );
  assert.equal(queued.length, 3);
  assert.equal(queued[2].data.data.event, 'change');
  assert.equal(queued[2].data.data.previousQuantity, 3);
  assert.equal(queued[2].data.data.quantity, 0);
  assert.equal(queued[2].data.data.delta, -3);

  await client.close({ reason: 'test.close' });
  assert.equal(stopped.length, 2);
  assert.ok(stopped.every((entry) => entry.reason === 'test.close'));
});

test('positions stream publishes broker snapshots and quantity truth across reconnects', async () => {
  const utils = loadUtils();
  const positions = loadExpressionModule('application/domain/ts/positions.js', {
    lib: { utils },
  });
  const orders = loadExpressionModule('application/domain/ts/orders.js', {});
  const queued = [];
  const streams = [];
  const logs = [];
  let failDelivery = false;
  let zeroVisible = false;
  let refreshes = 0;
  const factory = loadExpressionModule('application/domain/ts/client.js', {
    console: {
      debug: (...args) => logs.push(['debug', ...args]),
      error: (...args) => logs.push(['error', ...args]),
      log: (...args) => logs.push(['log', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
    },
    domain: {
      queue: {
        addTask: (task) => {
          queued.push(task);
          if (task.data.data.event === 'change' && task.data.data.quantity === 0) {
            zeroVisible = positions.getPosition({ account: task.data.data.account, symbol: task.data.data.symbol }) !== null;
          }
          if (failDelivery) task.onFailure(new Error('downstream rejected'));
        },
      },
      ts: { orders, positions },
    },
    lib: {
      utils,
      ptfin: { getContract: async () => [{ account: '11957784', live: true }] },
      ts: {
        orders: async () => ({ errors: [], orders: [] }),
        refresh: async () => {
          refreshes += 1;
        },
        stream: ({ endpoint, onData, onError, onStatus }) => {
          const stream = {
            endpoint,
            onData,
            onError,
            onStatus,
            state: 'starting',
            shouldReconnect: true,
            connected: false,
            initiateStream: async () => {
              stream.state = 'active';
              stream.connected = true;
            },
            stopStream: async () => {
              stream.state = 'stopped';
              stream.shouldReconnect = false;
              stream.connected = false;
            },
          };
          streams.push(stream);
          return stream;
        },
      },
    },
  });
  const client = await factory();
  client.tokens.access = 'token';
  assert.equal(await client.syncBrokerageStreams({ name: 'ptfin' }), true);
  const stream = streams.find((item) => item.endpoint.at(-1) === 'positions');

  stream.onData({
    AccountID: '11957784',
    Symbol: 'PINS 260904P22',
    Quantity: '-100',
    AssetType: 'OPT',
    PositionID: 'P1',
    AveragePrice: '0.37',
    Timestamp: '2026-09-04T10:00:00Z',
  });
  stream.onData({ AccountID: '11957784', Symbol: 'LI', Quantity: '100', AssetType: 'STOCK', PositionID: 'P2' });
  stream.onData({ AccountID: '11957784', Symbol: 'ZERO', Quantity: '-80', AssetType: 'STOCK', PositionID: 'P3' });
  assert.equal(queued.length, 0);
  stream.onData({ StreamStatus: 'EndSnapshot' });

  assert.equal(queued.length, 1);
  const initial = queued[0].data.data;
  assert.equal(initial.version, 1);
  assert.equal(initial.event, 'snapshot');
  assert.equal(initial.account, '11957784');
  assert.equal(initial.live, true);
  assert.equal(initial.complete, true);
  assert.equal(initial.reason, 'initial');
  assert.equal(initial.streamGeneration, 1);
  assert.equal(initial.positions.length, 3);
  const pins = initial.positions.find((item) => item.positionId === 'P1');
  assert.deepEqual(JSON.parse(JSON.stringify(pins)), {
    symbol: 'PINS260904P00022000',
    upstreamSymbol: 'PINS 260904P22',
    positionId: 'P1',
    assetType: 'OPT',
    quantity: -100,
    averagePrice: 0.37,
    upstreamTimestamp: '2026-09-04T10:00:00Z',
  });

  stream.onData({ AccountID: '11957784', Symbol: 'PINS 260904P22', Quantity: '-80', AssetType: 'OPT', PositionID: 'P1' });
  assert.equal(queued.length, 2);
  const change = queued[1].data.data;
  assert.equal(change.event, 'change');
  assert.equal(change.previousQuantity, -100);
  assert.equal(change.quantity, -80);
  assert.equal(change.delta, 20);
  stream.onData({ AccountID: '11957784', Symbol: 'PINS 260904P22', Quantity: '-80', AssetType: 'OPT', PositionID: 'P1' });
  assert.equal(queued.length, 2);

  for (const quantity of ['broken', '', ' ']) {
    stream.onData({ AccountID: '11957784', Symbol: 'PINS 260904P22', Quantity: quantity, AssetType: 'OPT', PositionID: 'P1' });
  }
  stream.onData({ AccountID: '11957784', Symbol: 'PINS 260904P22', AssetType: 'OPT', PositionID: 'P1' });
  assert.equal(queued.length, 2);
  assert.equal(positions.getPosition({ account: '11957784', symbol: 'PINS260904P00022000' }).get('Quantity'), '-80');

  stream.onData({ AccountID: '11957784', Symbol: 'ZERO', Quantity: '0', AssetType: 'STOCK', PositionID: 'P3' });
  assert.equal(queued.length, 3);
  assert.equal(queued[2].data.data.previousQuantity, -80);
  assert.equal(queued[2].data.data.quantity, 0);
  assert.equal(queued[2].data.data.delta, 80);
  assert.equal(zeroVisible, true);
  assert.equal(positions.getPosition({ account: '11957784', symbol: 'ZERO' }), null);

  stream.onStatus({ state: 'active', reason: 'reconnected', terminal: false });
  stream.onData({ AccountID: '11957784', Symbol: 'LI', Quantity: '100', AssetType: 'STOCK', PositionID: 'P2' });
  stream.onData({ AccountID: '11957784', Symbol: 'PINS 260904P22', Quantity: 'broken', AssetType: 'OPT', PositionID: 'P1' });
  stream.onData({ Symbol: 'PINS 260904PXX', AssetType: 'OPT', Quantity: '1', PositionID: 'BAD' });
  stream.onData({ AccountID: 'OTHER', Symbol: 'LI', Quantity: '200', AssetType: 'STOCK', PositionID: 'WRONG' });
  stream.onData({ StreamStatus: 'EndSnapshot' });
  assert.equal(queued.length, 3);
  assert.equal(positions.getPosition({ account: '11957784', symbol: 'PINS260904P00022000' }).get('Quantity'), '-80');
  assert.equal(positions.getPosition({ account: '11957784', symbol: 'LI' }).get('Quantity'), '100');
  assert.equal(positions.getPosition({ account: 'OTHER', symbol: 'LI' }), null);
  assert.ok(logs.some((entry) => entry[1] === 'brokerage position invalid' && entry[2].reason === 'invalid_quantity'));
  assert.ok(logs.some((entry) => entry[1] === 'brokerage position invalid' && entry[2].reason === 'invalid_symbol'));
  assert.ok(logs.some((entry) => entry[1] === 'brokerage position invalid' && entry[2].reason === 'account_mismatch'));
  const invalidSnapshot = logs.find((entry) => entry[1] === 'brokerage position snapshot' && entry[2].state === 'invalid')[2];
  assert.deepEqual(
    {
      account: invalidSnapshot.account,
      generation: invalidSnapshot.generation,
      reason: invalidSnapshot.reason,
      count: invalidSnapshot.invalidPacketCount,
    },
    { account: '11957784', generation: 2, reason: 'reconnected', count: 3 },
  );

  stream.onData({ StreamStatus: 'GoAway' });
  stream.onData({ StreamStatus: 'Heartbeat' });
  stream.onStatus({ state: 'active', reason: 'reconnected', terminal: false });
  stream.onData({ AccountID: '11957784', Symbol: 'LI', Quantity: '100', AssetType: 'STOCK', PositionID: 'P2' });
  failDelivery = true;
  stream.onData({ StreamStatus: 'EndSnapshot' });
  assert.equal(queued.length, 4);
  const reconnected = queued[3].data.data;
  assert.equal(reconnected.event, 'snapshot');
  assert.equal(reconnected.reason, 'reconnected');
  assert.equal(reconnected.streamGeneration, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(reconnected.positions.map((item) => item.symbol))), ['LI']);
  assert.equal(positions.getPosition({ account: '11957784', symbol: 'PINS260904P00022000' }), null);
  assert.equal(stream.state, 'active');
  assert.equal(streams.length, 2);
  assert.equal(refreshes, 0);
  assert.ok(
    logs.some((entry) => entry[1] === 'brokerage position downstream' && entry[2].state === 'failed' && entry[2].kind === 'snapshot'),
  );
});

test('deleteClient closes brokerage streams through client close', async () => {
  const clients = loadExpressionModule('application/domain/ts/clients.js', {
    domain: {
      ts: {
        client: async () => ({}),
      },
    },
    lib: {
      ts: {
        refresh: async () => {},
      },
    },
    config: { ts: {} },
  });
  const closeCalls = [];

  clients.values.ptfin = {
    close: async (args) => closeCalls.push(args),
  };

  assert.equal(await clients.deleteClient({ name: 'ptfin' }), true);
  assert.equal(closeCalls.length, 1);
  assert.equal(closeCalls[0].reason, 'client.delete');
  assert.equal(clients.values.ptfin, undefined);
});

test('downstream queue releases rejected and synchronous failures', async () => {
  let calls = 0;
  const failures = [];
  const delivered = [];
  const queue = loadExpressionModule('application/domain/queue.js', {
    lib: {
      ptfin: {
        send: ({ data }) => {
          calls += 1;
          if (calls <= 20) return Promise.reject(new Error(`rejected-${calls}`));
          if (data.sync) throw new Error('sync');
          delivered.push(data.id);
          return Promise.resolve({ ok: true });
        },
      },
    },
  });
  queue.onFailure = (error) => failures.push(error.message);
  queue.onSuccess = () => {};
  queue.onDrain = () => {};

  for (let id = 1; id <= 20; id += 1) queue.addTask({ endpoint: ['response'], data: { id } });
  queue.addTask({ endpoint: ['response'], data: { id: 21 } });
  queue.addTask({ endpoint: ['response'], data: { id: 22, sync: true } });

  for (let turn = 0; turn < 100 && queue.count + queue.queue.length > 0; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  assert.equal(queue.count, 0);
  assert.equal(queue.queue.length, 0);
  assert.equal(failures.length, 21);
  assert.deepEqual(delivered, [21]);
});

test('orders state merges partial packets, validates shape and suppresses duplicates', async () => {
  const orders = loadExpressionModule('application/domain/ts/orders.js', {});
  const full = {
    AccountID: 'A1',
    OrderID: 'O1',
    Status: 'ACK',
    Legs: [{ Symbol: 'TSLA', QuantityOrdered: '1' }],
  };

  assert.deepEqual(Array.from(orders.missing({ OrderID: 'O1' })), ['AccountID', 'Legs']);
  assert.equal(orders.commit({ live: true, account: 'A1', order: full }), true);
  assert.equal(orders.commit({ live: true, account: 'A1', order: { ...full } }), false);

  const merged = orders.merge({
    live: true,
    account: 'A1',
    order: { OrderID: 'O1', Status: 'FLL', Legs: [{ QuantityOrdered: '2' }] },
  });
  assert.equal(merged.AccountID, 'A1');
  assert.equal(merged.Status, 'FLL');
  assert.equal(merged.Legs[0].Symbol, 'TSLA');
  assert.equal(merged.Legs[0].QuantityOrdered, '2');
  assert.deepEqual(Array.from(orders.missing(merged)), []);

  assert.equal(orders.commit({ live: true, account: 'A1', order: merged }), true);
  orders.clearAccount({ live: true, account: 'A1' });
  assert.equal(orders.get({ live: true, account: 'A1', orderId: 'O1' }), null);
});

const orderError = loadExpressionModule('application/lib/ts/orderError.js');

test('orderError classifies confirmed 404 only for exact reads and selects safe diagnostics', () => {
  for (const exact of [false, true]) {
    for (const validErrorResponse of [undefined, false, true]) {
      const error = Object.assign(new Error('HTTP 404'), {
        status: 404,
        validErrorResponse,
        upstream: { brokerMessage: 'Order not found', requestId: 'request-123', debug: 'payload-secret' },
      });
      const result = orderError({ error, exact });
      assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        miss: exact && validErrorResponse === true,
        brokerMessage: 'Order not found',
        requestId: 'request-123',
      });
      const malformed = exact && validErrorResponse !== true;
      assert.equal(error.code, malformed ? 'ERESPONSE' : undefined);
      assert.equal(error.retryable, malformed ? false : undefined);
    }
  }
  for (const status of [401, 403, 429, 500, 502, undefined]) {
    const error = Object.assign(new Error('unavailable'), { status, validErrorResponse: true });
    assert.deepEqual(JSON.parse(JSON.stringify(orderError({ error, exact: true }))), {
      miss: false,
      brokerMessage: null,
      requestId: null,
    });
    assert.equal(error.code, undefined);
    assert.equal(error.retryable, undefined);
  }
});

test('generic TradeStation send treats 404 equally across endpoints without classifying an order miss', async () => {
  const source = fs.readFileSync(path.join(repoRoot, 'application/lib/ts/send.js'), 'utf8');
  assert.doesNotMatch(source, /\b(exactOrders|readContext|orderLookupMiss|orders|historicalorders|current|historical)\b/);
  for (const endpoint of [
    ['brokerage', 'accounts', 'A1', 'orders', 'O1'],
    ['brokerage', 'accounts', 'A1', 'historicalorders', 'O1'],
    ['brokerage', 'accounts', 'A1', 'orders'],
    ['marketdata', 'quotes', 'TSLA'],
  ]) {
    for (const body of ['{"Message":"Resource not found","StatusCode":404}', '<html>proxy error</html>']) {
      let attempts = 0;
      const send = loadExpressionModule('application/lib/ts/send.js', {
        console: { error: () => {} },
        fetch: async () => {
          attempts += 1;
          return new Response(body, { status: 404, headers: { 'content-type': 'application/json', 'retry-after': '2' } });
        },
        lib: { utils: { constructDomain: () => 'https://sim.example', constructURL: () => 'https://sim.example/resource' } },
      });
      const meta = {};
      await assert.rejects(send({ method: 'GET', endpoint, token: 'access-secret', meta }), (error) => {
        assert.equal(error.status, 404);
        assert.equal(error.validErrorResponse, body.startsWith('{'));
        assert.equal(error.retryAfter, '2');
        assert.equal(error.code, undefined);
        assert.equal(error.retryable, undefined);
        assert.equal(Object.hasOwn(error, 'orderLookupMiss'), false);
        assert.deepEqual(Object.keys(error.upstream), ['brokerMessage', 'requestId']);
        return true;
      });
      assert.equal(meta.status, 404);
      assert.equal(meta.retryAfter, '2');
      assert.equal(meta.phase, 'response');
      assert.ok(meta.headersDurationMs >= 0);
      assert.ok(meta.bodyDurationMs >= 0);
      assert.equal(attempts, 1);
    }
  }
});

test('orders REST helper normalizes empty nullable fields and rejects malformed shapes', async () => {
  const responses = [
    {},
    { Errors: null, Orders: null },
    { Errors: [], Orders: [{ AccountID: 'A1', OrderID: 'O1', Legs: [{ Symbol: 'TSLA' }] }] },
    { Errors: [], Orders: {} },
  ];
  const calls = [];
  const helper = loadExpressionModule('application/lib/ts/orders.js', {
    lib: {
      ts: {
        orderError,
        send: async (payload) => {
          calls.push(payload);
          return responses.shift();
        },
      },
    },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(await helper({ account: 'A1', live: true, token: 'token' }))), {
    errors: [],
    orders: [],
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(await helper({ account: 'A1', live: true, token: 'token', historical: true, start: '2026-07-01' }))),
    { errors: [], orders: [] },
  );
  const found = await helper({ account: 'A1', live: true, token: 'token', orderIds: ['O1'], limit: 10 });
  assert.equal(found.orders[0].OrderID, 'O1');
  assert.equal(calls[1].endpoint.at(-1), 'historicalorders');
  assert.equal(calls[1].data.since, '2026-07-01');
  assert.equal(calls[2].endpoint.at(-1), 'O1');
  await assert.rejects(helper({ account: 'A1', live: true, token: 'token' }), /Orders/);
});

test('exact orders 404 reaches RPC as empty with receiver-sensitive console only for current or explicit historical range', async () => {
  for (const historical of [false, true]) {
    for (const body of [{ Message: 'Order not found' }, { Error: 'NotFound', Message: 'Order not found', StatusCode: 404 }]) {
      const calls = [];
      const globals = {
        console: {
          entries: [],
          log(...args) {
            this.entries.push(args);
          },
          error(...args) {
            this.entries.push(args);
          },
        },
        fetch: async (url) => {
          calls.push(url);
          return new Response(JSON.stringify(body), { status: 404, headers: { 'content-type': 'application/json; charset=utf-8' } });
        },
        lib: {
          utils: {
            constructDomain: () => 'https://sim.example',
            constructURL: (method, domain, endpoint, data) => `${domain}/${endpoint.join('/')}?${new URLSearchParams(data)}`,
          },
          ts: { orderError },
        },
        domain: { ts: { clients: { getClient: async () => ({ tokens: { access: 'access-secret' } }) } } },
      };
      globals.lib.ts.send = loadExpressionModule('application/lib/ts/send.js', globals);
      globals.lib.ts.orders = loadExpressionModule('application/lib/ts/orders.js', globals);
      globals.lib.ts.ordersBatch = loadExpressionModule('application/lib/ts/ordersBatch.js', globals);
      const api = loadExpressionModule(`application/api/account/${historical ? 'historicalorders' : 'orders'}.js`, globals);
      const input = { contracts: [{ account: 'A1', live: false }], orders: ['O1'], start: '2020-01-01' };
      assert.deepEqual(JSON.parse(JSON.stringify(await api.method(input))), []);
      assert.equal(globals.console.entries.filter(([, entry]) => entry.state === 'miss').length, 1);
      assert.equal(calls.length, 1);
      assert.ok(calls[0].includes(`/accounts/A1/${historical ? 'historicalorders' : 'orders'}/O1`));
      assert.equal(calls[0].includes('since=2020-01-01'), historical);

      await assert.rejects(api.method({ ...input, orders: [] }), (error) => error.status === 404);
      assert.equal(calls.length, 2);
      if (historical) {
        await assert.rejects(api.method({ ...input, start: null }), (error) => error.code === 'EHISTORICALSTART');
        assert.equal(calls.length, 2);
      }
    }
  }
});

test('exact orders reject malformed 404 through the real send helper without retry', async () => {
  for (const historical of [false, true]) {
    for (const [body, contentType] of [
      ['<html>proxy not found</html>', 'text/html'],
      ['garbage', 'application/json'],
      ['', 'application/json'],
      ['{"Message":', 'application/json'],
      ['null', 'application/json'],
      ['[]', 'application/json'],
      ['"Order not found"', 'application/json'],
      ['{}', 'application/json'],
      ['{"error":"proxy not found"}', 'application/json'],
      ['{"Message":null}', 'application/json'],
      ['{"Message":{}}', 'application/json'],
      ['{"Message":"   "}', 'application/json'],
      ['{"Message":"Order not found","Error":{}}', 'application/json'],
      ['{"Message":"Order not found","StatusCode":500}', 'application/json'],
      ['{"Message":"Order not found"}', 'text/html'],
    ]) {
      let attempts = 0;
      const globals = {
        console: { log: () => {}, error: () => {} },
        fetch: async () => {
          attempts += 1;
          return new Response(body, { status: 404, headers: { 'content-type': contentType } });
        },
        lib: {
          utils: { constructDomain: () => 'https://sim.example', constructURL: () => 'https://sim.example/orders/O1' },
          ts: { orderError },
        },
      };
      globals.lib.ts.send = loadExpressionModule('application/lib/ts/send.js', globals);
      const helper = loadExpressionModule('application/lib/ts/orders.js', globals);
      await assert.rejects(helper({ account: 'A1', orderIds: ['O1'], historical, start: '2020-01-01' }), (error) => {
        assert.equal(error.status, 404);
        assert.equal(error.code, 'ERESPONSE');
        return true;
      });
      assert.equal(attempts, 1);
    }
  }
});

test('exact historical requires nonblank explicit start before sending; historical lists retain default', async () => {
  const calls = [];
  const helper = loadExpressionModule('application/lib/ts/orders.js', {
    console: { log: () => {}, error: () => {} },
    lib: {
      ts: {
        orderError,
        send: async (payload) => {
          calls.push(payload);
          return { Orders: [] };
        },
      },
    },
  });
  for (const start of [undefined, null, '', '   ', false, 0]) {
    await assert.rejects(helper({ account: 'A1', orderIds: ['O1'], historical: true, start }), (error) => {
      assert.equal(error.code, 'EHISTORICALSTART');
      assert.equal(error.retryable, false);
      return /explicit start/.test(error.message);
    });
  }
  assert.equal(calls.length, 0);
  await helper({ account: 'A1', historical: true, orderIds: [] });
  const since = new Date(new Date().setMonth(new Date().getMonth() - 1)).toISOString().split('T')[0];
  assert.equal(calls[0].data.since, since);
  assert.equal(calls[0].endpoint.length, 4);
});

test('exact orders preserve auth, transient, transport and malformed errors', async () => {
  const failures = [
    ...[401, 403, 429, 500, 502, 503, 504].map((status) => Object.assign(new Error(`HTTP ${status}`), { status })),
    Object.assign(new Error('network'), { code: 'ECONNRESET' }),
    Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('malformed JSON'), { code: 'ERESPONSE', status: 404 }),
  ];
  for (const historical of [false, true]) {
    for (const failure of failures) {
      let attempts = 0;
      const helper = loadExpressionModule('application/lib/ts/orders.js', {
        console: { log: () => {}, error: () => {} },
        setTimeout: (fn, delay) => {
          if (delay === 100) Promise.resolve().then(fn);
          return null;
        },
        clearTimeout: () => {},
        lib: {
          ts: {
            orderError,
            send: async () => {
              attempts += 1;
              throw failure;
            },
          },
        },
      });
      await assert.rejects(helper({ account: 'A1', orderIds: ['O1'], historical, start: '2020-01-01' }), (error) => error === failure);
      const retry = [429, 502, 503, 504].includes(failure.status) || ['ECONNRESET', 'ETIMEDOUT', 'ETIMEOUT'].includes(failure.code);
      assert.equal(attempts, retry ? 2 : 1);
    }
    for (const response of [
      null,
      [],
      {},
      { Orders: null },
      { Orders: {} },
      { Errors: {} },
      { Orders: [null] },
      { Orders: ['O1'] },
      { Orders: [{}] },
      { Orders: [{ OrderID: '' }] },
    ]) {
      let attempts = 0;
      const helper = loadExpressionModule('application/lib/ts/orders.js', {
        console: { log: () => {}, error: () => {} },
        lib: {
          ts: {
            orderError,
            send: async () => {
              attempts += 1;
              return response;
            },
          },
        },
      });
      await assert.rejects(
        helper({ account: 'A1', orderIds: ['O1'], historical, start: '2020-01-01' }),
        (error) => error.code === 'ERESPONSE',
      );
      assert.equal(attempts, 1);
    }
  }
});

test('exact orders diagnostics allow only bounded broker fields and safe request IDs', async () => {
  for (const [body, headers, message, requestId] of [
    [
      { Message: 'Order not found', RequestID: 'body-123', Authorization: 'Bearer access-secret', debug: 'body-secret' },
      new Map([
        ['x-request-id', 'header-123'],
        ['set-cookie', 'cookie-secret'],
      ]),
      'Order not found',
      'header-123',
    ],
    [
      { Errors: [{ Message: 'Order unavailable', requestId: 'body-456', token: 'access-secret' }] },
      new Map(),
      'Order unavailable',
      'body-456',
    ],
    [{ Message: 'Authorization: Bearer access-secret', RequestID: 'access-secret' }, new Map(), null, null],
    [{ Message: 'cookie=cookie-secret' }, new Map([['x-request-id', 'Bearer access-secret']]), null, null],
    [{ Message: 'm'.repeat(257), RequestID: 'r'.repeat(129) }, new Map(), null, null],
    ['raw-body-secret', new Map(), null, null],
  ]) {
    const logs = [];
    const globals = {
      console: { error: (...args) => logs.push(args), log: (...args) => logs.push(args) },
      fetch: async () => ({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      }),
      lib: {
        utils: { constructDomain: () => 'https://sim.example', constructURL: () => 'https://sim.example/orders/O1' },
        ts: { orderError },
      },
    };
    const send = loadExpressionModule('application/lib/ts/send.js', globals);
    await assert.rejects(
      send({ method: 'GET', endpoint: ['brokerage', 'accounts', 'A1', 'orders', 'O1'], token: 'access-secret' }),
      (error) => {
        assert.equal(error.upstream.brokerMessage, message);
        assert.equal(error.upstream.requestId, requestId);
        return error.status === 404;
      },
    );
    globals.lib.ts.send = send;
    const orders = loadExpressionModule('application/lib/ts/orders.js', globals);
    const input = { account: 'A1', orderIds: ['O1'], token: 'access-secret' };
    if (typeof body === 'object' && typeof body.Message === 'string') {
      assert.deepEqual(JSON.parse(JSON.stringify(await orders(input))), { errors: [], orders: [] });
    } else {
      await assert.rejects(orders(input), (error) => error.code === 'ERESPONSE' && error.status === 404);
    }
    for (const [label, log] of logs) {
      if (log.state === 'start') continue;
      if (label === 'TradeStation orders read:') {
        assert.equal(log.httpStatus, 404);
        assert.equal(log.endpoint, 'brokerage/accounts/A1/orders/O1');
        assert.equal(log.mode, 'current');
        assert.equal(log.account, 'A1');
      } else {
        assert.equal(log.status, 404);
        for (const key of ['endpoint', 'mode', 'account']) assert.equal(Object.hasOwn(log, key), false);
      }
      assert.equal(log.brokerMessage, message);
      assert.equal(log.requestId, requestId);
    }
    const serialized = JSON.stringify(logs);
    for (const secret of ['access-secret', 'body-secret', 'cookie-secret', 'raw-body-secret']) {
      assert.equal(serialized.includes(secret), false);
    }
  }
});

test('orders REST helper retries only transient reads and keeps request semantics', async () => {
  for (const status of [408, 429, 502, 503, 504]) {
    let attempts = 0;
    const helper = loadExpressionModule('application/lib/ts/orders.js', {
      setTimeout: (fn, delay) => {
        const timer = { cleared: false };
        if (delay < 7000) Promise.resolve().then(() => !timer.cleared && fn());
        return timer;
      },
      clearTimeout: (timer) => {
        timer.cleared = true;
      },
      lib: {
        ts: {
          orderError,
          send: async (payload) => {
            attempts += 1;
            assert.equal(payload.method, 'GET');
            assert.ok(payload.signal);
            if (attempts === 1) throw Object.assign(new Error(`HTTP ${status}`), { status });
            return { Errors: [], Orders: [{ AccountID: 'A1', OrderID: `O${status}` }] };
          },
        },
      },
    });

    const response = await helper({
      account: 'A1',
      live: '1',
      token: 'token',
      orderIds: [],
      limit: 25,
      historical: true,
      start: '2026-07-01',
    });
    assert.equal(attempts, 2);
    assert.equal(response.orders[0].OrderID, `O${status}`);
  }

  for (const status of [408, 429, 502, 503, 504]) {
    let attempts = 0;
    const helper = loadExpressionModule('application/lib/ts/orders.js', {
      setTimeout: (fn, delay) => {
        const timer = { cleared: false };
        if (delay < 7000) Promise.resolve().then(() => !timer.cleared && fn());
        return timer;
      },
      clearTimeout: (timer) => {
        timer.cleared = true;
      },
      lib: {
        ts: {
          orderError,
          send: async () => {
            attempts += 1;
            throw Object.assign(new Error(`HTTP ${status}`), { status });
          },
        },
      },
    });
    const error = await helper({ account: 'A1', token: 'token' }).catch((caught) => caught);
    assert.equal(attempts, 2);
    assert.equal(error.status, status);
    assert.equal(error.code === 'ETIMEOUT', status === 408);
  }

  for (const status of [400, 401, 403, 404]) {
    let attempts = 0;
    const helper = loadExpressionModule('application/lib/ts/orders.js', {
      lib: {
        ts: {
          orderError,
          send: async () => {
            attempts += 1;
            throw Object.assign(new Error(`HTTP ${status}`), { status });
          },
        },
      },
    });
    await assert.rejects(helper({ account: 'A1', token: 'token' }), (error) => error.status === status);
    assert.equal(attempts, 1);
  }

  for (const error of [
    Object.assign(new Error('invalid symbol'), { code: 'INVALID_SYMBOL', status: 400 }),
    Object.assign(new Error('malformed'), { code: 'ERESPONSE' }),
  ]) {
    let attempts = 0;
    const helper = loadExpressionModule('application/lib/ts/orders.js', {
      lib: {
        ts: {
          orderError,
          send: async () => {
            attempts += 1;
            throw error;
          },
        },
      },
    });
    await assert.rejects(helper({ account: 'A1', token: 'token' }));
    assert.equal(attempts, 1);
  }
});

test('orders REST helper bounds network and read timeouts to two attempts', async () => {
  let networkAttempts = 0;
  const network = loadExpressionModule('application/lib/ts/orders.js', {
    setTimeout: (fn, delay) => {
      const timer = { cleared: false };
      if (delay < 7000) Promise.resolve().then(() => !timer.cleared && fn());
      return timer;
    },
    clearTimeout: (timer) => {
      timer.cleared = true;
    },
    lib: {
      ts: {
        orderError,
        send: async () => {
          networkAttempts += 1;
          if (networkAttempts === 1) {
            throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
          }
          return { Errors: [], Orders: [{ OrderID: 'O1' }] };
        },
      },
    },
  });
  assert.equal((await network({ account: 'A1', token: 'token' })).orders.length, 1);
  assert.equal(networkAttempts, 2);

  let timeoutAttempts = 0;
  const timeout = loadExpressionModule('application/lib/ts/orders.js', {
    setTimeout: (fn) => {
      const timer = { cleared: false };
      Promise.resolve().then(() => !timer.cleared && fn());
      return timer;
    },
    clearTimeout: (timer) => {
      timer.cleared = true;
    },
    lib: {
      ts: {
        orderError,
        send: ({ signal }) => {
          timeoutAttempts += 1;
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), {
              once: true,
            });
          });
        },
      },
    },
  });
  await assert.rejects(timeout({ account: 'A1', token: 'token' }), (error) => error.code === 'ETIMEOUT');
  assert.equal(timeoutAttempts, 2);
});

test('orders REST helper bounds native fetch DNS and connect timeout failures', async () => {
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']) {
    for (const recover of [true, false]) {
      let attempts = 0;
      const helper = loadExpressionModule('application/lib/ts/orders.js', {
        setTimeout: (fn, delay) => {
          const timer = { cleared: false };
          if (delay < 7000) Promise.resolve().then(() => !timer.cleared && fn());
          return timer;
        },
        clearTimeout: (timer) => {
          timer.cleared = true;
        },
        lib: {
          ts: {
            orderError,
            send: async () => {
              attempts += 1;
              if (recover && attempts === 2) return { Errors: [], Orders: [{ OrderID: code }] };
              throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
            },
          },
        },
      });

      if (recover) {
        const response = await helper({ account: 'A1', token: 'token' });
        assert.equal(response.orders[0].OrderID, code);
      } else {
        const error = await helper({ account: 'A1', token: 'token' }).catch((caught) => caught);
        assert.equal(error.code === 'ETIMEOUT', code === 'UND_ERR_CONNECT_TIMEOUT');
      }
      assert.equal(attempts, 2);
    }
  }
});

test('orders REST helper rejects application TypeError without retry', async () => {
  for (const error of [
    new TypeError('Cannot read properties of undefined'),
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' } }),
  ]) {
    let attempts = 0;
    const helper = loadExpressionModule('application/lib/ts/orders.js', {
      lib: {
        ts: {
          orderError,
          send: async () => {
            attempts += 1;
            throw error;
          },
        },
      },
    });

    await assert.rejects(helper({ account: 'A1', token: 'token' }), TypeError);
    assert.equal(attempts, 1);
  }
});

test('orders REST helper stops timeout retry when deadline cannot fit backoff', async () => {
  let attempts = 0;
  const helper = loadExpressionModule('application/lib/ts/orders.js', {
    Date: { now: () => 1000 },
    setTimeout: () => ({ cleared: false }),
    clearTimeout: (timer) => {
      timer.cleared = true;
    },
    lib: {
      ts: {
        orderError,
        send: async () => {
          attempts += 1;
          throw Object.assign(new Error('HTTP 408'), { status: 408 });
        },
      },
    },
  });

  await assert.rejects(helper({ account: 'A1', token: 'token', deadline: 1050 }), (error) => error.code === 'ETIMEOUT');
  assert.equal(attempts, 1);
});

test('orders REST helper does not retry parent abort or malformed success', async () => {
  const controller = new AbortController();
  let abortAttempts = 0;
  const aborted = loadExpressionModule('application/lib/ts/orders.js', {
    lib: {
      ts: {
        orderError,
        send: async () => {
          abortAttempts += 1;
          controller.abort(new Error('batch failed'));
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        },
      },
    },
  });
  await assert.rejects(aborted({ account: 'A1', token: 'token', signal: controller.signal }), /batch failed|aborted/);
  assert.equal(abortAttempts, 1);

  let malformedAttempts = 0;
  const malformed = loadExpressionModule('application/lib/ts/orders.js', {
    lib: {
      ts: {
        orderError,
        send: async () => {
          malformedAttempts += 1;
          return { Errors: [], Orders: {} };
        },
      },
    },
  });
  await assert.rejects(malformed({ account: 'A1', token: 'token' }), /Orders/);
  assert.equal(malformedAttempts, 1);
});

test('orders diagnostics include bounded metadata without credentials or payloads', async () => {
  const entries = [];
  const helper = loadExpressionModule('application/lib/ts/orders.js', {
    console: {
      error: (...args) => entries.push(args),
      log: (...args) => entries.push(args),
    },
    lib: {
      ts: {
        orderError,
        send: async ({ meta }) => {
          meta.status = 200;
          return { Errors: [], Orders: [{ AccountID: 'A1', OrderID: 'O1', Secret: 'payload-secret' }] };
        },
      },
    },
  });

  await helper({ account: 'A1', token: 'access-secret' });
  const logs = entries.map((entry) => entry[1]);
  assert.equal(logs.length, 2);
  for (const log of logs) {
    for (const key of [
      'endpoint',
      'account',
      'mode',
      'attempt',
      'state',
      'durationMs',
      'httpStatus',
      'ordersCount',
      'retryable',
      'retryAttempt',
    ]) {
      assert.equal(Object.hasOwn(log, key), true, key);
    }
  }
  const serialized = JSON.stringify(entries);
  assert.equal(serialized.includes('access-secret'), false);
  assert.equal(serialized.includes('payload-secret'), false);
});

test('orders batch overlaps at most three accounts and preserves result order', async () => {
  const active = { count: 0, max: 0 };
  const started = [];
  const completed = [];
  const delays = { A1: 40, A2: 5, A3: 15, A4: 5, A5: 5, A6: 5 };
  const calls = [];
  const batch = loadExpressionModule('application/lib/ts/ordersBatch.js', {
    lib: {
      ts: {
        orders: async (payload) => {
          calls.push(payload);
          started.push(payload.account);
          active.count += 1;
          active.max = Math.max(active.max, active.count);
          await new Promise((resolve) => setTimeout(resolve, delays[payload.account]));
          active.count -= 1;
          completed.push(payload.account);
          return { errors: [], orders: [{ AccountID: payload.account, OrderID: `O-${payload.account}` }] };
        },
      },
    },
  });
  const contracts = Object.keys(delays).map((account, index) => ({ account, live: index % 2 }));
  const result = await batch({
    contracts,
    token: 'token',
    orderIds: [],
    limit: 25,
    historical: true,
    start: '2026-07-01',
  });

  assert.equal(active.max, 3);
  assert.equal(started.slice(0, 3).join(','), 'A1,A2,A3');
  assert.equal(completed.indexOf('A2') < completed.indexOf('A1'), true);
  assert.equal(started.indexOf('A4') < completed.indexOf('A1'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.map((order) => order.AccountID))), Object.keys(delays));
  assert.equal(calls.length, contracts.length);
  assert.ok(calls.every((call) => call.orderIds.length === 0));
  assert.ok(calls.every((call) => call.limit === 25 && call.historical === true && call.start === '2026-07-01'));
});

test('orders batch aborts active reads and never returns a partial snapshot', async () => {
  const started = [];
  const aborted = [];
  const batch = loadExpressionModule('application/lib/ts/ordersBatch.js', {
    lib: {
      ts: {
        orders: ({ account, signal }) => {
          started.push(account);
          if (account === 'A1') {
            return Promise.resolve({ errors: [{ Message: 'account unavailable' }], orders: [] });
          }
          return new Promise((resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted.push(account);
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
              },
              { once: true },
            );
          });
        },
      },
    },
  });

  await assert.rejects(
    batch({
      contracts: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map((account) => ({ account, live: true })),
      token: 'token',
    }),
    /A1|account/i,
  );
  assert.deepEqual(started, ['A1', 'A2', 'A3']);
  assert.deepEqual(aborted.sort(), ['A2', 'A3']);
});

test('orders batch deadline aborts active reads with ETIMEOUT', async () => {
  const signals = [];
  const batch = loadExpressionModule('application/lib/ts/ordersBatch.js', {
    setTimeout: (fn, delay) => {
      const timer = { cleared: false };
      if (delay === 18000) Promise.resolve().then(() => !timer.cleared && fn());
      return timer;
    },
    clearTimeout: (timer) => {
      timer.cleared = true;
    },
    lib: {
      ts: {
        orders: ({ signal }) => {
          signals.push(signal);
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), {
              once: true,
            });
          });
        },
      },
    },
  });

  await assert.rejects(batch({ contracts: [{ account: 'A1', live: true }], token: 'token' }), (error) => error.code === 'ETIMEOUT');
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true);
});

const ordersOutcomeRow = {
  AccountID: 'A1',
  OrderID: 'O1',
  Status: 'ACK',
  OrderType: 'Market',
  Currency: 'USD',
  Duration: 'DAY',
  OpenedDateTime: '2026-07-01T15:30:00Z',
  Legs: [{ Symbol: 'TSLA', BuyOrSell: 'Buy', AssetType: 'STOCK', QuantityOrdered: '2', ExecQuantity: '0' }],
};

test('opt-in orders API retains five accounts when the sixth body reaches the shared deadline', async () => {
  let expire;
  let active = 0;
  let maximum = 0;
  let finished = 0;
  const globals = {
    setTimeout: (fn) => {
      expire ??= fn;
      return {};
    },
    clearTimeout: () => {},
    domain: { ts: { clients: { getClient: async () => ({ tokens: { access: 'access-secret' } }) } } },
    lib: {
      ts: {
        orderError,
        send: async ({ endpoint, live, signal, meta }) => {
          active += 1;
          maximum = Math.max(maximum, active);
          meta.phase = 'body';
          meta.status = 200;
          if (endpoint[2] === 'A1' && !live) {
            await new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => reject(new Error('access-secret https://private.example')), { once: true });
            });
          }
          await Promise.resolve();
          active -= 1;
          finished += 1;
          return { Orders: [{ ...ordersOutcomeRow, AccountID: endpoint[2], OrderID: `O-${endpoint[2]}` }] };
        },
      },
    },
  };
  globals.lib.ts.orders = loadExpressionModule('application/lib/ts/orders.js', globals);
  globals.lib.ts.ordersBatch = loadExpressionModule('application/lib/ts/ordersBatch.js', globals);
  const api = loadExpressionModule('application/api/account/historicalorders.js', globals);
  const contracts = ['A1', 'A2', 'A1', 'A4', 'A5', 'A6'].map((account, index) => ({ account, live: index % 2 === 0 && index > 0 }));
  const pending = api.method({ contracts, start: '2026-07-01', withOutcomes: true });
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  assert.equal(finished, 5);
  expire();
  const result = JSON.parse(JSON.stringify(await pending));
  assert.equal(maximum, 3);
  assert.equal(result.complete, false);
  assert.deepEqual(
    result.outcomes.map(({ account, live }) => ({ account, live })),
    contracts,
  );
  assert.deepEqual(
    result.outcomes.map(({ state }) => state),
    ['timeout', ...Array(5).fill('complete')],
  );
  assert.ok(result.outcomes.every(({ source }) => source === 'historical'));
  assert.equal(result.outcomes.slice(1).flatMap(({ orders }) => orders).length, 5);
  assert.ok(result.outcomes.slice(1).every(({ account, orders }) => orders[0].OrderID === `O-${account}`));
  assert.deepEqual(result.outcomes[0].error, { code: 'ETIMEOUT', phase: 'body', httpStatus: 200 });
  assert.equal(result.outcomes[0].complete, false);
  assert.doesNotMatch(JSON.stringify(result), /access-secret|https:|NextToken/);
});

test('opt-in batch isolates transport errors and retains success across global abort with queued accounts', async () => {
  for (const stop of ['local_error', 'deadline', 'caller_abort']) {
    let expire;
    const controller = new AbortController();
    const started = [];
    const batch = loadExpressionModule('application/lib/ts/ordersBatch.js', {
      setTimeout: (fn) => {
        expire = fn;
        return {};
      },
      clearTimeout: () => {},
      lib: {
        ts: {
          orders: async ({ account, signal }) => {
            started.push(account);
            if (account === 'A1') {
              return { orders: [{ OrderID: 'O1' }], outcome: { state: 'complete', complete: true, hasMore: false } };
            }
            if (stop === 'local_error') {
              throw Object.assign(new Error('access-secret https://private.example'), {
                cause: { code: 'ECONNRESET' },
                phase: 'body',
                httpStatus: 502,
              });
            }
            return await new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            });
          },
        },
      },
    });
    const pending = batch({
      contracts: Array.from({ length: 6 }, (_, index) => ({ account: `A${index + 1}`, live: true })),
      token: 'access-secret',
      withOutcomes: true,
      signal: controller.signal,
    });
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    if (stop === 'caller_abort') {
      controller.abort(new Error('caller cancelled'));
      await assert.rejects(pending, /caller cancelled/);
      continue;
    }
    if (stop === 'deadline') expire();
    const result = JSON.parse(JSON.stringify(await pending));
    assert.equal(result.complete, false);
    assert.deepEqual(result.outcomes[0].orders, [{ OrderID: 'O1' }]);
    assert.equal(result.outcomes[0].state, 'complete');
    if (stop === 'deadline') {
      assert.deepEqual(
        result.outcomes.map(({ state }) => state),
        ['complete', 'timeout', 'timeout', 'timeout', 'not_started', 'not_started'],
      );
      assert.equal(started.length, 4);
    } else {
      assert.equal(started.length, 6);
      assert.ok(result.outcomes.slice(1).every(({ state, error }) => state === 'error' && error.code === 'ECONNRESET'));
    }
    assert.doesNotMatch(JSON.stringify(result), /access-secret|https:/);
  }
});

test('opt-in orders APIs validate positive rows and completeness metadata without exposing continuation tokens', async () => {
  const row = ordersOutcomeRow;
  const filled = { ...row, Status: 'FLL', ClosedDateTime: '2026-07-01T15:31:00Z', Legs: [{ ...row.Legs[0], ExecQuantity: '2' }] };
  const option = { ...row, Legs: [{ ...row.Legs[0], Symbol: 'TSLA 261218C300', AssetType: 'STOCKOPTION', BuyOrSell: 'BuyToOpen' }] };
  const invalidRows = [
    { AccountID: 'A1', OrderID: 'O1', Legs: [{ Symbol: 'TSLA' }] },
    ...[undefined, '', 'UNKNOWN', 'OTHER', 'ASS', 'BRC'].map((Status) => ({ ...row, Status })),
    { ...row, Duration: 'DYP' },
    ...['OrderType', 'Currency', 'Duration', 'OpenedDateTime'].map((field) => ({ ...row, [field]: undefined })),
    ...[
      { Symbol: '' },
      { BuyOrSell: undefined },
      { BuyOrSell: 'invalid' },
      { AssetType: undefined },
      { AssetType: 'UNKNOWN' },
      ...['FUTURE', 'FUTUREOPTION', 'FOREX', 'CURRENCYOPTION', 'INDEX', 'INDEXOPTION'].map((AssetType) => ({ AssetType })),
      { QuantityOrdered: undefined },
      { QuantityOrdered: '' },
      { QuantityOrdered: null },
      { QuantityOrdered: true },
      { QuantityOrdered: 'not-a-number' },
      { QuantityOrdered: '-1' },
      { QuantityOrdered: Infinity },
      { ExecQuantity: 'not-a-number' },
      { ExecQuantity: null },
      { ExecQuantity: 'Infinity' },
      { ExecQuantity: '-1' },
      { ExecQuantity: '3' },
    ].map((leg) => ({ ...row, Legs: [{ ...row.Legs[0], ...leg }] })),
    { ...row, OpenedDateTime: 'today' },
    { ...row, ClosedDateTime: 'tomorrow' },
    { ...filled, ClosedDateTime: 'not-a-date' },
    { ...filled, ClosedDateTime: '2026-06-30T15:30:00Z' },
    { ...row, OrderType: 'Limit' },
    { ...row, OrderType: 'Limit', LimitPrice: '210', Legs: [{ ...row.Legs[0], ExecutionPrice: 'not-a-number' }] },
    { ...row, OrderType: 'StopMarket' },
    { ...row, OrderType: 'StopLimit', LimitPrice: '210' },
    { ...row, OrderType: 'StopLimit', StopPrice: '200' },
    { ...row, OrderType: 'StopLimit', Legs: [{ ...row.Legs[0], ExecutionPrice: '210' }] },
    { ...row, OrderType: 'Limit', Legs: [{ ...row.Legs[0], ExecutionPrice: '210' }, row.Legs[0]] },
    ...[undefined, 'not-a-number', '0'].map((ExecQuantity) => ({ ...filled, Legs: [{ ...filled.Legs[0], ExecQuantity }] })),
  ];
  const cases = [
    [{ Orders: [] }, 'complete', false, 0],
    [{ Orders: [row] }, 'complete', false, 1],
    [{ Orders: [filled] }, 'complete', false, 1],
    ...[undefined, null, filled.ClosedDateTime].map((ClosedDateTime) => [
      { Orders: [{ ...filled, Status: 'FLP', ClosedDateTime, Legs: [{ ...filled.Legs[0], ExecQuantity: '1', QuantityRemaining: '1' }] }] },
      ClosedDateTime === undefined || ClosedDateTime === null ? 'partial' : 'complete',
      false,
      1,
    ]),
    ...['DON', 'OPN', 'OUT', 'REJ', 'FAILED'].map((Status) => [{ Orders: [{ ...row, Status }] }, 'complete', false, 1]),
    ...['DAY+', 'GTC', 'GTC+'].map((Duration) => [{ Orders: [{ ...row, Duration }] }, 'complete', false, 1]),
    ...[undefined, null].flatMap((ClosedDateTime) => [
      [{ Orders: [{ ...row, ClosedDateTime }] }, 'complete', false, 1],
      [{ Orders: [{ ...filled, ClosedDateTime }] }, 'partial', false, 1],
    ]),
    ...['Buy', 'Sell', 'SellShort', 'BuyToCover'].map((BuyOrSell) => [
      { Orders: [{ ...row, Legs: [{ ...row.Legs[0], BuyOrSell }] }] },
      'complete',
      false,
      1,
    ]),
    ...['BuyToOpen', 'BuyToClose', 'SellToOpen', 'SellToClose'].flatMap((action) =>
      [action, action.toUpperCase(), action.toLowerCase()].map((BuyOrSell) => [
        { Orders: [row, { ...option, OrderID: 'O2', Legs: [{ ...option.Legs[0], BuyOrSell }] }] },
        'complete',
        false,
        2,
      ]),
    ),
    ...[
      { OrderType: 'Limit', LimitPrice: '210' },
      { OrderType: 'Limit', LimitPrice: '210', Legs: [{ ...row.Legs[0], ExecutionPrice: null }] },
      { OrderType: 'Limit', Legs: [{ ...row.Legs[0], ExecutionPrice: '210' }] },
      { OrderType: 'StopMarket', StopPrice: '200' },
      { OrderType: 'StopLimit', StopPrice: '200', LimitPrice: '210' },
      { OrderType: 'StopLimit', StopPrice: '200', Legs: [{ ...row.Legs[0], ExecutionPrice: '210' }] },
    ].map((prices) => [{ Orders: [{ ...row, ...prices }] }, 'complete', false, 1]),
    [{ Orders: [{ ...row, Status: 'CAN' }] }, 'complete', false, 1],
    [{ Orders: [{ ...option, Status: 'CAN' }] }, 'complete', false, 1],
    [{ Orders: [{ ...filled, Legs: [{ ...option.Legs[0], ExecQuantity: '2' }] }] }, 'complete', false, 1],
    [
      { Orders: [{ ...filled, Status: 'FPR', ClosedDateTime: null, Legs: [{ ...option.Legs[0], ExecQuantity: '1' }] }] },
      'complete',
      false,
      1,
    ],
    [{ Orders: [{ ...row, Legs: [{ ...row.Legs[0], Symbol: '$SPX.X', AssetType: 'IDX' }] }] }, 'complete', false, 1],
    [{ Orders: [{ ...row, Legs: [{ ...row.Legs[0], QuantityOrdered: '0', ExecQuantity: 0 }] }] }, 'complete', false, 1],
    [{ Orders: [{ ...row, Legs: [{ ...row.Legs[0], ExecQuantity: undefined }] }] }, 'complete', false, 1],
    [{ Orders: [{ ...filled, Status: 'FPR', ClosedDateTime: undefined, Legs: [filled.Legs[0], row.Legs[0]] }] }, 'complete', false, 1],
    [{ Orders: [row], NextToken: 'cursor-secret' }, 'partial', true, 1],
    [{ Orders: [], NextToken: 'cursor-secret' }, 'partial', true, 0],
    [{ Orders: [row], Errors: [{ Error: 'FAILED', Message: 'access-secret https://private.example' }] }, 'partial', false, 1],
    [{ Orders: [row, null, { ...row, AccountID: 'OTHER' }, { OrderID: 'O2' }] }, 'partial', false, 1],
    [{ Orders: [row], Errors: {} }, 'partial', false, 1],
    [{ Orders: [row], Errors: null }, 'partial', false, 1],
    [{ Orders: [row], NextToken: {} }, 'partial', undefined, 1],
    [{ Orders: [row], Page: { NextToken: 'cursor-secret' } }, 'partial', undefined, 1],
    [{}, 'error', false, 0],
    [{ Orders: null }, 'error', false, 0],
    [{ Orders: {} }, 'error', false, 0],
    [{ Orders: [null] }, 'error', false, 0],
    [{ Errors: [{ Error: 'FAILED' }] }, 'error', false, 0],
    [{ Orders: [row, { ...row, Status: 'CAN' }] }, 'error', false, 0],
    [{ Orders: [{ ...row, OrderID: 'O3' }] }, 'error', false, 0],
    ...invalidRows.flatMap((invalid) => [
      [{ Orders: [invalid] }, 'error', false, 0],
      [{ Orders: [row, { ...invalid, OrderID: 'O2' }] }, 'partial', false, 1],
    ]),
  ];
  for (const historical of [false, true]) {
    let response;
    const globals = {
      domain: { ts: { clients: { getClient: async () => ({ tokens: { access: 'access-secret' } }) } } },
      lib: { ts: { orderError, send: async () => response } },
    };
    globals.lib.ts.orders = loadExpressionModule('application/lib/ts/orders.js', globals);
    globals.lib.ts.ordersBatch = loadExpressionModule('application/lib/ts/ordersBatch.js', globals);
    const api = loadExpressionModule(`application/api/account/${historical ? 'historicalorders' : 'orders'}.js`, globals);
    const input = { contracts: [{ account: 'A1', live: true }], start: '2026-07-01', orders: ['O1', 'O2'], withOutcomes: true };
    for (const [body, state, hasMore, count] of cases) {
      response = body;
      const result = JSON.parse(JSON.stringify(await api.method(input)));
      const outcome = result.outcomes[0];
      assert.equal(outcome.state, state);
      assert.equal(outcome.hasMore, hasMore);
      assert.equal(outcome.orders.length, count);
      assert.equal(outcome.complete, state === 'complete');
      assert.equal(result.complete, state === 'complete');
      assert.equal(outcome.source, historical ? 'historical' : 'current');
      assert.equal(outcome.account, 'A1');
      assert.equal(outcome.live, true);
      if (count) assert.deepEqual(outcome.orders, JSON.parse(JSON.stringify(body.Orders.slice(0, count))));
      assert.doesNotMatch(JSON.stringify(result), /cursor-secret|access-secret|https:|NextToken/);
      if (outcome.error) assert.deepEqual(Object.keys(outcome.error), ['code', 'phase', 'httpStatus']);
    }
    const contracts = Array.from({ length: 6 }, (_, index) => ({ account: `A${index + 1}`, live: index % 2 === 0 }));
    for (const invalid of [invalidRows[0], ...['ASS', 'BRC'].map((Status) => ({ ...row, Status })), { ...row, OrderType: 'Limit' }]) {
      globals.lib.ts.send = async ({ endpoint }) => {
        const evidence = endpoint[2] === 'A6' ? invalid : option;
        return { Orders: [{ ...evidence, AccountID: endpoint[2], OrderID: `O-${endpoint[2]}` }] };
      };
      const mixed = JSON.parse(JSON.stringify(await api.method({ ...input, contracts, orders: [] })));
      assert.equal(mixed.complete, false);
      assert.deepEqual(
        mixed.outcomes.map(({ state }) => state),
        [...Array(5).fill('complete'), 'error'],
      );
      assert.ok(
        mixed.outcomes.every(
          ({ account, live, source }, index) =>
            account === contracts[index].account && live === contracts[index].live && source === (historical ? 'historical' : 'current'),
        ),
      );
      assert.deepEqual(
        mixed.outcomes.flatMap(({ orders }) => orders.map(({ OrderID }) => OrderID)),
        ['O-A1', 'O-A2', 'O-A3', 'O-A4', 'O-A5'],
      );
      assert.doesNotMatch(JSON.stringify(mixed), /cursor-secret|access-secret|https:|NextToken/);
    }
    globals.lib.ts.send = async () => response;
    response = { Orders: invalidRows };
    assert.deepEqual(
      JSON.parse(JSON.stringify(await api.method({ ...input, withOutcomes: false }))),
      JSON.parse(JSON.stringify(invalidRows)),
    );
    response = {};
    assert.deepEqual(JSON.parse(JSON.stringify(await api.method({ ...input, orders: [], withOutcomes: 'true' }))), []);
  }
});

test('orders APIs use token-ready clients and the shared batch policy', async () => {
  for (const file of ['application/api/account/orders.js', 'application/api/account/historicalorders.js']) {
    const clientCalls = [];
    const batchCalls = [];
    const api = loadExpressionModule(file, {
      domain: {
        ts: {
          clients: {
            getClient: async (payload) => {
              clientCalls.push(payload);
              return { tokens: { access: 'token' } };
            },
          },
        },
      },
      lib: {
        ts: {
          ordersBatch: async (payload) => {
            batchCalls.push(payload);
            return [{ OrderID: 'O1' }];
          },
        },
      },
    });
    assert.equal(api.access, 'public');
    assert.equal(api.parameters, 'json');
    assert.equal(api.returns, 'json');
    assert.equal(typeof api.errors, 'object');
    assert.equal(typeof api.validate, 'function');
    const result = await api.method({
      contracts: [{ account: 'A1', live: true }],
      orders: ['O1'],
      limit: 25,
      start: '2026-07-01',
    });
    assert.equal(result[0].OrderID, 'O1');
    assert.deepEqual(JSON.parse(JSON.stringify(clientCalls)), [{ sync: false }]);
    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0].token, 'token');
    assert.deepEqual(batchCalls[0].orderIds, ['O1']);
    assert.equal(batchCalls[0].limit, 25);
    assert.equal(Boolean(batchCalls[0].historical), file.includes('historicalorders'));
    assert.equal(batchCalls[0].start, file.includes('historicalorders') ? '2026-07-01' : undefined);
  }
});

test('clients keep cold setup single-flight while token-ready mode skips brokerage sync', async () => {
  let factories = 0;
  let refreshes = 0;
  let syncs = 0;
  let lifetimes = 0;
  const client = {
    tokens: {},
    key: {},
    refreshAccessToken: async () => {
      refreshes += 1;
      await Promise.resolve();
    },
    syncBrokerageStreams: async () => {
      syncs += 1;
    },
    lifetime: () => {
      lifetimes += 1;
    },
  };
  const clients = loadExpressionModule('application/domain/ts/clients.js', {
    domain: {
      ts: {
        client: async () => {
          factories += 1;
          return client;
        },
      },
    },
    config: { ts: { ptfin: { rtoken: 'refresh', pkey: 'key', secret: 'secret' } } },
  });

  const [first, second] = await Promise.all([clients.getClient({ sync: false }), clients.getClient({ sync: false })]);
  assert.equal(first, client);
  assert.equal(second, client);
  assert.equal(factories, 1);
  assert.equal(refreshes, 1);
  assert.equal(lifetimes, 1);
  assert.equal(syncs, 0);

  assert.equal(await clients.getClient({}), client);
  assert.equal(syncs, 1);
});

test('generic TradeStation send forwards abort signal and never retries POST', async () => {
  const controller = new AbortController();
  const calls = [];
  const send = loadExpressionModule('application/lib/ts/send.js', {
    fetch: async (url, options) => {
      calls.push({ url, options });
      throw new TypeError('fetch failed');
    },
    lib: {
      utils: {
        constructDomain: () => 'https://sim.example',
        constructURL: () => 'https://sim.example/v3/orders',
      },
    },
  });

  await assert.rejects(
    send({ method: 'POST', endpoint: ['orders'], token: 'token', data: { Symbol: 'TSLA' }, signal: controller.signal }),
    /fetch failed/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[0].options.method, 'POST');
});

test('generic TradeStation send logs error metadata without response bodies', async () => {
  const logs = [];
  const send = loadExpressionModule('application/lib/ts/send.js', {
    console: {
      error: (...args) => logs.push(args),
    },
    fetch: async () => ({
      ok: false,
      status: 503,
      statusText: 'Unavailable',
      headers: new Map(),
      text: async () => 'orders-payload-secret',
    }),
    lib: {
      utils: {
        constructDomain: () => 'https://sim.example',
        constructURL: () => 'https://sim.example/v3/orders',
      },
    },
  });

  await assert.rejects(send({ method: 'GET', endpoint: ['orders'], token: 'access-secret' }), (error) => error.status === 503);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('orders-payload-secret'), false);
  assert.equal(serialized.includes('access-secret'), false);
});

test('brokerage order stream replaces stale entries, reconciles and hydrates packets', async () => {
  const orderState = loadExpressionModule('application/domain/ts/orders.js', {});
  const queued = [];
  const streams = [];
  let snapshots = 0;
  const factory = loadExpressionModule('application/domain/ts/client.js', {
    domain: {
      queue: { addTask: (task) => queued.push(task) },
      ts: {
        orders: orderState,
        positions: {
          setPosition: () => null,
          clearPosition: () => {},
        },
      },
    },
    lib: {
      utils: { makeSymbol: (symbol) => ({ symbol }), readPositionQuantity: () => 0 },
      ptfin: { getContract: async () => [{ account: 'A1', live: true }] },
      ts: {
        orders: async ({ historical }) => {
          snapshots += 1;
          return historical
            ? { errors: [], orders: [] }
            : { errors: [], orders: [{ AccountID: 'A1', OrderID: 'O1', Status: 'ACK', Legs: [{ Symbol: 'TSLA' }] }] };
        },
        refresh: async () => {},
        stream: ({ endpoint, onData, onError, onStatus }) => {
          const stream = {
            endpoint,
            onData,
            onError,
            onStatus,
            state: 'starting',
            shouldReconnect: true,
            connected: false,
            initiateStream: async () => {
              stream.state = 'active';
              stream.connected = true;
            },
            stopStream: async () => {
              stream.state = 'stopped';
              stream.shouldReconnect = false;
              stream.connected = false;
            },
          };
          streams.push(stream);
          return stream;
        },
      },
    },
  });
  const client = await factory();
  client.tokens.access = 'token';
  await client.syncBrokerageStreams({ name: 'ptfin' });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();

  const first = streams.find((stream) => stream.endpoint.at(-1) === 'orders');
  assert.equal(snapshots, 2);
  assert.equal(queued.length, 1);

  first.onData({ OrderID: 'O1', Status: 'FLL' });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  assert.equal(queued.length, 2);
  assert.equal(queued[1].data.data.AccountID, 'A1');
  assert.equal(queued[1].data.data.Legs[0].Symbol, 'TSLA');

  first.onData({ OrderID: 'O2' });
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  assert.equal(
    queued.some((task) => task.data.data.OrderID === 'O2'),
    false,
  );
  assert.ok(snapshots >= 4);

  first.state = 'failed';
  first.shouldReconnect = false;
  first.connected = false;
  client.brokerage.ready = true;
  await client.syncBrokerageStreams({ name: 'ptfin' });
  assert.notEqual(client.streams.orders.A1, first);
  assert.ok(streams.filter((stream) => stream.endpoint.at(-1) === 'orders').length >= 2);
});

test('order stream lifecycle reconciles transient recovery and single-flights authorization refresh', async () => {
  const orderState = loadExpressionModule('application/domain/ts/orders.js', {});
  const streams = [];
  let refreshes = 0;
  let snapshots = 0;
  const factory = loadExpressionModule('application/domain/ts/client.js', {
    domain: {
      queue: { addTask: () => {} },
      ts: {
        orders: orderState,
        positions: { setPosition: () => null, clearPosition: () => {} },
      },
    },
    lib: {
      utils: { makeSymbol: (symbol) => ({ symbol }), readPositionQuantity: () => 0 },
      ptfin: { getContract: async () => [{ account: 'A1', live: true }] },
      ts: {
        orders: async () => {
          snapshots += 1;
          return { errors: [], orders: [] };
        },
        refresh: async () => {
          refreshes += 1;
        },
        stream: ({ endpoint, onStatus }) => {
          const stream = {
            endpoint,
            onStatus,
            state: 'starting',
            shouldReconnect: true,
            connected: false,
            initiateStream: async () => {
              stream.state = 'active';
              stream.connected = true;
            },
            stopStream: async () => {
              stream.state = 'stopped';
              stream.shouldReconnect = false;
            },
          };
          streams.push(stream);
          return stream;
        },
      },
    },
  });
  const client = await factory();
  client.tokens.access = 'token';
  await client.syncBrokerageStreams({ name: 'ptfin' });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  const orderStream = streams.find((stream) => stream.endpoint.at(-1) === 'orders');
  const initialSnapshots = snapshots;

  orderStream.onStatus({ state: 'recovering', reason: 'heartbeat.timeout', terminal: false });
  orderStream.onStatus({ state: 'active', reason: 'reconnected', terminal: false });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  assert.ok(snapshots > initialSnapshots);

  const auth = { state: 'failed', reason: 'upstream.authorization', terminal: true, error: { classification: 'authorization' } };
  orderStream.onStatus(auth);
  orderStream.onStatus(auth);
  for (let turn = 0; turn < 30; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(refreshes, 1);
  assert.ok(streams.filter((stream) => stream.endpoint.at(-1) === 'orders').length >= 2);
});

(async () => {
  let failed = 0;

  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`not ok - ${name}`);
      console.error(error && error.stack ? error.stack : error);
    }
  }

  if (failed > 0) {
    console.error(`\n${failed} test(s) failed`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n${tests.length} test(s) passed`);
})();
