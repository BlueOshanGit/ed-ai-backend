const AWS = require('aws-sdk');
const axios = require('axios');
const ddb = new AWS.DynamoDB.DocumentClient();
const { extractDateFromName } = require('../utils/date.utils');
const { getValidAccessToken } = require('../utils/oauth.utils');

module.exports = async function syncJob({ tenant_id, account_id, job_id, email, role }) {
  console.log('🔁 Starting sync job for account:', account_id);

  const account = await ddb.get({
    TableName: 'ed_postmasterAccounts',
    Key: { tenant_id, account_id }
  }).promise();

  const token = await getValidAccessToken(account.Item);
  const now = new Date();
  const start = new Date();
  start.setDate(now.getDate() - 120);

  const params = {
    'startDate.year': start.getUTCFullYear(),
    'startDate.month': start.getUTCMonth() + 1,
    'startDate.day': start.getUTCDate(),
    'endDate.year': now.getUTCFullYear(),
    'endDate.month': now.getUTCMonth() + 1,
    'endDate.day': now.getUTCDate(),
    pageSize: 1000
  };

  const domains = await ddb.query({
    TableName: 'ed_postmasterDomains',
    IndexName: 'account_id-index',
    KeyConditionExpression: 'account_id = :aid',
    ExpressionAttributeValues: {
      ':aid': account_id
    }
  }).promise();

  for (const domainItem of domains.Items) {
    const domain = domainItem.domain;
    let stats = [];
    let latestStat = null;
    let latestDate = null;
    let noData = false;

    try {
      const res = await axios.get(`https://gmailpostmastertools.googleapis.com/v1beta1/domains/${domain}/trafficStats`, {
        headers: { Authorization: `Bearer ${token}` },
        params
      });

      stats = res.data.trafficStats || [];

      if (stats.length > 0) {
        latestStat = stats.reduce((a, b) => {
          const da = extractDateFromName(a.name);
          const db = extractDateFromName(b.name);
          return da > db ? a : b;
        });
        latestDate = extractDateFromName(latestStat.name);

        // store per-date stats
        for (const stat of stats) {
          const date = extractDateFromName(stat.name);
          if (!date) continue;
          await ddb.put({
            TableName: 'ed_postmasterStats',
            Item: {
              domain,
              date,
              tenant_id,
              account_id,
              metrics: stat,
              created_at: new Date().toISOString()
            }
          }).promise();
        }
      } else {
        noData = true;
      }

    } catch (err) {
      console.warn(`⚠️ Failed to sync stats for ${domain}`, err?.response?.data || err.message);
      noData = true;
    }

    // update domain record
    await ddb.update({
      TableName: 'ed_postmasterDomains',
      Key: { account_id, domain },
      UpdateExpression: 'SET latestDate = :ld, latestStats = :ls, noData = :nd, updated_at = :u',
      ExpressionAttributeValues: {
        ':ld': latestDate,
        ':ls': latestStat,
        ':nd': noData,
        ':u': new Date().toISOString()
      }
    }).promise();
  }

  // Mark account as completed
  await ddb.update({
    TableName: 'ed_postmasterAccounts',
    Key: { tenant_id, account_id },
    UpdateExpression: 'SET #s = :s, updated_at = :u',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: {
      ':s': 'completed',
      ':u': new Date().toISOString()
    }
  }).promise();

  console.log(`✅ Sync job complete for account ${account_id}`);
  //TODO Email Alert
};
