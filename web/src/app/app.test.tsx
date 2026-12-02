import {render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {AppProviders} from './providers';
import {AppRouter} from './router';
import {useSession} from '../stores/session';
import {request} from '../api/client';
import {statusSemantic} from '../lib/status-map';
import i18n from '../i18n';
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const installed=()=>response({data:{required:false,phase:'complete',tokenRequired:false}});
beforeEach(async()=>{vi.stubGlobal('WebSocket',class{close(){}});useSession.getState().setSession(null);await i18n.changeLanguage('zh-CN');});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('foundation',()=>{
 it('redirects to login and returns to requested route after mocked authentication',async()=>{
  window.history.pushState({},'','/devices');
  const fetchMock=vi.fn(async(url:string)=>url==='/api/setup/status'?installed():url==='/api/auth/login'?response({data:{token:'test-token',expiresAt:Date.now()+60000,admin:{username:'admin',locale:'zh-CN'}}}):url==='/api/health'?response({data:{adapters:{qq:'unknown',telegram:'unknown'}}}):response({data:[],nextCursor:null}));
  vi.stubGlobal('fetch',fetchMock);render(<AppProviders><AppRouter/></AppProviders>);
  expect(await screen.findByRole('heading',{name:'登录'})).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('用户名'),{target:{value:'admin'}});fireEvent.change(screen.getByLabelText('密码'),{target:{value:'test'}});fireEvent.click(screen.getByRole('button',{name:'登录'}));
  expect(await screen.findByRole('heading',{name:'设备'})).toBeInTheDocument();expect(await screen.findByText('暂无记录')).toBeInTheDocument();expect(window.location.pathname).toBe('/devices');
  expect(fetchMock.mock.calls.some(([url])=>url==='/api/auth/login')).toBe(true);
 });
 it('adds bearer and clears session on 401',async()=>{
  useSession.getState().setSession({token:'temporary',expiresAt:Date.now()+60000,username:'admin'});
  const fetchMock=vi.fn().mockResolvedValue(response({error:{code:'UNAUTHORIZED'}},401));vi.stubGlobal('fetch',fetchMock);
  await expect(request('/api/devices')).rejects.toMatchObject({code:'UNAUTHORIZED'});expect((fetchMock.mock.calls[0][1].headers as Headers).get('Authorization')).toBe('Bearer temporary');expect(useSession.getState().session).toBeNull();
 });
 it('updates language and rejects stale status',async()=>{
  window.history.pushState({},'','/dashboard');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>url==='/api/setup/status'?installed():url==='/api/auth/locale'?response({data:{locale:'en'}}):url==='/api/health'?response({data:{adapters:{qq:'unknown',telegram:'unknown'}}}):url==='/api/dashboard'?response({data:{devices:{total:0,online:0,offline:0,paused:0,byLevel:{}},sims:{total:0,ready:0,numberKnown:0,needsReview:0},capability:{smsReady:0,callReady:0,inCall:0},channels:[],alerts:{open:0,critical:0}}}):response({data:[],nextCursor:null})));
  useSession.getState().setSession({token:'temporary',expiresAt:Date.now()+60000,username:'admin'});render(<AppProviders><AppRouter/></AppProviders>);
  fireEvent.change(await screen.findByLabelText('界面语言'),{target:{value:'en'}});await waitFor(()=>expect(document.documentElement.lang).toBe('en'));expect(statusSemantic('device','online',true)).not.toBe('ok');
 });
});
