const ddb = require('../config/aws');
const TABLE = 'ed_IPReputations';

const create = (item) => ddb.put({ TableName: TABLE, Item: item }).promise();
const getById = (report_id, ip) => ddb.get({ TableName: TABLE, Key: { report_id, ip } }).promise().then(res => res.Item);
const getAllByReport = (report_id) => ddb.query({
  TableName: TABLE,
  KeyConditionExpression: 'report_id = :rid',
  ExpressionAttributeValues: { ':rid': report_id }
}).promise().then(res => res.Items);
const deleteById = (report_id, ip) => ddb.delete({ TableName: TABLE, Key: { report_id, ip } }).promise();

module.exports = { create, getById, getAllByReport, deleteById };
