import cron from 'node-cron';
import app from './app.js';
import { runDueAudits } from './jobs.js';
import { connectMongo } from './models.js';

const port = process.env.PORT || 5000;
connectMongo().then((connected) => {
  console.log(connected ? 'Connected to MongoDB Atlas' : 'Demo mode: seeded in-memory store (set MONGODB_URI for Atlas)');
  app.listen(port, () => console.log(`FlowPilot API on http://localhost:${port}`));
  // Long-running scheduler: check every minute for due audits.
  // On Vercel serverless, vercel.json Cron hits /api/cron/run-due instead.
  cron.schedule('* * * * *', () => { const runs = runDueAudits(); if (runs.length) console.log(`Enqueued ${runs.length} scheduled audit(s)`); });
});
