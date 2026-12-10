import { vi } from "vitest";
import { printablesConnectionState, setPrintablesSession } from "../../src/providers/printables/session";
import { describeProviderContract, type ProviderContractSpec } from "./contract";
import { assertThat, binary, json, loadFixture, text, threeMf, type FetchHandler } from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Printables end to end: its public GraphQL API answers everything without a sign-in but a model's files, which come
// through download links it hands out per request to a signed-in user (the access token as a Bearer one); signed out it
// wants a Turnstile token only a browser makes. Answers are the recorded shapes in fixtures/providers/printables (its
// own suites' printablesImport and printablesCollection).

const GRAPHQL = "https://api.printables.com/graphql/";
const MODEL_ID = "1786545";
const COLLECTION_ID = "2348006";
/** The model file the recorded model lists. */
const FILE_ID = "7449061";
const COLLECTION_URL = `https://www.printables.com/@joshuaargh/collections/${COLLECTION_ID}`;

/** A made-up access token, good for an hour, as Printables' JWTs say when they run out. */
const TOKEN = [
  Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: "1", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
  "c2lnbmF0dXJl",
].join(".");

function handlerFor(scenario: string): FetchHandler {
  return async ({ url, json: body, headers }) => {
    if (url.hostname === "files.printables.com") return binary(await threeMf(url.pathname));
    // Its pictures, on media.printables.com, fall through to the stub's own PNG.
    if (url.href !== GRAPHQL) return undefined;
    const query = String(body?.query ?? "");
    // Each answer only for what it's an answer to, so a request for the wrong thing can't pass on it.
    const asked = (body?.variables ?? {}) as Record<string, unknown>;
    if (query.includes("getDownloadLink")) {
      // As Printables answers: a token it doesn't take is a 401; signed out, it wants the browser's Turnstile token.
      if (headers.authorization && scenario === "rejected") return text("Token is invalid", 401);
      if (!headers.authorization) return json(loadFixture("printables", "download-link-turnstile"));
      assertThat(headers.authorization === `Bearer ${TOKEN}`, "the user's sign-in is sent as a bearer token");
      assertThat(asked.printId === MODEL_ID, "a download link is asked for the model's own files");
      assertThat(
        JSON.stringify(asked.files) === JSON.stringify([{ fileType: "stl", ids: [FILE_ID] }]),
        "the download link is asked for the model's listed file",
      );
      return json(loadFixture("printables", "download-link"));
    }
    // Everything else is public, and asked without the sign-in.
    assertThat(!headers.authorization, "only the download link is asked with the sign-in");
    if (query.includes("moreCollectionModels")) {
      assertThat(asked.collectionId === COLLECTION_ID, "the collection's models are asked by its id");
      return json(loadFixture("printables", "collection-models"));
    }
    if (query.includes("collection(id:")) {
      assertThat(asked.id === COLLECTION_ID, "the collection is asked by its id");
      return json(scenario === "gone" ? { data: { collection: null } } : loadFixture("printables", "collection"));
    }
    if (query.includes("print(id:")) {
      assertThat(asked.id === MODEL_ID, "the model is asked by its id");
      return json(scenario === "missing" ? { data: { print: null } } : loadFixture("printables", "model"));
    }
    return undefined;
  };
}

const spec: ProviderContractSpec = {
  id: "printables",
  name: "Printables",
  modelUrl: `https://www.printables.com/model/${MODEL_ID}-strong-garden-hose-holder`,
  expected: {
    externalId: MODEL_ID,
    title: "Strong garden hose holder",
    // Its HTML description as Markdown.
    notesIncludes: "#### Mounting\n\n4 x M5 or M6 screws",
    author: "s0ren",
    tags: ["Garden", "Hose"],
    // By its category id, 42, which the starter categories file under Fashion whatever the site calls it.
    category: { name: "Other Fashion Models", parent: "Fashion" },
    // The cover, which the gallery lists too, and the one other picture.
    galleryImages: 2,
    plateInstanceIds: [null],
    plateFilenames: ["garden-hose-holder.3mf"],
  },
  // Its one sign-in, for files and publishing alike, kept in the slot named for publishing.
  connect: async (userId) => {
    await setPrintablesSession(userId, TOKEN);
  },
  disconnect: async (userId) => {
    await setPrintablesSession(userId, null);
  },
  createHandler: handlerFor,
  credentials: { sessionCode: "printables_session", connection: printablesConnectionState },
  reimport: {},
  list: {
    endpoint: "/api/import/printables-collection/entries",
    url: COLLECTION_URL,
    title: "Printing for printing's sake",
    importedId: MODEL_ID,
    freshId: "1482294",
  },
  // A public collection, which anyone reads; the model Printables took down is left out.
  listing: {
    sync: { externalId: COLLECTION_ID, sourceUrl: COLLECTION_URL },
    ids: [MODEL_ID, "1482294"],
    needsSignIn: false,
  },
};

describeProviderContract(spec);
