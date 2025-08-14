const AWS = require('aws-sdk');
const axios = require('axios');
const ddb = new AWS.DynamoDB.DocumentClient();
const { extractDateFromName } = require('../utils/date.utils');
const { getValidAccessToken } = require('../utils/oauth.utils');

module.exports = async function updateLatestStats() {
  const domains = await ddb.scan({ TableName: 'ed_postmasterDomains' }).promise();

  for (const d of domains.Items) {
    const account = await ddb.get({
      TableName: 'ed_postmasterAccounts',
      Key: { tenant_id: d.tenant_id, account_id: d.account_id }
    }).promise();

    const token = await getValidAccessToken(account.Item);

    // Get date range: last 3 days
    const today = new Date();
    const start = new Date();
    start.setDate(today.getDate() - 3);

    const params = {
      'startDate.year': start.getUTCFullYear(),
      'startDate.month': start.getUTCMonth() + 1,
      'startDate.day': start.getUTCDate(),
      'endDate.year': today.getUTCFullYear(),
      'endDate.month': today.getUTCMonth() + 1,
      'endDate.day': today.getUTCDate(),
      pageSize: 1000
    };

    try {
      const statsRes = await axios.get(`https://gmailpostmastertools.googleapis.com/v1beta1/domains/${d.domain}/trafficStats`, {
        headers: { Authorization: `Bearer ${token}` },
        params
      });

      const stats = statsRes.data.trafficStats || [];
      if (!stats.length) {
        console.log(`⚠️ No stats found for ${d.domain}`);
        continue;
      }

      // Sort to get most recent entry
      let latest = null;
      let latestDate = null;

      for (const stat of stats) {
        const date = extractDateFromName(stat.name);
        if (!date) continue;

        // Insert per-date record
        await ddb.put({
          TableName: 'ed_postmasterStats',
          Item: {
            domain: d.domain,
            date,
            tenant_id: d.tenant_id,
            account_id: d.account_id,
            metrics: stat
          }
        }).promise();

        // Check for latest
        if (!latestDate || date > latestDate) {
          latestDate = date;
          latest = stat;
        }
      }

      // Update latest in domain table if found
      if (latest && latestDate) {
        await ddb.update({
          TableName: 'ed_postmasterDomains',
          Key: { account_id: d.account_id, domain: d.domain },
          UpdateExpression: 'set latestStats = :ls, latestDate = :ld, updated_at = :u',
          ExpressionAttributeValues: {
            ':ls': latest,
            ':ld': latestDate,
            ':u': new Date().toISOString()
          }
        }).promise();
      }

    } catch (err) {
      console.warn(`❌ Failed stat update for ${d.domain}:`, err?.response?.data || err.message);
    }
  }
};