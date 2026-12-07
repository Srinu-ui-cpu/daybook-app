import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AIResult, ResultKind } from './model';

export function RichText({ content }: { content: string }) {
  return <div className="rich-text"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, img: ({alt}) => <span>{alt}</span>, table: ({children}) => <div className="table-scroll"><table>{children}</table></div> }}>{content.replace(/\[user prompt\]/gi, '(provided facts)')}</Markdown></div>;
}

const names: Record<ResultKind, string> = { insight: 'Weekly insights', suggestion: 'Suggestions', diary: 'Diary reflections', translation: 'Translations', chat: 'Chat answers' };
type Props = { kind: ResultKind; draft: string; title: string; results: AIResult[]; onSave(result: AIResult): void; onDelete(id: string): boolean | void; onClear(): void; pending?: boolean; noteId?: string; draftKind?: ResultKind; openId?: string | null; onAddToNote?(content: string): void; onReplaceNote?(content: string): void };
export default function AIResults({kind,draft,title,results,onSave,onDelete,onClear,pending,noteId,draftKind,openId,onAddToNote,onReplaceNote}: Props) {
  const [selectedId,setSelectedId] = useState<string|null>(null);
  const [name,setName] = useState(title);
  const [theme,setTheme] = useState<AIResult['theme']>('sage');
  const [scope,setScope] = useState('context');
  useEffect(()=>{setSelectedId(null);setScope('context');setName(title);},[kind,noteId]);
  useEffect(() => { if (draft && !openId) { setSelectedId(null); setName(title); } }, [draft,title,openId]);
  useEffect(() => { if (openId) { setSelectedId(openId); setScope('all'); const result=results.find(item=>item.id===openId); if(result){setName(result.title);setTheme(result.theme);} } }, [openId]);
  const selected=results.find(result=>result.id===selectedId);
  const content=selected?.content || draft;
  const visible=results.filter(result => scope==='all' || (scope==='context' ? (kind==='diary' ? ['diary','translation'].includes(result.kind) && (!noteId || result.noteId===noteId) : result.kind===kind) : result.kind===scope));
  function open(result:AIResult){setSelectedId(result.id);setName(result.title);setTheme(result.theme);}
  function save(){
    if(!content.trim() || !name.trim())return;
    const now=new Date().toISOString();
    const result:AIResult={...selected,id:selected?.id||crypto.randomUUID(),kind:selected?.kind||draftKind||kind,title:name.trim().slice(0,120),content,theme,noteId:selected?selected.noteId:noteId,createdAt:selected?.createdAt||now,updatedAt:now};
    onSave(result);setSelectedId(result.id);onClear();
  }
  return <div className="result-workspace"><aside className="result-history" aria-label="Saved AI results"><h3>Saved results</h3><select aria-label="Saved result category" value={scope} onChange={event=>setScope(event.target.value)}><option value="context">{kind==='diary'?'This diary entry':names[kind]}</option><option value="all">All saved AI results</option>{Object.entries(names).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
    {draft && <button className="list-row" onClick={()=>{setSelectedId(null);setName(title);}}>Current output</button>}
    {!visible.length && <p className="hint">Save an output with a name to keep it here.</p>}
    {visible.map(result=><div className="saved-result-row" key={result.id}><button className={`list-row ${selectedId===result.id?'active':''}`} onClick={()=>open(result)}><span><strong>{result.title}</strong><small>{new Date(result.createdAt).toLocaleDateString()} · {names[result.kind]}</small></span></button><button className="icon-delete" aria-label={`Delete saved result ${result.title}`} onClick={()=>onDelete(result.id)}>×</button></div>)}</aside>
    <article className={`result-card theme-${theme}`} aria-label="AI result">
    {pending ? <p role="status">Preparing your result…</p> : content ? <><div className="result-topline"><p className="eyebrow">{selected?'Saved result':'Your AI result'}</p>{selected && <small>{new Date(selected.updatedAt).toLocaleString()}</small>}</div><label className="field-label">Result name<input aria-label="Result name" value={name} maxLength={120} onChange={event=>setName(event.target.value)}/></label><RichText content={content}/><div className="result-controls"><label>Background<select aria-label="Result background" value={theme} onChange={event=>setTheme(event.target.value as AIResult['theme'])}><option value="sage">Sage paper</option><option value="sand">Warm sand</option><option value="sky">Clear sky</option><option value="rose">Soft rose</option></select></label><button className="primary" disabled={!name.trim()} onClick={save}>{selected?'Save changes':'Save result'}</button><button className="quiet" onClick={()=>{if(selected){if(onDelete(selected.id)!==false)setSelectedId(null);}else onClear();}}>Delete output</button>{onAddToNote && <button className="quiet" onClick={()=>onAddToNote(content)}>Add to diary note</button>}{onReplaceNote && <button className="quiet" onClick={()=>onReplaceNote(content)}>Replace diary text</button>}</div></> : <div className="result-empty"><span aria-hidden="true">✧</span><h3>A little clarity, kept beautifully.</h3><p>Generate a result or open a saved one from the list.</p></div>}
    </article></div>;
}
