// Where Outlook on the web lives: Outlook.com, Hotmail and Live accounts share
// one address, and Microsoft 365 work and school accounts use the others. They're
// two choices in settings, because people at work don't call their mail Outlook.
export const OUTLOOK_COM_HOSTS = ['outlook.live.com'];
export const MICROSOFT365_HOSTS = ['outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'];
export const OUTLOOK_HOSTS = [...OUTLOOK_COM_HOSTS, ...MICROSOFT365_HOSTS];
