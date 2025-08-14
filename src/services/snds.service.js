const axios = require('axios');
const zlib = require('zlib');
const { parse } = require('csv-parse/sync');
const AWS = require('aws-sdk');
const ddb = new AWS.DynamoDB.DocumentClient();
const { getSNDSApiDate, getPSTDateString } = require('../utils/snds.utils');

function formatDateForDynamo(input) {
  // Converts: "5/5/2025 12:00 PM" -> "2025-05-05"
  const [month, day, rest] = input.split('/');
  const [year] = rest.trim().split(' ');
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

exports.fetchAndStoreSNDS = async ({ tenant_id, account_id, access_key }) => {
  const apiDate = getSNDSApiDate(); // MMDDYY format for URL
  const dynamoDate = getPSTDateString(); // YYYY-MM-DD format for DB

  const url = `https://postmaster.live.com/snds/data.aspx?key=${access_key}&cmd=Download&date=${apiDate}`;

  const res = await axios.get(url, {
    responseType: 'arraybuffer',
    decompress: false
  });

  const unzipped = zlib.gunzipSync(res.data);
  const csvText = unzipped.toString('utf8');

  const csv = parse(csvText, {
    columns: [
      'IP',
      'StartDate',
      'EndDate',
      'RCPT Command Count',
      'DATA Command Count',
      'Message Recipients',
      'Filter Result',
      'Complaint Rate',
      'Trap Message Period',
      'Trap Hits',
      'Sample HELO',
      'JMR P1 Sender',
      'Comments',
      'Unused' // Some SNDS files include this extra column
    ],
    skip_empty_lines: true
  });

  const now = new Date().toISOString();
  const stored = [];

  for (const row of csv) {
    const ip = row['IP'];
    if (!ip) continue;

    const metrics = {
      rcpt: row['RCPT Command Count'],
      data: row['DATA Command Count'],
      recipients: row['Message Recipients'],
      filterResult: row['Filter Result'],
      complaintRate: row['Complaint Rate'],
      trapHits: row['Trap Hits'],
      helo: row['Sample HELO'],
      sender: row['JMR P1 Sender']
    };

    // ✅ Store in ed_sndsStats
    await ddb.put({
      TableName: 'ed_sndsStats',
      Item: {
        ip,
        date: dynamoDate,
        tenant_id,
        account_id,
        metrics,
        created_at: now,
        updated_at: now
      }
    }).promise();

    // ✅ Update ed_sndsIPs with latest stats
    await ddb.put({
      TableName: 'ed_sndsIPs',
      Item: {
        account_id,
        ip,
        tenant_id,
        latestDate: dynamoDate,
        latestStats: metrics,
        created_at: now,
        updated_at: now
      }
    }).promise();

    stored.push(ip);
  }

  return { date: dynamoDate, storedCount: stored.length };
};