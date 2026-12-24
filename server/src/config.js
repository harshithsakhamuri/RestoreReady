import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
export const PORT = 4000;
export const APP_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
export const APP_HOSTS = ['localhost', '127.0.0.1'];
export const APP_DB = 'restoreready';
export const LOCAL_MONGO_VERSION = '9.0.9';
export const LOCAL_DB_PATH = fileURLToPath(new URL('../../.data/mongo', import.meta.url));

export const BACKUP_LIMITS = { documents: 200_000, bytes: 500 * 1024 * 1024 };

const DEFAULT_BACKUPS_PATH = fileURLToPath(new URL('../../.data/backups', import.meta.url));

// Read when needed, not at import, so tests can change it.
export const mongoUri = () => process.env.MONGODB_URI || null;
export const backupsPath = () => process.env.BACKUPS_PATH || DEFAULT_BACKUPS_PATH;
