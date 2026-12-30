import mongoose from 'mongoose';

// Mongoose schemas for the production MongoDB Atlas path (MONGODB_URI).
// The demo deployment runs the same service code against the seeded
// in-memory store in store.js; these models define the persisted shape.
const userSchema = new mongoose.Schema({
  name: String, email: { type: String, unique: true, index: true },
  passwordHash: String, role: { type: String, enum: ['user', 'admin'], default: 'user' },
  plan: { type: String, enum: ['free', 'pro', 'business'], default: 'free' },
  disabled: { type: Boolean, default: false },
  subscription: { status: String, provider: String, updatedAt: Date },
}, { timestamps: true });
const websiteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  url: String, name: String, schedule: String, paused: Boolean,
  lastRunAt: Date, nextRunAt: Date,
}, { timestamps: true });
const runSchema = new mongoose.Schema({
  websiteId: { type: mongoose.Schema.Types.ObjectId, ref: 'Website', index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  status: { type: String, enum: ['queued', 'running', 'completed', 'failed'] },
  trigger: String, runKey: { type: String, unique: true }, attempts: Number,
  report: Object, suggestions: [Object], aiSource: String, error: String,
  startedAt: Date, finishedAt: Date,
}, { timestamps: true });
export const User = mongoose.models.User || mongoose.model('User', userSchema);
export const Website = mongoose.models.Website || mongoose.model('Website', websiteSchema);
export const AuditRun = mongoose.models.AuditRun || mongoose.model('AuditRun', runSchema);
export async function connectMongo() {
  if (!process.env.MONGODB_URI) return false;
  await mongoose.connect(process.env.MONGODB_URI);
  return true;
}
