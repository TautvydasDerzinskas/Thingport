// MakerOnline's download call, made in its own page: only its script there makes the Risk-Token the call needs.
// background.ts runs signInPage there with chrome.scripting (world: "MAIN"), so it must stand on its own: no imports,
// nothing from outside it but its arguments.

/** `extra`: one of the model's extras, signed after the rest and only within the time limits (background.ts). */
export type DownloadRequest = {
  payload: Record<string, unknown>;
  name: string;
  profile_id: string | null;
  extra?: boolean;
};
/** `unsolved` where MakerOnline's puzzle was shown and not solved in time. */
export type SignAnswer = { code: number | null; message: string | null; data: unknown; unsolved?: boolean };

/** Runs in the page itself (world: "MAIN"), where MakerOnline's script is, so it must stand on its own. Asks the
 *  site's download call for each file, as its Download button does: the sign-in from its cookie, a fresh Risk-Token
 *  from its anti-bot script. Where the site asks for a puzzle first and `puzzleMs` allows, it shows the site's own,
 *  as its Download does, and asks again with the answer; `puzzleMs` is how long the user has to solve it. Ends at the
 *  first file it doesn't hand over, whose answer is the last one returned. `limits`, for files that may be left out:
 *  each ask is given up after `askMs`, and none is begun once the clock passes `untilMs` (epoch ms), so fewer answers
 *  than requests come back. */
export async function signInPage(
  requests: DownloadRequest[],
  gapMs: number,
  cookieName: string,
  allowedHosts: readonly string[],
  puzzleMs: number,
  messages: { notOnSite: string; requestFailed: string } = {
    notOnSite: "Not on MakerOnline",
    requestFailed: "Request failed",
  },
  limits: { askMs: number; untilMs: number } | null = null,
): Promise<SignAnswer[]> {
  type Neg = { getToken: () => Promise<{ token?: string } | null> };
  const nuxt = (
    window as unknown as {
      $nuxt?: { $ensureNeg?: () => Promise<Neg>; $initCaptcha?: (level: number) => Promise<unknown> };
    }
  ).$nuxt;
  // Its answer when it hands a file over, when it wants a puzzle solved first, and how many it may show for one file.
  const OK = 0;
  const PUZZLE = 1003;
  const MAX_PUZZLES = 2;
  let neg: Neg | null = null;
  try {
    neg = nuxt?.$ensureNeg ? await nuxt.$ensureNeg() : null;
  } catch {
    neg = null;
  }
  const cookie = document.cookie
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  const auth = cookie ? decodeURIComponent(cookie) : "";
  /** One ask, with a fresh Risk-Token, and a solved puzzle's answer where there is one. */
  const ask = async (request: DownloadRequest, puzzle: { validate: string; level: number } | null) => {
    const abort = new AbortController();
    // An ask begun just before the total time is up ends with it, not one whole ask later.
    const timer = limits
      ? setTimeout(() => abort.abort(), Math.max(0, Math.min(limits.askMs, limits.untilMs - Date.now())))
      : undefined;
    let risk: string | undefined;
    // The time limit covers the token too, which the site's script may be slow to make.
    const given = new Promise<null>((resolve) => abort.signal.addEventListener("abort", () => resolve(null)));
    try {
      risk = (await Promise.race([neg?.getToken(), given]))?.token;
    } catch {
      risk = undefined;
    }
    if (abort.signal.aborted) {
      clearTimeout(timer);
      return { code: null, message: messages.requestFailed, data: null };
    }
    try {
      if (location.protocol !== "https:" || location.port || !allowedHosts.includes(location.hostname)) {
        throw new Error(messages.notOnSite);
      }
      const res = await fetch(new URL("/api/file/download", location.origin).href, {
        method: "POST",
        redirect: "error",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: auth,
          lang: "en",
          ...(risk ? { "Risk-Token": risk } : {}),
          ...(puzzle ? { "Captcha-Validate": puzzle.validate, "Captcha-Level": String(puzzle.level) } : {}),
        },
        body: JSON.stringify(request.payload),
        signal: abort.signal,
      });
      const body = (await res.json().catch(() => null)) as { code?: unknown; message?: unknown; data?: unknown } | null;
      return {
        code: typeof body?.code === "number" ? body.code : null,
        message: typeof body?.message === "string" ? body.message : null,
        data: body?.data ?? null,
      };
    } catch (err) {
      return { code: null, message: err instanceof Error ? err.message : messages.requestFailed, data: null };
    } finally {
      clearTimeout(timer);
    }
  };
  /** The site's own puzzle at `level`, solved: its answer, or null once `puzzleMs` is up. The site never says when
   *  the user closes it, so the wait is all there is. */
  const solve = async (level: number): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), puzzleMs);
    });
    try {
      const answer = await Promise.race([nuxt!.$initCaptcha!(level), late]);
      return typeof answer === "string" && answer ? answer : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const answers: SignAnswer[] = [];
  for (const [index, request] of requests.entries()) {
    if (limits && Date.now() + (index > 0 ? gapMs : 0) >= limits.untilMs) break;
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
    let answer: SignAnswer = await ask(request, null);
    for (let shown = 0; answer.code === PUZZLE && shown < MAX_PUZZLES; shown++) {
      const level = Number((answer.data as { captchaLevel?: unknown } | null)?.captchaLevel);
      if (!puzzleMs || typeof nuxt?.$initCaptcha !== "function" || !(level > 0)) break;
      const validate = await solve(level);
      if (!validate) {
        answer.unsolved = true;
        break;
      }
      answer = await ask(request, { validate, level });
    }
    answers.push(answer);
    // The import stops at the first file it can't get, so the rest aren't asked for, nor puzzles shown for them.
    if (answer.code !== OK) break;
  }
  return answers;
}
