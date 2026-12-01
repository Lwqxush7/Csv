import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { isAllowedProxyHost, isBlockedIp, isBlockedHost } from '../server.js';

function loadAppTestApi() {
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const scriptMatches = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  const mainMatch = scriptMatches.find(m => m[1].includes("const ALL_TF = ['M1'"));
  assert.ok(mainMatch, 'Main inline script not found in index.html');

  const rawScript = mainMatch[1];
  // 1) Syntax check exact production script
  new vm.Script(rawScript, { filename: 'index.html:inline-script' });

  // 2) Expose pure helpers & state for unit testing inside isolated VM
  const closingIdx = rawScript.lastIndexOf('})();');
  assert.ok(closingIdx !== -1, 'Could not find outer IIFE closing })();');

  const exportedVars = [
    'ALL_TF', 'TF_SEC', 'TF_PROFILES', 'PAIRS', 'STORE', 'KNOWN_DIRECT_CORS_HOSTS', 'state',
    'humanizeProviderError', 'toBrokerDailyMidnight', 'foldSundayIntoMondayD1',
    'parseInsightSentrySeries', 'buildPropJournalTfBars', 'auditPropJournalExport',
    'getCsvExportSymbol', 'splitCsvLine', 'detectCsvDelimiter', 'parseCsvNumber',
    'detectDateMonthFirst', 'applySourceTzToUtcSec', 'parseCsvTimeValue',
    'inferMetaFromFilename', 'parseSingleExternalCsvText', 'mergeLocalCsvCollection',
    'mergeLocalIntoResult', 'getCorsRoutes', 'resolveBiquoteSyms', 'computeMissingRanges',
    'loadUiPreferences', 'saveUiPreferences', 'getCalendarBucketEndBound',
    'estimateFetchPreflight', 'computeDynamicResultMeta', 'sliceBarsByDateRange',
    'computeSessionMarkers', 'computeSourceTransitionMarkers', 'CRC32_TABLE', 'crc32'
  ].join(', ');

  const instrumentedScript =
    rawScript.slice(0, closingIdx) +
    `\n  globalThis.__CFD_TEST_API__ = { ${exportedVars} };\n})();`;

  const elementCache = new Map();
  const lsData = new Map();
  const makeEl = (id = '') => ({
    id,
    value: '',
    checked: id === 'volumeChk' || id === 'pjCompatChk' || id === 'localMergePjCompatChk' || id === 'localMergeVolChk' || id === 'idbCacheChk',
    disabled: false,
    textContent: '',
    innerHTML: '',
    min: '',
    max: '',
    options: [
      { value: 'UTC' },
      { value: 'Europe/Athens' },
      { value: 'UTC+2' },
      { value: 'UTC+3' },
      { value: 'Europe/Istanbul' },
      { value: 'America/New_York' },
      { value: 'Europe/London' }
    ],
    style: {
      setProperty() {},
      removeProperty() {},
      display: ''
    },
    dataset: {},
    classList: {
      _set: new Set(),
      add(...cls) { cls.forEach(c => this._set.add(c)); },
      remove(...cls) { cls.forEach(c => this._set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) { this._set.delete(c); return false; }
          this._set.add(c); return true;
        }
        if (force) { this._set.add(c); return true; }
        this._set.delete(c); return false;
      },
      contains(c) { return this._set.has(c); }
    },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
    getContext() { return null; },
    focus() {},
    click() {}
  });

  const getEl = id => {
    if (!elementCache.has(id)) elementCache.set(id, makeEl(id));
    return elementCache.get(id);
  };

  // Seed default selects so loadUiPreferences doesn't crash or read empty
  getEl('sourcePrioritySelect').value = 'biquote';
  getEl('localMergeTzSelect').value = 'UTC';
  getEl('tfProfileSelect').value = 'all';

  const context = {
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Uint8Array,
    Uint32Array,
    TextEncoder,
    DataView,
    RegExp,
    Error,
    Promise,
    JSON,
    Intl,
    URL,
    URLSearchParams,
    Blob: class MockBlob {},
    ResizeObserver: class MockResizeObserver { observe() {} },
    AudioContext: null,
    webkitAudioContext: null,
    localStorage: {
      getItem: k => (lsData.has(k) ? lsData.get(k) : null),
      setItem: (k, v) => lsData.set(k, String(v)),
      removeItem: k => lsData.delete(k)
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },
    location: new URL('http://localhost:3000/'),
    history: { replaceState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    fetch: async () => ({
      ok: true,
      headers: { get: () => 'application/json' },
      text: async () => '{"configured":true}',
      json: async () => ({ configured: true })
    }),
    document: {
      hidden: false,
      referrer: '',
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener() {}
    },
    window: null
  };
  context.window = {
    matchMedia: () => ({ matches: false }),
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener() {},
    __DOM_GET__: getEl
  };
  context.globalThis = context;

  vm.runInNewContext(instrumentedScript, context);
  return { api: context.__CFD_TEST_API__, getEl, lsData };
}

const { api, getEl } = loadAppTestApi();

test('server proxy security allowlist and IP/host SSRF guards work properly', () => {
  assert.equal(isAllowedProxyHost('query1.finance.yahoo.com'), true);
  assert.equal(isAllowedProxyHost('biquote.io'), true);
  assert.equal(isAllowedProxyHost('2026-11-01.currency-api.pages.dev'), true);
  assert.equal(isAllowedProxyHost('evil.example.com'), false);
  assert.equal(isAllowedProxyHost('localhost'), false);

  assert.equal(isBlockedHost('localhost'), true);
  assert.equal(isBlockedHost('metadata.google.internal'), true);
  assert.equal(isBlockedHost('api.twelvedata.com'), false);

  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('10.0.0.5'), true);
  assert.equal(isBlockedIp('172.16.0.1'), true);
  assert.equal(isBlockedIp('192.168.1.1'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.equal(isBlockedIp('::1'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('fe80::1'), true);
  assert.equal(isBlockedIp('8.8.8.8'), false);
});

test('humanizeProviderError strips raw JSON, truncated JSON, abort noise, and duplicate labels', () => {
  assert.equal(
    api.humanizeProviderError('Twelve Data: {"status":false,"code":101,"info":{"credit_count":0}}', 'Twelve Data'),
    'Twelve Data: API kotası doldu veya anahtar geçersiz'
  );
  assert.equal(
    api.humanizeProviderError('{"status":false,"code":400,"msg":"Quota limit exceeded"', 'FCS API'),
    'FCS API: Quota limit exceeded'
  );
  assert.equal(
    api.humanizeProviderError('signal is aborted without reason', 'EODHD'),
    'EODHD: Zaman aşımı (yanıt gelmedi)'
  );
  assert.equal(
    api.humanizeProviderError('Yahoo: Yahoo: Failed to fetch', 'Yahoo'),
    'Yahoo: Ağ/CORS erişim hatası'
  );
});

test('CRC32 lookup table computes standard IEEE CRC32 accurately', () => {
  assert.equal(api.CRC32_TABLE.length, 256);
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(api.crc32(bytes), 0xCBF43926);
});

test('parseInsightSentrySeries normalizes D1 timestamps (21:00Z/22:00Z) to UTC midnight and passes Prop Journal audit', () => {
  const rows = [
    { time: Date.UTC(2026, 9, 28, 21, 0, 0) / 1000, open: 26100, high: 26250, low: 26050, close: 26200, volume: 100 },
    { time: Date.UTC(2026, 9, 29, 21, 0, 0) / 1000, open: 26200, high: 26300, low: 26180, close: 26280, volume: 120 },
    { time: Date.UTC(2026, 10, 2, 22, 0, 0) / 1000, open: 26280, high: 26410, low: 26240, close: 26390, volume: 130 }
  ];
  const gs = Date.UTC(2026, 9, 28, 0, 0, 0) / 1000;
  const ge = Date.UTC(2026, 10, 5, 23, 59, 59) / 1000;
  const bars = api.parseInsightSentrySeries(rows, 'D1', gs, ge);

  assert.equal(bars.length, 3);
  for (const b of bars) {
    assert.equal(b.time % 86400, 0, `D1 bar ${b.time} should align to 00:00Z`);
  }

  for (const sym of ['NAS100', 'US30', 'SP500', 'XAUUSD']) {
    const startSec = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
    const m1 = [];
    for (let i = 0; i < 60 * 24 * 5; i++) {
      const t = startSec + i * 60;
      const base = 26000 + (i % 120);
      m1.push({ time: t, open: base, high: base + 5, low: base - 5, close: base + 2, volume: 10 });
    }
    const rebuilt = api.buildPropJournalTfBars({ M1: m1 }, { onlyExisting: false });
    const exportSym = api.getCsvExportSymbol(sym, true);
    if (sym === 'SP500') assert.equal(exportSym, 'SPX500');
    const audit = api.auditPropJournalExport({ exportSym, exportTfBars: rebuilt, pjCompat: true });
    assert.equal(audit.status, 'ok', `${sym} failed audit: ${JSON.stringify(audit.items)}`);
    assert.equal(audit.stats.tfCount, 11);
    assert.equal(audit.stats.orderErrors, 0);
    assert.equal(audit.stats.ohlcErrors, 0);
    assert.equal(audit.stats.offGridCount, 0);
  }
});

test('buildPropJournalTfBars preserves full original last W1/MN1 bar when partial D1 ends early', () => {
  const w1Mon = Date.UTC(2026, 10, 9, 0, 0, 0) / 1000;
  const mn1First = Date.UTC(2026, 10, 1, 0, 0, 0) / 1000;
  const partialD1 = [
    { time: Date.UTC(2026, 10, 9, 0, 0, 0) / 1000, open: 100, high: 105, low: 98, close: 102, volume: 10 },
    { time: Date.UTC(2026, 10, 10, 0, 0, 0) / 1000, open: 102, high: 106, low: 100, close: 104, volume: 10 }
  ];
  const origW1 = [{ time: w1Mon, open: 100, high: 150, low: 95, close: 145, volume: 500 }];
  const origMN1 = [{ time: mn1First, open: 90, high: 180, low: 85, close: 175, volume: 2000 }];
  const out = api.buildPropJournalTfBars({ D1: partialD1, W1: origW1, MN1: origMN1 }, { onlyExisting: false });
  assert.equal(out.W1[0].close, 145);
  assert.equal(out.MN1[0].close, 175);
});

test('splitCsvLine and parseCsvNumber handle quoted US thousands, EU format, semicolons, and 3-decimal FX prices', () => {
  assert.deepEqual(
    [...api.splitCsvLine('2026-11-27T14:30:00Z,"26,500.25","26,515.00","26,490.10","26,510.50",120', ',')],
    ['2026-11-27T14:30:00Z', '26,500.25', '26,515.00', '26,490.10', '26,510.50', '120']
  );
  assert.deepEqual(
    [...api.splitCsvLine('"a""b",1.25', ',')],
    ['a"b', '1.25']
  );

  assert.equal(api.parseCsvNumber('26,500.25', ','), 26500.25);
  assert.equal(api.parseCsvNumber('1,234,567.89', ','), 1234567.89);
  assert.equal(api.parseCsvNumber('26.500,25', ';'), 26500.25);
  assert.equal(api.parseCsvNumber('1,0854', ';'), 1.0854);
  assert.equal(api.parseCsvNumber('154.320', ','), 154.32);
  assert.equal(api.parseCsvNumber('1.234', ';'), 1.234);
});

test('detectDateMonthFirst, inferMetaFromFilename, and parseCsvTimeValue handle Europe/Athens DST and compound filenames', () => {
  const mmLines = [
    'Date,Open,High,Low,Close',
    '11/25/2026 09:30,26000,26010,25990,26005',
    '11/26/2026 09:30,26005,26015,25995,26010'
  ];
  assert.equal(api.detectDateMonthFirst(mmLines, ',', -1, 0, 1), true);

  const ddLines = [
    'Date;Open;High;Low;Close',
    '25/11/2026 09:30;26000;26010;25990;26005',
    '26/11/2026 09:30;26005;26015;25995;26010'
  ];
  assert.equal(api.detectDateMonthFirst(ddLines, ';', -1, 0, 1), false);

  assert.equal(api.inferMetaFromFilename('XAU_USD_M1.csv').inferredSym, 'XAUUSD');
  assert.equal(api.inferMetaFromFilename('XAU_USD_M1.csv').inferredTf, 'M1');
  assert.equal(api.inferMetaFromFilename('NAS_100_15m_data.csv').inferredSym, 'NAS100');
  assert.equal(api.inferMetaFromFilename('SPX_500_H1.csv').inferredSym, 'SPX500');

  // Europe/Athens: summer UTC+3 vs winter UTC+2
  assert.equal(
    api.parseCsvTimeValue('2026-07-15 12:30:00', { preferMonthFirst: false, sourceTz: 'Europe/Athens' }),
    Date.UTC(2026, 6, 15, 9, 30, 0) / 1000
  );
  assert.equal(
    api.parseCsvTimeValue('2026-01-15 12:30:00', { preferMonthFirst: false, sourceTz: 'Europe/Athens' }),
    Date.UTC(2026, 0, 15, 10, 30, 0) / 1000
  );

  // Explicit Z overrides sourceTz
  assert.equal(
    api.parseCsvTimeValue('2026-11-27T14:30:00Z', { preferMonthFirst: false, sourceTz: 'UTC+3' }),
    Date.UTC(2026, 10, 27, 14, 30, 0) / 1000
  );
  assert.equal(
    api.parseCsvTimeValue('2026-02-30 10:00:00', { preferMonthFirst: false, sourceTz: 'UTC' }),
    null
  );
});

test('parseSingleExternalCsvText supports headerless DD.MM.YYYY;HH:MM split dates and tracks skippedSamples', () => {
  const csv = [
    '27.11.2026;14:30;2650,25;2655,50;2648,00;2652,10;120',
    '27.11.2026;14:45;2652,10;2658,00;2651,00;2657,00;150',
    'BAD_DATE;15:00;2650;2655;2648;2652;10',
    '27.11.2026;15:15;100;90;110;95;10'
  ].join('\n');
  const parsed = api.parseSingleExternalCsvText(csv, 'XAU_USD_M15.csv', { sourceTz: 'UTC' });
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].sym, 'XAUUSD');
  assert.equal(parsed.rows[0].tf, 'M15');
  assert.equal(parsed.rows[0].candle.time, Date.UTC(2026, 10, 27, 14, 30, 0) / 1000);
  assert.equal(parsed.skippedInvalid, 2);
  assert.equal(parsed.skippedSamples.length, 2);
  assert.equal(parsed.skippedSamples[0].reason, 'Geçersiz tarih/saat');
  assert.equal(parsed.skippedSamples[1].reason, 'Geçersiz OHLC fiyat');
});

test('mergeLocalCsvCollection reports exact duplicateCollapsed and skips cross-TF derived counts', () => {
  const csvText = [
    'Symbol,Timeframe,Time,Open,High,Low,Close,Volume',
    'SP500,15m,11/27/2026 17:30,"5,990.25","5,995.50","5,988.00","5,992.75",100',
    'SP500,15m,11/27/2026 17:30,"5,990.25","5,995.50","5,988.00","5,992.75",100',
    'SP500,15m,11/27/2026 17:45,"5,992.75","5,999.00","5,991.50","5,997.00",140',
    'SP500,15m,BAD_DATE,1,2,0.5,1.5,10'
  ].join('\n');

  const merged = api.mergeLocalCsvCollection(
    [{ name: 'sp500_test.csv', text: csvText }],
    { fallbackSymbol: '', pjCompat: true, sourceTz: 'UTC+3' }
  );

  assert.equal(merged.fileSummaries.length, 1);
  assert.equal(merged.fileSummaries[0].skippedInvalid, 1);
  assert.equal(merged.groups.length, 1);
  const g = merged.groups[0];
  assert.equal(g.symbol, 'SPX500');
  assert.equal(g.duplicateCollapsed, 1);
  assert.equal(g.totalNet, 2);
  assert.equal(g.tfBars.M15[0].time, Date.UTC(2026, 10, 27, 14, 30, 0) / 1000);
  assert.equal(g.audit.status, 'ok');
});

test('estimateFetchPreflight, sliceBarsByDateRange, computeDynamicResultMeta, mergeLocalIntoResult, and markers work accurately', () => {
  const est = api.estimateFetchPreflight({
    pairCode: 'NAS100',
    batchMode: false,
    startStr: '2026-08-01',
    endStr: '2026-11-01',
    tfProfile: 'swing',
    settings: { useCache: true, sourcePriority: 'biquote' }
  });
  assert.equal(est.tfCount, 8);
  assert.equal(est.days, 93);

  const day1 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const bars = [
    { time: day1 + 3600, open: 100, high: 102, low: 99, close: 101, volume: 10 }, // Asya 01:00Z
    { time: day1 + 7 * 3600, open: 101, high: 103, low: 100, close: 102, volume: 10 }, // Lon 07:00Z
    { time: day1 + 13 * 3600, open: 102, high: 105, low: 101, close: 104, volume: 10 } // NY 13:00Z
  ];
  const sliced = api.sliceBarsByDateRange(
    [{ time: Date.UTC(2026, 9, 31, 0, 0, 0) / 1000, open: 90, high: 91, low: 89, close: 90 }, ...bars],
    '2026-11-02',
    '2026-11-02'
  );
  assert.equal(sliced.length, 3);

  const sessM = api.computeSessionMarkers(bars, 'H1');
  assert.equal(sessM.length, 3);
  assert.deepEqual([...sessM.map(m => m.text)], ['Asya', 'Lon', 'NY']);

  const srcM = api.computeSourceTransitionMarkers(bars, {
    [bars[0].time]: 'biquote.io',
    [bars[1].time]: 'biquote.io',
    [bars[2].time]: 'Yahoo Vadeli'
  });
  assert.equal(srcM.length, 1);
  assert.equal(srcM[0].time, bars[2].time);

  // Hybrid mergeLocalIntoResult
  const baseResult = {
    pair: 'NAS100',
    dec: 2,
    startStr: '2026-11-02',
    endStr: '2026-11-02',
    tfBars: { H1: [bars[0], bars[1]] },
    tfBarSrc: { H1: { [bars[0].time]: 'biquote.io', [bars[1].time]: 'biquote.io' } },
    meta: { H1: { status: 'partial', statusText: 'Kısmi', source: 'biquote.io', gaps: [], reason: '' } }
  };
  const localBuilt = api.mergeLocalCsvCollection([{
    name: 'NAS100_H1.csv',
    text: `symbol,timeframe,time,open,high,low,close,volume\nNAS100,H1,${new Date(bars[2].time * 1000).toISOString()},102,105,101,104,10`
  }], { pjCompat: true });
  const hybrid = api.mergeLocalIntoResult(baseResult, localBuilt, true);
  assert.ok(hybrid);
  assert.equal(hybrid.tfBars.H1.length, 3);
  assert.equal(hybrid.tfBarSrc.H1[bars[2].time], 'Yerel CSV');
  assert.equal(hybrid.meta.H1.session.hasAsia && hybrid.meta.H1.session.hasLondon && hybrid.meta.H1.session.hasNy, true);
});

test('getCorsRoutes respects directBlockedHosts negative cache and resolveBiquoteSyms matches aliases', async () => {
  api.state.directBlockedHosts.add('query1.finance.yahoo.com');
  const routesBlocked = api.getCorsRoutes('https://query1.finance.yahoo.com/v8/finance/chart/NQ=F', 'query1.finance.yahoo.com');
  assert.equal(routesBlocked.some(r => r.id === 'direct'), false);
  api.state.directBlockedHosts.delete('query1.finance.yahoo.com');

  api.state.biquoteSymbols = {
    exact: new Map([['USTEC.CASH', 'USTEC.cash'], ['US30', 'US30']]),
    norm: new Map([['USTEC', 'USTEC.cash'], ['US30', 'US30']])
  };
  api.state.biquoteResolvedCache.clear();
  const syms = await api.resolveBiquoteSyms(api.PAIRS.NAS100);
  assert.deepEqual([...syms], ['USTEC.cash']);
});

test('loadUiPreferences and saveUiPreferences persist state cleanly including tfProfile and markers', () => {
  api.state.cat = 'forex';
  api.state.pair = 'EURUSD';
  api.state.batchMode = true;
  api.state.tfProfile = 'scalp';
  api.state.selectedPairs = new Set(['EURUSD', 'GBPUSD']);
  api.state.chartOpts = { ema20: false, ema50: true, volume: false, sessionMarkers: true, sourceMarkers: false };
  getEl('sourcePrioritySelect').value = 'insightsentry';
  getEl('localMergeTzSelect').value = 'Europe/Athens';
  getEl('localMergeSymbolInput').value = 'XAUUSD';
  api.saveUiPreferences();

  api.state.cat = 'index';
  api.state.pair = 'NAS100';
  api.state.batchMode = false;
  api.state.tfProfile = 'all';
  api.state.selectedPairs = new Set(['NAS100']);
  api.state.chartOpts = { ema20: true, ema50: true, volume: true, sessionMarkers: false, sourceMarkers: false };
  api.loadUiPreferences();

  assert.equal(api.state.cat, 'forex');
  assert.equal(api.state.pair, 'EURUSD');
  assert.equal(api.state.batchMode, true);
  assert.equal(api.state.tfProfile, 'scalp');
  assert.deepEqual([...api.state.selectedPairs], ['EURUSD', 'GBPUSD']);
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.state.chartOpts)),
    { ema20: false, ema50: true, volume: false, sessionMarkers: true, sourceMarkers: false }
  );
  assert.equal(getEl('sourcePrioritySelect').value, 'insightsentry');
  assert.equal(getEl('localMergeTzSelect').value, 'Europe/Athens');
  assert.equal(getEl('localMergeSymbolInput').value, 'XAUUSD');
});
