const express = require("express"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
const hashPassword = require("node:util").promisify(crypto.scrypt);
if (fs.existsSync(".env")) process.loadEnvFile();
const {
  PORT = 3000,
  MONGODB_URI = "mongodb://127.0.0.1:27018/shopnest?replicaSet=rs0",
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

const { MongoClient } = require("mongodb");
const client = new MongoClient(MONGODB_URI, {
  serverSelectionTimeoutMS: 12000,
});
const db = client.db(process.env.MONGODB_DB || undefined);
const users = db.collection("users"),
  sessions = db.collection("sessions"),
  products = db.collection("products"),
  orders = db.collection("orders"),
  meta = db.collection("meta");
const tx = (fn) =>
  client.withSession((session) => session.withTransaction(() => fn(session)));
async function init() {
  await client.connect();
  const hello = await db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid")
    throw Error(
      "MongoDB transactions require a replica set. Use npm run db or Atlas.",
    );
  await users.createIndex({ email: 1 }, { unique: true });
  await sessions.createIndex({ expiry: 1 }, { expireAfterSeconds: 0 });
  await orders.createIndex({ uid: 1, created: -1 });
  await orders.createIndex({ payment: 1, created: 1 });
  await products.createIndex({ category: 1 });
  await meta.updateOne(
    { _id: "products" },
    { $setOnInsert: { next: 50 } },
    { upsert: true },
  );
  await products.bulkWrite(
    require("./catalog.json").map((p) => ({
      updateOne: {
        filter: { _id: p._id },
        update: { $setOnInsert: p },
        upsert: true,
      },
    })),
  );
}
async function orderFor(r) {
  const o = await orders.findOne({ _id: r.params.id, uid: own(r) });
  if (!o) fail("Order unavailable", 404);
  return { ...o, id: o._id };
}
async function release(o) {
  await tx(async (session) => {
    if (
      !(
        await orders.updateOne(
          { _id: o._id, payment: "Pending", started: !!o.started },
          { $set: { status: "Cancelled", payment: "Expired" } },
          { session },
        )
      ).modifiedCount
    )
      return;
    for (const [id, n] of o.items)
      await products.updateOne(
        { _id: id },
        { $inc: { stock: n } },
        { session },
      );
  });
}
async function reconcile(ref) {
  if (typeof ref !== "string" || !online) return;
  const o = await orders.findOne({
    _id: ref,
    payment: "Pending",
    started: true,
  });
  if (!o) return;
  const cf = await cashfree("/" + ref);
  if (!cf) {
    if (Date.now() - o.created > 40 * 60000) await release(o);
    return;
  }
  if (
    cf.order_id !== ref ||
    cf.order_currency !== "INR" ||
    Math.round(cf.order_amount * 100) !== o.amount
  )
    fail("Payment mismatch", 409);
  if (cf.order_status === "PAID")
    await orders.updateOne(
      { _id: ref, payment: "Pending" },
      { $set: { payment: "Paid", status: "Confirmed" } },
    );
  else if (["EXPIRED", "TERMINATED"].includes(cf.order_status))
    await release(o);
}
async function sweep() {
  for await (const o of orders.find({
    payment: "Pending",
    created: { $lt: Date.now() - 31 * 60000 },
  })) {
    try {
      if (!o.started) await release(o);
      else await reconcile(o._id);
    } catch {
      console.warn("Check payment", o._id);
    }
  }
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
app.use(async (r, s, next) => {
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

  if (r.path.startsWith("/api/")) {
    const login = await sessions.findOne({
      _id: r.token,
      expiry: { $gt: new Date() },
    });
    if (login) {
      const u = await users.findOne(
        { _id: login.uid },
        { projection: { password: 0 } },
      );
      if (u)
        r.user = {
          id: u._id,
          email: u.email,
          name: u.name,
          admin: u.admin,
          cart: u.cart,
          saved: u.saved,
        };
    }
  }
  next();
});
const limits = new Map();
setInterval(() => limits.clear(), 600000).unref();
app.use("/api", (r, s, next) => {
  s.set("Cache-Control", "no-store");
  next();
});
app.get("/api/state", async (r, s) => {
  const u = r.user;
  const list = await products
    .find({}, { projection: { photo: 0 } })
    .sort({ _id: 1 })
    .toArray();
  const history = u
    ? await orders
        .find(u.admin ? {} : { uid: u.id })
        .sort({ created: -1 })
        .toArray()
    : [];
  s.json({
    products: list.map((p) => [
      p.name,
      p.price / 100,
      p.category,
      p.stock,
      p.variant,
      p.description,
      p.image,
    ]),
    online,
    user: u && { name: u.name, email: u.email, admin: u.admin },
    cart: u?.cart || {},
    saved: u?.saved || [],
    orders: history.map((o) => ({
      ...o.address,
      id: o._id,
      mine: o.uid === u.id,
      amount: o.amount / 100,
      items: o.items,
      payment: o.payment,
      status: o.status,
      method: o.method,
      created: o.created,
    })),
  });
});
app.get("/api/image/:id", async (r, s) => {
  let product = await products.findOne({ _id: Number(r.params.id) });
  if (!product?.photo) fail("Photo unavailable", 404);
  s.type(product.mime).send(Buffer.from(product.photo.buffer));
});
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
  let u = await users.findOne({ email });
  const salt = u?.password.split(":")[0] || random(),
    keyBytes = await hashPassword(pass, salt, 64);
  if (r.params.mode === "register") {
    u = {
      _id: random().slice(0, 24),
      name: str(r.body.fullname),
      email,
      password: salt + ":" + keyBytes.toString("hex"),
      admin: false,
      cart: {},
      saved: [],
    };
    try {
      await users.insertOne(u);
    } catch (e) {
      if (e.code === 11000) fail("This email is already registered", 409);
      throw e;
    }
  } else if (
    !u ||
    !equal(keyBytes, Buffer.from(u.password.split(":")[1], "hex"))
  )
    fail("Invalid email or password", 401);
  const token = random(),
    age = 7 * 86400000;
  await sessions.deleteOne({ _id: r.token });
  await sessions.insertOne({
    _id: digest(token),
    uid: u._id,
    expiry: new Date(Date.now() + age),
  });
  s.cookie("sn", token, {
    httpOnly: true,
    secure: origin.startsWith("https") || NODE_ENV === "production",
    sameSite: "lax",
    maxAge: age,
  }).json({ ok: true });
});
app.post("/api/logout", async (r, s) => {
  await sessions.deleteOne({ _id: r.token });
  s.clearCookie("sn").json({ ok: true });
});
app.post("/api/profile", async (r, s) => {
  await users.updateOne(
    { _id: own(r) },
    { $set: { name: str(r.body.fullname) } },
  );
  s.json({ ok: true });
});
for (const action of ["cart", "save"])
  app.post("/api/" + action, async (r, s) => {
    const uid = own(r),
      id = num(r.body.id, 0, 1e8),
      n = r.body.n;
    await tx(async (session) => {
      const p = await products.findOne(
        { _id: id, stock: { $gte: 0 } },
        { session },
      );
      if (!p) fail("Product unavailable");
      let change;
      if (action === "cart") {
        num(n, 0, 99);
        if (n > p.stock) fail("Insufficient stock");
        change = n
          ? { $set: { ["cart." + id]: n } }
          : { $unset: { ["cart." + id]: 1 } };
      } else
        change = r.user.saved.includes(id)
          ? { $pull: { saved: id } }
          : { $addToSet: { saved: id } };
      await users.updateOne({ _id: uid }, change, { session });
    });
    s.json({ ok: true });
  });
app.post("/api/products", async (r, s) => {
  admin(r);
  let { id, product, price, c, stock, sub, desc, image } = r.body;
  if (id != null) num(id, 0, 1e8);
  await tx(async (session) => {
    if (r.body.remove === true) {
      if (
        await orders.findOne(
          { payment: "Pending", items: { $elemMatch: { 0: id } } },
          { session },
        )
      )
        fail("Payment pending on this product");
      await products.updateOne(
        { _id: id },
        { $set: { stock: -1 } },
        { session },
      );
      await users.updateMany(
        {},
        { $unset: { ["cart." + id]: 1 }, $pull: { saved: id } },
        { session },
      );
      return;
    }
    let data = {
      name: str(product),
      price: num(+price, 1, 100000) * 100,
      category: num(+c, 1, 10),
      stock: num(+stock, 0, 100000),
      variant: str(sub),
      description: str(desc, 1200),
    };
    let key =
      id ??
      (
        await meta.findOneAndUpdate(
          { _id: "products" },
          { $inc: { next: 1 } },
          { session },
        )
      ).next;
    if (image) {
      const match =
        typeof image === "string" &&
        image.match(
          /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/,
        );
      if (!match) fail("Use PNG, JPEG or WebP");
      data.photo = Buffer.from(match[2], "base64");
      if (data.photo.length > 1000000) fail("Image too large");
      data.mime = match[1];
      data.image = "/api/image/" + key + "?v=" + Date.now();
    }
    if (id == null)
      await products.insertOne({ _id: key, image: "", ...data }, { session });
    else if (
      !(
        await products.updateOne(
          { _id: key, stock: { $gte: 0 } },
          { $set: data },
          { session },
        )
      ).matchedCount
    )
      fail("Product unavailable");
  });
  s.json({ ok: true });
});
app.post("/api/orders", async (r, s) => {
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

  await tx(async (session) => {
    const u = await users.findOne({ _id: uid }, { session });
    let rows = await products
      .find({ _id: { $in: Object.keys(u.cart).map(Number) } }, { session })
      .sort({ _id: 1 })
      .toArray();
    rows = rows.map((p) => ({ ...p, id: p._id, n: u.cart[p._id] }));
    if (!rows.length) fail("Bag is empty");
    let items = rows.map((p) => [p.id, p.n, p.name, p.price / 100]);
    let amount = rows.reduce((v, p) => v + p.n * p.price, 0);
    if (amount < 49900) amount += 4900;
    if (
      amount !== r.body.total ||
      JSON.stringify(items) !== JSON.stringify(r.body.items)
    )
      fail("Your bag changed. Review it before ordering.", 409);

    for (const p of rows)
      if (
        !(
          await products.updateOne(
            { _id: p.id, stock: { $gte: p.n } },
            { $inc: { stock: -p.n } },
            { session },
          )
        ).modifiedCount
      )
        fail("Insufficient stock", 409);
    await orders.insertOne(
      {
        _id: id,
        uid,
        items,
        address,
        amount,
        method,
        payment: cod ? "Due" : "Pending",
        status: cod ? "Confirmed" : "Awaiting payment",
        created: Date.now(),
        started: false,
      },
      { session },
    );
    await users.updateOne({ _id: uid }, { $set: { cart: {} } }, { session });
  });
  s.json({ id });
});
app.post("/api/orders/:id/pay", async (r, s) => {
  let o = await orderFor(r);
  if (!online || o.payment !== "Pending") fail("Payment unavailable");
  let a = o;
  if (a?.session) {
    await reconcile(o.id);
    return s.json({
      session: (await orderFor(r)).payment === "Pending" ? a.session : null,
    });
  }
  if (Date.now() - o.created > 29 * 60000)
    fail("Checkout timed out. Wait for stock release.");
  if (
    !(
      await orders.updateOne(
        { _id: o.id, payment: "Pending" },
        { $set: { started: true } },
      )
    ).matchedCount
  )
    fail("Order expired");
  let addr = o.address;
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
  await orders.updateOne(
    { _id: o.id },
    { $set: { session: cf.payment_session_id } },
  );
  s.json({ session: cf.payment_session_id });
});
app.post("/api/orders/:id/check", async (r, s) => {
  let o = await orderFor(r);
  if (online && o.payment === "Pending") await reconcile(o.id);
  s.json({ ok: true });
});

app.post("/api/orders/:id/advance", async (r, s) => {
  admin(r);
  const k = states.indexOf(r.body.status);
  if (k < 0 || k >= 3) fail("Invalid status");
  if (
    !(
      await orders.updateOne(
        { _id: r.params.id, status: states[k] },
        {
          $set: {
            status: states[k + 1],
            ...(k === 2 ? { payment: "Paid" } : {}),
          },
        },
      )
    ).modifiedCount
  )
    fail("Cannot advance order", 409);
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

async function start() {
  await init();
  if (process.argv[2] === "admin") {
    const email = process.argv[3]?.toLowerCase();
    if (
      !email ||
      !(await users.updateOne({ email }, { $set: { admin: true } }))
        .matchedCount
    )
      throw Error("Register account first");
    console.log("Admin access granted");
    return client.close();
  }
  if (process.argv[2] === "seed") {
    console.log("Catalog ready:", await products.countDocuments());
    return client.close();
  }
  const cleanup = () =>
    sweep().catch(() => console.warn("Payment check delayed"));
  cleanup();
  setInterval(cleanup, 60000).unref();
  app.listen(PORT, () => console.log("ShopNest http://localhost:" + PORT));
}
if (require.main === module)
  start().catch(async (e) => {
    console.error(
      "Startup failed:",
      e.name,
      e.code || "",
      e.message.includes("Register account")
        ? "Register account first"
        : "Check MongoDB connection and replica set",
    );
    await client.close();
    process.exitCode = 1;
  });
module.exports = { app, init, db, client, sweep };
