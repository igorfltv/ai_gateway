import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const now = () => Math.floor(Date.now() / 1000)
export const secret = () => randomBytes(32).toString('base64url')
export const digest = (value) => createHash('sha256').update(value).digest('hex')
export const userCode = () => Array.from({ length: 8 }, () => 'BCDFGHJKLMNPQRSTVWXYZ23456789'[randomInt(29)]).join('')

export function openStore(filename, key) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS browser (hash TEXT PRIMARY KEY, user TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oidc (hash TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pairing (
      hash TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
      user_id TEXT, expires INTEGER NOT NULL, last_poll INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, label TEXT NOT NULL,
      created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER,
      first_model INTEGER, first_tool INTEGER
    );
    CREATE TABLE IF NOT EXISTS integrations (
      user_id TEXT NOT NULL, adapter TEXT NOT NULL, box TEXT NOT NULL, PRIMARY KEY(user_id, adapter)
    );
    CREATE TABLE IF NOT EXISTS mcp_catalog (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_tool_defaults (
      adapter TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY(adapter, name)
    );
    CREATE TABLE IF NOT EXISTS mcp_tool_preferences (
      user_id TEXT NOT NULL, adapter TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(user_id, adapter, name)
    );
  `)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const read = (name) => JSON.parse(get('SELECT value FROM settings WHERE name=?', name)?.value ?? 'null')
  const write = (name, value) => run('INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, JSON.stringify(value))
  function seal(value, scope) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(scope))
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
  }
  function unseal(value, scope) {
    const bytes = Buffer.from(value, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(scope))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return decipher.update(bytes.subarray(28), undefined, 'utf8') + decipher.final('utf8')
  }
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { run, get, all, read, write, seal, unseal, transaction, close: () => db.close() }
}
