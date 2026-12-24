const crypto = require('crypto');
const jsonServer = require('json-server');
const jwt = require('jsonwebtoken');
const { promisify } = require('util');
const server = jsonServer.create();
const router = jsonServer.router('db.json');
const middlewares = jsonServer.defaults();

// The signing secret comes from the environment so it never lives in the repo.
// Without it (local dev) a random one is used, so tokens stop working on restart.
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn('JWT_SECRET is not set; using a random secret (tokens are invalidated on restart).');
}
const PORT = process.env.PORT || 3000;
// Without HOST it listens on every interface; the deploy sets 127.0.0.1 so only nginx reaches it.
const HOST = process.env.HOST;

// Passwords are stored as "scrypt$<salt>$<hash>", never as plain text.
const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt}$${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  return crypto.timingSafeEqual(await scrypt(password, salt, expected.length), expected);
}

function withoutPasswords(data) {
  if (Array.isArray(data)) return data.map(withoutPasswords);
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(
    Object.entries(data)
      .filter(([key]) => key !== 'password')
      .map(([key, value]) => [key, withoutPasswords(value)])
  );
}

server.use(middlewares);
server.use(jsonServer.bodyParser);

// AUTH ENDPOINT — POST /api/auth/login
server.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password || typeof password !== 'string') {
    return res.status(400).json({ message: 'Email and password are required.' });
  }

  const db = router.db.getState();
  const user = db.users.find((u) => u.email === email);

  if (!user || !(await verifyPassword(password, user.password))) {
    return res.status(401).json({ message: 'Invalid email or password.' });
  }

  const payload = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar: user.avatar,
  };

  const token = jwt.sign(payload, SECRET, { expiresIn: '8h' });

  const { password: _pw, ...safeUser } = user;
  return res.status(200).json({ token, user: safeUser });
});

// JWT VERIFICATION MIDDLEWARE for all /api/* routes (except login)
server.use('/api', (req, res, next) => {
  if (req.path === '/auth/login' && req.method === 'POST') {
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Authorization token required.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }
});

// USERS: only admins can manage them, and the public demo users cannot be changed or
// deleted. The path is decoded here so an encoded one (/%75sers) gets the same checks,
// and any method that is not read-only counts as a write because json-server also
// accepts X-HTTP-Method-Override.
const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
// Other filters, searches and sorts could reveal the stored hashes bit by bit.
const USER_QUERY_PARAMS = ['id', 'name', 'email', 'role', '_page', '_limit'];

server.use('/api', async (req, res, next) => {
  let segments;
  try {
    segments = req.path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return res.status(400).json({ message: 'Invalid path.' });
  }
  const [resource, id, nested] = segments;

  // json-server re-routes decoded segments, so "users%2F" would skip the checks below.
  // It would also return the whole database at /db and create users under another resource.
  if (
    segments.some((segment) => !/^[\w-]+$/.test(segment)) ||
    resource?.toLowerCase() === 'db' ||
    nested?.toLowerCase() === 'users'
  ) {
    return res.status(404).json({});
  }
  if (resource?.toLowerCase() !== 'users') {
    return next();
  }

  if (Object.keys(req.query).some((key) => !USER_QUERY_PARAMS.includes(key))) {
    return res.status(400).json({ message: 'Unsupported query.' });
  }
  if (READ_METHODS.includes(req.method)) {
    return next();
  }

  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Admin access required.' });
  }

  const current = router.db.getState().users.find((u) => String(u.id) === id);
  if (current?.isProtected) {
    return res.status(403).json({ message: 'Demo users cannot be changed or deleted.' });
  }

  const body = req.body ?? {};
  if (Array.isArray(body) || (body.password && typeof body.password !== 'string')) {
    return res.status(400).json({ message: 'Invalid user data.' });
  }
  delete body.isProtected;
  if (body.password) {
    body.password = await hashPassword(body.password);
  } else if (current) {
    // A blank or missing password on edit keeps the current one.
    body.password = current.password;
  } else {
    delete body.password;
  }
  next();
});

// Strip passwords from every response, including embedded users
router.render = (req, res) => {
  res.jsonp(withoutPasswords(res.locals.data));
};

// Workaround: json-server's getRemovable crashes when a document has a null
// foreign-key value (e.g. dealId: null) because lodash-id calls null.toString().
// Override DELETE so we handle removal directly, without the cascade check.
server.delete('/api/:resource/:id', (req, res) => {
  const { resource, id } = req.params;
  const db = router.db.getState();
  if (!Array.isArray(db[resource])) {
    return res.status(404).json({});
  }
  const idx = db[resource].findIndex((item) => String(item.id) === String(id));
  if (idx === -1) {
    return res.status(404).json({});
  }
  db[resource].splice(idx, 1);
  router.db.write();
  res.json({});
});

// Mount json-server router at /api
server.use('/api', router);

server.listen(PORT, HOST, () => {
  console.log(`\n🚀  JSON Server running at http://localhost:${PORT}`);
  console.log(`   Endpoints: /api/contacts  /api/deals  /api/tasks  /api/notes  /api/users`);
  console.log(`   Auth:      POST /api/auth/login\n`);
});
