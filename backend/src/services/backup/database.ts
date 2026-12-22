import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { Prisma } from "@prisma/client";
import { ourMigrations } from "../migrate/history";
import { liveDatabaseEnv } from "../migrate/postgres";
import { BackupError } from "./errors";
import { PLACES_KEY } from "./places";

// Puts a backup's database in place of this instance's. It's built beside the live one, in a schema of its own, while
// people go on working; then one short transaction drops the live tables and moves the built ones to where they were:
// all of them, or none. It can't all be one transaction: Postgres before 17 uses no enum value in the one adding it.
//
// A dump is SQL, run as whoever restores it, and a backup may be a file somebody was handed. So none of the dump's SQL
// is run: the tables are made by this instance's own migrations, up to the ones the backup had, and only rows are read
// from the dump. That needs no more rights than the migrations do, so it works where the app may not make databases.

/** The Setting row a restore writes with the data, so whatever finds it knows that restore's data is in place. */
export const RESTORED_KEY = "backup_restored";

/** Where the tables are built. A backup leaves it out (dump.ts). */
export const RESTORE_SCHEMA = "thingport_restore";

const MIGRATIONS = path.resolve("prisma/migrations");
const BATCH = 1 << 20;
const TAIL = 20;

const quoted = (name: string) => `"${name}"`;
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** A name as pg_dump writes it, quoted or not; null for one Thingport never gave. */
function plainName(written: string): string | null {
  const match = /^(?:"([A-Za-z0-9_]+)"|([a-z_][a-z0-9_]*))$/.exec(written.trim());
  return match ? (match[1] ?? match[2]) : null;
}

export type CopyTable = { table: string; columns: string[] };

/** The table and columns of a "COPY ... FROM stdin;" line; null for any other line. */
export function copyHeader(line: string): CopyTable | null {
  if (!line.startsWith("COPY ")) return null;
  const match = /^COPY public\.(\S+) \(([^()]*)\) FROM stdin;$/.exec(line);
  const table = match && plainName(match[1]);
  const columns = match?.[2].split(",").map(plainName);
  if (!table || !columns || columns.includes(null))
    throw unreadable(`It has an unexpected table: ${line.slice(0, 200)}`);
  return { table, columns: columns as string[] };
}

const unreadable = (why: string) => new BackupError("damaged", `The backup's database can't be read. ${why}`);

async function* linesOf(stream: Readable): AsyncGenerator<Buffer> {
  let rest: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let from = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
      const piece = chunk.subarray(from, end);
      yield rest.length ? Buffer.concat([...rest, piece]) : piece;
      rest = [];
      from = end + 1;
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  }
  if (rest.length) yield Buffer.concat(rest);
}

/** Reads a dump's rows out of pg_restore's script, skipping every statement in it. Each row is one line, without its
 *  newline, in COPY's text format. */
export async function readRows(
  script: Readable,
  on: {
    table: (table: CopyTable) => Promise<void> | void;
    row: (row: Buffer) => Promise<void> | void;
    end: () => Promise<void> | void;
  },
): Promise<void> {
  let inTable = false;
  for await (const line of linesOf(script)) {
    if (!inTable) {
      const text = line.toString("utf8");
      const encoding = /^SET client_encoding = '(.*)';$/.exec(text);
      if (encoding && encoding[1] !== "UTF8") throw unreadable(`Its text is ${encoding[1]}, not UTF8.`);
      const table = copyHeader(text);
      if (!table) continue;
      inTable = true;
      await on.table(table);
    } else if (line[0] === 0x5c && line[1] === 0x2e) {
      // "\." ends a table's rows. In a row a backslash is always doubled or an escape, never followed by a dot, so
      // anything else that starts so is an attempt to end them early where psql, and not this, would see it.
      if (line.length !== 2) throw unreadable("It has a malformed row.");
      inTable = false;
      await on.end();
    } else await on.row(line);
  }
  if (inTable) throw unreadable("It ends partway through a table.");
}

/** The words a tool ended on, for the log. */
function lastWords(child: ChildProcess): () => string {
  const said: string[] = [];
  child.stderr?.setEncoding("utf8").on("data", (text: string) => {
    said.push(text);
    if (said.length > TAIL) said.shift();
  });
  return () => said.join("").trim().split("\n").slice(-6).join("\n");
}

const ended = (child: ChildProcess, tool: string) =>
  new Promise<number | null>((resolve, reject) => {
    child.on("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "ENOENT" ? new BackupError("no_dump_tool", `${tool} isn't installed on this server.`) : err),
    );
    child.on("close", resolve);
  });

/** Runs pg_restore over the dump, giving its rows. It connects to nothing: it writes the script this reads. */
async function dumpRows(
  dump: string,
  args: string[],
  signal: AbortSignal,
  on: Parameters<typeof readRows>[1],
): Promise<void> {
  const child = spawn(
    process.env.PG_RESTORE_PATH || "pg_restore",
    ["--data-only", "--no-owner", "--no-privileges", ...args, "--file=-", dump],
    { env: { PATH: process.env.PATH, LC_ALL: "C" }, signal, stdio: ["ignore", "pipe", "pipe"] },
  );
  const words = lastWords(child);
  const done = ended(child, "pg_restore");
  done.catch(() => undefined);
  try {
    await readRows(child.stdout, on);
  } catch (err) {
    child.kill();
    // The tool missing, or the restore stopped, says more than the script it cut short.
    await done;
    throw err;
  }
  if ((await done) !== 0) throw unreadable(words());
}

const unescape = (value: string): string | null => (value === "\\N" ? null : value);

/** The migrations the backup's database had, in their order. Refused when this instance doesn't have them all. */
export async function backupMigrations(dump: string, signal: AbortSignal): Promise<string[]> {
  let columns: string[] = [];
  const rows: Record<string, string | null>[] = [];
  await dumpRows(dump, ["--table=_prisma_migrations"], signal, {
    table: (table) => {
      columns = table.columns;
    },
    row: (row) => {
      const values = row.toString("utf8").split("\t");
      rows.push(Object.fromEntries(columns.map((column, index) => [column, unescape(values[index] ?? "\\N")])));
    },
    end: () => undefined,
  });
  const standing = rows.filter((row) => !row.rolled_back_at);
  if (!standing.length || standing.some((row) => !row.finished_at || !row.migration_name)) {
    throw unreadable("It doesn't say which release's tables it has.");
  }
  const names = [...new Set(standing.map((row) => row.migration_name!))].toSorted();
  const ours = await ourMigrations();
  const unknown = names.filter((name) => !ours.has(name));
  if (unknown.length) {
    throw new BackupError("newer", `The backup has database changes this release doesn't: ${unknown.join(", ")}`);
  }
  return names;
}

/** Every table and enum of Thingport's, by this release's schema: what's dropped, and nothing else in the schema. */
function ourObjects(): { tables: string[]; enums: string[] } {
  const { models, enums } = Prisma.dmmf.datamodel;
  return {
    tables: ["_prisma_migrations", ...models.map((model) => model.dbName ?? model.name)],
    enums: enums.map((one) => one.dbName ?? one.name),
  };
}

const MIGRATIONS_TABLE = `CREATE TABLE "_prisma_migrations" (
  id VARCHAR(36) PRIMARY KEY NOT NULL, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ,
  migration_name VARCHAR(255) NOT NULL, logs TEXT, rolled_back_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0);`;

// Rows come table by table, before the ones they point at: the foreign keys go meanwhile, and adding them back checks
// every row.
const FOREIGN_KEYS_OFF = `
CREATE TEMP TABLE restore_keys AS
  SELECT conrelid::regclass::text AS place, quote_ident(conname) AS name, pg_get_constraintdef(oid) AS body
  FROM pg_constraint WHERE contype = 'f' AND connamespace = '${RESTORE_SCHEMA}'::regnamespace;
DO $restore$ DECLARE k record; BEGIN
  FOR k IN SELECT * FROM restore_keys LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %s', k.place, k.name); END LOOP;
END $restore$;`;
const FOREIGN_KEYS_ON = `
DO $restore$ DECLARE k record; BEGIN
  FOR k IN SELECT * FROM restore_keys LOOP EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %s %s', k.place, k.name, k.body); END LOOP;
END $restore$;`;

// What an earlier moment's data mustn't do once it's back: let in a session signed out since, or send again what was
// waiting to be sent then.
const SETTLE = `
DELETE FROM "Session";
DELETE FROM "FederationDelivery";
UPDATE "PublishJob" SET "status" = 'cancelled', "nextRunAt" = NULL WHERE "status" IN ('queued', 'running', 'reviewing');`;

const migrationSql = (name: string) => fs.readFile(path.join(MIGRATIONS, name, "migration.sql"), "utf8");

type Psql = { write: (chunk: string | Buffer) => Promise<void> };

/** Runs what `script` writes through psql, which stops at the first error. */
async function runPsql(signal: AbortSignal, script: (psql: Psql) => Promise<void>): Promise<void> {
  const env = liveDatabaseEnv("thingport-restore");
  if (!env) throw new BackupError("no_database", "This instance's database connection isn't set.");
  const child = spawn(
    process.env.PSQL_PATH || "psql",
    ["--no-psqlrc", "--no-password", "--quiet", "--set=ON_ERROR_STOP=1", "--file=-"],
    { env, signal, stdio: ["pipe", "ignore", "pipe"] },
  );
  const words = lastWords(child);
  const done = ended(child, "psql");
  const failed = (code: number | null) => new BackupError("restore_failed", words() || `psql exited with ${code}`);
  // Rejects as soon as psql is gone, so a write never waits on one that ended on an error.
  const gone = done.then((code) => {
    throw failed(code);
  });
  gone.catch(() => undefined);
  child.stdin.on("error", () => undefined);
  const write = (chunk: string | Buffer) => send(child.stdin, chunk, gone);
  try {
    await write("SET client_min_messages = warning;\nSET client_encoding = 'UTF8';\nSET statement_timeout = 0;\n");
    await script({ write });
    child.stdin.end();
  } catch (err) {
    child.kill();
    await done.catch(() => undefined);
    throw err;
  }
  const code = await done;
  if (code !== 0) throw failed(code);
}

const DROP_SCHEMA = `DROP SCHEMA IF EXISTS ${RESTORE_SCHEMA} CASCADE;\n`;

/** Builds the backup's database beside the live one, brought up to this release: `applied` is what it had
 *  (backupMigrations). */
export async function buildDatabase(dump: string, applied: readonly string[], signal: AbortSignal): Promise<void> {
  const later = [...(await ourMigrations())].filter((name) => !applied.includes(name)).toSorted();
  await runPsql(signal, async ({ write }) => {
    await write(`${DROP_SCHEMA}CREATE SCHEMA ${RESTORE_SCHEMA};\nSET search_path = ${RESTORE_SCHEMA};\n`);
    await write(`${MIGRATIONS_TABLE}\n`);
    // Each in a transaction of its own, as Prisma runs them.
    for (const name of applied) await write(`BEGIN;\n${await migrationSql(name)}\n;\nCOMMIT;\n`);
    await write(FOREIGN_KEYS_OFF);
    // Rows a migration adds are in the backup as they were by then.
    await write(`
DO $restore$ DECLARE t record; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = '${RESTORE_SCHEMA}' LOOP
    EXECUTE format('TRUNCATE TABLE %I', t.tablename);
  END LOOP;
END $restore$;\n`);

    let batch: Buffer[] = [];
    let size = 0;
    const flush = async () => {
      if (size) await write(Buffer.concat(batch));
      batch = [];
      size = 0;
    };
    const newline = Buffer.from("\n");
    await dumpRows(dump, [], signal, {
      table: async ({ table, columns }) => {
        // By its schema: a dump could name one like a temporary table of ours, which would come first.
        await write(`COPY ${RESTORE_SCHEMA}.${quoted(table)} (${columns.map(quoted).join(", ")}) FROM stdin;\n`);
      },
      row: async (row) => {
        batch.push(row, newline);
        size += row.length + 1;
        if (size >= BATCH) await flush();
      },
      end: async () => {
        await flush();
        await write("\\.\n");
      },
    });

    await write(FOREIGN_KEYS_ON);
    for (const name of later) {
      const sql = await migrationSql(name);
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      await write(`BEGIN;\n${sql}\n;\nCOMMIT;
INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count)
VALUES (${literal(crypto.randomUUID())}, ${literal(checksum)}, ${literal(name)}, now(), 1);\n`);
    }
    await write(SETTLE);
    // Its tables were filled in one go, so nothing is known of them yet.
    await write("\nANALYZE;\n");
  });
}

/** Puts the built database in the live one's place, marked with `marker`. The places backups are copied to stay as they
 *  are now: the backup's own may be gone since, or another server's. Throws with nothing changed, unless the
 *  answer to the commit was lost: the RESTORED_KEY row says which it was. */
export async function swapDatabase(marker: string, signal: AbortSignal): Promise<void> {
  const { tables, enums } = ourObjects();
  const live = (names: string[]) => names.map((name) => `public.${quoted(name)}`).join(", ");
  await runPsql(signal, async ({ write }) => {
    await write(`BEGIN;
SET LOCAL lock_timeout = '60s';
CREATE TEMP TABLE restore_kept ON COMMIT DROP AS SELECT "key", "value" FROM public."Setting" WHERE "key" = ${literal(PLACES_KEY)};
DROP TABLE IF EXISTS ${live(tables)} CASCADE;
DROP TYPE IF EXISTS ${live(enums)} CASCADE;
DO $restore$ DECLARE one record; BEGIN
  FOR one IN SELECT oid::regprocedure::text AS name, proname, pg_get_function_identity_arguments(oid) AS args
    FROM pg_proc WHERE pronamespace = '${RESTORE_SCHEMA}'::regnamespace LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s)', one.proname, one.args);
    EXECUTE format('ALTER FUNCTION %s SET SCHEMA public', one.name);
  END LOOP;
  FOR one IN SELECT typname AS name FROM pg_type
    WHERE typnamespace = '${RESTORE_SCHEMA}'::regnamespace AND typtype = 'e' LOOP
    EXECUTE format('ALTER TYPE ${RESTORE_SCHEMA}.%I SET SCHEMA public', one.name);
  END LOOP;
  FOR one IN SELECT tablename AS name FROM pg_tables WHERE schemaname = '${RESTORE_SCHEMA}' LOOP
    EXECUTE format('ALTER TABLE ${RESTORE_SCHEMA}.%I SET SCHEMA public', one.name);
  END LOOP;
END $restore$;
DROP SCHEMA ${RESTORE_SCHEMA};
DELETE FROM public."Setting" WHERE "key" = ${literal(PLACES_KEY)};
INSERT INTO public."Setting" ("key", "value") SELECT "key", "value" FROM restore_kept;
INSERT INTO public."Setting" ("key", "value") VALUES (${literal(RESTORED_KEY)}, to_jsonb(${literal(marker)}::text))
  ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value";
COMMIT;\n`);
  });
}

/** Clears a build that came to nothing. */
export async function dropBuilt(): Promise<void> {
  await runPsql(new AbortController().signal, ({ write }) => write(DROP_SCHEMA));
}

/** What writing to a program that has ended fails with: which one goes by the system and the moment. */
const INPUT_CLOSED = new Set(["EPIPE", "ENOTCONN", "ECONNRESET"]);

async function send(sink: Writable, chunk: string | Buffer, gone: Promise<never>): Promise<void> {
  if (sink.destroyed) return gone;
  if (sink.write(chunk)) return;
  await Promise.race([once(sink, "drain"), gone]).catch((err: NodeJS.ErrnoException) => {
    // It closed its input as it ended: what it said is the reason.
    if (INPUT_CLOSED.has(err.code ?? "")) return gone;
    throw err;
  });
}
