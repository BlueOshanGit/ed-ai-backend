const ddb = require('../config/aws');
const TABLE = 'ed_IPReputations';

const getByIp = async (report_id,ip) => {
  const res = await ddb.get({
    TableName: TABLE,
    Key: { report_id, ip:ip }
  }).promise();

  return res.Item;
};

const insert = async (item) => {
  console.log(item)
  return ddb.put({
    TableName: TABLE,
    Item: item
  }).promise();
};

module.exports = { getByIp, insert };
