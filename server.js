const http = require('http');
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
// Prevent multiple concurrent instances: simple PID lock
const PID_FILE = path.join(__dirname, 'server.pid');
try {
  if (fs.existsSync(PID_FILE)) {
    const otherPid = Number(fs.readFileSync(PID_FILE, 'utf8') || '0') || 0;
    if (otherPid) {
      try {
        process.kill(otherPid, 0);
        console.error('Another server.js is already running (PID ' + otherPid + '). Exiting.');
        process.exit(1);
      } catch (err) {
        // process not running, continue and overwrite pid file
      }
    }
  }
  fs.writeFileSync(PID_FILE, String(process.pid), { encoding: 'utf8' });
  const removePid = () => { try { if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE); } catch(e){} };
  process.on('exit', removePid);
  process.on('SIGINT', () => { removePid(); process.exit(0); });
  process.on('uncaughtException', (err) => { console.error('uncaughtException', err); removePid(); process.exit(1); });
} catch (e) {
  console.error('PID lock setup failed:', e && e.message);
}

const crypto = require('crypto');
const { spawn } = require('child_process');

// Load .env
try { require('fs').readFileSync(require('path').join(__dirname,'.env'),'utf8').split('\n').forEach(l=>{const[k,...v]=l.split('=');if(k&&v.length)process.env[k.trim()]=v.join('=').trim();}); } catch {}

const PORT = process.env.PORT || 43219;
const ROOT = __dirname;
const USERS_FILE = path.join(ROOT, 'users.json');
const ADMIN_KEY = process.env.ADMIN_KEY || (() => { try { return fs.readFileSync(path.join(ROOT, 'admin.key'), 'utf8').trim(); } catch { return '1234567890'; } })();
const SERVER_START = new Date().toISOString();
const ERRORS_FILE = path.join(ROOT, 'errors.log');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_DISABLED = String(process.env.SUPABASE_DISABLED || '').toLowerCase() === 'true';
const SUPABASE_ALLOW_ANON = String(process.env.SUPABASE_ALLOW_ANON || '').toLowerCase() === 'true';
let supabase = null;

let SUPABASE_KEY = '';
if (SUPABASE_SERVICE_ROLE_KEY) SUPABASE_KEY = SUPABASE_SERVICE_ROLE_KEY;
else if (SUPABASE_ALLOW_ANON && SUPABASE_ANON_KEY) SUPABASE_KEY = SUPABASE_ANON_KEY;

if (!SUPABASE_DISABLED && SUPABASE_URL && SUPABASE_KEY) {
  try {
    supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    console.log('Supabase client initialized');
  } catch (e) {
    console.error('Failed to initialize Supabase:', e.message);
    supabase = null;
  }
} else {
  if (SUPABASE_DISABLED) console.log('Supabase disabled, using local JSON files');
  else if (!SUPABASE_URL) console.log('Supabase URL not found, using local JSON files');
  else console.log('Supabase key not found, using local JSON files');
}

function logError(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(ERRORS_FILE, line); } catch {}
}

// Simple Analytics System
const ANALYTICS_FILE = path.join(ROOT, 'analytics.json');
const MAX_ANALYTICS_ENTRIES = 1000;

async function loadAnalytics() {
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('analytics')
        .select('*')
        .order('ts', { ascending: false })
        .limit(MAX_ANALYTICS_ENTRIES);
      if (error) throw error;
      return data || [];
    } catch (e) {
      logError('Failed to load analytics from Supabase: ' + e.message);
      return [];
    }
  }
  try {
    const data = fs.readFileSync(ANALYTICS_FILE, 'utf8');
    return JSON.parse(data) || [];
  } catch {
    return [];
  }
}

async function saveAnalytics(data) {
  if (supabase) {
    // Analytics are saved directly via trackEvent, no bulk save needed
    return;
  }
  try {
    fs.writeFileSync(ANALYTICS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    logError('Failed to save analytics: ' + e.message);
  }
}

async function trackEvent(event) {
  if (supabase) {
    try {
      const dataToInsert = {
        ts: new Date().toISOString(),
        ip: event.ip || '',
        path: event.path || '/',
        ua: event.ua || '',
        ref: event.ref || ''
      };
      console.log('[Analytics] Inserting to Supabase:', dataToInsert);
      const { error, data } = await supabase
        .from('analytics')
        .insert(dataToInsert)
        .select();
      if (error) {
        console.error('[Analytics] Supabase error:', error);
        throw error;
      }
      console.log('[Analytics] Successfully inserted to Supabase:', data);
    } catch (e) {
      console.error('[Analytics] Exception:', e);
      logError('Failed to track event in Supabase: ' + e.message);
    }
  } else {
    const analytics = await loadAnalytics();
    analytics.push({
      ts: Date.now(),
      ip: event.ip || '',
      path: event.path || '/',
      ua: event.ua || '',
      ref: event.ref || ''
    });
    // Keep only last MAX_ANALYTICS_ENTRIES
    if (analytics.length > MAX_ANALYTICS_ENTRIES) {
      analytics.splice(0, analytics.length - MAX_ANALYTICS_ENTRIES);
    }
    saveAnalytics(analytics);
  }
}

async function getAnalyticsStats() {
  const analytics = await loadAnalytics();
  const uniqueIPs = new Set();
  const pathCounts = {};
  let lastEvent = null;

  analytics.forEach(e => {
    if (e.ip) uniqueIPs.add(e.ip);
    const path = e.path || '/';
    pathCounts[path] = (pathCounts[path] || 0) + 1;
    const tsRaw = e.ts;
    const ts = typeof tsRaw === 'number' ? tsRaw : Date.parse(String(tsRaw || ''));
    if (!Number.isNaN(ts)) {
      if (!lastEvent) lastEvent = e;
      else {
        const lastTsRaw = lastEvent.ts;
        const lastTs = typeof lastTsRaw === 'number' ? lastTsRaw : Date.parse(String(lastTsRaw || ''));
        if (Number.isNaN(lastTs) || ts > lastTs) lastEvent = e;
      }
    }
  });

  const topPaths = Object.entries(pathCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([path, count]) => ({ path, count }));

  return {
    total: analytics.length,
    uniqueIPs: uniqueIPs.size,
    topPaths,
    last: lastEvent || null
  };
}

process.on('uncaughtException', e => logError('uncaughtException: ' + e.message));
process.on('unhandledRejection', e => logError('unhandledRejection: ' + (e && e.message || e)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon'
};

// Static file cache
const staticCache = new Map();
const CACHE_MAX_SIZE = 100;
const CACHE_TTL = 3600000; // 1 hour

function getCachedFile(filePath) {
  const cached = staticCache.get(filePath);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }
  return null;
}

function setCachedFile(filePath, data) {
  if (staticCache.size >= CACHE_MAX_SIZE) {
    const firstKey = staticCache.keys().next().value;
    staticCache.delete(firstKey);
  }
  staticCache.set(filePath, { data, timestamp: Date.now() });
}

async function readUsers() {
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('users')
        .select('*');
      if (error) throw error;
      return data || [];
    } catch (e) {
      logError('Failed to load users from Supabase: ' + e.message);
      return [];
    }
  }
  try {
    const raw = fs.readFileSync(USERS_FILE, 'utf8').trim();
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

async function writeUsers(users) {
  if (supabase) {
    // Users are managed individually in the auth functions
    return;
  }
  fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2), 'utf8', (err) => {
    if (err) logError('writeUsers error: ' + err.message);
  });
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 210000, 32, 'sha256').toString('hex');
  return `pbkdf2_sha256$210000$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const value = String(stored || '');
  const parts = value.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') {
    return value === password;
  }

  const [, iterationsRaw, salt, expectedHex] = parts;
  const iterations = Number(iterationsRaw);
  if (!Number.isInteger(iterations) || iterations <= 0) return false;

  const actual = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const expected = Buffer.from(expectedHex, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

function hasPlaintextPassword(user) {
  return user && typeof user.password === 'string' && !user.password.startsWith('pbkdf2_sha256$');
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, ngrok-skip-browser-warning'
  });
  res.end(body);
}

function sendText(res, code, text) {
  res.writeHead(code, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key, ngrok-skip-browser-warning',
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 65536) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function handleAuth(action, req, res) {
  try {
    const bodyText = await readBody(req);
    const body = JSON.parse(bodyText || '{}');
    const users = await readUsers();

    if (action === 'register') {
      const name = String(body.name || '').replace(/[\x00-\x1f]/g, '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const pass = String(body.password || '');
      if (!name || !email || !pass) return sendJson(res, 400, { message: 'Заполните все поля.' });
      if (pass.length < 6) return sendJson(res, 400, { message: 'Пароль должен быть от 6 символов.' });
      
      if (supabase) {
        const { data: existingUser } = await supabase
          .from('users')
          .select('*')
          .eq('email', email)
          .maybeSingle();
        if (existingUser) return sendJson(res, 409, { message: 'Email уже зарегистрирован.' });
        
        const { error } = await supabase
          .from('users')
          .insert({ name, email, password: hashPassword(pass) });
        if (error) return sendJson(res, 500, { message: 'Ошибка регистрации.' });
      } else {
        if (users.find(u => u.email === email)) return sendJson(res, 409, { message: 'Email уже зарегистрирован.' });
        users.push({ name, email, password: hashPassword(pass) });
        writeUsers(users);
      }
      return sendJson(res, 200, { message: 'Регистрация успешна.' });
    }

    if (action === 'login') {
      const email = String(body.email || '').trim().toLowerCase();
      const pass = String(body.password || '');
      
      if (supabase) {
        const { data: user, error } = await supabase
          .from('users')
          .select('*')
          .eq('email', email)
          .single();
        if (error || !user) return sendJson(res, 401, { message: 'Неверный email или пароль.' });
        if (!verifyPassword(pass, user.password)) return sendJson(res, 401, { message: 'Неверный email или пароль.' });
        return sendJson(res, 200, { message: 'Успешный вход.', name: user.name, email: user.email });
      } else {
        const found = users.find(u => u.email === email && verifyPassword(pass, u.password));
        if (!found) return sendJson(res, 401, { message: 'Неверный email или пароль.' });
        if (hasPlaintextPassword(found)) {
          found.password = hashPassword(pass);
          writeUsers(users);
        }
        return sendJson(res, 200, { message: 'Успешный вход.', name: found.name, email: found.email });
      }
    }

    if (action === 'reset') {
      const email = String(body.email || '').trim().toLowerCase();
      const newPass = String(body.newPassword || '');
      if (newPass.length < 6) return sendJson(res, 400, { message: 'Пароль должен быть от 6 символов.' });
      
      if (supabase) {
        const { error } = await supabase
          .from('users')
          .update({ password: hashPassword(newPass) })
          .eq('email', email);
        if (error) return sendJson(res, 400, { message: 'Email не найден.' });
      } else {
        const idx = users.findIndex(u => u.email === email);
        if (idx < 0) return sendJson(res, 400, { message: 'Email не найден.' });
        users[idx].password = hashPassword(newPass);
        writeUsers(users);
      }
      return sendJson(res, 200, { message: 'Пароль обновлён.' });
    }

    sendJson(res, 404, { message: 'Unknown action.' });
  } catch (e) {
    sendJson(res, 400, { message: 'Ошибка запроса.' });
  }
}

const LOG_FILE = path.join(ROOT, 'visitors.log');
const LOG_SKIP = /\.(log)$/i;

// Log batching to reduce I/O operations
const logBatch = [];
const LOG_BATCH_SIZE = 50;
const LOG_BATCH_INTERVAL = 5000; // 5 seconds

function flushLogBatch() {
  if (logBatch.length === 0) return;
  const batch = logBatch.splice(0, logBatch.length);
  fs.appendFile(LOG_FILE, batch.join('') + '\n', 'utf8', (err) => {
    if (err) logError('flushLogBatch error: ' + err.message);
  });
}

setInterval(flushLogBatch, LOG_BATCH_INTERVAL);
const STATIC_DENY = new Set([
  '.env',
  'admin.key',
  'admin.key.example',
  'errors.log',
  'users.json',
  'visitors.log'
]);

function getClientIp(req) {
  // Cloudflare Tunnel / proxy headers (prefer real client IP)
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).split(',')[0].trim();

  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();

  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();

  const addr = req.socket.remoteAddress || '?';
  return String(addr).replace(/^::ffff:/, '');
}

function writeVisitorLog(ip, method, reqPath, status, ua, referer) {
  if (LOG_SKIP.test(reqPath)) return;
  const entry = JSON.stringify({
    t: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    ip, m: method, p: reqPath, s: status,
    ua: ua || '', r: referer || ''
  });
  logBatch.push(entry);
  if (logBatch.length >= LOG_BATCH_SIZE) {
    flushLogBatch();
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  if (rel.startsWith('nova/')) rel = rel.slice(5);
  else if (rel === 'nova') rel = '';
  rel = rel.replace(/[\s,]+$/, '');
  if (!rel) rel = 'index.html';
  if (rel.includes('..')) {
    writeVisitorLog(getClientIp(req), req.method, pathname, 403, req.headers['user-agent'], req.headers['referer']);
    res.writeHead(403); return res.end('403');
  }
  if (rel.startsWith('.') || STATIC_DENY.has(rel.toLowerCase())) {
    writeVisitorLog(getClientIp(req), req.method, pathname, 403, req.headers['user-agent'], req.headers['referer']);
    res.writeHead(403); return res.end('403');
  }

  const full = path.join(ROOT, rel);
  const ext = path.extname(full).toLowerCase();
  const ct = MIME[ext] || 'application/octet-stream';
  
  // Check cache for static files (except HTML)
  if (!['.html'].includes(ext)) {
    const cached = getCachedFile(full);
    if (cached) {
      const ip = getClientIp(req);
      writeVisitorLog(ip, req.method, pathname, 200, req.headers['user-agent'], req.headers['referer']);
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin'
      });
      return res.end(cached);
    }
  }

  fs.stat(full, (err, stat) => {
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'];
    const ref = req.headers['referer'];
    if (err || !stat.isFile()) {
      writeVisitorLog(ip, req.method, pathname, 404, ua, ref);
      res.writeHead(404); return res.end('404');
    }
    const cache = ['.html'].includes(ext)
      ? 'no-store, no-cache, must-revalidate'
      : (MIME[ext] ? 'public, max-age=3600' : 'no-cache');
    res.writeHead(200, {
      'Content-Type': ct,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    });
    writeVisitorLog(ip, req.method, pathname, 200, ua, ref);
    
    // Cache small static files
    if (!['.html'].includes(ext) && stat.size < 102400) { // < 100KB
      fs.readFile(full, (err, data) => {
        if (err) {
          fs.createReadStream(full).pipe(res);
        } else {
          setCachedFile(full, data);
          res.end(data);
        }
      });
    } else {
      fs.createReadStream(full).pipe(res);
    }
  });
}

function checkAdminKey(req) {
  return req.headers['x-admin-key'] === ADMIN_KEY;
}

const TUNNEL_URL_FILE = path.join(ROOT, 'server.url');

function readTunnelUrlFile() {
  try {
    const url = fs.readFileSync(TUNNEL_URL_FILE, 'utf8').trim();
    if (url.startsWith('http')) return url;
  } catch {}
  return null;
}

function readConfiguredTunnelUrl() {
  try {
    const text = fs.readFileSync(path.join(ROOT, 'cloudflared.yml'), 'utf8');
    const m = text.match(/^\s*-\s*hostname:\s*(\S+)/m);
    if (m) return `https://${m[1].trim()}`;
  } catch {}
  return null;
}

function fetchUrlFromMetrics(port, pattern) {
  return new Promise(resolve => {
    const req = http.get(`http://localhost:${port}/metrics`, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        const m = data.match(pattern);
        resolve(m ? m[1] : null);
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(2000, () => { req.destroy(); resolve(null); });
  });
}

function getNgrokUrl() {
  const configured = readConfiguredTunnelUrl();
  if (configured) return Promise.resolve(configured);
  return fetchUrlFromMetrics(20241, /userHostname="(https?:\/\/[^"]+)"/)
    .then(url => {
      if (url) return url;
      return new Promise(resolve => {
        const req = http.get('http://localhost:4040/api/tunnels', res => {
          let data = '';
          res.on('data', c => data += c);
          res.on('end', () => {
            try {
              const tunnels = JSON.parse(data).tunnels;
              const t = tunnels.find(t => t.proto === 'https') || tunnels[0];
              resolve(t ? t.public_url : null);
            } catch { resolve(null); }
          });
        });
        req.on('error', () => resolve(null));
        req.setTimeout(2000, () => { req.destroy(); resolve(null); });
      });
    })
    .then(url => {
      if (url) return url;
      return readTunnelUrlFile();
    });
}

const server = http.createServer(async (req, res) => {
  console.log(`[REQ] ${req.method} ${req.url}`);
  const { pathname } = new URL(req.url, 'http://localhost');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key, ngrok-skip-browser-warning'
    });
    return res.end();
  }

  // Control API
  if (pathname === '/api/public-status') {
    return sendJson(res, 200, { running: true, startTime: SERVER_START });
  }

  if (pathname === '/api/public-ngrok') {
    const ngrokUrl = await getNgrokUrl();
    return sendJson(res, 200, { url: ngrokUrl });
  }

  if (pathname === '/api/status') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    return sendJson(res, 200, { running: true, pid: process.pid, startTime: SERVER_START });
  }

  if (pathname === '/api/logs' && req.method === 'GET') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    let text = '';
    try { text = fs.readFileSync(LOG_FILE, 'utf8'); } catch {}
    return sendText(res, 200, text);
  }

  if (pathname === '/api/clear-log' && req.method === 'POST') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    try { fs.writeFileSync(LOG_FILE, '', 'utf8'); } catch {}
    return sendJson(res, 200, { ok: true });
  }

  // Analytics API
  if (pathname === '/api/analytics' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const data = JSON.parse(body || '{}');
      await trackEvent({
        ip: getClientIp(req),
        path: data.path || pathname,
        ua: req.headers['user-agent'] || '',
        ref: req.headers['referer'] || ''
      });
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { message: 'bad request' });
    }
  }

  if (pathname === '/api/analytics/stats' && req.method === 'GET') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    try {
      const stats = await getAnalyticsStats();
      return sendJson(res, 200, stats);
    } catch (e) {
      return sendJson(res, 500, { message: 'error' });
    }
  }

  if (pathname === '/api/analytics/clear' && req.method === 'POST') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    try {
      if (supabase) {
        const { error } = await supabase
          .from('analytics')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000');
        if (error) throw error;
      } else {
        await saveAnalytics([]);
      }
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 500, { message: 'error' });
    }
  }

  if (pathname === '/api/start' && req.method === 'POST') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    return sendJson(res, 200, { message: 'already running' });
  }

  if (pathname === '/api/stop' && req.method === 'POST') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    sendJson(res, 200, { message: 'stopping' });
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (pathname === '/api/restart' && req.method === 'POST') {
    if (!checkAdminKey(req)) return sendJson(res, 401, { message: 'Unauthorized' });
    sendJson(res, 200, { message: 'restarting' });
    setTimeout(() => {
      spawn(process.execPath, process.argv.slice(1), {
        detached: true, stdio: 'inherit',
        cwd: ROOT, env: process.env
      }).unref();
      process.exit(0);
    }, 300);
    return;
  }

  const authMatch = pathname.toLowerCase().match(/^\/nova\/api\/auth\/(login|register|reset)$/);
  if (req.method === 'POST' && authMatch) {
    return handleAuth(authMatch[1], req, res);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  res.writeHead(405); res.end('405');
});

server.listen(PORT, () => {
  console.log(`Nova server running on port ${PORT}`);
});
