import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import type { Channel } from '../../api/management';
import type { BusinessHealth } from '../../api/business-health';
import { channelFeatureStatus } from '../../api/channel-features';
import i18n from '../../i18n';
import { ChannelFeatureStatuses } from './channels';
const businessHealth = (): BusinessHealth => ({schemaVersion:1,adapter:{transport:'connected'},account:{reportedState:'reported_online',authentication:'reauth_required'},smsCommands:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},smsForwarding:{state:'blocked',reason:'QQ_AUTH_REQUIRED'},evidence:{source:'kernel_response',observedAt:Date.now()-1000,receivedAt:Date.now()-500,expiresAt:Date.now()+60_000,stale:false,kernelResult:-10003,reason:'QQ_AUTH_REQUIRED'},delivery:'unobserved',recommendedAction:'reauthenticate'});
const channel: Channel = {
  platform:'qq',state:'logged_in',alias:null,voiceVerified:true,isInbound:false,pairedUser:null,
  featureReadback:{adapterReachability:'reachable',accountLogin:'logged_in',pairing:'not_paired',pairingIssue:'local_ready',smsCommands:'local_ready',smsForwarding:'local_ready',alertPush:'unsupported',voice:'disabled_unverified'},
};
beforeEach(async()=>{await i18n.changeLanguage('en');});afterEach(cleanup);
const panel=(row:Channel,stale=false)=><I18nextProvider i18n={i18n}><ChannelFeatureStatuses channel={row} stale={stale}/></I18nextProvider>;
it('keeps IPC/online reports separate from blocked authentication and lane results',()=>{
 const {rerender}=render(panel({...channel,businessHealth:businessHealth()}));
 expect(screen.getByText('IPC connected')).toBeInTheDocument();expect(screen.getByText('Account reports online (not authentication proof)')).toHaveClass('status-unk');
 expect(screen.getByText('Reauthentication required')).toHaveClass('status-err');expect(screen.getAllByText('Blocked')).toHaveLength(2);expect(screen.getByText('Delivery not observed')).toBeInTheDocument();
 expect(screen.getByText('Kernel result -10003')).toBeInTheDocument();
 rerender(panel({...channel,businessHealth:businessHealth()},true));
 expect(screen.getByText('Reauthentication required')).toHaveClass('status-err');expect(screen.getAllByText(/QQ rejected authentication/)).toHaveLength(3);expect(screen.getByText(/Current observation is stale/)).toBeInTheDocument();
});
it('renders legacy business evidence unknown rather than trusting local_ready or raw logged_in',()=>{
 render(panel(channel));expect(screen.getByText('IPC not observed')).toBeInTheDocument();expect(screen.getByText('Authentication not verified')).toBeInTheDocument();
 expect(screen.getAllByText('Not observed')).toHaveLength(2);expect(screen.queryByText('Reported signed in')).not.toBeInTheDocument();
 expect(screen.getByText('Local prerequisites met')).toBeInTheDocument();
 expect(channelFeatureStatus({accountLogin:'local_ready'},'accountLogin')).toBe('unknown');expect(channelFeatureStatus({voice:'local_ready'},'voice')).toBe('unknown');
});
