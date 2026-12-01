import { AsyncLocalStorage } from "node:async_hooks";

/**
 * In-process proof that public sign-up passed its CAPTCHA check. It lives in async-local storage, not in a header or a
 * body field, so nothing a client sends can forge it: only code that calls `withSignUpProof` can open the gate that
 * createAuth({ requireSignUpProof: true }) puts on Better Auth's /sign-up/email.
 */
// Held on globalThis: Next can bundle this module separately for the server action and for the auth instance, and two
// copies would each have their own storage (the gate would never open). The key is a Symbol, so no request data can reach it.
const KEY = Symbol.for("gradeDelusion.signUpProof");
const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<true> | undefined>;
const store = (g[KEY] ??= new AsyncLocalStorage<true>());

export const withSignUpProof = <T>(fn: () => Promise<T>): Promise<T> => store.run(true, fn);
export const hasSignUpProof = (): boolean => store.getStore() === true;
