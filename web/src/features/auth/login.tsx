import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { languages } from '../../i18n';
import { useSession } from '../../stores/session';

type LoginError = 'auth.locked' | 'auth.invalid' | 'auth.failed';
type LockWindow = {username:string;deadline:number};
function retryAfter(error:ApiError):number|null {
  const details=error.details;
  if(!details||typeof details!=='object'||!('retryAfterMs' in details))return null;
  const ms=details.retryAfterMs;
  return typeof ms==='number'&&Number.isSafeInteger(ms)&&ms>0&&ms<=900_000?ms:null;
}

export function Login() {
  const {t,i18n}=useTranslation();
  const navigate=useNavigate(),location=useLocation();
  const [username,setUsername]=useState(''),[password,setPassword]=useState('');
  const [error,setError]=useState<{ key:LoginError; username:string }|null>(null);
  const [busy,setBusy]=useState(false),[lock,setLock]=useState<LockWindow|null>(null),[seconds,setSeconds]=useState(0);
  const setSession=useSession(state=>state.setSession),notice=useSession(state=>state.notice);
  const inFlight=useRef(false), mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(!lock)return;
    const update=()=>{
      const remaining=Math.max(0,Math.ceil((lock.deadline-performance.now())/1000));
      setSeconds(remaining);
      if(!remaining){
        setLock(current=>current===lock?null:current);
        setError(current=>current?.key==='auth.locked'&&current.username===lock.username?null:current);
      }
    };
    update();
    const timer=window.setInterval(update,250);
    return()=>window.clearInterval(timer);
  },[lock]);

  async function submit(event:FormEvent) {
    event.preventDefault();
    if(inFlight.current||(lock?.username===username&&performance.now()<lock.deadline))return;
    const version=useSession.getState().version, attempted=username;
    const current=()=>mounted.current&&useSession.getState().version===version;
    inFlight.current=true;setBusy(true);setError(null);
    try {
      const {data}=await api.login(attempted,password);
      if(!current())return;
      if(typeof data?.token!=='string'||!data.token||!Number.isFinite(data.expiresAt)||data.expiresAt<=Date.now()||typeof data.admin?.username!=='string')throw new ApiError('INVALID_RESPONSE',200);
      const locale=languages.find(value=>value===data.admin.locale);
      setSession({token:data.token,expiresAt:data.expiresAt,username:data.admin.username});
      if(locale)void i18n.changeLanguage(locale).catch(()=>{});
      setPassword('');
      const from=(location.state as {from?:unknown}|null)?.from;
      void navigate(typeof from==='string'&&from.startsWith('/')&&!from.startsWith('//')&&!from.includes('\\')?from:'/dashboard',{replace:true});
    } catch(cause) {
      if(!current())return;
      const locked=cause instanceof ApiError&&cause.status===423&&cause.code==='LOGIN_LOCKED';
      if(locked&&cause instanceof ApiError){
        const delay=retryAfter(cause);
        if(delay!==null){setSeconds(Math.ceil(delay/1000));setLock({username:attempted,deadline:performance.now()+delay});}
      }
      setError({username:attempted,key:locked?'auth.locked':cause instanceof ApiError&&cause.status===401?'auth.invalid':'auth.failed'});
    } finally {
      inFlight.current=false;
      if(mounted.current)setBusy(false);
    }
  }
  const count=lock?.username===username?seconds:0;
  return <main className="login"><h1>{t('login')}</h1>
    {notice&&<p role={notice==='logout-unconfirmed'?'alert':'status'}>{t(notice==='logout-unconfirmed'?'auth.logoutUnconfirmed':'auth.passwordChanged')}</p>}
    <label className="field">{t('language')}<select value={i18n.language} onChange={e=>{void i18n.changeLanguage(e.target.value);}}>
      <option value="zh-CN">简体中文</option><option value="zh-HK">繁體中文（香港）</option><option value="en">English</option><option value="ru">Русский</option>
    </select></label>
    <form onSubmit={event=>{void submit(event);}}>
      <label className="field">{t('auth.username')}<input autoComplete="username" disabled={busy} required value={username} onChange={e=>{setUsername(e.target.value);setError(null);}}/></label>
      <label className="field">{t('auth.password')}<input type="password" autoComplete="current-password" disabled={busy} required value={password} onChange={e=>setPassword(e.target.value)}/></label>
      {error?.username===username&&<p role="alert" className="form-error">{t(error.key)}</p>}
      {count>0&&<p>{t('auth.retryIn',{count})}</p>}
      <button className="button" disabled={busy||count>0}>{busy?t('auth.signingIn'):t('login')}</button>
    </form></main>;
}
