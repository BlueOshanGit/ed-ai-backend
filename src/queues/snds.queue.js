const Queue = require('bull');
const { fetchAndStoreSNDS } = require('../services/snds.service');

const sndsQueue = new Queue('snds-sync', {
  redis: { host: '127.0.0.1', port: 6379 }
});

sndsQueue.process(async (job) => {
  const { tenant_id, account_id, access_key } = job.data;

  try {
    console.log(`📦 Processing SNDS job for account: ${account_id}`);
    const result = await fetchAndStoreSNDS({ tenant_id, account_id, access_key });

    const ddb = new (require('aws-sdk')).DynamoDB.DocumentClient();
    await ddb.update({
      TableName: 'ed_sndsAccounts',
      Key: { tenant_id, account_id },
      UpdateExpression: 'SET #s = :s, updated_at = :u',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':s': 'completed',
        ':u': new Date().toISOString()
      }
    }).promise();

    console.log(`✅ SNDS job completed: ${account_id}`);
    return result;
  } catch (err) {
    console.error(`❌ SNDS job failed: ${account_id}`, err.message);
    throw err;
  }
});

module.exports = sndsQueue;
