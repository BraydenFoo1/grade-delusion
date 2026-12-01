// Who is acting, and what they may do. Pure functions: no I/O, so they are trivial to unit test.
// Every server action and service funnels through these; the UI only uses them to hide buttons.

import { AppError } from "./errors";
import { type Role, toRole } from "./constants";

export type Actor = {
  id: string;
  name: string;
  role: Role;
  emailVerified: boolean;
  banned: boolean;
  banExpires: Date | null;
  /** Admin-created account still on its temporary password. */
  mustChangePassword?: boolean;
  temporaryPasswordExpiresAt?: Date | null;
  /**
   * The person has not themselves confirmed they are 13+ and accepted the Terms and Privacy Policy (admin-created
   * accounts start this way). Set from the stored timestamps by actorFromSessionUser; hand-built actors (tests) leave it unset.
   */
  consentPending?: boolean;
};

/** The Actor for a Better Auth `session.user` (role, ban and verification fields as stored). Unknown roles become "user". */
export function actorFromSessionUser(u: {
  id: string;
  name: string;
  role?: string | null;
  emailVerified?: boolean | null;
  banned?: boolean | null;
  banExpires?: Date | string | null;
  mustChangePassword?: boolean | null;
  temporaryPasswordExpiresAt?: Date | string | null;
  ageConfirmedAt?: Date | string | null;
  termsAcceptedAt?: Date | string | null;
}): Actor {
  return {
    id: u.id,
    name: u.name,
    role: toRole(u.role),
    emailVerified: Boolean(u.emailVerified),
    banned: Boolean(u.banned),
    banExpires: u.banExpires ? new Date(u.banExpires) : null,
    mustChangePassword: Boolean(u.mustChangePassword),
    temporaryPasswordExpiresAt: u.temporaryPasswordExpiresAt ? new Date(u.temporaryPasswordExpiresAt) : null,
    // Fails closed: a missing field counts as not confirmed.
    consentPending: !u.ageConfirmedAt || !u.termsAcceptedAt,
  };
}

export const isStaff = (role: Role) => role === "moderator" || role === "admin";
export const isAdmin = (role: Role) => role === "admin";

/** Better Auth leaves `banned = true` after a timed suspension ends, so expiry must be checked here. */
export function isSuspended(actor: Pick<Actor, "banned" | "banExpires">, now = new Date()): boolean {
  if (!actor.banned) return false;
  return !actor.banExpires || actor.banExpires.getTime() > now.getTime();
}

/** Signed in, verified and not suspended: the baseline for writing anything. */
export function assertCanParticipate(actor: Actor, now = new Date()): void {
  if (isSuspended(actor, now)) {
    throw new AppError("SUSPENDED", "Your account is suspended, so you can't do that right now.");
  }
  if (!actor.emailVerified) {
    throw new AppError("UNVERIFIED", "Verify your e-mail address first.");
  }
  assertPasswordCurrent(actor, now);
  assertConsentGiven(actor);
}

/** True when an admin-issued temporary password is past its deadline. */
export function isTemporaryPasswordExpired(actor: Pick<Actor, "mustChangePassword" | "temporaryPasswordExpiresAt">, now = new Date()): boolean {
  return Boolean(actor.mustChangePassword && actor.temporaryPasswordExpiresAt && actor.temporaryPasswordExpiresAt.getTime() <= now.getTime());
}

/**
 * Still on an admin-issued temporary password? Then nothing else may be done until it is replaced (Settings has the
 * form). Applied to EVERY server-action level by actorOrThrow, not just the ones that publish.
 */
export function assertPasswordCurrent(actor: Pick<Actor, "mustChangePassword" | "temporaryPasswordExpiresAt">, now = new Date()): void {
  if (isTemporaryPasswordExpired(actor, now)) {
    throw new AppError("UNAUTHENTICATED", "Your temporary password has expired. Use “Forgot password” to choose a new one.");
  }
  if (actor.mustChangePassword) {
    throw new AppError("FORBIDDEN", "Change your temporary password in Settings before you continue.");
  }
}

/** The person must have confirmed their own age and accepted the Terms before doing anything else (see confirmConsent). */
export function assertConsentGiven(actor: Pick<Actor, "consentPending">): void {
  if (actor.consentPending) {
    throw new AppError("FORBIDDEN", "Confirm your age and accept the Terms and Privacy Policy in Settings before you continue.");
  }
}

export type ActionLevel = "user" | "participant" | "staff" | "admin" | "setup";

/**
 * The one rule every server action goes through (actorOrThrow). Order matters:
 *  1. a temporary password must have been replaced and not expired, at EVERY level, so whoever chose that password
 *     (the admin) can't act, or give consent, in someone else's name;
 *  2. the person's own consent must be on record, at every level except "setup", which exists only so they can give it;
 *  3. then the level's own requirements.
 */
export function assertActorForLevel(actor: Actor, level: ActionLevel, now = new Date()): void {
  assertPasswordCurrent(actor, now);
  if (level !== "setup") assertConsentGiven(actor);
  if (level === "participant") assertCanParticipate(actor, now);
  if (level === "staff") assertStaff(actor, now);
  if (level === "admin") assertAdmin(actor, now);
}

export function assertStaff(actor: Actor, now = new Date()): void {
  if (!isStaff(actor.role) || isSuspended(actor, now) || !actor.emailVerified) {
    throw new AppError("FORBIDDEN", "You don't have permission to do that.");
  }
}

export function assertAdmin(actor: Actor, now = new Date()): void {
  if (!isAdmin(actor.role) || isSuspended(actor, now) || !actor.emailVerified) {
    throw new AppError("FORBIDDEN", "Only admins can do that.");
  }
}

/**
 * May `actor` suspend, ban or restore `target`?
 * Moderators: regular users only. Admins: users and moderators. Nobody: themselves or an admin.
 */
export function canActOnUser(actor: Pick<Actor, "id" | "role">, target: { id: string; role: Role }): boolean {
  if (actor.id === target.id) return false;
  if (actor.role === "moderator") return target.role === "user";
  if (actor.role === "admin") return target.role !== "admin";
  return false;
}

/** Only admins change roles, never their own, and never to or from anything outside the known roles. */
export function canChangeRole(actor: Pick<Actor, "id" | "role">, target: { id: string; role: Role }, next: Role): boolean {
  if (actor.role !== "admin") return false;
  if (actor.id === target.id) return false;
  return target.role !== next;
}
