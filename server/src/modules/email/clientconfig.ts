/** Mail-client configuration: connection settings JSON, Thunderbird autoconfig, Outlook autodiscover, Apple .mobileconfig. */
import { randomUUID } from 'node:crypto';
import { escapeHtml } from '../../core/notify.ts';
import { mailServerHost } from './service.ts';

export interface ClientSettings {
  address: string;
  username: string;
  domain: string;
  hostname: string;
  alternative_hostname: string;
  imap: { host: string; port: number; security: 'SSL/TLS'; starttls_port: number };
  pop3: { host: string; port: number; security: 'SSL/TLS'; starttls_port: number };
  smtp: { host: string; port: number; security: 'SSL/TLS'; starttls_port: number };
  authentication: 'normal password';
  note: { id: string; en: string };
}

export function clientSettings(address: string): ClientSettings {
  const domain = address.split('@')[1] ?? '';
  const host = mailServerHost();
  return {
    address,
    username: address,
    domain,
    hostname: host,
    alternative_hostname: `mail.${domain}`,
    imap: { host, port: 993, security: 'SSL/TLS', starttls_port: 143 },
    pop3: { host, port: 995, security: 'SSL/TLS', starttls_port: 110 },
    smtp: { host, port: 465, security: 'SSL/TLS', starttls_port: 587 },
    authentication: 'normal password',
    note: {
      id: 'Nama pengguna adalah alamat email lengkap. Gunakan kata sandi kotak surat. Disarankan IMAP agar email tersinkron di semua perangkat.',
      en: 'The username is the full e-mail address, the password is the mailbox password. IMAP is recommended so mail stays in sync across devices.',
    },
  };
}

const x = escapeHtml;

/** Mozilla Thunderbird "ISP database" autoconfig (config-v1.1.xml). `address` may be a template when unknown. */
export function thunderbirdXml(domain: string, address = '%EMAILADDRESS%'): string {
  const s = clientSettings(`user@${domain}`);
  const user = address === '%EMAILADDRESS%' ? '%EMAILADDRESS%' : x(address);
  return `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="${x(domain)}">
    <domain>${x(domain)}</domain>
    <displayName>${x(domain)} Email</displayName>
    <displayShortName>${x(domain)}</displayShortName>
    <incomingServer type="imap">
      <hostname>${x(s.imap.host)}</hostname>
      <port>${s.imap.port}</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>${user}</username>
    </incomingServer>
    <incomingServer type="pop3">
      <hostname>${x(s.pop3.host)}</hostname>
      <port>${s.pop3.port}</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>${user}</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>${x(s.smtp.host)}</hostname>
      <port>${s.smtp.port}</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>${user}</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>
`;
}

/** Microsoft Outlook autodiscover response (POXML). */
export function outlookXml(address: string): string {
  const s = clientSettings(address);
  const proto = (type: string, host: string, port: number) => `
      <Protocol>
        <Type>${type}</Type>
        <Server>${x(host)}</Server>
        <Port>${port}</Port>
        <DomainRequired>off</DomainRequired>
        <LoginName>${x(address)}</LoginName>
        <SPA>off</SPA>
        <SSL>on</SSL>
        <AuthRequired>on</AuthRequired>
      </Protocol>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/responseschema/2006">
  <Response xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a">
    <Account>
      <AccountType>email</AccountType>
      <Action>settings</Action>${proto('IMAP', s.imap.host, s.imap.port)}${proto('POP3', s.pop3.host, s.pop3.port)}${proto('SMTP', s.smtp.host, s.smtp.port)}
    </Account>
  </Response>
</Autodiscover>
`;
}

/** Apple Mail / iOS configuration profile. The password is intentionally left out: the device asks for it. */
export function mobileconfig(address: string, displayName: string): string {
  const s = clientSettings(address);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>EmailAccountDescription</key><string>${x(address)}</string>
      <key>EmailAccountName</key><string>${x(displayName)}</string>
      <key>EmailAccountType</key><string>EmailTypeIMAP</string>
      <key>EmailAddress</key><string>${x(address)}</string>
      <key>IncomingMailServerAuthentication</key><string>EmailAuthPassword</string>
      <key>IncomingMailServerHostName</key><string>${x(s.imap.host)}</string>
      <key>IncomingMailServerPortNumber</key><integer>${s.imap.port}</integer>
      <key>IncomingMailServerUseSSL</key><true/>
      <key>IncomingMailServerUsername</key><string>${x(address)}</string>
      <key>OutgoingMailServerAuthentication</key><string>EmailAuthPassword</string>
      <key>OutgoingMailServerHostName</key><string>${x(s.smtp.host)}</string>
      <key>OutgoingMailServerPortNumber</key><integer>${s.smtp.port}</integer>
      <key>OutgoingMailServerUseSSL</key><true/>
      <key>OutgoingMailServerUsername</key><string>${x(address)}</string>
      <key>OutgoingPasswordSameAsIncomingPassword</key><true/>
      <key>PayloadDescription</key><string>Konfigurasi email ${x(address)}</string>
      <key>PayloadDisplayName</key><string>${x(address)}</string>
      <key>PayloadIdentifier</key><string>id.krevia.mail.${x(address.replace(/[^a-z0-9]/gi, '.'))}.account</string>
      <key>PayloadType</key><string>com.apple.mail.managed</string>
      <key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>SMIMEEnabled</key><false/>
    </dict>
  </array>
  <key>PayloadDescription</key><string>Pengaturan email untuk ${x(address)}</string>
  <key>PayloadDisplayName</key><string>Email ${x(address)}</string>
  <key>PayloadIdentifier</key><string>id.krevia.mail.${x(address.replace(/[^a-z0-9]/gi, '.'))}</string>
  <key>PayloadOrganization</key><string>Krevia</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
}
