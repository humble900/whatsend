"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Search, X, Users } from "lucide-react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { matchesPhoneSearch } from "@/lib/phone-search";

type Member = { id: string; name: string; phone: string | null; role: string; nameSource?:string };
export default function GroupMembers({instanceId,jid,onMention,onClose}:{instanceId:string;jid:string;onMention?:(member:Member)=>void;onClose:()=>void}){
 const [members,setMembers]=useState<Member[]>([]),[query,setQuery]=useState(""),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 const [selected,setSelected]=useState<string[]>([]),[listName,setListName]=useState(""),[saving,setSaving]=useState(false),[notice,setNotice]=useState("");
 const searchId=useId(),markAll=useRef<HTMLInputElement>(null);
 const selectedSet=new Set(selected),selectable=members.filter(member=>member.phone),allMarked=selectable.length>0&&selectable.every(member=>selectedSet.has(member.id));
 useEffect(()=>{if(markAll.current)markAll.current.indeterminate=selected.length>0&&!allMarked;},[selected,allMarked]);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError("");setMembers([]);setQuery("");setSelected([]);setNotice("");setListName("");
  void authenticatedFetch(`/api/instances/${instanceId}/groups?groupJid=${encodeURIComponent(jid)}`,{signal:controller.signal}).then(response=>response.json()).then(data=>{if(!controller.signal.aborted)setMembers(data.group.members);}).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:"Could not load members.");}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[instanceId,jid]);
 const matches=members.filter(member=>matchesPhoneSearch(query,{phone:member.phone,names:[member.name]}));
 const save=async()=>{
  setSaving(true);setError("");setNotice("");
  try{const response=await authenticatedFetch(`/api/instances/${instanceId}/groups/contacts`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({groupJid:jid,listName,memberIds:selected})});const result=await response.json();setNotice(`${result.saved} contacts saved to ${result.listName}.`);setSelected([]);}
  catch(error){setError(error instanceof Error?error.message:"Could not save contacts.");}finally{setSaving(false);}
 };
 return <section aria-label="Group members" className="group-members-panel" onKeyDown={event=>{if(event.key==="Escape"){event.stopPropagation();onClose();}}}>
  <header className="group-members-header"><div><h2><Users size={16}/>Members <span>{members.length||""}</span></h2><p>Saved contact names appear first.</p></div><button type="button" aria-label="Close members" onClick={onClose}><X size={18}/></button></header>
  <div className="group-members-search"><Search size={15}/><label className="sr-only" htmlFor={searchId}>Search members</label><input autoFocus id={searchId} placeholder="Search names or numbers" value={query} onChange={event=>setQuery(event.target.value)}/></div>
  <div className="group-members-selection"><label className="group-mark-all" htmlFor={`${searchId}-all`}><input ref={markAll} id={`${searchId}-all`} type="checkbox" checked={allMarked} disabled={saving||loading||!selectable.length} onChange={event=>setSelected(event.target.checked?selectable.map(member=>member.id):[])}/>Mark all</label><button type="button" disabled={!selected.length||saving} onClick={()=>setSelected([])}>Clear</button><span>{selected.length} of {selectable.length} selected</span></div>
  <div className="group-members-scroll" role="list" aria-label="Members list" aria-busy={loading}>
   {loading?<p className="group-members-empty" role="status">Loading members…</p>:matches.map(member=>{
    const hasName=member.name!==member.phone&&member.name!=="Group member"&&member.nameSource!=="phone"&&member.nameSource!=="fallback";
    const label=hasName?member.name:"Name unavailable";
    return <div className="group-member-row" role="listitem" key={member.id}>
     <input type="checkbox" aria-label={`Select ${hasName?member.name:member.phone||member.id}`} disabled={!member.phone||saving} checked={selectedSet.has(member.id)} onChange={event=>setSelected(previous=>event.target.checked?[...previous,member.id]:previous.filter(id=>id!==member.id))}/>
     <div className="group-member-identity"><strong title={label}>{label}</strong><small>{member.phone||"Phone number unavailable"}</small>{member.role!=="member"&&<span>{member.role==="owner"?"Group owner":"Admin"}</span>}</div>
     {onMention&&<button type="button" className="group-member-mention" onClick={()=>onMention(member)} aria-label={`Mention ${hasName?member.name:member.phone||"member"}`}>@<span className="sr-only"> Mention</span></button>}
    </div>;
   })}
   {!loading&&!error&&!matches.length&&<p className="group-members-empty">No members match your search.</p>}
  </div>
  <footer className="group-members-footer">
   {error&&<p role="alert" className="group-members-error">{error}</p>}{notice&&<p role="status" className="group-members-notice">{notice}</p>}
   <label htmlFor={`${searchId}-list`}>Save selected members to a list</label>
   <div className="group-members-save"><input id={`${searchId}-list`} aria-label="Contact list name" placeholder="New or existing list name" maxLength={200} value={listName} onChange={event=>setListName(event.target.value)}/><button type="button" disabled={saving||!selected.length||!listName.trim()} onClick={()=>void save()}>{saving?"Saving…":"Save to list"}</button></div>
   <p>Only available numbers are saved. Your own number is excluded. Saving a contact does not opt them into campaigns.</p>
  </footer>
 </section>;
}
