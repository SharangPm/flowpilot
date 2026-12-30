// Vercel serverless entry: the whole Express app runs as one function;
// vercel.json rewrites /api/* here. Background audits run via setImmediate
// in the warm instance and via Vercel Cron (/api/cron/run-due).
import app from '../server/src/app.js';
export default app;
