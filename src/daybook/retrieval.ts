const tokens = (text: string) => text.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
export function rankPassages<T extends { content: string }>(items: T[], question: string, limit = 8): T[] {
  const query = [...new Set(tokens(question))];
  const docs = items.map(item => tokens(item.content));
  const frequencies = new Map<string, number>();
  for (const doc of docs) for (const word of new Set(doc)) frequencies.set(word, (frequencies.get(word) || 0) + 1);
  const counts = docs.map(doc => { const counts = new Map<string, number>(); for (const word of doc) counts.set(word, (counts.get(word) || 0) + 1); return counts; });
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1);
  return items.map((item, index) => ({ item, score: query.reduce((sum, word) => {
    const count = counts[index].get(word) || 0;
    const frequency = frequencies.get(word) || 0;
    return sum + Math.log(1 + (items.length - frequency + 0.5) / (frequency + 0.5)) * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * docs[index].length / (avg || 1)));
  }, 0) })).sort((a, b) => b.score - a.score).slice(0, limit).map(entry => entry.item);
}
export function sourceUrls(input: string): string[] {
  return [...new Set(input.trim().split(/\s+/).filter(Boolean).map(value => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use public HTTP or HTTPS links.');
    return url.href;
  }))];
}
