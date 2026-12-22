// H-1: the Privacy Policy (section 3, "Sign-in records sent to Better Auth") lists what Better Auth Dash receives and when. This runs
// the real flows with a dummy key and a captured network, and pins that list. If it fails after an upgrade or a change to the
// auth flows, something new is being sent (or no longer is): update the policy, then this list.
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db/types";
import { adminCreateUser } from "@/lib/services/admin-users";
import { createComment } from "@/lib/services/comments";
import { createPost } from "@/lib/services/posts";
import { completeSignUp, rejectSignUp } from "@/lib/services/signup";
import { updateProfile } from "@/lib/services/users";
import { post as postTable } from "@/lib/db/schema";
import { BASE_URL, cookieFrom, createTestAuth, linkIn, tokenFromLink } from "../helpers/auth";
import { createTestDb, makeUser, type TestDb } from "../helpers/db";
import { completionMailTo, completionTokenIn, startMember } from "../helpers/signup";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
afterEach(() => vi.unstubAllGlobals());

type Event = { eventType: string; eventData: Record<string, unknown> } & Record<string, unknown>;

it("Dash receives exactly the records and fields the Privacy Policy describes", async () => {
  let events: Event[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(new URL(input instanceof Request ? input.url : String(input)).origin).toBe("https://dash.better-auth.com");
      events.push(JSON.parse(String(init?.body)));
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }),
  );
  const t = createTestAuth(db, { infraApiKey: "test-infra-api-key-0123456789abcdef" });
  const app = db as unknown as AppDb;
  const PW = "the owner's own passphrase 9";
  const PW2 = "another good passphrase 10";
  // The headers Vercel adds to every request (the plugin takes the IP address and country from these).
  const base = { "x-forwarded-for": "8.8.4.4", "x-real-ip": "8.8.4.4", "x-vercel-forwarded-for": "8.8.4.4", "x-vercel-ip-country": "SG", "user-agent": "Probe Browser", origin: BASE_URL, "content-type": "application/json" };
  const post = (path: string, body: object, cookie?: string) =>
    t.auth.handler(new Request(`${BASE_URL}/api/auth${path}`, { method: "POST", headers: { ...base, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }));
  const everything: Event[] = [];
  const sent = async (f: () => Promise<unknown>) => {
    events = [];
    await f();
    await new Promise((r) => setTimeout(r, 120)); // tracking is fire-and-forget
    everything.push(...events);
    return [...new Set(events.map((e) => e.eventType))].sort();
  };
  const email = "mei@example.test";
  const token = () => completionTokenIn(completionMailTo(t, email)!);

  // Signing up sends nothing: not the form, not cancelling, not finishing. The first record is the first sign-in.
  expect(await sent(() => startMember(t, db, { email }))).toEqual([]);
  expect(await sent(() => rejectSignUp(app, { token: token() }))).toEqual([]);
  await startMember(t, db, { email });
  expect(await sent(() => completeSignUp(app, t.auth, { token: token(), name: "Mei Ling", password: PW, confirmPassword: PW, createdByMe: true, ageConfirmed: true, termsAccepted: true }))).toEqual([]);

  const signIn = (password: string) => post("/sign-in/email", { email, password });
  let res!: Response;
  expect(await sent(async () => (res = await signIn(PW)))).toEqual(["session_created", "user_signed_in"]);
  let cookie = cookieFrom(res);
  expect(await sent(() => post("/sign-in/email", { email: "stranger@example.test", password: "wrong password 1" }))).toEqual(["user_sign_in_failed"]);
  expect(events[0].eventData.userEmail).toBe("stranger@example.test"); // disclosed: the address typed, member or not

  // Community activity and profile edits send nothing.
  const me = { ...(await makeUser(db, { name: "Poster" })) };
  expect(
    await sent(async () => {
      await updateProfile(app, me, { name: "Poster Two", bio: "a private-ish bio" });
      const { id } = await createPost(app, me, { body: "I will definitely start revising tomorrow", category: "exams" });
      await db.update(postTable).set({ status: "approved" });
      await createComment(app, me, { postId: id, body: "a comment" });
    }),
  ).toEqual([]);

  expect(await sent(async () => (res = await post("/change-password", { currentPassword: PW, newPassword: PW2, revokeOtherSessions: true }, cookie)))).toEqual(["password_changed", "session_created", "session_revoked"]);
  expect(await sent(() => post("/request-password-reset", { email, redirectTo: "/reset-password" }))).toEqual(["password_reset_requested"]);
  expect(await sent(() => post("/reset-password", { token: tokenFromLink(linkIn(t.mails.at(-1)!)), newPassword: PW }))).toEqual(["password_reset_completed", "session_revoked"]);
  cookie = cookieFrom(await signIn(PW));
  expect(await sent(() => post("/sign-out", {}, cookie))).toEqual(["user_signed_out"]);

  const admin = await makeUser(db, { name: "Admin", role: "admin" });
  expect(await sent(() => adminCreateUser(app, t.auth, admin, { email: "made@example.test", name: "Made", password: PW, bypassEmailVerification: false }))).toEqual(["account_linked", "email_verification_sent", "user_created"]);
  expect(await sent(() => t.auth.handler(new Request(linkIn(t.mails.at(-1)!), { headers: base })))).toEqual(["email_verified"]);

  cookie = cookieFrom(await signIn(PW));
  expect(await sent(() => post("/delete-user", { password: PW }, cookie))).toEqual(["account_unlinked", "session_revoked", "user_deleted"]);

  // The fields. Name, e-mail, account id, session id, browser, what happened and how, IP address and country: nothing else.
  expect([...new Set(everything.flatMap((e) => Object.keys(e)))].sort()).toEqual(["countryCode", "eventData", "eventDisplayName", "eventKey", "eventType", "ipAddress"]);
  expect([...new Set(everything.flatMap((e) => Object.keys(e.eventData)))].sort()).toEqual(
    ["accountId", "loginMethod", "providerId", "sessionId", "triggerContext", "triggeredBy", "userAgent", "userEmail", "userId", "userName"],
  );
  for (const secret of [PW, PW2, "wrong password 1", "private-ish", "revising tomorrow", "a comment"]) expect(JSON.stringify(everything)).not.toContain(secret);
});
