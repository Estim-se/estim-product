import demo from "@/data/demo.json";
import { channelIcon, type Message as InboxMessage, type Thread } from "@/data/inbox";
import { calc, kr } from "@/lib/quote";
import { Icon } from "./icon";
import { AiSymbol } from "./ai-symbol";
import { useWorkspace } from "./workspace-provider";
import { companyInitials } from "@/lib/real-presentation";
import { formatFullSwedishDateTime } from "@/lib/format-time";
import { SentDocument } from "./sent-document";
import { MailAttachment } from "./mail-attachment";
import { SentAttachments } from "./sent-attachments";
import { SentQuotePdfButton } from "./sent-quote-pdf-button";
import { remainingPlainAttachments } from "@/lib/mail-attachments";
import { Button } from "@/components/ui/button";

// React escapes customer text; paragraph breaks match the prototype's paras().
export function Message({
  message: m,
  thread: t,
  onSplit,
}: {
  message: InboxMessage;
  thread: Thread;
  onSplit?: (() => void) | undefined;
}) {
  const workspace = useWorkspace(),
    real = workspace.mode === "real";
  const company = workspace.data?.company?.name ?? "";
  const timestamp = m.sentAt ? (
    <time dateTime={m.sentAt} title={formatFullSwedishDateTime(m.sentAt)}>
      {m.time}
    </time>
  ) : (
    m.time
  );
  if (m.from === "sys")
    return (
      <div className="sys">
        <Icon name="trygg" />
        {m.text} · {timestamp}
      </div>
    );
  const out = m.from !== "kund";
  const who =
    m.from === "ai"
      ? real
        ? `AI åt ${company}`
        : "AI åt Volt Vision"
      : m.from === "vv"
        ? real
          ? company
          : "Volt Vision"
        : t.name.split(" ")[0];
  const ch = demo.channels[m.ch as keyof typeof demo.channels];
  return (
    <div className={`msg ${out ? "out" : ""} ${m.auto ? "auto" : ""}`}>
      <div className="av">
        {m.from === "ai" ? (
          <AiSymbol />
        ) : m.from === "vv" ? (
          real ? (
            companyInitials(company)
          ) : (
            "VV"
          )
        ) : (
          t.ini
        )}
      </div>
      <div className="message-content">
        <div className="meta">
          {m.ch && <Icon name={channelIcon(m.ch)} />}
          {who} · {ch?.[0]} · {timestamp}
          {m.auto && (
            <>
              {" "}
              · <b className="automatic-label">skickat automatiskt</b>
            </>
          )}
          {onSplit && (
            <Button
              variant="prototype"
              className="msg-split"
              onClick={onSplit}
              title="Flytta det här meddelandet och allt efter det till ett nytt ärende"
            >
              Flytta till nytt ärende
            </Button>
          )}
        </div>
        <div className="bub">
          {m.text.split("\n").map((text, i) => (
            <p key={i}>{text || "\u00a0"}</p>
          ))}
          {real &&
            m.id &&
            m.attachmentFiles?.map((file) => (
              <MailAttachment key={`${file.index}-${file.name}`} messageId={m.id!} file={file} />
            ))}
          {remainingPlainAttachments(
            m.att,
            real && m.id ? m.attachmentFiles : undefined,
            m.quote,
          ).map((a, i) => (
            <div className="attach" key={i}>
              <span className="thumb">
                <Icon name={/jpg|png/.test(a) ? "foto" : "doc"} />
              </span>
              {a}
            </div>
          ))}
          {m.documents?.map((doc) => (
            <SentDocument key={doc.id} document={doc} />
          ))}
          {real && m.id && m.from === "vv" && (m.ch === "email" || m.ch === "wa") && (
            <SentAttachments threadId={t.id} messageId={m.id} sentAt={m.sentAt} />
          )}
          {m.quote && t.q && (() => {
            const quoteCalc = calc(t.q);
            const isEstimate = t.q.prisform !== "fast";
            return (
              <div className="qcard">
                <div className="row between">
                  <b>{isEstimate ? `Prisuppskattning #${t.q.nr}` : `Offert #${t.q.nr}`}</b>
                  {!real && <span className="xs muted">länk · BankID</span>}
                </div>
                <div className="xs muted mt4">{t.job}</div>
                <div className="mt8 quote-amount">
                  {kr(quoteCalc.betala)}{" "}
                  <span className="xs muted">{quoteCalc.av > 0 ? "efter ROT" : "inkl. moms"}</span>
                </div>
                {real && m.id && <SentQuotePdfButton messageId={m.id} />}
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
