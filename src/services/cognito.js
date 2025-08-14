const AWS = require('aws-sdk');
const { USER_POOL_ID } = require('../config/cognito');
const cognito = new AWS.CognitoIdentityServiceProvider();

exports.createUser = async ({ email, tenant_id, role }) => {
  return await cognito.adminCreateUser({
    UserPoolId: USER_POOL_ID,
    Username: email,
    UserAttributes: [
      { Name: 'email', Value: email },
      { Name: 'email_verified', Value: 'true' },
      { Name: 'custom:tenant_id', Value: tenant_id },
      { Name: 'custom:role', Value: role }
    ],
    DesiredDeliveryMediums: ['EMAIL']
  }).promise();
};

exports.countUsersByTenant = async (tenant_id) => {
  const users = await cognito.listUsers({
    UserPoolId: USER_POOL_ID,
    Filter: `custom:tenant_id = \"${tenant_id}\"`
  }).promise();

  return users.Users.length;
};
