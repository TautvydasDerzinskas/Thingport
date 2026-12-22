import crypto from "node:crypto";
import { promisify } from "node:util";
import { BackupError } from "./errors";
import { bytes, readAll } from "./place";

// Encrypting what goes to a place, with a password of the admin's. A random key does the work, and is kept there
// locked with the password (scrypt), so a new server needs only the password.
//
// Each file is a 16-byte salt and then 1 MiB chunks, each AES-256-GCM with its tag. The salt and what the file is give
// it a key of its own, so none can stand in for another; a chunk's nonce is its number and whether it's the last, so
// none can be left out, moved or cut off unseen.

const CHUNK = 1 << 20;
const SALT = 16;
const TAG = 16;

export class Sealer {
  constructor(private readonly key: Buffer) {}

  /** A name saying nothing of the file it's for, as a known file's SHA-256 would. */
  nameFor(sha256: string): string {
    return crypto
      .createHmac("sha256", this.derive(Buffer.alloc(0), "names"))
      .update(sha256)
      .digest("hex");
  }

  private derive(salt: Buffer, what: string): Buffer {
    return Buffer.from(crypto.hkdfSync("sha256", this.key, salt, `thingport-backup:${what}`, 32));
  }

  async *seal(what: string, body: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    const salt = crypto.randomBytes(SALT);
    const key = this.derive(salt, what);
    yield salt;
    let number = 0;
    for await (const { chunk, last } of chunksOf(body, CHUNK)) {
      const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce(number++, last));
      yield Buffer.concat([cipher.update(chunk), cipher.final(), cipher.getAuthTag()]);
    }
  }

  async *open(what: string, body: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    let key: Buffer | null = null;
    let number = 0;
    for await (const { chunk, last } of chunksOf(
      afterSalt(body, (salt) => (key = this.derive(salt, what))),
      CHUNK + TAG,
    )) {
      if (!key || chunk.length < TAG) throw unreadable();
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce(number++, last), { authTagLength: TAG });
      decipher.setAuthTag(chunk.subarray(chunk.length - TAG));
      const plain = decipher.update(chunk.subarray(0, chunk.length - TAG));
      try {
        decipher.final();
      } catch {
        throw unreadable();
      }
      yield plain;
    }
  }
}

const unreadable = () => new BackupError("damaged", "A file of the copy can't be decrypted: it's damaged.");

/** How long a file of `size` is once sealed. */
export const sealedSize = (size: number): number => SALT + size + TAG * Math.max(1, Math.ceil(size / CHUNK));

function nonce(number: number, last: boolean): Buffer {
  const iv = Buffer.alloc(12);
  iv.writeUIntBE(number, 5, 6);
  iv[11] = last ? 1 : 0;
  return iv;
}

/** `body` cut into chunks of `size`, at least one, and which is the last. */
async function* chunksOf(body: AsyncIterable<Buffer>, size: number): AsyncGenerator<{ chunk: Buffer; last: boolean }> {
  let held: Buffer[] = [];
  let length = 0;
  for await (const part of body) {
    for (let rest = part; rest.length;) {
      if (length === size) {
        yield { chunk: Buffer.concat(held), last: false };
        held = [];
        length = 0;
      }
      const taken = rest.subarray(0, size - length);
      held.push(taken);
      length += taken.length;
      rest = rest.subarray(taken.length);
    }
  }
  yield { chunk: Buffer.concat(held), last: true };
}

async function* afterSalt(body: AsyncIterable<Buffer>, on: (salt: Buffer) => void): AsyncGenerator<Buffer> {
  let head: Buffer | null = Buffer.alloc(0);
  for await (const part of body) {
    if (!head) {
      yield part;
      continue;
    }
    head = Buffer.concat([head, part]);
    if (head.length < SALT) continue;
    on(head.subarray(0, SALT));
    const rest = head.subarray(SALT);
    head = null;
    yield rest;
  }
}

/** The key as it's kept in the place, and what the password has to go through to open it. */
export type LockedKey = { kdf: "scrypt"; n: number; r: number; p: number; salt: string; key: string };

// About 64 MB and half a second on a small server, each time a password is tried.
const COST = { n: 1 << 16, r: 8, p: 2 };
const scrypt = promisify<string, Buffer, number, crypto.ScryptOptions, Buffer>(crypto.scrypt);

const lockerFor = async (password: string, { n, r, p, salt }: Omit<LockedKey, "key" | "kdf">) =>
  new Sealer(
    await scrypt(password.normalize("NFC"), Buffer.from(salt, "base64"), 32, {
      N: n,
      r,
      p,
      maxmem: 256 * n * r,
    }),
  );

export async function newKey(password: string): Promise<{ key: Buffer; locked: LockedKey }> {
  const key = crypto.randomBytes(32);
  const how = { ...COST, salt: crypto.randomBytes(16).toString("base64") };
  const sealed = await readAll((await lockerFor(password, how)).seal("key", bytes(key)));
  return { key, locked: { kdf: "scrypt", ...how, key: sealed.toString("base64") } };
}

/** The key, or null when that isn't the password. */
export async function unlockKey(locked: LockedKey, password: string): Promise<Buffer | null> {
  const locker = await lockerFor(password, locked);
  return readAll(locker.open("key", bytes(Buffer.from(locked.key, "base64")))).catch((err: unknown) => {
    if (err instanceof BackupError) return null;
    throw err;
  });
}
