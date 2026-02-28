// ============================================================
//  server.js — Zee Bridge Backend Server
//  REST API for Orders & JazzCash Payment Integration
// ============================================================

require('dotenv').config();

const express = require('express');
const cors    = require('cors');
const { v4: uuidv4 } = require('uuid');

const db        = require('./db');
const jazzcash  = require('./jazzcash');

const app  = express();
const PORT = process.env.PORT || 3000;

// -----------------------------------------------
// MIDDLEWARE
// -----------------------------------------------
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // needed for JazzCash redirect POST

// CORS — allow your frontend origin
app.use(cors({
  origin: [
    process.env.FRONTEND_URL || 'http://localhost:5500',
    'http://127.0.0.1:5500',
    'https://zeebridgeconsultancy.netlify.app', // update with your Netlify URL
  ],
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// -----------------------------------------------
// HEALTH CHECK
// -----------------------------------------------
app.get('/', (req, res) => {
  res.json({
    status: 'running',
    service: 'Zee Bridge Education Consultancy API',
    version: '1.0.0',
    endpoints: [
      'POST /checkout',
      'POST /payment-webhook',
      'POST /payment-return',
      'GET  /order/:id',
      'GET  /orders',
    ],
  });
});

// ============================================================
//  ENDPOINT 1: POST /checkout
//  Called by frontend when user clicks "Checkout"
//  Creates order + initiates JazzCash payment
// ============================================================
app.post('/checkout', async (req, res) => {
  try {
    const {
      customerName,
      customerPhone,
      customerEmail,
      serviceName,
      serviceDetail,
      quantity,
      unitPrice,
      notes,
      paymentMethod, // 'wallet' | 'card' | 'manual'
    } = req.body;

    // --- Validate required fields ---
    if (!customerName || !customerPhone || !serviceName || !unitPrice) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields: customerName, customerPhone, serviceName, unitPrice',
      });
    }

    const qty         = parseInt(quantity) || 1;
    const totalAmount = parseFloat(unitPrice) * qty;
    const orderId     = uuidv4();

    // --- Save order to DB (status: pending) ---
    const insertOrder = db.prepare(`
      INSERT INTO orders (
        id, customer_name, customer_phone, customer_email,
        service_name, service_detail, quantity, unit_price,
        total_amount, payment_status, payment_method, notes
      ) VALUES (
        @id, @customerName, @customerPhone, @customerEmail,
        @serviceName, @serviceDetail, @qty, @unitPrice,
        @totalAmount, 'pending', @paymentMethod, @notes
      )
    `);

    insertOrder.run({
      id:            orderId,
      customerName,
      customerPhone,
      customerEmail:  customerEmail || '',
      serviceName,
      serviceDetail:  serviceDetail || '',
      qty,
      unitPrice:      parseFloat(unitPrice),
      totalAmount,
      paymentMethod:  paymentMethod || 'card',
      notes:          notes || '',
    });

    console.log(`📦 New Order Created: ${orderId} | ${serviceName} | PKR ${totalAmount}`);

    // -----------------------------------------------
    // PAYMENT METHOD ROUTING
    // -----------------------------------------------

    // Option A: JazzCash Mobile Wallet
    if (paymentMethod === 'wallet') {
      const walletResult = await jazzcash.initiateWalletPayment({
        orderId,
        amount:        totalAmount,
        customerPhone,
        description:   `${serviceName} - Zee Bridge`,
      });

      if (walletResult.success) {
        // Update order with transaction ID
        db.prepare(`UPDATE orders SET transaction_id = @txnId, updated_at = datetime('now') WHERE id = @id`)
          .run({ txnId: walletResult.transactionId, id: orderId });
      }

      return res.json({
        success:       walletResult.success,
        orderId,
        totalAmount,
        transactionId: walletResult.transactionId,
        message:       walletResult.responseMessage,
        responseCode:  walletResult.responseCode,
      });
    }

    // Option B: JazzCash Card Payment (PayFast redirect)
    if (paymentMethod === 'card') {
      const payfast = jazzcash.generatePayFastParams({
        orderId,
        amount:        totalAmount,
        customerEmail,
        customerName,
        description:   `${serviceName} - Zee Bridge`,
      });

      // Update order with generated txn ref
      db.prepare(`UPDATE orders SET transaction_id = @txnId, updated_at = datetime('now') WHERE id = @id`)
        .run({ txnId: payfast.txnRefNo, id: orderId });

      return res.json({
        success:     true,
        orderId,
        totalAmount,
        paymentType: 'redirect',                // frontend should redirect user
        actionUrl:   payfast.actionUrl,          // POST form to this URL
        formParams:  payfast.params,             // include all these as form fields
        message:     'Redirect user to JazzCash payment page',
      });
    }

    // Option C: Manual Bank Transfer
    // Just returns bank details, no gateway call
    if (paymentMethod === 'manual') {
      return res.json({
        success:      true,
        orderId,
        totalAmount,
        paymentType:  'manual',
        bankDetails: {
          bankName:     process.env.BANK_NAME,
          iban:         process.env.BANK_IBAN,
          accountTitle: process.env.ACCOUNT_TITLE,
          amount:       `PKR ${totalAmount.toLocaleString()}`,
          reference:    orderId,                 // tell user to use orderId as reference
        },
        whatsapp: `https://wa.me/${process.env.WHATSAPP_NUMBER}?text=Hi!%20I%20have%20paid%20for%20Order%20%23${orderId}%20(${encodeURIComponent(serviceName)})%20PKR%20${totalAmount}.%20Attaching%20screenshot.`,
        message: 'Please transfer the amount and send screenshot on WhatsApp',
      });
    }

    // Default fallback
    return res.status(400).json({ success: false, message: 'Invalid paymentMethod. Use: wallet | card | manual' });

  } catch (error) {
    console.error('❌ Checkout Error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
  }
});

// ============================================================
//  ENDPOINT 2: POST /payment-webhook
//  JazzCash sends payment confirmation to this URL
//  Set this URL in your JazzCash merchant dashboard
// ============================================================
app.post('/payment-webhook', (req, res) => {
  try {
    const payload = req.body;

    console.log('📩 Webhook received:', payload);

    // Log raw webhook
    db.prepare(`INSERT INTO webhooks_log (order_id, payload, status) VALUES (?, ?, ?)`)
      .run(payload.pp_BillReference || 'unknown', JSON.stringify(payload), payload.pp_ResponseCode);

    // Verify hash to ensure it's really from JazzCash
    const isValid = jazzcash.verifyWebhookHash(payload);
    if (!isValid) {
      console.warn('⚠️ Invalid webhook hash — ignoring');
      return res.status(400).json({ success: false, message: 'Invalid secure hash' });
    }

    const orderId      = payload.pp_BillReference;
    const responseCode = payload.pp_ResponseCode;
    const txnRefNo     = payload.pp_TxnRefNo;

    // Response code '000' means payment successful
    const paymentStatus = responseCode === '000' ? 'paid' : 'failed';

    // Update order in DB
    db.prepare(`
      UPDATE orders
      SET payment_status = @status,
          transaction_id = @txnId,
          jazzcash_ref   = @jcRef,
          updated_at     = datetime('now')
      WHERE id = @id
    `).run({
      status: paymentStatus,
      txnId:  txnRefNo,
      jcRef:  payload.pp_TxnRefNo,
      id:     orderId,
    });

    console.log(`✅ Order ${orderId} updated to: ${paymentStatus}`);

    // JazzCash expects HTTP 200 OK
    return res.status(200).json({ success: true });

  } catch (error) {
    console.error('❌ Webhook Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ============================================================
//  ENDPOINT 3: POST /payment-return
//  JazzCash redirects customer back to this URL after payment
//  Then we redirect customer to frontend with result
// ============================================================
app.post('/payment-return', (req, res) => {
  try {
    const payload      = req.body;
    const orderId      = payload.pp_BillReference;
    const responseCode = payload.pp_ResponseCode;
    const success      = responseCode === '000';

    console.log(`🔄 Payment Return | Order: ${orderId} | Code: ${responseCode}`);

    // Update order status
    if (orderId) {
      db.prepare(`
        UPDATE orders
        SET payment_status = @status,
            transaction_id = @txnId,
            updated_at     = datetime('now')
        WHERE id = @id
      `).run({
        status: success ? 'paid' : 'failed',
        txnId:  payload.pp_TxnRefNo || '',
        id:     orderId,
      });
    }

    // Redirect to frontend with result
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5500';
    const redirectUrl = success
      ? `${frontendUrl}/success.html?order=${orderId}`
      : `${frontendUrl}/failed.html?order=${orderId}&reason=${encodeURIComponent(payload.pp_ResponseMessage || 'Payment failed')}`;

    return res.redirect(redirectUrl);

  } catch (error) {
    console.error('❌ Return Error:', error);
    return res.redirect(`${process.env.FRONTEND_URL}/failed.html?error=server`);
  }
});

// ============================================================
//  ENDPOINT 4: GET /order/:id
//  Retrieve order details by order ID
// ============================================================
app.get('/order/:id', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    return res.json({ success: true, order });

  } catch (error) {
    console.error('❌ Get Order Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ============================================================
//  ENDPOINT 5: GET /orders
//  List all orders (for admin use — protect this in production!)
// ============================================================
app.get('/orders', (req, res) => {
  try {
    const { status, limit } = req.query;

    let query = 'SELECT * FROM orders';
    const params = [];

    if (status) {
      query += ' WHERE payment_status = ?';
      params.push(status);
    }

    query += ' ORDER BY created_at DESC';

    if (limit) {
      query += ' LIMIT ?';
      params.push(parseInt(limit));
    }

    const orders = db.prepare(query).all(...params);
    return res.json({ success: true, count: orders.length, orders });

  } catch (error) {
    console.error('❌ List Orders Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ============================================================
//  START SERVER
// ============================================================
app.listen(PORT, () => {
  console.log(`
  ╔══════════════════════════════════════════════╗
  ║   Zee Bridge Backend Running on Port ${PORT}    ║
  ║   http://localhost:${PORT}                       ║
  ╠══════════════════════════════════════════════╣
  ║  POST  /checkout          Create order       ║
  ║  POST  /payment-webhook   JazzCash webhook   ║
  ║  POST  /payment-return    After payment      ║
  ║  GET   /order/:id         Get order          ║
  ║  GET   /orders            List all orders    ║
  ╚══════════════════════════════════════════════╝
  `);
});

module.exports = app;
