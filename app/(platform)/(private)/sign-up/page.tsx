import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import AuthCard from "@/components/platform/auth/AuthCard";
import { SignUpForm } from "@/components/platform/auth/AuthForms";
import { Notice } from "@/components/platform/ui";
import { captchaConfigured, captchaTestMode, recaptchaSiteKey } from "@/lib/env";
import { getActor } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { isPublicBeta } from "@/lib/platform/mode";
import { getSettings } from "@/lib/services/settings";

export const metadata: Metadata = { title: "Join" };

export default async function SignUpPage() {
  if (isPublicBeta()) notFound(); // public beta: registration is closed in code; render nothing, touch nothing
  if (await getActor()) redirect("/dashboard");
  const settings = await getSettings(await getDb());
  return (
    <AuthCard
      title="Join the delusion"
      intro="Post your delusions, react to everyone else's and keep a record of your most confident mistakes."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/sign-in" className="pf-link">
            Sign in
          </Link>
        </>
      }
    >
      {!settings.registrationOpen ? (
        <Notice tone="info">
          <b>Sign-ups are paused right now.</b> Check back soon. You can still read everything in the community.
        </Notice>
      ) : captchaConfigured() ? (
        <SignUpForm siteKey={recaptchaSiteKey()} captchaTestMode={captchaTestMode()} />
      ) : (
        // Fail closed: without the keys the server would refuse every sign-up anyway, so say so instead of a dead form.
        <Notice tone="info">
          <b>Sign-ups are unavailable for a moment.</b> Our robot check isn&apos;t set up, so we can&apos;t open registration yet. Please check back soon.
        </Notice>
      )}
    </AuthCard>
  );
}
