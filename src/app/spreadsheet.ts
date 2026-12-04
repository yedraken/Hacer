// Spreadsheet export: download (Windows / web) or share (Android), or copy as a table.
import { platform } from '../adapters/platform';
import { tasksToRows, toCsv, toTsv, type CsvFormat, type Task } from '../core';

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'Hacer';

export async function exportCsv(tasks: Task[], name: string, format: CsvFormat = 'spreadsheet'): Promise<void> {
  const csv = toCsv(tasksToRows(tasks, format));
  const file = `${safeName(name)}${format === 'todoist' ? ' (Todoist)' : ''} ${new Date().toISOString().slice(0, 10)}.csv`;
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.shareFile({ name: file, mime: 'text/csv', content: csv });
    return;
  }
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: file });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/** Tab-separated rows on the clipboard: paste straight into Google Sheets, Excel or Numbers. */
export async function copyAsTable(tasks: Task[]): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(toTsv(tasksToRows(tasks)));
    return true;
  } catch {
    return false;
  }
}
