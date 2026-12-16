import { createContext, useContext } from 'react';
import type { WorkspaceData } from '@/lib/real.functions';
import type { createRealStore } from '@/lib/real-store';
import type { RealMutation } from '@/lib/real.schemas';
import type { HistoryInfo } from '@/lib/thread-history-cache';

export type Workspace = { mode:'demo'|'real'; setMode:(mode:'demo'|'real')=>void; signedIn:boolean; loading:boolean; error:string; data:WorkspaceData|null; realStore:ReturnType<typeof createRealStore>; refresh:()=>Promise<WorkspaceData|undefined>; mutate:(input:RealMutation)=>Promise<unknown>; signOut:()=>Promise<void>;
  /** LAZY_INBOX: marks a conversation open so its full history is read and kept current; returns the cleanup. */
  openThreadHistory?:(threadId:string)=>()=>void;
  /** False while an open conversation's history is still being read. */
  threadHistoryLoaded?:(threadId:string)=>boolean;
  /** LAZY_INBOX: whether older messages exist that are not read yet, and where the read ones start. */
  threadHistoryInfo?:(threadId:string)=>HistoryInfo;
  /** LAZY_INBOX: reads the page before the oldest read message. */
  loadOlderMessages?:(threadId:string)=>Promise<void>;
  /**
   * Admin Support Mode: set only while a platform admin has a customer company open (support-provider.tsx). The
   * workspace is then that company's, read and saved through the support gateway; never set for a company's own people.
   */
  support?:SupportView };

export type SupportView = {
  companyId:string; companyName:string;
  /** SUPPORT_ADMIN is on for the company: company details, prices and documents can be changed. */
  changes:boolean;
  /** SUPPORT_INTEGRATIONS is on for the company: the channel help is shown. */
  channels:boolean;
  /** A refusal from the gateway that ends the visit (session, admin role, flag, company); closes the view. */
  refused:(error:unknown)=>void;
  exit:()=>Promise<void> };

// Context identity lives outside the refreshed provider component module. Updating
// the provider must not disconnect already-mounted route consumers from its value.
export const WorkspaceContext = createContext<Workspace | null>(null);
export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('WorkspaceProvider required');
  return value;
}