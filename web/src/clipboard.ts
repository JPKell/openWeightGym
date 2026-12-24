/** The clipboard, for every page's Copy buttons. */

/** Copy text; a page not served over HTTPS has no clipboard, so there the older way is used. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const box = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(box);
  box.select();
  document.execCommand('copy');
  box.remove();
}

/** Say "Copied" on a button for a moment. */
export function copied(button: HTMLButtonElement) {
  const was = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = was; }, 1200);
}
