const cron = require('node-cron');
const runPoller = require('./src/lib/poller');
runPoller();
// Every 10 minutes
// cron.schedule('*/10 * * * *', async () => {
//   await runPoller();
// });
