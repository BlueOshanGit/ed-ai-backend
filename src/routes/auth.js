  const express = require('express');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const AWS = require('aws-sdk');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const ddb = require('../config/aws');
const Tenant = require('../models/tenantModel');
const User = require('../models/userModel');
const SCOPE = [
  'https://www.googleapis.com/auth/postmaster.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
].join(' ');
const verifyToken = require('../middlewares/verifyAppToken');

const MICROSOFT_CLIENT_ID = process.env.MICROSOFT_CLIENT_ID;
const MICROSOFT_CLIENT_SECRET = process.env.MICROSOFT_CLIENT_SECRET;
const MICROSOFT_REDIRECT_URI = 'http://localhost:3000/auth/microsoft';

const {
  CLIENT_ID,
  CLIENT_SECRET,
  REDIRECT_URI,
  COGNITO_DOMAIN,
  USER_POOL_ID,
  JWT_SECRET
} = require('../config/cognito');

const cognito = new AWS.CognitoIdentityServiceProvider();

router.get('/google', (req, res) => {
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=${process.env.GOOGLE_CLIENT_ID}&redirect_uri=${process.env.GOOGLE_REDIRECT_URI}&scope=${encodeURIComponent(SCOPE)}&access_type=offline&prompt=consent`;

  res.redirect(authUrl);
});

function formatDateParams(start, end) {
  return {
    'startDate.year': start.getUTCFullYear(),
    'startDate.month': start.getUTCMonth() + 1,
    'startDate.day': start.getUTCDate(),
    'endDate.year': end.getUTCFullYear(),
    'endDate.month': end.getUTCMonth() + 1,
    'endDate.day': end.getUTCDate()
  };
}
// Flattened query format for Google API
function formatDateParams(start, end) {
  return {
    'startDate.year': start.getUTCFullYear(),
    'startDate.month': start.getUTCMonth() + 1,
    'startDate.day': start.getUTCDate(),
    'endDate.year': end.getUTCFullYear(),
    'endDate.month': end.getUTCMonth() + 1,
    'endDate.day': end.getUTCDate(),
    pageSize: 1000
  };
}

// Extract YYYY-MM-DD from trafficStats/{YYYYMMDD}
function extractDateFromName(name) {
  const match = name.match(/trafficStats\/(\d{8})$/);
  if (!match) return null;
  const dateStr = match[1];
  return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
}

router.get('/google/token', verifyToken, async (req, res) => {
  const { code } = req.query;
  const tenant_id = req.user.tenant_id;

  if (!code || !tenant_id) {
    return res.status(400).json({ error: 'Missing code or tenant' });
  }

  try {
    // 1. Exchange code for tokens
    const tokenRes = await axios.post('https://oauth2.googleapis.com/token', null, {
      params: {
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code'
      },
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const { access_token, refresh_token, expires_in } = tokenRes.data;
    const expires_at = new Date(Date.now() + expires_in * 1000).toISOString();

    // 2. Get user profile info
    const profile = await axios.get(
      'https://people.googleapis.com/v1/people/me?personFields=emailAddresses,names',
      { headers: { Authorization: `Bearer ${access_token}` } }
    );

    const email = profile.data.emailAddresses?.[0]?.value || 'unknown@example.com';
    const name = profile.data.names?.[0]?.displayName || 'Unknown';

    // 3. Get verified Postmaster domains
    const domainRes = await axios.get('https://gmailpostmastertools.googleapis.com/v1beta1/domains', {
      headers: { Authorization: `Bearer ${access_token}` }
    });

    const domains = domainRes.data.domains || [];
    if (domains.length === 0) {
      return res.status(403).json({ error: 'No verified Postmaster domains found for this account.' });
    }

    // 4. Store Postmaster account
    const account_id = crypto.randomUUID();
    await ddb.put({
      TableName: 'ed_postmasterAccounts',
      Item: {
        tenant_id,
        account_id,
        email,
        name,
        access_token,
        refresh_token,
        expires_at,
        connected_at: new Date().toISOString()
      }
    }).promise();

    // 5. Backfill last 120 days of stats
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - 120);
    const params = formatDateParams(start, end);

    const results = [];

    for (const d of domains) {
      const domain = d.name.split('/')[1];
      let trafficStats = [];

      try {
        const statsRes = await axios.get(
          `https://gmailpostmastertools.googleapis.com/v1beta1/domains/${domain}/trafficStats`,
          {
            headers: { Authorization: `Bearer ${access_token}` },
            params
          }
        );
        trafficStats = statsRes.data.trafficStats || [];
      } catch (error) {
        console.warn(`Could not fetch stats for ${domain}`, error.response?.data || error.message);
        continue;
      }

      // Save stats to DynamoDB
      for (const stat of trafficStats) {
        const date = extractDateFromName(stat.name);
        if (!date) continue;

        await ddb.put({
          TableName: 'ed_postmasterStats',
          Item: {
            domain,
            date,
            tenant_id,
            account_id,
            metrics: stat
          }
        }).promise();
      }

      // Find most recent stat from array
      const latestStat = trafficStats
        .map(stat => ({
          ...stat,
          _parsedDate: extractDateFromName(stat.name)
        }))
        .filter(stat => stat._parsedDate)
        .sort((a, b) => new Date(b._parsedDate) - new Date(a._parsedDate))[0];

      results.push({
        domain,
        latestDate: latestStat?._parsedDate || null,
        stats: latestStat || {}
      });
    }

    return res.json({ message: 'Connected successfully', domains: results });

  } catch (err) {
    console.error('Postmaster connect error:', err?.response?.data || err.message);
    return res.status(500).json({ error: 'Google token exchange or domain fetch failed' });
  }
});

router.get('/microsoft', async (req, res) => {
  const { code, state: email } = req.query;
  if (!code || !email) return res.status(400).send('Missing code or email');

  try {
    const scope = 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All';

    const tokenRes = await axios.post(
      'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      new URLSearchParams({
        client_id: MICROSOFT_CLIENT_ID,
        client_secret: MICROSOFT_CLIENT_SECRET,
        redirect_uri: MICROSOFT_REDIRECT_URI,
        grant_type: 'authorization_code',
        code,
        scope // ✅ include scope here!
      }),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      }
    );

    const { access_token, refresh_token } = tokenRes.data;

    console.log(tokenRes.data)

    // Save to local JSON
    const filePath = path.join(__dirname, '../config/seedAccounts.json');
    let data = [];

    if (fs.existsSync(filePath)) {
      data = JSON.parse(fs.readFileSync(filePath));
    }

    // ✅ Check if email already exists
    const existingIndex = data.findIndex(acct => acct.email.toLowerCase() === email.toLowerCase());

    const newAccount = {
      email,
      oauth_provider: 'microsoft',
      refresh_token,
      host: 'imap-mail.outlook.com'
    };

    if (existingIndex === -1) {
      // 🆕 Create
      data.push(newAccount);
    } else {
      // ♻️ Update
      data[existingIndex] = { ...data[existingIndex], ...newAccount };
    }

    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    res.send(`✅ OAuth token saved for ${email}`);
  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).send('OAuth token exchange failed');
  }
});

function getMicrosoftLoginUrl() {
  const base = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
  const params = new URLSearchParams({
    client_id: MICROSOFT_CLIENT_ID,
    response_type: 'code',
    redirect_uri: MICROSOFT_REDIRECT_URI,
    response_mode: 'query',
    scope: 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://graph.microsoft.com/User.Read',
    access_type: 'offline',
    prompt: 'consent'
  });

  return `${base}?${params.toString()}`;
}

// Example route to render login page with the link
router.get('/ms-login', (req, res) => {
  const microsoftLoginUrl = getMicrosoftLoginUrl();
  res.redirect(microsoftLoginUrl);
});

// ✅ /auth/login – Redirect to Cognito Hosted UI
router.get('/login', (req, res) => {
  const loginUrl = `${COGNITO_DOMAIN}/login` +
    `?client_id=${CLIENT_ID}` +
    `&response_type=code` +
    `&scope=email+openid+phone+aws.cognito.signin.user.admin` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;

  res.redirect(loginUrl);
});

// ✅ /auth/callback – Exchange code and assign tenant_id/role
router.post('/callback', async (req, res) => {
  
  const code = req.body.code;
  console.log(code)

  try {
    console.log({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      code,
    })
    // Step 1: Exchange code for tokens
    const tokenRes = await axios.post(`${COGNITO_DOMAIN}/oauth2/token`, new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      code,
    }), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const { id_token, access_token } = tokenRes.data;
    const decoded = jwt.decode(id_token);
    const sub = decoded.sub;
    const email = decoded.email;

    // Step 2: Get custom:tenant_id and custom:role using access_token
    const userInfo = await cognito.getUser({ AccessToken: access_token }).promise();
    console.log(userInfo)
    let tenantId = '';
    let role = 'admin'; // default for first user

    userInfo.UserAttributes.forEach(attr => {
      if (attr.Name === 'custom:tenant_id') tenantId = attr.Value;
      if (attr.Name === 'custom:role') role = attr.Value;
    });

    // Step 3: Assign tenant_id and update Cognito if missing
    if (!tenantId || !role) {
      tenantId = crypto.randomUUID();
      role = 'admin';

      await cognito.adminUpdateUserAttributes({
        UserPoolId: USER_POOL_ID,
        Username: sub,
        UserAttributes: [
          { Name: 'custom:tenant_id', Value: tenantId },
          { Name: 'custom:role', Value: role }
        ]
      }).promise();
    }

    const now = new Date().toISOString();
    const userId = sub;

    // Step 4: Upsert tenant
    await Tenant.create({
      id: tenantId,
      name: `Tenant ${tenantId.substring(0, 5)}`,
      plan: 'Free',
      website: '',
      created_at: now,
      updated_at: now
    });

    // Step 5: Generate app token
    const payload = {
      sub: userId,
      email,
      tenant_id: tenantId,
      role,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600
    };

    const appToken = jwt.sign(payload, JWT_SECRET);
    console.log(appToken)
    // Step 6: Upsert user
    await User.create({
      id: userId,
      tenant_id: tenantId,
      name: decoded.name || email.split('@')[0],
      email,
      role,
      status: 'active',
      id_token,
      token: appToken,
      created_at: now,
      invited_at: now,
      updated_at: now
    });

    let postmasterAccounts = [];
let totalPostmasterAccounts = 0;

let sndsAccounts = [];
let totalSndsAccounts = 0;

  // Postmaster accounts
  const postmasterRes = await ddb.query({
    TableName: 'ed_postmasterAccounts',
    KeyConditionExpression: 'tenant_id = :tid',
    ExpressionAttributeValues: {
      ':tid': tenantId
    },
    ProjectionExpression: 'account_id, created_at, updated_at, #s, email',
    ExpressionAttributeNames: {
      '#s': 'status'
    }
  }).promise();

  postmasterAccounts = postmasterRes.Items || [];
  totalPostmasterAccounts = postmasterAccounts.length;

    const sndsRes = await ddb.query({
      TableName: 'ed_sndsAccounts',
      IndexName: 'tenant_id-index',
      KeyConditionExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: {
        ':tid': tenantId
      }
    }).promise();

    sndsAccounts = sndsRes.Items || [];
    totalSndsAccounts = sndsAccounts.length;

    // Step 7: Store session + redirect
    res.cookie('access_token', appToken, {
      httpOnly: true,         // ✅ Secure from JS
      secure: true,           // ✅ Only sent over HTTPS
      sameSite: 'Lax',        // ✅ Safe for most flows (or 'Strict' for highest security)
      maxAge: 3600 * 1000     // 1 hour
    });
    // res.redirect("/users/profile");
    res.json({
      token:appToken,
      expires_at:3600 * 1000,
      totalPostmasterAccounts,
      totalSndsAccounts
    })
  } catch (err) {
    console.error('Auth callback error:', err);
    res.status(500).json({ error: 'Callback failed', details: err.message });
  }
});

// ✅ /auth/token – Get token via email/password login
router.post('/token', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: 'Email and password required' });

  try {
    const tokenRes = await axios.post(`${COGNITO_DOMAIN}/oauth2/token`, new URLSearchParams({
      grant_type: 'password',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      username: email,
      password:password,
      scope: 'email openid profile'
    }), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    res.json(tokenRes.data);
  } catch (err) {
    console.log(err)
    res.status(401).json({ message: 'Invalid credentials', error: err.message });
  }
});

// ✅ /auth/logout – Clear session and redirect to Cognito logout
router.get('/logout', (req, res) => {
  req.session.destroy(() => {
    const logoutUrl = `${COGNITO_DOMAIN}/logout` +
      `?client_id=${CLIENT_ID}` +
      `&logout_uri=${encodeURIComponent('http://localhost:3000/')}`;
    res.redirect(logoutUrl);
  });
});

module.exports = router;