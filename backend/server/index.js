import http from 'node:http';
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { MongoClient, ObjectId } from 'mongodb';

const scrypt = promisify(scryptCallback);
const port = Number(process.env.API_PORT || 3000);
const mongoUrl = process.env.MONGO_URL || 'mongodb://127.0.0.1:27017';
const dbName = process.env.MONGO_DB || 'marketday';
const client = new MongoClient(mongoUrl);
await client.connect();
const db = client.db(dbName);
const stateCollection = db.collection('store_state');
const users = db.collection('users');
const sessions = db.collection('sessions');
await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const emptyState = { products: [], sales: [], production: [], counters: [], salespersons: [] };

function send(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(payload));
}
async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error('Request too large');
  }
  return JSON.parse(body || '{}');
}
function cookieValue(req, key) {
  const entry = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${key}=`));
  return entry ? decodeURIComponent(entry.slice(key.length + 1)) : '';
}
const tokenHash = token => createHash('sha256').update(token).digest('hex');
async function currentUser(req) {
  const token = cookieValue(req, 'marketday_session');
  if (!token) return null;
  const session = await sessions.findOne({ _id: tokenHash(token), expiresAt: { $gt: new Date() } });
  return session ? users.findOne({ _id: session.userId }, { projection: { passwordHash: 0, passwordSalt: 0 } }) : null;
}
async function createSession(user, res, req) {
  const token = randomBytes(32).toString('base64url');
  await sessions.insertOne({ _id: tokenHash(token), userId: user._id, expiresAt: new Date(Date.now() + 7 * 86400000) });
  const secure = process.env.COOKIE_SECURE === 'true' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': `marketday_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${secure}` });
}
const publicUser = user => ({ id: String(user._id), username: user.username, name: user.name, role: user.role, salespersonId: user.salespersonId || null });
async function passwordFields(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return { passwordSalt: salt, passwordHash: Buffer.from(key).toString('hex') };
}
async function passwordMatches(password, user) {
  const candidate = Buffer.from(await scrypt(password, user.passwordSalt, 64));
  const saved = Buffer.from(user.passwordHash, 'hex');
  return candidate.length === saved.length && timingSafeEqual(candidate, saved);
}
function cleanState(record) {
  if (!record) return structuredClone(emptyState);
  const { _id, updatedAt, ...state } = record;
  return { ...structuredClone(emptyState), ...state };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      await db.command({ ping: 1 });
      return send(res, 200, { status: 'ok', database: dbName });
    }
    if (req.method === 'GET' && url.pathname === '/api/auth/status') {
      const setupRequired = await users.countDocuments({ role: 'admin' }) === 0;
      return send(res, 200, { setupRequired });
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/setup') {
      if (await users.countDocuments({ role: 'admin' })) return send(res, 409, { error: 'Administrator is already set up' });
      const body = await readBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      const password = String(body.password || '');
      if (!username || !name || password.length < 10) return send(res, 400, { error: 'Enter a name, username, and password of at least 10 characters' });
      const user = { username, name, role: 'admin', createdAt: new Date(), ...await passwordFields(password) };
      await users.insertOne(user);
      return createSession(user, res, req);
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      const body = await readBody(req);
      const user = await users.findOne({ username: String(body.username || '').trim().toLowerCase() });
      if (!user || !await passwordMatches(String(body.password || ''), user)) return send(res, 401, { error: 'Incorrect username or password' });
      return createSession(user, res, req);
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      const token = cookieValue(req, 'marketday_session');
      if (token) await sessions.deleteOne({ _id: tokenHash(token) });
      return send(res, 200, { loggedOut: true }, { 'Set-Cookie': 'marketday_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
    }

    const user = await currentUser(req);
    if (req.method === 'GET' && url.pathname === '/api/auth/me') return user ? send(res, 200, { user: publicUser(user) }) : send(res, 401, { error: 'Login required' });

    if (url.pathname.startsWith('/api/users')) {
      if (!user || user.role !== 'admin') return send(res, 403, { error: 'Administrator access required' });
      if (req.method === 'GET' && url.pathname === '/api/users') {
        const list = await users.find({}, { projection: { passwordHash: 0, passwordSalt: 0 } }).sort({ createdAt: 1 }).toArray();
        return send(res, 200, list.map(publicUser));
      }
      if (req.method === 'POST' && url.pathname === '/api/users') {
        const body = await readBody(req);
        const username = String(body.username || '').trim().toLowerCase(), name = String(body.name || '').trim(), role = body.role;
        if (!username || !name || !['admin', 'staff'].includes(role) || String(body.password || '').length < 10) return send(res, 400, { error: 'Name, username, role, and a password of at least 10 characters are required' });
        if (await users.findOne({ username })) return send(res, 409, { error: 'That username is already in use' });
        const record = { username, name, role, createdAt: new Date(), ...await passwordFields(String(body.password)) };
        if (role === 'staff') record.salespersonId = new ObjectId().toString();
        await users.insertOne(record);
        if (role === 'staff') await stateCollection.updateOne({ _id: 'main' }, { $addToSet: { salespersons: { id: record.salespersonId, name } } }, { upsert: true });
        return send(res, 201, { user: publicUser(record) });
      }
      const match = url.pathname.match(/^\/api\/users\/([a-f\d]{24})$/i);
      if (match && req.method === 'PATCH') {
        const target = await users.findOne({ _id: new ObjectId(match[1]) });
        if (!target) return send(res, 404, { error: 'Account not found' });
        const body = await readBody(req), updates = {};
        if (body.name !== undefined) updates.name = String(body.name).trim();
        if (body.role !== undefined && ['admin', 'staff'].includes(body.role)) updates.role = body.role;
        if (body.password) {
          if (String(body.password).length < 10) return send(res, 400, { error: 'Password must be at least 10 characters' });
          Object.assign(updates, await passwordFields(String(body.password)));
        }
        if (updates.role === 'staff' && target.role !== 'staff') updates.salespersonId = new ObjectId().toString();
        await users.updateOne({ _id: target._id }, { $set: updates });
        if (updates.name && target.role === 'staff') await stateCollection.updateOne({ _id: 'main', 'salespersons.id': target.salespersonId }, { $set: { 'salespersons.$.name': updates.name } });
        if (updates.role === 'staff' && target.role !== 'staff') await stateCollection.updateOne({ _id: 'main' }, { $addToSet: { salespersons: { id: updates.salespersonId, name: target.name } } }, { upsert: true });
        return send(res, 200, { saved: true });
      }
      if (match && req.method === 'DELETE') {
        const id = new ObjectId(match[1]);
        if (String(id) === String(user._id)) return send(res, 400, { error: 'You cannot delete your own account' });
        const target = await users.findOne({ _id: id });
        if (!target) return send(res, 404, { error: 'Account not found' });
        if (target.role === 'admin' && await users.countDocuments({ role: 'admin' }) <= 1) return send(res, 400, { error: 'Keep at least one administrator account' });
        await users.deleteOne({ _id: id });
        await sessions.deleteMany({ userId: id });
        if (target.salespersonId) await stateCollection.updateOne({ _id: 'main' }, { $pull: { salespersons: { id: target.salespersonId } } });
        return send(res, 200, { deleted: true });
      }
      return send(res, 404, { error: 'Not found' });
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      if (!user) return send(res, 401, { error: 'Login required' });
      const state = cleanState(await stateCollection.findOne({ _id: 'main' }));
      if (user.role === 'staff') {
        state.sales = state.sales.filter(s => s.salespersonId === user.salespersonId || s.salesperson === user.name);
        state.production = [];
        state.salespersons = state.salespersons.filter(s => s.id === user.salespersonId);
      }
      return send(res, 200, state);
    }

    if (req.method === 'PUT' && url.pathname === '/api/state') {
      if (!user) return send(res, 401, { error: 'Login required' });
      const incoming = await readBody(req);
      const existing = cleanState(await stateCollection.findOne({ _id: 'main' }));
      if (user.role === 'admin') {
        const state = {
          products: Array.isArray(incoming.products) ? incoming.products : [],
          sales: Array.isArray(incoming.sales) ? incoming.sales : [],
          production: Array.isArray(incoming.production) ? incoming.production : [],
          counters: Array.isArray(incoming.counters) ? incoming.counters : [],
          salespersons: Array.isArray(incoming.salespersons) ? incoming.salespersons : [],
          updatedAt: new Date(),
        };
        await stateCollection.replaceOne({ _id: 'main' }, { _id: 'main', ...state }, { upsert: true });
      } else {
        const nextProducts = existing.products.map(old => {
          const submitted = incoming.products?.find(p => p.id === old.id);
          return submitted ? { ...old, stock: Math.min(old.stock, Math.max(0, Number(submitted.stock) || 0)) } : old;
        });
        const submittedSales = Array.isArray(incoming.sales) ? incoming.sales : [];
        const validSales = submittedSales.filter(s => s.salespersonId === user.salespersonId && !existing.sales.some(old => old.id === s.id));
        const state = { ...existing, products: nextProducts, sales: [...validSales, ...existing.sales], updatedAt: new Date() };
        await stateCollection.replaceOne({ _id: 'main' }, { _id: 'main', ...state }, { upsert: true });
      }
      return send(res, 200, { saved: true });
    }

    send(res, 404, { error: 'Not found' });
  } catch (error) {
    console.error(error);
    send(res, error instanceof SyntaxError ? 400 : 500, { error: error.message === 'Request too large' ? error.message : 'Request could not be completed' });
  }
});

server.listen(port, '0.0.0.0', () => console.log(`Marketday API listening on ${port}`));

async function shutdown() {
  server.close();
  await client.close();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
