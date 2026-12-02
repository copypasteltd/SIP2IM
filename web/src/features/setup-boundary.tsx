import {useEffect,useState} from 'react';
import {Navigate,Outlet,useLocation} from 'react-router-dom';
/** Read-only startup routing. Failed status is never permission to install. */
export function SetupBoundary(){
 const location=useLocation();const [state,setState]=useState<'loading'|'normal'|'setup'|'error'>('loading');const [attempt,setAttempt]=useState(0);
 useEffect(()=>{const abort=new AbortController();let live=true;const timer=setTimeout(()=>abort.abort(),8000);
 void fetch('/api/setup/status',{cache:'no-store',signal:abort.signal}).then(async r=>{if(r.status===404){if(live)setState('normal');return;}if(!r.ok)throw new Error();const data=(await r.json())?.data;if(typeof data?.required!=='boolean'||!['ready','installing','complete','blocked'].includes(data.phase))throw new Error();if(live)setState(data.required?'setup':'normal');}).catch(()=>{if(live)setState('error');}).finally(()=>clearTimeout(timer));return()=>{live=false;clearTimeout(timer);abort.abort();};},[attempt]);
 if(state==='setup')return <Navigate to="/setup" replace state={{from:location.pathname}}/>;
 if(state==='loading')return <main className="login" aria-busy="true"><h1>SIP2IM</h1><p role="status">正在检查安装状态 / Checking installation…</p></main>;
 if(state==='error')return <main className="login"><h1>SIP2IM</h1><p role="alert">无法读取安装状态。请检查服务连接后重试。<br/>Could not read installation status. Check the service connection.</p><button type="button" onClick={()=>{setState('loading');setAttempt(x=>x+1);}}>重试 / Retry</button><p><a href="/install-guide">安装指南 / Installation guide</a></p></main>;
 return <Outlet/>;
}
