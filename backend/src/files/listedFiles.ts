// Files as a site's page lists them, apart from the import that keeps them, so a provider's page reader can use them.

const BYTES_PER: Record<string, number> = { b: 1, byte: 1, bytes: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** A size as a site's page writes it ("826 Bytes", "92.8 KB", "1.42 GB"), in bytes; null when it reads otherwise. */
export function listedSizeBytes(text: string | null | undefined): number | null {
  const match = text?.trim().match(/^(\d+(?:\.\d+)?)\s*(b|bytes?|kb|mb|gb)$/i);
  return match ? Math.round(Number(match[1]) * BYTES_PER[match[2].toLowerCase()]) : null;
}
