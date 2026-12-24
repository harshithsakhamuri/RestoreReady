import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AppError, describeError, errorHandler, isConnectionError } from '../src/errors.js';

const ready = () => ({ ready: true, message: null });
const notReady = () => ({ ready: false, message: 'Set MONGODB_URI in .env, then restart.' });

test('health says connected when the database is ready', async () => {
  const res = await request(createApp({ getDbState: ready })).get('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, database: 'connected' });
});

test('health gives the advice with 503 when the database is not ready', async () => {
  const res = await request(createApp({ getDbState: notReady })).get('/api/health');
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: { code: 'DATABASE_UNAVAILABLE', message: notReady().message } });
});

test('every other API route answers 503 while the database is not ready', async () => {
  const res = await request(createApp({ getDbState: notReady })).get('/api/databases');
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'DATABASE_UNAVAILABLE');
  assert.match(res.body.error.message, /MONGODB_URI/);
});

test('an unknown route is 404 NOT_FOUND', async () => {
  const app = createApp({ getDbState: ready });
  for (const path of ['/api/nothing', '/nothing']) {
    const res = await request(app).get(path);
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  }
});

test('a broken JSON body is 400 INVALID_JSON', async () => {
  const res = await request(createApp({ getDbState: ready }))
    .post('/api/databases')
    .set('Content-Type', 'application/json')
    .send('{"name":');
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_JSON');
});

test('a request from another origin is refused', async () => {
  const app = createApp({ getDbState: ready });
  for (const origin of ['http://evil.example', 'http://localhost:4000', 'null']) {
    const res = await request(app).post('/api/databases').set('Origin', origin);
    assert.equal(res.status, 403, origin);
    assert.equal(res.body.error.code, 'FORBIDDEN_ORIGIN');
  }
});

test('the app origins are allowed', async () => {
  const app = createApp({ getDbState: ready });
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173']) {
    const res = await request(app).get('/api/health').set('Origin', origin);
    assert.equal(res.status, 200, origin);
  }
});

// A website can point its own name at 127.0.0.1. The browser then sends no foreign Origin.
test('a request for another host name is refused', async () => {
  const app = createApp({ getDbState: ready });
  for (const host of ['evil.example', 'evil.example:4000', 'localhost.evil.example', '127.0.0.1.evil.example']) {
    const res = await request(app).get('/api/health').set('Host', host);
    assert.equal(res.status, 403, host);
    assert.equal(res.body.error.code, 'FORBIDDEN_HOST');
    assert.match(res.body.error.message, /localhost/);
  }
  // Only a trusted proxy may name another host, and there is none.
  const forwarded = await request(app)
    .get('/api/health').set('Host', 'evil.example').set('X-Forwarded-Host', 'localhost');
  assert.equal(forwarded.status, 403);
});

test('this computer is allowed as host, with any port', async () => {
  const app = createApp({ getDbState: ready });
  for (const host of ['localhost', 'LOCALHOST:5173', '127.0.0.1', '127.0.0.1:4000']) {
    assert.equal((await request(app).get('/api/health').set('Host', host)).status, 200, host);
  }
});

test('a described error keeps its name, code and place, but not its message', () => {
  const error = new Error('secret\n    at secret place');
  error.codeName = 'DuplicateKey';
  error.code = 11000;
  const text = describeError(error);
  assert.match(text, /^Error \(DuplicateKey\)\n    at .*app\.test\.js/);
  assert.doesNotMatch(text, /secret/);

  assert.match(describeError(Object.assign(new TypeError('x'), { code: 'ENOENT' })), /^TypeError \(ENOENT\)/);
  // The text changed after the error was made, so the stack holds the old one.
  const renamed = new Error('secret\nsecond secret');
  renamed.message = 'new';
  assert.doesNotMatch(describeError(renamed), /secret/);
  for (const value of ['secret', null, undefined, { message: 'secret' }]) {
    assert.doesNotMatch(describeError(value), /secret/);
  }
});

test('errors use one format and unknown ones hide their details', async () => {
  const app = express();
  app.get('/known', () => {
    throw new AppError(409, 'DATABASE_BUSY', 'Wait for the current job to finish.');
  });
  app.get('/unknown', () => {
    throw new Error('secret details');
  });
  app.use(errorHandler);

  const known = await request(app).get('/known');
  assert.equal(known.status, 409);
  assert.deepEqual(known.body, {
    error: { code: 'DATABASE_BUSY', message: 'Wait for the current job to finish.' },
  });

  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const unknown = await request(app).get('/unknown');
    assert.equal(unknown.status, 500);
    assert.equal(unknown.body.error.code, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(unknown.body), /secret/);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0].join(' '), /app\.test\.js/);
  assert.doesNotMatch(logged[0].join(' '), /secret/);
});

test('only errors about reaching MongoDB count as connection errors', async () => {
  const { MongoNetworkError, MongoServerError } = mongoose.mongo;
  // Never opened, so Mongoose gives up after waiting for a connection.
  const Thing = mongoose.createConnection().model('Thing', new mongoose.Schema({}, { bufferTimeoutMS: 10 }));
  const waited = await Thing.findOne().catch((error) => error);
  const stopping = new MongoServerError({ message: 'stopping', code: 11600 });
  for (const error of [waited, stopping, new MongoNetworkError('lost')]) {
    assert.equal(isConnectionError(error), true, error.message);
  }
  const refused = new MongoServerError({ message: 'not allowed', code: 13 });
  const locked = Object.assign(new Error('busy file'), { code: 'EBUSY' });
  for (const error of [refused, locked, new AppError(404, 'X', 'x'), new mongoose.Error('other')]) {
    assert.equal(isConnectionError(error), false, error.message);
  }
});
