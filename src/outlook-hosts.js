// Where Outlook on the web lives: Outlook.com and Hotmail first, then the
// addresses Microsoft 365 work and school accounts use.
export const OUTLOOK_HOSTS = ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'];
export const OUTLOOK_ORIGINS = OUTLOOK_HOSTS.map((host) => `https://${host}/*`);
