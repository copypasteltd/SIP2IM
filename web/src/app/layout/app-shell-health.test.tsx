import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppShell } from './app-shell';
import { useSession } from '../../stores/session';
import { useConnection } from '../../realtime/use-admin-socket';
import type { BusinessHealth } from '../../api/business-health';
import i18n from '../../i18n';
const health=():BusinessHealth=>({schemaVersion:1,adapter:{transport:'connected'},account:{reportedState:'reported_online',authentication:'reauth_required'},smsCommands:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},smsForwarding:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},evidence:{source:'kernel_response',observedAt:Date.now()-1000,receivedAt:Date.now()-500,expiresAt:Date.now()+60_000,stale:false,reason:'QQ_AUTH_REQUIRED',kernelResult:-10003},delivery:'unobserved',recommendedAction:'reauthenticate'});
let client:QueryClient;
beforeEach(async()=>{await i18n.changeLanguage('en');useSession.getState().setSession({token:'fixture',username:'synthetic',expiresAt:Date.now()+300_000});useConnection.getState().setState('connected');vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener:()=>{},removeEventListener:()=>{}})));});
afterEach(()=>{cleanup();client?.clear();useSession.getState().setSession(null);useConnection.getState().setState('disconnected');vi.unstubAllGlobals();});
function mount(row:unknown){const fetcher=vi.fn(async(url:string)=>Response.json({data:url==='/api/channels'?[row]:url==='/api/alerts/open-count'?{count:0,overflow:false}:{}}));vi.stubGlobal('fetch',fetcher);client=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><MemoryRouter><AppShell/></MemoryRouter></QueryClientProvider>);return fetcher;}
it('labels IPC and business separately and uses the same w21 projection as the banner',async()=>{
 const fetcher=mount({platform:'qq',state:'logged_in',businessHealth:health()});const group=screen.getByRole('group',{name:'QQ connection and business status'});
 await waitFor(()=>expect(within(group).getByText('Blocked · reauthentication required')).toHaveClass('status-err'));
 expect(within(group).getByText('IPC connected')).toHaveClass('status-ok');expect(screen.getByRole('alert')).toHaveTextContent('w21');
 expect(fetcher.mock.calls.filter(([url])=>url==='/api/channels')).toHaveLength(1);expect(fetcher.mock.calls.some(([url])=>url==='/api/health')).toBe(false);
 act(()=>useConnection.getState().setState('disconnected'));expect(within(group).getByText('Blocked · reauthentication required')).toHaveClass('status-err');expect(within(group).getByText('IPC not observed')).toHaveClass('status-unk');
});
it('does not use a legacy online row to show a business success',async()=>{
 mount({platform:'qq',state:'logged_in',featureReadback:{adapterReachability:'reachable',accountLogin:'logged_in'}});
 const group=screen.getByRole('group',{name:'QQ connection and business status'});await waitFor(()=>expect(within(group).getByText('Business status not observed')).toBeInTheDocument());
 expect(group.querySelector('.status-ok')).toBeNull();expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
