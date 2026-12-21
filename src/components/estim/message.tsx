import demo from "@/data/demo.json";
import { channelIcon, type Message as InboxMessage, type Thread } from "@/data/inbox";
import { Icon } from "./icon";
import { AiSymbol } from "./ai-symbol";
import { useWorkspace } from "./workspace-provider";
import { featurePartVisible, featureVisible } from "@/lib/feature-flag";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { messageParagraphs } from "@/lib/message-paragraphs";
import { companyInitials } from "@/lib/real-presentation";
import { formatFullSwedishDateTime } from "@/lib/format-time";
import { SentDocument } from "./sent-document";
import { MailAttachment } from "./mail-attachment";
import { SentAttachments } from "./sent-attachments";
import { SentQuoteBox } from "./sent-quote-box";
import { ProceedCard } from "./proceed-card";
import { isProceedEvent, proceedCardOn } from "@/lib/proceed-card";
import { remainingPlainAttachments } from "@/lib/mail-attachments";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

// React escapes customer text; paragraph breaks match the prototype's paras().
export function Message({
  message: m,
  thread: t,
  onSplit,
  caseMenu,
  caseTags,
  readOnly = false,
}: {
  message: InboxMessage;
  thread: Thread;
  onSplit?: (() => void) | undefined;
  /** CASES (src/components/estim/case-conversation.tsx): the message's three-dots menu, shown instead of onSplit. */
  caseMenu?: ReactNode;
  /** CASES: "Gäller: Elcentral #1002, Laddbox", the cases a customer message concerns. */
  caseTags?: string | null | undefined;
  /** IP-H: shown where no reply box is mounted (the Offerter panel): the proceed card shows no next steps there. */
  readOnly?: boolean;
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
  // PROCEED_CARD (plan item 15, per thread channel): the customer's "vill gå vidare" is a card with the next steps.
  if (real && isProceedEvent(m) && proceedCardOn(workspace, t.ch)) return <ProceedCard message={m} thread={t} time={timestamp} steps={!readOnly} />;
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
          {caseMenu}
          {/* LOOK_FIXES part move_menu (plan item 21): the link becomes one choice in a three-dots menu, as with CASES. */}
          {!caseMenu && onSplit && featurePartVisible(workspace, "LOOK_FIXES", "move_menu") && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="case-msg-menu" aria-label="Fler val för meddelandet" title="Fler val för meddelandet"><Icon name="more" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="ui-v2 v2-menu">
                <DropdownMenuItem onSelect={onSplit}>Flytta till nytt ärende</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!caseMenu && onSplit && !featurePartVisible(workspace, "LOOK_FIXES", "move_menu") && (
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
        {caseTags && <div className="xs muted case-tags">{caseTags}</div>}
        <div className="bub">
          {/* INBOX_READABLE (test mode): blank lines separate paragraphs and single line breaks stay inside one, instead
              of one paragraph per line with an empty paragraph for every blank line. */}
          {featureVisible(workspace, "INBOX_READABLE")
            ? messageParagraphs(m.text).map((lines, i) => (
                <p key={i}>{lines.map((line, j) => <span key={j}>{j > 0 && <br />}{line}</span>)}</p>
              ))
            : m.text.split("\n").map((text, i) => (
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
          {m.quote && t.q && <SentQuoteBox messageId={m.id} thread={t} real={real} />}
        </div>
      </div>
    </div>
  );
}
