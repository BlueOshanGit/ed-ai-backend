const AWS = require('aws-sdk');
const { v4: uuidv4 } = require('uuid');
const ddb = new AWS.DynamoDB.DocumentClient();
const sndsQueue = require('../queues/snds.queue');

// POST /snds/connect
exports.connectSNDS = async (req, res) => {
  const { tenant_id } = req.user;
  const { account_name, access_key } = req.body;

  if (!account_name || !access_key) {
    return res.status(400).json({ error: 'account_name and access_key required' });
  }

  // Ensure access_key is unique
  const existing = await ddb.query({
    TableName: 'ed_sndsAccounts',
    IndexName: 'access_key-index',
    KeyConditionExpression: 'access_key = :ak',
    ExpressionAttributeValues: { ':ak': access_key }
  }).promise();

  if (existing.Items.length > 0) {
    return res.status(400).json({ error: 'Access key already used' });
  }

  const account_id = uuidv4();
  const now = new Date().toISOString();

  await ddb.put({
    TableName: 'ed_sndsAccounts',
    Item: {
      tenant_id,
      account_id,
      account_name,
      access_key,
      status: 'inprogress',
      created_at: now,
      updated_at: now
    }
  }).promise();

  const job = await sndsQueue.add({ tenant_id, account_id, access_key });
  res.json({ message: 'SNDS connection started', account_id, job_id: job.id });
};

// GET /snds/accounts
exports.getAllAccounts = async (req, res) => {
  const { tenant_id } = req.user;

  const result = await ddb.query({
    TableName: 'ed_sndsAccounts',
    IndexName: 'tenant_id-index',
    KeyConditionExpression: 'tenant_id = :tid',
    ExpressionAttributeValues: { ':tid': tenant_id }
  }).promise();

  const simplified = result.Items.map(a => ({
    account_id: a.account_id,
    account_name: a.account_name,
    created_at: a.created_at,
    updated_at: a.updated_at,
    status: a.status
  }));

  res.json({ count: simplified.length, accounts: simplified });
};

// GET /snds/accounts/:account_id/ips
exports.getIPsForAccount = async (req, res) => {
  const { tenant_id } = req.user;
  const { account_id } = req.params;

  const result = await ddb.query({
    TableName: 'ed_sndsIPs',
    KeyConditionExpression: 'account_id = :aid',
    FilterExpression: 'tenant_id = :tid',
    ExpressionAttributeValues: {
      ':aid': account_id,
      ':tid': tenant_id
    }
  }).promise();

  res.json({ count: result.Items.length, ips: result.Items });
};

// GET /snds/ips/:ip/stats?start=YYYY-MM-DD&end=YYYY-MM-DD
exports.getStatsForIP = async (req, res) => {
  const { tenant_id } = req.user;
  const { ip } = req.params;
  const { start, end } = req.query;

  if (start && end) {
    const result = await ddb.query({
      TableName: 'ed_sndsStats',
      KeyConditionExpression: 'ip = :ip AND #date BETWEEN :start AND :end',
      FilterExpression: 'tenant_id = :tid',
      ExpressionAttributeNames: { '#date': 'date' },
      ExpressionAttributeValues: {
        ':ip': ip,
        ':start': start,
        ':end': end,
        ':tid': tenant_id
      }
    }).promise();

    return res.json({ ip, count: result.Items.length, stats: result.Items });
  }

  // No date range — return all
  const all = await ddb.query({
    TableName: 'ed_sndsStats',
    KeyConditionExpression: 'ip = :ip',
    FilterExpression: 'tenant_id = :tid',
    ExpressionAttributeValues: {
      ':ip': ip,
      ':tid': tenant_id
    }
  }).promise();

  res.json({ ip, count: all.Items.length, stats: all.Items });
};

exports.deleteAccount = async (req, res) => {
  const { tenant_id } = req.user;
  const { account_id } = req.params;

  if (!account_id) {
    return res.status(400).json({ error: 'Missing account_id in params' });
  }

  try {
    // 1. Delete the SNDS Account entry
    await ddb.delete({
      TableName: 'ed_sndsAccounts',
      Key: { tenant_id, account_id }
    }).promise();

    // 2. Query and batch delete all related IPs
    const ipsRes = await ddb.query({
      TableName: 'ed_sndsIPs',
      KeyConditionExpression: 'account_id = :aid',
      FilterExpression: 'tenant_id = :tid',
      ExpressionAttributeValues: {
        ':aid': account_id,
        ':tid': tenant_id
      }
    }).promise();

    const ipDeleteRequests = ipsRes.Items.map(ip => ({
      DeleteRequest: {
        Key: {
          account_id: ip.account_id,
          ip: ip.ip
        }
      }
    }));

    while (ipDeleteRequests.length > 0) {
      const batch = ipDeleteRequests.splice(0, 25);
      await ddb.batchWrite({
        RequestItems: {
          'ed_sndsIPs': batch
        }
      }).promise();
    }

    // 3. Optionally: Delete stats related to those IPs
    // ⚠️ Only safe if ip is unique to this tenant & account
    for (const ipItem of ipsRes.Items) {
      const statsRes = await ddb.query({
        TableName: 'ed_sndsStats',
        KeyConditionExpression: 'ip = :ip',
        FilterExpression: 'tenant_id = :tid',
        ExpressionAttributeValues: {
          ':ip': ipItem.ip,
          ':tid': tenant_id
        }
      }).promise();

      const statDeleteRequests = statsRes.Items.map(stat => ({
        DeleteRequest: {
          Key: {
            ip: stat.ip,
            date: stat.date
          }
        }
      }));

      while (statDeleteRequests.length > 0) {
        const batch = statDeleteRequests.splice(0, 25);
        await ddb.batchWrite({
          RequestItems: {
            'ed_sndsStats': batch
          }
        }).promise();
      }
    }

    res.json({ message: 'SNDS account and associated data deleted successfully' });
  } catch (err) {
    console.error('❌ Error deleting SNDS account:', err);
    res.status(500).json({ error: 'Failed to delete SNDS account' });
  }
};