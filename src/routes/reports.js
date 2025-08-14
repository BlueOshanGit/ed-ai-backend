const express = require('express');
const router = express.Router();
const ddb = require('../config/aws');
const verifyToken = require('../middlewares/verifyAppToken');
const SEED_ACCOUNTS = require('../config/seedAccounts.json');

const REPORTS_TABLE = 'ed_Reports';
const RESULTS_TABLE = 'ed_SeedTestResults';

router.post('/create', verifyToken, async (req, res) => {
  let { report_id, description, spam_filters, mail_providers } = req.body;
  report_id = report_id.replace("ID:","");
  if (!report_id || !Array.isArray(spam_filters) || !Array.isArray(mail_providers)) {
    return res.status(400).json({ error: 'Missing or invalid input fields' });
  }

  const now = new Date().toISOString();
  const { tenant_id, sub: user_id } = req.user;

  try {
    // 🔍 Check for existing report
    const existing = await ddb.get({
      TableName: REPORTS_TABLE,
      Key: { tenant_id: tenant_id, id: report_id }
    }).promise();

    if (existing.Item) {
      return res.status(400).json({ error: 'Report ID already exists' });
    }

    // ✅ Create new report
    const reportItem = {
      id: report_id,
      tenant_id,
      description: description || '',
      spam_filters,
      mail_providers,
      inbox_count: 0,
      tabs_count: 0,
      spam_count: 0,
      missing_count: SEED_ACCOUNTS.length,
      total_sent: SEED_ACCOUNTS.length,
      status: 'pending',
      created_at: now,
      updated_at: now,
      last_synced: null,
      name: `Seed Test - ${now}`
    };

    await ddb.put({ TableName: REPORTS_TABLE, Item: reportItem }).promise();

    // ✅ Create placeholder seed test result for each seed email
    const placeholders = SEED_ACCOUNTS.map(account => ({
      report_id,                  // partition key
      email: account.email,       // sort key
      tenant_id,
      placement: 'missing',
      folder: null,
      ip: null,
      dkim: null,
      dmarc: null,
      spf: null,
      domain: null,
      headers: null,
      delivered_in: null,
      body_html: null,
      raw_message: null,
      found_at: null,
      created_at: now,
      updated_at: now,
      status: 'pending'
    }));

    await Promise.all(placeholders.map(item =>
      ddb.put({ TableName: RESULTS_TABLE, Item: item }).promise()
    ));

    return res.status(201).json({ message: 'Report and seed test results created successfully' });

  } catch (err) {
    console.error('❌ Error creating report:', err);
    return res.status(500).json({ error: 'Failed to create report', details: err.message });
  }
});

// ✅ Get report by report_id
router.get('/:report_id', verifyToken, async (req, res) => {
  const { report_id } = req.params;
  const { tenant_id } = req.user;

  try {
    const result = await ddb.get({
      TableName: REPORTS_TABLE,
      Key: { tenant_id, id:report_id }
    }).promise();

    const report = result.Item;
    if (!report || report.tenant_id !== tenant_id) {
      return res.status(404).json({ error: 'Report not found or unauthorized' });
    }

    res.json(report);
  } catch (err) {
    console.error('Error fetching report:', err);
    res.status(500).json({ error: 'Failed to fetch report' });
  }
});

// ✅ Get report by report_id
router.get('/:report_id/results', verifyToken, async (req, res) => {
  const { report_id } = req.params;
  const { tenant_id } = req.user;
  console.log(tenant_id)
  try {
    const result = await ddb.query({
      TableName: RESULTS_TABLE,
      IndexName: "report_id-index",
      KeyConditionExpression: 'report_id = :rid',
      ExpressionAttributeValues: { ':rid': report_id }
    }).promise();
    console.log(result)
    const report = result.Items;
    res.json(report);
  } catch (err) {
    console.error('Error fetching report:', err);
    res.status(500).json({ error: 'Failed to fetch report' });
  }
});

// ✅ Get all reports for tenant
router.get('/', verifyToken, async (req, res) => {
  const { tenant_id } = req.user;
  console.log(tenant_id);
  try {
    const result = await ddb.query({
      TableName: REPORTS_TABLE,
      IndexName: 'tenant_id-index', // Must be created in DynamoDB
      KeyConditionExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: { ':tid': tenant_id }
    }).promise();
    console.log(result)
    res.json(result.Items);
  } catch (err) {
    console.error('Error fetching reports:', err);
    res.status(500).json({ error: 'Failed to fetch reports' });
  }
});

router.get('/reputation', verifyToken, async (req, res) => {
  const { tenant_id } = req.user;
  try {
    const result = await ddb.query({
      TableName: 'ed_IPReputations',
      IndexName: 'tenant_id-index',
      KeyConditionExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: { ':tid': tenant_id }
    }).promise();
    res.json(result.Items);
  } catch (err) {
    console.error('Error fetching reports:', err);
    res.status(500).json({ error: 'Failed to fetch reports' });
  }
});

router.get('/:report_id/reputation', verifyToken, async (req, res) => {
  const { report_id } = req.params;
  const { tenant_id } = req.user;

  if (!report_id) {
    return res.status(400).json({ error: 'Missing report_id in params' });
  }

  try {
    const result = await ddb.query({
      TableName: 'ed_IPReputations',
      KeyConditionExpression: 'report_id = :rid',
      ExpressionAttributeValues: {
        ':rid': report_id
      }
    }).promise();

    res.json({
      report_id,
      count: result.Items.length,
      reputations: result.Items
    });
  } catch (err) {
    console.error('❌ Error fetching reputations:', err.message);
    res.status(500).json({ error: 'Failed to fetch IP reputations' });
  }
});

// DELETE /reports/:report_id - Delete report and its associated results
router.delete('/:report_id', verifyToken, async (req, res) => {
  const { report_id } = req.params;
  const { tenant_id } = req.user;

  if (!report_id) {
    return res.status(400).json({ error: 'Missing report_id in params' });
  }

  try {
    // 1. Delete the report from REPORTS_TABLE
    await ddb.delete({
      TableName: REPORTS_TABLE,
      Key: { tenant_id, id: report_id }
    }).promise();

    // 2. Query all results related to the report_id
    const result = await ddb.query({
      TableName: RESULTS_TABLE,
      IndexName: 'report_id-index',
      KeyConditionExpression: 'report_id = :rid',
      ExpressionAttributeValues: {
        ':rid': report_id
      }
    }).promise();

    // 3. Delete each item using batchWrite (max 25 items per batch)
    const deleteRequests = result.Items.map(item => ({
      DeleteRequest: {
        Key: {
          report_id: item.report_id,
          email: item.email
        }
      }
    }));

    while (deleteRequests.length > 0) {
      const batch = deleteRequests.splice(0, 25);
      await ddb.batchWrite({
        RequestItems: {
          [RESULTS_TABLE]: batch
        }
      }).promise();
    }

    return res.status(200).json({ message: 'Report and associated results deleted successfully' });
  } catch (err) {
    console.error('❌ Error deleting report:', err);
    res.status(500).json({ error: 'Failed to delete report' });
  }
});

module.exports = router;
