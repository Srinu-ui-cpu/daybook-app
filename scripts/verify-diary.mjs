import assert from 'node:assert/strict';
import { emptyWorkspace, mergeWorkspaces, searchWorkspace } from '../src/daybook/model.ts';
import { removeNote, removeChat, removeMessage, saveResult, removeResult, trimChatAt } from '../src/daybook/workspace-actions.ts';
import { startLiveVoice } from '../src/daybook/live-voice.ts';
const note = { id: 'n', date: '2026-12-07', title: 'Diary', body: 'hello', attachments: [{id:'pdf',name:'report.pdf',mime:'application/pdf',driveId:'p',hash:'p',size:1},{id:'sheet',name:'data.xlsx',mime:'application/octet-stream',driveId:'s',hash:'s',size:1}], updatedAt: '2026-12-07T12:00:00Z' };
const chat = { id:'c', title:'Talk', updatedAt:'2026-12-06T12:00:00Z', messages:[{id:'u',role:'user',content:'Hello'},{id:'a',role:'assistant',content:'Hi'},{id:'u2',role:'user',content:'Next'}] };
const ws = {...emptyWorkspace(), notes:[note], chats:[chat]};
assert.equal(searchWorkspace(ws, '', {category:'pdf'}).length, 1);
assert.equal(searchWorkspace(ws, '', {category:'excel'})[0].label, 'data.xlsx');
assert.equal(searchWorkspace(ws, '', {category:'chat', from:'2026-12-07'}).length, 0);
assert.equal(searchWorkspace(ws, '', {category:'text',from:'2026-12-07',to:'2026-12-07'}).length, 1);
assert.equal(mergeWorkspaces(ws,removeNote(ws,'n')).notes.length,0);
assert.equal(mergeWorkspaces(ws,removeChat(ws,'c')).chats.length,0);
assert.deepEqual(mergeWorkspaces(ws,removeMessage(ws,'c','u')).chats[0].messages.map(m=>m.id),['u2']);
assert.deepEqual(mergeWorkspaces(ws,{...ws,chats:[trimChatAt(chat,1)]}).chats[0].messages.map(m=>m.id),['u']);
const result={id:'r',kind:'insight',title:'My week',content:'## Progress\n**One task**',theme:'sage',createdAt:'2026-12-07',updatedAt:'2026-12-07'};
const saved=saveResult(ws,result);
assert.equal(mergeWorkspaces(emptyWorkspace(),saved).results[0].title,'My week');
assert.equal(mergeWorkspaces(saved,removeResult(saved,'r')).results.length,0);
assert.equal(searchWorkspace(saved,'My week',{category:'result'}).length,1);
assert.equal(mergeWorkspaces(removeNote(ws,'n'),saveResult(ws,{...result,noteId:'n'})).results.length,0);
assert.throws(()=>saveResult(removeNote(ws,'n'),{...result,noteId:'n'}),/deleted/);
let engine;
class Recognition {
  constructor(){engine=this;}
  start(){this.onstart?.();}
  stop(){this.onend?.();}
  abort(){this.onend?.();}
}
const final=[];const interim=[];const states=[];
const live=startLiveVoice({language:'te-IN',onFinal:text=>final.push(text),onInterim:text=>interim.push(text),onListening:value=>states.push(value),onError:()=>{}},Recognition);
assert.equal(engine.continuous,true);assert.equal(engine.interimResults,true);assert.equal(engine.lang,'te-IN');
engine.onresult({resultIndex:0,results:[{isFinal:false,0:{transcript:'Hello there'}}]});
assert.equal(interim.at(-1),'Hello there');
engine.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript:'Hello there'}}]});
assert.deepEqual(final,['Hello there']);
engine.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript:'Hello there'}}]});
assert.deepEqual(final,['Hello there']);
live.stop();assert.equal(states.at(-1),false);assert.deepEqual(final,['Hello there']);
console.log('Diary checks passed: date/type filters, note/chat/prompt deletion, stale-sync tombstones, saved AI results, live interim speech and final-result deduplication.');
