const paths = {
  bag: "M4 7H20L21 21H3Z M8 10V6a4 4 0 0 1 8 0v4",
  logo: "M3 7H21L22 21H2Z M8 8V6a4 4 0 0 1 8 0v2 M7 15l5-4 5 4 M8 18l4-3 4 3",
  search: "M17 17l5 5 M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  heart: "M12 21L3 12C-3 4 7 0 12 6C17 0 27 4 21 12Z",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0",
  moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
  arrow: "M3 12H21M14 5l7 7-7 7",
  plus: "M5 12H19M12 5V19",
};
const icon = (n, f = false) =>
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path ' +
    (f ? 'style="fill:#e65b29;stroke:#e65b29"' : "") +
    ' d="' +
    paths[n] +
    '"/></svg>',
  money = (n) => "₹" + n.toLocaleString("en-IN"),
  esc = (s) =>
    String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll('"', "&quot;"),
  main = document.querySelector("main");
let cats = [
    "All",
    "Handbags",
    "Shopping",
    "Trolleys",
    "Backpacks",
    "Travel",
    "Hiking",
    "Slings",
    "Laptop",
    "Gym",
    "School",
  ],
  products = [],
  online = false,
  isAdmin = false,
  cart = {},
  saved = [],
  orders = [],
  user = "",
  addr = {},
  cat = 0,
  query = "",
  sort = "",
  after = "profile",
  timer;
const go = (s) =>
    location.hash.slice(1) == s ? render() : (location.hash = s),
  ids = () => Object.keys(cart).map(Number),
  sum = () => ids().reduce((t, i) => t + products[i][1] * cart[i], 0),
  qty = () => Object.values(cart).reduce((a, b) => a + b, 0),
  title = (t) => "<h1 class=heading>" + t + "</h1>",
  btn = (t, l) => '<a class=btn href="#' + l + '">' + t + "</a>",
  empty = (t) =>
    "<div class=no><p>" + t + "</p>" + btn("Explore shop", "shop") + "</div>",
  photo = (i) => {
    const [name, , category, , , , image] = products[i];
    const url = image || "/bags/" + (category - 1) * 5 + ".webp";
    return (
      '<div class=photo role=img aria-label="' +
      esc(name) +
      '" style="background-image:url(' +
      esc(url) +
      ');background-size:cover;background-position:center">'
    );
  };
function note(s) {
  toast.textContent = s;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.textContent = ""), 2300);
}
let working = false,
  desired = null;
async function api(url, data) {
  const response = await fetch(
    "/api/" + url,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Shop": "1" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Request failed");
  return result;
}
async function sync() {
  let data = await api("state");
  ({ products, cart, saved, orders, online } = data);
  user = data.user?.name || "";
  isAdmin = !!data.user?.admin;
  addr = { ...orders.find((o) => o.mine), email: data.user?.email || "" };
}
async function act(work) {
  if (working) return;
  working = true;
  document.body.classList.add("busy");
  try {
    await work();
    await sync();
    render(false);
  } catch (e) {
    note(e.message);
    if (location.hash == "#cart" || location.hash == "#checkout") {
      await sync().catch(() => {});
      render(false);
    }
  } finally {
    working = false;
    document.body.classList.remove("busy");
  }
}
function intent(kind, id, n) {
  if (!user) {
    desired = { kind, id, n };
    after = location.hash.slice(1) || "home";
    go("login");
    return;
  }
  act(async () => {
    await api(kind, { id, n });
    if (kind === "cart" && n > (cart[id] || 0)) note("Added to bag");
  });
}
function add(i, d = 1) {
  intent("cart", i, (cart[i] || 0) + d);
}
function save(i) {
  intent("save", i);
}

function fav(i) {
  return (
    '<button aria-label="Save product" aria-pressed="' +
    saved.includes(i) +
    '" onclick="save(' +
    i +
    ')">' +
    icon("heart", saved.includes(i)) +
    "</button>"
  );
}
function grid(list) {
  return list.length
    ? "<div class=grid>" +
        list
          .map((i) => {
            let [name, price, c, stock, sub] = products[i];
            return `<article><div style="position:relative"><a href="#product/${i}" aria-label="${esc(name)}">${photo(i)}</div></a><div style="position:absolute;right:0;top:0">${fav(i)}</div>${!stock || i < 2 ? '<span style="pointer-events:none" class=badge>' + (!stock ? "Sold out" : i ? "New" : "Best seller") + "</span>" : ""}</div><div class="line info"><div class=grow><a href="#product/${i}">${esc(name)}</a><br><small>${esc(sub)}</small></div><button class=circle aria-label="Add to bag" onclick="add(${i})" ${stock ? "" : "disabled"}>${icon("plus")}</button></div><b>${money(price)}</b></article>`;
          })
          .join("") +
        "</div>"
    : '<p>No matches. <button class=link onclick="clearFilters()">Clear filters</button></p>';
}
function clearFilters() {
  shown = 12;
  cat = 0;
  query = sort = "";
  render(false);
}
let shown = 12;
function more() {
  shown += 12;
  document.getElementById("results").innerHTML = results();
}
function results() {
  let list = products
    .map((p, i) => i)
    .filter(
      (i) =>
        products[i][3] >= 0 &&
        (!cat || products[i][2] == cat) &&
        [cats[products[i][2]], ...products[i].slice(0, 6)]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    );
  if (sort)
    list.sort((a, b) => (products[a][1] - products[b][1]) * Number(sort));
  if (!sort && !cat) list.sort((a, b) => (a % 5) - (b % 5) || a - b);
  const count = list.length;
  const visible = list.slice(0, shown);
  return (
    '<p class="muted countline">' +
    visible.length +
    " of " +
    count +
    " bags</p>" +
    grid(visible) +
    (count > shown
      ? `<div class="more"><button class="chip" onclick="more()">Show more bags ↓</button></div>`
      : "")
  );
}
function catalog(home) {
  return (
    (home
      ? `<section class=hero><div><div class=tag>New collection</div><h1>Built for<br>every journey.</h1><p>Everyday bags for work, travel and beyond.</p>${btn("Shop now " + icon("arrow"), "shop")}</div></section>`
      : "") +
    `<div class="line heading"><h2>${home ? "Shop by style" : "All bags"}</h2><div class="row filters">${cats.map((x, i) => `<button class="chip ${cat == i ? "active" : ""}" onclick="shown=12;cat=${i};render(false)">${x}</button>`).join("")}</div></div>${home ? "" : `<div class="row tabs"><input id=searchbox class=grow type=search placeholder="Search bags, colours…" aria-label="Search bags" value="${esc(query)}" oninput="shown=12;query=this.value;document.getElementById('results').innerHTML=results()"><select aria-label="Sort products" onchange="sort=this.value;render(false)"><option value="">Featured</option><option value=1 ${sort == 1 ? "selected" : ""}>Price ↑</option><option value=-1 ${sort == -1 ? "selected" : ""}>Price ↓</option></select></div>`}<div id=results>${results()}</div>`
  );
}
const field = (l, n, v = "", type = "text", extra = "") =>
    `<label>${l}<input required type="${type}" name="${n}" value="${esc(v)}" ${extra}></label>`,
  pair = (a, b) =>
    "<div class=line><span>" + a + "</span><b>" + b + "</b></div>",
  total = () => sum() + (sum() < 499 ? 49 : 0);
function summary() {
  return `<div class=panel><h3>Order summary</h3>${ids()
    .map((i) =>
      pair(
        esc(products[i][0]) + " × " + cart[i],
        money(products[i][1] * cart[i]),
      ),
    )
    .join(
      "",
    )}${pair("Delivery", sum() < 499 ? "₹49" : "Free")}${pair("Total", money(total()))}</div>`;
}
function bag() {
  return (
    title("Shopping bag") +
    (qty()
      ? `<div class=split><div>${ids()
          .map(
            (i) =>
              `<div class=item>${photo(i)}</div><div class=grow><b>${esc(products[i][0])}</b><br><button class=link onclick="add(${i},-cart[${i}])">Remove</button></div><div class=row><button class=circle onclick="add(${i},-1)">−</button>${cart[i]}<button class=circle onclick="add(${i})">+</button></div><b>${money(cart[i] * products[i][1])}</b></div>`,
          )
          .join(
            "",
          )}</div><div class=stack>${summary()}${btn("Checkout " + icon("arrow"), "checkout")}<a href="#shop">Continue shopping</a></div></div>`
      : empty("Your bag is empty."))
  );
}
function account(p) {
  let reg = p === "register",
    profile = p === "profile";
  return `<form class=box onsubmit="event.preventDefault();login(new FormData(this),'${p}')"><h2>${profile ? "My profile" : reg ? "Create account" : "Sign in"}</h2>${reg || profile ? field("Full name", "fullname", user) : ""}${field("Email", "email", addr.email || "", "email", profile ? "readonly" : "autocomplete=email")}${profile ? "" : field("Password", "pass", "", "password", 'minlength=8 maxlength=128 placeholder="At least 8 characters"')}<button class=btn>${profile ? "Save profile" : reg ? "Register" : "Sign in"}</button>${profile ? `<a href="#orders">My orders →</a><button type=button onclick="logout()">Sign out</button>` : `<a href="#${reg ? "login" : "register"}">${reg ? "Already registered? Sign in" : "Create an account"}</a>`}</form>`;
}
function logout() {
  act(async () => {
    await api("logout", {});
    desired = null;
    after = "profile";
    await sync();
    go("home");
  });
}
function login(f, p) {
  act(async () => {
    await api(p === "profile" ? p : "auth/" + p, Object.fromEntries(f));
    await sync();
    if (desired) {
      let { kind, id, n } = desired;
      desired = null;
      await api(kind, { id, n });
    }
    let dest = after;
    after = "profile";
    go(dest);
    note(p === "profile" ? "Profile saved" : "Welcome to ShopNest");
  });
}

function checkout() {
  return (
    title("Checkout") +
    `<div class=split><form class=panel onsubmit="event.preventDefault();place(new FormData(this))"><h3>Delivery address</h3>
${field("Recipient", "fullname", addr.fullname || user)}${field("Mobile number", "phone", addr.phone, "tel", 'pattern="[0-9]{10}" placeholder="10 digits"')}${field("House number and street", "street", addr.street)}${field("City", "city", addr.city)}${field("State", "state", addr.state)}${field("PIN code", "pin", addr.pin, "text", 'pattern="[0-9]{6}" inputmode=numeric')}<label>Payment method<select name=method>${online ? "<option>Cashfree (sandbox, test only)</option>" : ""}<option>Cash on delivery</option></select></label><button class=btn>Place order · ${money(total())}</button></form>${summary()}</div>`
  );
}
let last = "";
function place(f) {
  act(async () => {
    let { id } = await api("orders", {
      ...Object.fromEntries(f),
      total: Math.round(total() * 100),
      items: ids().map((i) => [i, cart[i], products[i][0], products[i][1]]),
    });
    last = id;
    await sync();
    if (f.get("method") === "Cashfree") {
      go("order/" + id);
      await pay(id);
    } else go("success");
  });
}
async function pay(id) {
  let { session } = await api("orders/" + id + "/pay", {});
  if (!session) return;
  if (!window.Cashfree)
    await new Promise((resolve, reject) => {
      let s = document.createElement("script");
      s.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
      s.onload = resolve;
      s.onerror = () =>
        reject(Error("Checkout unavailable. Retry from My orders."));
      document.head.append(s);
    });
  let result = await Cashfree({ mode: "sandbox" }).checkout({
    paymentSessionId: session,
    redirectTarget: "_self",
  });
  if (result?.error)
    throw Error("Payment was not completed. Retry from My orders.");
}
function advance(id, status) {
  act(() => api("orders/" + id + "/advance", { status }));
}
function check(id) {
  act(() => api("orders/" + id + "/check", {}));
}

const stages = ["Confirmed", "Packed", "Shipped", "Delivered"];
function historyView(admin, id) {
  let list = orders.filter((o) => (admin || o.mine) && (!id || o.id === id));
  return (
    title(id ? "Order details" : "Orders") +
    (list.length
      ? list
          .map(
            (o) =>
              `<section class=panel><div class=line><b>#${o.id} · ${esc(o.fullname)}</b><strong>${money(o.amount)}</strong></div><small>${new Date(o.created).toLocaleString("en-IN")} · ${esc(o.phone)}</small>${o.items.map(([i, n, name, price]) => pair(esc(name) + " × " + n, money(n * price))).join("")}<small>${esc(o.street)}, ${esc(o.city)}, ${esc(o.state)} – ${esc(o.pin)}</small>${pair(o.method, o.payment)}${o.payment === "Pending" ? (admin ? "Awaiting payment" : `<p>Payment pending. If the payment failed, retry here. If you already paid, check the status first.</p><button class=btn onclick="check('${o.id}')">Check payment</button><button class=chip onclick="act(()=>pay('${o.id}'))">Pay or retry · Sandbox</button>`) : o.status === "Cancelled" ? "Cancelled" : `<div class=row>${stages.map((s, i) => '<span class="chip ' + (i <= stages.indexOf(o.status) ? "active" : "") + '">' + s + "</span>").join("")}</div>`}${admin ? (stages.includes(o.status) && o.status != "Delivered" ? `<button class=btn onclick="advance('${o.id}','${o.status}')">Mark as ${stages[stages.indexOf(o.status) + 1]}</button>` : "") : id ? btn("All orders", "orders") : btn("View order", "order/" + o.id)}</section><br>`,
          )
          .join("")
      : empty("No orders found."))
  );
}

function edit(i) {
  let p = products[i] || ["", 999, 1, 10, "", ""];
  return `<form class=box onsubmit="event.preventDefault();update(${i},new FormData(this))"><h2>${products[i] ? "Edit" : "Add"} product</h2>${field("Product name", "product", p[0])}<label>Category<select name=c>${cats
    .slice(1)
    .map(
      (c, j) =>
        `<option value=${j + 1} ${p[2] == j + 1 ? "selected" : ""}>${c}</option>`,
    )
    .join(
      "",
    )}</select></label>${field("Price (₹)", "price", p[1], "number", "min=1")}${field("Stock", "stock", p[3], "number", "min=0")}${field("Capacity and colour", "sub", p[4])}${field("Description", "desc", p[5])}<label>Photo (optional, up to 1 MB)<input name=image type=file accept="image/png,image/jpeg,image/webp"></label><button class=btn>Save product</button><a href="#inventory">Cancel</a></form>`;
}
function update(i, f) {
  act(async () => {
    let d = Object.fromEntries(f),
      file = d.image;
    delete d.image;
    if (file.size > 1000000) throw Error("Choose a photo under 1 MB");
    if (file.size)
      d.image = await new Promise((resolve, reject) => {
        let reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    await api("products", { ...d, id: products[i] ? i : null });
    await sync();
    go("inventory");
  });
}
function removeItem(id) {
  if (confirm("Remove this product?"))
    act(() => api("products", { id, remove: true }));
}

function adminPage(p, i) {
  let live = products.filter((x) => x[3] >= 0);
  return (
    `<div class="row heading"><b>Admin</b><a class=chip href="#admin">Dashboard</a><a class=chip href="#inventory">Inventory</a><a class=chip href="#manage">Orders</a></div>` +
    (p == "manage"
      ? historyView(true)
      : p == "edit"
        ? edit(i)
        : p == "admin"
          ? title("Store overview") +
            "<div class=grid>" +
            [
              [
                "Paid sales",
                money(
                  orders.reduce(
                    (t, o) => t + (o.payment == "Paid" ? o.amount : 0),
                    0,
                  ),
                ),
              ],
              ["Orders", orders.length],
              ["Products", live.length],
              ["Units in stock", live.reduce((t, x) => t + x[3], 0)],
            ]
              .map(
                ([k, v]) =>
                  "<div class=panel>" + k + "<b class=stat>" + v + "</b></div>",
              )
              .join("") +
            "</div><br>" +
            btn("Manage orders", "manage")
          : `<div class=line><h2>Inventory</h2>${btn("Add product", "edit/" + products.length)}</div>` +
            products
              .map(([name, price, c, n], j) =>
                n < 0
                  ? ""
                  : `<div class=item>${photo(j)}</div><div class=grow><b>${esc(name)}</b><br>${money(price)} · ${n} in stock</div><a class=chip href="#edit/${j}">Edit</a><button class=danger onclick="removeItem(${j})">Delete</button></div>`,
              )
              .join(""))
  );
}
function render(top = true) {
  let [p, id] = (location.hash.slice(1) || "home").split("/"),
    i = Number(id);
  if (top) window.scrollTo(0, 0);
  if (["checkout", "orders", "profile", "order"].includes(p) && !user) {
    after = p === "order" ? "orders" : p;
    p = "login";
  }
  if (p === "checkout" && !qty()) p = "cart";

  document.querySelector("header").innerHTML =
    `<a class=logo href="#home">${icon("logo")}ShopNest</a><nav>${[["home", "Home"], ["shop", "Shop"], ["orders", "My orders"], ...(isAdmin ? [["admin", "Admin"]] : [])].map(([k, v]) => `<a class="${p == k ? "on" : ""}" href="#${k}">${v}</a>`).join("")}</nav><div class=actions><a aria-label="Search" href="#search">${icon("search")}</a><button aria-label="Toggle theme" onclick="document.body.classList.toggle('dark')">${icon("moon")}</button><a aria-label="Saved" href="#saved">${icon("heart", saved.length)}</a><a aria-label="Profile" href="#profile">${icon("user")}</a><a aria-label="Shopping bag" href="#cart">${icon("bag")}<span class=count>${qty()}</span></a></div>`;
  let out = "";
  if (["home", "shop", "search"].includes(p)) out = catalog(p == "home");
  else if (p == "product" && products[i]?.[3] >= 0) {
    let [n, v, c, s, sub, d] = products[i];
    out = `<div class=heading><a href="#shop">← All bags</a> / ${cats[c]}</div><div class="split detail">${photo(i)}</div><div class="stack details"><span class=tag>${cats[c]}</span><h1>${esc(n)}</h1><small>${esc(sub)}</small><h2>${money(v)}</h2><p>${esc(d)}</p><b>${s ? s + " in stock" : "Sold out"}</b><div class=row><button class="btn grow" onclick="add(${i})" ${s ? "" : "disabled"}>Add to bag</button>${fav(i)}</div>${btn("View bag", "cart")}<small>Free shipping from ₹499 · Standard delivery in 3–5 days</small></div></div>`;
  } else if (p == "saved")
    out =
      title("Saved bags") +
      (saved.length ? grid(saved) : empty("Tap a heart to save a bag."));
  else if (p == "cart") out = bag();
  else if (["profile", "register", "login"].includes(p)) out = account(p);
  else if (p == "checkout") out = checkout();
  else if (p == "success" && orders.length)
    out =
      "<div class=box><h2>Order confirmed</h2><p>Order #" +
      (last || orders[0].id) +
      "</p>" +
      btn("Track order", "order/" + (last || orders[0].id)) +
      btn("Continue shopping", "shop") +
      "</div>";
  else if (p == "orders" || p == "order") out = historyView(false, id);
  else if (["admin", "inventory", "manage", "edit"].includes(p))
    out = isAdmin ? adminPage(p, i) : empty("Admin access required");
  else out = empty("This page is unavailable.");
  main.innerHTML = out;
  if (cat && document.querySelector(".filters .active")) {
    const el = document.querySelector(".filters .active");
    el.parentElement.scrollLeft =
      el.offsetLeft - el.parentElement.offsetLeft - 40;
  }
  if (p == "search" && top) document.querySelector("#searchbox").focus();
}
async function load() {
  try {
    await sync();
    let id = location.hash.split("/")[1];
    if (
      location.hash.startsWith("#order/") &&
      orders.some((o) => o.id === id && o.payment === "Pending") &&
      orders.some((o) => o.id === id && o.mine) &&
      !working
    ) {
      await api("orders/" + id + "/check", {}).catch(() =>
        note("Payment verification pending"),
      );
      await sync();
    }
    render();
  } catch (e) {
    main.innerHTML = empty("Unable to load the store. Refresh to retry.");
    note(e.message);
  }
}
onhashchange = () => {
  shown = 12;
  cat = 0;
  query = sort = "";
  load();
};
load();
