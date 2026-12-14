/*
 * Backup and restore.  Usage:
 *   npm run db:backup                       -> backups/bms-<timestamp>.(dump|tar.gz)
 *   npm run db:backup -- path/to/file
 *   npm run db:restore -- path/to/file [--force]
 *
 * PostgreSQL (DATABASE_URL=postgres://...): uses pg_dump / pg_restore (PostgreSQL client tools
 * must be installed, same major version as the server). Safe while the app is running.
 *
 * PGlite (DATABASE_URL=pglite://dir): archives the data directory. STOP THE APP FIRST - only one
 * process may open a PGlite directory at a time.
 *
 * After a restore the ledger check runs and the row counts are printed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sql } from 'drizzle-orm';
import { loadDotEnv } from '../load-env';
import { connectDatabase } from './client';
import { findLedgerMismatches } from '../modules/inventory/stock-ledger';

const KEY_TABLES = ['outlets', 'users', 'items', 'stock_balances', 'stock_movements', 'sales', 'sale_items', 'payments', 'stock_transfers', 'expenses', 'audit_logs'];

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

/** Passes credentials through PG* environment variables, not the command line (visible in `ps`). */
function pgEnv(url: string) {
  const u = new URL(url);
  return {
    ...process.env,
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: u.pathname.slice(1),
    PGSSLMODE: u.searchParams.get('sslmode') ?? process.env.PGSSLMODE ?? 'prefer',
  };
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(cmd, args, { env, stdio: 'inherit' });
  if (r.error) throw new Error(`${cmd} could not be started (${r.error.message}). Install the PostgreSQL client tools.`);
  if (r.status !== 0) throw new Error(`${cmd} exited with code ${r.status}`);
}

export async function verify(url: string) {
  const ssl = process.env.DATABASE_SSL as 'disable' | 'require' | 'verify' | undefined;
  const handle = await connectDatabase(url, { ssl });
  try {
    const counts: Record<string, number> = {};
    for (const t of KEY_TABLES) {
      const r = (await handle.db.execute(sql.raw(`select count(*)::int as n from ${t}`))) as unknown as { rows: { n: number }[] };
      counts[t] = r.rows[0].n;
    }
    const mismatches = await findLedgerMismatches(handle.db);
    return { counts, ledgerConsistent: mismatches.length === 0, mismatches: mismatches.length };
  } finally {
    await handle.close();
  }
}

async function backup(url: string, out?: string) {
  const isPg = !url.startsWith('pglite://');
  const file = path.resolve(out ?? path.join('backups', `bms-${stamp()}.${isPg ? 'dump' : 'tar.gz'}`));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (isPg) {
    run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', file], pgEnv(url));
  } else {
    const dir = path.resolve(url.slice('pglite://'.length));
    if (!fs.existsSync(dir)) throw new Error(`No database at ${dir}`);
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite(dir);
    await db.waitReady;
    const blob = await db.dumpDataDir('gzip');
    fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
    await db.close();
  }
  const size = fs.statSync(file).size;
  console.log(`Backup written: ${file} (${(size / 1024).toFixed(0)} KiB)`);
  return file;
}

async function restore(url: string, file: string, force: boolean) {
  if (!fs.existsSync(file)) throw new Error(`Backup file not found: ${file}`);
  if (!url.startsWith('pglite://')) {
    if (!force) throw new Error('Restoring replaces the current data. Re-run with --force once the app is stopped.');
    run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction', '--dbname', pgEnv(url).PGDATABASE, file], pgEnv(url));
  } else {
    const dir = path.resolve(url.slice('pglite://'.length));
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
      if (!force) throw new Error(`${dir} is not empty. Stop the app and re-run with --force (the current directory is kept as a .before-restore copy).`);
      fs.renameSync(dir, `${dir}.before-restore-${stamp()}`);
    }
    fs.mkdirSync(dir, { recursive: true });
    const { PGlite } = await import('@electric-sql/pglite');
    const data = fs.readFileSync(file);
    const db = await PGlite.create(dir, { loadDataDir: new Blob([data]) });
    await db.close();
  }
  const v = await verify(url);
  console.log('Restored. Row counts:', v.counts);
  console.log(v.ledgerConsistent ? 'Stock ledger check: OK' : `Stock ledger check: ${v.mismatches} MISMATCHES - investigate before use`);
  if (!v.ledgerConsistent) process.exitCode = 3;
}

async function main() {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const [cmd, ...rest] = process.argv.slice(2);
  const force = rest.includes('--force');
  const file = rest.find((a) => !a.startsWith('--'));
  if (cmd === 'backup') await backup(url, file);
  else if (cmd === 'restore' && file) await restore(url, path.resolve(file), force);
  else if (cmd === 'verify') console.log(await verify(url));
  else throw new Error('Usage: backup [file] | restore <file> [--force] | verify');
}

if (require.main === module) {
  // A promise that never settles would otherwise let Node exit 0 with no backup written.
  let finished = false;
  process.on('exit', (code) => {
    if (!finished && code === 0) {
      console.error('Backup/restore did not finish - treat it as FAILED.');
      process.exitCode = 1;
    }
  });
  main().then(() => (finished = true)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
