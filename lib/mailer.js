const nodemailer = require('nodemailer');
const { OTP_TTL_MS } = require('./otp');

let transporter;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: process.env.GMAIL_ADDRESS,
        pass: (process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, ''),
      },
    });
  }
  return transporter;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function sendOtpEmail(to, name, otp) {
  if (process.env.OTP_DEV_CONSOLE === '1') {            // local testing only
    console.log(`[DEV ONLY] OTP for ${to}: ${otp}`);
    return;
  }
  if (!process.env.GMAIL_ADDRESS || !process.env.GMAIL_APP_PASSWORD) {
    throw new Error('GMAIL_ADDRESS / GMAIL_APP_PASSWORD are not set in .env');
  }
  const minutes = OTP_TTL_MS / 60000;
  await getTransporter().sendMail({
    from: `"Brand Ambassadors Portal" <${process.env.GMAIL_ADDRESS}>`,
    to,
    subject: `Your verification code: ${otp}`,
    text: `Hi ${name},\n\nYour verification code is ${otp}.\nIt expires in ${minutes} minutes and can be used only once.\n\nIf you did not create an account, ignore this email.\n`,
    html: `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto">
      <h2 style="color:#423091">Verify your Gmail</h2>
      <p>Hi ${esc(name)}, use this code to finish signing up:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;background:#f4f1fb;padding:14px;text-align:center;border-radius:8px;color:#E40387">${otp}</p>
      <p style="color:#555">It expires in ${minutes} minutes and can be used only once. If you did not create an account, ignore this email.</p></div>`,
  });
}

async function sendDeviceOtpEmail(to, name, code, details) {
  if (process.env.OTP_DEV_CONSOLE === '1') {
    console.log(`[DEV ONLY] Device verification code for ${to}: ${code}`);
    return;
  }
  if (!process.env.GMAIL_ADDRESS || !process.env.GMAIL_APP_PASSWORD) throw new Error('GMAIL_ADDRESS / GMAIL_APP_PASSWORD are not set in .env');
  const minutes = OTP_TTL_MS / 60000;
  const userAgent = details.userAgent || 'Unavailable';
  const ipAddress = details.ipAddress || 'Unavailable';
  await getTransporter().sendMail({
    from: `"Brand Ambassadors Portal" <${process.env.GMAIL_ADDRESS}>`,
    to,
    subject: `Verify a new device: ${code}`,
    text: `Hi ${name},\n\nUse this code to verify a new device signing in to your Brand Ambassadors Portal account:\n\n${code}\n\nIt expires in ${minutes} minutes and can be used only once.\n\nDevice/browser: ${userAgent}\nIP address: ${ipAddress}\n\nIf this was not you, ignore this email and secure your account.\n`,
    html: `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto">
      <h2 style="color:#423091">Verify this device</h2>
      <p>Hi ${esc(name)}, use this code to verify a new device signing in to your account:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;background:#f4f1fb;padding:14px;text-align:center;border-radius:8px;color:#E40387">${code}</p>
      <p style="color:#555">It expires in ${minutes} minutes and can be used only once.</p>
      <p style="color:#555"><strong>Device/browser:</strong> ${esc(userAgent)}<br><strong>IP address:</strong> ${esc(ipAddress)}</p>
      <p style="color:#555">If this was not you, ignore this email and secure your account.</p></div>`,
  });
}

async function sendResetEmail(to, name, code) {
  if (process.env.OTP_DEV_CONSOLE === '1') {            // local testing only
    console.log(`[DEV ONLY] Password reset code for ${to}: ${code}`);
    return;
  }
  if (!process.env.GMAIL_ADDRESS || !process.env.GMAIL_APP_PASSWORD) throw new Error('GMAIL_ADDRESS / GMAIL_APP_PASSWORD are not set in .env');
  const minutes = OTP_TTL_MS / 60000;
  await getTransporter().sendMail({
    from: `"Brand Ambassadors Portal" <${process.env.GMAIL_ADDRESS}>`,
    to,
    subject: `Your password reset code: ${code}`,
    text: `Hi ${name},\n\nYour password reset code is ${code}.\nIt expires in ${minutes} minutes and can be used only once.\n\nIf you did not ask to reset your password, ignore this email. Your password has not been changed.\n`,
    html: `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto">
      <h2 style="color:#423091">Reset your password</h2>
      <p>Hi ${esc(name)}, use this code to choose a new password:</p>
      <p style="font-size:32px;letter-spacing:8px;font-weight:bold;background:#f4f1fb;padding:14px;text-align:center;border-radius:8px;color:#E40387">${code}</p>
      <p style="color:#555">It expires in ${minutes} minutes and can be used only once. If you did not ask for this, ignore this email. Your password has not been changed.</p></div>`,
  });
}

// Plain-text status notice (request submitted, approved, returned, released). Failures are logged by the caller, never shown to users.
async function sendNotice(to, subject, text) {
  if (process.env.OTP_DEV_CONSOLE === '1') {
    console.log(`[DEV ONLY] Email to ${to}: ${subject}\n${text}`);
    return;
  }
  if (!process.env.GMAIL_ADDRESS || !process.env.GMAIL_APP_PASSWORD) throw new Error('GMAIL_ADDRESS / GMAIL_APP_PASSWORD are not set in .env');
  await getTransporter().sendMail({ from: `"Brand Ambassadors Portal" <${process.env.GMAIL_ADDRESS}>`, to, subject, text });
}

module.exports = { sendOtpEmail, sendDeviceOtpEmail, sendResetEmail, sendNotice };
