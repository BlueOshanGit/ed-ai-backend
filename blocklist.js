const dns = require('dns').promises;

// Function to reverse the IP address
function reverseIp(ip) {
  return ip.split('.').reverse().join('.');
}

// List of blocklists to check
const blocklists = [
    "0spam.fusionzero.com",
    "rbl.0spam.org",
    "abuse.fobban.com",
    "all.s5h.net",
    "b.barracudacentral.org",
    "bl.blocklist.de",
    "bl.mailspike.net",
    "bl.spamcop.net",
    "blackholes.five-ten-sg.com",
    "bogons.cymru.com",
    "cbl.abuseat.org",
    "combined.abuse.ch",
    "db.wpbl.info",
    "dnsbl-1.uceprotect.net",
    "dnsbl-2.uceprotect.net",
    "dnsbl-3.uceprotect.net",
    "dnsbl.dronebl.org",
    "dnsbl.sorbs.net",
    "dnsbl.spfbl.net",
    "dul.dnsbl.sorbs.net",
    "dyna.spamrats.com",
    "dynip.rothen.com",
    "http.dnsbl.sorbs.net",
    "ips.backscatterer.org",
    "ix.dnsbl.manitu.net",
    "list.dnswl.org",
    "multi.uribl.com",
    "psbl.surriel.com",
    "rbl.interserver.net",
    "rbl.spamlab.com",
    "relays.bl.gweep.ca",
    "relays.nether.net",
    "sbl.spamhaus.org",
    "short.rbl.jp",
    "smtp.dnsbl.sorbs.net",
    "spam.abuse.ch",
    "spam.dnsbl.sorbs.net",
    "spam.rbl.msrbl.net",
    "spambag.open.ch",
    "spamguard.leadmon.net",
    "spamlist.or.kr",
    "spamrbl.imp.ch",
    "ubl.unsubscore.com",
    "web.dnsbl.sorbs.net",
    "xbl.spamhaus.org",
    "zen.spamhaus.org",
    "zombie.dnsbl.sorbs.net",
    "dnsbl.ascams.com",
    "block.ascams.com",
    "superblock.ascams.com"
  ]

// Main function to check the IP against blocklists
async function checkIp(ip) {
  const reversedIp = reverseIp(ip);
  const results = [];

  for (const bl of blocklists) {
    const query = `${reversedIp}.${bl}`;
    try {
      const addresses = await dns.resolve4(query);
      results.push({ blocklist: bl, listed: true, response: addresses });
    } catch (err) {
      if (err.code === 'ENOTFOUND') {
        results.push({ blocklist: bl, listed: false });
      } else {
        results.push({ blocklist: bl, error: err.message });
      }
    }
  }
  
  return results;
}

// Example usage
(async () => {
  const ipToCheck = '158.247.30.194';
  const results = await checkIp(ipToCheck);
  console.log(`Results for IP: ${ipToCheck}`);
  results.forEach(result => {
    if (result.listed) {
      console.log(`Listed on ${result.blocklist}: ${result.response}`);
    } else if (result.error) {
      console.log(`Error checking ${result.blocklist}: ${result.error}`);
    } else {
      console.log(`Not listed on ${result.blocklist}`);
    }
  });
  console.log(results);
})();
