// ============================================================
//  jazzcash.js — JazzCash Payment Gateway Integration
//  Supports: Mobile Wallet + Card Payments (PayFast)
//  Docs: https://sandbox.jazzcash.com.pk
// ============================================================

const crypto = require('crypto');
const axios  = require('axios');
const moment = require('moment');

// -----------------------------------------------
// GENERATE SECURE HASH
// JazzCash requires HMAC-SHA256 hash of all params
// sorted alphabetically, joined with &
// -----------------------------------------------
function generateSecureHash(params, salt) {
  // Sort keys alphabetically
  const sortedKeys = Object.keys(params).sort();

  // Build the string: salt + & + key=value pairs joined by &
  const hashString = salt + '&' + sortedKeys
    .filter(key => params[key] !== '' && params[key] !== null && params[key] !== undefined)
    .map(key => `${params[key]}`)
    .join('&');

  // HMAC-SHA256 with salt as key
  const hash = crypto
    .createHmac('sha256', salt)
    .update(hashString)
    .digest('hex');

  return hash.toUpperCase();
}

// -----------------------------------------------
// INITIATE MOBILE WALLET PAYMENT (JazzCash Wallet)
// Customer pays via their JazzCash wallet/MPIN
// -----------------------------------------------
async function initiateWalletPayment({ orderId, amount, customerPhone, description }) {
  const merchantId = process.env.JAZZCASH_MERCHANT_ID;
  const password   = process.env.JAZZCASH_PASSWORD;
  const salt       = process.env.JAZZCASH_INTEGRITY_SALT;
  const returnUrl  = process.env.JAZZCASH_RETURN_URL;

  // Format amount — JazzCash needs amount in paisa (PKR * 100) as string
  const amountPaisa = String(Math.round(amount * 100));

  // Transaction date/time in format: YYYYMMDDHHmmss
  const txnDateTime = moment().format('YYYYMMDDHHmmss');
  // Expiry: 1 hour from now
  const txnExpiryDateTime = moment().add(1, 'hour').format('YYYYMMDDHHmmss');

  // Transaction reference — must be unique
  const txnRefNo = `T${txnDateTime}${orderId.slice(0, 6).toUpperCase()}`;

  // Build params object
  const params = {
    pp_Version:            '1.1',
    pp_TxnType:            'MWALLET',
    pp_Language:           'EN',
    pp_MerchantID:         merchantId,
    pp_Password:           password,
    pp_MobilNumber:        customerPhone.replace(/^0/, '92'), // 03001234567 → 923001234567
    pp_CNIC:               '',                                // optional
    pp_TxnRefNo:           txnRefNo,
    pp_Amount:             amountPaisa,
    pp_TxnCurrency:        'PKR',
    pp_TxnDateTime:        txnDateTime,
    pp_BillReference:      orderId,
    pp_Description:        description || 'Zee Bridge Education Services',
    pp_TxnExpiryDateTime:  txnExpiryDateTime,
    pp_ReturnURL:          returnUrl,
    pp_SecureHash:         '',
  };

  // Generate and attach secure hash
  params.pp_SecureHash = generateSecureHash(params, salt);

  try {
    const response = await axios.post(
      process.env.JAZZCASH_SANDBOX_URL,
      params,
      { headers: { 'Content-Type': 'application/json' } }
    );

    return {
      success: response.data.pp_ResponseCode === '000',
      responseCode: response.data.pp_ResponseCode,
      responseMessage: response.data.pp_ResponseMessage,
      transactionId: response.data.pp_TxnRefNo,
      rawResponse: response.data,
    };
  } catch (error) {
    console.error('JazzCash API Error:', error.message);
    return {
      success: false,
      responseCode: 'ERR',
      responseMessage: error.message,
    };
  }
}

// -----------------------------------------------
// GENERATE PAYFAST FORM DATA (Card Payments)
// Returns params to POST to JazzCash PayFast URL
// Customer is redirected to JazzCash payment page
// -----------------------------------------------
function generatePayFastParams({ orderId, amount, customerEmail, customerName, description }) {
  const merchantId = process.env.JAZZCASH_MERCHANT_ID;
  const password   = process.env.JAZZCASH_PASSWORD;
  const salt       = process.env.JAZZCASH_INTEGRITY_SALT;
  const returnUrl  = process.env.JAZZCASH_RETURN_URL;

  const amountPaisa       = String(Math.round(amount * 100));
  const txnDateTime       = moment().format('YYYYMMDDHHmmss');
  const txnExpiryDateTime = moment().add(1, 'hour').format('YYYYMMDDHHmmss');
  const txnRefNo          = `T${txnDateTime}${orderId.slice(0, 6).toUpperCase()}`;

  const params = {
    pp_Version:           '1.1',
    pp_TxnType:           'MPAY',
    pp_Language:          'EN',
    pp_MerchantID:        merchantId,
    pp_Password:          password,
    pp_TxnRefNo:          txnRefNo,
    pp_Amount:            amountPaisa,
    pp_TxnCurrency:       'PKR',
    pp_TxnDateTime:       txnDateTime,
    pp_BillReference:     orderId,
    pp_Description:       description || 'Zee Bridge Education Services',
    pp_TxnExpiryDateTime: txnExpiryDateTime,
    pp_ReturnURL:         returnUrl,
    pp_IsSubMerchant:     '1',
    pp_SubMerchantID:     '',
    ppmpf_1:              customerName  || '',
    ppmpf_2:              customerEmail || '',
    ppmpf_3:              '',
    ppmpf_4:              '',
    ppmpf_5:              '',
  };

  params.pp_SecureHash = generateSecureHash(params, salt);

  return {
    actionUrl: process.env.JAZZCASH_PAYFAST_URL,
    params,
    txnRefNo,
  };
}

// -----------------------------------------------
// VERIFY WEBHOOK HASH
// Called when JazzCash sends payment confirmation
// -----------------------------------------------
function verifyWebhookHash(receivedParams) {
  const salt           = process.env.JAZZCASH_INTEGRITY_SALT;
  const receivedHash   = receivedParams.pp_SecureHash;

  // Remove hash from params before recalculating
  const paramsToVerify = { ...receivedParams };
  delete paramsToVerify.pp_SecureHash;

  const calculatedHash = generateSecureHash(paramsToVerify, salt);

  return calculatedHash === receivedHash;
}

module.exports = {
  initiateWalletPayment,
  generatePayFastParams,
  verifyWebhookHash,
  generateSecureHash,
};
