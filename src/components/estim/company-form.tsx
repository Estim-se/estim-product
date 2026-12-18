import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { getEmailConnection } from '@/lib/email-client';
import { connectedMailboxAddress } from '@/lib/connected-mailbox';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Btn } from './v2/controls';
import { electricianMoments } from '@/data/electrician-moments';
import { useWorkspace } from './workspace-provider';
import { settings } from '@/data/prototype-pages';
// Only settings[3] (WhatsApp documents) and settings[7] (email documents) are read by the server
// (_shared/document-policy.ts) and shown, under their channel. The others stay stored untouched.
const MOMENT_PAGE = 25;
import { CompanyAutoReply } from './company-auto-reply';
import { useServerFn } from '@tanstack/react-start';
import { getChannelAutoReply } from '@/lib/channel-autoreply.functions';
import { ChannelAutoReplyRows } from './channel-autoreply-settings';
import { settingFor, type AutoReplyChannel } from '@/lib/channel-autoreply';
import { useChannelAutoReplySettings } from './use-channel-autoreply-settings';
import { useQuoteProfileSettings } from './use-quote-profile-settings';
import { useAutoReplyPriceSettings } from './use-autoreply-price-settings';
import { LightPriceRow } from './autoreply-price-row';
import type { PriceKind } from '@/lib/autoreply-price';
import { parseMutation } from '@/lib/real.schemas';
import { isOwnerRole, OWNER_ONLY_TEXT, ownerRuleMessage } from '@/lib/owner-ai-settings';
import { assertBoundedInput } from '@/lib/input-limits';
import { CompanyLogo } from './company-logo';
import { InfoNote } from './info-note';
import { FORM_SECTIONS, type SettingsSection } from './settings-sections';
import { hasUnsavedChanges, matchMoments, SAVED_MESSAGE, saveBarState, saveBarVisible } from '@/lib/settings-v2';


export function CompanyForm({onboarding=false,v2=false,activeSection,onSectionChange,saveTarget}:{onboarding?:boolean;v2?:boolean;saveTarget?:HTMLElement|null;activeSection?:SettingsSection;onSectionChange?:(section:SettingsSection)=>void}){
 const formId = useId();
 const workspace=useWorkspace();const mailbox=useQuery({queryKey:['email-connection'],queryFn:()=>getEmailConnection(),enabled:workspace.mode==='real',retry:false,staleTime:30_000});const company=workspace.data?.company;
 const [values,setValues]=useState({name:company?.name??'',signature:company?.signature??'',reply_to_email:company?.reply_to_email??'',hourly_rate_ex_vat:company?.hourly_rate_ex_vat??650,travel_fee:company?.travel_fee??450,settings:Array.isArray(company?.settings)?company.settings.map(Boolean):[true,true,false,true,true,true,true]});
 const readChannelAuto=useServerFn(getChannelAutoReply);const channelAuto=useQuery({queryKey:['channel-autoreply',company?.id],queryFn:()=>readChannelAuto(),enabled:workspace.mode==='real'&&Boolean(company?.id),retry:false,staleTime:30_000});
 const isOwner=isOwnerRole(workspace.data?.role);
 // The document switches are an owner's choice in a real company; demo mode is unchanged. Others see the stored value.
 const docLocked=workspace.mode==='real'&&!isOwner;
 const storedSettings:unknown[]=Array.isArray(company?.settings)?company.settings:[];
 const channelDraft=useChannelAutoReplySettings(channelAuto.data,company?.id,isOwner,async()=>{await channelAuto.refetch();});
 const quoteProfile=useQuoteProfileSettings(company?.id,workspace.mode==='real'&&!onboarding,isOwner);
 const moduleChannel=(c:AutoReplyChannel)=>channelAuto.data?.enabled===true&&channelAuto.data.channels.includes(c);
 // "AI får bifoga dokument ur biblioteket" per channel: WhatsApp is settings[3]; email is settings[7], which follows [3] until chosen.
 const docIndex=(c:AutoReplyChannel)=>c==='whatsapp'?3:7;
 const docSource=docLocked?storedSettings.map(Boolean):values.settings;
 const docOn=(c:AutoReplyChannel)=>c==='whatsapp'?docSource[3]??false:docSource[7]??docSource[3]??false;
 const setDoc=(c:AutoReplyChannel,on:boolean)=>docLocked?undefined:setValues(v=>{const next=[...v.settings];while(next.length<=docIndex(c))next.push(next[3]??false);next[docIndex(c)]=on;return {...v,settings:next};});
 const docLabel=settings[3]?.label??'AI får bifoga dokument ur biblioteket';
 const docToggle=(c:AutoReplyChannel)=><label className={`kop ${docLocked?'':'cursor-pointer'}`}><span className="grow"><b>{docLabel}</b>{docLocked&&<span>{OWNER_ONLY_TEXT}</span>}</span><span className="relative"><input className="peer sr-only" type="checkbox" aria-label={`${docLabel} (${c==='whatsapp'?'WhatsApp':'Mejl'})`} checked={docOn(c)} disabled={docLocked} title={docLocked?OWNER_ONLY_TEXT:undefined} onChange={e=>setDoc(c,e.target.checked)}/><span aria-hidden="true" className={`toggle block peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring ${docOn(c)?'on':''} ${docLocked?'opacity-50':''}`}/></span></label>;
 const [name,setName]=useState(workspace.data?.profile?.display_name??'');
 const [moments,setMoments]=useState<(typeof electricianMoments[number]&{id?:string})[]>(onboarding?structuredClone(electricianMoments):(workspace.data?.moments??[]));
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 // Light prices (flag AUTOREPLY_LIGHT_PRICES): shown only where the channel replies automatically; saved with the form.
 const lightPrices=useAutoReplyPriceSettings(company?.id,workspace.mode==='real'&&!onboarding,isOwner);
 const autoReplyOn=(c:AutoReplyChannel)=>moduleChannel(c)?settingFor(channelDraft.settings,c).mode!=='off':c==='whatsapp'&&Boolean(company?.whatsapp_auto_reply);
 const priceRow=(c:AutoReplyChannel)=>lightPrices.enabled&&autoReplyOn(c)?<LightPriceRow channel={c} checked={lightPrices.values[c]} disabled={busy||!isOwner} onToggle={()=>lightPrices.toggle(c)} {...(lightPrices.kinds?{kind:lightPrices.kinds[c],onKind:(key:keyof PriceKind)=>lightPrices.toggleKind(c,key)}:{})}/>:null;
 const [showAll,setShowAll]=useState(false);
 const [query,setQuery]=useState(''),[openMoment,setOpenMoment]=useState<number|null>(null);
 // Switched-off items as saved sit under their own collapsed row; an item unticked now stays where it is until saved (the form remounts then).
 const [offIds]=useState(()=>new Set(onboarding?[]:moments.filter(m=>m.id&&!m.active).map(m=>m.id!)));
 const isOff=(m:{id?:string})=>Boolean(m.id&&offIds.has(m.id));
 const [showOff,setShowOff]=useState(false);
 const momentKey=(m:typeof moments[number])=>JSON.stringify({name:m.name,unit:m.unit,hours_per_unit:m.hours_per_unit,material_per_unit_ex_vat:m.material_per_unit_ex_vat,role:m.role,rot_eligible:m.rot_eligible,active:m.active});
 const snapshotRef=useRef({name,values:JSON.stringify(values),moments:new Map(moments.filter(m=>m.id).map(m=>[m.id!,momentKey(m)]))});
 async function save(e:FormEvent){e.preventDefault();setBusy(true);setMessage('');try{
  assertBoundedInput({values,name,moments});
  parseMutation({kind:'profile',display_name:name});
  if(onboarding){
   parseMutation({kind:'onboard',company:values,moments});
   await workspace.mutate({kind:'profile',display_name:name});
   await workspace.mutate({kind:'onboard',company:values,moments});
  }else{
   parseMutation({kind:'company',company:values});
   const changedMoments=moments.filter(m=>!m.id||snapshotRef.current.moments.get(m.id)!==momentKey(m));
   for(const moment of changedMoments)parseMutation({kind:'moment',moment});
   await channelDraft.save();
   await lightPrices.save();
   await quoteProfile.save();
   await Promise.all([
    workspace.mutate({kind:'profile',display_name:name}),
    workspace.mutate({kind:'company',company:values}),
    ...changedMoments.map(moment=>workspace.mutate({kind:'moment',moment})),
   ]);
   snapshotRef.current={name,values:JSON.stringify(values),moments:new Map(moments.filter(m=>m.id).map(m=>[m.id!,momentKey(m)]))};
  }
  await workspace.refresh();setMessage(SAVED_MESSAGE);
 }catch(cause){setMessage(ownerRuleMessage(cause)??'Kunde inte spara. Kontrollera uppgifterna och försök igen.');}finally{setBusy(false);}}
 function changeMoment(index:number,key:string,value:string|boolean){setMoments(all=>all.map((m,i)=>i===index?{...m,[key]:typeof value==='boolean'?value:['hours_per_unit','material_per_unit_ex_vat'].includes(key)?Number(value):value}:m));}
 // Keep the same form submission and field state; only group real settings into prototype cards.
 const infoField=(id:string,label:string,info:string,control:ReactNode)=><div className="field"><div className="flex items-center gap-2"><label htmlFor={`${formId}-${id}`}>{label}</label><InfoNote align="start" label={`Mer om ${label.toLowerCase()}`}><p>{info}</p></InfoNote></div>{control}</div>;
 const identityFields=<>
  {infoField('company-name','Företagsnamn','Företagets namn. Visas på offerter, i anbudsexporter, i inbjudningar och i estim.',<input id={`${formId}-company-name`} aria-label="Företagsnamn" className="input" required value={values.name} onChange={e=>setValues({...values,name:e.target.value})}/>)}
  {infoField('display-name','Visningsnamn','Ditt eget namn i estim. Visas i teamet, i menyn och när du bjuder in kollegor.',<input id={`${formId}-display-name`} aria-label="Visningsnamn" className="input" required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/>)}
  {infoField('signature','Signatur','Avslutar AI:ns första svar till kunden i mejl och WhatsApp. Lämnas fältet tomt används företagsnamnet.',<textarea id={`${formId}-signature`} aria-label="Signatur" className="input" value={values.signature} onChange={e=>setValues({...values,signature:e.target.value})}/>)}
 </>;
 const quoteEmailField=infoField('reply-to','E-post på offerter','Visas på offerter. Lämnas fältet tomt används den kopplade brevlådan. Mejl skickas alltid från brevlådan under Kanaler.',<input id={`${formId}-reply-to`} aria-label="E-post på offerter" className="input" type="email" placeholder={connectedMailboxAddress(mailbox.data)} value={values.reply_to_email} onChange={e=>setValues({...values,reply_to_email:e.target.value})}/>);
 const priceFields=<><label className="field">Timpris exkl. moms<input aria-label="Timpris exkl. moms" className="input" type="number" min="0" step="0.01" required value={values.hourly_rate_ex_vat} onChange={e=>setValues({...values,hourly_rate_ex_vat:Number(e.target.value)})}/></label><label className="field">Framkörning<input aria-label="Framkörning" className="input" type="number" min="0" step="0.01" required value={values.travel_fee} onChange={e=>setValues({...values,travel_fee:Number(e.target.value)})}/></label></>;
// Keep editable fields mounted across tabs so unsaved values survive navigation.
 const oldRow=(m:typeof moments[number],i:number)=><details key={m.id??i} className="settings-moment" open={onboarding || undefined}><summary>{m.name||'Nytt moment'}</summary><fieldset className="moment-row"><legend className="sr-only">{m.name||'Nytt moment'}</legend><label className="field">Namn<input className="input sm" required value={m.name} onChange={e=>changeMoment(i,'name',e.target.value)}/></label><label className="field">Enhet<input className="input sm" required value={m.unit} onChange={e=>changeMoment(i,'unit',e.target.value)}/></label><label className="field">Timmar per enhet<input className="input sm" type="number" min="0" step="0.01" required value={m.hours_per_unit} onChange={e=>changeMoment(i,'hours_per_unit',e.target.value)}/></label><label className="field">Material exkl. moms<input className="input sm" type="number" min="0" step="0.01" required value={m.material_per_unit_ex_vat} onChange={e=>changeMoment(i,'material_per_unit_ex_vat',e.target.value)}/></label><label className="field">Roll<input className="input sm" value={m.role} required onChange={e=>changeMoment(i,'role',e.target.value)}/></label><label className="row small"><input type="checkbox" checked={m.rot_eligible} onChange={e=>changeMoment(i,'rot_eligible',e.target.checked)}/>ROT</label><label className="row small"><input type="checkbox" checked={m.active} onChange={e=>changeMoment(i,'active',e.target.checked)}/>Aktiv</label></fieldset></details>;
 const momentsCard=<div className={onboarding?'mt24':'card'}>{onboarding?<h2>Arbetsmoment</h2>:<div className="row between wrap"><h3>Arbetsmoment</h3><Button variant="prototype" className="btn btn-ghost btn-sm" type="button" onClick={()=>setMoments([...moments,{name:'Nytt moment',unit:'st',hours_per_unit:1,material_per_unit_ex_vat:0,role:'elektriker',rot_eligible:true,active:true}])}>Lägg till moment</Button></div>}<div className="sub">Det AI:n räknar offerter med: tid och material per enhet.</div><div className="moments-table mt12">{moments.map((m,i)=>isOff(m)?null:oldRow(m,i))}{offIds.size>0&&<details className="settings-moment settings-moment-off"><summary>Avstängda moment ({offIds.size})</summary>{moments.map((m,i)=>isOff(m)?oldRow(m,i):null)}</details>}</div>
 </div>;
 const momentFields=(m:typeof moments[number],i:number)=><fieldset className="moment-row"><legend className="sr-only">{m.name||'Nytt moment'}</legend><label className="field">Namn<input className="input sm" required value={m.name} onChange={e=>changeMoment(i,'name',e.target.value)}/></label><label className="field">Enhet<input className="input sm" required value={m.unit} onChange={e=>changeMoment(i,'unit',e.target.value)}/></label><label className="field">Timmar per enhet<input className="input sm" type="number" min="0" step="0.01" required value={m.hours_per_unit} onChange={e=>changeMoment(i,'hours_per_unit',e.target.value)}/></label><label className="field">Material exkl. moms<input className="input sm" type="number" min="0" step="0.01" required value={m.material_per_unit_ex_vat} onChange={e=>changeMoment(i,'material_per_unit_ex_vat',e.target.value)}/></label><label className="field">Roll<input className="input sm" value={m.role} required onChange={e=>changeMoment(i,'role',e.target.value)}/></label><label className="row small"><input type="checkbox" checked={m.rot_eligible} onChange={e=>changeMoment(i,'rot_eligible',e.target.checked)}/>ROT</label><label className="row small"><input type="checkbox" checked={m.active} onChange={e=>changeMoment(i,'active',e.target.checked)}/>Aktiv</label></fieldset>;
 // New look: a searchable list (name, unit, time, material). Every row's fields stay mounted so unsaved edits and form validation are unchanged.
 const shown=new Set(matchMoments(moments,query));
 // Long lists show the first MOMENT_PAGE matches; the rest stay mounted (hidden) so edits and validation are unchanged.
 const matched=[...shown].filter(i=>!isOff(moments[i]??{}));
 const visibleIdx=new Set(showAll||query?matched:matched.slice(0,MOMENT_PAGE));
 const offMatched=moments.filter((m,i)=>isOff(m)&&shown.has(i)).length;
 const offOpen=showOff||Boolean(query);
 const hiddenCount=matched.length-visibleIdx.size;
 const newRow=(m:typeof moments[number],i:number,visible:boolean)=><li key={m.id??i} hidden={!visible} className="v2-moment"><button type="button" className="v2-moment-row" aria-expanded={openMoment===i} onClick={()=>setOpenMoment(openMoment===i?null:i)}><span className="v2-moment-name">{m.name||'Nytt moment'}{!m.active&&<small> · inaktiv</small>}</span><span>{m.unit}</span><span>{String(m.hours_per_unit).replace('.',',')} h</span><span>{Number(m.material_per_unit_ex_vat).toLocaleString('sv-SE')} kr</span></button><div hidden={openMoment!==i} className="v2-moment-edit" onInvalidCapture={()=>setOpenMoment(i)}>{momentFields(m,i)}</div></li>;
 const momentsList=<div className="card v2-moments"><div className="row between wrap"><h3>Arbetsmoment</h3><Btn variant="primary" icon="plus" onClick={()=>{setQuery('');setShowAll(true);setOpenMoment(0);setMoments([{name:'Nytt moment',unit:'st',hours_per_unit:1,material_per_unit_ex_vat:0,role:'elektriker',rot_eligible:true,active:true},...moments]);}}>Lägg till moment</Btn></div><div className="sub">Pris- och tidsunderlag för uträkning av offerter och anbud.</div><label className="field mt12">Sök arbetsmoment<input className="input" type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Namn, enhet eller roll"/></label>
  <div className="v2-moment-head" aria-hidden="true"><span>Namn</span><span>Enhet</span><span>Tid</span><span>Material</span></div>
  <ul className="v2-moment-list" aria-label="Arbetsmoment" onInvalidCapture={()=>setShowAll(true)}>{moments.map((m,i)=>isOff(m)?null:newRow(m,i,visibleIdx.has(i)))}</ul>
  {moments.length>0&&shown.size===0&&<p className="small muted" role="status">Inga arbetsmoment matchar ”{query}”.</p>}
  {moments.length===0&&<p className="small muted">Inga arbetsmoment ännu.</p>}
  {hiddenCount>0&&<Button variant="prototype" className="btn btn-ghost btn-sm mt12" type="button" onClick={()=>setShowAll(true)}>Visa alla ({hiddenCount} till)</Button>}
  {offIds.size>0&&<div className="v2-moment-off" hidden={Boolean(query)&&offMatched===0} onInvalidCapture={()=>setShowOff(true)}><button type="button" className="v2-moment-off-toggle" aria-expanded={offOpen} aria-controls={`${formId}-off`} onClick={()=>setShowOff(!showOff)}>Avstängda moment ({offIds.size})</button><ul id={`${formId}-off`} className="v2-moment-list" aria-label="Avstängda moment" hidden={!offOpen}>{moments.map((m,i)=>isOff(m)?newRow(m,i,shown.has(i)):null)}</ul></div>}
  {showAll&&!query&&moments.length>MOMENT_PAGE&&<Button variant="prototype" className="btn btn-ghost btn-sm mt12" type="button" onClick={()=>setShowAll(false)}>Visa färre</Button>}</div>;
 const dirty=hasUnsavedChanges(snapshotRef.current,{name,values,moments},momentKey)||channelDraft.dirty||lightPrices.dirty||quoteProfile.dirty;
 const sectionOwned=!(activeSection !== undefined && !FORM_SECTIONS.includes(activeSection));
 const newLook=v2&&!onboarding;
 const bar=saveBarState({v2:newLook,dirty,busy,message});
 // New look: the confirmation alone stays a moment, then the bar goes until something changes again.
 useEffect(()=>{if(!newLook||dirty||message!==SAVED_MESSAGE)return;const timer=setTimeout(()=>setMessage(''),4000);return()=>clearTimeout(timer);},[newLook,dirty,message]);
 const saveBar=<div hidden={!saveBarVisible({sectionOwned,v2:newLook,dirty,busy,message})} className={onboarding?"row wrap mt24":"row wrap settings-save"}>{bar.showButton&&<Button variant="prototype" className="btn btn-primary" type="submit" form={formId} disabled={busy}>{busy?'Sparar…':onboarding?'Skapa företag':'Spara inställningar'}</Button>}{bar.text&&<span role="status">{bar.text}</span>}</div>;
 return <form id={formId} className={onboarding?'company-form':'col settings-column'} onSubmit={save}>
 {onboarding?<div className="grid2">{identityFields}{quoteEmailField}{priceFields}</div>:<div className="settings-grid col settings-column">
 <div hidden={activeSection !== undefined && activeSection !== 'AI'} role="tabpanel" id="settings-panel-AI" aria-labelledby="settings-tab-AI"><div className="col settings-column settings-single-column"><div className="card"><h3>Det här får AI:n göra själv</h3><p className="small muted mt8">AI:n skriver varje svar: prisavgörande följdfrågor, svar på frågor om offerten, prisintervall när kalkyl finns och förslag på platsbesök vid större jobb. Inget skickas utan ditt godkännande, utom det du slår på för WhatsApp och Mejl nedan.</p></div><section className="card" aria-labelledby={`${formId}-ai-wa`}><h3 id={`${formId}-ai-wa`}>WhatsApp</h3><div className="mt8">{moduleChannel('whatsapp')?<ChannelAutoReplyRows setting={settingFor(channelDraft.settings,'whatsapp')} isOwner={isOwner} busy={busy} onChange={channelDraft.change} />:<CompanyAutoReply embedded />}{priceRow('whatsapp')}{docToggle('whatsapp')}</div></section><section className="card" aria-labelledby={`${formId}-ai-mail`}><h3 id={`${formId}-ai-mail`}>Mejl</h3><div className="mt8">{moduleChannel('email')?<>{<ChannelAutoReplyRows setting={settingFor(channelDraft.settings,'email')} isOwner={isOwner} busy={busy} onChange={channelDraft.change} />}{priceRow('email')}{docToggle('email')}</>:<p className="small muted">AI:n skriver utkast till mejl. Du godkänner varje svar innan det skickas.</p>}</div></section></div></div>
 <div hidden={activeSection !== undefined && activeSection !== 'Priser'} role="tabpanel" id="settings-panel-Priser" aria-labelledby="settings-tab-Priser" onInvalidCapture={()=>onSectionChange?.('Priser')}><div className="col settings-column settings-single-column"><div className="card"><h3>Priser AI:n räknar med</h3><div className="col settings-column mt12">{priceFields}</div></div>{v2?momentsList:momentsCard}</div></div>
 <div hidden={activeSection !== undefined && activeSection !== 'Företag'} role="tabpanel" id="settings-panel-Företag" aria-labelledby="settings-tab-Företag" onInvalidCapture={()=>onSectionChange?.('Företag')}><div className="card"><div className="col settings-column">{identityFields}{company?.id && !workspace.support && <CompanyLogo companyId={company.id} enabled={activeSection === undefined || activeSection === 'Företag'}/>}</div></div>{<div className="card mt16"><h3>Offertuppgifter (valfritt)</h3><p className="small muted mt4">Visas på skickade offert-PDF:er och i offertmallen i mejl. Lämnas fält tomma visas bara företagsnamn och e-post.</p><div className="col settings-column mt12">{quoteEmailField}{quoteProfile.enabled && <><div className="grid2"><label className="field">Organisationsnummer<input className="input" maxLength={30} disabled={!isOwner} value={quoteProfile.draft.org_nr ?? ''} placeholder="556123-4567" onChange={e=>quoteProfile.setDraft({...quoteProfile.draft,org_nr:e.target.value})}/></label><label className="field">Telefon på offerter<input className="input" maxLength={40} disabled={!isOwner} value={quoteProfile.draft.phone ?? ''} placeholder="070-123 45 67" onChange={e=>quoteProfile.setDraft({...quoteProfile.draft,phone:e.target.value})}/></label></div><div className="grid2"><label className="field">Företagsadress<input className="input" maxLength={300} disabled={!isOwner} value={quoteProfile.draft.address ?? ''} placeholder="Storgatan 1, 111 22 Stockholm" onChange={e=>quoteProfile.setDraft({...quoteProfile.draft,address:e.target.value})}/></label><label className="field">Giltighetstid (dagar)<input className="input" type="number" min={1} max={365} disabled={!isOwner} value={quoteProfile.draft.validity_days} onChange={e=>quoteProfile.setDraft({...quoteProfile.draft,validity_days:Math.max(1,Math.min(365,Number(e.target.value)||30))})}/></label></div><label className="field">Villkorstext på offerter<textarea className="input" rows={3} maxLength={2000} disabled={!isOwner} value={quoteProfile.draft.terms_text ?? ''} placeholder="T.ex. F-skatt finns. Betalningsvillkor 30 dagar." onChange={e=>quoteProfile.setDraft({...quoteProfile.draft,terms_text:e.target.value})}/></label></>}</div></div>}</div>
 </div>}
 {onboarding&&momentsCard}
 {saveTarget ? createPortal(saveBar, saveTarget) : saveBar}</form>;
}
