# Kent Social Hub

Get your numbers & logs. Fast, safe and affordable! (KentSocialHub.com)

- Start: `npm install && npm start`
- Site name, colours, WhatsApp and domain are in `site.config.js` (or the BRAND_* environment variables).
- Payment/transaction prefix: `KSH` (old `LVT` bank narrations are still matched).

## Business tools (admin) and customer extras
- Admin Panel -> **Business tools**: money dashboard, provider balances, stuck/failed orders with one-click refund,
  customer lookup (credit/debit/restrict), activity + price-change history, CSV export.
- Customers get a notification bell, a search/favourites/recent panel, low-balance and price-changed pop-ups, and "Buy again" in order history.

## SMS Numbers provider (lib/benotp.js)
Set these in your Render environment (never in the code):
- `BENOTP_API_KEY` (required)
- `BENOTP_MARKUP_PERCENT` (optional, % added to the provider's SMS-number price; default 0)
- `BENOTP_PRICE_MULTIPLIER` (optional, e.g. 1600 if the provider prices are in USD; default 1)
- `BENOTP_NUMBER_TTL_MIN` (optional, minutes to wait for an SMS before auto-cancel + refund; default 20)

Check the connection (admin logged in): `GET /api/vault/admin/benotp-test` shows the provider's raw answers.

## Deposits — Flutterwave, Paystack, Kuropay (Korapay)
Set the keys in your Render environment (never in the code), then switch each gateway ON/OFF in
**Admin Panel → Payment methods**. Only gateways that are ON *and* have their keys set appear on the customer Deposit page.
- Flutterwave: `FLW_V3_SECRET_KEY`, `FLW_SECRET_HASH`
- Paystack: `PAYSTACK_SECRET_KEY`
- Kuropay: `KORAPAY_SECRET_KEY` (optional `KORAPAY_ALLOW_USD=true`)
- `SITE_URL` must be your live https address (used for payment return links).

Webhook URLs to paste in each dashboard (also shown in the admin panel):
`/api/webhooks/flutterwave`, `/api/webhooks/paystack`, `/api/webhooks/korapay`.
Every payment reference and name uses the site name / `KSH` prefix from `site.config.js`.

## Control room (Admin Panel -> Control room) - lib/ops.js
- **Maintenance switch:** close the whole site, or only deposits / orders / SMS numbers, with a message. Webhooks, payment callbacks and the admin panel keep working.
- **Payment tools:** per-method (payment link, bank transfer) min/max deposit limits in naira, plus a Test connection button for Flutterwave, Paystack and Kuropay.
- **Daily summary email:** deposits, sales, orders needing attention, provider balances. Needs `RESEND_API_KEY`; the address is set in the Control room (or `ADMIN_ALERT_EMAIL`).
- **Backup:** owner-only download of all data (passwords and secret keys left out).
- **Rate limits:** deposit creation (12 / 10 min), purchases (40 / min), staff login (10 failed / 15 min), plus the existing login limits.
- Customers: `GET /api/user/deposit-history` feeds a "Recent deposits" list on the Deposit page.

## Marketplace (Products page) - stocked by hand, NO provider API
Every manual product customers see is a log you add yourself in **Admin Panel -> Marketplace stock (Add logs)**: name, category,
price, optional logo, description, type, and the stock pasted one item per line. Customers buy it with their wallet and the
item is delivered instantly (and kept in Orders). Nothing is fetched from, or bought from, any supplier.
`BENOTP_PRODUCTS_*` settings are no longer used and can be deleted from Render.

## API Marketplace (RakibSocials) - lib/rakib-market.js
Sold alongside the manual stock on the same Products page. Customers see both; each purchase is tagged in admin as **API** (bought from RakibSocials) or **Manual** (your own stock).
- Set `RAKIB_API_KEY` in Render (or paste it in Admin -> API Marketplace (Rakib)). Optional: `RAKIB_BASE_URL`, `RAKIB_LOW_BALANCE_NGN`, `RAKIB_DEFAULT_MARKUP_NGN`, `ADMIN_ALERT_EMAIL`.
- A product only appears to customers once you set your price (or leave it on auto = API cost + markup) and it is switched on.
- Orders with an unclear outcome are held for review and the admin is emailed; keys are never lost (see the comments at the top of lib/rakib-market.js).
Logos for products come from **Admin -> SMS numbers prices & product logos -> Product logos (by name)** or the logo you upload per log.

## Providers
Provider APIs: **BenOTP** for SMS numbers, and **RakibSocials** for the API Marketplace (see above). Manual products are never bought from an API.
SMS numbers that receive no code are refunded automatically.

## Design system (Kent Social Hub)
Taken from the brand banner (`public/img/kent-banner.png`, web copy `kent-banner-1200.jpg`).
Deep black-navy `#040A1C` (page), `#0A1633` (cards), `#0F1F45` (inputs/boxes), border `#1D3366`/`#2A4590`,
Electric Blue `#1A64E6` (buttons, white text = 5.2:1), Cyan `#2DC8FF` (highlights/links), text `#F4F8FF`, muted `#A8B9DE`,
success `#34D6A0`, error `#FF7A8A`; font Inter. White text is only ever placed on deep blue; light text on dark cards.
Customer pages: `public/vault/vault.css` and `public/vault/home.html`. Admin panel: `public/css/admin-customer-theme.css` (loads last).
Logo/icons are cropped from the banner's SIM-card graphic (`public/vault/vault-logo.png`, `public/favicon*.png`, `public/img/vault-*.png`).
