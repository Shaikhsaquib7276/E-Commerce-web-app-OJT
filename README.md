# ShopNest

A single-store OJT project built with HTML, CSS, vanilla JavaScript, Express 5 and SQLite. Four starter products are inserted on first launch. Store data lives in the server database and survives restarts.

## Run locally on Windows, macOS or Linux

Install Node.js 24 LTS with npm. Open a terminal in the folder containing package.json.

```sh
npm ci
npm start
```

Open http://localhost:3000. No database installation or API keys are required for cash on delivery. Register through the profile icon with an email and a password of at least eight characters. Use fictional delivery details during demonstrations. The server saves actual orders in this store, but no courier or email service is connected.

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

Run `npm test`. Tests use a temporary database and mocked provider responses. They never call the payment gateway. Prices are stored in integer paise. Products use whole rupees. Shipping is ₹49 below ₹499, otherwise free.

Use one server instance with a persistent writable DATA_DIR. For Render use a persistent disk mounted at /var/data and set DATA_DIR=/var/data. An ephemeral filesystem loses data on redeploy. Back up the SQLite database including its WAL using a SQLite-aware backup. The database contains customer details, salted password hashes and order history. Never commit it.

The project is intended for coursework. Before public sales, review HTTPS, proxy-aware rate limits, account recovery, backups, privacy, payment reconciliation, refunds and fulfillment. Product images are limited to 1 MB each and stored in SQLite for a small catalog. There is no live payment mode.

## Files

- server.js — Express routes, sessions, inventory transactions, payment verification and admin command
- public/ — responsive storefront and admin screens, theme toggle and local imagery
- catalog.json — initial products
- test.js — integration tests
