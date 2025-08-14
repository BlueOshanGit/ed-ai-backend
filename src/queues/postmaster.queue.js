const Queue = require('bull');
const syncJob = require('../jobs/postmaster.syncjob');
const postmasterQueue = new Queue('postmaster-sync', {
  redis: {
    host: '127.0.0.1',
    port: 6379
  }
});

postmasterQueue.process(async (job) => {
  await syncJob(job.data);
});

postmasterQueue.on('completed', (job, result) => {
  console.log(`✅ Job ${job.id} completed`);
});

postmasterQueue.on('failed', (job, err) => {
  console.error(`❌ Job ${job.id} failed:`, err.message);
});

postmasterQueue.on('error', err => {
  console.error('Bull Queue Error:', err.message);
});

module.exports = postmasterQueue;
