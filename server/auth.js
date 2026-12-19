/* ============================================================
   账号体系（按 okppt-account-auth 口径重写，零依赖）
   - 密码：scrypt(N=16384,r=8,p=1) + 16 字节随机盐，格式 salt:hash
     （stdlib 无 bcrypt，scrypt 同级强度，落库永不含明文）
   - 邮箱验证码：sha256(code + jwt_secret)，5 分钟，错 5 次作废，用后即焚
   - 图形验证码：4 位，去掉易混字符，5 分钟，内存 Map，一次性
   - 会话：access(15m) + refresh(7d) 双令牌，JWT HS256，refresh 落库可吊销
   - 登录锁定：失败 ≥5 次锁 15 分钟，≥10 次锁 24 小时
   - 限流：注册/发码/登录/找回 分 key 计数
   ============================================================ */
'use strict';
const crypto = require('node:crypto');

const MAX_FAIL_WINDOW = 24 * 3600 * 1000;

module.exports = function setup(ctx) {
  const { db, now, clean, int, audit, sendMail, setting, setSetting, DEV_SHOW_CODE, okJson, readBody } = ctx;
  const eventLog = ctx.eventLog || (() => {});

  /* ---------------- 表 ---------------- */
  db.exec(`
  CREATE TABLE IF NOT EXISTS verification(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    k TEXT NOT NULL, scene TEXT NOT NULL, code_hash TEXT NOT NULL,
    ip TEXT, exp INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
    used INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS login_attempt(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid INTEGER, account TEXT, ip TEXT, ok INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS rate_limit(
    k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, exp INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS auth_session(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid INTEGER NOT NULL, rh TEXT NOT NULL, ip TEXT, ua TEXT,
    created INTEGER NOT NULL DEFAULT 0, exp INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_attempt_uid ON login_attempt(uid, ts);
  CREATE INDEX IF NOT EXISTS idx_sess_uid ON auth_session(uid, revoked);
  `);
  for (const sql of [
    "ALTER TABLE users ADD COLUMN email TEXT",
    "ALTER TABLE users ADD COLUMN email_norm TEXT",
    "ALTER TABLE users ADD COLUMN phone TEXT",
    "ALTER TABLE users ADD COLUMN status INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'",
    "ALTER TABLE users ADD COLUMN last_login INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE users ADD COLUMN vip_expire INTEGER NOT NULL DEFAULT 0"
  ]) { try { db.exec(sql); } catch (e) {} }

  /* ---------------- 基础工具 ---------------- */
  const H = 'sha256';
  const sha = (s) => crypto.createHash(H).update(String(s)).digest('hex');
  const rand = (n) => crypto.randomBytes(n).toString('hex');
  const scryptHex = (pwd, salt) =>
    crypto.scryptSync(String(pwd), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  function hashPwd(pwd) {
    const salt = rand(8);
    return salt + ':' + scryptHex(pwd, salt);
  }
  function checkPwd(pwd, stored) {
    const [salt, h] = String(stored || '').split(':');
    if (!salt || !h) return false;
    const a = Buffer.from(h, 'hex');
    const b = Buffer.from(scryptHex(pwd, salt), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /* ---------------- JWT HS256 ---------------- */
  const secret = () => {
    let s = setting('jwt_secret', '');
    if (!s) { s = rand(32); setSetting('jwt_secret', s); }
    return s;
  };
  const b64u = (buf) => Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  function sign(payload) {
    const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64u(JSON.stringify(payload));
    const sig = b64u(crypto.createHmac('sha256', secret()).update(head + '.' + body).digest());
    return head + '.' + body + '.' + sig;
  }
  function verify(tok) {
    const parts = String(tok || '').split('.');
    if (parts.length !== 3) return null;
    const mac = b64u(crypto.createHmac('sha256', secret()).update(parts[0] + '.' + parts[1]).digest());
    const a = Buffer.from(mac), b = Buffer.from(parts[2]);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    let p;
    try { p = JSON.parse(unb64u(parts[1]).toString('utf8')); } catch (e) { return null; }
    if (!p || !p.exp || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  }

  /* ---------------- 限流 ---------------- */
  function consume(key, max, winSec) {
    const t = now();
    const row = db.prepare('SELECT n, exp FROM rate_limit WHERE k = ?').get(key);
    if (!row || row.exp < t) {
      db.prepare('INSERT INTO rate_limit(k,n,exp) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET n = 1, exp = excluded.exp')
        .run(key, 1, t + winSec * 1000);
      return true;
    }
    if (row.n >= max) return false;
    db.prepare('UPDATE rate_limit SET n = n + 1 WHERE k = ?').run(key);
    return true;
  }

  /* ---------------- 图形验证码 ---------------- */
  const captchas = new Map();      // id -> {code, exp}
  const tickets = new Map();       // 发码成功后的一次性票根：tk -> {email, scene, exp}
  const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXY3456789';
  function newCaptcha() {
    const t = now();
    for (const [k, v] of captchas) if (v.exp < t) captchas.delete(k);
    let code = '';
    for (let i = 0; i < 4; i++) code += CHARS[crypto.randomInt(CHARS.length)];
    const id = rand(12);
    captchas.set(id, { code, exp: t + 300 * 1000 });
    if (captchas.size > 20000) captchas.clear();
    return { id, code };
  }
  const svgEsc = (s) => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function captchaSvg(code) {
    let g = '';
    for (let i = 0; i < 4; i++) {
      const x = 16 + i * 26, y = 30 + crypto.randomInt(6);
      const rot = crypto.randomInt(-22, 23);
      g += `<text x="${x}" y="${y}" font-size="27" font-family="Menlo,monospace" font-weight="700" fill="#e8eef6" transform="rotate(${rot} ${x} ${y})">${svgEsc(code[i])}</text>`;
    }
    for (let i = 0; i < 4; i++) {
      g += `<path d="M${crypto.randomInt(0, 120)} ${crypto.randomInt(0, 44)} Q ${crypto.randomInt(0, 120)} ${crypto.randomInt(0, 44)} ${crypto.randomInt(0, 120)} ${crypto.randomInt(0, 44)}" stroke="rgba(255,209,102,.45)" fill="none" stroke-width="1.4"/>`;
    }
    return 'data:image/svg+xml;base64,' + Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="44" viewBox="0 0 120 44"><rect width="120" height="44" rx="8" fill="#141a20" stroke="#5d6875"/>${g}</svg>`
    ).toString('base64');
  }
  function useTicket(tk, email, scene) {
    const t = tickets.get(String(tk || ''));
    if (!t || t.exp < now() || t.email !== email || t.scene !== scene) return false;
    tickets.delete(String(tk));
    return true;
  }
  function checkCaptcha(id, code) {
    const rec = captchas.get(String(id || ''));
    if (!rec) return false;
    captchas.delete(String(id));                     // 先删再比，防重放
    return rec.exp >= now() && rec.code.toLowerCase() === String(code || '').trim().toLowerCase();
  }

  /* ---------------- 密码规则 ---------------- */
  const WEAK = new Set(['12345678', '123456789', 'password', 'password1', 'qwertyui', 'abc12345',
    '11111111', '88888888', 'a1234567', 'admin123', 'iloveyou']);
  function pwdError(pwd) {
    const s = String(pwd || '');
    if (s.length < 8) return '密码至少 8 位';
    if (s.length > 64) return '密码最多 64 位';
    if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) return '密码要同时包含字母和数字';
    if (/^(.)\1+$/.test(s)) return '密码不能是同一个字符重复';
    if (WEAK.has(s.toLowerCase())) return '这个密码太常见，换一个';
    return '';
  }

  /* ---------------- 用户 ---------------- */
  const NAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_-]{2,12}$/;
  const EMAIL_RE = /^[^\s@]{1,32}@[^\s@]{1,32}\.[A-Za-z]{2,8}$/;
  const userById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  const userByAccount = (acc) => {
    const a = String(acc || '').trim();
    if (!a) return null;
    return db.prepare('SELECT * FROM users WHERE email_norm = ? OR name = ? LIMIT 1')
      .get(a.toLowerCase(), a) || null;
  };
  const profileOf = (u) => { try { return JSON.parse(u.profile || '{}'); } catch (e) { return {}; } };
  const pubUser = (u) => ({
    id: u.id, name: u.name, email: u.email || '', status: u.status | 0,
    role: u.role || 'user', mustChange: !!u.must_change,
    created: u.created, lastLogin: u.last_login || 0, profile: profileOf(u)
  });

  function tokenFrom(req) {
    const h = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (h) return h;
    const c = req.headers.cookie || '';
    const m = c.match(/(?:^|;\s*)fr_at=([^;]+)/);
    if (m) return decodeURIComponent(m[1]);
    try { return new URL(req.url, 'http://x').searchParams.get('token') || ''; } catch (e) { return ''; }
  }
  function userByToken(req) {
    const p = verify(tokenFrom(req));
    if (!p || p.typ !== 'access') return null;
    const u = userById(p.uid);
    if (!u || !(u.status | 0)) return null;
    return u;
  }

  /* ---------------- 会话签发 ---------------- */
  function setCookie(res, name, val, path, maxAge) {
    const parts = [`${name}=${val}`, `Path=${path}`, 'HttpOnly', 'SameSite=Strict',
      `Max-Age=${maxAge}`];
    const prev = res.getHeader('Set-Cookie');
    const arr = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
    arr.push(parts.join('; '));
    res.setHeader('Set-Cookie', arr);
  }
  function clearCookie(res, name, path) {
    setCookie(res, name, '', path, 0);
  }
  function issueSession(res, u, req) {
    const t = now();
    const at = sign({ uid: u.id, typ: 'access', iat: Math.floor(t / 1000), exp: Math.floor(t / 1000) + 900 });
    const rh = rand(24);
    const exp = t + 7 * 24 * 3600 * 1000;
    db.prepare('INSERT INTO auth_session(uid,rh,ip,ua,created,exp,revoked) VALUES(?,?,?,?,?,?,0)')
      .run(u.id, sha(rh), String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 60),
        String(req.headers['user-agent'] || '').slice(0, 120), t, exp);
    const rt = sign({ uid: u.id, typ: 'refresh', jti: rh, iat: Math.floor(t / 1000), exp: Math.floor(exp / 1000) });
    setCookie(res, 'fr_at', at, '/', 900);
    setCookie(res, 'fr_rt', rt, '/api/auth', 7 * 24 * 3600);
    db.prepare('DELETE FROM auth_session WHERE exp < ? OR revoked = 1').run(now() - 86400000);
    return { token: at, accessToken: at, refreshToken: rt, expiresIn: 900 };
  }
  function refreshSession(res, req, bodyToken) {
    let rt = String(bodyToken || '');
    const c = req.headers.cookie || '';
    const m = c.match(/(?:^|;\s*)fr_rt=([^;]+)/);
    if (!rt && m) rt = decodeURIComponent(m[1]);
    const p = verify(rt);
    if (!p || p.typ !== 'refresh') return { error: '登录状态已过期，请重新登录', code: 401 };
    const s = db.prepare('SELECT * FROM auth_session WHERE rh = ? AND revoked = 0').get(sha(p.jti));
    if (!s || s.exp < now()) return { error: '登录状态已过期，请重新登录', code: 401 };
    const u = userById(p.uid);
    if (!u || !(u.status | 0)) return { error: '账号不可用', code: 403 };
    db.prepare('UPDATE auth_session SET revoked = 1 WHERE id = ?').run(s.id);   // 轮换
    return issueSession(res, u, req);
  }

  /* ---------------- 邮箱验证码 ---------------- */
  const SCENE_TEXT = {
    register: ['注册验证码', '注册'],
    reset: ['找回密码验证码', '找回密码']
  };
  function issueEmailCode(email, scene, ip) {
    const code = String(crypto.randomInt(100000, 1000000));
    const t = now();
    db.prepare('UPDATE verification SET used = 1 WHERE k = ? AND scene = ? AND used = 0').run(email, scene);
    db.prepare('INSERT INTO verification(k,scene,code_hash,ip,exp,tries,used,created) VALUES(?,?,?,?,?,0,0,?)')
      .run(email, scene, sha(code + secret()), String(ip || ''), t + 300 * 1000, t);
    return code;
  }
  function verifyEmailCode(email, scene, code) {
    const row = db.prepare('SELECT * FROM verification WHERE k = ? AND scene = ? AND used = 0 ORDER BY id DESC LIMIT 1')
      .get(email, scene);
    if (!row) return { error: '验证码已过期，请重新获取' };
    if (row.exp < now()) { db.prepare('UPDATE verification SET used = 1 WHERE id = ?').run(row.id); return { error: '验证码已过期，请重新获取' }; }
    if (row.tries >= 5) { db.prepare('UPDATE verification SET used = 1 WHERE id = ?').run(row.id); return { error: '验证码错误次数过多，请重新获取' }; }
    const a = Buffer.from(sha(String(code || '').trim() + secret()), 'hex');
    const b = Buffer.from(row.code_hash, 'hex');
    const same = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!same) {
      const tries = row.tries + 1;
      db.prepare('UPDATE verification SET tries = ?, used = ? WHERE id = ?').run(tries, tries >= 5 ? 1 : 0, row.id);
      return { error: tries >= 5 ? '验证码错误次数过多，请重新获取' : '验证码不正确' };
    }
    db.prepare('UPDATE verification SET used = 1 WHERE id = ?').run(row.id);   // 用后即焚
    return { ok: true };
  }

  /* ---------------- 锁定 ---------------- */
  function assertNotLocked(u) {
    const t = now();
    const from = u.last_login ? u.last_login : t - MAX_FAIL_WINDOW;
    const fails = db.prepare('SELECT COUNT(*) AS c FROM login_attempt WHERE uid = ? AND ok = 0 AND ts > ?').get(u.id, from).c;
    if (fails < 5) return null;
    const lockMs = fails >= 10 ? 24 * 3600 * 1000 : 15 * 60 * 1000;
    const last = db.prepare('SELECT MAX(ts) AS t FROM login_attempt WHERE uid = ? AND ok = 0').get(u.id).t || t;
    const until = last + lockMs;
    if (until <= t) return null;
    const min = Math.ceil((until - t) / 60000);
    return `失败次数过多，账号已锁定，${min} 分钟后再试`;
  }
  const rec = (uid, account, ip, ok) => db.prepare('INSERT INTO login_attempt(uid,account,ip,ok,ts) VALUES(?,?,?,?,?)')
    .run(uid || null, String(account || '').slice(0, 64), String(ip || '').slice(0, 60), ok ? 1 : 0, now());

  /* ---------------- 路由 ---------------- */
  const json = (res, obj, code) => okJson(res, obj, code || 200);
  const fail = (res, error, code) => json(res, { ok: false, error }, code || 400);

  async function emailCode(req, res, ip, b, wantScene) {
    const scene = ['register', 'reset'].includes(String(wantScene)) ? String(wantScene) : 'register';
    const email = clean(b.email || '', 64).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return fail(res, '邮箱格式不对');
    if (!checkCaptcha(b.captchaId, b.captchaCode)) return fail(res, '图形验证码不正确或已过期');
    if (scene === 'register' && String(setting('feature_register', '1')) !== '1') return fail(res, '当前暂未开放注册', 403);
    if (!consume('ec:' + email, 1, 60)) return fail(res, '发得太频繁，请 1 分钟后再试', 429);
    if (!consume('ec:h:' + email, 5, 3600)) return fail(res, '这个邮箱一小时内发太多次了', 429);
    if (!consume('ec:ip:' + ip, 20, 3600)) return fail(res, '操作太频繁，稍后再试', 429);

    const user = db.prepare('SELECT * FROM users WHERE email_norm = ?').get(email) || null;
    if (scene === 'register' && user) return fail(res, '这个邮箱已经注册过了，直接登录就行', 409);
    if (scene === 'reset' && !user) {
      const at2 = email.lastIndexOf('@');
      const out = { ok: true, expiresIn: 300, delivered: false,
        to: at2 > 0 ? (email.slice(0, Math.min(3, at2)) + '***' + email.slice(at2)) : email, exists: false };
      if (DEV_SHOW_CODE) out.devCode = 'none';
      return json(res, out);
    }

    const code = issueEmailCode(email, scene, ip);
    const [title] = SCENE_TEXT[scene];
    let delivered = false;
    try {
      await sendMail(email, '坚守阵地 · ' + title,
        '【坚守阵地】' + title + '：' + code + '\n5 分钟内有效，错误 5 次作废。如非本人操作请忽略。');
      delivered = true;
      audit(ip, 'mail-code', true, scene + ':' + email);
    } catch (e) {
      audit(ip, 'mail-code', false, scene + ':' + e.message);
      console.log('[邮件未发出]', e.message, '验证码', code);
    }
    const tk = rand(16);
    tickets.set(tk, { email, scene, exp: now() + 300 * 1000 });
    if (tickets.size > 5000) tickets.clear();
    /* v1.0.64：把「发到哪个邮箱」回给前端（打码），页面直接显示，不用再猜 */
    const at = email.lastIndexOf('@');
    const toMasked = at > 0 ? (email.slice(0, Math.min(3, at)) + '***' + email.slice(at)) : email;
    const out = { ok: true, expiresIn: 300, delivered, ticket: tk, to: toMasked };
    if (!delivered || DEV_SHOW_CODE) out.code = code;
    return json(res, out);
  }

  async function handle(req, res, c) {
    const p = c.p, m = req.method, ip = c.ip;
    if (!p.startsWith('/api/auth/') && !p.startsWith('/api/admin/users')) return false;

    /* --- 图形码 --- */
    if (p === '/api/auth/captcha' && m === 'GET') {
      const { id, code } = newCaptcha();
      const out = { ok: true, id, svgDataUrl: captchaSvg(code) };
      if (DEV_SHOW_CODE) out.devCode = code;
      return json(res, out), true;
    }

    /* --- 发邮箱验证码 --- */
    if (p === '/api/auth/email-code' && m === 'POST') {
      const b = await readBody(req);
      return await emailCode(req, res, ip, b, String(b.scene)), true;
    }
    if (p === '/api/auth/password/request' && m === 'POST') {
      const b = await readBody(req);
      return await emailCode(req, res, ip, b, 'reset'), true;
    }
    /* --- 注册 --- */
    if (p === '/api/auth/register' && m === 'POST') {
      const b = await readBody(req);
      if (String(setting('feature_register', '1')) !== '1') return fail(res, '当前暂未开放注册', 403), true;
      const email0 = clean(b.email || '', 64).trim().toLowerCase();
      const tkOk = useTicket(b.ticket, email0, 'register');
      if (!tkOk && !checkCaptcha(b.captchaId, b.captchaCode)) return fail(res, '图形验证码不正确或已过期'), true;
      if (!consume('rg:ip:' + ip, 10, 3600)) return fail(res, '操作太频繁，稍后再试', 429), true;

      const email = clean(b.email || '', 64).trim().toLowerCase();
      const name = clean(b.name || '', 12).trim();
      const pwd = String(b.pwd || '');
      const code = clean(b.code || '', 8).trim();
      if (!EMAIL_RE.test(email)) return fail(res, '邮箱格式不对');
      if (!NAME_RE.test(name)) return fail(res, '名号 2–12 位，只能用中英文、数字、下划线、短横线');
      const pe = pwdError(pwd);
      if (pe) return fail(res, pe);
      if (db.prepare('SELECT 1 FROM users WHERE email_norm = ?').get(email)) return fail(res, '这个邮箱已经注册过了', 409);
      if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) return fail(res, '这个名号已经有人用了', 409);
      const v = verifyEmailCode(email, 'register', code);
      if (v.error) return fail(res, v.error);

      const r = db.prepare('INSERT INTO users(name,email,email_norm,pwd,profile,status,must_change,role,created,updated,last_login) VALUES(?,?,?,?,?,1,0,?,?,?,?)')
        .run(name, email, email, hashPwd(pwd), '{}', 'user', now(), now(), now());
      const u = userById(r.lastInsertRowid);
      audit(ip, 'user-register', true, name + '/' + email);
      eventLog(req, ip, 'register', email, u);
      const sess = issueSession(res, u, req);
      return json(res, Object.assign({ ok: true, user: pubUser(u) }, sess)), true;
    }

    /* --- 登录 --- */
    if (p === '/api/auth/login' && m === 'POST') {
      const b = await readBody(req);
      if (!consume('lg:ip:' + ip, 10, 60)) return fail(res, '操作太频繁，请稍后再试', 429), true;
      if (!checkCaptcha(b.captchaId, b.captchaCode)) return fail(res, '图形验证码不正确或已过期'), true;
      const acc = clean(b.account || b.email || b.name || '', 64).trim();
      const pwd = String(b.pwd || '');
      const u = userByAccount(acc);
      if (!u) { rec(null, acc, ip, 0); eventLog(req, ip, 'login-fail', '账号不存在：' + acc); return fail(res, '账号或密码不正确', 401), true; }
      const locked = assertNotLocked(u);
      if (locked) { rec(u.id, acc, ip, 0); return fail(res, locked, 423), true; }
      if (!checkPwd(pwd, u.pwd)) {
        rec(u.id, acc, ip, 0);
        eventLog(req, ip, 'login-fail', '密码不对：' + acc, u);
        const fails = db.prepare('SELECT COUNT(*) AS c FROM login_attempt WHERE uid = ? AND ok = 0 AND ts > ?')
          .get(u.id, u.last_login || now() - MAX_FAIL_WINDOW).c;
        const left = 5 - fails;
        return fail(res, '账号或密码不正确' + (fails >= 3 && left > 0 ? '（再错 ' + left + ' 次将锁定）' : ''), 401), true;
      }
      if (!(u.status | 0)) { rec(u.id, acc, ip, 0); return fail(res, '账号已被禁用，请联系管理员', 403), true; }
      rec(u.id, acc, ip, 1);
      db.prepare('UPDATE users SET last_login = ?, updated = ? WHERE id = ?').run(now(), now(), u.id);
      u.last_login = now();
      const sess = issueSession(res, u, req);
      audit(ip, 'user-login', true, u.name);
      eventLog(req, ip, 'login', '账号 ' + u.name, u);
      return json(res, Object.assign({ ok: true, user: pubUser(u) }, sess)), true;
    }

    /* --- 续期 / 退出 --- */
    if (p === '/api/auth/refresh' && m === 'POST') {
      let b = {};
      try { b = await readBody(req); } catch (e) {}
      const r = refreshSession(res, req, b && b.refresh);
      if (r.error) return fail(res, r.error, r.code), true;
      const u = userById(verify(r.token).uid);
      return json(res, Object.assign({ ok: true, user: pubUser(u) }, r)), true;
    }
    if (p === '/api/auth/logout' && m === 'POST') {
      const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const p2 = verify(tok);
      if (p2) db.prepare('UPDATE auth_session SET revoked = 1 WHERE uid = ?').run(p2.uid);
      const ck = (req.headers.cookie || '').match(/(?:^|;\s*)fr_rt=([^;]+)/);
      if (ck) {
        const p3 = verify(decodeURIComponent(ck[1]));
        if (p3 && p3.jti) db.prepare('UPDATE auth_session SET revoked = 1 WHERE rh = ?').run(sha(p3.jti));
      }
      clearCookie(res, 'fr_at', '/');
      clearCookie(res, 'fr_rt', '/api/auth');
      eventLog(req, ip, 'logout', '');
      return json(res, { ok: true }), true;
    }

    /* --- 我的资料 --- */
    if (p === '/api/auth/me') {
      const u = userByToken(req);
      if (!u) return fail(res, '未登录', 401), true;
      return json(res, { ok: true, user: pubUser(u) }), true;
    }
    if (p === '/api/auth/profile' && m === 'POST') {
      const u = userByToken(req);
      if (!u) return fail(res, '未登录', 401), true;
      const b = await readBody(req);
      const pr = b.profile && typeof b.profile === 'object' ? b.profile : {};
      const out = {};
      for (const k of ['nick', 'gender', 'age', 'city', 'sign', 'avatar']) {
        if (pr[k] != null) out[k] = clean(String(pr[k]), k === 'sign' ? 60 : 24);
      }
      let oldPr = {};
      try { oldPr = JSON.parse(u.profile || '{}') || {}; } catch (e) {}
      const oldNick = String(oldPr.nick || u.name || '').trim();
      db.prepare('UPDATE users SET profile = ?, updated = ? WHERE id = ?').run(JSON.stringify(out), now(), u.id);
      let renamed = null;
      const newNick = String(out.nick || '').trim();
      if (newNick) {
        // 旧名字可能有两个来源：改之前的昵称、登录名（没设昵称时用的就是登录名）
        const oldNames = Array.from(new Set([oldNick, String(u.name || '').trim()]))
          .filter(n => n && n !== newNick);
        const better = (a, b2) => (a.score > b2.score) || (a.score === b2.score && a.wave > b2.wave) ||
          (a.score === b2.score && a.wave === b2.wave && a.win > b2.win);
        for (const name of oldNames) {
          try {
            const oldRow = db.prepare('SELECT * FROM hall WHERE name = ?').get(name);
            if (!oldRow) continue;
            const clash = db.prepare('SELECT * FROM hall WHERE name = ?').get(newNick);
            if (!clash) db.prepare('UPDATE hall SET name = ?, updated = ? WHERE id = ?').run(newNick, now(), oldRow.id);
            else {
              if (better(oldRow, clash)) {
                db.prepare(`UPDATE hall SET score=?,ms=?,lives=?,money=?,wave=?,map=?,diff=?,mode=?,mut=?,win=?,relay=?,kills=?,leaks=?,shot=?,saved=?,date=?,updated=? WHERE id=?`)
                  .run(oldRow.score, oldRow.ms, oldRow.lives, oldRow.money, oldRow.wave, oldRow.map, oldRow.diff, oldRow.mode, oldRow.mut,
                    oldRow.win, oldRow.relay, oldRow.kills, oldRow.leaks, oldRow.shot, oldRow.saved, oldRow.date, now(), clash.id);
              }
              db.prepare('DELETE FROM hall WHERE id = ?').run(oldRow.id);
            }
            renamed = renamed || { from: name, to: newNick };
          } catch (e) { audit(ip, 'nick-sync', false, String(e && e.message)); }
        }
        try { db.prepare('UPDATE saves SET owner = ? WHERE uid = ?').run(newNick, u.id); } catch (e) {}
      }
      return json(res, { ok: true, profile: out, renamed }), true;
    }

    /* --- 自助改密 --- */
    if (p === '/api/auth/change-password' && m === 'POST') {
      const u = userByToken(req);
      if (!u) return fail(res, '未登录', 401), true;
      const b = await readBody(req);
      const cur = String(b.current || b.old || '');
      const next = String(b.pwd || b.next || '');
      if (!checkPwd(cur, u.pwd)) return fail(res, '当前密码不正确'), true;
      if (cur === next) return fail(res, '新密码不能和旧密码一样'), true;
      const pe = pwdError(next);
      if (pe) return fail(res, pe), true;
      db.prepare('UPDATE users SET pwd = ?, must_change = 0, updated = ? WHERE id = ?').run(hashPwd(next), now(), u.id);
      db.prepare('UPDATE auth_session SET revoked = 1 WHERE uid = ?').run(u.id);   // 其他设备下线
      audit(ip, 'user-change-pwd', true, u.name);
      eventLog(req, ip, 'change-pwd', '账号 ' + u.name, u);
      const sess = issueSession(res, userById(u.id), req);
      return json(res, Object.assign({ ok: true, user: pubUser(userById(u.id)) }, sess)), true;
    }

    /* --- 找回密码 --- */
    if (p === '/api/auth/password/reset' && m === 'POST') {
      const b = await readBody(req);
      const email = clean(b.email || '', 64).trim().toLowerCase();
      const code = clean(b.code || '', 8).trim();
      const pwd = String(b.pwd || '');
      if (!EMAIL_RE.test(email)) return fail(res, '邮箱格式不对'), true;
      const pe = pwdError(pwd);
      if (pe) return fail(res, pe), true;
      const u = db.prepare('SELECT * FROM users WHERE email_norm = ?').get(email);
      const v = verifyEmailCode(email, 'reset', code);
      if (v.error) return fail(res, v.error), true;
      if (!u) return fail(res, '验证码不正确'), true;      // 不暴露邮箱是否存在
      db.prepare('UPDATE users SET pwd = ?, must_change = 0, updated = ? WHERE id = ?').run(hashPwd(pwd), now(), u.id);
      db.prepare('UPDATE auth_session SET revoked = 1 WHERE uid = ?').run(u.id);
      audit(ip, 'user-reset-pwd', true, u.name);
      eventLog(req, ip, 'reset-pwd', '账号 ' + u.name + ' 用邮箱重置', u);
      const sess = issueSession(res, u, req);
      return json(res, Object.assign({ ok: true, user: pubUser(u) }, sess)), true;
    }

    /* --- 后台：账号管理 --- */
    if (p.startsWith('/api/admin/users')) {
      if (!c.adminAuth(req)) return fail(res, '管理员登录已过期', 401), true;
      const id = p.split('/')[4] ? +p.split('/')[4] : 0;
      const sub = p.split('/')[5] || '';

      if (p === '/api/admin/users' && m === 'GET') {
        const kw = clean(c.url.searchParams.get('kw') || '', 32).trim();
        const st = c.url.searchParams.get('status');
        let sql = 'SELECT * FROM users';
        const args = [], where = [];
        if (kw) { where.push('(name LIKE ? OR email LIKE ?)'); args.push('%' + kw + '%', '%' + kw + '%'); }
        if (st === '0' || st === '1') { where.push('status = ?'); args.push(+st); }
        if (where.length) sql += ' WHERE ' + where.join(' AND ');
        sql += ' ORDER BY id DESC LIMIT 200';
        const rows = db.prepare(sql).all(...args).map(u => {
          const fails = db.prepare('SELECT COUNT(*) AS c FROM login_attempt WHERE uid = ? AND ok = 0 AND ts > ?')
            .get(u.id, now() - 24 * 3600 * 1000).c;
          return {
            id: u.id, name: u.name, email: u.email || '', status: u.status | 0,
            role: u.role || 'user', mustChange: !!u.must_change,
            created: u.created, lastLogin: u.last_login || 0, fails24: fails
          };
        });
        return json(res, { ok: true, rows }), true;
      }

      if (p === '/api/admin/users' && m === 'POST') {
        const b = await readBody(req);
        const email = clean(b.email || '', 64).trim().toLowerCase();
        const name = clean(b.name || '', 12).trim();
        const pwd = String(b.pwd || '');
        if (!EMAIL_RE.test(email)) return fail(res, '邮箱格式不对');
        if (!NAME_RE.test(name)) return fail(res, '名号 2–12 位，只能用中英文、数字、下划线、短横线');
        if (pwd.length < 8) return fail(res, '初始密码至少 8 位');
        if (db.prepare('SELECT 1 FROM users WHERE email_norm = ?').get(email)) return fail(res, '这个邮箱已经注册过了', 409);
        if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) return fail(res, '这个名号已经有人用了', 409);
        const r = db.prepare('INSERT INTO users(name,email,email_norm,pwd,profile,status,must_change,role,created,updated) VALUES(?,?,?,?,?,1,0,?,?,?)')
          .run(name, email, email, hashPwd(pwd), '{}', b.role === 'admin' ? 'admin' : 'user', now(), now());
        audit(ip, 'admin:user-create', true, name + '/' + email);
        return json(res, { ok: true, id: Number(r.lastInsertRowid) }), true;
      }

      if (id && sub === 'password' && m === 'POST') {
        const b = await readBody(req);
        const pwd = String(b.pwd || '');
        if (pwd.length < 8) return fail(res, '新密码至少 8 位');
        if (!userById(id)) return fail(res, '账号不存在', 404);
        db.prepare('UPDATE users SET pwd = ?, must_change = 0, updated = ? WHERE id = ?').run(hashPwd(pwd), now(), id);
        db.prepare('UPDATE auth_session SET revoked = 1 WHERE uid = ?').run(id);
        db.prepare('DELETE FROM login_attempt WHERE uid = ?').run(id);           // 重置同时解锁
        audit(ip, 'admin:user-reset-password', true, 'uid=' + id);
        return json(res, { ok: true }), true;
      }

      if (id && m === 'PATCH') {
        const b = await readBody(req);
        const u = userById(id);
        if (!u) return fail(res, '账号不存在', 404);
        const before = { status: u.status | 0, role: u.role || 'user' };
        const sets = [], args = [];
        if (b.status != null) { sets.push('status = ?'); args.push(b.status ? 1 : 0); }
        if (b.role != null) { sets.push('role = ?'); args.push(b.role === 'admin' ? 'admin' : 'user'); }
        if (b.unlock) { db.prepare('DELETE FROM login_attempt WHERE uid = ?').run(id); }
        if (!sets.length) return fail(res, '没有要修改的字段');
        args.push(now(), id);
        db.prepare('UPDATE users SET ' + sets.join(', ') + ', updated = ? WHERE id = ?').run(...args);
        if (b.status === 0 || b.status === false) db.prepare('UPDATE auth_session SET revoked = 1 WHERE uid = ?').run(id);
        audit(ip, 'admin:user-update', true, 'uid=' + id + ' ' + JSON.stringify(before) + '->' + JSON.stringify({ status: b.status, role: b.role }));
        return json(res, { ok: true }), true;
      }
      return fail(res, '接口不存在', 404), true;
    }

    return false;
  }

  /* must_change 白名单判断（供 server.js 复用） */
  const CAN_USE_INITIAL = ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout',
    '/api/auth/refresh', '/api/auth/profile'];
  function gateMustChange(u, p) {
    return !!(u && u.must_change) && !CAN_USE_INITIAL.includes(p);
  }

  return { handle, userByToken, pubUser, hashPwd, checkPwd, gateMustChange, pwdError };
};