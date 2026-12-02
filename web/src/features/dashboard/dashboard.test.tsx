import {cleanup,render,screen,within} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {afterEach,expect,it,vi} from 'vitest';
import {Dashboard} from './dashboard';
import {useConnection} from '../../realtime/use-admin-socket';
import i18n from '../../i18n';
import {useSession} from '../../stores/session';
import type {BusinessHealth} from '../../api/business-health';
const data={devices:{total:4,online:3,offline:1,paused:0,byLevel:{L1:0,L2:0,L3:1,L4:2,L5:1}},sims:{total:6,ready:5,numberKnown:4,needsReview:1},capability:{smsReady:2,callReady:5,inCall:1},channels:[{platform:'qq',state:'logged_in',paired:true,voiceVerified:false,busy:false,isInbound:true}],alerts:{open:2,critical:1}};
afterEach(()=>{cleanup();vi.unstubAllGlobals();useConnection.getState().setState('disconnected');useSession.getState().setSession(null);});
function setup(){const client=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><MemoryRouter><Dashboard/></MemoryRouter></QueryClientProvider>);}
it('renders fetched metrics and leaves missing channels unknown',async()=>{await i18n.changeLanguage('en');useConnection.getState().setState('connected');vi.stubGlobal('fetch',vi.fn().mockImplementation(()=>Promise.resolve(new Response(JSON.stringify({data}),{status:200}))));setup();const tile=(await screen.findByRole('heading',{name:'Devices online'})).closest('article')!;expect(tile).toHaveTextContent('3/4');expect(screen.queryByText('Signed in')).not.toBeInTheDocument();expect(screen.getAllByText('Business status not observed')).toHaveLength(2);expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0);});
it('does not present old counts as current while disconnected',async()=>{await i18n.changeLanguage('en');useConnection.getState().setState('disconnected');vi.stubGlobal('fetch',vi.fn().mockImplementation(()=>Promise.resolve(new Response(JSON.stringify({data}),{status:200}))));setup();expect(await screen.findByText('Data is stale')).toBeInTheDocument();const tile=screen.getByRole('heading',{name:'Devices online'}).closest('article')!;expect(within(tile).getByText('—')).toBeInTheDocument();expect(tile).not.toHaveTextContent('3');expect(tile).not.toHaveTextContent('4');});
it('uses the same w21 business readback instead of the dashboard raw online flag',async()=>{
 await i18n.changeLanguage('en');useSession.getState().setSession({token:'fixture',username:'synthetic',expiresAt:Date.now()+300_000});useConnection.getState().setState('connected');
 const businessHealth:BusinessHealth={schemaVersion:1,adapter:{transport:'connected'},account:{reportedState:'reported_online',authentication:'reauth_required'},smsCommands:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},smsForwarding:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},evidence:{source:'kernel_response',observedAt:Date.now()-1000,receivedAt:Date.now()-500,expiresAt:Date.now()+60_000,stale:false,reason:'QQ_AUTH_REQUIRED',kernelResult:-10003},delivery:'unobserved',recommendedAction:'reauthenticate'};
 const fetcher=vi.fn(async(url:string)=>Response.json({data:url==='/api/channels'?[{platform:'qq',state:'logged_in',businessHealth}]:url==='/api/dashboard'?data:[]}));vi.stubGlobal('fetch',fetcher);setup();
 expect(await screen.findByText('Blocked · reauthentication required')).toHaveClass('status-err');expect(screen.queryByText('Signed in')).not.toBeInTheDocument();expect(screen.getByText(/w21/)).toBeInTheDocument();
 expect(fetcher.mock.calls.filter(([url])=>url==='/api/channels')).toHaveLength(1);
});
it('shows an error when the dashboard request fails',async()=>{await i18n.changeLanguage('en');vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('offline')));setup();expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load data');});
