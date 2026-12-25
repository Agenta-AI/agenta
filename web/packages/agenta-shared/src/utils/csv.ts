/** Keep formula-like text literal when a spreadsheet opens the CSV. */
export const quoteCsvCell = (text: string): string =>
    /^\s*[=+\-@\t\r＝＋－＠]/.test(text) ? `'${text}` : text
