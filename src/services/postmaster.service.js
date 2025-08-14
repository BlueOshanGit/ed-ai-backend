const axios = require('axios');
const AWS = require('aws-sdk');
const crypto = require('crypto');
const ddb = new AWS.DynamoDB.DocumentClient();
const postmasterQueue = require('../queues/postmaster.queue');
const { extractDateFromName } = require('../utils/date.utils');

exports.handleOAuthCallback = async (req) => {
    const { code } = req.body;
    const { tenant_id, email, role } = req.user;
    const now = new Date().toISOString();
  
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
  
    // 2. Get user profile
    const profile = await axios.get('https://people.googleapis.com/v1/people/me?personFields=emailAddresses,names', {
      headers: { Authorization: `Bearer ${access_token}` }
    });
  
    const name = profile.data.names?.[0]?.displayName || 'Unknown';
    const accountEmail = profile.data.emailAddresses?.[0]?.value || 'unknown@example.com';
  
    const account_id = crypto.randomUUID();
    const job_id = crypto.randomUUID();
  
    // 3. Store account info
    await ddb.put({
      TableName: 'ed_postmasterAccounts',
      Item: {
        tenant_id,
        account_id,
        email: accountEmail,
        name,
        access_token,
        refresh_token,
        expires_at,
        status: 'inprogress',
        job_id,
        created_at: now,
        updated_at: now
      }
    }).promise();
  
    // 4. Fetch verified domains
    const domainRes = await axios.get('https://gmailpostmastertools.googleapis.com/v1beta1/domains', {
      headers: { Authorization: `Bearer ${access_token}` }
    });
  
    const domains = domainRes.data.domains || [];
  
    for (const d of domains) {
      const domain = d.name.split('/')[1];
  
      await ddb.put({
        TableName: 'ed_postmasterDomains',
        Item: {
          account_id,
          domain,
          tenant_id,
          latestDate: null,
          latestStats: null,
          noData: false,
          created_at: now,
          updated_at: now
        }
      }).promise();
    }
  
    // 5. Push to queue for traffic stat sync
    try {
      const job = await postmasterQueue.add(
        { tenant_id, account_id, job_id, email, role },
        { jobId: job_id }
      );
      console.log(`📥 Job enqueued: ${job.id}`);
    } catch (err) {
      console.error('❌ Failed to enqueue job:', err);
    }
  
    return { message: 'Postmaster account connected. Sync started.', job_id, account_id };
  };

exports.getSyncJobStatus = async (req) => {
  const { job_id } = req.params;
  const { tenant_id } = req.user;
try {
    const result = await ddb.query({
        TableName: 'ed_postmasterAccounts',
        IndexName:"job_id-index",
        KeyConditionExpression: 'job_id = :j',
        ExpressionAttributeValues: {
          ':j': job_id
        }
      }).promise();
      console.log(result.Items)
      const account = result.Items?.[0];
      if (!account) throw new Error('Job not found');
    
      return { job_id, status: account.status };
} catch (error) {
    console.log(error)
}
};
