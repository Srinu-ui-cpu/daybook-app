import assert from 'node:assert/strict';
import { carriedTasks, weekStats, insertAttachment, splitEntry } from '../src/daybook/features.ts';
import { emptyWorkspace, mergeWorkspaces, normalizeWorkspace } from '../src/daybook/model.ts';

const tasks = [
  { id: 'a', title: 'Old', date: '2026-11-28', label: 'work', createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:00:00Z' },
  { id: 'b', title: 'Done', date: '2026-11-29', label: 'health', createdAt: '2026-11-29T10:00:00Z', completedAt: '2026-11-29T12:00:00Z', updatedAt: '2026-11-29T12:00:00Z' },
  { id: 'c', title: 'Future', date: '2026-12-03', label: 'personal', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' },
];
assert.deepEqual(carriedTasks(tasks, '2026-12-01').map(task => task.id), ['a']);
assert.deepEqual(carriedTasks(tasks, '2026-12-03').map(task => task.id), ['a', 'c']);
assert.deepEqual(weekStats(tasks, '2026-12-01'), { planned: 1, completed: 0, carried: 1, completionRate: 0 });
const body = insertAttachment('Before after', 'file-1', 7);
assert.deepEqual(splitEntry(body), [{ type: 'text', text: 'Before ' }, { type: 'file', id: 'file-1' }, { type: 'text', text: 'after' }]);
const remote = { ...emptyWorkspace(), tasks };
const local = { ...emptyWorkspace(), deletedTaskIds: ['a'] };
assert.deepEqual(mergeWorkspaces(remote, local).tasks.map(task => task.id).sort(), ['b', 'c']);
assert.deepEqual(normalizeWorkspace({ version: 1, notes: [], chats: [], updatedAt: '' }).tasks, []);
console.log('Feature checks passed');
