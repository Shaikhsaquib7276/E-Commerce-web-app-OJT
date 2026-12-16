# ShopNest — MongoDB edition

A college OJT storefront built with HTML, CSS, vanilla JavaScript, Express 5 and the native MongoDB driver. Includes 50 sample bags with distinct local WebP images. The ten categories are Handbags, Shopping, Trolleys, Backpacks, Travel, Hiking, Slings, Laptop, Gym and School.

## Local setup

Install Node.js 24 LTS and MongoDB Community Server 7 or 8. Compass alone is a database viewer. Open two terminals in the folder containing package.json.

**Terminal 1**

```sh
npm ci
npm run db
```

Wait for “Local MongoDB ready” and leave this window running. On Windows the helper checks the default MongoDB installation folder. For a custom location, set the PowerShell environment variable `$env:MONGOD_PATH='D:\MongoDB\bin\mongod.exe'` before starting it. The helper runs a separate localhost-only replica set rs0 on port 27018 for transactional checkout, without modifying the standard service on 27017. Data stays under data/local-rs. Keep this development database on a trusted machine.

**Terminal 2**

```sh
npm start
```

Open http://localhost:3000 and use the profile icon to register. You can inspect the database in Compass using `mongodb://127.0.0.1:27018/shopnest?replicaSet=rs0`. Use fictional addresses for testing. Cash on delivery works without provider credentials. No courier or email service is connected. Stop the web server before stopping the database with Ctrl+C.

## Switch to MongoDB Atlas later

1. Create an Atlas cluster and a dedicated database user with read/write access to shopnest. Allow your computer or app host IP on the Atlas access list.
2. Copy .env.example to .env in the project folder. In PowerShell use `Copy-Item .env.example .env` if .env does not already exist.
3. Set MONGODB_URI to your Atlas driver connection string with the username and encoded password. Keep MONGODB_DB=shopnest. Never commit or share .env.
4. Stop the local web server. Run `npm run seed` and then `npm start`. The app seeds on startup too. Each sample uses insert-only upserts so existing product changes and stock survive. Atlas does not need the local database helper.
5. Each database starts independently. To keep existing MongoDB users and orders, use MongoDB Database Tools to migrate the full shopnest database to an empty Atlas database before seeding. The old SQLite data is not imported. Product photos for the sample catalog ship in public/bags and must remain with the server. Uploaded photos are stored in MongoDB.

## Admin access

Register a separate account you control. Stop the server with Ctrl+C. Run the following with that exact email, then restart.

```sh
node server.js admin owner@example.com
npm start
```

Refresh the page while signed in to the promoted account. Open Admin to view totals, manage stock and photos, and move orders through Confirmed, Packed, Shipped and Delivered. Only mark a cash order delivered after collecting payment. Use a separate browser profile for a customer account. There is no default admin or public role selection. Emails are unverified, so create the owner account yourself before exposing the server.

## Cashfree sandbox

1. Copy .env.example to .env. Keep this file private. Set CASHFREE_ID and CASHFREE_SECRET to your Payments sandbox credentials.
2. Set PUBLIC_URL to the HTTPS origin where this Express server is accessible, without a path. Access the shop through that origin. Use a domain approved for Cashfree checkout.
3. Set the payment webhook to the same origin followed by /api/webhook. Enable payment success and failure notifications. Restart the server.
4. Select Cashfree (sandbox, test only) at checkout. Use Cashfree test payment details. Return to My orders to check payment or retry a failed attempt. A browser redirect alone never confirms payment. The server verifies Cashfree order ID, amount, currency and PAID status. Webhooks require the signature for the raw payload.
5. Check both the dashboard and your order after a test. Sandbox transactions do not collect real money. The API endpoint and browser SDK mode are intentionally fixed to sandbox.

Order creation reserves stock and clears the bag. Unstarted payment reservations are released after about 31 minutes. For started checkouts the server checks provider status every minute after the reservation window and returns stock on confirmed expiry or termination. Failed verification leaves the reservation pending for reconciliation. Check provider records before making manual corrections.

## Tests and storage

Start the local database in terminal 1. Run `npm test` in terminal 2. Tests use a random temporary database on the local replica set and mock Cashfree. They check access controls, checkout, webhook signatures, reservation release, inventory, all 50 images, repeat seeding and concurrent orders. TEST_MONGODB_URI can point to an isolated test replica set. Keep it separate from production.

The users collection includes the cart and wishlist. Products, orders and sessions have separate collections. A meta counter generates new product IDs. Prices use integer paise, product entry uses whole rupees. Shipping costs ₹49 below ₹499. Database sessions expire after seven days.

The project is intended for coursework. Before public sales, review HTTPS, proxy-aware rate limits, account recovery, backups, privacy, payment reconciliation, refunds and fulfillment. Product images are limited to 1 MB each and stored in MongoDB for a small catalog. There is no live payment mode.

## Files

- local.js — local MongoDB process helper
- server.js — Express routes, sessions, inventory transactions, payment verification and admin command
- public/ — responsive storefront and admin screens, theme toggle and local imagery
- catalog.json — 50 initial products
- test.js — integration tests
