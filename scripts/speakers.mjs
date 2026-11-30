// Parsing helpers for speaker counts in English Wikipedia {{Infobox language}}.

const MULT = { thousand: 1e3, million: 1e6, billion: 1e9, crore: 1e7, lakh: 1e5 };
export function cleanWikitext(s) {
  return s
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[\s\S]*?<\/ref>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{\s*(?:circa|c\.|ca|approx|approximately)\s*\}\}/gi, '')
    .replace(/\{\{\s*(?:circa|c\.|ca|approx|approximately)\s*\|([^|}]*)\}\}/gi, '\u0001$1')
    .replace(/&ndash;|&mdash;/g, '–')
    // \u0001 marks "this number came from a numeric template", so it is never mistaken for a year
    .replace(/\{\{\s*(?:sigfig|round|formatnum|nts)\s*\|([^|}]*)(?:\|[^}]*)?\}\}/gi, '\u0001$1')
    .replace(/\{\{\s*(?:nowrap|small)\s*\|([^|}]*)(?:\|[^}]*)?\}\}/gi, '$1')
    .replace(/\{\{\s*(?:cvt|convert)[^}]*\}\}/gi, '')
    .replace(/\{\{[^{}]*\}\}/g, ' ')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ');
}
export function parseSpeakers(raw) {
  if (!raw) return null;
  const s = cleanWikitext(raw);
  if (/^\s*(none|extinct|no native|0\b|—|-)/i.test(s)) return { n: 0, year: 0, extinct: true };
  const re = /(\d[\d,.\s]*\d|\d)\s*(thousand|million|billion|crore|lakh|k\b|m\b)?/gi;
  let m;
  while ((m = re.exec(s))) {
    const numStr = m[1].trim();
    const before = s.slice(Math.max(0, m.index - 1), m.index);
    if (/[\d]/.test(before)) continue;
    const fromTemplate = before === '\u0001';
    let unit = (m[2] || '').toLowerCase();
    if (unit === 'k') unit = 'thousand';
    if (unit === 'm') unit = 'million';
    let n;
    if (unit) {
      // "7.645 million", "1,2 million", "1.677,100 million": first separator group is the decimal part
      const parts = numStr.split(/[,.\s]+/);
      n = parts.length > 1 && parts[1].length !== 3 ? +`${parts[0]}.${parts.slice(1).join('')}` : +numStr.replace(/,/g, '').replace(/\s/g, '');
      if (!isFinite(n)) n = parseFloat(numStr);
      n *= MULT[unit];
    } else if (/^\d{1,3}([,.\s]\d{3})+$/.test(numStr)) n = +numStr.replace(/[,.\s]/g, '');
    else if (/^\d+$/.test(numStr)) n = +numStr;
    else n = parseFloat(numStr.replace(/,/g, ''));
    // a bare 4-digit 1500-2100 number inside parentheses is a year ("(2010 census)")
    const open = s.slice(0, m.index).split('(').length - s.slice(0, m.index).split(')').length;
    if (!unit && !fromTemplate && open > 0 && n >= 1500 && n <= 2100 && /^\d{4}$/.test(numStr)) continue;
    if (!isFinite(n) || n <= 0 || n > 1.2e9) continue;
    const ym = s.slice(m.index).match(/\((?:[^)]*?)((?:19|20)\d{2})[^)]*\)/);
    return { n: Math.round(n), year: ym ? +ym[1] : 0 };
  }
  return null;
}
export function infoboxField(wikitext, field) {
  const re = new RegExp(`\\|\\s*${field}\\s*=([\\s\\S]*?)(?=\\n\\s*\\||\\n\\}\\})`, 'i');
  const m = wikitext.match(re);
  return m ? m[1].trim() : '';
}
