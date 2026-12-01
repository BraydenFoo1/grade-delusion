// Shared by the seed script (scripts/e2e-seed.ts) and the Playwright specs.
export const E2E_PORT = 3100;
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_PASSWORD = "E2e-correct-horse-battery!";
export const E2E_OUTBOX = ".data/e2e-outbox";
export const E2E_AUTH_DIR = ".data/e2e-auth";
export const E2E_SHOTS = ".data/e2e-shots";

export const E2E_USERS = [
  { key: "admin", name: "Ada Admin", email: "admin@e2e.test", role: "admin" },
  { key: "mod", name: "Max Moderator", email: "mod@e2e.test", role: "moderator" },
  { key: "fan", name: "Fiona Fan", email: "fan@e2e.test", role: "user" },
] as const;
export type E2EUserKey = (typeof E2E_USERS)[number]["key"];

/** Extra accounts for the admin-account specs, created by scripts/e2e-seed.ts (never signed in during setup). */
export const E2E_FIXTURES = {
  /** An unverified member the manual-verification spec verifies. */
  pending: { name: "Pia Pending", email: "pending@e2e.test" },
  /** An unverified member the spec only opens, cancels and fails to verify. */
  pendingCancel: { name: "Cal Cancel", email: "cancel@e2e.test" },
  /** An unverified MODERATOR: manual verification must not be offered for staff. */
  pendingStaff: { name: "Una Unverified", email: "unverified-mod@e2e.test" },
  /** Created through the admin service, then its temporary password deadline moved into the past. */
  expiredTemp: { name: "Exa Expired", email: "expired@e2e.test", password: "Expired-temp-password-1!" },
} as const;
