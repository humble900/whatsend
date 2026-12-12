"use client";

import { useEffect, useRef, useState } from "react";

import ContactAvatar from "./ContactAvatar";
import { authenticatedFetch } from "@/lib/authenticated-fetch";



type Group={id:string;name:string;memberCount:number|null};

export default function GroupDirectory({instanceId,onSelect}:{instanceId:string;onSelect:(group:Group)=>void}){

 const [groups,setGroups]=useState<Group[]>([]),[query,setQuery]=useState(""),[search,setSearch]=useState("");

 const [offset,setOffset]=useState(0),[hasMore,setHasMore]=useState(false),[total,setTotal]=useState(0);

 const [error,setError]=useState(""),[loading,setLoading]=useState(false),[syncedAt,setSyncedAt]=useState<string|null>(null),[stale,setStale]=useState(false);

 const [revision,setRevision]=useState(0),refresh=useRef(false);

 useEffect(()=>{setQuery("");setSearch("");setOffset(0);setSyncedAt(null);},[instanceId]);

 useEffect(()=>{const timer=setTimeout(()=>{setSearch(query);setOffset(0);},250);return()=>clearTimeout(timer);},[query]);

 useEffect(()=>{

  const controller=new AbortController();setError("");setGroups([]);setHasMore(false);

  if(!instanceId){setLoading(false);return;}

  const force=refresh.current;refresh.current=false;setLoading(true);

  const params=new URLSearchParams({q:search,offset:String(offset),limit:"50",refresh:String(force)});

  void authenticatedFetch(`/api/instances/${instanceId}/groups?${params}`,{signal:controller.signal}).then(response=>response.json()).then(data=>{

   if(!controller.signal.aborted){setGroups(data.groups);setHasMore(data.hasMore);setTotal(data.totalGroups);setSyncedAt(data.lastSyncedAt);setStale(data.stale);}

  }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:"Could not load groups.");}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});

  return()=>controller.abort();

 },[instanceId,search,offset,revision]);

 return <div className="group-directory">

  <div className="flex items-center gap-2"><label className="text-xs flex-1" htmlFor="group-search">Find a group</label><button type="button" className="text-xs border border-border rounded px-2 py-1" disabled={!instanceId||loading} onClick={()=>{refresh.current=true;setOffset(0);setRevision(value=>value+1);}}>Refresh groups</button></div>

  <input id="group-search" className="w-full border border-border rounded-lg px-3 py-2 text-sm" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search group names" disabled={!instanceId}/>

  {error&&<p role="alert" className="app-error">{error}</p>}

  <div className="group-directory-list divide-y divide-border" aria-live="polite">

   {loading?<p className="text-xs py-2">Loading groups…</p>:!instanceId?<p className="text-xs py-2">Choose a connected number first.</p>:!error&&groups.length===0?<p className="text-xs py-2">{search?"No groups match your search.":"No groups found."}</p>:groups.map(group=><button type="button" key={group.id} className="w-full text-left px-2 py-2 hover:bg-secondary/50 rounded text-sm" onClick={()=>onSelect(group)}><span className="flex items-center gap-2"><ContactAvatar instanceId={instanceId} jid={group.id} name={group.name}/><span>{group.name}</span></span>{group.memberCount!==null&&<span className="block text-xs text-muted-foreground">{group.memberCount} members</span>}</button>)}

  </div>

  {instanceId&&syncedAt&&<div className="flex flex-wrap justify-between items-center gap-2 text-xs text-muted-foreground"><span>{total} groups · {stale?"Refresh available":"Updated"} {new Date(syncedAt).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</span><div className="flex gap-2"><button type="button" className="border border-border rounded px-2 py-1" disabled={loading||offset===0} onClick={()=>setOffset(value=>Math.max(0,value-50))}>Previous</button><span className="self-center whitespace-nowrap">Page {Math.floor(offset/50)+1}</span><button type="button" className="border border-border rounded px-2 py-1" disabled={loading||!hasMore} onClick={()=>setOffset(value=>value+50)}>Next</button></div></div>}

 </div>;

}

