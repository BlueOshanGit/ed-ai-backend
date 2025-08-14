const ddb = require('../config/aws');
const TABLE = 'ed_Users';

const create = (user) => ddb.put({ TableName: TABLE, Item: user }).promise();
const getById = (tenant_id, id) => ddb.get({ TableName: TABLE, Key: { tenant_id, id } }).promise().then(res => res.Item);
const getAllByTenant = (tenant_id) => ddb.query({
  TableName: TABLE,
  KeyConditionExpression: 'tenant_id = :tid',
  ExpressionAttributeValues: { ':tid': tenant_id }
}).promise().then(res => res.Items);
const updateById = (tenant_id, id, updates) => ddb.update({
  TableName: TABLE,
  Key: { tenant_id, id },
  UpdateExpression: 'set #name = :name, #email = :email, #role = :role',
  ExpressionAttributeNames: {
    '#name': 'name', '#email': 'email', '#role': 'role'
  },
  ExpressionAttributeValues: {
    ':name': updates.name, ':email': updates.email, ':role': updates.role
  },
  ReturnValues: 'ALL_NEW'
}).promise();
const deleteById = (tenant_id, id) => ddb.delete({ TableName: TABLE, Key: { tenant_id, id } }).promise();

module.exports = { create, getById, getAllByTenant, updateById, deleteById };
