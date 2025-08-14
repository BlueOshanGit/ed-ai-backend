const ddb = require('../config/aws');
const TABLE = 'ed_Tenants';

const create = (tenant) => ddb.put({ TableName: TABLE, Item: tenant }).promise();
const getById = (id) => ddb.get({ TableName: TABLE, Key: { id } }).promise().then(res => res.Item);
const getAll = () => ddb.scan({ TableName: TABLE }).promise().then(res => res.Items);
const updateById = (id, updates) => ddb.update({
  TableName: TABLE,
  Key: { id },
  UpdateExpression: 'set #name = :name, #plan = :plan',
  ExpressionAttributeNames: { '#name': 'name', '#plan': 'plan' },
  ExpressionAttributeValues: { ':name': updates.name, ':plan': updates.plan },
  ReturnValues: 'ALL_NEW'
}).promise();
const deleteById = (id) => ddb.delete({ TableName: TABLE, Key: { id } }).promise();

module.exports = { create, getById, getAll, updateById, deleteById };
