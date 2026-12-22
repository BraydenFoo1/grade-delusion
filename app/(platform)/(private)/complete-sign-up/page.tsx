import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import AuthCard from "@/components/platform/auth/AuthCard";
import { CompleteSignUp } from "@/components/platform/auth/AuthForms";
import { Notice } from "@/components/platform/ui";
import { getDb } from "@/lib/db/client";
import { isPublicBeta } from "@/lib/platform/mode";
import { LINK_UNUSABLE, peekCompletionLink } from "@/lib/services/signup";

// The link carries a secret: never send it on as a Referer, and never let a search engine keep the page.
export const metadata: Metadata = { title: "Finish creating your account", referrer: "no-referrer", robots: { index: false, follow: false } };

/**
 * Opened from the e-mailed link. Rendering this page is a pure READ (it never consumes the link, never verifies the address
 * and never signs anyone in), so an e-mail scanner or link preview that fetches it changes nothing. The account is
 * created, or the registration cancelled, only when the visitor submits a choice (completeSignUpAction, rejectSignUpAction).
 */
export default async function CompleteSignUpPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  if (isPublicBeta()) notFound();
  const { token: raw } = await searchParams;
  const token = typeof raw === "string" ? raw : undefined;
  const link = token ? await peekCompletionLink(await getDb(), token) : null;
  if (link && token) return <CompleteSignUp token={token} name={link.name} />;
  return (
    <AuthCard title="This link can't be used">
      <div className="space-y-4">
        <Notice tone="error">{LINK_UNUSABLE}</Notice>
        <Link href="/sign-up" className="pf-btn pf-btn-primary">
          Sign up again
        </Link>
      </div>
    </AuthCard>
  );
}
