const express = require('express');
const router = express.Router();
const verifyToken = require('../middlewares/verifyAppToken');
const {
  connectSNDS,
  getAllAccounts,
  getIPsForAccount,
  getStatsForIP
} = require('../controllers/snds.controller');

router.post('/connect', verifyToken, connectSNDS);
router.get('/accounts', verifyToken, getAllAccounts);
router.get('/accounts/:account_id/ips', verifyToken, getIPsForAccount);
router.get('/ips/:ip/stats', verifyToken, getStatsForIP);
router.delete('/accounts/:account_id', verifyToken, require('../controllers/snds.controller').deleteAccount);

module.exports = router;
