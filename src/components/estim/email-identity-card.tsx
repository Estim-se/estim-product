import { useEffect, useMemo, useState } from "react";
import type { Thread } from "@/data/inbox";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "./confirm-dialog";
import { Icon } from "./icon";
import { useEstim } from "./store-provider";
import { useWorkspace } from "./workspace-provider";
import { personWroteDraft } from "@/lib/merge-redraft";
import { featurePartVisible } from "@/lib/feature-flag";

const HEADINGS = {
  form: "Godkänn avsändare (formulärmejl)",
  unverified: "Overifierad avsändare",
  no_reply: "Avsändare saknar e-post",
} as const;

const DESCRIPTIONS = {
  form: "Uppgifterna kommer från ett formulärmejl. Kontrollera dem innan du kopplar till en kund eller svarar.",
  unverified:
    "Avsändaren kunde inte verifieras. Kontrollera att mejlet är äkta innan du godkänner uppgifterna.",
  no_reply:
    "Mejlet kom från en no-reply-adress utan kundmejl. Fyll i eller kontrollera kunduppgifterna nedan.",
} as const;

/**
 * Renders only for real-mode threads that have a quarantined `pendingSender`
 * suggestion ("Godkänn avsändare") or a `suggestedMergeThreadId` 1-click merge hint ("Slå ihop tråd").
 * Ordinary threads render nothing here so existing inbox layout stays unchanged.
 */
export function EmailIdentityCard({ thread: t }: { thread: Thread }) {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const { mode, data } = workspace;
  const hintOff = featurePartVisible(workspace, 'LOOK_FIXES', 'merge_hint_off');
  const pending = t.pendingSender ?? null;
  const [name, setName] = useState(pending?.name ?? "");
  const [email, setEmail] = useState(pending?.email ?? "");
  const [phone, setPhone] = useState(pending?.phone ?? "");
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [busyAction, setBusyAction] = useState<"approve" | "merge" | null>(null);

  useEffect(() => {
    setName(pending?.name ?? "");
    setEmail(pending?.email ?? "");
    setPhone(pending?.phone ?? "");
    setBusyAction(null);
  }, [t.id, pending?.name, pending?.email, pending?.phone]);

  const matchingCustomer = useMemo(() => {
    if (!pending || !data?.customers?.length) return null;
    const targetEmail = email.trim().toLowerCase();
    if (!targetEmail) return null;
    return (
      data.customers.find(
        (c) => c.id !== t.customerId && (c.email ?? "").trim().toLowerCase() === targetEmail,
      ) ?? null
    );
  }, [pending, data?.customers, email, t.customerId]);

  const mergeTarget = useMemo(() => {
    // LOOK_FIXES part merge_hint_off: the hint is gone (one conversation holds several cases); manual merge stays.
    if (hintOff || !t.suggestedMergeThreadId || t.suggestedMergeThreadId === t.id) return null;
    return state.threads.find((x) => x.id === t.suggestedMergeThreadId) ?? null;
  }, [hintOff, t.suggestedMergeThreadId, t.id, state.threads]);

  const runBusy = (kind: "approve" | "merge", result: unknown) => {
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      setBusyAction(kind);
      void (result as Promise<unknown>).finally(() => setBusyAction(null));
    }
  };

  if (mode !== "real" || (!pending && !mergeTarget)) return null;

  return (
    <>
      {pending && (
        <div
          className="card"
          style={{
            borderColor: "var(--prototype-tone-23)",
            background: "var(--thread-tone-6)",
          }}
        >
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <span style={{ color: "var(--thread-tone-24)", display: "inline-flex" }}>
              <Icon name="warn" />
            </span>
            <h3>{HEADINGS[pending.source]}</h3>
          </div>
          <p className="small muted mt8">{DESCRIPTIONS[pending.source]}</p>
          <div className="mt8" style={{ display: "grid", gap: 8 }}>
            <input
              className="input"
              style={{ background: "var(--card)" }}
              aria-label="Föreslaget namn"
              placeholder="Namn"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="input"
              style={{ background: "var(--card)" }}
              aria-label="Föreslagen e-post"
              type="email"
              placeholder="E-post"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <input
              className="input"
              style={{ background: "var(--card)" }}
              aria-label="Föreslaget telefonnummer"
              placeholder="Telefon"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div className="row wrap mt12" style={{ gap: 8 }}>
            <Button
              variant="prototype"
              className="btn btn-primary btn-xs"
              disabled={busyAction !== null}
              onClick={() =>
                runBusy("approve", actions.approveEmailSender(t.id, { name, email, phone }))
              }
            >
              {busyAction === "approve" ? "Godkänner…" : "Godkänn avsändare"}
            </Button>
            {matchingCustomer && (
              <Button
                variant="prototype"
                className="btn btn-ghost btn-xs"
                disabled={busyAction !== null}
                onClick={() =>
                  runBusy(
                    "approve",
                    actions.approveEmailSender(t.id, {
                      name,
                      email,
                      phone,
                      useCustomerId: matchingCustomer.id,
                    }),
                  )
                }
              >
                Koppla till {matchingCustomer.name}
              </Button>
            )}
          </div>
        </div>
      )}

      {mergeTarget && (
        <div
          className="card"
          style={{
            borderColor: "var(--prototype-tone-23)",
            background: "var(--thread-tone-6)",
          }}
        >
          <h3>Möjlig fortsättning</h3>
          <p className="small muted mt8">
            Samma avsändare har redan en öppen tråd: <b>{mergeTarget.job}</b>
          </p>
          <div className="mt12">
            <Button
              variant="prototype"
              className="btn btn-ghost btn-xs"
              disabled={busyAction !== null}
              onClick={() => setConfirmMerge(true)}
            >
              {busyAction === "merge" ? "Slår ihop…" : "Slå ihop med befintlig tråd"}
            </Button>
          </div>
          <ConfirmDialog
            open={confirmMerge}
            onOpenChange={setConfirmMerge}
            title={`Slå ihop med "${mergeTarget.job}"?`}
            description={`Meddelandena i den här tråden flyttas till den befintliga tråden och den här tråden tas bort.${personWroteDraft(state.drafts[t.id]) ? " Ditt redigerade utkast i den här tråden tas också bort." : ""}`}
            confirmLabel="Slå ihop"
            onConfirm={() => {
              setConfirmMerge(false);
              runBusy("merge", actions.mergeEmailThread(t.id, mergeTarget.id));
            }}
          />
        </div>
      )}
    </>
  );
}
