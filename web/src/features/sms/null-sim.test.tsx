import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import { AppRouter } from '../../app/router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SmsPage } from './sms';
import { useSession } from '../../stores/session';
import i18n from '../../i18n';
beforeEach(()=>{
  vi.stubGlobal('WebSocket', class { close() {} });
  useSession.getState().setSession({username:'admin',token:'fake',expiresAt:Date.now()+60000});
});
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();useSession.getState().setSession(null);});
const respond = (data:unknown, nextCursor:string|null=null) => new Response(JSON.stringify({data,nextCursor}),{status:200});
function summary(simId:string|null) {
  return { key:['dev',simId,'123'].join(':'),deviceId:'dev',simId,peer:'123',lastBody:'preview',lastAt:0,lastDirection:'in' };
}
function inbound(body:string, simId:string|null=null) {
  return {id:'msg',deviceId:'dev',simId,direction:'in',peer:'123',body,occurredAt:0,task:null};
}
function historyRead(url:string, simId:string|null) {
  if(url === '/api/setup/status') return respond({required:false,phase:'complete',tokenRequired:false});
  if(url.startsWith('/api/sms/thread?')) return respond(summary(simId));
  if(url.startsWith('/api/sms/threads?')) return respond([summary(simId)]);
}

it('reads a null SIM conversation without mixing SIMs or assuming a reply SIM',async()=>{
  await i18n.changeLanguage('en');
  useSession.getState().setSession({token:'fake',expiresAt:Date.now()+60000,username:'admin'});
  window.history.pushState({},'','/sms/dev%3A%3A123');
  const fetchMock=vi.fn().mockImplementation((url:string)=>Promise.resolve(historyRead(url,null) ?? (url.startsWith('/api/devices/') ? respond({id:'dev',enabled:true,paused:false,sims:[]}) : respond([{...inbound('No SIM message'),telegramForwardState:'unknown'}]))));
  vi.stubGlobal('fetch',fetchMock);
  render(<AppProviders><AppRouter/></AppProviders>);
  const message = (await screen.findByText('No SIM message')).closest('li');
  expect(message).toHaveClass('sms-message--in');
  fireEvent.click(screen.getByText('Platform forwarding results'));
  expect(message).toHaveTextContent('Forwarding not observed (not queued)');
  expect(screen.getAllByText(/Unknown SIM association/).length).toBeGreaterThan(0);
  const url = new URL(String(fetchMock.mock.calls.find(([u])=>String(u).startsWith('/api/sms?'))?.[0]),'http://localhost');
  expect(url.searchParams.get('simId')).toBe('null');
  expect(screen.queryByRole('button',{name:'Send message'})).not.toBeInTheDocument();
});

it.each([true,false])('only exposes reply when the SIM is currently present: %s',async(active)=>{
  await i18n.changeLanguage('en');
  const {useConnection}=await import('../../realtime/use-admin-socket');
  useConnection.getState().setState('connected');
  useSession.getState().setSession({token:'fake',expiresAt:Date.now()+60000,username:'admin'});
  window.history.pushState({},'','/sms/dev%3Asim%3A123');
  const fetchMock=vi.fn().mockImplementation((url:string)=>{
    return Promise.resolve(historyRead(url,'sim') ?? respond(url.startsWith('/api/devices/') ? {id:'dev',enabled:true,paused:false,sims:active?[{id:'sim',state:'ready'}]:[]} : [inbound('Historical message','sim')]));
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/sms/dev%3Asim%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText('Historical message')).toBeInTheDocument();
  if(active) { expect(await screen.findByText(/SIM readiness is unknown or out of date/)).toBeInTheDocument(); expect(screen.getByRole('button',{name:'Send message'})).toBeInTheDocument(); }
  else expect(await screen.findByText('Sending is unavailable until the current device and SIM are verified as active and ready.')).toBeInTheDocument();
  useConnection.getState().setState('disconnected');
});

it('fails closed when the current device SIM collection is malformed',async()=>{
  await i18n.changeLanguage('en');
  vi.stubGlobal('fetch',vi.fn().mockImplementation((url:string)=>{
    return Promise.resolve(historyRead(url,'sim') ?? respond(url.startsWith('/api/devices/') ? {id:'dev',enabled:true,paused:false,sims:{}} : [inbound('Message retained','sim')]));
  }));
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/sms/dev%3Asim%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText('Message retained')).toBeInTheDocument();
  expect(await screen.findByText('Sending is unavailable until the current device and SIM are verified as active and ready.')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Send message'})).toBeDisabled();
});

it('requires an explicit current SIM to reply to an unassigned message',async()=>{
 await i18n.changeLanguage('en');
 const mock=vi.fn().mockImplementation((url:string,opts?:RequestInit)=>{
  if(opts?.method==='POST') return Promise.resolve(new Response(JSON.stringify({data:{id:'out',simId:'chosen',body:'Reply',peer:'123',direction:'out',deviceId:'dev',occurredAt:1,task:{id:'task',state:'queued',updatedAt:1}}}),{status:200}));
  return Promise.resolve(historyRead(url,null) ?? respond(url.startsWith('/api/devices/') ? {id:'dev',name:'Gateway',enabled:true,paused:false,sims:[{id:'chosen',slot:0,state:'ready',number:'111',lastSeenAt:Date.now()},{id:'locked',slot:1,state:'locked',number:'222'}]} : [inbound('Original message')]));
 });
 vi.stubGlobal('fetch',mock);
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/sms/dev%3A%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
 expect(await screen.findByText('Original message')).toBeInTheDocument();
 expect(screen.getByText(/The receiving SIM is unknown/)).toBeInTheDocument();
 const selector=await screen.findByLabelText('Sending SIM');
 expect(selector).toHaveValue('');
 expect(screen.queryByRole('option',{name:/locked/})).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Send message'})).not.toBeInTheDocument();
 fireEvent.change(selector,{target:{value:'chosen'}});
 fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Reply'}});
 fireEvent.click(screen.getByRole('button',{name:'Send message'}));
 await waitFor(()=>expect(mock.mock.calls.some(([url,opts])=>url==='/api/sms' && opts?.method==='POST')).toBe(true));
 const sent=mock.mock.calls.find(([url,opts])=>url==='/api/sms' && opts?.method==='POST');
 expect(JSON.parse(String(sent?.[1]?.body))).toEqual({simId:'chosen',to:'123',body:'Reply'});
 expect(mock.mock.calls.some(([url])=>String(url).startsWith('/api/sms?') && new URL(String(url),'http://localhost').searchParams.get('simId')==='null')).toBe(true);
 expect(mock.mock.calls.some(([url])=>String(url)==='/api/devices/dev')).toBe(true);
});

it('keeps draft during verification and requires reselection after SIM disappears',async()=>{
 await i18n.changeLanguage('en');
 let sims=[{id:'sim',slot:0,state:'ready',number:'111'}]; let release:((value:Response)=>void)|undefined; let delayed=false;
 const reply=()=>new Response(JSON.stringify({data:{id:'dev',name:'Gateway',enabled:true,paused:false,sims}}),{status:200});
 vi.stubGlobal('fetch',vi.fn().mockImplementation((url:string)=>{
  if(url.startsWith('/api/devices/')) return delayed ? new Promise<Response>(resolve=>{release=resolve;}) : Promise.resolve(reply());
  return Promise.resolve(historyRead(url,null) ?? respond([inbound('Inbound')]));
 }));
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/sms/dev%3A%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
 const select=await screen.findByLabelText('Sending SIM'); fireEvent.change(select,{target:{value:'sim'}});
 fireEvent.change(screen.getByLabelText('Message'),{target:{value:'draft'}});
 delayed=true; void client.invalidateQueries({queryKey:['devices','sms-eligibility','dev']});
 await waitFor(()=>expect(release).toBeDefined()); expect(screen.getByLabelText('Message')).toHaveValue('draft'); expect(screen.getByRole('button',{name:'Send message'})).toBeDisabled();
 sims=[]; release!(reply()); await waitFor(()=>expect(select).toHaveValue('')); expect(screen.getByLabelText('Message')).toHaveValue('draft');
 delayed=false; sims=[{id:'sim',slot:0,state:'ready',number:'111'}]; await client.invalidateQueries({queryKey:['devices','sms-eligibility','dev']});
 await screen.findByRole('option',{name:/111/}); expect(select).toHaveValue(''); expect(screen.getByRole('button',{name:'Send message'})).toBeDisabled();
});

it('retains uncertain send and locks SIM through a failed messages refresh',async()=>{
 await i18n.changeLanguage('en'); let messageReads=0;
 const mock=vi.fn().mockImplementation((url:string,opts?:RequestInit)=>{
  if(opts?.method==='POST') return Promise.reject(new Error('network'));
  if(url.startsWith('/api/devices/')) return Promise.resolve(new Response(JSON.stringify({data:{id:'dev',name:'Gateway',enabled:true,paused:false,sims:[{id:'sim',slot:0,state:'ready',number:'111'}]}}),{status:200}));
  const history = historyRead(url,null); if(history) return Promise.resolve(history);
  if(++messageReads>1) return Promise.resolve(new Response(JSON.stringify({error:{code:'FAIL'}}),{status:500}));
  return Promise.resolve(respond([inbound('Inbound')]));
 });
 vi.stubGlobal('fetch',mock); const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/sms/dev%3A%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
 const selector=await screen.findByLabelText('Sending SIM'); fireEvent.change(selector,{target:{value:'sim'}});
 fireEvent.change(screen.getByLabelText('Message'),{target:{value:'hello'}}); fireEvent.click(screen.getByRole('button',{name:'Send message'}));
 expect((await screen.findAllByText(/The result may be unknown/)).length).toBeGreaterThan(0); expect(selector).toBeDisabled(); expect(screen.getAllByLabelText('Message').every(field=>field instanceof HTMLTextAreaElement && field.value==='hello')).toBe(true);
 await client.invalidateQueries({queryKey:['sms','thread','dev::123']});
 expect(await screen.findByText('Unable to load data. Try again later.')).toBeInTheDocument(); expect(screen.getAllByLabelText('Message').every(field=>field instanceof HTMLTextAreaElement && field.value==='hello')).toBe(true);
 fireEvent.click(screen.getAllByRole('button',{name:'Resume pending message'})[0]); await waitFor(()=>expect(mock.mock.calls.filter(([url,opts])=>url==='/api/sms' && opts?.method==='POST')).toHaveLength(2));
 const sends=mock.mock.calls.filter(([url,opts])=>url==='/api/sms' && opts?.method==='POST'); expect(sends[0][1].headers.get('Idempotency-Key')).toBe(sends[1][1].headers.get('Idempotency-Key'));
});

it.each(['revoked','retired'])('opens an old thread without paging the list; %s history cannot authorize a submit',async(kind)=>{
  await i18n.changeLanguage('en');
  const peer='fixture:literal%2F/path?+#';
  const key=['dev','sim',peer].join(':');
  const at=1_700_000_000_000;
  const thread={...summary('sim'),key,peer,device:{id:'dev',name:'Historical fixture',revoked:kind==='revoked'},sim:{id:'sim',deviceId:'dev',slot:1,number:'+12025550101',retired:kind==='retired'}};
  const requests=vi.fn(async(url:string, options?:RequestInit)=>{
    expect(options?.method).toBe('GET');
    if(url.startsWith('/api/sms/threads?')) return respond([], 'unread-next-page');
    if(url.startsWith('/api/sms/thread?')) return respond(thread);
    if(url.startsWith('/api/sms?')) return respond([{...inbound('Long-retained message','sim'),peer,occurredAt:at,direction:'out',task:{state:'queued',updatedAt:at}}]);
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch',requests);
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/sms/'+encodeURIComponent(key)]}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  const message=(await screen.findByText('Long-retained message')).closest('li');
  expect(message).toHaveClass('sms-message--out');
  expect(message?.querySelector('time')).toHaveAttribute('datetime',new Date(at).toISOString());
  expect(screen.getByText(/Historical fixture/)).toBeInTheDocument();
  expect(screen.getByText(/Slot 2/)).toHaveTextContent('+12025550101');
  expect(screen.getByText(kind==='revoked' ? /Revoked device/ : /Retired SIM/)).toBeInTheDocument();
  expect(await screen.findByRole('button',{name:'Send message'})).toBeDisabled();
  const calls=requests.mock.calls.map(([url,opts])=>({url:new URL(url,'http://localhost'),opts}));
  expect(calls.filter(({url})=>url.pathname==='/api/sms/threads').map(({url})=>url.search)).toEqual(['?limit=50']);
  const direct=calls.find(({url})=>url.pathname==='/api/sms/thread');
  expect(direct?.url.searchParams.get('threadKey')).toBe(key);
  expect(direct?.opts?.cache).toBe('no-store');
  expect(Object.fromEntries(calls.find(({url})=>url.pathname==='/api/sms')!.url.searchParams)).toEqual({deviceId:'dev',simId:'sim',peer,limit:'50'});
  expect(calls.some(({url,opts})=>url.pathname.startsWith('/api/devices/') || opts?.method!=='GET')).toBe(false);
});

it('does not accept another device or SIM in the response for an exact thread',async()=>{
  await i18n.changeLanguage('en');
  const requests=vi.fn(async(url:string)=>historyRead(url,null) ?? (url.startsWith('/api/sms?') ? respond([{...inbound('Wrong owner'),deviceId:'other',simId:'other'}]) : respond({id:'dev',enabled:true,paused:false,sims:[]})));
  vi.stubGlobal('fetch',requests);
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter initialEntries={['/sms/dev%3A%3A123']}><Routes><Route path="/sms/:threadKey" element={<SmsPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load data');
  expect(screen.queryByText('Wrong owner')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Sending SIM')).not.toBeInTheDocument();
});