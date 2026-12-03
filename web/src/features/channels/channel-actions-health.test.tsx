import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import { ChannelActions } from './channel-actions';
import type { Channel } from '../../api/management';
import type { BusinessHealth } from '../../api/business-health';
import { projectBusinessHealth } from '../../api/business-health';
import { useLoginSteps } from '../../realtime/login-steps';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import i18n from '../../i18n';
vi.mock('../../realtime/admin-socket',()=>({startAdminSocket:()=>()=>{}}));
const health:BusinessHealth={schemaVersion:1,adapter:{transport:'connected'},account:{reportedState:'reported_online',authentication:'reauth_required'},smsCommands:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},smsForwarding:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},evidence:{source:'kernel_response',observedAt:Date.now()-1000,receivedAt:Date.now()-500,expiresAt:Date.now()+300_000,stale:false,reason:'QQ_AUTH_REQUIRED',kernelResult:-10003},delivery:'unobserved',recommendedAction:'reauthenticate'};
const channel:Channel={platform:'qq',state:'logged_in',alias:null,voiceVerified:false,isInbound:true,pairedUser:null,capabilities:{login:true,sendMessage:false,receiveMessage:false,dial:false,receiveAudio:false,sendAudio:false,maxConcurrentCalls:0},businessHealth:health};
beforeEach(async()=>{await i18n.changeLanguage('en');useSession.getState().setSession({token:'fixture',username:'synthetic',expiresAt:Date.now()+300_000});useConnection.getState().setState('connected');});
afterEach(()=>{cleanup();vi.unstubAllGlobals();useLoginSteps.getState().clearAll();useConnection.getState().setState('disconnected');useSession.getState().setSession(null);});
it('allows explicit reauthentication despite raw online but ACK does not clear the failure',async()=>{
 const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{expect(url).toBe('/api/channels/qq/login');expect(init?.method).toBe('POST');return Response.json({data:{}});});vi.stubGlobal('fetch',fetcher);
 render(<AppProviders><ChannelActions channel={channel}/></AppProviders>);const button=screen.getByRole('button',{name:'Reauthenticate'});expect(button).toBeEnabled();fireEvent.click(button);
 await waitFor(()=>expect(useLoginSteps.getState().progress.qq).toMatchObject({phase:'waiting',accepted:true}));
 expect(screen.getByText('Recovery has not been confirmed')).toBeInTheDocument();expect(projectBusinessHealth(channel)).toMatchObject({state:'reauth_required',semantic:'err'});expect(button).toBeDisabled();
 expect(fetcher.mock.calls.map(([url,init])=>[url,init?.method])).toEqual([['/api/channels/qq/login','POST']]);
});
it('keeps the existing reading, missing capability and uncertain-operation gates',()=>{
 const {rerender}=render(<AppProviders><ChannelActions channel={channel} reading/></AppProviders>);expect(screen.getByRole('button',{name:'Reauthenticate'})).toBeDisabled();
 rerender(<AppProviders><ChannelActions channel={{...channel,capabilities:undefined}}/></AppProviders>);expect(screen.getByRole('button',{name:'Reauthenticate'})).toBeDisabled();
 rerender(<AppProviders><ChannelActions channel={channel}/></AppProviders>);act(()=>{const operation={kind:'start' as const};useLoginSteps.getState().begin('qq',operation);useLoginSteps.getState().reject('qq',operation,true);});
 expect(screen.getByRole('button',{name:'Reauthenticate'})).toBeDisabled();expect(screen.getByText('Recovery has not been confirmed')).toBeInTheDocument();
});
it('renders the fixed recovery failure without exposing error details or success',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{code:'RECOVERY_UNCONFIRMED',details:'raw synthetic token stack'}},{status:409})));
 render(<AppProviders><ChannelActions channel={channel}/></AppProviders>);fireEvent.click(screen.getByRole('button',{name:'Reauthenticate'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Recovery has not been confirmed');expect(screen.queryByText('raw synthetic token stack')).not.toBeInTheDocument();expect(projectBusinessHealth(channel).semantic).toBe('err');
});

it('explains automatic session rebuilding without requiring a manual sign-out',()=>{
 act(()=>{useLoginSteps.setState({steps:{qq:{challengeId:'11111111-1111-4111-8111-111111111111',step:'qr',qrPngBase64:null,hint:'QQ_SESSION_STILL_ONLINE'}},progress:{}});});const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);render(<AppProviders><ChannelActions channel={{...channel,state:'login_pending'}}/></AppProviders>);expect(screen.getByText(/QQ is rebuilding the previous session automatically/)).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Sign out'})).not.toBeInTheDocument();expect(screen.queryByRole('heading',{name:'Scan QR code'})).not.toBeInTheDocument();expect(fetcher).not.toHaveBeenCalled();expect(projectBusinessHealth(channel).semantic).toBe('err');
});
