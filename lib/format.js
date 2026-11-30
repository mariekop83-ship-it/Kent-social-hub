// ── Format products ───────────────────────────────────────────────────────
// Admin-made digital products (email + password, delivery link, or tutorial
// video) sold from the customer wallet.
//
// Money and stock rules:
//   - Limited stock: the stock is claimed with one atomic findOneAndUpdate that
//     only matches while stock > 0, so concurrent buyers can never oversell.
//   - The wallet is then debited with one atomic findOneAndUpdate that only
//     matches while balance >= price (same pattern as /api/logs/buy).
//   - If any later step fails, undo() refunds the wallet, restores the stock
//     and removes the purchase record, so a customer is never charged for
//     nothing and stock is never lost.
//
// Delivery data is copied into each FormatPurchase at purchase time. Hiding or
// deleting a product never changes what a customer already bought.
//
// .env: uses JWT_SECRET for the credential encryption key (same as lib/rakib-market.js).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const DELIVERY_TYPES = ['email_password', 'link', 'tutorial_video'];
const STOCK_TYPES = ['limited', 'unlimited'];
const LOGO_MAX_BYTES = 5 * 1024 * 1024;
const VIDEO_MAX_BYTES = 100 * 1024 * 1024;
const IMAGE_TYPES = { 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/gif': ['.gif'] };
const VIDEO_TYPES = { 'video/mp4': ['.mp4'], 'video/quicktime': ['.mov'], 'video/webm': ['.webm'] };
const VIDEO_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com',
  'vimeo.com', 'player.vimeo.com', 'res.cloudinary.com']);
const LOCAL_UPLOAD_RE = /^\/uploads\/format_[A-Za-z0-9_.-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function register(app, deps) {
  const { mongoose, User, Transaction, auth, adminAuth, makeStorage } = deps;

  // ── Helpers ─────────────────────────────────────────────────────────────
  const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || '')) && String(new mongoose.Types.ObjectId(String(v))) === String(v);
  const encryptionKey = () => crypto.createHash('sha256').update(String(process.env.JWT_SECRET || 'provider-config-key')).digest();
  function encryptSecret(value) { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv); const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]); return 'v1:' + iv.toString('hex') + ':' + cipher.getAuthTag().toString('hex') + ':' + encrypted.toString('hex'); }
  function decryptSecret(value) { try { const p = String(value || '').split(':'); if (p.length !== 4 || p[0] !== 'v1') return ''; const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(p[1], 'hex')); decipher.setAuthTag(Buffer.from(p[2], 'hex')); return Buffer.concat([decipher.update(Buffer.from(p[3], 'hex')), decipher.final()]).toString('utf8'); } catch (e) { return ''; } }

  // Only https:// links with no embedded credentials. Rejects http:, javascript:, data:, etc.
  function httpsUrl(v, max = 2048) {
    const s = String(v == null ? '' : v).trim();
    if (!s || s.length > max) return null;
    let u; try { u = new URL(s); } catch (e) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  }
  // Tutorial video: YouTube, Vimeo, Cloudinary (https) or a file this server stored for Format.
  function videoUrl(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    if (LOCAL_UPLOAD_RE.test(s)) return s;
    const u = httpsUrl(s);
    if (!u) return null;
    return VIDEO_HOSTS.has(new URL(u).hostname.toLowerCase()) ? u : null;
  }
  const toBool = (v) => v === true || v === 'true' || v === '1' || v === 'on' || v === 1;

  function filesOf(req) {
    const f = req.files || {};
    return { logo: (f.logo || [])[0] || null, video: (f.video || [])[0] || null };
  }
  // Removes an upload that was not used (validation failed). Cloudinary files are left alone.
  function discardFiles(files) {
    Object.values(files || {}).forEach(file => {
      if (!file || !file.path || /^https?:\/\//i.test(file.path)) return;
      fs.unlink(file.path, () => {});
    });
  }
  // Public URL for a stored upload: Cloudinary gives an https URL, local disk gives /uploads/<file>.
  const publicUploadUrl = (file) => (/^https?:\/\//i.test(file.path || '') ? file.path : '/uploads/' + file.filename);

  // ── Upload (logo or tutorial video) ─────────────────────────────────────
  const formUpload = multer({
    storage: makeStorage('format', 'auto'),
    limits: { fileSize: VIDEO_MAX_BYTES, files: 2, fields: 40 },
    fileFilter(req, file, cb) {
      const ext = path.extname(String(file.originalname || '')).toLowerCase();
      if (file.fieldname === 'logo') {
        const ok = IMAGE_TYPES[file.mimetype] && IMAGE_TYPES[file.mimetype].includes(ext);
        return ok ? cb(null, true) : cb(new Error('Logo must be a JPG, PNG, WEBP or GIF image.'));
      }
      if (file.fieldname === 'video') {
        const ok = VIDEO_TYPES[file.mimetype] && VIDEO_TYPES[file.mimetype].includes(ext);
        return ok ? cb(null, true) : cb(new Error('Tutorial video must be an MP4, MOV or WEBM file.'));
      }
      cb(new Error('Unexpected upload field.'));
    }
  }).fields([{ name: 'logo', maxCount: 1 }, { name: 'video', maxCount: 1 }]);

  function parseForm(req, res, next) {
    formUpload(req, res, (err) => {
      if (!err) return next();
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large. Logo max 5 MB, video max 100 MB.' : (err.message || 'Upload failed.');
      return res.status(400).json({ error: msg });
    });
  }

  // ── Models ──────────────────────────────────────────────────────────────
  const productSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: '', maxlength: 2000 },
    logoUrl: { type: String, default: '' },
    category: { type: String, default: '', maxlength: 60, index: true },
    tutorialVideoUrl: { type: String, default: '' },              // private: never in public listings
    deliveryType: { type: String, enum: DELIVERY_TYPES, required: true },
    email: { type: String, default: '' },                          // private
    passwordEnc: { type: String, default: '' },                    // private, AES-256-GCM
    deliveryLink: { type: String, default: '' },                   // private
    stockType: { type: String, enum: STOCK_TYPES, default: 'limited' },
    stock: { type: Number, default: 0, min: 0 },
    soldCount: { type: Number, default: 0, min: 0 },
    priceNgn: { type: Number, required: true, min: 1 },
    hidden: { type: Boolean, default: false, index: true },
    archived: { type: Boolean, default: false, index: true },      // set by DELETE (soft delete)
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
  });
  const FormatProduct = mongoose.models.FormatProduct || mongoose.model('FormatProduct', productSchema);

  const purchaseSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'FormatProduct', index: true },
    productSnapshot: {
      name: String, logoUrl: String, description: String, category: String,
      deliveryType: String, tutorialVideoUrl: String
    },
    deliveredEmail: { type: String, default: '' },
    deliveredPasswordEnc: { type: String, default: '' },
    deliveredLink: { type: String, default: '' },
    pricePaid: { type: Number, required: true },
    purchasedAt: { type: Date, default: Date.now, index: true }
  });
  const FormatPurchase = mongoose.models.FormatPurchase || mongoose.model('FormatPurchase', purchaseSchema);

  // ── Validation for create and edit ──────────────────────────────────────
  // Fields that are not sent keep their current value (so a partial edit works).
  // A password is only replaced when a new one is typed.
  function buildProduct(body, existing, files) {
    const b = body || {};
    const cur = existing || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
    const pick = (k, dflt) => (has(k) ? b[k] : (cur[k] !== undefined && cur[k] !== null ? cur[k] : dflt));
    const errors = [];

    const name = String(pick('name', '')).trim();
    if (name.length < 2 || name.length > 120) errors.push('Product name must be 2 to 120 characters.');
    const description = String(pick('description', '')).trim();
    if (!description || description.length > 2000) errors.push('Product description is required (max 2000 characters).');
    const category = String(pick('category', '')).trim();
    if (!category || category.length > 60) errors.push('Product category is required (max 60 characters).');

    const priceStr = String(pick('priceNgn', '')).trim();
    const priceNgn = Number(priceStr);
    if (!/^\d+$/.test(priceStr) || !Number.isSafeInteger(priceNgn) || priceNgn < 1 || priceNgn > 100000000) {
      errors.push('Price must be a whole number of naira, greater than 0.');
    }

    const deliveryType = String(pick('deliveryType', '')).trim();
    if (!DELIVERY_TYPES.includes(deliveryType)) errors.push('Choose a delivery type.');

    const stockType = String(pick('stockType', 'limited')).trim();
    if (!STOCK_TYPES.includes(stockType)) errors.push('Choose a stock type.');
    let stock = Math.max(0, Math.floor(Number(cur.stock) || 0));
    if (stockType === 'limited') {
      const s = String(pick('stock', '')).trim();
      if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 1000000) errors.push('Limited stock needs a whole number of at least 1.');
      else stock = Number(s);
    }

    const email = String(pick('email', '')).trim();
    if (email && (email.length > 254 || !EMAIL_RE.test(email))) errors.push('Email is not valid.');
    let passwordEnc = cur.passwordEnc || '';
    const typedPassword = has('password') ? String(b.password) : '';
    if (typedPassword.length > 0) {
      if (typedPassword.length > 500) errors.push('Password is too long (max 500 characters).');
      else passwordEnc = encryptSecret(typedPassword);
    }
    if (deliveryType === 'email_password') {
      if (!email) errors.push('Email is required for Email and Password delivery.');
      if (!passwordEnc) errors.push('Password is required for Email and Password delivery.');
    }

    let deliveryLink = '';
    const linkIn = String(pick('deliveryLink', '')).trim();
    if (linkIn) {
      const u = httpsUrl(linkIn);
      if (!u) errors.push('Delivery link must be a full https:// link.');
      else deliveryLink = u;
    }
    if (deliveryType === 'link' && !deliveryLink) errors.push('A delivery link is required for the Delivery Link option.');

    let tutorialVideoUrl = '';
    if (files && files.video) {
      tutorialVideoUrl = publicUploadUrl(files.video);
    } else {
      const videoIn = String(pick('tutorialVideoUrl', '')).trim();
      if (videoIn) {
        const v = videoUrl(videoIn);
        if (!v) errors.push('Tutorial video must be a YouTube, Vimeo or https video link, or an uploaded video.');
        else tutorialVideoUrl = v;
      }
    }
    if (deliveryType === 'tutorial_video' && !tutorialVideoUrl) errors.push('Add a tutorial video (upload or link) for the Tutorial Video option.');

    let logoUrl = cur.logoUrl || '';
    if (files && files.logo) {
      if ((files.logo.size || 0) > LOGO_MAX_BYTES) errors.push('Logo must be 5 MB or smaller.');
      else logoUrl = publicUploadUrl(files.logo);
    }
    if (!logoUrl) errors.push('A product logo or image is required.');

    const hidden = toBool(pick('hidden', false));

    return {
      errors,
      data: { name, description, category, priceNgn, deliveryType, email, passwordEnc, deliveryLink,
        tutorialVideoUrl, logoUrl, stockType, stock, hidden }
    };
  }

  // ── Views (what each audience may see) ──────────────────────────────────
  // Public: no email, password, delivery link or video URL.
  function publicView(p) {
    const limited = p.stockType === 'limited';
    const remaining = limited ? Math.max(0, Number(p.stock) || 0) : null;
    return {
      id: String(p._id), name: p.name, description: p.description || '', logoUrl: p.logoUrl || '',
      category: p.category || '', priceNgn: p.priceNgn, stockType: p.stockType,
      remaining, inStock: !limited || remaining > 0, hasTutorial: !!p.tutorialVideoUrl
    };
  }
  // Admin: everything except the decrypted password (only "has password" is shown).
  function adminView(p, purchaseCount) {
    const limited = p.stockType === 'limited';
    return {
      id: String(p._id), name: p.name, description: p.description || '', logoUrl: p.logoUrl || '',
      category: p.category || '', tutorialVideoUrl: p.tutorialVideoUrl || '', deliveryType: p.deliveryType,
      email: p.email || '', hasPassword: !!p.passwordEnc, deliveryLink: p.deliveryLink || '',
      stockType: p.stockType, stock: Number(p.stock) || 0, remaining: limited ? Math.max(0, Number(p.stock) || 0) : null,
      soldCount: Number(p.soldCount) || 0, purchaseCount: purchaseCount || 0, priceNgn: p.priceNgn,
      hidden: !!p.hidden, inStock: !limited || Number(p.stock) > 0,
      createdAt: p.createdAt, updatedAt: p.updatedAt
    };
  }
  // Customer: their own purchase only. Password is decrypted for the owner.
  function purchaseView(d) {
    const snap = d.productSnapshot || {};
    const password = d.deliveredPasswordEnc ? decryptSecret(d.deliveredPasswordEnc) : '';
    return {
      id: String(d._id), productId: d.productId ? String(d.productId) : null,
      name: snap.name || '', logoUrl: snap.logoUrl || '', description: snap.description || '',
      category: snap.category || '', deliveryType: snap.deliveryType || '',
      purchasedAt: d.purchasedAt, pricePaid: d.pricePaid,
      deliveredEmail: d.deliveredEmail || '', deliveredPassword: password,
      passwordUnavailable: !!d.deliveredPasswordEnc && !password,
      deliveredLink: d.deliveredLink || '', tutorialVideoUrl: snap.tutorialVideoUrl || ''
    };
  }

  // ── Public storefront ───────────────────────────────────────────────────
  app.get('/api/format/products', async (req, res) => {
    try {
      const rows = await FormatProduct.find({ hidden: false, archived: false }).sort({ createdAt: -1 }).lean();
      res.set('Cache-Control', 'no-store');
      res.json(rows.map(publicView));
    } catch (e) { res.status(500).json({ error: 'Could not load Format products.' }); }
  });

  // ── Purchase ────────────────────────────────────────────────────────────
  app.post('/api/format/buy/:id', auth, async (req, res) => {
    const userId = req.user._id;
    const productId = req.params.id;
    if (!isId(productId)) return res.status(404).json({ error: 'This product is not available.' });

    let price = 0, stockTaken = false, soldBumped = false, debited = false, purchase = null;
    // Puts back everything this request did. Runs on any failure after the first write.
    const undo = async () => {
      try {
        if (purchase) await FormatPurchase.deleteOne({ _id: purchase._id });
        if (debited) await User.updateOne({ _id: userId }, { $inc: { balance: price } });
        if (stockTaken) await FormatProduct.updateOne({ _id: productId }, { $inc: { stock: 1, soldCount: -1 } });
        else if (soldBumped) await FormatProduct.updateOne({ _id: productId }, { $inc: { soldCount: -1 } });
      } catch (e) {
        console.error('[format] ROLLBACK FAILED - check this purchase by hand', { userId: String(userId), productId, price, err: e.message });
      }
    };

    try {
      const product = await FormatProduct.findOne({ _id: productId, hidden: false, archived: false }).lean();
      if (!product) return res.status(404).json({ error: 'This product is not available.' });
      price = product.priceNgn;

      const deliveryReady = product.deliveryType === 'email_password' ? !!(product.email && product.passwordEnc)
        : product.deliveryType === 'link' ? !!product.deliveryLink
        : !!product.tutorialVideoUrl;
      if (!deliveryReady) return res.status(409).json({ error: 'This product is not fully set up yet. You were NOT charged.' });

      const me = await User.findById(userId).select('balance').lean();
      if (!me || (me.balance || 0) < price) return res.status(400).json({ error: 'Insufficient balance. Please deposit funds.' });

      // 1) Claim one unit of limited stock. Matches only while stock > 0.
      if (product.stockType === 'limited') {
        const claimed = await FormatProduct.findOneAndUpdate(
          { _id: product._id, stockType: 'limited', stock: { $gt: 0 }, hidden: false, archived: false },
          { $inc: { stock: -1, soldCount: 1 }, $set: { updatedAt: new Date() } },
          { new: true }
        );
        if (!claimed) return res.status(409).json({ error: 'This product is sold out.' });
        stockTaken = true;
      }

      // 2) Debit the wallet atomically. Matches only while balance >= price.
      const wallet = await User.findOneAndUpdate(
        { _id: userId, balance: { $gte: price } }, { $inc: { balance: -price } }, { new: true }
      ).select('balance');
      if (!wallet) {
        await undo();
        return res.status(400).json({ error: 'Insufficient balance. Please deposit funds.' });
      }
      debited = true;

      // 3) Unlimited products count sales here (limited ones were counted in step 1).
      if (product.stockType !== 'limited') {
        await FormatProduct.updateOne({ _id: product._id }, { $inc: { soldCount: 1 } });
        soldBumped = true;
      }

      // 4) Record the purchase with its own copy of the delivery details.
      const isEmail = product.deliveryType === 'email_password';
      purchase = await FormatPurchase.create({
        userId,
        productId: product._id,
        productSnapshot: {
          name: product.name, logoUrl: product.logoUrl, description: product.description,
          category: product.category, deliveryType: product.deliveryType, tutorialVideoUrl: product.tutorialVideoUrl || ''
        },
        deliveredEmail: isEmail ? product.email : '',
        deliveredPasswordEnc: isEmail ? product.passwordEnc : '',
        deliveredLink: product.deliveryType === 'link' ? product.deliveryLink : '',
        pricePaid: price,
        purchasedAt: new Date()
      });

      // 5) Wallet ledger entry (same shape as the other purchases).
      await Transaction.create({ userId, type: 'purchase', amount: price, description: `Purchased: ${product.name} (Format)`, status: 'success' });

      return res.json({
        ok: true, message: 'Purchase successful!', purchaseId: String(purchase._id),
        name: product.name, pricePaid: price, newBalance: wallet.balance
      });
    } catch (e) {
      await undo();
      console.error('[format] purchase failed', e.message);
      return res.status(500).json({ error: 'The purchase could not be completed. You were NOT charged.' });
    }
  });

  // ── Customer: My Formats ────────────────────────────────────────────────
  app.get('/api/format/my-purchases', auth, async (req, res) => {
    try {
      const rows = await FormatPurchase.find({ userId: req.user._id }).sort({ purchasedAt: -1 }).lean();
      res.set('Cache-Control', 'no-store');
      res.json(rows.map(purchaseView));
    } catch (e) { res.status(500).json({ error: 'Could not load your Format purchases.' }); }
  });

  app.get('/api/format/purchases/:purchaseId', auth, async (req, res) => {
    if (!isId(req.params.purchaseId)) return res.status(404).json({ error: 'Purchase not found' });
    try {
      // The owner check is part of the query, so another customer's id returns 404.
      const d = await FormatPurchase.findOne({ _id: req.params.purchaseId, userId: req.user._id }).lean();
      if (!d) return res.status(404).json({ error: 'Purchase not found' });
      res.set('Cache-Control', 'no-store');
      res.json(purchaseView(d));
    } catch (e) { res.status(500).json({ error: 'Could not load this purchase.' }); }
  });

  // ── Admin ───────────────────────────────────────────────────────────────
  app.get('/api/admin/format/products', adminAuth, async (req, res) => {
    try {
      const products = await FormatProduct.find({ archived: false }).sort({ createdAt: -1 }).lean();
      const counts = await FormatPurchase.aggregate([{ $group: { _id: '$productId', n: { $sum: 1 } } }]);
      const byId = new Map(counts.map(c => [String(c._id), c.n]));
      res.set('Cache-Control', 'no-store');
      res.json(products.map(p => adminView(p, byId.get(String(p._id)) || 0)));
    } catch (e) { res.status(500).json({ error: 'Could not load Format products.' }); }
  });

  app.post('/api/admin/format/products', adminAuth, parseForm, async (req, res) => {
    const files = filesOf(req);
    try {
      const { errors, data } = buildProduct(req.body, null, files);
      if (errors.length) { discardFiles(files); return res.status(400).json({ error: errors.join(' ') }); }
      const now = new Date();
      const p = await FormatProduct.create({ ...data, soldCount: 0, archived: false, createdAt: now, updatedAt: now });
      res.json({ ok: true, product: adminView(p.toObject(), 0) });
    } catch (e) {
      discardFiles(files);
      res.status(500).json({ error: 'Could not save the Format product.' });
    }
  });

  app.put('/api/admin/format/products/:id', adminAuth, parseForm, async (req, res) => {
    const files = filesOf(req);
    if (!isId(req.params.id)) { discardFiles(files); return res.status(404).json({ error: 'Product not found' }); }
    try {
      const cur = await FormatProduct.findOne({ _id: req.params.id, archived: false }).lean();
      if (!cur) { discardFiles(files); return res.status(404).json({ error: 'Product not found' }); }
      const { errors, data } = buildProduct(req.body, cur, files);
      if (errors.length) { discardFiles(files); return res.status(400).json({ error: errors.join(' ') }); }
      const updated = await FormatProduct.findOneAndUpdate(
        { _id: cur._id, archived: false },
        { $set: { ...data, updatedAt: new Date() } },        // soldCount is never touched by an edit
        { new: true }
      ).lean();
      if (!updated) { discardFiles(files); return res.status(404).json({ error: 'Product not found' }); }
      const purchaseCount = await FormatPurchase.countDocuments({ productId: cur._id });
      res.json({ ok: true, product: adminView(updated, purchaseCount) });
    } catch (e) {
      discardFiles(files);
      res.status(500).json({ error: 'Could not update the Format product.' });
    }
  });

  // Show / hide. Sends { hidden: true|false }, or toggles when no value is sent.
  app.patch('/api/admin/format/products/:id/hide', adminAuth, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'Product not found' });
    try {
      const cur = await FormatProduct.findOne({ _id: req.params.id, archived: false }).select('hidden').lean();
      if (!cur) return res.status(404).json({ error: 'Product not found' });
      const hidden = typeof (req.body || {}).hidden === 'boolean' ? req.body.hidden : !cur.hidden;
      await FormatProduct.updateOne({ _id: cur._id }, { $set: { hidden, updatedAt: new Date() } });
      res.json({ ok: true, hidden });
    } catch (e) { res.status(500).json({ error: 'Could not change visibility.' }); }
  });

  // Soft delete: the product leaves the storefront. Purchases are never removed.
  app.delete('/api/admin/format/products/:id', adminAuth, async (req, res) => {
    if (!isId(req.params.id)) return res.status(404).json({ error: 'Product not found' });
    try {
      const r = await FormatProduct.updateOne({ _id: req.params.id, archived: false }, { $set: { archived: true, hidden: true, updatedAt: new Date() } });
      if (!r.matchedCount) return res.status(404).json({ error: 'Product not found' });
      res.json({ ok: true, message: 'Product deleted. Existing customer purchases are kept.' });
    } catch (e) { res.status(500).json({ error: 'Could not delete the product.' }); }
  });

  // ── Pages ───────────────────────────────────────────────────────────────
  const page = (file) => (req, res) => {
    res.set('Cache-Control', 'no-store, must-revalidate');
    res.sendFile(path.join(__dirname, '..', 'public', 'vault', file));
  };
  app.get('/format', page('format.html'));
  app.get('/my-formats', page('my-formats.html'));
}

module.exports = { register };
