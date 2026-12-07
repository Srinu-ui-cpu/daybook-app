async (page) => {
  await page.setViewportSize({width:1440,height:1000});
  const day = new Date().toLocaleDateString('en-CA');
  const now = new Date().toISOString();
  const pdf = { id:'pdf',name:'report.pdf',mime:'application/pdf',driveId:'pdf-file',hash:'pdf',size:1 };
  const sheet = { id:'xls',name:'budget.xlsx',mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',driveId:'xls-file',hash:'xls',size:1 };
  let manifest = { version:1, notes:[{id:'one',title:'Morning journal',date:day,body:'Today I walked outside.',attachments:[pdf,sheet],updatedAt:now},{id:'two',title:'Evening journal',date:day,body:'I learned something useful.',attachments:[],updatedAt:now}],chats:[],tasks:[{id:'task',title:'hello',date:day,label:'work',createdAt:now,updatedAt:now}],deletedTaskIds:[],updatedAt:now };
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.clear();
    window.confirm=()=>true;
    sessionStorage.setItem('daybook:provider',JSON.stringify({provider:'groq',key:'gsk_test',model:'llama-3.3-70b-versatile'}));
    class Recognition {
      constructor(){window.__recognizer=this;}
      start(){this.onstart?.();}
      stop(){this.onend?.();}
      abort(){this.onend?.();}
    }
    window.SpeechRecognition=Recognition;
    window.webkitSpeechRecognition=Recognition;
  });
  await page.route('**/api/auth**',route=>route.fulfill({json:route.request().url().includes('status=1')?{configured:true,clientId:'616794995226-o8q3jcfitfm9eec43d2inbj0q4q3i1v2.apps.googleusercontent.com'}:{account:{id:'diary-test',email:'test@example.com',name:'Test User',token:'test-token',expiresAt:Date.now()+3600000,serverManaged:true}}}));
  await page.route('https://www.googleapis.com/**',route=>{
    const request=route.request();const url=new URL(request.url());
    if(url.searchParams.get('alt')==='media')return route.fulfill({json:manifest,headers:{ETag:'test-etag'}});
    if(request.method()==='PATCH'&&url.pathname.includes('manifest')){manifest=request.postDataJSON();return route.fulfill({json:{}});}
    if(request.method()==='DELETE'||request.method()==='PATCH')return route.fulfill({json:{}});
    if(request.method()==='POST')return route.fulfill({json:{id:`mock-${Date.now()}`}});
    return route.fulfill({json:{files:url.searchParams.get('spaces')==='appDataFolder'?[{id:'manifest',name:'daybook-workspace.json'}]:[{id:'folder',name:'Daybook',mimeType:'application/vnd.google-apps.folder'}]}});
  });
  await page.route('https://api.groq.com/**',route=>{
    const prompt=route.request().postData()||'';
    return route.fulfill({json:{choices:[{message:{content:prompt.includes('Translate the complete diary text into Telugu')?'నేను ఈ రోజు బయట నడిచాను.':'## A calmer week\n\n**Planned this week:** 1\n\n- One work task remains open.\n- Keep your next step small.\n\n### Next steps\n1. Review your plan.\n2. Take a short walk.'}}]}});
  });
  await page.reload();
  await page.locator('.rail-footer').getByText('test@example.com',{exact:true}).waitFor();
  if(await page.getByRole('button',{name:'Notebook',exact:true}).count())throw new Error('Notebook still exists');
  await page.getByRole('button',{name:'Diary',exact:true}).click();
  if(await page.locator('.day-note-grid .note-tile').count()!==2)throw new Error('Daily entries are not all at the top');
  await page.getByRole('button',{name:/Entry for this day/}).click();
  await page.getByLabel('Title',{exact:true}).fill('Live diary card');
  await page.getByRole('textbox',{name:'Diary text',exact:true}).fill('A fresh start.');
  await page.getByRole('button',{name:/Voice typing/}).click();
  await page.evaluate(()=>window.__recognizer.onresult({resultIndex:0,results:[{isFinal:false,0:{transcript:'These words appear live'}}]}));
  if(!(await page.getByRole('textbox',{name:'Diary text',exact:true}).inputValue()).includes('These words appear live'))throw new Error('Interim words not visible in editor');
  await page.evaluate(()=>{const result={resultIndex:0,results:[{isFinal:true,0:{transcript:'These words appear live'}}]};window.__recognizer.onresult(result);window.__recognizer.onresult(result);});
  await page.getByRole('button',{name:'End session',exact:true}).click();
  if((await page.getByRole('textbox',{name:'Diary text',exact:true}).inputValue()).split('These words appear live').length!==2)throw new Error('Final words duplicated');
  if(await page.locator('.day-note-grid .note-tile').count()!==3)throw new Error('New daily entry missing');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByLabel('Search category',{exact:true}).selectOption('pdf');
  await page.getByRole('button',{name:/report.pdf/}).waitFor();
  await page.getByLabel('Search category',{exact:true}).selectOption('excel');
  await page.getByRole('button',{name:/budget.xlsx/}).waitFor();
  await page.getByLabel('Search from date',{exact:true}).fill(day);
  await page.getByLabel('Search to date',{exact:true}).fill(day);
  if(await page.locator('.search-results>button').count()!==1)throw new Error('Combined date/type filters failed');
  await page.getByRole('button',{name:'Diary',exact:true}).click();
  await page.locator('.day-note-grid .note-open').filter({hasText:'Morning journal'}).click();
  await page.getByRole('button',{name:'Summarize',exact:true}).click();
  await page.locator('.result-card h2').filter({hasText:'A calmer week'}).waitFor();
  if((await page.locator('.result-card .rich-text').textContent()).includes('##'))throw new Error('Raw Markdown visible');
  await page.getByLabel('Result name',{exact:true}).fill('Morning reflection');
  await page.getByLabel('Result background',{exact:true}).selectOption('sky');
  await page.getByRole('button',{name:'Save result',exact:true}).click();
  await page.locator('.result-history').getByRole('button',{name:/Morning reflection/}).first().click();
  if(!(await page.locator('.result-card').getAttribute('class')).includes('theme-sky'))throw new Error('Background not kept');
  await page.getByLabel('Translate to any language',{exact:true}).fill('Telugu');
  await page.getByRole('button',{name:'Translate entry',exact:true}).click();
  await page.locator('.result-card .rich-text').getByText('నేను ఈ రోజు బయట నడిచాను.',{exact:true}).waitFor();
  if(!(await page.getByRole('textbox',{name:'Diary text',exact:true}).inputValue()).includes('Today I walked outside.'))throw new Error('Translation overwrote original without consent');
  await page.getByLabel('Result name',{exact:true}).fill('Telugu reflection');
  await page.getByRole('button',{name:'Save result',exact:true}).click();
  await page.getByRole('button',{name:'Insights',exact:true}).click();
  await page.getByRole('button',{name:'Generate weekly insight',exact:true}).click();
  await page.locator('.result-card h2').filter({hasText:'A calmer week'}).waitFor();
  await page.getByLabel('Result name',{exact:true}).fill('My weekly review');
  await page.getByRole('button',{name:'Save result',exact:true}).click();
  await page.getByRole('button',{name:'Suggestions',exact:true}).click();
  await page.getByRole('button',{name:'Get honest suggestions',exact:true}).click();
  await page.locator('.result-card h2').filter({hasText:'A calmer week'}).waitFor();
  await page.getByLabel('Result name',{exact:true}).fill('Small next steps');
  await page.getByRole('button',{name:'Save result',exact:true}).click();
  await page.getByRole('button',{name:'Insights',exact:true}).click();
  await page.locator('.result-history').getByRole('button',{name:/My weekly review/}).first().click();
  await page.locator('.result-card h2').filter({hasText:'A calmer week'}).waitFor();
  await page.screenshot({path:'output/insights-saved.png',fullPage:true});
  await page.getByRole('button',{name:'AI Chat',exact:true}).click();
  await page.getByLabel('Your prompt',{exact:true}).fill('Help me make a plan');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.locator('.messages h2').filter({hasText:'A calmer week'}).waitFor();
  await page.getByRole('button',{name:'Delete prompt and reply',exact:true}).click();
  if(await page.locator('.messages article').count())throw new Error('Prompt/reply deletion failed');
  await page.getByRole('button',{name:/Delete chat Help me make a plan/}).click();
  if(await page.locator('.session-row').count())throw new Error('Chat session deletion failed');
  await page.getByRole('button',{name:'Diary',exact:true}).click();
  await page.locator('.day-note-grid .note-open').filter({hasText:'Live diary card'}).click();
  await page.getByRole('button',{name:'Delete entry',exact:true}).click();
  if(await page.locator('.day-note-grid .note-tile').count()!==2)await page.locator('.day-note-grid .note-tile').nth(2).waitFor({state:'detached'});
  await page.getByLabel('Voice typing method',{exact:true}).selectOption('whisper');
  await page.evaluate(()=>{window.__stoppedLate=false;Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:()=>new Promise(resolve=>{window.__resolveMic=()=>resolve({getTracks:()=>[{stop:()=>window.__stoppedLate=true}]});})});});
  await page.getByRole('button',{name:/Voice typing/}).click();
  if(!await page.getByRole('button',{name:'Connecting microphone…',exact:true}).isDisabled())throw new Error('Pending microphone can be started twice');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.evaluate(()=>window.__resolveMic());
  await page.waitForFunction(()=>window.__stoppedLate===true);
  await page.getByRole('button',{name:'Insights',exact:true}).click();
  await page.locator('.result-history').getByRole('button',{name:/My weekly review/}).first().click();
  await page.getByRole('button',{name:'Delete output',exact:true}).click();
  if(await page.locator('.result-history').getByRole('button',{name:/My weekly review/}).count())throw new Error('Saved insight deletion failed');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'output/diary-mobile.png',fullPage:true});
  if(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth))throw new Error('Mobile layout overflow');
  if(errors.length)throw new Error(errors.join('\n'));
  console.log('Diary UI passed: no Notebook, multiple entries, live speech, filters, translation, styled saved results, chat/prompt deletion, and stale microphone permission cleanup.');
}
