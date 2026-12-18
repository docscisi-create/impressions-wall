// سجل الانطباعات - First Line of Code
// Express + Socket.io — الانطباعات تظهر مباشرة على شاشة العرض
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'admin123';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'entries.json');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const CONFIG = {
  title: process.env.EVENT_TITLE || 'أول سطر برمجي في رحلتنا',
  subtitle: process.env.EVENT_SUBTITLE || 'سجل انطباعات طلبة المرحلة الأولى — قسم علوم الحاسوب',
  batch: process.env.BATCH_NAME || 'دفعة 2026 – 2030',
};

if (ADMIN_KEY === 'admin123') {
  console.warn('⚠️  ADMIN_KEY غير مضبوط — استخدمي متغير بيئة ADMIN_KEY قبل الحفل.');
}

// ---------- التخزين (ملف JSON بسيط) ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { settings: { moderation: process.env.MODERATION === 'on' }, entries: [], seq: 0 };
try {
  if (fs.existsSync(DATA_FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
} catch (e) {
  console.error('تعذرت قراءة ملف البيانات، سيبدأ سجل جديد:', e.message);
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  }, 200);
}

// ما يُرسل للشاشة (من دون الرسائل الخاصة لكبسولة الزمن)
function publicView(e) {
  return {
    id: e.id, num: e.num, name: e.name, mood: e.mood,
    q1: e.q1, q2: e.q2, q3: e.q3Private ? '' : e.q3, note: e.note,
    createdAt: e.createdAt,
  };
}
const approved = () => db.entries.filter((e) => e.status === 'approved');

// ---------- التطبيق ----------
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '20kb' }));
const server = http.createServer(app);
const io = new Server(server);

function isAdmin(key) {
  if (typeof key !== 'string') return false;
  const a = Buffer.from(key), b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function requireAdmin(req, res, next) {
  if (isAdmin(req.get('x-admin-key') || req.query.key)) return next();
  res.status(401).json({ error: 'مفتاح الإدارة غير صحيح' });
}
function baseUrl(req) {
  return PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
}

// حد بسيط للإرسال (الطلبة غالباً على نفس شبكة الجامعة، لذلك الحد واسع)
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now(), ip = req.ip;
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  if (list.length >= 40) return res.status(429).json({ error: 'محاولات كثيرة، انتظر دقيقة' });
  list.push(now); hits.set(ip, list); next();
}

const clean = (v, max) => String(v ?? '').replace(/\s+\n/g, '\n').trim().slice(0, max);
const MOODS = ['🤩', '😄', '😅', '🤯', '🥹', '💻', '🚀', '☕'];

// ---------- الصفحات ----------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/screen', (_, res) => res.sendFile(path.join(__dirname, 'public', 'screen.html')));
app.get('/admin', (_, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// ---------- API عامة ----------
app.get('/api/config', (req, res) => res.json({ ...CONFIG, formUrl: baseUrl(req) + '/' }));

app.get('/qr.svg', async (req, res) => {
  const svg = await QRCode.toString(baseUrl(req) + '/', {
    type: 'svg', margin: 1, errorCorrectionLevel: 'M',
    color: { dark: '#0b1020', light: '#ffffff' },
  });
  res.type('image/svg+xml').send(svg);
});

app.get('/api/entries', (_, res) => res.json(approved().map(publicView)));

app.post('/api/entries', rateLimit, (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // فخ للبوتات
  const entry = {
    id: crypto.randomUUID(),
    num: ++db.seq,
    name: clean(b.name, 40) || 'طالب/ة من الدفعة',
    mood: MOODS.includes(b.mood) ? b.mood : '💻',
    q1: clean(b.q1, 300),
    q2: clean(b.q2, 300),
    q3: clean(b.q3, 300),
    q3Private: !!b.q3Private,
    note: clean(b.note, 200),
    createdAt: new Date().toISOString(),
    status: db.settings.moderation ? 'pending' : 'approved',
  };
  if (!entry.q1 && !entry.q2 && !entry.q3 && !entry.note) {
    db.seq--; return res.status(400).json({ error: 'اكتب إجابة واحدة على الأقل' });
  }
  db.entries.push(entry); save();
  if (entry.status === 'approved') io.to('public').emit('entry:add', publicView(entry));
  io.to('admin').emit('admin:upsert', entry);
  res.json({ ok: true, num: entry.num, pending: entry.status === 'pending' });
});

// ---------- API الإدارة ----------
app.get('/api/admin/state', requireAdmin, (_, res) => res.json({ settings: db.settings, entries: db.entries }));

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  db.settings.moderation = !!req.body.moderation; save();
  io.to('admin').emit('admin:settings', db.settings);
  res.json(db.settings);
});

app.post('/api/admin/entries/:id/status', requireAdmin, (req, res) => {
  const e = db.entries.find((x) => x.id === req.params.id);
  const status = req.body.status;
  if (!e || !['approved', 'hidden', 'pending'].includes(status)) return res.status(400).json({ error: 'طلب غير صالح' });
  const was = e.status; e.status = status; save();
  if (was !== 'approved' && status === 'approved') io.to('public').emit('entry:add', publicView(e));
  if (was === 'approved' && status !== 'approved') io.to('public').emit('entry:remove', e.id);
  io.to('admin').emit('admin:upsert', e);
  res.json(e);
});

app.delete('/api/admin/entries/:id', requireAdmin, (req, res) => {
  const i = db.entries.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'غير موجود' });
  const [e] = db.entries.splice(i, 1); save();
  io.to('public').emit('entry:remove', e.id);
  io.to('admin').emit('admin:delete', e.id);
  res.json({ ok: true });
});

app.post('/api/admin/entries/:id/spotlight', requireAdmin, (req, res) => {
  const e = db.entries.find((x) => x.id === req.params.id && x.status === 'approved');
  if (!e) return res.status(400).json({ error: 'يجب أن يكون الانطباع معروضاً أولاً' });
  io.to('public').emit('entry:spotlight', publicView(e));
  res.json({ ok: true });
});

app.get('/api/admin/export.json', requireAdmin, (_, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="impressions.json"');
  res.json(db.entries);
});

app.get('/api/admin/export.csv', requireAdmin, (_, res) => {
  const cols = ['num', 'name', 'mood', 'q1', 'q2', 'q3', 'q3Private', 'note', 'status', 'createdAt'];
  const head = ['الرقم', 'الاسم', 'المزاج', 'لحظة القبول', 'بعد شهر', 'رسالة للتخرج', 'رسالة خاصة', 'كلمة حرة', 'الحالة', 'الوقت'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [head.map(esc).join(','), ...db.entries.map((e) => cols.map((c) => esc(e[c])).join(','))];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="impressions.csv"');
  res.send('\uFEFF' + rows.join('\r\n')); // BOM ليفتح بالعربي في Excel
});

// ---------- Socket.io ----------
io.on('connection', (socket) => {
  socket.join('public');
  if (isAdmin(socket.handshake.auth?.key)) socket.join('admin');
  io.to('public').emit('viewers', io.of('/').sockets.size);
  socket.on('disconnect', () => io.to('public').emit('viewers', io.of('/').sockets.size));
});

server.listen(PORT, () => console.log(`✅ يعمل على المنفذ ${PORT}`));
