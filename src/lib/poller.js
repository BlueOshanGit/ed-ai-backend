// lib/poller.js
const imaps = require('imap-simple');
const axios = require('axios');
const { simpleParser } = require('mailparser');
const ddb = require('../config/aws');
const SEED_ACCOUNTS = require('../config/seedAccounts.json');
const ipReputation = require('../lib/ipReputation');
const checkDNSBL = require('../lib/blockListCheck');
const checkGoogleSafe = require('../lib/googleSafeCheck');
const net = require('net');
const dns = require('dns').promises;
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const REPORT_ID_REGEX = /ID:([a-zA-Z0-9]{4}:[a-zA-Z0-9]{4}:[a-zA-Z0-9]{4})/;
const SEED_FILE_PATH = path.join(__dirname, '../config/seedAccounts.json');

function readSeedAccounts() {
  return JSON.parse(fs.readFileSync(SEED_FILE_PATH, 'utf-8'));
}

function writeSeedAccounts(data) {
  fs.writeFileSync(SEED_FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
}

async function generateXOAuthToken({ email }) {
  const accounts = readSeedAccounts();
  const index = accounts.findIndex(acc => acc.email === email);
  if (index === -1) throw new Error(`Account not found: ${email}`);

  const account = accounts[index];
  const now = Math.floor(Date.now() / 1000);

  if (account.expires_at && now < account.expires_at && account.access_token) {
    console.log(`[🔐] Using cached token for ${email}`);
    return [`user=${email}`, `auth=Bearer ${account.access_token}`, '', ''].join('\x01');
  }

  console.log(`[🔄] Refreshing token for ${email}`);
  const res = await axios.post(
    'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID,
      client_secret: process.env.MICROSOFT_CLIENT_SECRET,
      refresh_token: account.refresh_token,
      grant_type: 'refresh_token',
      scope: 'https://outlook.office.com/IMAP.AccessAsUser.All'
    }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );

  const access_token = res.data.access_token;
  const expires_at = now + res.data.expires_in;

  accounts[index].access_token = access_token;
  accounts[index].expires_at = expires_at;
  writeSeedAccounts(accounts);

  return [`user=${email}`, `auth=Bearer ${access_token}`, '', ''].join('\x01');
}

function resolveIMAPHost(email) {
  const domain = email.split('@')[1].toLowerCase();
  if (domain.includes('gmail.com')) return 'imap.gmail.com';
  if (domain.includes('outlook.com') || domain.includes('hotmail.com')) return 'imap-mail.outlook.com';
  if (domain.includes('yahoo.com')) return 'imap.mail.yahoo.com';
  if (domain.includes('zoho.in')) return 'imap.zoho.in';
  if (domain.includes('zoho.com')) return 'imap.zoho.com';
  return 'imap.gmail.com';
}

function flattenBoxes(boxes, prefix = '') {
  let result = {};
  for (const [key, value] of Object.entries(boxes)) {
    const fullName = prefix ? `${prefix}${value.delimiter}${key}` : key;
    result[fullName] = value;
    if (value.children) {
      Object.assign(result, flattenBoxes(value.children, fullName));
    }
  }
  return result;
}

async function getValidFolders(connection) {
  const boxes = await new Promise((resolve, reject) => {
    connection.imap.getBoxes((err, mailboxes) => {
      if (err) return reject(err);
      resolve(mailboxes);
    });
  });

  const flatBoxes = flattenBoxes(boxes);
  const valid = [];

  for (const name of Object.keys(flatBoxes)) {
    const lower = name.toLowerCase();
    if (lower.includes('promotion') || lower.includes('newsletter')) {
      valid.push({ label: 'tabs', name });
    } else if (lower.includes('inbox')) {
      valid.push({ label: 'inbox', name });
    } else if (lower.includes('spam') || lower.includes('junk') || lower.includes('bulk')) {
      valid.push({ label: 'spam', name });
    }
  }
  return valid;
}

function extractIP(headers) {
  const received = headers.get('received');
  const lines = Array.isArray(received) ? received : [received];
  for (const line of lines) {
    const match = line.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
    if (match) return match[0];
  }
  return 'unknown';
}

function extractAuthResults(headers) {
  const results = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  const authHeader = headers.get('authentication-results') || headers.get('arc-authentication-results');
  if (!authHeader || typeof authHeader !== 'string') return results;
  if (/spf=pass/.test(authHeader)) results.spf = 'pass';
  else if (/spf=fail/.test(authHeader)) results.spf = 'fail';
  if (/dkim=pass/.test(authHeader)) results.dkim = 'pass';
  else if (/dkim=fail/.test(authHeader)) results.dkim = 'fail';
  if (/dmarc=pass/.test(authHeader)) results.dmarc = 'pass';
  else if (/dmarc=fail/.test(authHeader)) results.dmarc = 'fail';
  return results;
}

function extractSendingDomain(headers) {
  const receivedHeaders = headers.get('received');
  const lines = Array.isArray(receivedHeaders) ? receivedHeaders : [receivedHeaders];
  for (const line of lines) {
    const match = line.match(/from\s+([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\s+\(/);
    if (match) return match[1];
  }
  return 'unknown';
}

async function getTenantIdFromReport(report_id) {
  const result = await ddb.query({
    TableName: 'ed_Reports',
    IndexName: 'id-index',
    KeyConditionExpression: 'id = :rid',
    ExpressionAttributeValues: { ':rid': report_id }
  }).promise();
  return result.Items?.[0]?.tenant_id || null;
}

async function checkRDNS(ip) {
  try {
    const domains = await dns.reverse(ip);
    const rdns = domains[0];
    const lookup = await dns.lookup(rdns);
    const result = (lookup.address === ip);
    return {
      rdns,
      status: result ? 'pass' : 'fail',
      details: result
        ? `rDNS resolution successful: ${ip} <-> ${rdns}`
        : `Mismatch in forward-reverse resolution: ${ip} -> ${rdns} -> ${lookup.address}`
    };
  } catch (err) {
    return { status: 'fail', details: 'Reverse DNS lookup failed' };
  }
}

async function checkHeloDomain(domain, senderIP) {
  try {
    const lookup = await dns.lookup(domain);
    const match = lookup.address === senderIP;
    return {
      status: match ? 'pass' : 'fail',
      details: match
        ? `HELO domain ${domain} resolves to ${senderIP}`
        : `HELO domain ${domain} resolves to ${lookup.address}, expected ${senderIP}`
    };
  } catch (err) {
    return { status: 'fail', details: 'HELO domain lookup failed' };
  }
}

function checkWithSpamAssassin(rawEmail) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection({ host: 'localhost', port: 783 }, () => {
      client.write(`CHECK SPAMC/1.2\r\nContent-length: ${rawEmail.length}\r\n\r\n`);
      client.write(rawEmail);
    });

    let response = '';
    client.on('data', chunk => response += chunk.toString());
    client.on('end', () => resolve(response));
    client.on('error', err => reject(err));
  });
}

async function updateReportCounts(report_id, tenant_id) {
  const result = await ddb.query({
    TableName: 'ed_SeedTestResults',
    IndexName: 'report_id-index',
    KeyConditionExpression: 'report_id = :rid',
    ExpressionAttributeValues: {
      ':rid': report_id
    }
  }).promise();

  const total = SEED_ACCOUNTS.length;
  const missing = result.Items.filter(item => item.placement === 'missing').length;

  let inbox = 0, tabs = 0, spam = 0;
  for (const item of result.Items) {
    if (item.status === 'missing') continue;
    switch (item.placement) {
      case 'inbox': inbox++; break;
      case 'tabs': tabs++; break;
      case 'spam': spam++; break;
    }
  }

  const updated_at = new Date().toISOString();

  await ddb.update({
    TableName: 'ed_Reports',
    Key: { tenant_id, id: report_id },
    UpdateExpression: `
      SET inbox_count = :inbox,
          tabs_count = :tabs,
          spam_count = :spam,
          missing_count = :missing,
          total_sent = :total,
          updated_at = :updated
    `,
    ExpressionAttributeValues: {
      ':inbox': inbox,
      ':tabs': tabs,
      ':spam': spam,
      ':missing': missing,
      ':total': total,
      ':updated': updated_at
    }
  }).promise();

  console.log(`[📊] Updated report counts for ${report_id}`);
}


async function processInbox(account, updatedReports) {
  console.log(`[📬] Processing inbox for ${account.email}`);
  let imapAuth = {};
  if (account.oauth_provider === 'microsoft') {
    const xoauthToken = await generateXOAuthToken({ email: account.email });
    imapAuth = { xoauth2: Buffer.from(xoauthToken).toString('base64') };
  } else {
    imapAuth = {
      user: account.email,
      password: account.password
    };
  }

  const config = {
    imap: {
      host: account.host || resolveIMAPHost(account.email),
      port: 993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      user: account.email, // still required
      ...imapAuth,
      authTimeout: 5000,         // wait max 30s for auth
      connTimeout: 5000,         // wait max 20s for connection (custom)
      socketTimeout: 5000        // if no data transfer for 30s, close socket
    }
  };
  

  let connection;
  try {
    connection = await imaps.connect(config);
    console.log(`[✅] Connected to ${account.email}`);
  } catch (err) {
    console.error(`[❌ IMAP CONNECTION FAILED] ${account.email}: ${err.message}`);
    return;
  }

  let folders = [];
  try {
    folders = await getValidFolders(connection);
  } catch (err) {
    console.error(`[❌ FETCH FOLDERS FAILED] ${account.email}: ${err.message}`);
    await connection.end();
    return;
  }

  for (const folder of folders) {
    console.log(`[📁] Scanning folder "${folder.name}" for ${account.email}`);
    try {
      const box = await new Promise((resolve, reject) => {
        connection.imap.openBox(folder.name, false, (err, box) => {
          if (err) return reject(err);
          resolve(box);
        });
      });

      const messages = await connection.search(['UNSEEN'], { bodies: [''], struct: true });
      if (messages.length === 0) {
        console.log(`[📭] No new messages in ${folder.name} for ${account.email}`);
      }
      for (const item of messages) {
        const all = item.parts.find(part => part.which === '');
        const raw = all.body.toString('utf8');
        const parsed = await simpleParser(raw);
        const match = parsed.text?.match(REPORT_ID_REGEX);
        console.log(parsed.subject)
        if (!match) {
          console.warn(`[⚠️] No REPORT_ID found in message for ${account.email}`);
          continue;
        }

        const report_id = match[1].trim();
        const tenant_id = await getTenantIdFromReport(report_id);
        if (!tenant_id) {
          console.warn(`[⚠️] No tenant_id found for report_id ${report_id} - email ${account.email}`);
          continue;
        }

        const now = new Date().toISOString();
        const ip = extractIP(parsed.headers);
        const { spf, dkim, dmarc } = extractAuthResults(parsed.headers);
        const domain = extractSendingDomain(parsed.headers);
        const sentTime = parsed.date ? new Date(parsed.date) : null;

        const existingIP = await ddb.get({
          TableName: "ed_IPReputations",
          Key: { report_id, ip }
        }).promise();

        if (!existingIP.Item) {
          const rdnsResult = await checkRDNS(ip);
          const heloResult = await checkHeloDomain(domain, ip);
          const dnsblResult = await checkDNSBL(ip);
          const blocklist_pass = dnsblResult.passed.length;
          const blocklist_fail = dnsblResult.failed.length;
          const reputationItem = {
            ip,
            tenant_id,
            report_id,
            domain,
            spf,
            dkim,
            dmarc,
            rdns: rdnsResult,
            helloIp: heloResult,
            blocklists: dnsblResult,
            is_blacklisted: dnsblResult.failed.length > 0,
            created_at: now,
            updated_at: now
          };
          await ipReputation.insert(reputationItem);

          const urls = parsed.html?.match(/https?:\/\/[^\s">]+/g) || [];
          const googleSafeResult = await checkGoogleSafe(urls);

          await ddb.update({
            TableName: 'ed_Reports',
            Key: { tenant_id, id: report_id },
            UpdateExpression: 'SET email_from = :from, email_subject = :subject, rdns = :rdns, hello_ip = :helo, updated_at = :now, raw_message = :raw_message, body_html = :raw_html, google_safe = :google_safe, blocklist_pass = :blocklist_pass, blocklist_fail = :blocklist_fail',
            ExpressionAttributeValues: {
              ':from': parsed.from?.text || '',
              ':subject': parsed.subject || '',
              ':rdns': rdnsResult,
              ':helo': heloResult,
              ':now': now,
              ':raw_message': parsed.text,
              ':raw_html': parsed.html,
              ':google_safe': googleSafeResult,
              ':blocklist_pass': blocklist_pass,
              ':blocklist_fail': blocklist_fail
            }
          }).promise();
        }

        // Compute delivery time
        let deliveredTime = null;
        let deliveredIn = 'unknown';
        try {
          const receivedArr = Array.isArray(parsed.headers.get('received'))
            ? parsed.headers.get('received')
            : [parsed.headers.get('received')];
          const lastReceived = receivedArr[receivedArr.length - 1];
          const match = lastReceived?.match(/;\s*(.*)$/);
          if (match?.[1]) deliveredTime = new Date(match[1]);

          if (
            deliveredTime &&
            sentTime &&
            !isNaN(deliveredTime.getTime()) &&
            !isNaN(sentTime.getTime())
          ) {
            const diffSeconds = Math.floor((deliveredTime - sentTime) / 1000);
            deliveredIn = diffSeconds >= 0 && diffSeconds < 86400 * 30
              ? `${diffSeconds}s`
              : 'invalid';
          }
        } catch (e) {
          console.warn('[⚠️] Failed delivery time parse:', e.message);
        }

        console.log(`[📨 HEADERS for ${account.email}]`);
        console.log('From:', parsed.from?.text);
        console.log('Subject:', parsed.subject);
        console.log('Folder:', folder.name, '| Label:', folder.label);
        console.log('X-GM-LABELS:', parsed.headers.get('x-gm-labels') || 'N/A');
        console.log('Delivered-To:', parsed.headers.get('delivered-to') || 'N/A');
        console.log('Received:', parsed.headers.get('received') || 'N/A');
        console.log('Authentication-Results:', parsed.headers.get('authentication-results') || 'N/A');
        console.log('All Headers:', Object.fromEntries(parsed.headers.entries()));

        let placement = folder.label; // default to inbox/tabs/spam

        // Try Gmail tab override
        const xGmailLabel = parsed.headers.get('x-gm-labels');
        if (xGmailLabel && typeof xGmailLabel === 'string') {
          if (/Promotions/i.test(xGmailLabel)) {
            placement = 'tabs';
          } else if (/Social/i.test(xGmailLabel)) {
            placement = 'tabs'; // or use separate label like 'social'
          }
        }

        await ddb.update({
          TableName: 'ed_SeedTestResults',
          Key: {
            report_id,
            email: account.email
          },
          UpdateExpression: `
            SET placement = :placement,
                folder = :folder,
                tenant_id = :tenant_id,
                ip = :ip,
                delivered_in = :delivered,
                sent_time = :sentTime,
                delivered_time = :deliveredTime,
                spf = :spf,
                dkim = :dkim,
                dmarc = :dmarc,
                #domain = :domain,
                headers = :headers,
                found_at = :now,
                updated_at = :now,
                #status = :status
          `,
          ExpressionAttributeNames: {
            '#domain': 'domain',
            '#status': 'status'
          },
          ExpressionAttributeValues: {
            ':placement': placement,
            ':folder': folder.name,
            ':tenant_id': tenant_id,
            ':ip': ip,
            ':delivered': deliveredIn,
            ':sentTime': sentTime ? sentTime.toISOString() : null,
            ':deliveredTime': deliveredTime ? deliveredTime.toISOString() : null,
            ':spf': spf,
            ':dkim': dkim,
            ':dmarc': dmarc,
            ':domain': domain,
            ':headers': {
              from: parsed.from?.text,
              to: parsed.to?.text,
              subject: parsed.subject,
              date: deliveredTime ? deliveredTime.toISOString() : null,
              messageId: parsed.messageId
            },
            ':now': now,
            ':status': 'completed'
          }
        }).promise();

        try {
          await new Promise((resolve, reject) => {
            connection.imap.addFlags(item.attributes.uid, '\\Seen', err =>
              err ? reject(err) : resolve()
            );
          });
        } catch (err) {
          console.warn(`[⚠️] Could not mark as seen: ${err.message}`);
        }

        updatedReports.add({ report_id, tenant_id });
        console.log(`[✅] Processed: ${account.email} [${folder.label}] ${report_id}`);
      }
    } catch (err) {
      console.error(`[⚠️] Folder processing failed [${account.email} - ${folder.name}]:`, err.message);
    }
  }

  try {
    await connection.end();
  } catch (e) {
    console.warn(`[⚠️] Connection close failed for ${account.email}: ${e.message}`);
  }
}


async function runAllMailboxes() {
  const { default: pMap } = await import('p-map');
  console.log(`[🔁] Poll started at ${new Date().toISOString()}`);
  const updatedReports = new Set();

  await pMap(SEED_ACCOUNTS, async (account) => {
    try {
      await processInbox(account, updatedReports);
    } catch (err) {
      console.error(`[❌] Failed processing inbox for ${account.email}:`, err.message);
    }
  }, { concurrency: 10 });

  for (const entry of updatedReports) {
    await updateReportCounts(entry.report_id, entry.tenant_id);
  }

  console.log(`[✅] Poll finished at ${new Date().toISOString()}`);
}

module.exports = runAllMailboxes;
