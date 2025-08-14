const axios = require('axios');

const API_KEY = process.env.GOOGLE_SAFE_BROWSING_API_KEY;

async function checkGoogleSafeBrowsing(urls = []) {
  if (!API_KEY || urls.length === 0) {
    return { status: 'unknown', matches: [] };
  }

  try {
    const response = await axios.post(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${API_KEY}`,
      {
        client: {
          clientId: "poller-script",
          clientVersion: "1.0"
        },
        threatInfo: {
          threatTypes: [
            "MALWARE",
            "SOCIAL_ENGINEERING",
            "UNWANTED_SOFTWARE",
            "POTENTIALLY_HARMFUL_APPLICATION"
          ],
          platformTypes: ["ANY_PLATFORM"],
          threatEntryTypes: ["URL"],
          threatEntries: urls.map(url => ({ url }))
        }
      }
    );

    return {
      status: response.data.matches ? 'unsafe' : 'safe',
      matches: response.data.matches || []
    };
  } catch (err) {
    console.error('[GoogleSafeBrowsing Error]', err.message);
    return { status: 'error', matches: [] };
  }
}

module.exports = checkGoogleSafeBrowsing;