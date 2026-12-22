// H-2: the Reports page showed the newest or oldest reports of ANY status, because the status filter was applied to the count and
// not to the rows. With 20 closed reports, an open one could not be reached at all. Rows and totals must always agree.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { post, report } from "@/lib/db/schema";
import type { AppDb } from "@/lib/db/types";
import type { Actor } from "@/lib/platform/actor";
import { LIMITS, REPORT_STATUSES, type ReportStatus } from "@/lib/platform/constants";
import { countOpenReports, listReports, resolveReport } from "@/lib/services/reports";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: AppDb;
let raw: TestDb;
let close: () => Promise<void>;
let author: Actor, reporter: Actor, mod: Actor;
let clock = 0;

beforeAll(async () => {
  ({ db: raw, close } = await createTestDb());
  db = raw as unknown as AppDb;
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(raw);
  clock = Date.now() - 1e8;
  author = await makeUser(raw, { name: "Author" });
  reporter = await makeUser(raw, { name: "Reporter" });
  mod = await makeUser(raw, { name: "Mod", role: "moderator" });
});

/** `n` reports, each on its own post, each one minute newer than the last. */
async function add(n: number, status: ReportStatus): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [p] = await db.insert(post).values({ authorId: author.id, body: `${status} number ${i}`, status: "approved", publishedAt: new Date() }).returning({ id: post.id });
    const [r] = await db
      .insert(report)
      .values({ reporterId: reporter.id, postId: p.id, targetAuthorId: author.id, reason: "other", contentSnapshot: `${status} ${i}`, status, createdAt: new Date((clock += 60_000)) })
      .returning({ id: report.id });
    ids.push(r.id);
  }
  return ids;
}
const all = async (status?: ReportStatus) => {
  const first = await listReports(db, mod, { status });
  const items = [...first.items];
  for (let page = 2; page <= first.pageCount; page++) items.push(...(await listReports(db, mod, { status, page })).items);
  return { ...first, items };
};

describe("report filters", () => {
  it("with 20 older resolved reports and one open one, Open shows exactly the open one", async () => {
    await add(LIMITS.adminPageSize, "resolved");
    const [open] = await add(1, "open");
    const res = await listReports(db, mod, { status: "open" });
    expect(res.items.map((r) => r.id)).toEqual([open]);
    expect(res).toMatchObject({ total: 1, page: 1, pageCount: 1 });
  });

  it("every filter returns only its own status, and its total equals the rows across its pages; no filter returns everything", async () => {
    const made = { resolved: await add(20, "resolved"), open: await add(23, "open"), dismissed: await add(2, "dismissed") };
    for (const status of REPORT_STATUSES) {
      const res = await all(status);
      expect(new Set(res.items.map((r) => r.status)), status).toEqual(new Set([status]));
      expect(res.items.map((r) => r.id).sort(), status).toEqual([...made[status]].sort()); // nothing missing, repeated or foreign
      expect(res.total, status).toBe(made[status].length);
    }
    const everything = await all();
    expect(everything.total).toBe(45);
    expect(new Set(everything.items.map((r) => r.id)).size).toBe(45);
  });

  it("pages never mix statuses, and the order is kept: open oldest first, closed newest first", async () => {
    const early = await add(12, "open");
    const closed = await add(25, "resolved");
    const late = await add(12, "open");
    const p1 = await listReports(db, mod, { status: "open", page: 1 });
    const p2 = await listReports(db, mod, { status: "open", page: 2 });
    expect([p1.pageCount, p1.items.length, p2.items.length]).toEqual([2, 20, 4]);
    expect([...p1.items, ...p2.items].map((r) => r.id)).toEqual([...early, ...late]);
    expect((await listReports(db, mod, { status: "resolved" })).items.map((r) => r.id)).toEqual([...closed].reverse().slice(0, 20));
    expect((await listReports(db, mod, { status: "open", page: 99 })).page).toBe(2); // past the end: the last page
  });

  it("closing a report moves it from Open to the matching list, and the open badge agrees", async () => {
    await add(20, "resolved");
    const [a, b] = await add(2, "open");
    await resolveReport(db, mod, { id: a, resolution: "no_action" });
    await resolveReport(db, mod, { id: b, resolution: "dismiss" });
    expect(await all("open")).toMatchObject({ total: 0, items: [] });
    expect(await countOpenReports(db)).toBe(0);
    expect((await all("resolved")).items.map((r) => r.id)).toContain(a);
    expect((await all("dismissed")).items.map((r) => r.id)).toEqual([b]);
  });

  it("joined details still come through, and members are still refused", async () => {
    await add(1, "open");
    const [r] = (await listReports(db, mod, { status: "open" })).items;
    expect(r).toMatchObject({ reporterName: "Reporter", targetAuthor: { id: author.id, name: "Author" }, targetType: "post", targetStatus: "approved", contentSnapshot: "open 0" });
    await expect(listReports(db, reporter, { status: "open" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
