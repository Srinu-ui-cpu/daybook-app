import type { Task } from './model';

export function carriedTasks(tasks: Task[], date: string): Task[] {
  return tasks.filter(task => !task.completedAt && task.date <= date)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
}

export function weekStats(tasks: Task[], date: string) {
  const selected = new Date(`${date}T12:00:00`);
  const weekday = (selected.getDay() + 6) % 7;
  selected.setDate(selected.getDate() - weekday);
  const key = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  const start = key(selected);
  selected.setDate(selected.getDate() + 7);
  const end = key(selected);
  return {
    planned: tasks.filter(task => task.date >= start && task.date < end).length,
    completed: tasks.filter(task => task.completedAt && task.completedAt.slice(0, 10) >= start && task.completedAt.slice(0, 10) < end).length,
    carried: tasks.filter(task => !task.completedAt && task.date < start).length,
    completionRate: (() => { const planned = tasks.filter(task => task.date >= start && task.date < end); return planned.length ? Math.round(planned.filter(task => task.completedAt).length / planned.length * 100) : 0; })(),
  };
}

const marker = /\{\{daybook-file:([^}]+)\}\}/g;
export type EntryPart = { type: 'text'; text: string } | { type: 'file'; id: string };

export function splitEntry(body: string): EntryPart[] {
  const parts: EntryPart[] = [];
  let cursor = 0;
  for (const match of body.matchAll(marker)) {
    const index = match.index ?? 0;
    parts.push({ type: 'text', text: body.slice(cursor, index) });
    parts.push({ type: 'file', id: match[1] });
    cursor = index + match[0].length;
  }
  parts.push({ type: 'text', text: body.slice(cursor) });
  return parts;
}

export function insertAttachment(body: string, id: string, cursor: number): string {
  const position = Math.min(Math.max(cursor, 0), body.length);
  return `${body.slice(0, position)}{{daybook-file:${id}}}${body.slice(position)}`;
}

export function updateEntryPart(body: string, partIndex: number, text: string): string {
  const parts = splitEntry(body);
  const part = parts[partIndex];
  if (part?.type !== 'text') return body;
  parts[partIndex] = { type: 'text', text };
  return parts.map(item => item.type === 'text' ? item.text : `{{daybook-file:${item.id}}}`).join('');
}
