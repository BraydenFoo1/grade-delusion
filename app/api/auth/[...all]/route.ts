import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/auth";
import { infraSecrets, isBlockedInfraPath, isScrubbedInfraPath, scrubInfraResponse } from "@/lib/auth/infra-surface";
import { betterAuthApiKey } from "@/lib/env";
import { isPublicBeta } from "@/lib/platform/mode";

// Better Auth's HTTP API (sign-in, sign-out, verify-email, password reset…).
// Routes that we don't want exposed are disabled in lib/auth/create.ts (DISABLED_PATHS).
export const dynamic = "force-dynamic";

async function handlers() {
  return toNextJsHandler(await getAuth());
}

// Public beta: the whole auth API is off (sign-in, password reset, verification, delete-user...). Checked before
// getAuth(), so it needs no database, secrets or e-mail configuration.
const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

// Better Auth Infrastructure (dash()) routes other than the ownership check are never reachable, whatever the JWT says.
// Checked before getAuth(), so a blocked request never builds the auth instance or touches the database.
const blocked = (request: Request) => isPublicBeta() || isBlockedInfraPath(new URL(request.url).pathname);

// The allowed /dash/config route echoes plugin options, which include the API key: its response is rebuilt without it
// (and fails closed), see scrubInfraResponse.
export async function GET(request: Request) {
  if (blocked(request)) return notFound();
  const res = await (await handlers()).GET(request);
  return isScrubbedInfraPath(new URL(request.url).pathname) ? scrubInfraResponse(res, infraSecrets(betterAuthApiKey())) : res;
}

export async function POST(request: Request) {
  if (blocked(request)) return notFound();
  return (await handlers()).POST(request);
}
