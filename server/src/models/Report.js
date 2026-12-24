import mongoose from 'mongoose';

const count = { type: Number, default: 0, min: 0 };

const reportSchema = new mongoose.Schema({
  kind: { type: String, enum: ['test', 'recovery'], required: true },
  status: {
    type: String,
    enum: ['running', 'finished', 'error', 'interrupted'],
    default: 'running',
    required: true,
  },
  // null in the list, because Mongoose also checks a default of null against it.
  verdict: { type: String, enum: ['passed', 'failed', 'nothing_to_prove', null], default: null },
  headline: { type: String, default: null },
  databaseId: { type: mongoose.ObjectId, ref: 'Database', required: true, index: true },
  backupId: { type: mongoose.ObjectId, ref: 'Backup', required: true, index: true },
  isDamagedCopy: { type: Boolean, default: false },
  startedAt: { type: Date, default: Date.now, required: true },
  finishedAt: { type: Date, default: null },
  restoreSeconds: { type: Number, default: null, min: 0 },
  checks: [
    {
      _id: false,
      name: { type: String, required: true },
      passed: { type: Boolean, required: true },
      message: { type: String, required: true },
    },
  ],
  collections: [
    {
      _id: false,
      name: { type: String, required: true },
      expected: count,
      restored: count,
      missing: count,
      extra: count,
      changed: count,
      // Document IDs only, never contents.
      examples: { missing: [String], extra: [String], changed: [String] },
    },
  ],
  warning: { type: String, default: null },
  error: { type: String, default: null },
});

export const Report = mongoose.model('Report', reportSchema, 'reports');

// The newest test restore of one backup, whatever its outcome, or null.
export const latestTestOf = (backupId) =>
  Report.findOne({ kind: 'test', backupId }).sort({ startedAt: -1, _id: -1 });
