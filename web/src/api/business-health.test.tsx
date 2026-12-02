import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectBusinessHealth, readBusinessHealth, useBusinessChannels, type BusinessHealth } from './business-health';
import type { Channel } from './management';
import { useSession } from '../stores/session';
import { useConnection } from '../realtime/use-admin-socket';

const health = (): BusinessHealth => ({
  schemaVersion: 1, adapter: { transport: 'connected' }, account: { reportedState: 'reported_online', authentication: 'reauth_required' },
  smsForwarding: { state: 'blocked', reason: 'QQ_AUTH_REQUIRED' }, smsCommands: { state: 'blocked', reason: 'QQ_AUTH_REQUIRED' },
  evidence: { source: 'kernel_response', observedAt: Date.now() - 1000, receivedAt: Date.now() - 500, expiresAt: Date.now() + 60_000, stale: false, reason: 'QQ_AUTH_REQUIRED', kernelResult: -10003 },
  delivery: 'unobserved', recommendedAction: 'reauthenticate',
});
const channel = (businessHealth = health()): Channel => ({platform:'qq',state:'logged_in',alias:null,voiceVerified:false,isInbound:true,pairedUser:null,businessHealth});
const session = (token = 'fixture-one') => ({token,username:'synthetic',expiresAt:Date.now()+300_000});
let client: QueryClient;
function Readback() {
  const q = useBusinessChannels();
  return <><output data-testid="state">{q.rows.map(row=>projectBusinessHealth(row,q.stale).state).join(',') || 'empty'}</output><output data-testid="stale">{String(q.stale)}</output></>;
}
function mount() {client = new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><Readback/></QueryClientProvider>);}
beforeEach(()=>{useSession.getState().setSession(session());useConnection.getState().setState('connected');});
afterEach(()=>{cleanup();client?.clear();useSession.getState().setSession(null);useConnection.getState().setState('disconnected');vi.unstubAllGlobals();});

it('keeps w21 authentication failure stronger than an online report, even when stale',()=>{
  for (const stale of [false,true]) expect(projectBusinessHealth(channel(),stale)).toMatchObject({state:'reauth_required',semantic:'err',kernelResult:-10003,reason:'QQ_AUTH_REQUIRED',action:'reauthenticate'});
});
it('does not turn legacy logged_in or malformed versioned evidence green',()=>{
  expect(projectBusinessHealth({...channel(),businessHealth:undefined})).toMatchObject({state:'unknown',semantic:'unk',transport:'unknown'});
  expect(readBusinessHealth({schemaVersion:2})).toBeNull();
  const conflicting=health();conflicting.account.authentication='recently_accepted';conflicting.recommendedAction='none';conflicting.smsCommands={state:'observed_operational',reason:'UPSTREAM_ACCEPTED'};conflicting.smsForwarding={state:'observed_operational',reason:'UPSTREAM_ACCEPTED'};
  expect(projectBusinessHealth(channel(conflicting))).toMatchObject({state:'reauth_required',authentication:'reauth_required',semantic:'err',smsCommands:{state:'blocked'}});
  const partial = {schemaVersion:1,account:{authentication:'recently_accepted'},evidence:{stale:false}} as BusinessHealth;
  expect(projectBusinessHealth(channel(partial))).toMatchObject({state:'stale',semantic:'unk'});
});
it('keeps recent acceptance separate from delivery and expires its positive presentation',()=>{
  const accepted = health(); accepted.account.authentication='recently_accepted';accepted.recommendedAction='none';accepted.evidence.reason='UPSTREAM_ACCEPTED';accepted.evidence.source='upstream_acceptance';accepted.smsForwarding={state:'observed_operational',reason:'UPSTREAM_ACCEPTED'};accepted.smsCommands={state:'eligible_unverified',reason:'STATUS_UNVERIFIED'};
  expect(projectBusinessHealth(channel(accepted))).toMatchObject({state:'recently_accepted',semantic:'ok',health:{delivery:'unobserved'}});
  const noSource={...accepted,evidence:{...accepted.evidence,source:'none' as const}};
  expect(projectBusinessHealth(channel(noSource))).toMatchObject({state:'unknown',semantic:'unk',smsForwarding:{state:'unknown'}});
  accepted.smsForwarding={state:'eligible_unverified',reason:'STATUS_UNVERIFIED'};
  expect(projectBusinessHealth(channel(accepted))).toMatchObject({state:'needs_revalidation',semantic:'warn'});
  expect(projectBusinessHealth(channel(accepted),false,accepted.evidence.expiresAt!+1)).toMatchObject({state:'stale',semantic:'unk',smsForwarding:{state:'stale'}});
});
it('retains the last failure on refresh error, disconnect and reconnect rather than hiding it',async()=>{
  let failed=false;
  const fetcher=vi.fn(async()=>{if(failed)throw new TypeError('synthetic offline');return Response.json({data:[channel()]});});vi.stubGlobal('fetch',fetcher);mount();
  await waitFor(()=>expect(screen.getByTestId('state')).toHaveTextContent('reauth_required'));
  failed=true;await act(async()=>{await client.invalidateQueries({queryKey:['channels']});});
  expect(screen.getByTestId('state')).toHaveTextContent('reauth_required');await waitFor(()=>expect(screen.getByTestId('stale')).toHaveTextContent('true'));
  act(()=>useConnection.getState().setState('disconnected'));expect(screen.getByTestId('state')).toHaveTextContent('reauth_required');
  act(()=>useConnection.getState().setState('connected'));await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(3));
  expect(screen.getByTestId('state')).toHaveTextContent('reauth_required');
});
it('cannot revive an old read after a session swap reuses the same object',async()=>{
  const owner=useSession.getState().session!;const replies:((r:Response)=>void)[]=[];
  const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{replies.push(resolve);}));vi.stubGlobal('fetch',fetcher);mount();await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));
  act(()=>{useSession.getState().setSession(session('replacement'));useSession.getState().setSession(owner);});
  await act(async()=>{replies[0](Response.json({data:[channel()]}));});
  expect(screen.getByTestId('state')).toHaveTextContent('empty');
});
it('cannot accept a read captured before a disconnect/reconnect epoch',async()=>{
  const replies:((r:Response)=>void)[]=[];vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{replies.push(resolve);})));mount();await waitFor(()=>expect(replies).toHaveLength(1));
  act(()=>{useConnection.getState().setState('disconnected');useConnection.getState().setState('connected');});await waitFor(()=>expect(replies).toHaveLength(2));
  await act(async()=>{replies[0](Response.json({data:[channel()]}));});expect(screen.getByTestId('state')).toHaveTextContent('empty');
  await act(async()=>{replies[1](Response.json({data:[]}));});expect(screen.getByTestId('state')).toHaveTextContent('empty');
});
