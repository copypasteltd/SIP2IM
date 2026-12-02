import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountBanner, accountProblems } from './account-banner';
import type { BusinessHealth } from '../../api/business-health';
import type { Channel } from '../../api/management';
import { useSession } from '../../stores/session';
import { useConnection } from '../../realtime/use-admin-socket';
import i18n from '../../i18n';
const evidence = (): BusinessHealth => ({schemaVersion:1,adapter:{transport:'connected'},account:{reportedState:'reported_online',authentication:'reauth_required'},smsCommands:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},smsForwarding:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},evidence:{source:'kernel_response',observedAt:Date.now()-1000,receivedAt:Date.now()-500,expiresAt:Date.now()+60_000,stale:false,kernelResult:-10003,reason:'QQ_AUTH_REQUIRED'},delivery:'unobserved',recommendedAction:'reauthenticate'});
const channel = (): Channel => ({platform:'qq',state:'logged_in',alias:null,voiceVerified:false,isInbound:true,pairedUser:null,businessHealth:evidence(),stateDetail:'synthetic-secret-token-stack'});
let client: QueryClient;
beforeEach(async()=>{await i18n.changeLanguage('en');useSession.getState().setSession({token:'fixture',username:'synthetic',expiresAt:Date.now()+300_000});useConnection.getState().setState('connected');});
afterEach(()=>{cleanup();client?.clear();useSession.getState().setSession(null);useConnection.getState().setState('disconnected');vi.unstubAllGlobals();});
function mount(){client=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><MemoryRouter><AccountBanner/></MemoryRouter></QueryClientProvider>);}
it('uses versioned failures instead of raw logged_in or legacy flags',()=>{
  expect(accountProblems([channel()])).toEqual([{channel:expect.objectContaining({platform:'qq'}),kind:'account'}]);
  expect(accountProblems([{...channel(),businessHealth:undefined}])).toEqual([]);
  const disabled=channel();disabled.businessHealth!.account.authentication='unknown';disabled.businessHealth!.recommendedAction='none';disabled.businessHealth!.adapter.transport='disabled';disabled.businessHealth!.smsCommands.state='disabled';disabled.businessHealth!.smsForwarding.state='disabled';disabled.businessHealth!.evidence.reason='POLICY_DISABLED';
  expect(accountProblems([disabled])).toEqual([]);
});
it('keeps the last w21 failure and its safe time/code through failed refresh and disconnect',async()=>{
  const row=channel();let fail=false;
  const fetcher=vi.fn(async (url:string,options?:RequestInit)=>{expect(url).toBe('/api/channels');expect(options?.method).toBe('GET');if(fail)throw new TypeError('fixture offline');return Response.json({data:[row]});});vi.stubGlobal('fetch',fetcher);mount();
  const banner=await screen.findByRole('alert');expect(banner).toHaveTextContent('Blocked · reauthentication required');expect(banner).toHaveTextContent('w21');expect(banner).toHaveTextContent('-10003');
  expect(banner.querySelector('time')).toHaveAttribute('datetime',new Date(row.businessHealth!.evidence.observedAt!).toISOString());
  expect(banner).not.toHaveTextContent('synthetic-secret-token-stack');expect(within(banner).getByRole('link',{name:'Reauthenticate'})).toHaveAttribute('href','/channels');
  fail=true;await act(async()=>{await client.invalidateQueries({queryKey:['channels']});});
  expect(banner).toHaveTextContent('w21');await waitFor(()=>expect(banner).toHaveTextContent('Current observation is stale'));
  act(()=>useConnection.getState().setState('disconnected'));
  expect(screen.getByRole('alert')).toHaveTextContent('w21');expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.every(([url,options])=>url==='/api/channels' && options?.method==='GET' && options.cache==='no-store')).toBe(true);
});
it('removes old-session evidence and rejects its late response',async()=>{
  const finish:((value:Response)=>void)[]=[];vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{finish.push(resolve);})));mount();
  await waitFor(()=>expect(finish).toHaveLength(1));
  act(()=>useSession.getState().setSession({token:'replacement',username:'next',expiresAt:Date.now()+300_000}));await waitFor(()=>expect(finish).toHaveLength(2));
  await act(async()=>{finish[0](Response.json({data:[channel()]}));finish[1](Response.json({data:[]}));});
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
