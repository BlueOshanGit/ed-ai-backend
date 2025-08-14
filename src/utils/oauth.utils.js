const axios = require('axios');
const AWS = require('aws-sdk');
const ddb = new AWS.DynamoDB.DocumentClient();

exports.refreshAccessToken = async (refresh_token) => {
  const res = await axios.post('https://oauth2.googleapis.com/token', null, {
    params: {
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token,
      grant_type: 'refresh_token'
    },
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
  });

  return {
    access_token: res.data.access_token,
    expires_at: new Date(Date.now() + res.data.expires_in * 1000).toISOString()
  };
};

exports.getValidAccessToken = async (account) => {
  const expired = new Date(account.expires_at) <= new Date();
  if (!expired) return account.access_token;

  const { access_token, expires_at } = await exports.refreshAccessToken(account.refresh_token);

  await ddb.update({
    TableName: 'ed_postmasterAccounts',
    Key: { tenant_id: account.tenant_id, account_id: account.account_id },
    UpdateExpression: 'set access_token = :a, expires_at = :e, updated_at = :u',
    ExpressionAttributeValues: {
      ':a': access_token,
      ':e': expires_at,
      ':u': new Date().toISOString()
    }
  }).promise();

  return access_token;
};
