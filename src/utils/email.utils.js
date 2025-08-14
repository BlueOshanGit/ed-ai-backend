const AWS = require('aws-sdk');
const SES = new AWS.SES();

exports.sendSyncCompletionEmail = async ({ to, tenant_id }) => {
  const params = {
    Source: 'no-reply@yourdomain.com',
    Destination: { ToAddresses: [to] },
    Message: {
      Subject: { Data: 'Postmaster Sync Complete' },
      Body: {
        Text: {
          Data: `Hi,\n\nThe Google Postmaster data sync for tenant ${tenant_id} is complete.\nYou can now view updated reputation statistics in your dashboard.\n\nRegards,\nTeam`
        }
      }
    }
  };
  return SES.sendEmail(params).promise();
};
