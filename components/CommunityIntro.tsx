import { legal } from "@/lib/site";

// Facts about how the community works, matching the community page and Terms. No posts, names or counts here.
export default function CommunityIntro() {
  return (
    <section id="community" aria-labelledby="community-title" className="bg-ink py-16 text-paper sm:py-24">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 lg:grid-cols-12 lg:items-end">
        <h2 id="community-title" className="section-title lg:col-span-7">
          A human reads <span className="text-sun">every post</span> first.
        </h2>
        <div className="lg:col-span-5">
          <p className="text-lg leading-relaxed">
            The community is where students post their own delusions. A moderator approves each one before anyone else
            sees it. Text only, up to 500 characters, and your e-mail is never shown.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-4">
            <a href="/community" className="brutal-btn bg-sun text-ink [--btn-shadow:var(--paper)]">
              Visit the community <span aria-hidden>→</span>
            </a>
            <a href={`${legal.terms}#community`} className="font-bold underline underline-offset-4 hover:text-sun">
              Read the rules
            </a>
          </div>
          <p className="mt-5 font-hand text-2xl text-paper/85">your group chat does not count as peer review.</p>
        </div>
      </div>
    </section>
  );
}
