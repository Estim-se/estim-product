// Information mails (company deactivated, member removed, deletion warnings) in estim's card layout: logo, optional
// status pill, heading, paragraphs and an optional row panel, with no button and no link. Pure; the layout escapes.
import { cardMailHtml, type CardMail } from './email-card';

export interface NoticeContent {
  preheader: string;
  heading: string;
  /** Plain text; **x** marks bold. */
  paragraphs: string[];
  footer: string;
  pill?: { text: string; tone: 'green' | 'amber' | 'red' };
  rows?: [string, string][];
}

export function noticeCard(content: NoticeContent, appUrl: string): CardMail {
  return {
    preheader: content.preheader,
    ...(content.pill ? { pill: content.pill } : {}),
    heading: content.heading,
    intro: content.paragraphs,
    sections: content.rows?.length ? [{ kind: 'rows', rows: content.rows }] : [],
    footer: [content.footer, 'estim · estim.se'],
    appUrl,
  };
}

export const noticeCardHtml = (content: NoticeContent, appUrl: string) => cardMailHtml(noticeCard(content, appUrl));
