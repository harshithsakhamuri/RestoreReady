import mongoose from 'mongoose';
import { isSelectable } from '../safety/guard.js';

const text = { type: String, required: true, trim: true, maxlength: 100 };
const target = {
  type: Number,
  required: true,
  validate: {
    validator: (value) => Number.isFinite(value) && value > 0,
    message: 'Enter a number above 0.',
  },
};

const databaseSchema = new mongoose.Schema(
  {
    name: text,
    owner: text,
    databaseName: {
      type: String,
      required: true,
      unique: true,
      validate: { validator: isSelectable, message: 'This database cannot be registered.' },
    },
    maxBackupAgeHours: target,
    maxRestoreSeconds: target,
    testEveryDays: target,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// The last argument is the exact collection name, so Mongoose does not guess a plural.
export const Database = mongoose.model('Database', databaseSchema, 'databases');
