// Paragraphs of a stored message for display (flag INBOX_READABLE): blank lines (also lines holding only spaces)
// separate paragraphs, single line breaks stay inside one, and leading/trailing blank lines are dropped. Display
// only: the stored text, sending and the AI never use this.
export function messageParagraphs(text: string): string[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t\u00a0]*\n+/)
    .map(block => block.split('\n').map(line => line.replace(/[ \t\u00a0]+$/, '')))
    .map(lines => { while (lines.length && !lines[0]!.trim()) lines.shift(); while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop(); return lines; })
    .filter(lines => lines.length > 0);
}
