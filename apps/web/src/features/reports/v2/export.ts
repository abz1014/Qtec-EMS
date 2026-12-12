/** Byte-order mark: first in the file so Excel reads UTF-8. */
const BOM = String.fromCharCode(0xfeff);

/** A U+FEFF inside a cell is invisible and upsets Excel's BOM sniffing: it is written as the text `\uFEFF`. */
export const escapeBom = (text: string): string => text.split(BOM).join('\\uFEFF');

/** Download a text file (CSV by default). The BOM keeps Excel reading UTF-8. Shared by the v2 reports entries. */
export function downloadText(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([BOM, escapeBom(text)], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
