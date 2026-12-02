import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SmsForwardingStatus } from './sms';
import { readSmsForwardProjection, type SmsForwardProjection } from '../../api/endpoints';
import i18n from '../../i18n';
const result=(state:SmsForwardProjection['state']='accepted'):SmsForwardProjection=>({schemaVersion:1,state,reason:state==='accepted'?'accepted':state==='rejected'?'auth_failed':'transport_unknown',stage:'settled',settledAt:'2026-12-02T13:09:16.000Z',noRetry:true});
beforeEach(async()=>{await i18n.changeLanguage('en');});afterEach(cleanup);
it('describes upstream acceptance without claiming delivery and contains no retry action',()=>{
 render(<SmsForwardingStatus forwarding={{qq:result(),telegram:null}}/>);fireEvent.click(screen.getByText('Platform forwarding results'));
 expect(screen.getByText('Upstream accepted; delivery unconfirmed')).toBeInTheDocument();
 expect(screen.getByText('Upstream accepted; delivery unconfirmed')).not.toHaveClass('status-ok');
 expect(screen.getByText('Forwarding not observed (not queued)')).toBeInTheDocument();
 expect(screen.getByText(/No automatic retry/)).toBeInTheDocument();expect(screen.queryByRole('button')).not.toBeInTheDocument();
 expect(document.querySelector('time')).toHaveAttribute('datetime','2026-12-02T13:09:16.000Z');
});
it.each([undefined,{qq:null,telegram:null}])('treats old NULL as unobserved, never pending or sent',forwarding=>{
 render(<SmsForwardingStatus forwarding={forwarding}/>);fireEvent.click(screen.getByText('Platform forwarding results'));
 expect(screen.getAllByText('Forwarding not observed (not queued)')).toHaveLength(2);
 expect(screen.queryByText(/pending|^sent$|^delivered$|in progress/i,{selector:'.status'})).not.toBeInTheDocument();
});
it('separates an explicit rejection from an unknown handoff and only renders fixed reasons',()=>{
 const qq={...result('rejected'),reason:'raw token stack trace'} as unknown as SmsForwardProjection;
 render(<SmsForwardingStatus forwarding={{qq,telegram:result('unknown')}}/>);fireEvent.click(screen.getByText('Platform forwarding results'));
 expect(screen.getByText('Upstream rejected this request')).toHaveClass('status-err');expect(screen.getByText('Handoff outcome unknown')).toBeInTheDocument();
 expect(screen.getByText('No verified reason')).toBeInTheDocument();expect(screen.queryByText('raw token stack trace')).not.toBeInTheDocument();
});
it('keeps prepared admission unobserved and malformed future states unknown',()=>{
 expect(readSmsForwardProjection({schemaVersion:1,state:'not_observed',reason:null,stage:'admission',settledAt:null,noRetry:true})).toMatchObject({state:'not_observed',stage:'admission'});
 expect(readSmsForwardProjection({schemaVersion:2,state:'accepted',noRetry:true})).toMatchObject({state:'unknown'});
 expect(readSmsForwardProjection({schemaVersion:1,state:'accepted',noRetry:false})).toMatchObject({state:'unknown'});
});
it.each(['zh-CN','zh-HK','en','ru'])('has complete translated state/reason/stage labels in %s',async lang=>{
 await i18n.changeLanguage(lang);const {container}=render(<SmsForwardingStatus forwarding={{qq:result(),telegram:result('unknown')}}/>);
 fireEvent.click(screen.getByText(i18n.t('smsForwarding.title')));expect(container.textContent).not.toContain('smsForwarding.');expect(within(container).getByText(i18n.t('smsForwarding.state.accepted'))).toBeInTheDocument();
});
