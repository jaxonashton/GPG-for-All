// Wording shared by the email page and the settings page.
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing runs or loads
  doc.querySelectorAll('script, style').forEach((n) => n.remove());
  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}
