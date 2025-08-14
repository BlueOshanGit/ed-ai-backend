const AWS = require('aws-sdk');
const axios = require('axios');
const ddb = new AWS.DynamoDB.DocumentClient();
const { extractDateFromName } = require('../utils/date.utils');
const { getValidAccessToken } = require('../utils/oauth.utils');

module.exports = async function syncNewDomains() {
  const accounts = await ddb.scan({ TableName: 'ed_postmasterAccounts' }).promise();

  for (const acc of accounts.Items) {
    const token = await getValidAccessToken(acc);
    const domainRes = await axios.get('https://gmailpostmastertools.googleapis.com/v1beta1/domains', {
      headers: { Authorization: `Bearer ${token}` }
    });

    for (const d of domainRes.data.domains || []) {
      const domain = d.name.split('/')[1];
      const exists = await ddb.get({
        TableName: 'ed_postmasterDomains',
        Key: { account_id: acc.account_id, domain }
      }).promise();

      if (!exists.Item) {
        let stats = [], latestStat = null, latestDate = null, noData = false;
        try {
          const res = await axios.get(`https://gmailpostmastertools.googleapis.com/v1beta1/domains/${domain}/trafficStats`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { pageSize: 1000 }
          });
          stats = res.data.trafficStats || [];
          if (stats.length > 0) {
            latestStat = stats.reduce((a, b) => {
              const da = extractDateFromName(a.name);
              const db = extractDateFromName(b.name);
              return da > db ? a : b;
            });
            latestDate = extractDateFromName(latestStat.name);
          }
        } catch (_) {
          noData = true;
        }

        await ddb.put({
          TableName: 'ed_postmasterDomains',
          Item: {
            account_id: acc.account_id,
            domain,
            tenant_id: acc.tenant_id,
            latestDate,
            latestStats: latestStat,
            noData,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          }
        }).promise();

        for (const stat of stats) {
          const date = extractDateFromName(stat.name);
          if (date) {
            await ddb.put({
              TableName: 'ed_postmasterStats',
              Item: {
                domain,
                date,
                tenant_id: acc.tenant_id,
                account_id: acc.account_id,
                metrics: stat,
                created_at: new Date().toISOString()
              }
            }).promise();
          }
        }
      }
    }
  }
};
