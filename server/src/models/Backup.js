import mongoose from 'mongoose';

const count = { type: Number, default: 0, min: 0 };

const backupSchema = new mongoose.Schema({
  databaseId: { type: mongoose.ObjectId, ref: 'Database', required: true, index: true },
  status: {
    type: String,
    enum: ['running', 'complete', 'failed', 'interrupted'],
    default: 'running',
    required: true,
  },
  startedAt: { type: Date, default: Date.now, required: true },
  finishedAt: { type: Date, default: null },
  documents: count,
  bytes: count,
  collections: [{ _id: false, name: { type: String, required: true }, documents: count }],
  skipped: [
    {
      _id: false,
      name: { type: String, required: true },
      reason: { type: String, required: true },
    },
  ],
  checksums: { data: String, fingerprints: String },
  isDamagedCopy: { type: Boolean, default: false },
  error: { type: String, default: null },
});

export const Backup = mongoose.model('Backup', backupSchema, 'backups');
