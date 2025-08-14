const express = require('express');
const auth = require('../middlewares/auth');
const requireAdmin = require('../middlewares/role');
const verifyAppToken = require('../middlewares/verifyAppToken');
const { createUser, countUsersByTenant } = require('../services/cognito');
const ddb = require('../config/aws');
const router = express.Router();

const ISP_MAP = {
  'gmail.com': 'Gmail',
  'yahoo.com': 'Yahoo',
  'outlook.com': 'Outlook',
  'hotmail.com': 'Outlook',
  'live.com': 'Outlook',
  'zohomail.in': 'Zoho',
  'zoho.com': 'Zoho',
  'aol.com': 'AOL',
  'awsapps.com': 'AWS WorkMail',
  'mailo.com': 'Mailo',
  'blu-edge.ai': 'Google Workspace'
};

const getISP = (email) => {
  if (!email) return 'unknown';
  const domain = email.split('@')[1]?.toLowerCase();

  if (domain.endsWith('onmicrosoft.com')) return 'Office 365';
  return ISP_MAP[domain] || domain.split('.')[0];
};

// Get user profile
router.get('/profile', verifyAppToken, async (req, res) => {

  const { tenant_id, email, role } = req.user;
  let postmasterAccounts = [];
  let totalPostmasterAccounts = 0;
  
  let sndsAccounts = [];
  let totalSndsAccounts = 0;

  let reports = [];
  let totalReports = 0;
  
    // Postmaster accounts
    const postmasterRes = await ddb.query({
      TableName: 'ed_postmasterAccounts',
      KeyConditionExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: {
        ':tid': tenant_id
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
          ':tid': tenant_id
        }
      }).promise();
  
      sndsAccounts = sndsRes.Items || [];
      totalSndsAccounts = sndsAccounts.length;

      const reportsRes = await ddb.query({
        TableName: 'ed_Reports',
        IndexName: 'tenant_id-index',
        KeyConditionExpression: 'tenant_id = :tid',
        ExpressionAttributeValues: {
          ':tid': tenant_id
        }
      }).promise();
  
      reports = reportsRes.Items || [];
      totalReports = reports.length;
  res.json({ email, role, totalPostmasterAccounts, totalSndsAccounts, totalReports });
});

router.get('/dashboard', verifyAppToken, async (req, res) => {
  const {tenant_id} = req.user;
  console.log(tenant_id);
  try {
    const reportsRes = await ddb.query({
      TableName: 'ed_Reports',
      IndexName: 'tenant_id-index',
      KeyConditionExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: { ':tid': tenant_id },
      ProjectionExpression: 'id'
    }).promise();
    console.log(reportsRes.Items)
    const reportIds = reportsRes.Items.map(r => r.id);
    const totalReports = reportIds.length;
    if (reportIds.length === 0) {
      return res.json({
        success: true,
        data: {
          totalSeedTest: 0,
          totalInbox: 0,
          totalTabs: 0,
          totalSpam: 0,
          totalMissing: 0,
          providerBreakdown: {}
        }
      });
    }

    let allResults = [];
    for (const report_id of reportIds) {
      const results = await ddb.query({
        TableName: 'ed_SeedTestResults',
        KeyConditionExpression: 'report_id = :rid',
        ExpressionAttributeValues: { ':rid': report_id },
        ProjectionExpression: 'placement, email'
      }).promise();
      console.log(results)
      allResults = allResults.concat(results.Items);
    }

    const summary = {
      totalReports,
      totalTriggered: allResults.length,
      totalInbox: 0,
      totalTabs: 0,
      totalSpam: 0,
      totalMissing: 0,
      providerBreakdown: {}
    };

    for (const item of allResults) {
      const placement = item.placement || 'missing';
      const isp = getISP(item.email);

      if (placement === 'inbox') summary.totalInbox++;
      else if (placement === 'tabs') summary.totalTabs++;
      else if (placement === 'spam') summary.totalSpam++;
      else summary.totalMissing++;

      if (!summary.providerBreakdown[isp]) {
        summary.providerBreakdown[isp] = { inbox: 0, tabs: 0, spam: 0, missing: 0 };
      }

      if (placement === 'inbox') summary.providerBreakdown[isp].inbox++;
      else if (placement === 'tabs') summary.providerBreakdown[isp].tabs++;
      else if (placement === 'spam') summary.providerBreakdown[isp].spam++;
      else summary.providerBreakdown[isp].missing++;
    }

    return res.json({ success: true, data: summary });

  } catch (err) {
    console.error('Dashboard fetch error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Update profile (example: just echoing input)
router.put('/profile', auth, (req, res) => {
  const { name } = req.body;
  res.json({ message: `Name updated to ${name}` });
});

// Create new user under same tenant
router.post('/create', auth, requireAdmin, async (req, res) => {
  const { email, role } = req.body;
  const tenant_id = req.user.tenant_id;

  if (!email || !role) {
    return res.status(400).json({ message: 'Email and role required' });
  }

  const userCount = await countUsersByTenant(tenant_id);
  if (userCount >= 3) {
    return res.status(403).json({ message: 'Max 3 users per tenant exceeded' });
  }

  try {
    await createUser({ email, tenant_id, role });
    res.status(201).json({ message: 'User invited' });
  } catch (err) {
    res.status(500).json({ message: 'User creation failed', error: err.message });
  }
});

// List all users in tenant
router.get('/list', auth, requireAdmin, async (req, res) => {
  const { tenant_id } = req.user;
  try {
    const AWS = require('aws-sdk');
    const { USER_POOL_ID } = require('../config/cognito');
    const cognito = new AWS.CognitoIdentityServiceProvider();

    const users = await cognito.listUsers({
      UserPoolId: USER_POOL_ID,
      Filter: `custom:tenant_id = \"${tenant_id}\"`
    }).promise();

    res.json(users.Users);
  } catch (err) {
    res.status(500).json({ message: 'Failed to list users', error: err.message });
  }
});

module.exports = router;