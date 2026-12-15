import demo from "@/data/demo.json";
import { channelIcon, type Thread } from "@/data/inbox";
import { calc, calcAdd, kr } from "@/lib/quote";
import { formatFullSwedishDateTime } from "@/lib/format-time";
import { Button } from "@/components/ui/button";
import { Icon } from "./icon";
import { useEstim } from "./store-provider";
import { useWorkspace } from "./workspace-provider";
import { CustomerMerge } from "./customer-merge";
import { EmailIdentityCard } from "./email-identity-card";
import { BORROWED_PREFIX, borrowedDate, borrowedSource, casesOnFor, CASE_TEXT } from "@/lib/case-conversations";

export function qStatus(t: Thread) {
  if (t.status === "vunnen") return ["Godkänd", "chip-sage"];
  if (!t.msgs.some((m) => m.quote)) return ["Utkast", "chip-lime"];
  if (t.status === "oppnad") return ["Öppnad, ej svar", "chip-pink"];
  if (t.opened) return ["Öppnad", "chip-sage"];
  return ["Skickad", "chip-line"];
}
// Customer-level details only; safe to show when no single conversation is open.
export function CustomerCard({ thread: t }: { thread: Thread }) {
  const real = useWorkspace().mode === "real";
  return (
    <div className="card">
      <h3>Kund</h3>
      <div className="kv">
        <div>
          <span>Telefon</span>
          <span>{t.phone}</span>
        </div>
        <div>
          <span>E-post</span>
          <span>{t.email}</span>
        </div>
        <div>
          <span>Adress</span>
          <span>{t.addr}</span>
        </div>
        <div>
          <span>Kanaler</span>
          <span className="row wrap customer-channels">
            {t.chs.map((ch) => (
              <span className="chip chip-line" key={ch}>
                <Icon name={channelIcon(ch)} />
                {demo.channels[ch as keyof typeof demo.channels]?.[0]}
              </span>
            ))}
          </span>
        </div>
      </div>
      {real && t.customerId && <CustomerMerge customerId={t.customerId} />}
    </div>
  );
}
export function ContextPanel({ thread: t }: { thread: Thread }) {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const real = workspace.mode === "real";
  // CASES (src/lib/case-conversations.ts): facts taken from the customer's earlier cases are shown apart, read-only,
  // under "Från tidigare ärenden"; with the flag off for the channel there are none and the facts are today's.
  // threads.interpretation.borrowed_facts, read with the case data (src/lib/case-conversations.ts); the info lines step 3
  // writes for the same facts are left out of "Uppgifter" while the section shows.
  const borrowed = real && casesOnFor(workspace, t.ch) ? (t.case?.conversation?.borrowed ?? []) : [];
  const facts = borrowed.length ? t.facts.filter((f) => !(f[1] ?? "").startsWith(BORROWED_PREFIX)) : t.facts;
  const c = t.q ? calc(t.q) : null,
    a = t.q?.lines.some((l) => l.opt) ? calcAdd(t.q) : null;
  const status = qStatus(t);
  return (
    <div className="ctx">
      <EmailIdentityCard thread={t} />
      {t.asks.length > 0 && (
        <div className="card">
          <div className="row context-heading">
            <span className="chi sm lime-icon">
              <Icon name="spark" />
            </span>
            <h3>Kundens frågor</h3>
          </div>
          <div className="asks">
            {t.asks.map((x, i) => (
              <div className={`ask ${x[1] ? "" : "no"}`} key={i}>
                <i>{Boolean(x[1]) && <Icon name="check" />}</i>
                <span>
                  {x[0]}
                  {!x[1] && <span className="muted"> · efter platsbesök</span>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {(!real || facts.length > 0) && (
        <div className="card">
          <h3>{real ? "Uppgifter" : "AI har koll på"}</h3>
          <div className="facts">
            {facts.map((f, i) => (
              <div className={`fact ${f[0] === "warn" ? "warn" : ""}`} key={i}>
                <Icon name={f[0] ?? ""} />
                <span>{f[1]}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {borrowed.length > 0 && (
        <section className="card case-from-earlier" aria-label={CASE_TEXT.borrowedTitle}>
          <h3>{CASE_TEXT.borrowedTitle}</h3>
          <ul className="facts">
            {borrowed.map((f) => {
              const from = [borrowedSource(f, state.threads), borrowedDate(f)].filter(Boolean).join(", ");
              return (
                <li className="fact" key={f.id}>
                  <span>
                    {f.text}
                    {from && <span className="xs muted"> {from}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {c && t.q && (
        <div className="card mini-q">
          <div className="row between">
            <h3>Offert #{t.q.nr}</h3>
            <span className={`chip ${status[1]}`}>{status[0]}</span>
          </div>
          <div className="mt8">
            <div className="r">
              <span>Totalt inkl. moms</span>
              <span>{kr(c.inkl)}</span>
            </div>
            <div className="r av">
              <span>ROT-avdrag</span>
              <span>−{kr(c.av)}</span>
            </div>
            <div className="r tot">
              <span>Kunden betalar</span>
              <span>{kr(c.betala)}</span>
            </div>
          </div>
          {a && (
            <div className="flag ok">
              <Icon name="plus" />
              <span>
                Tillval: {a.name?.replace("Tillval: ", "").replace(", material", "")} · +
                {kr(a.betala)} efter ROT{t.q.addOn ? " · valt" : ""}
              </span>
            </div>
          )}
          <div className="row mt12 quote-actions">
            <Button
              variant="prototype"
              className="btn btn-ghost btn-xs"
              onClick={() => actions.openDrawer(t.id)}
            >
              <Icon name="edit" />
              Redigera
            </Button>
            {!real && (
              <Button
                variant="prototype"
                className="btn btn-ghost btn-xs"
                onClick={() => actions.openCustomer(t.id, t.status === "svar")}
              >
                <Icon name="eye" />
                Se som kund
              </Button>
            )}
          </div>
        </div>
      )}
      <CustomerCard thread={t} />
      <div className="card">
        <h3>Händelser</h3>
        <div className="tline">
          {t.events.map((e, i) => (
            <div className="tli done" key={i}>
              <i />
              {e[2] ? (
                <time className="t" dateTime={e[2]} title={formatFullSwedishDateTime(e[2])}>
                  {e[0]}
                </time>
              ) : (
                <span className="t">{e[0]}</span>
              )}
              <span>{e[1]}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
