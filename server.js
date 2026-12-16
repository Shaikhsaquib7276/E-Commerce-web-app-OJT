const express = require("express"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const hashPassword = require("node:util").promisify(crypto.scrypt);
if (fs.existsSync(".env")) process.loadEnvFile();
const {
  PORT = 3000,
  DATA_DIR = "data",
  PUBLIC_URL = "",
  CASHFREE_ID,
  CASHFREE_SECRET,
  NODE_ENV,
} = process.env;
const origin = PUBLIC_URL.replace(/\/$/, "");
const online = !!(
  origin.startsWith("https://") &&
  CASHFREE_ID &&
  CASHFREE_SECRET
);
const app = express();
app.disable("x-powered-by");
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "store.sqlite"));
const run = (q, ...a) => db.prepare(q).run(...a),
  get = (q, ...a) => db.prepare(q).get(...a),
  all = (q, ...a) => db.prepare(q).all(...a);
db.exec(`PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,name TEXT,password TEXT,admin INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,expiry INTEGER);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY,name TEXT,price INTEGER,category INTEGER,stock INTEGER,variant TEXT,description TEXT,image TEXT);
CREATE TABLE IF NOT EXISTS cart(uid INTEGER,pid INTEGER,n INTEGER,PRIMARY KEY(uid,pid));
CREATE TABLE IF NOT EXISTS saved(uid INTEGER,pid INTEGER,PRIMARY KEY(uid,pid));
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,uid INTEGER,items TEXT,address TEXT,amount INTEGER,method TEXT,payment TEXT,status TEXT,created INTEGER);
CREATE INDEX IF NOT EXISTS buyer ON orders(uid);
CREATE TABLE IF NOT EXISTS attempts(ref TEXT PRIMARY KEY,oid TEXT,session TEXT,expires INTEGER);
`);
function tx(f) {
  db.exec("BEGIN IMMEDIATE");
  try {
    let v = f();
    db.exec("COMMIT");
    return v;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
if (!get("SELECT id FROM products"))
  tx(() =>
    require("./catalog.json").forEach(([n, p, c, s, v, d], i) =>
      run(
        "INSERT INTO products VALUES(?,?,?,?,?,?,?,?)",
        i,
        n,
        p * 100,
        c,
        s,
        v,
        d,
        "",
      ),
    ),
  );
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { safe: true, status });
};
const str = (v, max = 100) => {
  if (typeof v != "string" || !v.trim() || v.length > max)
    fail("Check all required fields and lengths");
  return v.trim();
};
const num = (n, min, max) => {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    fail("Invalid quantity or value");
  return n;
};
const random = () => crypto.randomBytes(24).toString("hex"),
  digest = (v) => crypto.createHash("sha256").update(v).digest("hex");
const equal = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const states = ["Confirmed", "Packed", "Shipped", "Delivered"];
function own(r) {
  if (!r.user) fail("Please sign in", 401);
  return r.user.id;
}
function admin(r) {
  own(r);
  if (!r.user.admin) fail("Admin access required", 403);
}
const find = (id) => get("SELECT * FROM orders WHERE id=?", id);
function orderFor(r) {
  const o = find(r.params.id);
  if (!o || o.uid !== own(r)) fail("Order unavailable", 404);
  return o;
}
const products = () =>
  all("SELECT * FROM products ORDER BY id").map((p) => [
    p.name,
    p.price / 100,
    p.category,
    p.stock,
    p.variant,
    p.description,
    p.image,
  ]);
const cart = (uid) =>
  all("SELECT products.*,n FROM products JOIN cart ON pid=id WHERE uid=?", uid);
async function cashfree(endpoint, body) {
  let res = await fetch("https://sandbox.cashfree.com/pg/orders" + endpoint, {
    signal: AbortSignal.timeout(12000),
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "x-client-id": CASHFREE_ID,
      "x-client-secret": CASHFREE_SECRET,
      "x-api-version": "2025-01-01",
    },
    body: body && JSON.stringify(body),
  });
  if (!body && res.status === 404) return null;
  if (!res.ok)
    fail(
      "Cashfree could not verify the request. Check My orders and retry.",
      502,
    );
  return res.json();
}
async function reconcile(ref) {
  let a = get("SELECT * FROM attempts WHERE ref=?", ref);
  if (!a) return;
  let o = find(a.oid);
  if (o.payment !== "Pending") return;
  const cf = await cashfree("/" + ref);
  if (!cf) {
    if (Date.now() - o.created > 40 * 60000) release(o);
    return;
  }
  if (
    cf.order_id !== ref ||
    cf.order_currency !== "INR" ||
    Math.round(cf.order_amount * 100) !== o.amount
  )
    fail("Payment mismatch", 409);
  if (cf.order_status === "PAID")
    run(
      "UPDATE orders SET payment='Paid',status='Confirmed' WHERE id=? AND payment='Pending'",
      o.id,
    );
  else if (["EXPIRED", "TERMINATED"].includes(cf.order_status)) release(o);
}
function release(o) {
  tx(() => {
    if (
      run(
        "UPDATE orders SET status='Cancelled',payment='Expired' WHERE id=? AND payment='Pending'",
        o.id,
      ).changes
    )
      for (const [id, n] of JSON.parse(o.items))
        run("UPDATE products SET stock=stock+? WHERE id=?", n, id);
  });
}
async function sweep() {
  for (const o of all(
    "SELECT * FROM orders WHERE payment='Pending' AND created<?",
    Date.now() - 31 * 60000,
  )) {
    try {
      if (!get("SELECT ref FROM attempts WHERE ref=?", o.id)) release(o);
      else if (online) await reconcile(o.id);
    } catch {
      console.warn("Pending verification:", o.id);
    }
  }
}
if (require.main === module && !process.argv[2]) {
  sweep();
  setInterval(sweep, 60000).unref();
}
app.post(
  "/api/webhook",
  express.raw({ type: "application/json" }),
  async (r, s) => {
    if (!online || !Buffer.isBuffer(r.body)) fail("Unavailable", 403);
    const t = r.get("x-webhook-timestamp"),
      sig = r.get("x-webhook-signature");
    if (
      !t ||
      !sig ||
      !equal(
        crypto
          .createHmac("sha256", CASHFREE_SECRET)
          .update(t)
          .update(r.body)
          .digest(),
        Buffer.from(sig, "base64"),
      )
    )
      fail("Invalid signature", 403);
    await reconcile(JSON.parse(r.body).data?.order?.order_id || "");
    s.json({ ok: true });
  },
);
app.use(express.json({ limit: "2mb" }));
app.use((r, s, next) => {
  s.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy":
      "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:",
  });
  if (
    r.method !== "GET" &&
    (!r.is("application/json") ||
      r.get("X-Shop") !== "1" ||
      (r.get("origin") &&
        r.get("origin") !== (origin || r.protocol + "://" + r.get("host"))))
  )
    fail("Invalid request origin", 403);
  r.token = digest(
    r.headers.cookie?.match(/(?:^|; *)sn=([a-f0-9]{48})/)?.[1] || "",
  );
  r.user = get(
    "SELECT id,email,name,admin FROM users JOIN sessions ON users.id=uid WHERE token=? AND expiry>?",
    r.token,
    Date.now(),
  );
  next();
});
app.use("/api", (r, s, next) => {
  s.set("Cache-Control", "no-store");
  next();
});
app.get("/api/state", (r, s) => {
  const u = r.user;
  s.json({
    products: products(),
    online,
    user: u,
    cart: u ? Object.fromEntries(cart(u.id).map((p) => [p.id, p.n])) : {},
    saved: u
      ? all("SELECT pid FROM saved WHERE uid=?", u.id).map((x) => x.pid)
      : [],
    orders: u
      ? all(
          "SELECT * FROM orders WHERE uid=? OR ?=1 ORDER BY created DESC",
          u.id,
          u.admin,
        ).map((o) => ({
          ...JSON.parse(o.address),
          mine: o.uid === u.id,
          id: o.id,
          amount: o.amount / 100,
          items: JSON.parse(o.items),
          payment: o.payment,
          status: o.status,
          method: o.method,
          created: o.created,
        }))
      : [],
  });
});
let limits = new Map();
setInterval(() => {
  limits.clear();
  run("DELETE FROM sessions WHERE expiry<?", Date.now());
}, 600000).unref();
app.post("/api/auth/:mode", async (r, s) => {
  let key = r.ip;
  limits.set(key, (limits.get(key) || 0) + 1);
  if (limits.get(key) > 40) fail("Too many attempts. Wait ten minutes.", 429);
  let email = str(r.body.email, 180).toLowerCase(),
    pass = r.body.pass;
  if (
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
    typeof pass != "string" ||
    pass.length < 8 ||
    pass.length > 128
  )
    fail("Enter a valid email and 8–128 character password");
  let u = get("SELECT * FROM users WHERE email=?", email),
    salt = u?.password.split(":")[0] || random();
  let keyBytes = await hashPassword(pass, salt, 64);
  if (r.params.mode === "register") {
    if (
      !run(
        "INSERT OR IGNORE INTO users(email,name,password) VALUES(?,?,?)",
        email,
        str(r.body.fullname),
        salt + ":" + keyBytes.toString("hex"),
      ).changes
    )
      fail("This email is already registered", 409);
    u = get("SELECT * FROM users WHERE email=?", email);
  } else if (
    !u ||
    !equal(keyBytes, Buffer.from(u.password.split(":")[1], "hex"))
  )
    fail("Invalid email or password", 401);
  const token = random(),
    age = 7 * 86400000;
  run("DELETE FROM sessions WHERE token=?", r.token);
  run(
    "INSERT INTO sessions VALUES(?,?,?)",
    digest(token),
    u.id,
    Date.now() + age,
  );
  s.cookie("sn", token, {
    httpOnly: true,
    secure: origin.startsWith("https") || NODE_ENV === "production",
    sameSite: "lax",
    maxAge: age,
  }).json({ ok: true });
});
app.post("/api/logout", (r, s) => {
  run("DELETE FROM sessions WHERE token=?", r.token);
  s.clearCookie("sn").json({ ok: true });
});
app.post("/api/profile", (r, s) => {
  run("UPDATE users SET name=? WHERE id=?", str(r.body.fullname), own(r));
  s.json({ ok: true });
});
app.post("/api/cart", (r, s) => {
  let uid = own(r),
    { id, n } = r.body;
  num(id, 0, 1e8);
  if (n === 0) run("DELETE FROM cart WHERE pid=? AND uid=?", id, uid);
  else {
    const p = get("SELECT * FROM products WHERE id=?", id);
    if (!p || p.stock < n) fail("Insufficient stock");
    run("INSERT OR REPLACE INTO cart VALUES(?,?,?)", uid, id, num(n, 1, 99));
  }
  s.json({ ok: true });
});
app.post("/api/save", (r, s) => {
  let uid = own(r),
    id = num(r.body.id, 0, 1e8);
  if (!get("SELECT id FROM products WHERE id=? AND stock>=0", id))
    fail("Product unavailable");
  if (!run("DELETE FROM saved WHERE pid=? AND uid=?", id, uid).changes)
    run("INSERT INTO saved VALUES(?,?)", uid, id);
  s.json({ ok: true });
});
app.post("/api/products", (r, s) => {
  admin(r);
  let { id, product, price, c, stock, sub, desc, image } = r.body;
  if (id != null) num(id, 0, 1e8);
  if (r.body.remove === true) {
    tx(() => {
      if (
        all("SELECT items FROM orders WHERE payment='Pending'").some((o) =>
          JSON.parse(o.items).some((x) => x[0] === id),
        )
      )
        fail("Payment pending on this product");
      run("UPDATE products SET stock=-1 WHERE id=?", id);
      for (let t of ["cart", "saved"])
        run("DELETE FROM " + t + " WHERE pid=?", id);
    });
  } else {
    if (
      image &&
      !/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(image)
    )
      fail("Use PNG, JPEG or WebP");
    let values = [
      str(product),
      num(+price, 1, 100000) * 100,
      num(+c, 1, 4),
      num(+stock, 0, 100000),
      str(sub),
      str(desc, 1200),
    ];
    if (id == null)
      run(
        "INSERT INTO products(name,price,category,stock,variant,description,image) VALUES(?,?,?,?,?,?,?)",
        ...values,
        image || "",
      );
    else
      run(
        "UPDATE products SET name=?,price=?,category=?,stock=?,variant=?,description=?,image=coalesce(?,image) WHERE id=? AND stock>=0",
        ...values,
        image || null,
        id,
      );
  }
  s.json({ ok: true });
});
app.post("/api/orders", (r, s) => {
  let uid = own(r),
    address = {},
    method = r.body.method;
  for (let k of ["fullname", "phone", "street", "city", "state", "pin"])
    address[k] = str(r.body[k], 180);
  if (!/^\d{10}$/.test(address.phone) || !/^\d{6}$/.test(address.pin))
    fail("Invalid phone or PIN");
  if (method !== "Cash on delivery" && !(online && method === "Cashfree"))
    fail("Payment method unavailable");
  let id = "SN" + random().slice(0, 16),
    cod = method === "Cash on delivery";
  tx(() => {
    let rows = cart(uid);
    if (!rows.length) fail("Bag is empty");
    let items = rows.map((p) => [p.id, p.n, p.name, p.price / 100]);
    let amount = rows.reduce((v, p) => v + p.n * p.price, 0);
    if (amount < 49900) amount += 4900;
    if (
      amount !== r.body.total ||
      JSON.stringify(items) !== JSON.stringify(r.body.items)
    )
      fail("Your bag changed. Review it before ordering.", 409);
    for (let p of rows)
      if (
        !run(
          "UPDATE products SET stock=stock-? WHERE id=? AND stock>=?",
          p.n,
          p.id,
          p.n,
        ).changes
      )
        fail("Insufficient stock", 409);
    run(
      "INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?)",
      id,
      uid,
      JSON.stringify(items),
      JSON.stringify(address),
      amount,
      method,
      cod ? "Due" : "Pending",
      cod ? "Confirmed" : "Awaiting payment",
      Date.now(),
    );
    run("DELETE FROM cart WHERE uid=?", uid);
  });
  s.json({ id });
});
app.post("/api/orders/:id/pay", async (r, s) => {
  let o = orderFor(r);
  if (!online || o.payment !== "Pending") fail("Payment unavailable");
  let a = get("SELECT * FROM attempts WHERE ref=?", o.id);
  if (a?.session) {
    await reconcile(o.id);
    return s.json({
      session: find(o.id).payment === "Pending" ? a.session : null,
    });
  }
  if (Date.now() - o.created > 29 * 60000)
    fail("Checkout timed out. Wait for stock release.");
  run(
    "INSERT OR IGNORE INTO attempts VALUES(?,?,?,?)",
    o.id,
    o.id,
    null,
    Date.now() + 30 * 60000,
  );
  let addr = JSON.parse(o.address);
  const cf = await cashfree("", {
    order_id: o.id,
    order_amount: o.amount / 100,
    order_currency: "INR",
    order_expiry_time: new Date(Date.now() + 30 * 60000).toISOString(),
    customer_details: {
      customer_id: "user_" + o.uid,
      customer_phone: addr.phone,
      customer_email: r.user.email,
    },
    order_meta: {
      return_url: origin + "/#order/" + o.id,
      notify_url: origin + "/api/webhook",
    },
  }).catch(async () => cashfree("/" + o.id));
  if (!cf?.payment_session_id) fail("No payment session", 502);
  run("UPDATE attempts SET session=? WHERE ref=?", cf.payment_session_id, o.id);
  s.json({ session: cf.payment_session_id });
});
app.post("/api/orders/:id/check", async (r, s) => {
  let o = orderFor(r);
  if (online && o.payment === "Pending") await reconcile(o.id);
  s.json({ ok: true });
});
app.post("/api/orders/:id/advance", (r, s) => {
  admin(r);
  let o = find(r.params.id),
    k = states.indexOf(o?.status);
  if (k < 0 || k >= 3 || r.body.status !== o.status)
    fail("Cannot advance order", 409);
  run(
    "UPDATE orders SET status=?,payment=CASE WHEN ?='Delivered' THEN 'Paid' ELSE payment END WHERE id=?",
    states[k + 1],
    states[k + 1],
    o.id,
  );
  s.json({ ok: true });
});
app.use(express.static(path.join(__dirname, "public")));
app.use((e, r, s, next) => {
  if (!e.safe) console.error(e.code || e.name);
  s.status(e.status || 500).json({
    error: e.safe
      ? e.message
      : "Request failed. Check your data and try again.",
  });
});
if (require.main === module) {
  if (process.argv[2] === "admin") {
    let email = process.argv[3]?.toLowerCase();
    if (!email || !run("UPDATE users SET admin=1 WHERE email=?", email).changes)
      throw Error("Register the account first");
    console.log("Admin access granted");
  } else
    app.listen(PORT, () => console.log("ShopNest http://localhost:" + PORT));
}
module.exports = { app, db, reconcile, sweep };
