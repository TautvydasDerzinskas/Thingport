import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { AuthSlot, ProviderId } from "./index.generated";

// Each user's sign-in on a provider, and who they are there: a ProviderConnection row per user, provider and auth
// slot. What a secret holds is the provider's own (its session.ts), so a new provider needs no column.

/** The manifest's auth slots a user fills; "instance" ones are the admin's, in Settings. */
export type UserSlot = Exclude<AuthSlot["slot"], "instance">;

export type Connection<S> = {
  /** Null once the user disconnected, with who they were there kept. */
  secret: S | null;
  expiresAt: Date | null;
  /** When the provider last turned the secret down; giving a new one clears it. */
  rejectedAt: Date | null;
  accountId: string | null;
  accountName: string | null;
};

export type ConnectionState = "connected" | "disconnected" | "expired";

const key = (userId: string, provider: ProviderId, slot: UserSlot) => ({
  userId_provider_slot: { userId, provider, slot },
});

/** `updatedAt`: when it was last written, which replaceConnection checks. */
export async function readConnection<S>(
  userId: string,
  provider: ProviderId,
  slot: UserSlot = "default",
): Promise<(Connection<S> & { updatedAt: Date }) | null> {
  const row = await prisma.providerConnection.findUnique({ where: key(userId, provider, slot) });
  if (!row) return null;
  const { secret, expiresAt, rejectedAt, accountId, accountName, updatedAt } = row;
  return { secret: (secret as S | null) ?? null, expiresAt, rejectedAt, accountId, accountName, updatedAt };
}

function dataOf<S>(fields: Partial<Connection<S>>) {
  // A read connection spread in brings its `updatedAt`, which only the database sets.
  const { secret, updatedAt: _written, ...rest } = fields as Partial<Connection<S>> & { updatedAt?: Date };
  return {
    ...rest,
    ...(secret === undefined ? {} : { secret: secret === null ? Prisma.DbNull : (secret as Prisma.InputJsonValue) }),
  };
}

/** Writes the fields given, adding the row if there's none; those left out keep their values. */
export async function writeConnection<S>(
  userId: string,
  provider: ProviderId,
  fields: Partial<Connection<S>>,
  slot: UserSlot = "default",
): Promise<void> {
  const data = dataOf(fields);
  await prisma.providerConnection.upsert({
    where: key(userId, provider, slot),
    create: { userId, provider, slot, ...data },
    update: data,
  });
}

/** writeConnection's write, made only while the connection is still as `read` found it (null for none): unwritten
 *  since, which every write, even one that changes nothing (a second disconnect), shows in its `updatedAt`. Compared in
 *  the statement that writes it; false, writing nothing, when it was written meanwhile. */
export async function replaceConnection<S>(
  userId: string,
  provider: ProviderId,
  fields: Partial<Connection<S>>,
  read: { updatedAt: Date } | null,
  slot: UserSlot = "default",
): Promise<boolean> {
  const data = dataOf(fields);
  if (read) {
    const where = { userId, provider, slot, updatedAt: read.updatedAt };
    return (await prisma.providerConnection.updateMany({ where, data })).count > 0;
  }
  try {
    await prisma.providerConnection.create({ data: { userId, provider, slot, ...data } });
    return true;
  } catch (err) {
    // A row added meanwhile.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}

/** A no-op without a row: there's nothing to turn down. */
export async function rejectConnection(
  userId: string,
  provider: ProviderId,
  slot: UserSlot = "default",
  secret?: Prisma.InputJsonValue,
): Promise<void> {
  // With `secret`, only while it's still the one stored: compared and marked in one statement.
  await prisma.providerConnection.updateMany({
    where: { userId, provider, slot, ...(secret === undefined ? {} : { secret: { equals: secret } }) },
    data: { rejectedAt: new Date() },
  });
}

/** rejectConnection for the secret whose `field` still holds `value`, whatever else in it changed meanwhile. */
export async function rejectConnectionHolding(
  userId: string,
  provider: ProviderId,
  slot: UserSlot,
  field: string,
  value: string,
): Promise<void> {
  await prisma.providerConnection.updateMany({
    where: { userId, provider, slot, secret: { path: [field], equals: value } },
    data: { rejectedAt: new Date() },
  });
}

/** `honoursExpiry`: past its expiry, the secret is expired too, where the site won't take it after. */
export function connectionState(connection: Connection<unknown> | null, honoursExpiry = false): ConnectionState {
  if (!connection?.secret) return "disconnected";
  if (connection.rejectedAt) return "expired";
  const expired = honoursExpiry && connection.expiresAt && connection.expiresAt.getTime() <= Date.now();
  return expired ? "expired" : "connected";
}

/** The secret while it may be used: given, not turned down, and with `honoursExpiry` not past its expiry. */
export function usableSecret<S>(connection: Connection<S> | null, honoursExpiry = false): S | null {
  return connectionState(connection, honoursExpiry) === "connected" ? connection!.secret : null;
}
