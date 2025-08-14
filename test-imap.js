const imaps = require('imap-simple');
const xoauth2 = require('xoauth2');
const dotenv = require('dotenv');
const axios = require('axios');
const SEED_ACCOUNTS = require('./src/config/seedAccounts.json'); // each has: email, password OR refresh_token
dotenv.config();

const MICROSOFT_CLIENT_ID = process.env.MICROSOFT_CLIENT_ID;
const MICROSOFT_CLIENT_SECRET = process.env.MICROSOFT_CLIENT_SECRET;
console.log('clientId:', MICROSOFT_CLIENT_ID);
console.log('clientSecret:', MICROSOFT_CLIENT_SECRET);
function resolveIMAPHost(email) {
  const domain = email.split('@')[1].toLowerCase();
  if (domain.includes('gmail.com')) return 'imap.gmail.com';
  if (domain.includes('outlook.com') || domain.includes('hotmail.com')) return 'imap-mail.outlook.com';
  if (domain.includes('yahoo.com')) return 'imap.mail.yahoo.com';
  return 'imap.gmail.com';
}

async function generateMicrosoftXOAuthToken(email, refresh_token) {
  const res = await axios.post(
    'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID,
      client_secret: process.env.MICROSOFT_CLIENT_SECRET,
      refresh_token,
      grant_type: 'refresh_token',
      scope: 'https://outlook.office.com/IMAP.AccessAsUser.All'
    }),
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    }
  );

  const access_token = res.data.access_token;

  const xoauth2Token = [
    `user=${email}`,
    `auth=Bearer ${access_token}`,
    '',
    ''
  ].join('\x01');

  return Buffer.from(xoauth2Token).toString('base64');
}

async function testImapLogin(account) {
  let auth = {};

  if (account.oauth_provider === 'microsoft' && account.refresh_token) {
    try {
      const xoauth2Token = await generateMicrosoftXOAuthToken(account.email, account.refresh_token);
      auth = {
        xoauth2: xoauth2Token
      };
    } catch (err) {
      console.log(err)
      console.error(`❌ Failed to generate XOAUTH2 token for ${account.email}: ${err.message}`);
      return;
    }
  } else {
    auth = {
      user: account.email,
      password: account.password
    };
  }

  const config = {
    imap: {
      user: account.email,
      host: account.host || resolveIMAPHost(account.email),
      port: account.oauth_provider == "protonmail"?1143:993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      authTimeout: 30000,
      ...auth
    }
  };

  try {
    const connection = await imaps.connect(config);
    await connection.end();
    console.log(`✅ Success: ${account.email}`);
  } catch (err) {
    console.log(err)
    console.error(`❌ Failed: ${account.email} -> ${err.message}`);
  }
}

async function runTests() {
  for (const account of SEED_ACCOUNTS) {
    await testImapLogin(account);
  }
}

runTests();
