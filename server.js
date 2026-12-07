import express from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '16kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const ENV_PJ_SECRET = String(process.env.PROP_JOURNAL_SECRET || '').trim();
const SESSION_SECRET = String(process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const ALLOWED_ORIGINS = String(process.env.PROP_JOURNAL_ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim().replace(/\/+$/, '').toLowerCase())
  .filter(Boolean);
const PROXY_TIMEOUT_MS = Math.max(3000, Math.min(60000, Number(process.env.PROXY_TIMEOUT_MS) || 25000));

let bootstrappedSecret = '';

const SESSION_TTL_SEC = 2 * 3600;
const LINK_MAX_SKEW_SEC = 120;
const CODE_STEP_MS = 30000;
const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_FAILS = 8;

const revokedJtis = new Map();
const usedCodes = new Map();
const usedSignatures = new Map();
const authFailures = new Map();

function getPjSecret() {
  return ENV_PJ_SECRET || bootstrappedSecret;
}

function cleanupMaps() {
  const nowMs = Date.now();
  for (const [k, exp] of revokedJtis.entries()) {
    if (exp <= nowMs) revokedJtis.delete(k);
  }
  for (const [k, exp] of usedCodes.entries()) {
    if (exp <= nowMs) usedCodes.delete(k);
  }
  for (const [k, exp] of usedSignatures.entries()) {
    if (exp <= nowMs) usedSignatures.delete(k);
  }
  for (const [ip, rec] of authFailures.entries()) {
    if (rec.resetAt <= nowMs) authFailures.delete(ip);
  }
}

setInterval(cleanupMaps, 30000).unref();

function safeTimingEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function safeTimingEqualBuf(bufA, bufB) {
  if (!Buffer.isBuffer(bufA) || !Buffer.isBuffer(bufB)) return false;
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function checkRateLimit(ip) {
  const nowMs = Date.now();
  const rec = authFailures.get(ip);
  if (!rec || rec.resetAt <= nowMs) return { allowed: true, retryAfterSec: 0 };
  if (rec.count >= RATE_LIMIT_MAX_FAILS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - nowMs) / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordAuthFailure(ip) {
  const nowMs = Date.now();
  const rec = authFailures.get(ip);
  if (!rec || rec.resetAt <= nowMs) {
    authFailures.set(ip, { count: 1, resetAt: nowMs + RATE_LIMIT_WINDOW_MS });
    return 1;
  }
  rec.count += 1;
  return rec.count;
}

function clearAuthFailures(ip) {
  authFailures.delete(ip);
}

function issueToken(uid, mode, stage = 'session', ttlSec = SESSION_TTL_SEC) {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ttlSec;
  const jti = crypto.randomBytes(16).toString('hex');
  const payload = { jti, stage, uid: String(uid || 'prop-journal-user').slice(0, 128), mode, iat, exp };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return { token: `${payloadB64}.${sigB64}`, payload };
}

function verifyToken(token, expectedStage = 'session') {
  if (typeof token !== 'string' || !token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSigB64 = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  if (!safeTimingEqualStr(sigB64, expectedSigB64)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.jti !== 'string' || typeof payload.exp !== 'number') return null;
  if (expectedStage && payload.stage !== expectedStage) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp <= nowSec) return null;
  if (revokedJtis.has(payload.jti)) return null;
  return payload;
}

export function parseCookies(cookieHeader) {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isRequestHttps(req) {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(req.secure || xfProto === 'https');
}

function setSessionCookie(req, res, token) {
  const https = isRequestHttps(req);
  res.cookie('pj_session', token, {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    ...(https ? { partitioned: true } : {}),
    path: '/',
    maxAge: SESSION_TTL_SEC * 1000
  });
}

function clearSessionCookie(req, res) {
  const https = isRequestHttps(req);
  res.clearCookie('pj_session', {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    ...(https ? { partitioned: true } : {}),
    path: '/'
  });
}

function isTrustedCookieOrigin(req) {
  const origin = String(req.headers.origin || '').trim().toLowerCase();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (origin) {
    if (!host) return false;
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = String(req.headers.referer || '').trim();
  if (referer && host) {
    try {
      if (new URL(referer).host.toLowerCase() !== host) return false;
    } catch {
      return false;
    }
  }
  return String(req.headers['x-requested-with'] || '').trim() === 'CFDDataCenter';
}

function extractAuthCredentials(req) {
  const header = String(req.headers.authorization || '').trim();
  if (header.toLowerCase().startsWith('bearer ')) {
    const bearer = header.slice(7).trim();
    if (bearer && bearer !== 'cookie-session') {
      return { token: bearer, via: 'bearer' };
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.pj_session) {
    return { token: cookies.pj_session, via: 'cookie' };
  }
  return { token: '', via: 'none' };
}

function requireAuth(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  if (!getPjSecret()) {
    return res.status(401).json({ error: 'Erişim anahtarı henüz yapılandırılmamış.' });
  }
  const { token, via } = extractAuthCredentials(req);
  if (via === 'cookie' && req.method !== 'GET' && req.method !== 'HEAD' && !isTrustedCookieOrigin(req)) {
    return res.status(403).json({ error: 'Geçersiz istek kaynağı.' });
  }
  const session = verifyToken(token, 'session');
  if (!session) {
    return res.status(401).json({ error: 'Prop Journal oturum doğrulaması gerekli veya süresi dolmuş.' });
  }
  req.authSession = session;
  return next();
}

function truncateHmacTo6Digits(hash) {
  const offset = hash[hash.length - 1] & 0x0f;
  const bin =
    ((hash[offset] & 0x7f) << 24) |
    ((hash[offset + 1] & 0xff) << 16) |
    ((hash[offset + 2] & 0xff) << 8) |
    (hash[offset + 3] & 0xff);
  return String(bin % 1000000).padStart(6, '0');
}

function computeDynamicCandidates(secret, step) {
  const out = [];
  // Primary formula: HMAC-SHA256(secret, String(step))
  const hStr = crypto.createHmac('sha256', secret).update(String(step), 'utf8').digest();
  out.push(truncateHmacTo6Digits(hStr));

  // RFC 6238 8-byte big-endian counter compatibility (SHA-256 & SHA-1)
  const buf8 = Buffer.alloc(8);
  buf8.writeBigUInt64BE(BigInt(step), 0);
  const hBin256 = crypto.createHmac('sha256', secret).update(buf8).digest();
  out.push(truncateHmacTo6Digits(hBin256));
  const hBin1 = crypto.createHmac('sha1', secret).update(buf8).digest();
  out.push(truncateHmacTo6Digits(hBin1));
  return out;
}

function verifyDynamicCode(secret, rawCode) {
  const code = String(rawCode || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, reason: 'Doğrulama kodu 6 haneli rakam olmalıdır.' };
  }
  const currentStep = Math.floor(Date.now() / CODE_STEP_MS);
  const windows = [currentStep, currentStep - 1, currentStep + 1];
  let matchedWindow = null;

  for (const w of windows) {
    if (w < 0) continue;
    const candidates = computeDynamicCandidates(secret, w);
    for (const cand of candidates) {
      if (safeTimingEqualStr(cand, code)) {
        matchedWindow = w;
        break;
      }
    }
    if (matchedWindow !== null) break;
  }

  if (matchedWindow === null) {
    return { ok: false, reason: 'Kod geçersiz veya 30 saniyelik süresi dolmuş.' };
  }

  const replayKey = `${matchedWindow}:${code}`;
  if (usedCodes.has(replayKey)) {
    return { ok: false, reason: 'Bu 30 saniyelik kod zaten kullanıldı. Yeni kodu bekleyin.' };
  }
  usedCodes.set(replayKey, Date.now() + 120000);
  return { ok: true, uid: 'pj-code-user' };
}

function verifySignedLink(secret, rawTs, rawUid, rawSig, referrer, allowedOrigins = ALLOWED_ORIGINS) {
  const tsStr = String(rawTs || '').trim();
  const uid = String(rawUid || '').trim();
  const sig = String(rawSig || '').trim().toLowerCase();

  if (!/^\d{9,13}$/.test(tsStr) || !/^[a-f0-9]{64}$/.test(sig)) {
    return { ok: false, reason: 'İmzalı bağlantı parametreleri geçersiz.' };
  }
  if (uid.length > 128 || !/^[A-Za-z0-9._:@-]*$/.test(uid)) {
    return { ok: false, reason: 'Kullanıcı kimliği formatı geçersiz.' };
  }

  if (Array.isArray(allowedOrigins) && allowedOrigins.length > 0) {
    if (!referrer) {
      return { ok: false, reason: 'Yönlendiren site kökeni doğrulanamadı.' };
    }
    try {
      const refOrigin = new URL(String(referrer)).origin.toLowerCase();
      if (!allowedOrigins.includes(refOrigin)) {
        return { ok: false, reason: 'Yönlendiren site kökeni izinli listede değil.' };
      }
    } catch {
      return { ok: false, reason: 'Yönlendiren adres doğrulanamadı.' };
    }
  }

  const tsNum = Number(tsStr);
  const tsSec = tsStr.length > 10 ? Math.floor(tsNum / 1000) : tsNum;
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || tsSec <= 0 || Math.abs(nowSec - tsSec) > LINK_MAX_SKEW_SEC) {
    return { ok: false, reason: 'İmzalı bağlantının süresi dolmuş. Prop Journal üzerinden yeni bağlantı açın.' };
  }

  const providedBuf = Buffer.from(sig, 'hex');
  const expectedPrimary = crypto.createHmac('sha256', secret).update(`${tsStr}:${uid}`, 'utf8').digest();
  let matched = safeTimingEqualBuf(providedBuf, expectedPrimary);

  if (!matched && !uid) {
    const expectedNoUid = crypto.createHmac('sha256', secret).update(tsStr, 'utf8').digest();
    matched = safeTimingEqualBuf(providedBuf, expectedNoUid);
  }

  if (!matched) {
    return { ok: false, reason: 'Bağlantı imzası doğrulanamadı.' };
  }

  if (usedSignatures.has(sig)) {
    return { ok: false, reason: 'Bu tek kullanımlık bağlantı zaten kullanılmış.' };
  }
  usedSignatures.set(sig, Date.now() + 150000);

  return { ok: true, uid: uid || 'pj-link-user' };
}

const ALLOWED_PROXY_HOSTS = new Set([
  'biquote.io',
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'api.insightsentry.com',
  'marketdata.tradermade.com',
  'finnhub.io',
  'api.tiingo.com',
  'api.twelvedata.com',
  'api.massive.com',
  'api-v4.fcsapi.com',
  'fcsapi.com',
  'quote.alltick.io',
  'api.itick.org',
  'www.alphavantage.co',
  'eodhd.com',
  'financialmodelingprep.com',
  'api.frankfurter.dev',
  'cdn.jsdelivr.net'
]);

export function isAllowedProxyHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return ALLOWED_PROXY_HOSTS.has(h) || /^[a-z0-9-]+\.currency-api\.pages\.dev$/.test(h);
}

export function isBlockedIp(ip) {
  const raw = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!raw) return true;
  if (raw.startsWith('::ffff:')) {
    return isBlockedIp(raw.slice(7));
  }
  if (net.isIPv4(raw)) {
    const parts = raw.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (net.isIPv6(raw)) {
    if (raw === '::' || raw === '::1') return true;
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(raw)) return true;
    return false;
  }
  return true;
}

export function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) return isBlockedIp(h);
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(fc|fd|fe80):/i.test(h)) return true;
  return false;
}

async function validateSafeProxyUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: 'Invalid target URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, status: 400, error: 'Only HTTPS targets are allowed' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 403, error: 'URL credentials are not allowed' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, status: 403, error: 'Target port is not allowed' };
  }
  if (isBlockedHost(parsed.hostname) || !isAllowedProxyHost(parsed.hostname)) {
    return { ok: false, status: 403, error: 'Target host is not allowed' };
  }
  if (!net.isIP(parsed.hostname)) {
    let addrs;
    try {
      addrs = await dns.lookup(parsed.hostname, { all: true });
    } catch {
      return { ok: false, status: 502, error: 'Upstream DNS lookup failed' };
    }
    if (!Array.isArray(addrs) || !addrs.length || addrs.some(a => isBlockedIp(a.address))) {
      return { ok: false, status: 403, error: 'Resolved upstream address is not allowed' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

app.get('/api/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { token } = extractAuthCredentials(req);
  const session = getPjSecret() ? verifyToken(token, 'session') : null;
  return res.json({
    configured: Boolean(getPjSecret()),
    source: ENV_PJ_SECRET ? 'env' : (bootstrappedSecret ? 'memory' : 'none'),
    authenticated: Boolean(session),
    uid: session?.uid || null,
    mode: session?.mode || null,
    expiresAt: session ? session.exp * 1000 : null,
    stepSeconds: Math.round(CODE_STEP_MS / 1000),
    serverNow: Date.now()
  });
});

app.post('/api/auth/bootstrap', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ip = getClientIp(req);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Çok fazla deneme. ${rl.retryAfterSec} saniye sonra tekrar deneyin.` });
  }
  if (getPjSecret()) {
    return res.status(409).json({ error: 'Ortak gizli anahtar zaten tanımlı.' });
  }
  const secret = String(req.body?.secret || '').trim();
  if (secret.length < 12 || secret.length > 256) {
    recordAuthFailure(ip);
    return res.status(400).json({ error: 'Gizli anahtar en az 12, en fazla 256 karakter olmalıdır.' });
  }
  bootstrappedSecret = secret;
  clearAuthFailures(ip);
  return res.json({ ok: true, configured: true, source: 'memory' });
});

app.post('/api/auth/verify', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ip = getClientIp(req);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return res.status(429).json({ error: `Çok fazla başarısız deneme. ${rl.retryAfterSec} saniye bekleyin.` });
  }

  const secret = getPjSecret();
  if (!secret) {
    return res.status(503).json({ error: 'Sunucuda PROP_JOURNAL_SECRET henüz tanımlanmamış.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};

  // Adım 1: İmzalı Prop Journal bağlantısı doğrulaması (tek başına tam oturum açmaz)
  if (body.sig !== undefined && body.ts !== undefined) {
    const effReferrer = body.referrer || req.headers.referer || req.headers.origin || '';
    const linkRes = verifySignedLink(secret, body.ts, body.uid, body.sig, effReferrer);
    if (!linkRes.ok) {
      const fails = recordAuthFailure(ip);
      return res.status(401).json({
        error: linkRes.reason,
        remainingAttempts: Math.max(0, RATE_LIMIT_MAX_FAILS - fails)
      });
    }
    clearAuthFailures(ip);
    const { token: linkProof, payload } = issueToken(linkRes.uid, 'signed-link', 'step1', 300);
    return res.json({
      ok: true,
      step: 'link_verified',
      linkProof,
      uid: payload.uid,
      linkExpiresAt: payload.exp * 1000,
      serverNow: Date.now()
    });
  }

  // Adım 2: İmzalı link onayı (linkProof) + 30 saniyelik 6 haneli kod zorunlu
  if (body.code !== undefined) {
    const step1 = verifyToken(String(body.linkProof || ''), 'step1');
    if (!step1) {
      const fails = recordAuthFailure(ip);
      return res.status(401).json({
        error: 'Önce Prop Journal üzerinden "Veri Merkezini Aç" bağlantısı ile gelmelisiniz.',
        remainingAttempts: Math.max(0, RATE_LIMIT_MAX_FAILS - fails)
      });
    }
    const codeRes = verifyDynamicCode(secret, body.code);
    if (!codeRes.ok) {
      const fails = recordAuthFailure(ip);
      return res.status(401).json({
        error: codeRes.reason,
        remainingAttempts: Math.max(0, RATE_LIMIT_MAX_FAILS - fails)
      });
    }
    revokedJtis.set(step1.jti, step1.exp * 1000);
    clearAuthFailures(ip);
    const { token, payload } = issueToken(step1.uid, 'link+code', 'session', SESSION_TTL_SEC);
    setSessionCookie(req, res, token);
    return res.json({
      ok: true,
      step: 'verified',
      token,
      uid: payload.uid,
      mode: payload.mode,
      expiresAt: payload.exp * 1000,
      serverNow: Date.now()
    });
  }

  recordAuthFailure(ip);
  return res.status(400).json({ error: 'Doğrulama için önce Prop Journal imzalı bağlantısı, ardından 6 haneli kod gereklidir.' });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { token, via } = extractAuthCredentials(req);
  if (via === 'cookie' && !isTrustedCookieOrigin(req)) {
    return res.status(403).json({ error: 'Geçersiz istek kaynağı.' });
  }
  const session = verifyToken(token, 'session');
  if (session) {
    revokedJtis.set(session.jti, session.exp * 1000);
  }
  clearSessionCookie(req, res);
  return res.json({ ok: true });
});

app.post('/api/auth/authorize-action', requireAuth, (req, res) => {
  return res.json({
    ok: true,
    uid: req.authSession.uid,
    mode: req.authSession.mode,
    expiresAt: req.authSession.exp * 1000,
    serverNow: Date.now()
  });
});

app.get('/api/proxy', requireAuth, async (req, res) => {
  const target = String(req.query.url || '').trim();
  if (!target) {
    return res.status(400).json({ error: 'Missing ?url= query parameter' });
  }
  if (target.length > 2048) {
    return res.status(400).json({ error: 'URL exceeds 2048 character limit' });
  }
  let check = await validateSafeProxyUrl(target);
  if (!check.ok) {
    return res.status(check.status).json({ error: check.error });
  }

  const MAX_PROXY_BYTES = 15 * 1024 * 1024;
  const ctrl = new AbortController();
  let timedOut = false;
  let clientClosed = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, PROXY_TIMEOUT_MS);
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
      ctrl.abort();
    }
  };
  req.on('close', onClose);

  try {
    let currentUrl = check.url;
    let upstream = null;
    for (let hop = 0; hop < 3; hop++) {
      upstream = await fetch(currentUrl, {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'application/json, text/plain, */*'
        }
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        try { await upstream.body?.cancel(); } catch (_) {}
        const loc = upstream.headers.get('location');
        if (!loc) break;
        const resolvedNext = new URL(loc, currentUrl).toString();
        const nextCheck = await validateSafeProxyUrl(resolvedNext);
        if (!nextCheck.ok) {
          return res.status(403).json({ error: 'Unsafe redirect target blocked' });
        }
        currentUrl = nextCheck.url;
        continue;
      }
      break;
    }
    if (!upstream || (upstream.status >= 300 && upstream.status < 400)) {
      return res.status(502).json({ error: 'Too many upstream redirects' });
    }
    const contentLen = Number(upstream.headers.get('content-length') || 0);
    if (contentLen > MAX_PROXY_BYTES) {
      try { await upstream.body?.cancel(); } catch (_) {}
      return res.status(502).json({ error: 'Upstream response exceeds 15 MB limit' });
    }
    const reader = upstream.body?.getReader?.();
    let bodyBuf;
    if (reader) {
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_PROXY_BYTES) {
            try { await reader.cancel(); } catch (_) {}
            return res.status(502).json({ error: 'Upstream response exceeds 15 MB limit' });
          }
          chunks.push(value);
        }
      }
      bodyBuf = Buffer.concat(chunks, total);
    } else {
      const ab = await upstream.arrayBuffer();
      if (ab.byteLength > MAX_PROXY_BYTES) {
        return res.status(502).json({ error: 'Upstream response exceeds 15 MB limit' });
      }
      bodyBuf = Buffer.from(ab);
    }
    if (clientClosed || res.writableEnded) return undefined;
    const rawContentType = String(upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    const contentType = /(?:text\/html|application\/xhtml\+xml)/i.test(rawContentType)
      ? 'text/plain; charset=utf-8'
      : rawContentType;
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(bodyBuf);
  } catch (err) {
    if (clientClosed || res.writableEnded) return undefined;
    if (timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return res.status(504).json({ error: 'Upstream request timed out' });
    }
    return res.status(502).json({ error: err?.message || 'Upstream proxy error' });
  } finally {
    clearTimeout(timer);
    req.off('close', onClose);
  }
});

app.get(['/healthz', '/api/health'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ ok: true, serverNow: Date.now() });
});

app.get('/favicon.ico', (_req, res) => {
  return res.status(204).end();
});

app.all('/api/*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).json({ error: 'API endpoint not found' });
});

app.use(express.static(path.join(__dirname, 'public'), {
  dotfiles: 'ignore',
  setHeaders(res, filePath) {
    if (filePath.endsWith(`${path.sep}sw.js`) || filePath.endsWith(`${path.sep}manifest.webmanifest`)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

app.get(['/', '/index.html'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'index.html'));
});

const STATIC_EXT_RE = /\.(?:js|mjs|css|json|png|jpe?g|svg|ico|map|woff2?|webp|webmanifest|wasm)$/i;

app.get('*', (req, res) => {
  if (STATIC_EXT_RE.test(req.path || '')) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).type('text/plain').send('Not found');
  }
  res.setHeader('Cache-Control', 'no-cache');
  return res.sendFile(path.join(__dirname, 'index.html'));
});

export { app, verifySignedLink };

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  app.listen(PORT, HOST, () => {
    console.log(`Server listening on http://${HOST}:${PORT}`);
  });
}

