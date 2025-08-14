const ddb = require('../config/aws');
const TABLE = 'ed_Reports';

const create = (report) => ddb.put({ TableName: TABLE, Item: report }).promise();
const getById = (tenant_id, id) => ddb.get({ TableName: TABLE, Key: { tenant_id, id } }).promise().then(res => res.Item);
const getAllByTenant = (tenant_id) => ddb.query({
  TableName: TABLE,
  KeyConditionExpression: 'tenant_id = :tid',
  ExpressionAttributeValues: { ':tid': tenant_id }
}).promise().then(res => res.Items);
const updateById = (tenant_id, id, updates) => ddb.update({
  TableName: TABLE,
  Key: { tenant_id, id },
  UpdateExpression: 'set #title = :title, #status = :status',
  ExpressionAttributeNames: { '#title': 'title', '#status': 'status' },
  ExpressionAttributeValues: { ':title': updates.title, ':status': updates.status },
  ReturnValues: 'ALL_NEW'
}).promise();
const deleteById = (tenant_id, id) => ddb.delete({ TableName: TABLE, Key: { tenant_id, id } }).promise();

module.exports = { create, getById, getAllByTenant, updateById, deleteById };
