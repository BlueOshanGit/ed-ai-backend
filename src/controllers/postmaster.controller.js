const { handleOAuthCallback, getSyncJobStatus } = require('../services/postmaster.service.js');

exports.connectPostmaster = async (req, res) => {
  try {
    const result = await handleOAuthCallback(req);
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to connect Postmaster' });
  }
};

exports.getJobStatus = async (req, res) => {
  try {
    const result = await getSyncJobStatus(req);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch job status' });
  }
};
