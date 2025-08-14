const dns = require('dns').promises;

const DNSBLS = [
  'zen.spamhaus.org', 'sbl.spamhaus.org', 'xbl.spamhaus.org', 'pbl.spamhaus.org',
  'black.mail.abusix.zone', 'combined.mail.abusix.zone', 'exploit.mail.abusix.zone',
  'phish.mail.abusix.zone', 'spam.mail.abusix.zone', 'virus.mail.abusix.zone',
  'b.barracudacentral.org', 'bl.spamcop.net', 'psbl.surriel.com',
  'dnsbl.dronebl.org', 'ubl.lashback.com', 'truncate.gbudb.net',
  'dnsbl.sorbs.net', 'dul.dnsbl.sorbs.net', 'spam.dnsbl.sorbs.net',
  'http.dnsbl.sorbs.net', 'misc.dnsbl.sorbs.net', 'smtp.dnsbl.sorbs.net',
  'web.dnsbl.sorbs.net', 'new.spam.dnsbl.sorbs.net', 'zombie.dnsbl.sorbs.net',
  'dnsbl-1.uceprotect.net', 'dnsbl-2.uceprotect.net', 'dnsbl-3.uceprotect.net',
  'all.spamrats.com', 'dyna.spamrats.com', 'nospam.spamrats.com', 'noptr.spamrats.com',
  'hostkarma.junkemailfilter.com', 'all.bl.blocklist.de', 'bl.blocklist.de',
  'rbl.efnetrbl.org', 'spam.dnsbl.anonmails.de', 'tor.dan.me.uk', 'torexit.dan.me.uk',
  'bl.drmx.org', 'spamsources.fabel.dk', 'rbl.abuse.ro',
  'spamrbl.imp.ch', 'wormrbl.imp.ch', 'rbl.interserver.net',
  'ivmSIP.invaluement.com', 'ivmSIP24.invaluement.com',
  'mail-abuse.blacklist.jippg.org', 'dnsbl.kempt.net', 'bl.konstant.no',
  'bl.mailspike.net', 'z.mailspike.net', 'phishing.msrbl.net',
  'images.rbl.msrbl.net', 'spam.msrbl.net', 'bl.nosolicitado.org',
  'bl.worst.nosolicitado.org', 'bl.suomispam.net', 'dnsbl.spfbl.net',
  'dnsbl.zapbl.net', 'block.ascams.com', 'superblock.ascams.com',
  'bl.scientificspam.net', 'bl-ip.rbl.scrolloutf1.com', 'access.redhawk.org',
  'spamguard.leadmon.net', 'st.technovision.dk', 'dnsbl.tornevall.org',
  'rbl2.triumf.ca', 'dnsbl.net.ua', 'db.wpbl.info', 'rbl.dns-servicios.com',
  'dnsbl.justspam.org', 'bogons.cymru.com', 'korea.services.net'
];

async function checkDNSBL(ip) {
  const reversedIP = ip.split('.').reverse().join('.');

  const results = await Promise.allSettled(
    DNSBLS.map(async (zone) => {
      const query = `${reversedIP}.${zone}`;

      try {
        const aRecords = await dns.resolve4(query);
        let message = "Listed";

        try {
          const txtRecords = await dns.resolveTxt(query);
          const reason = txtRecords.flat().join(' ');
          message += ` | Reason: ${reason}`;
        } catch (txtErr) {
          message += ' | No TXT record found';
        }

        return { zone, listed: true, message };
      } catch (err) {
        if (err.code === 'ENOTFOUND') {
          return { zone, listed: false, message: 'Not listed (NXDOMAIN)' };
        } else {
          return { zone, listed: true, message: `DNS error: ${err.code}` };
        }
      }
    })
  );

  const passed = [];
  const failed = [];

  for (const res of results) {
    if (res.status === 'fulfilled') {
      const { zone, listed, message } = res.value;
      if (listed) {
        failed.push({ zone, message });
      } else {
        passed.push({ zone, message });
      }
    } else {
      failed.push({ zone: 'unknown', message: `Unhandled error: ${res.reason}` });
    }
  }

  return { ip, passed, failed };
}

module.exports = checkDNSBL;
