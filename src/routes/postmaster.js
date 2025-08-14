const express = require('express');
const router = express.Router();
const AWS = require('aws-sdk');
const ddb = new AWS.DynamoDB.DocumentClient();
const verifyToken = require('../middlewares/verifyAppToken');
const { connectPostmaster, getJobStatus } = require('../controllers/postmaster.controller');
const runSyncJob = require('../jobs/postmaster.syncjob');
const runNewDomainScan = require('../jobs/postmaster.domainsync');
const runLatestRefresh = require('../jobs/postmaster.refreshlatest');

router.post('/oauth/token', verifyToken, connectPostmaster);
router.get('/job/:job_id/status', verifyToken, getJobStatus);
router.post('/oauth/callback', (req, res) => {
  const { code, state } = req.body; 
  console.log(code)
  if (!code) {
    return res.status(400).json({ message: "Code not found in request body" });
  }
  return res.json({ code, state });
});


// Test endpoint: Run syncJob manually
router.post('/test/sync-job', verifyToken, async (req, res) => {
const { tenant_id, email, role } = req.user;

// For testing, you may hardcode or dynamically fetch account_id
const account_id = req.body.account_id;
if (!account_id) return res.status(400).json({ error: 'account_id required' });

await runSyncJob({ tenant_id, account_id, job_id: 'manual-test', email, role });
res.json({ message: 'syncJob executed for testing' });
});

// Test endpoint: Discover new domains
router.post('/test/discover-domains', async (req, res) => {
await runNewDomainScan();
res.json({ message: 'syncNewDomains executed' });
});

// Test endpoint: Refresh latest stats
router.post('/test/refresh-latest', async (req, res) => {
await runLatestRefresh();
res.json({ message: 'refreshLatestStats executed' });
});

// routes/postmaster.routes.js (extended route)
router.get('/domains/:domain/stats', verifyToken, async (req, res) => {
    const { domain } = req.params;
    const { start, end } = req.query;
    const { tenant_id } = req.user;
  
    const parseDate = (d) => {
      if (/^\\d{2}-\\d{2}-\\d{4}$/.test(d)) {
        const [dd, mm, yyyy] = d.split('-');
        return `${yyyy}-${mm}-${dd}`;
      }
      return d; // assume it's already in YYYY-MM-DD
    };
  
    let queryInput = {
      TableName: 'ed_postmasterStats',
      KeyConditionExpression: '#domain = :d',
      ExpressionAttributeNames: { '#domain': 'domain' },
      ExpressionAttributeValues: { ':d': domain }
    };
  
    // If both start and end are provided, add date range condition
    if (start && end) {
      const startDate = parseDate(start);
      const endDate = parseDate(end);
  
      queryInput.KeyConditionExpression += ' AND #date BETWEEN :start AND :end';
      queryInput.ExpressionAttributeNames['#date'] = 'date';
      queryInput.ExpressionAttributeValues[':start'] = startDate;
      queryInput.ExpressionAttributeValues[':end'] = endDate;
    }
  
    try {
      const result = await ddb.query(queryInput).promise();
      const filtered = result.Items?.filter(i => i.tenant_id === tenant_id) || [];
      res.json({ domain, count: filtered.length, stats: filtered });
    } catch (err) {
      console.error(`❌ Failed to fetch stats for ${domain}:`, err.message);
      res.status(500).json({ error: 'Failed to fetch stats' });
    }
  });
  

// router.get('/queue/:job_id', async (req, res) => {
// const job = await postmasterQueue.getJob(req.params.job_id);
// if (!job) return res.status(404).json({ error: 'Job not found' });

// const state = await job.getState();
// res.json({
//     id: job.id,
//     state,
//     attemptsMade: job.attemptsMade,
//     failedReason: job.failedReason,
//     returnValue: job.returnvalue
// });
// });

  router.get('/accounts', verifyToken, async (req, res) => {
    const { tenant_id } = req.user;
  
    try {
      const result = await ddb.query({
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
      res.json(result.Items);
    } catch (err) {
      console.error('Error fetching accounts:', err);
      res.status(500).json({ error: 'Failed to fetch accounts' });
    }
  });
  
  // GET /postmaster/accounts/:account_id/domains
router.get('/accounts/:account_id/domains', verifyToken, async (req, res) => {
    const { tenant_id } = req.user;
    const { account_id } = req.params;
  
    try {
      const result = await ddb.query({
        TableName: 'ed_postmasterDomains',
        IndexName: 'account_id-index', // Required GSI!
        KeyConditionExpression: 'account_id = :aid',
        ExpressionAttributeValues: {
          ':aid': account_id
        }
      }).promise();
  
      // Optional: filter by tenant if not part of the key
      const domains = result.Items.filter(d => d.tenant_id === tenant_id);
  
      res.json(domains);
    } catch (err) {
      console.error('Error fetching domains:', err);
      res.status(500).json({ error: 'Failed to fetch domains' });
    }
  });

// DELETE /postmaster/accounts/:account_id
router.delete('/accounts/:account_id', verifyToken, async (req, res) => {
  const { tenant_id } = req.user;
  const { account_id } = req.params;

  try {
    // 1. Delete the Postmaster account
    await ddb.delete({
      TableName: 'ed_postmasterAccounts',
      Key: { tenant_id, account_id }
    }).promise();

    // 2. Fetch domains associated with the account
    const domainResult = await ddb.query({
      TableName: 'ed_postmasterDomains',
      IndexName: 'account_id-index',
      KeyConditionExpression: 'account_id = :aid',
      ExpressionAttributeValues: {
        ':aid': account_id
      }
    }).promise();

    const domains = domainResult.Items || [];

    // 3. Delete domains
    const deleteDomainRequests = domains.map((d) => ({
      DeleteRequest: {
        Key: {
          domain: d.domain,
          account_id: d.account_id
        }
      }
    }));

    while (deleteDomainRequests.length) {
      const batch = deleteDomainRequests.splice(0, 25);
      await ddb.batchWrite({
        RequestItems: {
          'ed_postmasterDomains': batch
        }
      }).promise();
    }

    // 4. Delete stats for each domain
    for (const d of domains) {
      const statQuery = await ddb.query({
        TableName: 'ed_postmasterStats',
        KeyConditionExpression: '#domain = :d',
        ExpressionAttributeNames: { '#domain': 'domain' },
        ExpressionAttributeValues: { ':d': d.domain }
      }).promise();

      const statDeletes = (statQuery.Items || []).map((item) => ({
        DeleteRequest: {
          Key: {
            domain: item.domain,
            date: item.date
          }
        }
      }));

      while (statDeletes.length) {
        const batch = statDeletes.splice(0, 25);
        await ddb.batchWrite({
          RequestItems: {
            'ed_postmasterStats': batch
          }
        }).promise();
      }
    }

    res.json({
      message: `Account ${account_id} and all related data have been permanently deleted.`,
      domainsDeleted: domains.length
    });
  } catch (err) {
    console.error('❌ Error during account deletion:', err);
    res.status(500).json({ error: 'Failed to delete account and clean up data' });
  }
});


module.exports = router;