// ── Marketplace (stocked manually by the admin) ─────────────────────────────
// There is NO supplier / provider API here any more. Every product on the
// customers' Products page is a log the admin added by hand in
// Admin Panel -> Add logs (see lib/vault-logs.js). This module holds the shared
// order, wallet, refund and delivery machinery those hand-added logs are sold
// through, plus the Products page endpoints.
//
// (The only provider API left on the whole site is BenOTP for SMS numbers - lib/benotp.js.)
//
// .env:
//   ADMIN_ALERT_EMAIL=you@example.com   (where "order needs attention" emails are sent)
//
// ── DELIVERY GUARANTEE ──────────────────────────────────────────────────────
//   1. An order record is written BEFORE the customer is charged, and carries a
//      client-supplied idempotency ref, so a double-tap or a retry after a
//      dropped connection returns the SAME order instead of charging again.
//   2. The moment the stock is taken, the details are saved to the order AND to
//      the customer's purchases (both with retries).
//   3. If anything definite goes wrong (e.g. sold out in the same instant) the
//      customer is refunded automatically, once only.
//   4. A background reconciler re-syncs any delivered order whose details did
//      not reach the customer's purchases, and flags orders stuck in "pending".

const crypto = require('crypto');
const { openRef } = require('./opaque-ref');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function withRetry(fn, tries = 3, delayMs = 250) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries - 1) await sleep(delayMs * (i + 1)); }
  }
  throw last;
}

function register(app, deps) {
  const { mongoose, User, Transaction, auth, anyAdminAuth, sendAdminEmail } = deps;
  // Hooks filled in by lib/vault-logs.js (the logs the admin adds by hand).
  const hooks = deps.hooks || {};

  // ── Models ────────────────────────────────────────────────────────────────
  const cfgSchema = new mongoose.Schema({
    key: { type: String, default: 'main', unique: true },
    market1Enabled: { type: Boolean, default: true },
    market1MaintenanceMessage: { type: String, default: 'The marketplace is under maintenance. Please check back shortly.' },
    market2Enabled: { type: Boolean, default: true },
    maintenanceMessage: { type: String, default: 'This marketplace is under maintenance. Please check back shortly.' },
    alertEmail: { type: String, default: '' }
  });
  const Market2Config = mongoose.models.Market2Config || mongoose.model('Market2Config', cfgSchema);

  const orderSchema = new mongoose.Schema({
    ref: { type: String, unique: true, required: true },            // idempotency key
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    userEmail: String,
    productId: Number,
    productName: String,
    title: String,
    quantity: Number,
    unitSell: Number,
    sellTotal: Number,
    costTotal: Number,
    profit: Number,
    status: { type: String, default: 'pending', index: true },     // pending | delivered | partial | review | failed | refunded
    debited: { type: Boolean, default: false },
    refunded: { type: Boolean, default: false },
    refundedAmount: { type: Number, default: 0 },
    supplierOrderId: String,
    keys: [String],
    deliverySynced: { type: Boolean, default: false },              // details are in the customer's purchases
    txRecorded: { type: Boolean, default: false },
    note: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now, index: true },
    updatedAt: { type: Date, default: Date.now }
  });
  const Market2Order = mongoose.models.Market2Order || mongoose.model('Market2Order', orderSchema);

  async function getCfg() {
    let c = await Market2Config.findOne({ key: 'main' });
    if (!c) c = await Market2Config.create({ key: 'main' });
    return c;
  }

  async function alertAdmin(subject, text) {
    try {
      const cfg = await getCfg();
      await sendAdminEmail(cfg.alertEmail || process.env.ADMIN_ALERT_EMAIL, subject, text);
    } catch (e) { console.error('[Market] admin alert failed:', e.message); }
  }

  // ── Delivery helpers ──────────────────────────────────────────────────────
  const toKeyText = (k) => {
    if (k == null) return '';
    if (typeof k === 'string') return k.trim();
    if (typeof k !== 'object') return String(k);
    const v = k.key ?? k.credential ?? k.details ?? k.detail ?? k.value ?? k.data ?? k.login ?? k.log ?? k.text ?? k.account ?? k.content;
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) return v.map(toKeyText).filter(Boolean).join('\n');
    const clean = Object.fromEntries(Object.entries(k).filter(([, x]) => x !== null && x !== undefined && x !== ''));
    try { return JSON.stringify(clean); } catch { return ''; }
  };

  // Put the details into the customer's purchases + ledger. Idempotent: safe to
  // call any number of times for the same order (never duplicates).
  async function deliverToUser(orderId) {
    const o = await Market2Order.findById(orderId);
    if (!o || !o.keys || !o.keys.length || !['delivered', 'partial'].includes(o.status)) return false;
    if (!o.deliverySynced) {
      const paid = o.sellTotal;
      await User.updateOne(
        { _id: o.userId, 'purchaseDetails.logId': { $ne: o._id } },
        { $push: { purchaseDetails: {
          logId: o._id, logTitle: o.title, logType: 'log', source: 'market2',
          logDetails: o.keys.join('\n'), pricePaid: paid, purchasedAt: o.createdAt || new Date()
        } } });
      await Market2Order.updateOne({ _id: o._id }, { $set: { deliverySynced: true, updatedAt: new Date() } });
    }
    if (!o.txRecorded) {
      const claimed = await Market2Order.findOneAndUpdate({ _id: o._id, txRecorded: false }, { $set: { txRecorded: true } });
      if (claimed) {
        try {
          await Transaction.create({ userId: o.userId, type: 'purchase', amount: o.sellTotal, description: `Bought ${o.title}`, status: 'success' });
        } catch (e) {
          await Market2Order.updateOne({ _id: o._id }, { $set: { txRecorded: false } }).catch(() => {});
          console.error('[Market] ledger entry failed (will retry):', e.message);
        }
      }
    }
    return true;
  }

  // Refund once and only once per order.
  async function refundOrder(orderId, amount, note, finalStatus) {
    const claimed = await Market2Order.findOneAndUpdate(
      { _id: orderId, refunded: false }, { $set: { refunded: true, updatedAt: new Date() } }, { new: true });
    if (!claimed) return false;
    try {
      await withRetry(() => User.updateOne({ _id: claimed.userId }, { $inc: { balance: amount } }), 4, 300);
    } catch (e) {
      await Market2Order.updateOne({ _id: orderId }, { $set: { refunded: false } }).catch(() => {});
      throw e;
    }
    const set = { refundedAmount: amount, updatedAt: new Date(), note: note || '' };
    if (finalStatus) set.status = finalStatus;
    await Market2Order.updateOne({ _id: orderId }, { $set: set });
    try { await Transaction.create({ userId: claimed.userId, type: 'refund', amount, description: `Refund - ${claimed.title}`, status: 'success' }); } catch (e) { /* ledger is best-effort */ }
    return true;
  }

  const customerView = (o) => ({
    orderId: String(o._id), ref: o.ref, status: o.status, title: o.title, quantity: o.quantity,
    amountPaid: Math.max(0, (o.sellTotal || 0)), keys: o.keys || [], createdAt: o.createdAt
  });

  // ── Public ────────────────────────────────────────────────────────────────
  app.get('/api/market/status', async (req, res) => {
    try {
      const c = await getCfg();
      res.set('Cache-Control', 'no-store');
      res.json({ market1Enabled: c.market1Enabled !== false, maintenanceMessage: c.market1MaintenanceMessage || 'The marketplace is under maintenance. Please check back shortly.' });
    } catch (e) {
      res.status(500).json({ market1Enabled: true, maintenanceMessage: 'Marketplace status is temporarily unavailable.' });
    }
  });

  app.get('/api/market2/status', async (req, res) => {
    try { const c = await getCfg(); res.json({ market2Enabled: c.market2Enabled, maintenanceMessage: c.maintenanceMessage }); }
    catch (e) { res.json({ market2Enabled: true, maintenanceMessage: '' }); }
  });

  // The Products page list = the logs the admin added by hand (nothing comes from any supplier).
  async function buildProductList() {
    let own = [];
    try { if (hooks.ownProducts) own = await hooks.ownProducts(); } catch (e) { console.error('[Market] own logs failed:', e.message); throw e; }
    own.forEach((o, i) => { o.id = i; });
    return own;
  }

  app.get('/api/market2/products', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      res.json(await buildProductList());
    } catch (e) { res.status(502).json({ error: 'Could not load the marketplace right now. Please try again.' }); }
  });

  // Category list for the menu drawer + the search panel (same hand-added logs).
  app.get('/api/vault/products', auth, async (req, res) => {
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.json([]);
      res.json(await buildProductList());
    } catch (e) { res.json([]); }
  });
  app.get('/api/vault/products/categories', auth, async (req, res) => {
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.json([]);
      const list = await buildProductList();
      res.json([...new Set(list.map(p => p.category).filter(Boolean))].sort().map(name => ({ name })));
    } catch (e) { res.json([]); }
  });

  // The customer's own orders (details included) - a second place, besides My Purchases,
  // where what they bought can always be recovered.
  app.get('/api/market2/orders', auth, async (req, res) => {
    try {
      const q = { userId: req.user._id };
      if (req.query.ref) q.ref = String(req.query.ref).slice(0, 80);
      const orders = await Market2Order.find(q).sort({ createdAt: -1 }).limit(req.query.ref ? 1 : 50).lean();
      res.json(orders.map(customerView));
    } catch (e) { res.status(500).json({ error: 'Could not load your orders.' }); }
  });

  // Buying: only logs the admin added by hand exist. The actual sale lives in lib/vault-logs.js (hooks.ownBuy).
  app.post('/api/market2/buy', auth, async (req, res) => {
    try {
      const c = await getCfg();
      if (!c.market2Enabled) return res.status(503).json({ error: c.maintenanceMessage, maintenance: true });
      let ownId = '';
      try { ownId = String(openRef('market2:rlog', String(req.body?.productId || ''), process.env.JWT_SECRET).id || ''); } catch (_) {}
      if (!ownId || !hooks.ownBuy) return res.status(404).json({ error: 'This product is not available.' });
      return await hooks.ownBuy(req, res, ownId);
    } catch (e) {
      console.error('[Market] buy error:', e);
      if (!res.headersSent) res.status(500).json({ error: 'Purchase failed. If you were charged, your details will appear in Orders - otherwise nothing was taken.' });
    }
  });

  // ── Reconciler: never leave a paid order undelivered ──────────────────────
  async function reconcile() {
    try {
      const unsynced = await Market2Order.find({
        status: { $in: ['delivered', 'partial'] }, 'keys.0': { $exists: true },
        $or: [{ deliverySynced: false }, { txRecorded: false }]
      }).limit(50);
      for (const o of unsynced) { await deliverToUser(o._id).catch(e => console.error('[Market] reconcile deliver failed:', e.message)); }

      const stale = await Market2Order.find({ status: 'pending', createdAt: { $lt: new Date(Date.now() - 10 * 60 * 1000) } }).limit(50);
      for (const o of stale) {
        const r = await Market2Order.updateOne({ _id: o._id, status: 'pending' }, { $set: { status: 'review', note: 'Order was interrupted (server restart or crash) - check it and deliver or refund.', updatedAt: new Date() } });
        if (r.modifiedCount) alertAdmin('Marketplace: interrupted order', `Order ${o._id} for ${o.userEmail} (${o.title}) was interrupted and needs your attention.`);
      }
    } catch (e) { console.error('[Market] reconcile error:', e.message); }
  }
  setTimeout(() => { reconcile(); setInterval(reconcile, 2 * 60 * 1000); }, 15000);

  // ── Admin ─────────────────────────────────────────────────────────────────
  app.get('/api/admin/market2/config', anyAdminAuth, async (req, res) => {
    const c = await getCfg();
    res.json(c.toObject());
  });
  app.put('/api/admin/market2/config', anyAdminAuth, async (req, res) => {
    const c = await getCfg(); const b = req.body || {};
    if (typeof b.market1Enabled === 'boolean') c.market1Enabled = b.market1Enabled;
    if (typeof b.market1MaintenanceMessage === 'string') c.market1MaintenanceMessage = b.market1MaintenanceMessage.slice(0, 300);
    if (typeof b.market2Enabled === 'boolean') c.market2Enabled = b.market2Enabled;
    if (typeof b.maintenanceMessage === 'string') c.maintenanceMessage = b.maintenanceMessage.slice(0, 300);
    if (typeof b.alertEmail === 'string') c.alertEmail = b.alertEmail.trim().slice(0, 200);
    await c.save();
    res.json({ ok: true });
  });
  app.get('/api/admin/market2/orders', anyAdminAuth, async (req, res) => {
    const orders = await Market2Order.find({}).sort({ createdAt: -1 }).limit(200).select('-keys').lean();
    const attention = await Market2Order.find({ $or: [{ status: 'review' }, { status: 'pending', createdAt: { $lt: new Date(Date.now() - 2 * 60 * 1000) } }, { status: { $in: ['delivered', 'partial'] }, deliverySynced: false }] })
      .sort({ createdAt: -1 }).limit(100).select('-keys').lean();
    const agg = await Market2Order.aggregate([
      { $match: { status: { $in: ['delivered', 'partial'] } } },
      { $group: { _id: null, sales: { $sum: '$sellTotal' }, cost: { $sum: '$costTotal' }, profit: { $sum: '$profit' }, count: { $sum: 1 } } }]);
    res.json({ orders, attention, totals: agg[0] || { sales: 0, cost: 0, profit: 0, count: 0 } });
  });
  app.get('/api/admin/market2/orders/:id/keys', anyAdminAuth, async (req, res) => {
    const o = await Market2Order.findById(req.params.id).lean().catch(() => null);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    res.json({ keys: o.keys || [], status: o.status, userEmail: o.userEmail });
  });
  // Deliver details by hand (for an order held for review).
  app.post('/api/admin/market2/orders/:id/deliver', anyAdminAuth, async (req, res) => {
    try {
      const raw = Array.isArray(req.body?.keys) ? req.body.keys : String(req.body?.keys || '').split(/\r?\n/);
      const keys = raw.map(toKeyText).filter(Boolean);
      if (!keys.length) return res.status(400).json({ error: 'Paste at least one item (one per line).' });
      const o = await Market2Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found' });
      if (o.refunded) return res.status(400).json({ error: 'This order was already refunded.' });
      if (o.status === 'delivered' && o.deliverySynced) return res.status(400).json({ error: 'This order was already delivered.' });
      await Market2Order.updateOne({ _id: o._id }, { $set: { status: 'delivered', keys, costTotal: 0, profit: o.sellTotal || 0, note: 'Delivered manually by admin.', updatedAt: new Date() } });
      await deliverToUser(o._id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/market2/orders/:id/refund', anyAdminAuth, async (req, res) => {
    try {
      const o = await Market2Order.findById(req.params.id);
      if (!o) return res.status(404).json({ error: 'Order not found' });
      if (o.status === 'delivered' && o.deliverySynced) return res.status(400).json({ error: 'The customer already received this order.' });
      if (!o.debited) return res.status(400).json({ error: 'This customer was never charged for this order.' });
      const ok = await refundOrder(o._id, o.sellTotal, 'Refunded by admin.', 'refunded');
      if (!ok) return res.status(400).json({ error: 'Already refunded.' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/market2/orders/:id/resync', anyAdminAuth, async (req, res) => {
    try { res.json({ ok: await deliverToUser(req.params.id) }); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // What lib/vault-logs.js needs to sell hand-added logs through the same order/refund/delivery machinery.
  return { Market2Order, deliverToUser, refundOrder, getCfg, alertAdmin, withRetry, customerView };
}

module.exports = { register };
