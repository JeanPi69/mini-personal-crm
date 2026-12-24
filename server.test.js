// API tests for server.js. Each run uses a copy of db.json in a temp folder, so the
// repo's data file is never modified. Run with: npm run test:server
const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// Public demo credentials, the same ones the login page offers.
const ADMIN = { email: 'admin@crm.com', password: 'admin123' };
const USER = { email: 'user@crm.com', password: 'user123' };
const ADMIN_ID = '1';
const USER_ID = 'Xlm3DIK';

let child;
let base;
let dir;
let adminToken;
let userToken;

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function call(method, url, { token, body, headers } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}

const login = (credentials) => call('POST', '/auth/login', { body: credentials });
const storedUsers = () => JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')).users;
const storedUser = (id) => storedUsers().find((u) => u.id === id);

async function createUser(overrides = {}) {
  const email = `u${Math.random().toString(36).slice(2)}@test.com`;
  const res = await call('POST', '/users', {
    token: adminToken,
    body: { name: 'Temp', email, password: 'secret1', role: 'user', avatar: 'T', ...overrides },
  });
  assert.equal(res.status, 201);
  return { ...res.json, email: overrides.email ?? email };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-server-test-'));
  fs.copyFileSync(path.join(__dirname, 'db.json'), path.join(dir, 'db.json'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}/api`;
  child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', JWT_SECRET: 'test' },
    stdio: 'ignore',
  });
  for (let i = 0; ; i++) {
    try {
      await fetch(base);
      break;
    } catch (error) {
      if (i > 100) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  adminToken = (await login(ADMIN)).json?.token;
  userToken = (await login(USER)).json?.token;
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('login', () => {
  it('accepts both demo users and never returns the password', async () => {
    for (const credentials of [ADMIN, USER]) {
      const res = await login(credentials);
      assert.equal(res.status, 200);
      assert.ok(res.json.token);
      assert.equal(res.json.user.email, credentials.email);
      assert.equal('password' in res.json.user, false);
    }
  });

  it('rejects a wrong password, a stored hash and missing or non-text fields', async () => {
    assert.equal((await login({ ...ADMIN, password: 'nope' })).status, 401);
    assert.equal(
      (await login({ ...ADMIN, password: storedUser(ADMIN_ID).password })).status,
      401
    );
    assert.equal((await login({ email: ADMIN.email })).status, 400);
    assert.equal((await login({ ...ADMIN, password: { a: 1 } })).status, 400);
  });
});

describe('demo users', () => {
  const attempts = [
    ['PATCH', '', { password: 'changed1' }],
    ['PUT', '', { name: 'X', email: 'x@test.com', password: 'changed1', role: 'user' }],
    ['PATCH', '', { name: 'X' }],
    ['DELETE', '', undefined],
  ];

  for (const id of [ADMIN_ID, USER_ID]) {
    for (const [method, , body] of attempts) {
      it(`refuses ${method} ${body ? Object.keys(body) : ''} on ${id}`, async () => {
        const original = storedUser(id);
        const res = await call(method, `/users/${id}`, { token: adminToken, body });
        assert.equal(res.status, 403);
        assert.deepEqual(storedUser(id), original);
      });
    }
  }

  it('cannot be reached through an encoded path or a method override', async () => {
    const original = storedUsers();
    const encodedId = `%58${USER_ID.slice(1)}`;
    const results = [
      await call('DELETE', `/%75sers/${USER_ID}`, { token: adminToken }),
      await call('DELETE', `/users/${encodedId}`, { token: adminToken }),
      await call('DELETE', `/%75sers/${USER_ID}`, { token: userToken }),
      await call('POST', `/users/${USER_ID}`, {
        token: adminToken,
        headers: { 'x-http-method-override': 'PATCH' },
        body: { password: 'changed1' },
      }),
    ];
    assert.deepEqual(results.map((r) => r.status), [403, 403, 403, 403]);
    assert.deepEqual(storedUsers(), original);
  });

  it('are the only protected ones: clients cannot set the flag', async () => {
    const created = await createUser({ isProtected: true });
    assert.equal('isProtected' in storedUser(created.id), false);
    await call('PATCH', `/users/${created.id}`, { token: adminToken, body: { isProtected: true } });
    assert.equal((await call('DELETE', `/users/${created.id}`, { token: adminToken })).status, 200);
  });
});

describe('other users', () => {
  it('can be created, edited and deleted by an admin', async () => {
    const created = await createUser();
    assert.equal((await login({ email: created.email, password: 'secret1' })).status, 200);

    const patched = await call('PATCH', `/users/${created.id}`, {
      token: adminToken,
      body: { password: 'secret2' },
    });
    assert.equal(patched.status, 200);
    assert.equal((await login({ email: created.email, password: 'secret1' })).status, 401);
    assert.equal((await login({ email: created.email, password: 'secret2' })).status, 200);

    assert.equal((await call('DELETE', `/users/${created.id}`, { token: adminToken })).status, 200);
    assert.equal(storedUser(created.id), undefined);
  });

  it('keep their password when an edit leaves it blank or out', async () => {
    const created = await createUser();
    const fields = { name: 'Renamed', email: created.email, role: 'user', avatar: 'R' };
    for (const [method, body] of [
      ['PUT', { ...fields, password: '' }],
      ['PUT', fields],
      ['PATCH', { name: 'Renamed', password: '' }],
    ]) {
      const res = await call(method, `/users/${created.id}`, { token: adminToken, body });
      assert.equal(res.status, 200);
      assert.equal(storedUser(created.id).name, 'Renamed');
      assert.equal((await login({ email: created.email, password: 'secret1' })).status, 200);
    }
  });

  it('cannot be managed by a non-admin', async () => {
    const body = { name: 'X', email: 'x@test.com', password: 'secret1', role: 'admin' };
    const count = storedUsers().length;
    assert.equal((await call('POST', '/users', { token: userToken, body })).status, 403);
    assert.equal((await call('POST', '/contacts/1/users', { token: userToken, body })).status, 404);
    assert.equal(storedUsers().length, count);
  });
});

describe('users created through another resource', () => {
  // json-server decodes the third segment and re-routes to it, so "users%2F" reaches /users/.
  for (const nested of ['users', 'Users', 'users%2F', 'users%3F', 'users%23', '%75sers']) {
    it(`is refused for /contacts/1/${nested}`, async () => {
      const original = storedUsers();
      const res = await call('POST', `/contacts/1/${nested}`, {
        token: userToken,
        body: { email: 'take@test.com', password: 'plain-secret', role: 'admin' },
      });
      assert.equal(res.status, 404);
      assert.deepEqual(storedUsers(), original);
    });
  }
});

describe('stored and returned data', () => {
  it('does not let a query search or sort by password', async () => {
    const queries = [
      'password_like=^scrypt',
      'q=scrypt',
      '_sort=password',
      '_sort=name,password',
      '_sort=%5B%22pass%5Cword%22%5D',
    ];
    for (const query of queries) {
      const read = await call('GET', `/users?${query}`, { token: userToken });
      assert.equal(read.status, 400, query);
      const overridden = await call('POST', `/users?${query}`, {
        token: adminToken,
        headers: { 'x-http-method-override': 'GET' },
        body: {},
      });
      assert.equal(overridden.status, 400, `${query} (override)`);
    }
    const byRole = await call('GET', '/users?role=admin', { token: userToken });
    assert.equal(byRole.json[0].id, ADMIN_ID);
  });

  it('db.json holds no readable password', async () => {
    await createUser({ password: 'readable-secret' });
    const raw = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
    for (const secret of [ADMIN.password, USER.password, 'readable-secret']) {
      assert.equal(raw.includes(secret), false);
    }
  });

  it('no response includes a password field', async () => {
    const created = await createUser();
    for (const url of ['/users', '/users/1', `/users/${created.id}`, '/contacts?_embed=users']) {
      const res = await call('GET', url, { token: adminToken });
      assert.equal(res.status, 200, url);
      assert.equal(res.text.includes('"password"'), false, url);
    }
  });

  it('does not expose the whole database', async () => {
    const res = await call('GET', '/db', { token: userToken });
    assert.equal(res.status, 404);
    assert.equal(res.text.includes('"password"'), false);
  });

  it('refuses a password that is not text', async () => {
    const res = await call('POST', '/users', {
      token: adminToken,
      body: { name: 'X', email: 'x@test.com', password: 123456, role: 'user' },
    });
    assert.equal(res.status, 400);
  });
});

describe('the rest of the API', () => {
  it('still lists, creates, edits and deletes contacts for any signed-in user', async () => {
    assert.equal((await call('GET', '/contacts')).status, 401);
    assert.equal((await call('GET', '/contacts', { token: userToken })).json.length, 10);
    const created = await call('POST', '/contacts', { token: userToken, body: { name: 'C' } });
    assert.equal(created.status, 201);
    const url = `/contacts/${created.json.id}`;
    const edited = await call('PUT', url, { token: userToken, body: { name: 'D' } });
    assert.equal(edited.json.name, 'D');
    assert.equal((await call('DELETE', url, { token: userToken })).status, 200);
    assert.equal((await call('GET', url, { token: userToken })).status, 404);
  });
});
