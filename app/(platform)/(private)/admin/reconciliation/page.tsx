import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, Notice, PageHeader } from "@/components/platform/ui";
import { adminPage } from "@/lib/auth/admin-page";
import { formatDateTime, plural } from "@/lib/platform/format";
import { reconcileAdminCreatedAccounts, type ReconcileReport } from "@/lib/services/admin-reconcile";

export const metadata: Metadata = { title: "Account reconciliation" };

export default async function ReconciliationPage() {
  const { actor, db } = await adminPage("/admin/reconciliation"); // admins only, checked here on the server
  let report: ReconcileReport | null = null;
  try {
    report = await reconcileAdminCreatedAccounts(db, actor);
  } catch (err) {
    console.error(`[reconcile] check failed: ${(err as Error | undefined)?.name ?? "Error"}`);
  }

  return (
    <>
      <PageHeader title="Account reconciliation">
        Read-only check. Lists accounts still on an admin-issued temporary password that have no “created by admin” entry in the audit log. Nothing here
        changes any account or record.
      </PageHeader>
      {report === null ? (
        <Notice tone="error">The check couldn&apos;t run just now. Nothing was changed. Try again in a moment.</Notice>
      ) : report.total === 0 ? (
        <EmptyState icon="check" title="Nothing to investigate">
          Every account still on a temporary password has its audit entry.
        </EmptyState>
      ) : (
        <>
          <Notice tone="info">
            <b>{plural(report.total, "account", "accounts")} to investigate</b>
            {report.shown < report.total ? ` (showing the oldest ${report.shown})` : ""}. Open each one and decide by hand; this page never deletes, disables
            or verifies anything.
          </Notice>
          <div className="pf-card overflow-x-auto">
            <table className="pf-table min-w-[40rem]">
              <thead>
                <tr>
                  <th scope="col">Member</th>
                  <th scope="col">Created</th>
                  <th scope="col">E-mail</th>
                  <th scope="col">Temporary password</th>
                </tr>
              </thead>
              <tbody>
                {report.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/admin/users/${a.id}`} className="pf-link">
                        {a.name}
                      </Link>
                      <p className="pf-muted text-sm">{a.id.slice(0, 8)}…{a.role !== "user" ? ` · ${a.role}` : ""}</p>
                    </td>
                    <td className="pf-muted whitespace-nowrap">{formatDateTime(a.createdAt)}</td>
                    <td>{a.emailVerified ? "Verified" : "Not verified"}</td>
                    <td>{a.temporaryPasswordExpired ? "Expired" : "Still valid"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="pf-muted text-sm">
        Limits: a member who has already changed their password can no longer be recognised as admin-created, and accounts under 10 minutes old are skipped
        while their audit entry is still being written.
      </p>
    </>
  );
}
