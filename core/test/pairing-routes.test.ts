import {createHash} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import {registerChannelRoutes,type PairingIssuer} from '../src/channels/routes.js';
import type {SettingsService} from '../src/settings/service.js';

it('issues Telegram codes only from an authenticated explicit request with a currently enabled issuer',async()=>{
  const issued={code:'00001234',expiresAt:123456};
  const issue=vi.fn<PairingIssuer['issue']>(async()=>issued);
  const issuer:PairingIssuer={available:platform=>platform==='telegram',issue};
  const app=Fastify(),headers={authorization:'Bearer fixture'};
  registerChannelRoutes(app,{} as SettingsService,{pairedUser:async()=>null,revokePairedUser:async()=>{}},
    async token=>token==='fixture'?'admin':null,issuer);
  try {
    expect((await app.inject({method:'POST',url:'/api/channels/telegram/pairing-code'})).statusCode).toBe(401);
    expect((await app.inject({method:'POST',url:'/api/channels/qq/pairing-code',headers})).statusCode).toBe(409);
    expect((await app.inject({method:'POST',url:'/api/channels/telegram/pairing-code',headers,payload:{accountId:'7'}})).statusCode).toBe(400);
    const ready=await app.inject({url:'/api/channels/telegram/pairing-availability',headers});
    expect(ready.json()).toEqual({data:{available:true}});
    expect(ready.headers['cache-control']).toBe('no-store');
    expect((await app.inject({url:'/api/channels/qq/pairing-availability',headers})).json()).toEqual({data:{available:false}});
    expect(issue).not.toHaveBeenCalled();
    const response=await app.inject({method:'POST',url:'/api/channels/telegram/pairing-code',headers});
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({data:issued});
    expect(issue).toHaveBeenCalledExactlyOnceWith('telegram',{actor:'admin',tokenHash:createHash('sha256').update('fixture').digest()});
  }finally{await app.close();}
});
