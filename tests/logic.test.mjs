import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { app, verifySignedLink, isAllowedProxyHost, isBlockedIp, isBlockedHost, parseCookies } from '../server.js';

function loadAppTestApi() {
  const coreScript = fs.readFileSync(path.resolve('public/assets/cfd-core.js'), 'utf8');
  new vm.Script(coreScript, { filename: 'public/assets/cfd-core.js' });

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
    'ALL_TF', 'TF_SEC', 'TF_PROFILES', 'EXPORT_FORMATS', 'PAIRS', 'BUILTIN_PAIRS', 'STORE', 'KNOWN_DIRECT_CORS_HOSTS', 'state',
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
    'computeDailyKeyLevels', 'computeWeeklyAndPivotLevels', 'getReplayVisibleSlice',
    'repairCandleBars', 'computeComparisonMetrics',
    'buildCustomPairDef', 'syncCustomPairsIntoRegistry', 'hasSensitiveUrlCredential',
    'serverNowMs', 'syncServerClock', 'isAuthUnlocked',
    'computeSessionVolatilityBreakdown', 'computeHourlyVolatilityBreakdown',
    'detectCandlestickPatterns', 'runQuickBacktest',
    'calculateBollingerBands', 'calculateDailyVWAP',
    'computeRulerMeasurement', 'filterLogEntries', 'buildLogCsvLines', 'matchesSettingsProviderBox',
    'computeWeekdayBreakdown', 'computeHeikinAshiBars', 'buildGapReportCsvLines',
    'buildDemoLocalCsvText', 'buildResultFromCachedRecord',
    'getTickBucketStart', 'resampleTicksToCandles', 'inspectCsvColumns',
    'extractTextFilesFromZipBuffer', 'decompressGzipBufferToText',
    'parseSymbolAliasMap', 'applySymbolAliasMap', 'resolveBarConflict',
    'scaleCandleBar', 'isWeekendMarketBarUtc', 'detectTimezoneOffsetAnomaly',
    'calculateMACD', 'calculateStochastic', 'calculateSuperTrend',
    'computeHtfOverlayLevels', 'computeMultiPairCorrelationMatrix',
    'collectWorkspaceSnapshot', 'applyWorkspaceSnapshot', 'configureAutoRefresh', 'safeSet', 'safeGet',
    'decodeBufferSmart', 'extractTextFilesFromTarBuffer', 'parseCsvTimeValueMs',
    'fillWeekdayCandleGaps', 'computeFibonacciLevels', 'computeDynamicSubPaneLayout',
    'evaluateMarketAlerts', 'computeWalkForwardSplit', 'computeMonthlyReturnGrid',
    'formatVolumeValue', 'isMajorMarketHolidayUtc', 'buildLocalConversionPreviewRows',
    'buildLocalQualityReportCsvLines', 'buildZipBlobAsync', 'optimizeBacktestGrid',
    'findNearestBarTime', 'computeRiskRewardPlan', 'getAllCsvProfiles',
    'resolvePjCompatToggleGate', 'deriveNyCloseTfBars',
    'isCrypto247Pair', 'aggregateBars', 'applyDerivations', 'normalizeSignedLinkTsSec'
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
    TextDecoder,
    DataView,
    RegExp,
    Error,
    Promise,
    JSON,
    Intl,
    URL,
    URLSearchParams,
    Blob,
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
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

  vm.runInNewContext(coreScript, context);
  vm.runInNewContext(instrumentedScript, context);
  return { api: { ...context.__CFD_TEST_API__, CFDCore: context.CFDCore }, getEl, lsData };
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
  api.state.chartOpts = { chartType: 'ha', ema20: false, ema50: true, bb: true, vwap: false, supertrend: true, macd: true, stoch: false, htfOverlay: true, showBtMarkers: false, volume: false, atr: true, rsi: false, keyLevels: true, pivots: true, patterns: true, sessionMarkers: true, sourceMarkers: false };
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
    api.state.chartOpts = { chartType: 'line', ema20: true, ema50: true, bb: false, vwap: true, supertrend: false, macd: false, stoch: true, htfOverlay: false, showBtMarkers: true, volume: true, atr: false, rsi: true, keyLevels: false, pivots: false, patterns: false, sessionMarkers: false, sourceMarkers: false };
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
      { chartType: 'ha', ema20: false, ema50: true, bb: true, vwap: false, supertrend: true, macd: true, stoch: false, htfOverlay: true, showBtMarkers: false, volume: false, atr: true, rsi: false, keyLevels: true, pivots: true, patterns: true, sessionMarkers: true, sourceMarkers: false }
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
    api.state.chartOpts = { chartType: 'candles', ema20: false, ema50: false, bb: false, vwap: false, supertrend: false, macd: false, stoch: false, htfOverlay: false, showBtMarkers: false, volume: false, atr: false, rsi: false, keyLevels: false, pivots: false, patterns: false, sessionMarkers: false, sourceMarkers: false };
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

test('maxDrawdownPct, bullishPct, and weekday volatility breakdown compute accurate risk analytics', () => {
  const mon = Date.UTC(2026, 10, 2, 10, 0, 0) / 1000; // Monday UTC
  const tue = Date.UTC(2026, 10, 3, 10, 0, 0) / 1000; // Tuesday UTC
  const wed = Date.UTC(2026, 10, 4, 10, 0, 0) / 1000; // Wednesday UTC
  const bars = [
    { time: mon, open: 100, high: 105, low: 98, close: 100, volume: 10 },
    { time: tue, open: 100, high: 205, low: 99, close: 200, volume: 20 },  // Peak 200 (bullish)
    { time: wed, open: 200, high: 200, low: 148, close: 150, volume: 30 }  // -25% drawdown from peak (bearish)
  ];
  const q = api.computeDataQualityMetrics(bars, 'H1', 2, []);
  assert.equal(q.maxDrawdownAbs, 50);
  assert.equal(q.maxDrawdownPct, 25);
  assert.ok(Math.abs(q.bullishPct - (200 / 3)) < 0.01);

  const wb = api.computeWeekdayBreakdown(bars, 'H1', 2);
  assert.equal(wb.supported, true);
  assert.equal(wb.days[0].label, 'Pzt');
  assert.equal(wb.days[0].count, 1);
  assert.equal(wb.days[1].label, 'Sal');
  assert.equal(wb.days[1].avgRangeAbs, 106);
  assert.equal(wb.days[1].netReturnPct, 100);
  assert.equal(wb.days[2].label, 'Çar');
  assert.equal(wb.days[2].netReturnPct, -25);
  assert.equal(api.computeWeekdayBreakdown(bars, 'W1', 2).supported, false);
});

test('computeHeikinAshiBars and computeDailyKeyLevels Asia High/Low work accurately', () => {
  const d1 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const haInput = [
    { time: d1, open: 100, high: 112, low: 96, close: 108, volume: 50 },
    { time: d1 + 3600, open: 108, high: 120, low: 104, close: 116, volume: 60 }
  ];
  const ha = api.computeHeikinAshiBars(haInput);
  assert.equal(ha.length, 2);
  // Bar 0: haOpen=(100+108)/2=104, haClose=(100+112+96+108)/4=104
  assert.equal(ha[0].open, 104);
  assert.equal(ha[0].close, 104);
  // Bar 1: haOpen=(104+104)/2=104, haClose=(108+120+104+116)/4=112
  assert.equal(ha[1].open, 104);
  assert.equal(ha[1].close, 112);
  assert.equal(ha[1].high, 120);
  assert.equal(ha[1].low, 104);

  const intradayBars = [
    { time: d1 + 2 * 3600, open: 100, high: 109, low: 95, close: 102, volume: 10 }, // Asya
    { time: d1 + 5 * 3600, open: 102, high: 115, low: 97, close: 110, volume: 10 }, // Asya -> max 115, min 95
    { time: d1 + 14 * 3600, open: 110, high: 140, low: 90, close: 130, volume: 20 } // NY (should NOT alter Asia H/L)
  ];
  const lv = api.computeDailyKeyLevels(intradayBars);
  assert.equal(lv.asiaHigh, 115);
  assert.equal(lv.asiaLow, 95);

  const dailyOnly = [
    { time: d1, open: 100, high: 120, low: 90, close: 110, volume: 10 },
    { time: d1 + 86400, open: 110, high: 125, low: 105, close: 120, volume: 12 }
  ];
  const lvDaily = api.computeDailyKeyLevels(dailyOnly);
  assert.equal(lvDaily.asiaHigh, null);
  assert.equal(lvDaily.asiaLow, null);
});

test('MT4 CSV export, VectorBT snippet, gap report CSV, demo CSV, and cache record builder work end-to-end', () => {
  const sec = Date.UTC(2026, 10, 27, 14, 30, 0) / 1000;
  assert.deepEqual(JSON.parse(JSON.stringify(api.formatExportTimestamp(sec, 'UTC', 'mt4'))), { date: '2026.11.27', time: '14:30' });

  const payload = {
    exportSym: 'NAS100',
    dec: 2,
    incVol: true,
    pjCompat: true,
    startStr: '2026-11-27',
    endStr: '2026-11-27',
    exportTfBars: {
      H1: [{ time: sec, open: 21500.1, high: 21512.5, low: 21490.2, close: 21509.75, volume: 450 }]
    },
    trimmedExportTfBars: {
      H1: [{ time: sec, open: 21500.1, high: 21512.5, low: 21490.2, close: 21509.75, volume: 450 }]
    }
  };
  const mt4Single = api.buildFormattedExportLines('mt4_csv', payload, 'H1');
  assert.equal(mt4Single.lines.length, 1);
  assert.equal(mt4Single.lines[0], '2026.11.27,14:30,21500.10,21512.50,21490.20,21509.75,450');
  const mt4Audit = api.auditPropJournalExport(payload, 'mt4_csv');
  assert.equal(mt4Audit.status, 'ok');
  assert.match(mt4Audit.badge, /MT4 CSV/);

  assert.match(api.buildImportSnippet('vectorbt', 'NAS100', 'H1', 'pj_csv'), /vectorbt as vbt/);

  const gapLines = api.buildGapReportCsvLines({
    H1: { status: 'partial', statusText: 'Eksik', barCount: 50, gaps: [[sec, sec + 7200]], reason: 'Ara boşluk' }
  }, 'NAS100');
  assert.equal(gapLines.length, 2);
  assert.match(gapLines[1], /"NAS100","H1","Eksik",50,1,.*,120,"Ara boşluk"/);

  const demoText = api.buildDemoLocalCsvText('NAS100', 'H1');
  const parsedDemo = api.parseSingleExternalCsvText(demoText, 'DEMO_NAS100_H1.csv', { sourceTz: 'UTC' });
  assert.equal(parsedDemo.rows.length, 120);
  assert.equal(parsedDemo.rows[0].sym, 'NAS100');
  assert.equal(parsedDemo.rows[0].tf, 'H1');
  assert.equal(parsedDemo.skippedInvalid, 0);
  const mergedDemo = api.mergeLocalCsvCollection([{ name: 'DEMO_NAS100_H1.csv', text: demoText }], { deriveHigherTfs: true, pjCompat: true });
  assert.equal(mergedDemo.groups[0].tfBars.H1.length, 120);
  assert.ok(mergedDemo.groups[0].tfBars.D1.length >= 5);

  const rec = {
    pairCode: 'EURUSD',
    dec: 5,
    tfBars: {
      H1: [
        { time: sec, open: 1.05, high: 1.055, low: 1.048, close: 1.052, volume: 100 },
        { time: sec + 3600, open: 1.052, high: 1.058, low: 1.051, close: 1.056, volume: 120 }
      ]
    },
    tfBarSrc: { H1: { [sec]: 'biquote.io', [sec + 3600]: 'Yahoo' } }
  };
  const builtRes = api.buildResultFromCachedRecord(rec, api.PAIRS.EURUSD, true);
  assert.equal(builtRes.pair, 'EURUSD');
  assert.equal(builtRes.fromCache, true);
  assert.equal(builtRes.tfBars.H1.length, 2);
  assert.equal(builtRes.perf.totalBars, 2);
});

test('computeWeeklyAndPivotLevels and getReplayVisibleSlice work accurately', () => {
  const wk1Wed = Date.UTC(2026, 10, 4, 12, 0, 0) / 1000;
  const wk1Fri = Date.UTC(2026, 10, 6, 12, 0, 0) / 1000;
  const wk2Mon = Date.UTC(2026, 10, 9, 12, 0, 0) / 1000;
  const bars = [
    { time: wk1Wed, open: 100, high: 120, low: 90, close: 110, volume: 10 },
    { time: wk1Fri, open: 110, high: 130, low: 100, close: 120, volume: 15 },
    { time: wk2Mon, open: 121, high: 125, low: 118, close: 123, volume: 12 }
  ];
  const lv = api.computeWeeklyAndPivotLevels(bars);
  assert.equal(lv.pwh, 130);
  assert.equal(lv.pwl, 90);
  // Prev day (wk1Fri): H=130, L=100, C=120 => PP = (130+100+120)/3 = 350/3
  const expectedPp = 350 / 3;
  assert.ok(Math.abs(lv.pp - expectedPp) < 1e-9);
  assert.ok(Math.abs(lv.r1 - (2 * expectedPp - 100)) < 1e-9);
  assert.ok(Math.abs(lv.s1 - (2 * expectedPp - 130)) < 1e-9);
  assert.ok(Math.abs(lv.r2 - (expectedPp + 30)) < 1e-9);
  assert.ok(Math.abs(lv.s2 - (expectedPp - 30)) < 1e-9);

  assert.equal(api.getReplayVisibleSlice(bars, { active: false, index: 1 }).length, 3);
  assert.equal(api.getReplayVisibleSlice(bars, { active: true, pickStart: true, index: 1 }).length, 3);
  assert.equal(api.getReplayVisibleSlice(bars, { active: true, pickStart: false, index: 1 }).length, 2);
  assert.equal(api.getReplayVisibleSlice(bars, { active: true, pickStart: false, index: 99 }).length, 3);
});

test('hourly volatility breakdown, streak/std risk stats, and candlestick pattern scanner work accurately', () => {
  const day = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  const seqBars = [
    { time: day + 1 * 3600, open: 100, high: 103, low: 99, close: 102, volume: 10 }, // +2% (01Z)
    { time: day + 1 * 3600 + 86400, open: 102, high: 106, low: 101, close: 104, volume: 10 }, // +1.96% (01Z) -> win streak 2
    { time: day + 14 * 3600 + 86400, open: 104, high: 118, low: 98, close: 100, volume: 30 }, // loss (14Z, huge range=20)
    { time: day + 15 * 3600 + 86400, open: 100, high: 102, low: 96, close: 98, volume: 20 },  // loss
    { time: day + 16 * 3600 + 86400, open: 98, high: 99, low: 95, close: 96, volume: 25 }     // loss -> loss streak 3
  ];
  const q = api.computeDataQualityMetrics(seqBars, 'H1', 2, []);
  assert.equal(q.maxWinStreak, 2);
  assert.equal(q.maxLossStreak, 3);
  assert.ok(q.volatilityStdPct > 0);

  const hb = api.computeHourlyVolatilityBreakdown(seqBars, 'H1', 2);
  assert.equal(hb.supported, true);
  assert.equal(hb.hours.length, 24);
  assert.equal(hb.peakHour.hour, 14);
  assert.equal(hb.peakHour.avgRangeAbs, 20);
  assert.equal(hb.bestHour.hour, 1);
  assert.equal(api.computeHourlyVolatilityBreakdown(seqBars, 'W1', 2).supported, false);

  const patBars = [
    { time: day, open: 105, high: 106, low: 100, close: 101, volume: 10 }, // red body=4
    { time: day + 3600, open: 100, high: 110, low: 99, close: 108, volume: 20 }, // Bullish Engulfing (BE) body=8
    { time: day + 7200, open: 109, high: 110, low: 100, close: 101, volume: 20 }, // Bearish Engulfing (SE) or next
    { time: day + 10800, open: 101, high: 102, low: 85, close: 101.5, volume: 15 }, // Pin Bull (PB): lowerWick=16, rng=17
    { time: day + 14400, open: 101, high: 101.5, low: 90, close: 100, volume: 12 } // Inside Bar (IB): H<=102, L>=85
  ];
  const pat = api.detectCandlestickPatterns(patBars);
  assert.ok(pat.total >= 3);
  assert.equal(pat.counts.bullEngulf, 1);
  assert.ok(pat.counts.pinBull >= 1);
  assert.equal(pat.counts.inside, 1);
});

test('cTrader CSV, QuantConnect CSV + Lean snippet, and Quick Strategy Backtest Simulator work end-to-end', () => {
  assert.equal(api.EXPORT_FORMATS.includes('ctrader_csv'), true);
  assert.equal(api.EXPORT_FORMATS.includes('qc_csv'), true);

  const sec = Date.UTC(2026, 10, 27, 14, 30, 0) / 1000;
  assert.equal(api.formatExportTimestamp(sec, 'UTC', 'ctrader'), '2026-11-27 14:30:00');
  assert.equal(api.formatExportTimestamp(sec, 'UTC', 'qc'), '20261127 14:30');

  const payload = {
    exportSym: 'NAS100',
    dec: 2,
    incVol: true,
    pjCompat: true,
    startStr: '2026-11-27',
    endStr: '2026-11-27',
    exportTfBars: {
      H1: [{ time: sec, open: 21500.1, high: 21512.5, low: 21490.2, close: 21509.75, volume: 450 }]
    },
    trimmedExportTfBars: {
      H1: [{ time: sec, open: 21500.1, high: 21512.5, low: 21490.2, close: 21509.75, volume: 450 }]
    }
  };
  const ct = api.buildFormattedExportLines('ctrader_csv', payload, 'H1');
  assert.equal(ct.lines[0], 'DateTime,Open,High,Low,Close,Volume');
  assert.equal(ct.lines[1], '2026-11-27 14:30:00,21500.10,21512.50,21490.20,21509.75,450');
  assert.equal(api.auditPropJournalExport(payload, 'ctrader_csv').status, 'ok');

  const qc = api.buildFormattedExportLines('qc_csv', payload, 'H1');
  assert.equal(qc.lines.length, 1);
  assert.equal(qc.lines[0], '20261127 14:30,21500.10,21512.50,21490.20,21509.75,450');
  assert.equal(api.auditPropJournalExport(payload, 'qc_csv').status, 'ok');

  assert.match(api.buildImportSnippet('quantconnect', 'NAS100', 'H1', 'qc_csv'), /class NAS100CustomData\(PythonData\)/);

  // Quick backtest on 120 demo H1 bars across all 3 strategies
  const demoCsv = api.buildDemoLocalCsvText('NAS100', 'H1');
  const parsed = api.parseSingleExternalCsvText(demoCsv, 'DEMO_NAS100_H1.csv', { sourceTz: 'UTC' });
  const bars = parsed.rows.map(r => r.candle).sort((a, b) => a.time - b.time);
  for (const strat of ['ema_cross', 'rsi_reversion', 'asia_breakout']) {
    const bt = api.runQuickBacktest(bars, { strategy: strat, slMult: 1.5, tpMult: 2.5 });
    assert.equal(bt.strategy, strat);
    assert.equal(typeof bt.tradeCount, 'number');
    assert.ok(Number.isFinite(bt.totalReturnPct));
    assert.ok(Number.isFinite(bt.profitFactor));
    assert.ok(bt.maxDrawdownPct >= 0);
  }
});

test('server endpoints expose health/favicon/404 cleanly without leaking source files', async () => {
  const srv = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = srv.address();
    const base = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const favRes = await fetch(`${base}/favicon.ico`);
    assert.equal(favRes.status, 204);

    const api404 = await fetch(`${base}/api/nonexistent-endpoint`);
    assert.equal(api404.status, 404);
    const api404Json = await api404.json();
    assert.equal(api404Json.error, 'API endpoint not found');

    const srcProbe = await fetch(`${base}/server.js`);
    const srcText = await srcProbe.text();
    assert.equal(srcText.includes('SESSION_SECRET'), false);
    assert.equal(srcProbe.headers.get('x-powered-by'), null);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

test('CSV column inspector, manual columnMap, and Tick->OHLC resampling work accurately', () => {
  const tickCsv = [
    'Time,Bid,Ask,Volume',
    '2026-11-27 10:00:05,2600.00,2600.40,3',
    '2026-11-27 10:00:25,2601.00,2601.40,5',
    '2026-11-27 10:01:10,2599.50,2599.90,2'
  ].join('\n');
  const insp = api.inspectCsvColumns(tickCsv);
  assert.equal(insp.isTickCandidate, true);
  assert.equal(insp.hasHeader, true);
  assert.deepEqual([...insp.headers], ['Time', 'Bid', 'Ask', 'Volume']);

  const parsedMid = api.parseSingleExternalCsvText(tickCsv, 'XAUUSD_ticks.csv', {
    tickPriceMode: 'mid',
    tickTargetTf: 'M1'
  });
  assert.equal(parsedMid.isTickResampled, true);
  assert.equal(parsedMid.tickCount, 3);
  assert.equal(parsedMid.rows.length, 2);
  assert.equal(parsedMid.rows[0].tf, 'M1');
  assert.ok(Math.abs(parsedMid.rows[0].candle.open - 2600.2) < 1e-6);
  assert.ok(Math.abs(parsedMid.rows[0].candle.close - 2601.2) < 1e-6);
  assert.equal(parsedMid.rows[0].candle.volume, 8);

  const customOrderCsv = [
    'C1;C2;C3;C4;C5;C6',
    '21505.50;2026-11-27 12:00:00;21500.00;21495.00;21510.00;99'
  ].join('\n');
  const parsedMap = api.parseSingleExternalCsvText(customOrderCsv, 'CUSTOM_NAS100_H1.csv', {
    columnMap: {
      hasHeader: true,
      forceTick: false,
      timeIdx: 1,
      dateIdx: -1,
      openIdx: 2,
      highIdx: 4,
      lowIdx: 3,
      closeIdx: 0,
      volIdx: 5,
      symbolIdx: -1,
      tfIdx: -1
    }
  });
  assert.equal(parsedMap.rows.length, 1);
  assert.equal(parsedMap.rows[0].candle.open, 21500);
  assert.equal(parsedMap.rows[0].candle.close, 21505.5);
  assert.equal(parsedMap.rows[0].candle.volume, 99);
});

test('CSV conflict policies, alias mapping, trim, weekend/flat filters, scale, and timezone anomaly check work', () => {
  const aliases = api.parseSymbolAliasMap('USTEC=NAS100, GOLD=XAUUSD\nUSOIL=WTI');
  assert.equal(api.applySymbolAliasMap('ustec', aliases), 'NAS100');
  assert.equal(api.applySymbolAliasMap('GOLD.PRO', aliases), 'XAUUSD');

  const t1 = Date.UTC(2026, 10, 27, 10, 0, 0) / 1000; // Friday
  const tSat = Date.UTC(2026, 10, 28, 12, 0, 0) / 1000; // Saturday
  const prevBar = { time: t1, open: 100, high: 105, low: 98, close: 102, volume: 10 };
  const nextBar = { time: t1, open: 101, high: 108, low: 99, close: 106, volume: 25 };

  assert.equal(api.resolveBarConflict(prevBar, nextBar, 'first').bar.close, 102);
  assert.equal(api.resolveBarConflict(prevBar, nextBar, 'last').bar.close, 106);
  assert.equal(api.resolveBarConflict(prevBar, nextBar, 'high_vol').bar.volume, 25);
  const mergedWick = api.resolveBarConflict(prevBar, nextBar, 'merge_wick');
  assert.equal(mergedWick.conflicted, true);
  assert.equal(mergedWick.bar.high, 108);
  assert.equal(mergedWick.bar.low, 98);

  assert.equal(api.isWeekendMarketBarUtc(tSat), true);
  assert.equal(api.isWeekendMarketBarUtc(t1), false);

  const fileA = {
    name: 'USTEC_H1.csv',
    text: [
      'Time,Open,High,Low,Close,Volume',
      '2026-11-27 10:00:00,21000,21010,20990,21005,10',
      '2026-11-28 12:00:00,21005,21005,21005,21005,0',
      '2026-11-30 10:00:00,21010,21010,21010,21010,0'
    ].join('\n')
  };
  const fileB = {
    name: 'NAS100_H1.csv',
    overrideTf: 'H1',
    text: [
      'Time,Open,High,Low,Close,Volume',
      '2026-11-27 10:00:00,21000,21015,20985,21012,40'
    ].join('\n')
  };
  const merged = api.mergeLocalCsvCollection([fileA, fileB], {
    aliasMap: 'USTEC=NAS100',
    conflictPolicy: 'high_vol',
    dropWeekend: true,
    dropFlat: true,
    priceScale: 1,
    trimStart: '2026-11-27',
    trimEnd: '2026-11-29'
  });
  assert.equal(merged.groups.length, 1);
  assert.equal(merged.groups[0].symbol, 'NAS100');
  assert.equal(merged.groups[0].tfBars.H1.length, 1);
  assert.equal(merged.groups[0].tfBars.H1[0].close, 21012);
  assert.equal(merged.groups[0].conflicts.length, 1);

  // Detect reversed timezone anomaly (higher ranges during 01:00-05:00 UTC than NY 13:00-17:00 UTC)
  const anomBars = [];
  const d0 = Date.UTC(2026, 10, 2, 0, 0, 0) / 1000;
  for (let d = 0; d < 3; d++) {
    for (let h = 0; h < 24; h++) {
      const span = (h >= 1 && h <= 5) ? 50 : 5;
      anomBars.push({ time: d0 + d * 86400 + h * 3600, open: 100, high: 100 + span, low: 100, close: 102, volume: 10 });
    }
  }
  const anom = api.detectTimezoneOffsetAnomaly(anomBars, 'H1');
  assert.ok(anom && anom.reason.length > 10);
});

test('MACD, Stochastic, SuperTrend, HTF levels, Correlation Matrix, and Backtest friction/equityCurve work', () => {
  const demoCsv = api.buildDemoLocalCsvText('NAS100', 'H1');
  const parsedA = api.parseSingleExternalCsvText(demoCsv, 'DEMO_NAS100_H1.csv', { sourceTz: 'UTC' });
  const bars = parsedA.rows.map(r => r.candle).sort((a, b) => a.time - b.time);

  const macd = api.calculateMACD(bars, 12, 26, 9);
  assert.ok(macd.macd.length > 50);
  assert.ok(macd.signal.length > 40);
  assert.ok(macd.histogram.length === macd.signal.length);

  const stoch = api.calculateStochastic(bars, 14, 3);
  assert.ok(stoch.k.length > 80 && stoch.d.length > 80);
  assert.ok(stoch.k.every(p => p.value >= 0 && p.value <= 100));

  const st = api.calculateSuperTrend(bars, 10, 3);
  assert.ok(Array.isArray(st) && st.length > 80);
  assert.ok(st.every(p => p.trend === 1 || p.trend === -1));

  const htf = api.computeHtfOverlayLevels(bars, 'H4');
  assert.ok(htf && htf.htfHigh > htf.htfLow);
  assert.ok(htf.d1High >= htf.htfHigh && htf.d1Low <= htf.htfLow);

  // Correlation matrix between identical vs inverted returns
  const invBars = bars.map(b => ({
    ...b,
    open: 30000 - (b.open - bars[0].open),
    high: 30000 - (b.low - bars[0].open),
    low: 30000 - (b.high - bars[0].open),
    close: 30000 - (b.close - bars[0].open)
  }));
  const corr = api.computeMultiPairCorrelationMatrix(
    new Map([
      ['NAS100', { pair: 'NAS100', tfBars: { H1: bars } }],
      ['SPX500', { pair: 'SPX500', tfBars: { H1: invBars } }]
    ]),
    'H1'
  );
  assert.deepEqual([...corr.pairs], ['NAS100', 'SPX500']);
  assert.ok(corr.matrix[0][1] < -0.5);
  assert.equal(corr.normalizedSeries.length, 2);

  // Backtest friction lowers return vs 0 friction
  const btZero = api.runQuickBacktest(bars, { strategy: 'ema_cross', slMult: 1.5, tpMult: 2.5, spread: 0, commissionPct: 0, slippage: 0 });
  const btCost = api.runQuickBacktest(bars, { strategy: 'ema_cross', slMult: 1.5, tpMult: 2.5, spread: 10, commissionPct: 0.05, slippage: 2 });
  assert.ok(Array.isArray(btCost.equityCurve) && btCost.equityCurve.length >= 1);
  assert.ok(Array.isArray(btCost.tradeMarkers));
  if (btZero.tradeCount > 0) {
    assert.ok(btCost.totalCostPct > 0);
    assert.ok(btCost.totalReturnPct <= btZero.totalReturnPct);
  }
});

test('Workspace snapshot omits API keys, round-trips state, and PWA assets exist on disk', () => {
  api.saveUiPreferences();
  api.safeSet(api.STORE.insight, 'SECRET-INSIGHT-KEY-123');
  api.safeSet(api.STORE.tm, 'SECRET-TM-KEY-456');
  api.state.indParams = { emaFast: 9, emaSlow: 21, bbPeriod: 18, atrPeriod: 10, rsiPeriod: 7 };
  api.state.chartNotesByPair = { NAS100: [{ price: 21500, label: 'Direnç', color: '#e5b65c' }] };

  const ws = api.collectWorkspaceSnapshot();
  assert.equal(ws.schema, 'cfd-workspace-v1');
  assert.equal(ws.keys, undefined);
  assert.equal(JSON.stringify(ws).includes('SECRET-INSIGHT-KEY-123'), false);
  assert.equal(JSON.stringify(ws).includes('SECRET-TM-KEY-456'), false);

  // Mutate state and restore via applyWorkspaceSnapshot
  api.state.indParams = { emaFast: 20, emaSlow: 50, bbPeriod: 20, atrPeriod: 14, rsiPeriod: 14 };
  api.state.chartNotesByPair = {};
  api.applyWorkspaceSnapshot(ws);
  assert.equal(api.state.indParams.emaFast, 9);
  assert.equal(api.state.indParams.rsiPeriod, 7);
  assert.equal(api.state.chartNotesByPair.NAS100[0].price, 21500);

  // Configure auto refresh safely starts and clears
  api.configureAutoRefresh(30);
  assert.equal(api.state.autoRefreshSec, 30);
  api.configureAutoRefresh(0);
  assert.equal(api.state.autoRefreshSec, 0);

  // Verify PWA static assets exist
  const manifest = JSON.parse(fs.readFileSync(path.resolve('public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(fs.existsSync(path.resolve('public/sw.js')));
  assert.ok(fs.existsSync(path.resolve('public/pwa-192x192.png')));
  assert.ok(fs.existsSync(path.resolve('public/pwa-512x512.png')));
  assert.ok(fs.existsSync(path.resolve('public/pwa-maskable-512x512.png')));
  assert.ok(fs.existsSync(path.resolve('public/apple-touch-icon.png')));
});

test('decodeBufferSmart, TAR unpacker, ZIP64/encrypted guards, millisecond tick order, spike filter, and negative spread OHLC work', async () => {
  // 1) UTF-16 LE & UTF-16 BE BOM + Turkish Windows-1254
  const utf16LeBytes = new Uint8Array([0xFF, 0xFE, 0x41, 0x00, 0x42, 0x00, 0x43, 0x00]); // "ABC"
  assert.equal(api.decodeBufferSmart(utf16LeBytes.buffer), 'ABC');
  const utf16BeBytes = new Uint8Array([0xFE, 0xFF, 0x00, 0x58, 0x00, 0x59]); // "XY"
  assert.equal(api.decodeBufferSmart(utf16BeBytes.buffer), 'XY');
  const cp1254Bytes = new Uint8Array([0xDD, 0xDE, 0xD0]); // İ, Ş, Ğ in CP1254
  assert.equal(api.decodeBufferSmart(cp1254Bytes.buffer), 'İŞĞ');

  // 2) Synthetic minimal USTAR TAR archive with one CSV entry
  const tarContent = new TextEncoder().encode('Time,Open,High,Low,Close\n2026-11-27 10:00:00,10,12,9,11\n');
  const tarBuf = new Uint8Array(1536); // 512 header + 512 content + 512 trailer
  const fname = new TextEncoder().encode('nas100_h1.csv');
  tarBuf.set(fname, 0);
  const sizeOctal = tarContent.length.toString(8).padStart(11, '0');
  tarBuf.set(new TextEncoder().encode(sizeOctal), 124);
  tarBuf[156] = 48; // '0' regular file
  tarBuf.set(new TextEncoder().encode('ustar'), 257);
  tarBuf.set(tarContent, 512);
  const tarEntries = api.extractTextFilesFromTarBuffer(tarBuf.buffer);
  assert.equal(tarEntries.length, 1);
  assert.equal(tarEntries[0].name, 'nas100_h1.csv');
  assert.match(tarEntries[0].text, /2026-11-27/);

  // 3) Encrypted ZIP and ZIP64 headers fail with explicit user-friendly errors
  const makeTestZip = ({ encrypted = false, zip64 = false }) => {
    const name = new TextEncoder().encode('test.csv');
    const lfhLen = 30 + name.length;
    const cdLen = 46 + name.length;
    const buf = new Uint8Array(lfhLen + cdLen + 22);
    const dv = new DataView(buf.buffer);
    // LFH
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(6, encrypted ? 0x0001 : 0, true);
    dv.setUint16(8, 0, true);
    dv.setUint32(18, zip64 ? 0xFFFFFFFF : 0, true);
    dv.setUint16(26, name.length, true);
    buf.set(name, 30);
    // CDH
    const cdOff = lfhLen;
    dv.setUint32(cdOff, 0x02014b50, true);
    dv.setUint16(cdOff + 8, encrypted ? 0x0001 : 0, true);
    dv.setUint16(cdOff + 10, 0, true);
    dv.setUint32(cdOff + 20, zip64 ? 0xFFFFFFFF : 0, true);
    dv.setUint32(cdOff + 24, zip64 ? 0xFFFFFFFF : 0, true);
    dv.setUint16(cdOff + 28, name.length, true);
    dv.setUint32(cdOff + 42, 0, true);
    buf.set(name, cdOff + 46);
    // EOCD
    const eOff = lfhLen + cdLen;
    dv.setUint32(eOff, 0x06054b50, true);
    dv.setUint16(eOff + 8, 1, true);
    dv.setUint16(eOff + 10, 1, true);
    dv.setUint32(eOff + 12, cdLen, true);
    dv.setUint32(eOff + 16, cdOff, true);
    return buf.buffer;
  };
  await assert.rejects(() => api.extractTextFilesFromZipBuffer(makeTestZip({ encrypted: true })), /Şifreli ZIP/);
  await assert.rejects(() => api.extractTextFilesFromZipBuffer(makeTestZip({ zip64: true })), /ZIP64/);

  // 4) Sub-second millisecond order + tick spike filter + spread stats
  const ms1 = api.parseCsvTimeValueMs('2026-11-27 10:00:05.900', { sourceTz: 'UTC' });
  const ms2 = api.parseCsvTimeValueMs('2026-11-27 10:00:05.100', { sourceTz: 'UTC' });
  assert.ok(ms1.sec === ms2.sec && ms1.ms > ms2.ms);

  const tickCsv = [
    'Time,Bid,Ask,Volume',
    '2026-11-27 10:00:05.900,105.00,105.40,4', // comes chronologically AFTER .100 -> close should be mid(105.2)
    '2026-11-27 10:00:05.100,100.00,100.40,2', // opens first -> open should be mid(100.2)
    '2026-11-27 10:00:30.000,500.00,500.40,1'  // 400% outlier spike -> dropped when tickSpikePct=5
  ].join('\n');
  const tickParsed = api.parseSingleExternalCsvText(tickCsv, 'EURUSD_ticks.csv', {
    tickPriceMode: 'mid',
    tickTargetTf: 'M1',
    tickSpikePct: 5
  });
  assert.equal(tickParsed.rows.length, 1);
  assert.ok(Math.abs(tickParsed.rows[0].candle.open - 100.2) < 1e-6);
  assert.ok(Math.abs(tickParsed.rows[0].candle.close - 105.2) < 1e-6);
  assert.equal(tickParsed.spikesFiltered, 1);
  assert.ok(Math.abs(tickParsed.avgSpread - 0.4) < 1e-6);

  // 5) Negative spread OHLC bars with allowNegative
  const spreadCsv = [
    'Time,Open,High,Low,Close,Volume',
    '2026-11-27 10:00:00,-5.5,-4.0,-6.5,-4.2,10',
    '2026-11-27 11:00:00,-4.2,1.5,-4.5,0.0,12'
  ].join('\n');
  const spreadRejected = api.parseSingleExternalCsvText(spreadCsv, 'SPREAD_H1.csv', { allowNegative: false });
  assert.equal(spreadRejected.rows.length, 0);
  const spreadAccepted = api.parseSingleExternalCsvText(spreadCsv, 'SPREAD_H1.csv', { allowNegative: true });
  assert.equal(spreadAccepted.rows.length, 2);
  assert.equal(spreadAccepted.rows[0].candle.open, -5.5);
  assert.equal(spreadAccepted.rows[1].candle.close, 0);
});

test('fillWeekdayCandleGaps, suggestedTzOffset, single-TF export parity, Fibonacci, sub-pane layout, alerts, and upgraded backtest work', () => {
  // 1) Weekday gap filler fills intra-week gaps and skips Saturday weekend closure
  const fri = Date.UTC(2026, 10, 6, 20, 0, 0) / 1000;
  const mon = Date.UTC(2026, 10, 9, 1, 0, 0) / 1000;
  const monLater = Date.UTC(2026, 10, 9, 4, 0, 0) / 1000;
  const gapped = [
    { time: fri, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { time: mon, open: 101, high: 103, low: 100, close: 102, volume: 12 },
    { time: monLater, open: 102, high: 104, low: 101, close: 103, volume: 15 }
  ];
  const filled = api.fillWeekdayCandleGaps(gapped, 'H1');
  assert.ok(filled.filledCount >= 2);
  assert.equal(filled.bars.some(b => b.time === Date.UTC(2026, 10, 9, 2, 0, 0) / 1000), true);
  assert.equal(filled.bars.some(b => b.time === Date.UTC(2026, 10, 9, 3, 0, 0) / 1000), true);
  assert.equal(filled.bars.some(b => new Date(b.time * 1000).getUTCDay() === 6), false);

  // 2) Single-TF tv_csv / ctrader_csv exclude symbol/timeframe columns while multi-TF includes them; pj_csv filters to singleTf
  const t0 = Date.UTC(2026, 10, 27, 14, 0, 0) / 1000;
  const singlePayload = {
    exportSym: 'NAS100',
    dec: 2,
    incVol: true,
    pjCompat: true,
    startStr: '2026-11-27',
    endStr: '2026-11-27',
    exportTfBars: {
      H1: [{ time: t0, open: 100, high: 105, low: 99, close: 104, volume: 50 }],
      D1: [{ time: t0, open: 100, high: 105, low: 99, close: 104, volume: 50 }]
    },
    trimmedExportTfBars: {
      H1: [{ time: t0, open: 100, high: 105, low: 99, close: 104, volume: 50 }],
      D1: [{ time: t0, open: 100, high: 105, low: 99, close: 104, volume: 50 }]
    }
  };
  const tvSingle = api.buildFormattedExportLines('tv_csv', singlePayload, 'H1');
  assert.equal(tvSingle.lines[0], 'time,open,high,low,close,Volume');
  assert.equal(tvSingle.rowCount, 1);
  const tvAll = api.buildFormattedExportLines('tv_csv', singlePayload);
  assert.equal(tvAll.lines[0], 'symbol,timeframe,time,open,high,low,close,Volume');
  assert.equal(tvAll.rowCount, 2);
  const pjSingle = api.buildFormattedExportLines('pj_csv', singlePayload, 'H1');
  assert.equal(pjSingle.tfCount, 1);
  assert.equal(pjSingle.rowCount, 1);

  // 3) Fibonacci retracement levels
  const fibUp = api.computeFibonacciLevels(
    { time: t0, high: 120, low: 100, close: 110 },
    { time: t0 + 3600, high: 200, low: 150, close: 195 }
  );
  assert.equal(fibUp.isUp, true);
  assert.equal(fibUp.levels.length, 7);
  const lv50 = fibUp.levels.find(l => l.ratio === 0.5);
  assert.equal(lv50.price, 150);

  // 4) Dynamic non-overlapping sub-pane layout for 4 active sub-panes
  const layout = api.computeDynamicSubPaneLayout({ volume: true, rsi: true, macd: true, stoch: true });
  assert.equal(layout.activeCount, 4);
  assert.ok(layout.mainMargins.bottom >= 0.48);
  assert.ok(layout.scales.volume && layout.scales.rsi && layout.scales.macd && layout.scales.stoch);
  assert.ok(layout.scales.rsi.top > layout.scales.volume.top && layout.scales.macd.top > layout.scales.rsi.top && layout.scales.stoch.top > layout.scales.macd.top);

  // 5) Price & RSI alert evaluation
  const demoCsv = api.buildDemoLocalCsvText('NAS100', 'H1');
  const parsed = api.parseSingleExternalCsvText(demoCsv, 'DEMO_NAS100_H1.csv', { sourceTz: 'UTC' });
  const bars = parsed.rows.map(r => r.candle).sort((a, b) => a.time - b.time);
  const lastClose = bars[bars.length - 1].close;
  const alertEval = api.evaluateMarketAlerts([
    { pair: 'NAS100', cond: 'price_gte', value: lastClose - 1, active: true },
    { pair: 'NAS100', cond: 'price_lte', value: 1, active: true }
  ], bars, 'NAS100', 14);
  assert.equal(alertEval.triggered.length, 1);
  assert.equal(alertEval.remaining.length, 1);

  // 6) Upgraded Backtest: new strategies, custom indParams, Walk-Forward, Monthly Heatmap
  for (const strat of ['supertrend_trend', 'bb_mean_rev', 'macd_cross']) {
    const bt = api.runQuickBacktest(bars, {
      strategy: strat,
      slMult: 1.5,
      tpMult: 2.5,
      indParams: { emaFast: 9, emaSlow: 21, bbPeriod: 15, atrPeriod: 10, rsiPeriod: 10 }
    });
    assert.equal(bt.strategy, strat);
    assert.ok(Number.isFinite(bt.totalReturnPct));
    assert.ok(Array.isArray(bt.equityCurve));
  }
  const wf = api.computeWalkForwardSplit(bars, { strategy: 'supertrend_trend' });
  assert.equal(wf.available, true);
  assert.equal(wf.isBars + wf.oosBars, bars.length);
  assert.ok(wf.isMetrics && wf.oosMetrics);

  const grid = api.computeMonthlyReturnGrid([
    { exitTime: t0, pnlPct: 2.0 },
    { exitTime: t0 + 3600, pnlPct: -1.0 }
  ]);
  assert.equal(grid.length, 1);
  assert.equal(grid[0].monthKey, '2026-11');
  assert.equal(grid[0].trades, 2);
  assert.ok(Math.abs(grid[0].pnlPct - 0.98) < 1e-6);
});

test('Excel serial & Unix us/ns dates, DMY/MDY override, quoted EU decimals, custom_csv schema, volume precision, and profiles work', () => {
  // 1) Excel 1900 serial date (46000 = 2025-12-09 00:00:00 UTC) and Unix microseconds/nanoseconds
  const excelMs = api.parseCsvTimeValueMs('46000.5', { sourceTz: 'UTC' });
  const expectedExcelSec = Math.round((46000.5 - 25569) * 86400);
  assert.equal(excelMs.sec, expectedExcelSec);

  const secRef = Date.UTC(2026, 10, 27, 15, 30, 0) / 1000;
  assert.equal(api.parseCsvTimeValueMs(String(secRef * 1e6), { sourceTz: 'UTC' }).sec, secRef);
  assert.equal(api.parseCsvTimeValueMs(String(secRef * 1e9), { sourceTz: 'UTC' }).sec, secRef);

  // 2) Explicit DMY vs MDY override on ambiguous numeric dates + quoted European numbers
  const ambigCsv = [
    'Date,Open,High,Low,Close,Volume',
    '03/04/2026 10:00,"1.234,50","1.236,00","1.230,25","1.235,75","12,50"'
  ].join('\n');
  const dmyRes = api.parseSingleExternalCsvText(ambigCsv, 'NAS100_H1.csv', { dateFormat: 'dmy', numberFormat: 'eu_comma' });
  assert.equal(dmyRes.rows.length, 1);
  assert.equal(new Date(dmyRes.rows[0].candle.time * 1000).getUTCMonth(), 3);
  assert.equal(new Date(dmyRes.rows[0].candle.time * 1000).getUTCDate(), 3);
  assert.ok(Math.abs(dmyRes.rows[0].candle.open - 1234.5) < 1e-6);
  assert.ok(Math.abs(dmyRes.rows[0].candle.volume - 12.5) < 1e-6);

  const mdyRes = api.parseSingleExternalCsvText(ambigCsv, 'NAS100_H1.csv', { dateFormat: 'mdy', numberFormat: 'eu_comma' });
  assert.equal(new Date(mdyRes.rows[0].candle.time * 1000).getUTCMonth(), 2);
  assert.equal(new Date(mdyRes.rows[0].candle.time * 1000).getUTCDate(), 4);

  // 3) Volume precision formatting
  assert.equal(api.formatVolumeValue(12.345, 'int'), '12');
  assert.equal(api.formatVolumeValue(12.345, 'frac'), '12.345');
  assert.equal(api.formatVolumeValue(100, 'auto'), '100');
  assert.equal(api.formatVolumeValue(0.25, 'auto'), '0.25');

  // 4) custom_csv configurable schema ordering, epoch timestamp, and headerless toggle
  const t0 = Date.UTC(2026, 10, 27, 14, 0, 0) / 1000;
  const customOut = api.buildFormattedExportLines('custom_csv', {
    exportSym: 'XAUUSD',
    dec: 2,
    incVol: true,
    pjCompat: true,
    exportVolPrecision: 'frac',
    customSchema: { cols: 'time,close,open,high,low,volume', tsStyle: 'epoch', hasHeader: false },
    exportTfBars: { H1: [{ time: t0, open: 2600, high: 2610, low: 2595, close: 2605.5, volume: 1.5 }] },
    trimmedExportTfBars: { H1: [{ time: t0, open: 2600, high: 2610, low: 2595, close: 2605.5, volume: 1.5 }] }
  }, 'H1');
  assert.equal(customOut.rowCount, 1);
  assert.equal(customOut.lines.length, 1);
  assert.equal(customOut.lines[0], `${t0},2605.50,2600.00,2610.00,2595.00,1.5`);

  // 5) Built-in broker profiles exist
  const profiles = api.getAllCsvProfiles();
  assert.ok(Array.isArray(profiles) && profiles.some(p => p.builtin && p.id.includes('dukascopy')));
});

test('TAR PAX/LongName extraction, Deflate ZIP round-trip, 20-row Dry-Run, quality report CSV, and intra/cross conflict badges work', async () => {
  // 1) Synthetic TAR with GNU LongName ('L') metadata record > 100 chars
  const longFilename = 'broker_exports/sub_folder_very_long_name/XAUUSD_M15_2026_extended_historical_feed_file_name.csv';
  const nameBytes = new TextEncoder().encode(longFilename + '\0');
  const csvContent = new TextEncoder().encode('Time,Open,High,Low,Close\n2026-11-27 10:00:00,2600,2605,2598,2603\n');
  const makeTarHdr = (name, size, typeFlag) => {
    const hdr = new Uint8Array(512);
    hdr.set(new TextEncoder().encode(name.slice(0, 99)), 0);
    hdr.set(new TextEncoder().encode(size.toString(8).padStart(11, '0')), 124);
    hdr[156] = typeFlag.charCodeAt(0);
    hdr.set(new TextEncoder().encode('ustar'), 257);
    return hdr;
  };
  const pad512 = bytes => {
    const rem = bytes.length % 512;
    const out = new Uint8Array(rem ? bytes.length + (512 - rem) : bytes.length);
    out.set(bytes);
    return out;
  };
  const tarParts = [
    makeTarHdr('././@LongLink', nameBytes.length, 'L'),
    pad512(nameBytes),
    makeTarHdr('truncated_placeholder', csvContent.length, '0'),
    pad512(csvContent),
    new Uint8Array(1024)
  ];
  const totalTarLen = tarParts.reduce((s, p) => s + p.length, 0);
  const fullTar = new Uint8Array(totalTarLen);
  let pos = 0;
  for (const p of tarParts) { fullTar.set(p, pos); pos += p.length; }
  const extractedTar = api.extractTextFilesFromTarBuffer(fullTar.buffer);
  assert.equal(extractedTar.length, 1);
  assert.equal(extractedTar[0].name, 'XAUUSD_M15_2026_extended_historical_feed_file_name.csv');

  // 2) Deflate ZIP buildZipBlobAsync -> extractTextFilesFromZipBuffer round-trip
  const zipBlob = await api.buildZipBlobAsync([
    { name: 'NAS100_H1.csv', content: 'time,open,high,low,close\n2026-11-27 10:00:00,21000,21010,20990,21005' },
    { name: 'XAUUSD_H1.csv', content: 'time,open,high,low,close\n2026-11-27 10:00:00,2600,2610,2590,2605' }
  ]);
  const zipAb = await zipBlob.arrayBuffer();
  const unzipped = await api.extractTextFilesFromZipBuffer(zipAb);
  assert.equal(unzipped.length, 2);
  assert.equal(unzipped[0].name, 'NAS100_H1.csv');
  assert.match(unzipped[1].text, /2605/);

  // 3) Dry-Run 20-row conversion preview + intraFileConflicts vs crossFileConflicts + quality report CSV
  const dupCsvA = {
    name: 'NAS100_H1_A.csv',
    text: [
      'Time,Open,High,Low,Close,Volume',
      '2026-11-27 10:00:00,21000,21010,20990,21005,10',
      '2026-11-27 10:00:00,21000,21012,20992,21008,15'
    ].join('\n')
  };
  const dupCsvB = {
    name: 'NAS100_H1_B.csv',
    text: [
      'Time,Open,High,Low,Close,Volume',
      '2026-11-27 10:00:00,21000,21020,20980,21015,40'
    ].join('\n')
  };
  const dryRes = api.buildLocalConversionPreviewRows(dupCsvA, { sourceTz: 'UTC' }, 20);
  assert.equal(dryRes.rows.length, 2);
  assert.equal(dryRes.rows[0].outTf, 'H1');

  const merged = api.mergeLocalCsvCollection([dupCsvA, dupCsvB], { conflictPolicy: 'last' });
  assert.equal(merged.groups[0].intraFileConflicts, 1);
  assert.equal(merged.groups[0].crossFileConflicts, 1);

  const reportLines = api.buildLocalQualityReportCsvLines(merged);
  assert.equal(reportLines[0], 'type,symbol,timeframe,file,line_or_time_utc,detail');
  assert.ok(reportLines.some(l => l.startsWith('CONFLICT,') && l.includes('Aynı dosya')));
  assert.ok(reportLines.some(l => l.startsWith('CONFLICT,') && l.includes('Dosyalar arası')));
});

test('Market holiday exclusion, crypto_24_7 weekend preservation, fill_gaps hybrid merge, and server verifySignedLink origin check work', () => {
  // 1) Major market holiday check & fillWeekdayCandleGaps holiday skipping
  const dec24 = Date.UTC(2026, 11, 24, 22, 0, 0) / 1000;
  const dec25 = Date.UTC(2026, 11, 25, 12, 0, 0) / 1000;
  const dec28 = Date.UTC(2026, 11, 28, 2, 0, 0) / 1000;
  assert.equal(api.isMajorMarketHolidayUtc(dec25), true);
  assert.equal(api.isMajorMarketHolidayUtc(dec24), false);

  const filledCfd = api.fillWeekdayCandleGaps([
    { time: dec24, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
    { time: dec28, open: 100.5, high: 102, low: 100, close: 101, volume: 10 }
  ], 'H1', { marketType: 'cfd_24_5' });
  assert.equal(filledCfd.bars.some(b => api.isMajorMarketHolidayUtc(b.time)), false);

  // 2) crypto_24_7 keeps Saturday bars when merging local CSVs
  const satCsv = {
    name: 'BTCUSD_H1.csv',
    text: [
      'Time,Open,High,Low,Close,Volume',
      '2026-11-28 12:00:00,95000,95200,94800,95100,50'
    ].join('\n')
  };
  const cryptoMerged = api.mergeLocalCsvCollection([satCsv], { dropWeekend: true, marketType: 'crypto_24_7' });
  assert.equal(cryptoMerged.groups[0].tfBars.H1.length, 1);

  // 3) mergeLocalIntoResult fill_gaps mode preserves existing candle when preferIncoming=false
  const t0 = Date.UTC(2026, 10, 27, 10, 0, 0) / 1000;
  const t1 = t0 + 3600;
  const baseRes = {
    pair: 'NAS100',
    dec: 2,
    startStr: '2026-11-27',
    endStr: '2026-11-27',
    tfBars: { H1: [{ time: t0, open: 100, high: 102, low: 99, close: 101, volume: 10 }] },
    tfBarSrc: { H1: { [t0]: 'Yahoo' } },
    meta: {}
  };
  const hybridFill = api.mergeLocalIntoResult(baseRes, {
    groups: [{
      symbol: 'NAS100',
      totalNet: 2,
      tfBars: {
        H1: [
          { time: t0, open: 999, high: 999, low: 999, close: 999, volume: 1 },
          { time: t1, open: 101, high: 103, low: 100, close: 102, volume: 20 }
        ]
      }
    }]
  }, true, { preferIncoming: false });
  assert.equal(hybridFill.tfBars.H1.length, 2);
  assert.equal(hybridFill.tfBars.H1[0].close, 101);
  assert.equal(hybridFill.tfBars.H1[1].close, 102);

  // 4) server.js verifySignedLink strict allowedOrigins check
  const secret = 'test-signing-secret-32chars-minimum!!';
  const ts = String(Math.floor(Date.now() / 1000));
  const uid = 'trader-1';
  const sig = crypto.createHmac('sha256', secret).update(`${ts}:${uid}`, 'utf8').digest('hex');

  const noRef = verifySignedLink(secret, ts, uid, sig, '', ['https://propjournal.app']);
  assert.equal(noRef.ok, false);
  const badRef = verifySignedLink(secret, ts, uid, sig, 'https://evil.example/page', ['https://propjournal.app']);
  assert.equal(badRef.ok, false);
  const goodRef = verifySignedLink(secret, ts, uid, sig, 'https://propjournal.app/dashboard', ['https://propjournal.app']);
  assert.equal(goodRef.ok, true);
});

test('Upgraded Backtest (direction, sameBarPolicy subbar, fixed-risk, BE/Trailing, Prop DD), optimizer, nearest-bar snapping, and R:R plan work', () => {
  // 1) findNearestBarTime cross-TF snapping
  const h1Bars = [
    { time: 1700000000, open: 100, high: 105, low: 99, close: 104, volume: 10 },
    { time: 1700003600, open: 104, high: 108, low: 102, close: 107, volume: 12 },
    { time: 1700007200, open: 107, high: 110, low: 106, close: 109, volume: 15 }
  ];
  assert.equal(api.findNearestBarTime(h1Bars, 1700003600 + 900, 3600), 1700003600);
  assert.equal(api.findNearestBarTime(h1Bars, 1700003600 + 50000, 3600), null);

  // 2) computeRiskRewardPlan
  const longPlan = api.computeRiskRewardPlan(
    { time: 1700000000, open: 98, high: 102, low: 97, close: 100 },
    { time: 1700003600, open: 99, high: 101, low: 95, close: 96 },
    [1, 2, 3]
  );
  assert.equal(longPlan.side, 'LONG');
  assert.equal(longPlan.entry, 100);
  assert.equal(longPlan.sl, 95);
  assert.equal(longPlan.riskAbs, 5);
  assert.equal(longPlan.targets[1].price, 110);

  // 3) Upgraded runQuickBacktest options & optimizeBacktestGrid
  const demoCsv = api.buildDemoLocalCsvText('NAS100', 'H1');
  const parsed = api.parseSingleExternalCsvText(demoCsv, 'DEMO_NAS100_H1.csv', { sourceTz: 'UTC' });
  const bars = parsed.rows.map(r => r.candle).sort((a, b) => a.time - b.time);

  const longOnly = api.runQuickBacktest(bars, {
    strategy: 'ema_cross',
    direction: 'long',
    sameBarPolicy: 'optimistic',
    riskPctPerTrade: 1,
    beAtR: 1,
    trailMult: 1.5
  });
  assert.equal(longOnly.direction, 'long');
  assert.ok(longOnly.trades.every(t => t.side === 'LONG'));
  assert.equal(typeof longOnly.propPassed, 'boolean');
  assert.ok(Number.isFinite(longOnly.maxDailyDdPct));

  const m15SubBars = [];
  for (const b of bars) {
    for (let k = 0; k < 4; k++) {
      m15SubBars.push({
        time: b.time + k * 900,
        open: b.open,
        high: k === 1 ? b.high : b.close + 1,
        low: k === 0 ? b.low : b.close - 1,
        close: b.close,
        volume: 5
      });
    }
  }
  const subBarBt = api.runQuickBacktest(bars, {
    strategy: 'ema_cross',
    sameBarPolicy: 'subbar',
    subBars: m15SubBars,
    barSec: 3600,
    riskPctPerTrade: 2
  });
  assert.equal(subBarBt.sameBarPolicy, 'subbar');

  const optGrid = api.optimizeBacktestGrid(bars, { strategy: 'ema_cross', riskPctPerTrade: 1 }, [1, 1.5], [2, 3]);
  assert.equal(optGrid.length, 4);
  assert.ok(optGrid[0].totalReturnPct >= optGrid[1].totalReturnPct);
});

test('Turn 10: Prop Journal toggle gate, CSV header/filename detection, crypto/negative bars & merge integrity', () => {
  const { api } = loadAppTestApi();

  // 1) resolvePjCompatToggleGate full confirmation flow
  let gate = api.resolvePjCompatToggleGate('enable');
  assert.deepEqual({ ...gate }, { checked: true, pending: false, acceptBoxChecked: false, disableAccepted: false });

  gate = api.resolvePjCompatToggleGate('request_disable', gate);
  assert.equal(gate.checked, true); // stays checked while pending user acceptance
  assert.equal(gate.pending, true);
  assert.equal(gate.disableAccepted, false);

  // Confirming without ticking acceptance box must remain blocked & checked
  const blockedGate = api.resolvePjCompatToggleGate('confirm_disable', gate);
  assert.equal(blockedGate.checked, true);
  assert.equal(blockedGate.pending, true);
  assert.equal(blockedGate.disableAccepted, false);

  // Tick acceptance box, then confirm disable
  gate = api.resolvePjCompatToggleGate('set_accept', { ...gate, acceptVal: true });
  assert.equal(gate.acceptBoxChecked, true);
  gate = api.resolvePjCompatToggleGate('confirm_disable', gate);
  assert.deepEqual({ ...gate }, { checked: false, pending: false, acceptBoxChecked: false, disableAccepted: true });

  // Re-enable resets cleanly
  gate = api.resolvePjCompatToggleGate('enable', gate);
  assert.deepEqual({ ...gate }, { checked: true, pending: false, acceptBoxChecked: false, disableAccepted: false });

  // 2) Expanded time headers in inspectCsvColumns & parseSingleExternalCsvText
  for (const hdr of ['Open time', 'Local time', 'BarTime', 'StartTime']) {
    const csvText = `${hdr},Open,High,Low,Close,Volume\n2026-01-05 00:00:00,1.1000,1.1010,1.0990,1.1005,100\n2026-01-05 01:00:00,1.1005,1.1020,1.1000,1.1015,150`;
    const insp = api.inspectCsvColumns(csvText);
    assert.equal(insp.suggestedMap.timeIdx, 0, `Header "${hdr}" should map to timeIdx 0`);
    const parsed = api.parseSingleExternalCsvText(csvText, 'EURUSD_H1.csv', { sourceTz: 'UTC' });
    assert.equal(parsed.rows.length, 2, `Header "${hdr}" should parse 2 candle rows`);
  }

  // 3) inferMetaFromFilename ignores non-symbol 6-letter prefixes
  assert.equal(api.inferMetaFromFilename('MARKET_EURUSD_M1.csv').inferredSym, 'EURUSD');
  assert.equal(api.inferMetaFromFilename('BROKER_XAUUSD_H1.csv').inferredSym, 'XAUUSD');
  assert.equal(api.inferMetaFromFilename('QUOTES_SPX500_M15.csv').inferredSym, 'SPX500');
  assert.equal(api.inferMetaFromFilename('EXPORT_NAS100.csv').inferredSym, 'NAS100');

  // 4) Negative prices & crypto_24_7 weekend preservation
  const negSunD1 = [
    { time: Date.UTC(2026, 0, 4, 22, 0, 0) / 1000, open: -10, high: -5, low: -12, close: -8, volume: 10 },
    { time: Date.UTC(2026, 0, 5, 0, 0, 0) / 1000, open: -8, high: -4, low: -9, close: -6, volume: 15 }
  ];
  const foldedNeg = api.foldSundayIntoMondayD1(negSunD1, { allowNegative: true });
  assert.equal(foldedNeg.length, 1);
  assert.equal(foldedNeg[0].open, -10);
  assert.equal(foldedNeg[0].low, -12);

  const cryptoH1 = [
    // Saturday 2026-01-03 10:00 & 11:00 UTC + Sunday 2026-01-04 12:00 UTC
    { time: Date.UTC(2026, 0, 3, 10, 0, 0) / 1000, open: 90000, high: 90500, low: 89900, close: 90400, volume: 50 },
    { time: Date.UTC(2026, 0, 3, 11, 0, 0) / 1000, open: 90400, high: 90600, low: 90200, close: 90500, volume: 60 },
    { time: Date.UTC(2026, 0, 4, 12, 0, 0) / 1000, open: 90500, high: 91000, low: 90300, close: 90900, volume: 70 }
  ];
  const cryptoPj = api.buildPropJournalTfBars({ H1: cryptoH1 }, { marketType: 'crypto_24_7' });
  assert.equal(cryptoPj.D1.length, 2, 'crypto_24_7 should retain both Saturday and Sunday UTC D1 bars');
  assert.equal(cryptoPj.D1[0].time, Date.UTC(2026, 0, 3, 0, 0, 0) / 1000);
  assert.equal(cryptoPj.D1[1].time, Date.UTC(2026, 0, 4, 0, 0, 0) / 1000);

  // 5) buildPropJournalTfBars preserves older historical NY-close H4 bars outside M15 span
  const oldNyH4 = { time: Date.UTC(2025, 11, 1, 22, 0, 0) / 1000, open: 1.05, high: 1.06, low: 1.04, close: 1.055, volume: 100 }; // 22:00 UTC is off-grid for UTC H4
  const recentM15 = [];
  const startM15 = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;
  for (let i = 0; i < 16; i++) {
    recentM15.push({ time: startM15 + i * 900, open: 1.1, high: 1.105, low: 1.095, close: 1.102, volume: 10 });
  }
  const mixedPj = api.buildPropJournalTfBars({ H4: [oldNyH4], M15: recentM15 });
  assert.ok(mixedPj.H4.some(b => b.time === oldNyH4.time), 'Historical off-grid H4 bar outside M15 span must be preserved');
  assert.ok(mixedPj.H4.some(b => b.time === startM15), 'UTC H4 bar inside M15 span must be derived');

  // 6) mergeLocalCsvCollection: pjCompat:false + deriveHigherTfs:true uses deriveNyCloseTfBars AND duplicateCollapsed accurate when fillGaps:true
  const dupCsv = [
    'Time,Open,High,Low,Close,Volume',
    '2026-01-05 00:00:00,1.1000,1.1010,1.0990,1.1005,10',
    '2026-01-05 00:00:00,1.1000,1.1015,1.0990,1.1010,15',
    '2026-01-05 02:00:00,1.1010,1.1020,1.1000,1.1015,20'
  ].join('\n');
  const parsedDup = api.parseSingleExternalCsvText(dupCsv, 'EURUSD_H1.csv', { sourceTz: 'UTC' });
  const mergedNonPj = api.mergeLocalCsvCollection([parsedDup], {
    pjCompat: false,
    deriveHigherTfs: true,
    fillGaps: true,
    conflictMode: 'prefer_new'
  });
  const euBuilt = mergedNonPj.groups.find(g => g.symbol === 'EURUSD');
  assert.ok(euBuilt, 'EURUSD merged group must exist');
  assert.equal(euBuilt.duplicateCollapsed, 1, 'duplicateCollapsed must count actual duplicate row without counting filled gap bars');
  assert.ok(euBuilt.tfBars.H4.length >= 1, 'deriveNyCloseTfBars should derive H4 when pjCompat is false and deriveHigherTfs is true');

  // 7) scaleCandleBar floating point precision
  const scaled = api.scaleCandleBar({ time: 1700000000, open: 1.0854, high: 1.09, low: 1.08, close: 1.0854, volume: 10 }, 0.1);
  assert.equal(scaled.open, 0.10854);
  assert.equal(scaled.close, 0.10854);

  // 8) mergeLocalIntoResult canonical alias match (SP500 -> SPX500), H4 anti-collision & startStr/endStr expansion
  const basePairResult = {
    pair: 'SP500',
    dec: 2,
    startStr: '2026-01-05',
    endStr: '2026-01-05',
    tfBars: {
      M1: [], M3: [], M5: [], M15: [], M30: [],
      H1: [
        { time: Date.UTC(2026, 0, 5, 2, 0, 0) / 1000, open: 5000, high: 5010, low: 4995, close: 5005, volume: 100 },
        { time: Date.UTC(2026, 0, 5, 3, 0, 0) / 1000, open: 5005, high: 5015, low: 5000, close: 5012, volume: 110 }
      ],
      H2: [],
      // NY-close off-grid H4 bar at 02:00 UTC overlapping UTC 00:00..04:00 bucket
      H4: [{ time: Date.UTC(2026, 0, 5, 2, 0, 0) / 1000, open: 5000, high: 5015, low: 4995, close: 5012, volume: 210 }],
      D1: [], W1: [], MN1: []
    },
    meta: { H1: { source: 'Test' }, H4: { source: 'Test' } }
  };
  const sp500Csv = [
    'Time,Open,High,Low,Close,Volume',
    '2026-01-05 00:00:00,4990,5002,4988,5000,90',
    '2026-01-05 01:00:00,5000,5004,4996,5000,95',
    '2026-01-06 00:00:00,5012,5025,5010,5020,120'
  ].join('\n');
  const parsedSp = api.parseSingleExternalCsvText(sp500Csv, 'SP500_H1.csv', { sourceTz: 'UTC' });
  const builtSp = api.mergeLocalCsvCollection([parsedSp], { pjCompat: true });
  assert.ok(builtSp.groups.some(g => g.symbol === 'SPX500'), 'pjCompat:true maps SP500 to SPX500');

  const mergedRes = api.mergeLocalIntoResult(basePairResult, builtSp, true, { preferIncoming: true });
  assert.ok(mergedRes, 'mergeLocalIntoResult must return merged result object');
  assert.equal(mergedRes.mergedLocalSymbol, 'SPX500');
  assert.equal(mergedRes.startStr, '2026-01-05');
  assert.equal(mergedRes.endStr, '2026-01-06', 'endStr should expand to include newly merged later date');
  const jan5H4 = mergedRes.tfBars.H4.filter(b => b.time >= Date.UTC(2026, 0, 5, 0, 0, 0) / 1000 && b.time < Date.UTC(2026, 0, 5, 4, 0, 0) / 1000);
  assert.equal(jan5H4.length, 1, 'Off-grid NY-close H4 bar inside UTC bucket must be replaced cleanly without duplicate H4 bars');
});

test('Step 1-5 regressions: signed link ms normalization, 404 static, crypto 24/7, unix scale sanity, backtest zero equity & custom_csv headerless', async () => {
  // 1) verifySignedLink supports fresh 13-digit ms timestamps while signing exact tsStr and rejects expired/invalid ones
  const secret = 'test-shared-secret-12345';
  const freshMsStr = String(Date.now());
  const uid = 'pj_user_1';
  const sigMs = crypto.createHmac('sha256', secret).update(`${freshMsStr}:${uid}`).digest('hex');
  const resFreshMs = verifySignedLink(secret, freshMsStr, uid, sigMs, 'https://propjournal.app', []);
  assert.equal(resFreshMs.ok, true);
  assert.equal(resFreshMs.uid, uid);

  const expiredMsStr = String(Date.now() - 5 * 60 * 1000);
  const sigExpiredMs = crypto.createHmac('sha256', secret).update(`${expiredMsStr}:${uid}`).digest('hex');
  const resExpiredMs = verifySignedLink(secret, expiredMsStr, uid, sigExpiredMs, 'https://propjournal.app', []);
  assert.equal(resExpiredMs.ok, false);

  const zeroRes = verifySignedLink(secret, '000000000', uid, 'a'.repeat(64), '', []);
  assert.equal(zeroRes.ok, false);

  // Client-side Firebase timestamp normalization handles 13-digit ms & 10-digit s identically to server.js
  assert.equal(api.normalizeSignedLinkTsSec(freshMsStr), Math.floor(Number(freshMsStr) / 1000));
  assert.equal(api.normalizeSignedLinkTsSec('1736035200'), 1736035200);
  assert.ok(Number.isNaN(api.normalizeSignedLinkTsSec('000000000')));

  // 2) Server HTTP route regression: static unknown .js returns 404, /assets/cfd-core.js returns 200, unauth /api/proxy returns 401
  const srv = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const port = srv.address().port;
    const base = `http://127.0.0.1:${port}`;
    const r404 = await fetch(`${base}/nonexistent-chunk.js`);
    assert.equal(r404.status, 404);
    const rCore = await fetch(`${base}/assets/cfd-core.js`);
    assert.equal(rCore.status, 200);
    const rHealth = await fetch(`${base}/api/health`);
    assert.equal(rHealth.status, 200);
    const rProxy = await fetch(`${base}/api/proxy?url=https://query1.finance.yahoo.com/`);
    assert.equal(rProxy.status, 401);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }

  // 3) isCrypto247Pair & buildCustomPairDef marketType
  assert.equal(api.isCrypto247Pair('BTCUSD'), true);
  assert.equal(api.isCrypto247Pair('ETHUSDT'), true);
  assert.equal(api.isCrypto247Pair('EURUSD'), false);
  const customCrypto = api.buildCustomPairDef({ code: 'SOLUSD', cat: 'forex', dec: 2, marketType: 'crypto_24_7' });
  assert.equal(customCrypto.marketType, 'crypto_24_7');
  assert.equal(api.isCrypto247Pair(customCrypto), true);
  const customOverrideCfd = api.buildCustomPairDef({ code: 'BTC_CFD', cat: 'index', dec: 2, marketType: 'cfd_24_5' });
  assert.equal(api.isCrypto247Pair(customOverrideCfd), false);

  // 4) aggregateBars utcBuckets & applyDerivations for 24/7 crypto preserves weekend D1 & UTC H2/H4 grid
  const satH1Start = Date.UTC(2026, 0, 3, 0, 0, 0) / 1000;
  const sunH1Start = Date.UTC(2026, 0, 4, 0, 0, 0) / 1000;
  const monH1Start = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;
  const cryptoSeriesH1 = [];
  for (let h = 0; h < 24; h++) {
    cryptoSeriesH1.push({ time: satH1Start + h * 3600, open: 90000 + h, high: 90010 + h, low: 89990 + h, close: 90005 + h, volume: 10 });
  }
  for (let h = 0; h < 24; h++) {
    cryptoSeriesH1.push({ time: sunH1Start + h * 3600, open: 91000 + h, high: 91010 + h, low: 90990 + h, close: 91005 + h, volume: 10 });
  }
  for (let h = 0; h < 24; h++) {
    cryptoSeriesH1.push({ time: monH1Start + h * 3600, open: 92000 + h, high: 92010 + h, low: 91990 + h, close: 92005 + h, volume: 10 });
  }
  const h4Utc = api.aggregateBars(cryptoSeriesH1, 14400, { utcBuckets: true });
  assert.equal(h4Utc[0].time, satH1Start, 'utcBuckets:true starts H4 on exact UTC 00:00Z');
  const tfBarsCrypto = Object.fromEntries(api.ALL_TF.map(tf => [tf, []]));
  tfBarsCrypto.H1 = cryptoSeriesH1.slice();
  api.applyDerivations(tfBarsCrypto, {}, [], satH1Start, monH1Start + 86400, { code: 'BTCUSD', marketType: 'crypto_24_7' }, null, null, { pjCompat: false, marketType: 'crypto_24_7' });
  assert.equal(tfBarsCrypto.D1.length, 3, '24/7 crypto keeps Saturday, Sunday, and Monday D1 bars even when pjCompat=false');

  // 5) parseCsvTimeValueMs explicit Unix unit scale validation
  const secVal = '1736035200';   // 2025-01-05 in seconds
  const msVal = '1736035200000'; // 2025-01-05 in ms
  assert.equal(api.parseCsvTimeValueMs(secVal, { dateFormat: 'unix_s' })?.ms, 1736035200000);
  assert.equal(api.parseCsvTimeValueMs(msVal, { dateFormat: 'unix_ms' })?.ms, 1736035200000);
  assert.equal(api.parseCsvTimeValueMs(secVal, { dateFormat: 'unix_ms' }), null, '10-digit seconds must be rejected by unix_ms instead of mapping to 1970');
  assert.equal(api.parseCsvTimeValueMs(msVal, { dateFormat: 'unix_s' }), null, '13-digit ms must be rejected by unix_s');
  assert.equal(api.parseCsvTimeValueMs('1736035200000000', { dateFormat: 'unix_us' })?.ms, 1736035200000);
  assert.equal(api.parseCsvTimeValueMs('1736035200000000000', { dateFormat: 'unix_ns' })?.ms, 1736035200000);
  assert.equal(api.parseCsvTimeValueMs(secVal, { dateFormat: 'auto' })?.ms, 1736035200000);
  assert.equal(api.parseCsvTimeValueMs(msVal, { dateFormat: 'auto' })?.ms, 1736035200000);

  // 6) CFDCore module & runQuickBacktest non-fractional equity blowup (reaches 0 instead of clamping to 1)
  assert.ok(api.CFDCore && typeof api.CFDCore.runQuickBacktest === 'function');
  const crashBars = [];
  const t0 = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;
  for (let i = 0; i < 60; i++) {
    const basePx = i < 42 ? (100 + (i % 5) * 2) : (i === 42 ? 120 : 120);
    // Warm up slow uptrend so ema20 crosses above ema50 right around bar 40, then crash 100% below 0.001
    if (i < 35) {
      crashBars.push({ time: t0 + i * 3600, open: 100 - i * 0.2, high: 101 - i * 0.2, low: 99 - i * 0.2, close: 100 - i * 0.2, volume: 10 });
    } else if (i < 46) {
      const p = 93 + (i - 34) * 3;
      crashBars.push({ time: t0 + i * 3600, open: p - 1, high: p + 1, low: p - 1.5, close: p, volume: 10 });
    } else if (i === 46) {
      crashBars.push({ time: t0 + i * 3600, open: 120, high: 120, low: 0.0001, close: 0.0001, volume: 10 });
    } else {
      crashBars.push({ time: t0 + i * 3600, open: 1, high: 2, low: 0.5, close: 1, volume: 10 });
    }
  }
  const crashBt = api.CFDCore.runQuickBacktest(crashBars, {
    strategy: 'ema_cross',
    direction: 'long',
    riskPctPerTrade: 0,
    slMult: 50,
    tpMult: 50,
    indParams: { emaFast: 3, emaSlow: 10, atrPeriod: 5, rsiPeriod: 14, bbPeriod: 20 }
  });
  assert.ok(crashBt.tradeCount >= 1);
  if (crashBt.blownUp) {
    assert.equal(crashBt.totalReturnPct, -100, 'Blown-up fixed-lot account should hit equity 0 (-100% return), not floor at 1');
  }

  // 7) custom_csv with hasHeader:false produces no header line so batch export concatenates all data lines cleanly
  const sampleBars = [
    { time: Date.UTC(2026, 0, 5, 0, 0, 0) / 1000, open: 1.1, high: 1.12, low: 1.09, close: 1.11, volume: 10 }
  ];
  const emptyTf = Object.fromEntries(api.ALL_TF.map(tf => [tf, tf === 'H1' ? sampleBars : []]));
  const builtNoHdr = api.buildFormattedExportLines('custom_csv', {
    exportSym: 'EURUSD',
    dec: 4,
    trimmedExportTfBars: emptyTf,
    incVol: true,
    pjCompat: true,
    exportTz: 'UTC',
    exportDelim: ',',
    exportDec: 'dot',
    customSchema: { cols: 'symbol,time,close', tsStyle: 'iso', hasHeader: false }
  });
  assert.equal(builtNoHdr.lines.length, 1);
  assert.ok(builtNoHdr.lines[0].startsWith('EURUSD,'));
});

test('UI layout contract: fonts, contrast, 3-zone header, grouped toolbars, advanced 3D glass without hover light', async () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(html, /Plus\+Jakarta\+Sans.*JetBrains\+Mono|JetBrains\+Mono.*Plus\+Jakarta\+Sans/);
  assert.match(html, /--mono:\s*var\(--font-mono\)/);
  assert.match(html, /\.auth-lock-ico[\s\S]*?color:\s*var\(--accent-bright\)/);
  assert.match(html, /\.auth-timer-head strong[\s\S]*?color:\s*var\(--accent-bright\)/);
  assert.match(html, /<nav class="header-nav"/);
  assert.match(html, /href="#fetchWorkspaceSection"/);
  assert.match(html, /href="#resultSection"/);
  assert.match(html, /href="#localCsvMergeCard"/);
  assert.match(html, /href="#sourceLogSection"/);
  assert.match(html, /class="result-export-bar"/);
  assert.match(html, /class="chart-tools-grouped"/);
  assert.match(html, /<footer class="app-footer"/);
  assert.match(html, /--glass-blur:/);
  assert.match(html, /--glass-surface:/);
  assert.match(html, /--glass-well:/);
  assert.match(html, /transform-style:\s*preserve-3d/);
  assert.match(html, /REFINED 3D GLASS DEPTH TILT \(NO HOVER LIGHT\)/);
  assert.equal(/--gx|--gy|\.setting-box::after/.test(html), false, 'Mouse-hover spotlight glow variables/pseudo-elements should not exist');
  assert.equal(/id="ambientCanvas"/.test(html), false, 'ambientCanvas continuous RAF loop should be removed');
});






