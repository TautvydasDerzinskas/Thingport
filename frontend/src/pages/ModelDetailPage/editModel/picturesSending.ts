/** A picture still on its way: its upload ID is kept, so sending it again saves it once. */
export type Sending = { localId: string; uploadId: string; file: File; previewUrl: string; error: string | null };

/** What's left of a batch once it's sent, its pictures matched to the server's answers by place (`answered`, one per
 *  picture the server answered, null for one it refused). One stored goes. One refused stays with `refused` and a new
 *  upload ID, so trying it again sends it anew rather than getting the same refusal back. With a `failure`, those
 *  past the answers stay with it, under their own IDs, to send again; without one, they went in. */
export function afterSending(
  batch: readonly Sending[],
  answered: readonly (string | null)[],
  failure: string | null,
  refused: string,
  newId: () => string,
): Sending[] {
  return batch.flatMap((one, at) => {
    if (at < answered.length) return answered[at] === null ? [{ ...one, uploadId: newId(), error: refused }] : [];
    return failure === null ? [] : [{ ...one, error: failure }];
  });
}

/** A batch's answers, one per picture it held: the server's slots, null for one refused, when they match its pictures;
 *  else each counted as stored, as nothing tells them apart. */
export function landedAnswers(ids: readonly (string | null)[] | undefined, count: number): (string | null)[] {
  return ids && ids.length === count ? [...ids] : Array.from({ length: count }, () => "");
}
