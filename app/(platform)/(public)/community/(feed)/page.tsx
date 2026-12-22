import type { Metadata } from "next";
import Link from "next/link";
import PostCard from "@/components/platform/community/PostCard";
import Icon from "@/components/platform/Icon";
import FeedEmpty from "@/components/platform/community/FeedEmpty";
import { EmptyState, LinkButton, PageHeader, Pagination } from "@/components/platform/ui";
import { getActor } from "@/lib/auth/session";
import { isSuspended } from "@/lib/platform/actor";
import { isPublicBeta } from "@/lib/platform/mode";
import { legal } from "@/lib/site";
import { CATEGORIES } from "@/lib/platform/constants";
import { plural } from "@/lib/platform/format";
import { feedQuery } from "@/lib/platform/validation";
import { publicFeed } from "@/lib/services/public-read";

// User-generated pages stay out of search results by default: they show members' display names, and the
// members include 13-year-olds. To allow indexing, change `index` here and in the post and profile pages.
export const metadata: Metadata = {
  title: "Community",
  description: "Student-life delusions. Every post is approved by a human moderator.",
  robots: { index: false, follow: true },
};

type Search = { q?: string; category?: string; sort?: string; page?: string };

function href(q: { q?: string; category: string; sort: string; page?: number }) {
  const p = new URLSearchParams();
  if (q.q) p.set("q", q.q);
  if (q.category !== "all") p.set("category", q.category);
  if (q.sort !== "new") p.set("sort", q.sort);
  if (q.page && q.page > 1) p.set("page", String(q.page));
  const s = p.toString();
  return s ? `/community?${s}` : "/community";
}

export default async function CommunityPage({ searchParams }: { searchParams: Promise<Search> }) {
  const raw = await searchParams;
  // Garbage in the URL falls back to defaults instead of erroring.
  const parsed = feedQuery.safeParse(raw);
  const query = parsed.success ? parsed.data : feedQuery.parse({});
  const actor = await getActor();
  const beta = isPublicBeta();
  const result = await publicFeed(query, { viewerId: actor?.id });
  const viewer = { id: actor?.id ?? null, canParticipate: Boolean(actor && actor.emailVerified && !isSuspended(actor)) };
  const filtered = Boolean(query.q) || query.category !== "all" || query.sort !== "new";

  // Public beta with nothing published yet: an honest message instead of an empty feed with search and filters.
  if (beta && result.total === 0 && !filtered) {
    return (
      <div className="space-y-8">
        <PageHeader title="Community">A place for student delusions.</PageHeader>
        <EmptyState icon="chat" title="Community is opening soon">
          We&apos;re getting it ready. There are no accounts and no posting yet. In the meantime the memes, the delusion generator and the
          delusion test are all open.
        </EmptyState>
      </div>
    );
  }

  const railList = "no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0";

  return (
    <div className="space-y-8">
      <PageHeader title="Community" actions={beta ? undefined : <LinkButton href="/submit" variant="primary">Submit yours</LinkButton>}>
        A place for student delusions. Our team posted the first few to get things going. Every post was read and approved by a human before it appeared here.
      </PageHeader>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-6 lg:grid-cols-[13rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(0,40rem)_17rem] xl:justify-between">
        {/* Left rail: search and filters. A horizontal scroller on small screens, a sticky column on desktop. */}
        <div className="pf-rail space-y-5 lg:space-y-6">
          <form action="/community" role="search" className="relative">
            <label htmlFor="feed-q" className="sr-only">
              Search delusions and names
            </label>
            <input id="feed-q" name="q" type="search" defaultValue={query.q} placeholder="Search delusions or names" maxLength={80} className="pf-input min-w-0 !pr-11" />
            {query.category !== "all" ? <input type="hidden" name="category" value={query.category} /> : null}
            {query.sort !== "new" ? <input type="hidden" name="sort" value={query.sort} /> : null}
            <button type="submit" className="pf-btn pf-btn-ghost absolute right-1 top-1 !min-h-9 !min-w-9 !p-0">
              <Icon name="search" size={18} />
              <span className="sr-only">Search</span>
            </button>
          </form>

          <nav aria-label="Category" className={railList}>
            <Link href={href({ ...query, category: "all", page: 1 })} className="pf-rail-item pf-omr shrink-0" aria-current={query.category === "all" ? "true" : undefined}>
              <span>All</span>
            </Link>
            {CATEGORIES.map((c) => (
              <Link key={c.key} href={href({ ...query, category: c.key, page: 1 })} className="pf-rail-item pf-omr shrink-0" aria-current={query.category === c.key ? "true" : undefined}>
                <span>{c.label}</span>
              </Link>
            ))}
          </nav>
          <nav aria-label="Sort" className={`${railList} lg:border-t lg:border-(--pf-line-soft) lg:pt-5`}>
            <Link href={href({ ...query, sort: "new", page: 1 })} className="pf-rail-item shrink-0" aria-current={query.sort === "new" ? "true" : undefined}>
              <span>Newest</span>
              {query.sort === "new" ? <Icon name="check" size={16} /> : null}
            </Link>
            <Link href={href({ ...query, sort: "top", page: 1 })} className="pf-rail-item shrink-0" aria-current={query.sort === "top" ? "true" : undefined}>
              <span>Most reacted</span>
              {query.sort === "top" ? <Icon name="check" size={16} /> : null}
            </Link>
          </nav>
        </div>

        {/* Feed: one reading column. Posts are a divided list, not a stack of boxes. */}
        <div className="min-w-0 space-y-4">
          <p className="pf-muted text-sm" aria-live="polite">
            {filtered ? `${plural(result.total, "match", "matches")}` : plural(result.total, "delusion")}
            {query.q ? ` for “${query.q}”` : ""}
            {filtered ? (
              <>
                {" · "}
                <Link href="/community" className="pf-link">
                  Clear filters
                </Link>
              </>
            ) : null}
          </p>

          {result.items.length === 0 ? (
            filtered ? (
              <FeedEmpty title="Nothing matches that" action={<LinkButton href="/community">Show everything</LinkButton>}>
                Try fewer words, or a different category. Searches look at the delusion text and the author&apos;s name.
              </FeedEmpty>
            ) : (
              <FeedEmpty title="No delusions yet" action={beta ? undefined : <LinkButton href="/submit" variant="primary">Be the first</LinkButton>}>
                The feed fills up as moderators approve submissions. Yours could be the first one here.
              </FeedEmpty>
            )
          ) : (
            <ul className="divide-y divide-(--pf-line-soft) border-y border-(--pf-line-soft)">
              {result.items.map((post) => (
                <li key={post.id}>
                  <PostCard post={post} viewer={viewer} />
                </li>
              ))}
            </ul>
          )}

          <Pagination page={result.page} pageCount={result.pageCount} hrefFor={(page) => href({ ...query, page })} />
        </div>

        {/* Right rail: how the community works. Facts only, taken from the existing Terms and Privacy copy. */}
        <aside aria-labelledby="how-title" className="pf-rail text-[0.9375rem] lg:col-start-2 xl:col-start-3">
          <div className="pf-howto space-y-4">
            <span aria-hidden className="pf-stamp">
              Approved
            </span>
            <h2 id="how-title" className="text-base font-bold">
              How posts get here
            </h2>
            <ul className="space-y-3">
              <li className="flex gap-3">
                <span aria-hidden className="pf-bullet">
                  <Icon name="check" size={14} />
                </span>
                <span>A human moderator reads every post before anyone else sees it.</span>
              </li>
              <li className="flex gap-3">
                <span aria-hidden className="pf-bullet">
                  <Icon name="pencil" size={13} />
                </span>
                <span>Posts are text only, up to 500 characters. They show your display name, never your e-mail.</span>
              </li>
              <li className="flex gap-3">
                <span aria-hidden className="pf-bullet">
                  <Icon name="chat" size={13} />
                </span>
                <span>Comments appear straight away, without review. Report any that break the rules.</span>
              </li>
            </ul>
            <p className="border-t border-(--pf-line-soft) pt-3">
              <Link href={`${legal.terms}#community`} className="pf-link">
                Read the community rules
              </Link>
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
