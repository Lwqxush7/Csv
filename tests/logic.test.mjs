import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { isAllowedProxyHost, isBlockedIp, isBlockedHost, parseCookies } from '../server.js';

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
    'ALL_TF', 'TF_SEC', 'TF_PROFILES', 'PAIRS', 'BUILTIN_PAIRS', 'STORE', 'KNOWN_DIRECT_CORS_HOSTS', 'state',
    'humanizeProviderError', 'toBrokerDailyMidnight', 'foldSundayIntoMondayD1',
    'parseInsightSentrySeries', 'buildPropJournalTfBars', 'auditPropJournalExport',
    'getCsvExportSymbol', 'splitCsvLine', 'detectCsvDelimiter', 'parseCsvNumber',
    'detectDateMonthFirst', 'applySourceTzToUtcSec', 'parseCsvTimeValue',
    'inferMetaFromFilename', 'parseSingleExternalCsvText', 'mergeLocalCsvCollection',
    'mergeLocalIntoResult', 'getCorsRoutes', 'resolveBiquoteSyms', 'computeMissingRanges',
    'loadUiPreferences', 'saveUiPreferences', 'getCalendarBucketEndBound',
    'estimateFetchPreflight', 'computeDynamicResultMeta', 'sliceBarsByDateRange',
    'computeSessionMarkers', 'computeSourceTransitionMarkers', 'CRC32_TABLE', 'crc32',
    'flushLogsRender', 'computeDataQualityMetrics', 'getExportFormatMeta',
    'buildFormattedExportLines', 'getExportPayload',
    'getTzOffsetMinutesAt', 'formatExportTimestamp', 'resolveExportDelimiter', 'resolveExportDec',
    'splitExportGroupsByPeriod', 'buildImportSnippet', 'calculateATR', 'calculateRSI',
    'computeDailyKeyLevels', 'repairCandleBars', 'computeComparisonMetrics',
    'buildCustomPairDef', 'syncCustomPairsIntoRegistry', 'hasSensitiveUrlCredential',
    'serverNowMs', 'syncServerClock', 'isAuthUnlocked',
    'computeSessionVolatilityBreakdown', 'calculateBollingerBands', 'calculateDailyVWAP',
    'computeRulerMeasurement', 'filterLogEntries', 'buildLogCsvLines', 'matchesSettingsProviderBox'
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
  getEl('exportFormatSelect').value = 'pj_csv';
  getEl('exportTzSelect').value = 'UTC';
  getEl('exportDelimSelect').value = 'auto';
  getEl('exportDecSelect').value = 'auto';
  getEl('exportSplitSelect').value = 'none';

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

test('loadUiPreferences and saveUiPreferences persist state cleanly including tfProfile, markers, and export options', () => {
  api.state.cat = 'forex';
  api.state.pair = 'EURUSD';
  api.state.batchMode = true;
  api.state.tfProfile = 'scalp';
  api.state.exportTz = 'UTC+3';
  api.state.exportDelim = ';';
  api.state.exportDec = '4';
  api.state.exportSplit = 'month';
  api.state.selectedPairs = new Set(['EURUSD', 'GBPUSD']);
  api.state.chartOpts = { ema20: false, ema50: true, bb: true, vwap: false, volume: false, atr: true, rsi: false, keyLevels: true, sessionMarkers: true, sourceMarkers: false };
  getEl('sourcePrioritySelect').value = 'insightsentry';
  getEl('localMergeTzSelect').value = 'Europe/Athens';
  getEl('localMergeSymbolInput').value = 'XAUUSD';
  api.saveUiPreferences();

  try {
    api.state.cat = 'index';
    api.state.pair = 'NAS100';
    api.state.batchMode = false;
    api.state.tfProfile = 'all';
    api.state.exportTz = 'UTC';
    api.state.exportDelim = 'auto';
    api.state.exportDec = 'auto';
    api.state.exportSplit = 'none';
    api.state.selectedPairs = new Set(['NAS100']);
    api.state.chartOpts = { ema20: true, ema50: true, bb: false, vwap: true, volume: true, atr: false, rsi: true, keyLevels: false, sessionMarkers: false, sourceMarkers: false };
    api.loadUiPreferences();

    assert.equal(api.state.cat, 'forex');
    assert.equal(api.state.pair, 'EURUSD');
    assert.equal(api.state.batchMode, true);
    assert.equal(api.state.tfProfile, 'scalp');
    assert.equal(api.state.exportTz, 'UTC+3');
    assert.equal(api.state.exportDelim, ';');
    assert.equal(api.state.exportDec, '4');
    assert.equal(api.state.exportSplit, 'month');
    assert.deepEqual([...api.state.selectedPairs], ['EURUSD', 'GBPUSD']);
    assert.deepEqual(
      JSON.parse(JSON.stringify(api.state.chartOpts)),
      { ema20: false, ema50: true, bb: true, vwap: false, volume: false, atr: true, rsi: false, keyLevels: true, sessionMarkers: true, sourceMarkers: false }
    );
    assert.equal(getEl('sourcePrioritySelect').value, 'insightsentry');
    assert.equal(getEl('localMergeTzSelect').value, 'Europe/Athens');
    assert.equal(getEl('localMergeSymbolInput').value, 'XAUUSD');
  } finally {
    // Restore defaults so subsequent export tests use standard UTC + auto delimiter
    api.state.cat = 'index';
    api.state.pair = 'NAS100';
    api.state.batchMode = false;
    api.state.tfProfile = 'all';
    api.state.exportTz = 'UTC';
    api.state.exportDelim = 'auto';
    api.state.exportDec = 'auto';
    api.state.exportSplit = 'none';
    api.state.selectedPairs = new Set(['NAS100']);
    api.state.chartOpts = { ema20: false, ema50: false, bb: false, vwap: false, volume: false, atr: false, rsi: false, keyLevels: false, sessionMarkers: false, sourceMarkers: false };
    getEl('sourcePrioritySelect').value = 'biquote';
    getEl('localMergeTzSelect').value = 'UTC';
    getEl('localMergeSymbolInput').value = '';
    getEl('exportTzSelect').value = 'UTC';
    getEl('exportDelimSelect').value = 'auto';
    getEl('exportDecSelect').value = 'auto';
    getEl('exportSplitSelect').value = 'none';
    api.saveUiPreferences();
  }
});

test('parseCsvTimeValue handles MT5/HistData compact numeric formats before epoch parsing', () => {
  assert.equal(
    api.parseCsvTimeValue('20261127', { sourceTz: 'UTC' }),
    Date.UTC(2026, 10, 27, 0, 0, 0) / 1000
  );
  assert.equal(
    api.parseCsvTimeValue('202611271430', { sourceTz: 'UTC' }),
    Date.UTC(2026, 10, 27, 14, 30, 0) / 1000
  );
  assert.equal(
    api.parseCsvTimeValue('20261127143045', { sourceTz: 'UTC' }),
    Date.UTC(2026, 10, 27, 14, 30, 45) / 1000
  );
  assert.equal(
    api.parseCsvTimeValue('20261127 14:30:00', { sourceTz: 'UTC' }),
    Date.UTC(2026, 10, 27, 14, 30, 0) / 1000
  );
  const realEpoch = Date.UTC(2026, 10, 27, 14, 30, 0) / 1000;
  assert.equal(api.parseCsvTimeValue(String(realEpoch), { sourceTz: 'UTC' }), realEpoch);
  assert.equal(api.parseCsvTimeValue(String(realEpoch * 1000), { sourceTz: 'UTC' }), realEpoch);
});

test('parseSingleExternalCsvText supports sep= directives, comments, compact dates, and MT5 TICKVOL fallback', () => {
  const mt5Csv = [
    '# MetaTrader 5 Export',
    'sep=\t',
    '// Columns exported from MT5',
    '<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>',
    '20261127\t14:30:00\t2650.25\t2655.50\t2648.00\t2652.10\t420\t0\t12',
    '20261127\t14:45:00\t2652.10\t2658.00\t2651.00\t2657.00\t0\t15\t10'
  ].join('\n');

  const parsed = api.parseSingleExternalCsvText(mt5Csv, 'XAUUSD_M15.tsv', { sourceTz: 'UTC' });
  assert.equal(parsed.delimiter, '\t');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].sym, 'XAUUSD');
  assert.equal(parsed.rows[0].tf, 'M15');
  assert.equal(parsed.rows[0].candle.time, Date.UTC(2026, 10, 27, 14, 30, 0) / 1000);
  assert.equal(parsed.rows[0].candle.volume, 420);
  assert.equal(parsed.rows[1].candle.volume, 15);
  assert.equal(parsed.skippedInvalid, 0);
});

test('mergeLocalCsvCollection derives missing higher timeframes when deriveHigherTfs is enabled', () => {
  const startSec = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const rows = ['symbol,timeframe,time,open,high,low,close,volume'];
  for (let i = 0; i < 96; i++) {
    const t = startSec + i * 900;
    const p = 25000 + i;
    rows.push(`NAS100,M15,${new Date(t * 1000).toISOString()},${p},${p + 4},${p - 3},${p + 2},50`);
  }
  const merged = api.mergeLocalCsvCollection(
    [{ name: 'nas100_m15.csv', text: rows.join('\n') }],
    { pjCompat: true, deriveHigherTfs: true }
  );
  assert.equal(merged.groups.length, 1);
  const g = merged.groups[0];
  assert.ok(g.tfBars.M15.length === 96);
  assert.ok(g.tfBars.M30.length === 48);
  assert.ok(g.tfBars.H1.length === 24);
  assert.ok(g.tfBars.H2.length === 12);
  assert.ok(g.tfBars.H4.length === 6);
  assert.ok(g.tfBars.D1.length >= 1);
  assert.equal(g.audit.status, 'ok');
});

test('computeSessionMarkers aligns NY close trading days and retains latest 90 markers', () => {
  const base = Date.UTC(2026, 9, 1, 0, 0, 0) / 1000;
  const bars = [];
  for (let d = 0; d < 46; d++) {
    const daySec = base + d * 86400;
    bars.push({ time: daySec + 1 * 3600, open: 100, high: 102, low: 99, close: 101, volume: 10 });
    bars.push({ time: daySec + 7 * 3600, open: 101, high: 103, low: 100, close: 102, volume: 10 });
    bars.push({ time: daySec + 13 * 3600, open: 102, high: 104, low: 101, close: 103, volume: 10 });
    bars.push({ time: daySec + 22 * 3600, open: 103, high: 105, low: 102, close: 104, volume: 10 });
  }
  const markers = api.computeSessionMarkers(bars, 'H1');
  assert.equal(markers.length, 90);
  // Day 45 is Sunday 2026-11-15 22:00Z (17:00 EST winter), which opens Monday NY trading day Asya!
  assert.equal(markers[markers.length - 1].text, 'Asya');
  assert.equal(markers[markers.length - 1].time, base + 45 * 86400 + 22 * 3600);
});

test('computeDataQualityMetrics, buildFormattedExportLines, and trimmed auditPropJournalExport work consistently', () => {
  const t0 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const h1Bars = [
    { time: t0, open: 100, high: 110, low: 95, close: 105, volume: 50 },
    { time: t0 + 3600, open: 105, high: 112, low: 102, close: 108, volume: 75 },
    { time: t0 + 3 * 3600, open: 108, high: 115, low: 107, close: 110, volume: 120 }
  ];
  const metrics = api.computeDataQualityMetrics(h1Bars, 'H1', 2, [[t0 + 2 * 3600, t0 + 3 * 3600]]);
  assert.equal(metrics.totalBars, 3);
  assert.equal(metrics.ohlcAnomalies, 0);
  assert.equal(metrics.periodChangePct, 10);
  assert.equal(metrics.periodHigh, 115);
  assert.equal(metrics.periodLow, 95);
  assert.equal(metrics.gapCount, 1);
  assert.equal(Math.round(metrics.completenessPct), 80);

  const mockResult = {
    pair: 'SP500',
    dec: 2,
    startStr: '2026-11-02',
    endStr: '2026-11-05',
    tfBars: {
      H1: [
        ...h1Bars,
        { time: Date.UTC(2026, 10, 5, 10, 0, 0) / 1000, open: 110, high: 112, low: 109, close: 111, volume: 40 }
      ]
    },
    meta: {}
  };
  const payload = api.getExportPayload(mockResult, { start: '2026-11-02', end: '2026-11-02' });
  assert.equal(payload.exportSym, 'SPX500');
  assert.equal(payload.trimActive, true);
  assert.equal(payload.trimmedExportTfBars.H1.length, 3);

  const audit = api.auditPropJournalExport(payload);
  assert.equal(audit.status, 'ok');
  assert.equal(audit.stats.tfCount, 5);
  assert.equal(audit.stats.totalRows, 8); // 3 H1 + 2 H2 + 1 H4 + 1 D1 + 1 W1 for 2026-11-02 (MN1 2026-11-01 excluded by trim)

  const tv = api.buildFormattedExportLines('tv_csv', payload, 'H1');
  assert.equal(tv.lines[0], 'time,open,high,low,close,Volume');
  assert.equal(tv.rowCount, 3);

  const mt5 = api.buildFormattedExportLines('mt5_tsv', payload, 'H1');
  assert.equal(mt5.lines[0], '<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>');
  assert.ok(mt5.lines[1].startsWith('2026.11.02\t00:00:00\t100.00\t'));

  const jsonBuilt = api.buildFormattedExportLines('json', payload, 'H1');
  const parsedJson = JSON.parse(jsonBuilt.lines[0]);
  assert.equal(parsedJson.symbol, 'SPX500');
  assert.equal(parsedJson.candles.length, 3);
});

test('server parseCookies parses URL-encoded session cookies cleanly', () => {
  assert.deepEqual(parseCookies('pj_session=tok%3D123; other=val%202; empty='), {
    pj_session: 'tok=123',
    other: 'val 2',
    empty: ''
  });
  assert.deepEqual(parseCookies(''), {});
});

test('export TZ conversion, custom delimiter, decimal precision, period splitting, and format-aware audit work properly', () => {
  const summerSec = Date.UTC(2026, 6, 15, 10, 0, 0) / 1000;
  const winterSec = Date.UTC(2026, 0, 15, 10, 0, 0) / 1000;
  assert.equal(api.formatExportTimestamp(summerSec, 'UTC+3', 'iso'), '2026-07-15T13:00:00+03:00');
  assert.equal(api.formatExportTimestamp(summerSec, 'Europe/Athens', 'iso'), '2026-07-15T13:00:00+03:00');
  assert.equal(api.formatExportTimestamp(winterSec, 'Europe/Athens', 'iso'), '2026-01-15T12:00:00+02:00');
  assert.equal(api.formatExportTimestamp(winterSec, 'epoch', 'iso'), String(winterSec));

  assert.equal(api.resolveExportDelimiter('pj_csv', ';'), ';');
  assert.equal(api.resolveExportDelimiter('pj_csv', '\\t'), '\t');
  assert.equal(api.resolveExportDelimiter('mt5_tsv', 'auto'), '\t');
  assert.equal(api.resolveExportDec(2, '4'), 4);
  assert.equal(api.resolveExportDec(5, 'auto'), 5);

  const nov1 = Date.UTC(2026, 10, 2, 12, 0, 0) / 1000;
  const dec1 = Date.UTC(2026, 11, 1, 12, 0, 0) / 1000;
  const d1Sample = [
    { time: nov1, open: 1.08, high: 1.09, low: 1.07, close: 1.085, volume: 100 },
    { time: dec1, open: 1.085, high: 1.095, low: 1.08, close: 1.09, volume: 120 }
  ];
  const multiMonthPayload = {
    exportSym: 'EURUSD',
    dec: 5,
    incVol: true,
    pjCompat: true,
    startStr: '2026-11-01',
    endStr: '2026-12-05',
    exportTfBars: { D1: d1Sample },
    trimmedExportTfBars: { D1: d1Sample }
  };
  const customCsv = api.buildFormattedExportLines('pj_csv', multiMonthPayload, 'D1', {
    exportTz: 'UTC+3',
    exportDelim: ';',
    exportDec: '4'
  });
  assert.equal(customCsv.lines[0], 'symbol;timeframe;time;open;high;low;close;volume');
  assert.equal(customCsv.lines[1], 'EURUSD;D1;2026-11-02T15:00:00+03:00;1.0800;1.0900;1.0700;1.0850;100');

  const splitMonths = api.splitExportGroupsByPeriod('tv_csv', multiMonthPayload, 'month');
  assert.equal(splitMonths.length, 2);
  assert.equal(splitMonths[0].periodKey, '2026-11');
  assert.equal(splitMonths[1].periodKey, '2026-12');

  const tvAudit = api.auditPropJournalExport(multiMonthPayload, 'tv_csv');
  assert.equal(tvAudit.status, 'ok');

  assert.match(api.buildImportSnippet('python', 'NAS100', 'M15', 'pj_csv', ';', 'UTC+3'), /sep=";"/);
  assert.match(api.buildImportSnippet('pine', 'NAS100', 'M15'), /pdh = request\.security/);
  assert.match(api.buildImportSnippet('mt5', 'NAS100', 'M15', 'mt5_tsv'), /CustomSymbolCreate/);
});

test('ATR(14), RSI(14), key levels, bar repair, comparison metrics, and synthetic flat detection work accurately', () => {
  const start = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const bars = [];
  for (let i = 0; i < 30; i++) {
    const t = start + i * 3600;
    const base = 100 + i * 2;
    bars.push({ time: t, open: base, high: base + 3, low: base - 1, close: base + 2, volume: 50 });
  }
  const atr = api.calculateATR(bars, 14);
  const rsi = api.calculateRSI(bars, 14);
  assert.ok(atr.length > 0);
  assert.equal(atr[0].value, 4);
  assert.ok(rsi.length > 0);
  assert.equal(rsi[rsi.length - 1].value, 100);

  const lv = api.computeDailyKeyLevels([
    { time: Date.UTC(2026, 10, 2, 10, 0, 0) / 1000, open: 200, high: 220, low: 195, close: 210, volume: 10 },
    { time: Date.UTC(2026, 10, 2, 15, 0, 0) / 1000, open: 210, high: 215, low: 190, close: 205, volume: 10 },
    { time: Date.UTC(2026, 10, 3, 0, 0, 0) / 1000, open: 206, high: 212, low: 204, close: 211, volume: 10 }
  ]);
  assert.equal(lv.pdh, 220);
  assert.equal(lv.pdl, 190);
  assert.equal(lv.midnightOpen, 206);

  // Repair weekend bar + spike wick + short gap
  const friClose = Date.UTC(2026, 10, 6, 21, 0, 0) / 1000;
  const satBar = Date.UTC(2026, 10, 7, 12, 0, 0) / 1000;
  const sunGapJump = Date.UTC(2026, 10, 9, 2, 0, 0) / 1000;
  const monBars = [];
  for (let i = 0; i < 20; i++) {
    const p = 1000 + i;
    monBars.push({ time: start + i * 3600, open: p, high: p + 4, low: p - 2, close: p + 1, volume: 10 });
  }
  monBars[18].high = 1500; // massive spike wick > 6*ATR
  const withIssues = [
    ...monBars,
    { time: friClose, open: 1020, high: 1022, low: 1019, close: 1021, volume: 10 },
    { time: satBar, open: 1021, high: 1021, low: 1021, close: 1021, volume: 0 },
    { time: Date.UTC(2026, 10, 9, 0, 0, 0) / 1000, open: 1021, high: 1025, low: 1020, close: 1024, volume: 10 },
    { time: sunGapJump, open: 1024, high: 1026, low: 1023, close: 1025, volume: 10 }
  ];
  const repaired = api.repairCandleBars(withIssues, 'H1', { removeWeekend: true, smoothSpikes: true, fillShortGaps: true });
  assert.equal(repaired.stats.removedWeekend, 1);
  assert.equal(repaired.stats.smoothedSpikes, 1);
  assert.equal(repaired.stats.filledGaps, 1);
  assert.ok(repaired.bars.find(b => b.time === Date.UTC(2026, 10, 9, 1, 0, 0) / 1000));

  const cmp = api.computeComparisonMetrics(bars, bars);
  assert.equal(cmp.count, 30);
  assert.equal(cmp.meanDiffAbs, 0);
  assert.equal(cmp.correlation, 1);

  const flatBars = Array.from({ length: 10 }, (_, idx) => ({
    time: start + idx * 86400, open: 1.1, high: 1.1, low: 1.1, close: 1.1, volume: 0
  }));
  const qFlat = api.computeDataQualityMetrics(flatBars, 'D1', 5, []);
  assert.equal(qFlat.isSyntheticFlat, true);
});

test('custom pair registry, public-proxy credential filter, and server clock auth work securely', () => {
  const btc = api.buildCustomPairDef({ code: 'btcusd', name: 'Bitcoin', cat: 'forex', dec: 2, yahoo: 'BTC-USD' });
  assert.equal(btc.code, 'BTCUSD');
  assert.equal(btc.isCustom, true);

  api.syncCustomPairsIntoRegistry({ BTCUSD: btc, NAS100: { code: 'NAS100', name: 'OverrideAttempt' } });
  assert.ok(api.PAIRS.BTCUSD);
  assert.equal(api.PAIRS.NAS100.name, api.BUILTIN_PAIRS.NAS100.name);
  api.syncCustomPairsIntoRegistry({});
  assert.equal(api.PAIRS.BTCUSD, undefined);

  assert.equal(api.hasSensitiveUrlCredential('https://api.twelvedata.com/time_series?apikey=secret123'), true);
  assert.equal(api.hasSensitiveUrlCredential('https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X'), false);

  getEl('allowPublicProxyForKeysChk').checked = false;
  const routesKeyed = api.getCorsRoutes('https://api.twelvedata.com/time_series?apikey=secret123', 'api.twelvedata.com');
  assert.equal(routesKeyed.some(r => !['direct', 'local', 'custom'].includes(r.id)), false);

  api.syncServerClock(Date.now() + 5000);
  assert.ok(Math.abs(api.serverNowMs() - (Date.now() + 5000)) < 1500);
  api.state.authVerified = true;
  api.state.authToken = 'cookie-session';
  api.state.authExpiresAt = api.serverNowMs() + 60000;
  assert.equal(api.isAuthUnlocked(), true);
  api.state.authExpiresAt = api.serverNowMs() - 1000;
  assert.equal(api.isAuthUnlocked(), false);
  api.state.serverClockOffsetMs = 0;
  api.state.authVerified = false;
  api.state.authToken = '';
});

test('session volatility breakdown, maxFlatStreak, and fixOhlcBounds repair work accurately', () => {
  const day = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const sessionBars = [
    { time: day + 2 * 3600, open: 100, high: 103, low: 99, close: 102, volume: 20 },  // Asya (+2%)
    { time: day + 8 * 3600, open: 102, high: 108, low: 101, close: 106, volume: 40 }, // Londra
    { time: day + 14 * 3600, open: 106, high: 116, low: 105, close: 112, volume: 80 } // NY
  ];
  const sb = api.computeSessionVolatilityBreakdown(sessionBars, 'H1', 2);
  assert.equal(sb.supported, true);
  assert.equal(sb.asia.count, 1);
  assert.equal(sb.asia.avgRangeAbs, 4);
  assert.equal(sb.london.count, 1);
  assert.equal(sb.london.avgRangeAbs, 7);
  assert.equal(sb.ny.count, 1);
  assert.equal(sb.ny.avgRangeAbs, 11);
  assert.equal(Math.round(sb.asia.netReturnPct), 2);
  assert.equal(api.computeSessionVolatilityBreakdown(sessionBars, 'D1', 2).supported, false);

  const flatSeq = [
    { time: day, open: 10, high: 10, low: 10, close: 10, volume: 0 },
    { time: day + 3600, open: 10, high: 10, low: 10, close: 10, volume: 0 },
    { time: day + 7200, open: 10, high: 12, low: 9, close: 11, volume: 5 },
    { time: day + 10800, open: 11, high: 11, low: 11, close: 11, volume: 0 }
  ];
  const qMetrics = api.computeDataQualityMetrics(flatSeq, 'H1', 2, []);
  assert.equal(qMetrics.maxFlatStreak, 2);

  const badOhlc = [
    { time: day, open: 100, high: 98, low: 103, close: 102, volume: 10 },
    { time: day + 3600, open: 102, high: 105, low: 101, close: 104, volume: 12 }
  ];
  const fixed = api.repairCandleBars(badOhlc, 'H1', { fixOhlcBounds: true, removeWeekend: false, smoothSpikes: false, fillShortGaps: false });
  assert.equal(fixed.stats.fixedOhlc, 1);
  assert.equal(fixed.bars[0].high, 103);
  assert.equal(fixed.bars[0].low, 98);
});

test('Bollinger Bands, Daily VWAP daily reset, and Ruler measurement compute exact series', () => {
  const day1 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const day2 = Date.UTC(2026, 10, 3, 0, 0, 0) / 1000;
  const bbBars = Array.from({ length: 22 }, (_, i) => ({
    time: day1 + i * 3600,
    open: 100,
    high: 102,
    low: 98,
    close: 100,
    volume: 10
  }));
  const bb = api.calculateBollingerBands(bbBars, 20, 2);
  assert.equal(bb.middle.length, 3);
  assert.equal(bb.middle[0].value, 100);
  assert.equal(bb.upper[0].value, 100);
  assert.equal(bb.lower[0].value, 100);

  const vwapBars = [
    { time: day1 + 3600, open: 100, high: 103, low: 97, close: 100, volume: 0 },   // typical=100, fallback vol=1
    { time: day1 + 7200, open: 110, high: 113, low: 107, close: 110, volume: 0 },  // typical=110 -> day1 vwap=105
    { time: day2 + 3600, open: 200, high: 206, low: 194, close: 200, volume: 50 }  // resets on UTC midnight -> vwap=200
  ];
  const vwap = api.calculateDailyVWAP(vwapBars);
  assert.equal(vwap.length, 3);
  assert.equal(vwap[0].value, 100);
  assert.equal(vwap[1].value, 105);
  assert.equal(vwap[2].value, 200);

  const ruler = api.computeRulerMeasurement(vwapBars[2], vwapBars[0], vwapBars);
  assert.equal(ruler.startTime, vwapBars[0].time);
  assert.equal(ruler.endTime, vwapBars[2].time);
  assert.equal(ruler.priceDiff, 100);
  assert.equal(ruler.pctDiff, 100);
  assert.equal(ruler.barCount, 3);
  assert.equal(ruler.highMax, 206);
  assert.equal(ruler.lowMin, 97);
  assert.equal(ruler.spanRange, 109);
  assert.equal(ruler.durationSec, vwapBars[2].time - vwapBars[0].time);
});

test('NinjaTrader 8 (.txt) export, Backtrader snippet, log filtering/CSV, and settings provider filter work accurately', () => {
  const sec = Date.UTC(2026, 10, 27, 14, 30, 5) / 1000;
  assert.equal(api.formatExportTimestamp(sec, 'UTC', 'nt8'), '20261127 143005');
  assert.equal(api.resolveExportDelimiter('nt8_txt', 'auto'), ';');

  const payload = {
    exportSym: 'NAS100',
    dec: 2,
    incVol: true,
    pjCompat: true,
    startStr: '2026-11-27',
    endStr: '2026-11-27',
    exportTfBars: {
      M15: [{ time: sec, open: 25000.1, high: 25010.5, low: 24995.2, close: 25008.75, volume: 320 }]
    },
    trimmedExportTfBars: {
      M15: [{ time: sec, open: 25000.1, high: 25010.5, low: 24995.2, close: 25008.75, volume: 320 }]
    }
  };
  const nt8 = api.buildFormattedExportLines('nt8_txt', payload, 'M15');
  assert.equal(nt8.lines.length, 1);
  assert.equal(nt8.lines[0], '20261127 143005;25000.10;25010.50;24995.20;25008.75;320');
  const nt8Audit = api.auditPropJournalExport(payload, 'nt8_txt');
  assert.equal(nt8Audit.status, 'ok');
  assert.match(api.buildImportSnippet('backtrader', 'NAS100', 'M15', 'pj_csv'), /bt\.feeds\.PandasData/);
  assert.match(api.buildImportSnippet('python', 'NAS100', 'M15', 'nt8_txt', 'auto'), /yyyyMMdd HHmmss/);

  const logs = [
    { time: '10:00:00', pair: 'NAS100', source: 'biquote.io', tf: 'M15', rangeStr: '2026-11-01..2026-11-02', count: 100, level: 'ok', msg: 'Başarılı' },
    { time: '10:00:02', pair: 'EURUSD', source: 'Twelve Data', tf: 'M1', rangeStr: '2026-11-01..2026-11-02', count: 0, level: 'err', msg: 'Kota, aşıldı "limit"' }
  ];
  assert.equal(api.filterLogEntries(logs, 'ok', '').length, 1);
  assert.equal(api.filterLogEntries(logs, 'issues', '').length, 1);
  assert.equal(api.filterLogEntries(logs, 'all', 'twelve').length, 1);

  const logCsv = api.buildLogCsvLines(logs);
  assert.equal(logCsv[0], 'time,pair,source,timeframe,range,candles,level,message');
  assert.ok(logCsv[2].includes('"Kota, aşıldı ""limit"""'));

  assert.equal(api.matchesSettingsProviderBox({ key: 'insight', title: 'InsightSentry', cors: 'direct', configured: true }, 'configured', 'insight'), true);
  assert.equal(api.matchesSettingsProviderBox({ key: 'tm', title: 'TraderMade', cors: 'proxy', configured: false }, 'direct', ''), false);
  assert.equal(api.matchesSettingsProviderBox({ key: 'tm', title: 'TraderMade', cors: 'proxy', configured: false }, 'all', 'trader'), true);
});



