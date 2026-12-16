const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  crypto = require("node:crypto");
const tmp = fs.mkdtempSync(os.tmpdir() + "/shopnest-");
Object.assign(process.env, {
  MONGODB_DB: "shopnest_test_" + crypto.randomBytes(8).toString("hex"),
  MONGODB_URI:
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27018/?replicaSet=rs0",
  CASHFREE_ID: "test",
  CASHFREE_SECRET: "test",
  PUBLIC_URL: "https://test.invalid",
});
const { app, db, sweep, init, client: connection } = require("./server");
const real = fetch;
let cf = "ACTIVE",
  ref,
  server,
  base;
global.fetch = async (url, options) =>
  url.startsWith("https://sandbox.cashfree.com")
    ? Response.json({
        payment_session_id: "fake",
        order_id: ref,
        order_amount: 1999,
        order_currency: "INR",
        order_status: cf,
      })
    : real(url, options);
test.before(async () => {
  await init();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = "http://localhost:" + server.address().port + "/api/";
});
test.after(async () => {
  server.close();
  await db.dropDatabase();
  await connection.close();
  fs.rmSync(tmp, { recursive: true });
  global.fetch = real;
});
function client() {
  let cookie = "";
  return async (url, data, status = 200, headers = {}) => {
    let res = await real(base + url, {
      headers: {
        cookie,
        "X-Shop": "1",
        "content-type": "application/json",
        ...headers,
      },
      method: data ? "POST" : "GET",
      body: data && JSON.stringify(data),
    });
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    let body = await res.json();
    if (status === null) return res.status;
    assert.equal(res.status, status, url + ": " + body.error);
    return body;
  };
}
const a = client(),
  b = client(),
  admin = client(),
  auth = (n) => ({
    fullname: n,
    email: n + "@example.org",
    pass: "example1234",
  });
const order = {
  fullname: "Sample",
  phone: "9000000000",
  street: "One",
  city: "Boisar",
  state: "MH",
  pin: "401501",
  method: "Cash on delivery",
  items: [[0, 1, "Ava Handbag", 1999]],
  total: 199900,
};
test("sessions, permissions, validation, saved items", async () => {
  await a("cart", { id: 0, n: 1 }, 401);
  for (let [c, n] of [
    [a, "a"],
    [b, "b"],
    [admin, "staff"],
  ])
    await c("auth/register", auth(n));
  await db
    .collection("users")
    .updateOne({ name: "staff" }, { $set: { admin: true } });
  await b("auth/register", auth("a"), 409);
  await b("products", {}, 403);
  await a("save", { id: 0 });
  assert.deepEqual((await a("state")).saved, [0]);
  await a("cart", { id: 0, n: 13 }, 400);
  await a("cart", { id: 0, n: 1 });
  await a("logout", {});
  await a("auth/login", { ...auth("a"), pass: "bad-password" }, 401);
  await a("auth/login", auth("a"));
  assert.equal((await a("state")).cart[0], 1);
});
test("server totals, duplicate checkout, privacy, fulfillment", async () => {
  await a("orders", { ...order, total: 1 }, 409);
  let { id } = await a("orders", order);
  await a("orders", order, 400);
  assert.equal((await b("state")).orders.length, 0);
  await b("orders/" + id + "/pay", {}, 404);
  assert.equal((await a("state")).products[0][3], 11);
  for (let status of ["Confirmed", "Packed", "Shipped"])
    await admin("orders/" + id + "/advance", { status });
  assert.equal((await a("state")).orders[0].payment, "Paid");
});
test("sandbox with mocked provider, webhook signature and repeat notifications", async () => {
  await a("cart", { id: 0, n: 1 });
  ref = (await a("orders", { ...order, method: "Cashfree" })).id;
  assert.equal((await a("orders/" + ref + "/pay", {})).session, "fake");
  let event = { data: { order: { order_id: ref } } };
  await b("webhook", event, 403);
  cf = "PAID";
  let t = String(Date.now()),
    sig = crypto
      .createHmac("sha256", "test")
      .update(t + JSON.stringify(event))
      .digest("base64");
  for (let i = 0; i < 2; i++)
    await b("webhook", event, 200, {
      "x-webhook-timestamp": t,
      "x-webhook-signature": sig,
    });
  assert.equal((await a("state")).orders[0].payment, "Paid");
  assert.equal((await a("state")).products[0][3], 10);
});
test("expired reservation and product CRUD", async () => {
  await b("cart", { id: 0, n: 1 });
  await b("orders", { ...order, method: "Cashfree" });
  await db
    .collection("orders")
    .updateMany({ payment: "Pending" }, { $set: { created: 0 } });
  await sweep();
  await sweep();
  assert.equal((await b("state")).products[0][3], 10);
  let p = {
    product: "New",
    c: 1,
    price: 100,
    stock: 2,
    sub: "Small",
    desc: "Description",
  };
  await admin("products", p);
  await admin("products", { ...p, id: 50, price: 200 });
  assert.equal((await a("state")).products[50][1], 200);
  await admin("products", { id: 50, remove: true });
  assert.equal((await a("state")).products[50][3], -1);
});
test("50 local photos, 10 categories and idempotent seeding", async () => {
  const catalog = require("./catalog.json");
  assert.equal(catalog.length, 50);
  assert.equal(new Set(catalog.map((p) => p.image)).size, 50);
  const hashes = new Set();
  for (let category = 1; category <= 10; category++)
    assert.equal(catalog.filter((p) => p.category === category).length, 5);
  for (const p of catalog) {
    const res = await real(base.replace("/api/", "") + p.image);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /webp/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(8, 12).toString(), "WEBP");
    hashes.add(crypto.createHash("sha256").update(buf).digest("hex"));
  }
  assert.equal(hashes.size, 50);
  await init();
  assert.equal((await a("state")).products[0][3], 10);
  assert.equal((await a("state")).products.length, 51);
});
test("two simultaneous buyers cannot both reserve the last bag", async () => {
  await db.collection("products").updateOne({ _id: 0 }, { $set: { stock: 1 } });
  await Promise.all([a("cart", { id: 0, n: 1 }), b("cart", { id: 0, n: 1 })]);
  const replies = await Promise.all([
    a("orders", order, null),
    b("orders", order, null),
  ]);
  assert.deepEqual(replies.sort(), [200, 409]);
  assert.equal((await a("state")).products[0][3], 0);
});
