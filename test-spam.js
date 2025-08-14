const net = require('net');

/**
 * Check email content against SpamAssassin
 * @param {string} rawEmail - The raw email body (headers + content)
 */
function checkWithSpamAssassin(rawEmail) {
    return new Promise((resolve, reject) => {
      const byteLength = Buffer.byteLength(rawEmail, 'utf8');
      const client = net.createConnection({ host: 'localhost', port: 783 }, () => {
        console.log('[✅] Connected to SpamAssassin');
        client.write(`CHECK SPAMC/1.2\r\nContent-length: ${byteLength}\r\n\r\n`);
        client.write(rawEmail);
      });
  
      let response = '';
    //   client.setTimeout(10000); // 10 seconds
  
      client.on('data', chunk => {
        response += chunk.toString();
      });
  
      client.on('end', () => {
        console.log('[📨] SpamAssassin response:\n' + response);
        resolve(response);
      });
  
    //   client.on('timeout', () => {
    //     console.error('[⏱️] Timeout from spamd');
    //     client.destroy();
    //     reject(new Error('Timeout from spamd'));
    //   });
  
      client.on('error', err => {
        console.error('[❌] Error with spamd:', err.message);
        reject(err);
      });
    });
  }

// Sample test email (you can replace this with a full .eml body)
const testEmail = `From: test@example.com
To: you@example.com
Subject: Test

Hello, this is a simple test email.`;

checkWithSpamAssassin(testEmail)
  .then(res => {
    console.log(`\n🎉 Final Verdict: ${res.spam ? 'SPAM ❌' : 'NOT SPAM ✅'} (score: ${res.score})`);
  })
  .catch(err => {
    console.error(`\n🔥 SpamAssassin check failed:`, err.message);
  });