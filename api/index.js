// Vercel serverless entry: the whole Express app runs as one function;
// vercel.json rewrites /api/* here. waitUntil keeps the instance alive
// until the background audit queue drains (audits still run outside the
// request handler; the response returns immediately with 202/201).
import { waitUntil } from '@vercel/functions';
import app from '../server/src/app.js';
import { whenQueueIdle } from '../server/src/jobs.js';
export default function handler(req, res) {
  app(req, res);
  waitUntil(whenQueueIdle());
}
