import { chapterTextDownload, createChapterVersion, createNovelRewriteStore, createRewriteDraftSession, hashNovelContent, inspectRewriteProposals, qualityRewriteFragments, selectNovelChapterResult } from './novel-rewrite.js';

const escapeHtml=value=>String(value??'').replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const scoreText=(run,chapterId)=>{const risk=selectNovelChapterResult(run.result?.aiRisk,chapterId,{allowSingleChapter:Object.keys(run.versionIds||{}).length===1}),score=risk?.documentScore?.score;return score!=null&&Number.isFinite(Number(score))?`${Math.round(Number(score)*100)}%`:'本章未返回得分';};
const clone=value=>structuredClone(value);

function saveBlob(file){const blob=new Blob([file.content],{type:file.type}),url=URL.createObjectURL(blob),link=Object.assign(document.createElement('a'),{href:url,download:file.fileName});link.click();URL.revokeObjectURL(url);return file.fileName;}
function currentVersion(chapter){return chapter.versions.find(item=>item.versionId===chapter.activeVersionId)||chapter.versions.at(-1);}
function chapterRun(work,versionId){return [...(work.runs||[])].reverse().find(run=>Object.values(run.versionIds||{}).includes(versionId));}
function workByTitle(history,title){return history.works.find(item=>item.workTitle===title)||null;}

export function renderNovelActionMenu(label,actions,key){
  return `<details class="novel-action-menu" data-novel-menu-key="${escapeHtml(key)}"><summary>${escapeHtml(label)}</summary><div class="novel-action-menu-items" popover="manual">${actions}</div></details>`;
}

export function installNovelActionMenus(container){
  const lifetime=new AbortController();
  let active=null;
  function close({focus=false}={}){
    if(!active)return;
    const {menu,summary,items,listeners,observer}=active;active=null;
    listeners.abort();observer.disconnect();
    if(items.matches(':popover-open'))items.hidePopover();
    menu.open=false;
    if(focus&&summary.isConnected)summary.focus({preventScroll:true});
  }
  function position(summary,items){
    const viewport=window.visualViewport,margin=8,gap=6;
    const left=(viewport?.offsetLeft||0)+margin,top=(viewport?.offsetTop||0)+margin;
    const right=left+(viewport?.width||innerWidth)-margin*2,bottom=top+(viewport?.height||innerHeight)-margin*2;
    const anchor=summary.getBoundingClientRect();
    if(anchor.bottom<=top||anchor.top>=bottom||anchor.right<=left||anchor.left>=right)return false;
    for(let parent=summary.parentElement;parent&&parent!==document.body;parent=parent.parentElement){
      const style=getComputedStyle(parent),clip=parent.getBoundingClientRect();
      if(/auto|scroll|hidden|clip/.test(style.overflowY)&&(anchor.bottom<=clip.top||anchor.top>=clip.bottom))return false;
      if(/auto|scroll|hidden|clip/.test(style.overflowX)&&(anchor.right<=clip.left||anchor.left>=clip.right))return false;
    }
    items.style.width=`${Math.min(232,Math.max(0,right-left))}px`;
    items.style.maxHeight=`${Math.max(0,bottom-top)}px`;
    const natural=items.getBoundingClientRect(),below=Math.max(0,bottom-anchor.bottom-gap),above=Math.max(0,anchor.top-gap-top);
    const upward=natural.height>below&&above>below;
    items.style.maxHeight=`${upward?above:below}px`;
    const box=items.getBoundingClientRect();
    items.style.left=`${Math.max(left,Math.min(anchor.right-box.width,right-box.width))}px`;
    items.style.top=`${Math.max(top,Math.min(upward?anchor.top-gap-box.height:anchor.bottom+gap,bottom-box.height))}px`;
    return true;
  }
  function open(menu){
    close();
    const summary=menu.querySelector(':scope > summary'),items=menu.querySelector(':scope > .novel-action-menu-items');
    if(!summary||!items)return;
    menu.open=true;
    // The native top layer escapes both the review panel and its scrolling list.
    // Keep the buttons in their original DOM so delegation and disabled states work.
    items.showPopover();
    position(summary,items);
    const listeners=new AbortController(),options={capture:true,signal:listeners.signal};
    const observer=new MutationObserver(()=>{
      if(!menu.isConnected||!summary.checkVisibility())close();
    });
    active={menu,summary,items,listeners,observer};
    observer.observe(container,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
    document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))close();},options);
    document.addEventListener('focusin',event=>{if(!menu.contains(event.target))close();},options);
    const dismiss=()=>close({focus:items.contains(document.activeElement)});
    const follow=()=>{if(!position(summary,items))dismiss();};
    document.addEventListener('scroll',event=>{if(!items.contains(event.target))follow();},options);
    window.addEventListener('resize',dismiss,{signal:listeners.signal});
    window.visualViewport?.addEventListener('resize',dismiss,{signal:listeners.signal});
    window.visualViewport?.addEventListener('scroll',follow,{signal:listeners.signal});
  }
  container.addEventListener('click',event=>{
    const summary=event.target.closest('.novel-action-menu > summary');
    if(summary){
      event.preventDefault();
      if(active?.menu===summary.parentElement)close({focus:true});else open(summary.parentElement);
      return;
    }
    const action=event.target.closest('.novel-action-menu-items button');
    // Close before delegation runs; an action can still deliberately focus the text.
    if(action&&!action.disabled)close({focus:true});
  },{capture:true,signal:lifetime.signal});
  container.addEventListener('keydown',event=>{
    const menu=event.target.closest('.novel-action-menu');
    if(!menu)return;
    if(event.key==='Escape'&&active?.menu===menu){close({focus:true});event.preventDefault();return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    if(active?.menu!==menu)open(menu);
    const buttons=[...active.items.querySelectorAll('button:not(:disabled)')];
    if(!buttons.length)return;
    const index=buttons.indexOf(document.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:event.key==='ArrowUp'?(index<=0?buttons.length-1:index-1):(index+1)%buttons.length;
    const button=buttons[next];button.focus({preventScroll:true});
    const box=button.getBoundingClientRect(),popup=active.items.getBoundingClientRect();
    if(box.top<popup.top+6)active.items.scrollTop-=popup.top+6-box.top;
    else if(box.bottom>popup.bottom-6)active.items.scrollTop+=box.bottom-popup.bottom+6;
    event.preventDefault();
  },{signal:lifetime.signal});
  return ()=>{close();lifetime.abort();};
}

export function createNovelRewriteController({container,chapters,getWorkTitle,apiInvoke,onRestore,onShowSnapshot,drafts,onDraftApplied=()=>{},canUseSuggestions=()=>true,canOpenSnapshot=()=>true,panel:providedPanel,source='ai',getWork,persistHistory}){
  const panel=providedPanel||container.querySelector('[data-rewrite-panel]'),status=panel.querySelector('[data-rewrite-status]'),proposalList=panel.querySelector('[data-rewrite-proposals]'),historyList=providedPanel?document.createElement('div'):container.querySelector('[data-rewrite-history]');
  const proposalFilter=document.createElement('select');proposalFilter.setAttribute('aria-label',source==='quality'?'筛选优化建议':'筛选修改建议');
  for(const [value,label] of [['all','全部建议'],['pending','待处理'],['accepted','已接受'],['conflict','有冲突']])proposalFilter.add(new Option(label,value));
  panel.querySelector('.novel-rewrite-toolbar').prepend(proposalFilter);proposalFilter.addEventListener('change',renderProposals);
  const store=createNovelRewriteStore(),sessions=new Map();let history={schemaVersion:1,works:[],updatedAt:null},activeWork=null,activeBatch=null,generating=false,requestGeneration=0;
  // 清理旧版改写功能的持久记录，不影响其他业务的浏览器数据。
  try{globalThis.localStorage?.removeItem('veritas_novel_rewrite_history_v1');}catch{ /* 站点存储可能被禁用 */ }
  const message=(value,tone='')=>{status.textContent=value;status.className=`text-operation-message ${tone}`.trim();};
  async function persist(){if(persistHistory)return persistHistory();try{await store.save(history);return true;}catch(error){message(error.message,'is-warning');return false;}}
  function ensureWork(title){let work=workByTitle(history,title);if(!work){work={workId:globalThis.crypto?.randomUUID?.()||`work-${Date.now()}`,workTitle:title,chapters:[],runs:[],batches:[],updatedAt:new Date().toISOString()};history.works.push(work);}activeWork=work;return work;}
  async function ensureVersion(work,chapter){let saved=work.chapters.find(item=>item.chapterId===chapter.id);if(!saved){saved={chapterId:chapter.id,title:chapter.title,platform:chapter.platform,source:chapter.source||null,activeVersionId:null,versions:[]};work.chapters.push(saved);}saved.title=chapter.title;saved.platform=chapter.platform;saved.source=chapter.source||null;const hash=await hashNovelContent(chapter.content||'');let version=saved.versions.find(item=>(chapter.versionId?item.versionId===chapter.versionId:item.versionNumber===Number(chapter.version||1))&&item.contentHash===hash);if(!version){version=await createChapterVersion({chapterId:chapter.id,title:chapter.title,content:chapter.content||'',parentVersionId:saved.activeVersionId,versionNumber:Math.max(Number(chapter.version)||1,Math.max(0,...saved.versions.map(item=>Number(item.versionNumber)||0))+1)});saved.versions.push(version);}saved.activeVersionId=version.versionId;return {saved,version};}
  function updateAvailability(){
    panel.querySelector('[data-rewrite-generate]').disabled=generating||!canUseSuggestions();
    const disabled=generating||Boolean(drafts?.busy())||!activeBatch;
    for(const button of panel.querySelectorAll('[data-rewrite-accept-all],[data-rewrite-restore-all],[data-accept-chapter],[data-restore-chapter],[data-rewrite-decision],[data-rewrite-locate],[data-rewrite-ignore]'))button.disabled=disabled||button.dataset.invalid==='true'||button.dataset.applied==='true';
    for(const button of panel.querySelectorAll('[data-rewrite-restore-ignored],[data-restore-ignored-chapter]')){
      const chapterId=button.dataset.restoreIgnoredChapter;
      button.disabled=disabled||!activeBatch?.proposals.some(item=>item.ignored&&(!chapterId||item.chapterId===chapterId));
    }
  }
  function renderProposals(){
    updateAvailability();
    const focused=document.activeElement,focusedCard=focused?.closest('[data-proposal-id]'),focusedMenu=focused?.closest('[data-novel-menu-key]');
    const focusKey=proposalList.contains(focused)?{proposalId:focusedCard?.dataset.proposalId,menu:focusedMenu?.dataset.novelMenuKey,chapterId:focused?.closest('.novel-rewrite-chapter')?.dataset.chapterId,locate:focused?.hasAttribute('data-rewrite-locate'),decision:focused?.dataset.rewriteDecision}:null;
    const proposals=activeBatch?.proposals||[];proposalList.replaceChildren();
    const accepted=proposals.filter(item=>item.accepted).length,hidden=proposals.filter(item=>item.ignored).length;
    panel.querySelector('[data-rewrite-count]').textContent=proposals.length?`${proposals.length} 条建议 · 已接受 ${accepted}${hidden?` · 已隐藏 ${hidden}`:''}`:'生成后可逐条核对与采纳';
    if(!proposals.length){proposalList.innerHTML='<p class="text-empty is-small">尚未生成改写建议。</p>';return;}
    const grouped=new Map();for(const item of proposals){if(!grouped.has(item.chapterId))grouped.set(item.chapterId,[]);grouped.get(item.chapterId).push(item);}
    for(const [chapterId,items] of grouped){
      const ignored=items.filter(item=>item.ignored).length;
      const shown=items.filter(item=>!item.ignored&&(proposalFilter.value==='all'||(proposalFilter.value==='conflict'?item.conflict:item.decision===proposalFilter.value&&!item.conflict)));
      if(!shown.length&&!ignored)continue;
      const section=document.createElement('section');section.className='novel-rewrite-chapter';section.dataset.chapterId=chapterId;
      section.innerHTML=`<header><div class="novel-rewrite-chapter-title"><strong>${escapeHtml(items[0].chapter)}</strong><small>${items.filter(item=>item.accepted).length} / ${items.length} 条已接受${ignored?` · ${ignored} 条已隐藏`:''}</small></div>${renderNovelActionMenu('本章操作',`<button type="button" class="text-secondary" data-accept-chapter="${escapeHtml(chapterId)}">接受本章全部</button><button type="button" class="text-secondary" data-restore-chapter="${escapeHtml(chapterId)}">撤回本章已接受建议</button><button type="button" class="text-secondary" data-restore-ignored-chapter="${escapeHtml(chapterId)}">恢复本章隐藏建议</button>`,`chapter-${chapterId}`)}</header>`;
      for(const item of shown){
        const article=document.createElement('article');article.className=`novel-rewrite-proposal is-${item.decision||'pending'}${item.valid?'':' is-invalid'}`;article.dataset.proposalId=item.proposalId;
        article.innerHTML=`<div class="novel-rewrite-compare"><div><em>修改前</em><p>${escapeHtml(item.before)}</p></div><div><em>修改后</em><p>${item.operation==='delete'?'（删除这段重复内容）':escapeHtml(item.after)}</p></div></div><p class="novel-rewrite-reason">${escapeHtml(item.conflict?'对应文字已手动修改，已保留编辑稿，请在左侧处理。':item.valid?item.reason:item.invalidReason)}</p><div class="novel-rewrite-decision"><span class="novel-rewrite-state">${item.conflict?'需核对':item.accepted?'已同步正文':item.valid?'待处理':'不可应用'}</span><button type="button" data-rewrite-decision="accepted" data-applied="${Boolean(item.accepted)}" data-invalid="${!item.valid}" ${item.valid&&!item.accepted?'':'disabled'}>${item.accepted?'已接受':'接受'}</button><button type="button" data-rewrite-locate data-invalid="${!item.valid||Boolean(item.conflict)}">定位</button>${renderNovelActionMenu('更多',`<button type="button" data-rewrite-ignore>隐藏</button><button type="button" data-rewrite-decision="pending" data-invalid="${!item.valid}" ${item.valid?'':'disabled'}>恢复</button>`,`proposal-${item.proposalId}`)}</div>`;
        section.append(article);
      }
      if(!shown.length){const empty=document.createElement('p');empty.className='text-empty is-small';empty.textContent=`本章有 ${ignored} 条已隐藏建议，可恢复后继续查看。`;section.append(empty);}
      proposalList.append(section);
    }
    if(!proposalList.children.length){const empty=document.createElement('p');empty.className='text-empty is-small';empty.textContent='当前筛选下没有建议，可切换筛选继续查看。';proposalList.append(empty);}
    updateAvailability();
    if(focusKey){
      const card=[...proposalList.querySelectorAll('[data-proposal-id]')].find(node=>node.dataset.proposalId===focusKey.proposalId);
      const menu=[...proposalList.querySelectorAll('[data-novel-menu-key]')].find(node=>node.dataset.novelMenuKey===focusKey.menu);
      const chapter=[...proposalList.querySelectorAll('.novel-rewrite-chapter')].find(node=>node.dataset.chapterId===focusKey.chapterId);
      const target=menu?.querySelector('summary')||(focusKey.locate?card?.querySelector('[data-rewrite-locate]'):card?.querySelector(`[data-rewrite-decision="${focusKey.decision}"]:not(:disabled)`))||chapter?.querySelector('summary')||proposalFilter;
      target.focus({preventScroll:true});
    }
  }
  function renderHistory(){historyList.replaceChildren();if(!activeWork){historyList.innerHTML='<p class="text-empty is-small">当前页面还没有小说版本记录。</p>';return;}for(const chapter of activeWork.chapters){const block=document.createElement('section');block.className='novel-version-chapter';block.innerHTML=`<header><strong>${escapeHtml(chapter.title)}</strong><small>${chapter.versions.length} 个版本</small></header>`;for(const version of [...chapter.versions].reverse()){const run=chapterRun(activeWork,version.versionId),row=document.createElement('article');row.className=version.versionId===chapter.activeVersionId?'is-current':'';row.innerHTML=`<div><strong>v${version.versionNumber}${version.parentVersionId?' · 修改版':' · 原版'}</strong><small>${run?`${run.result?.aiRisk?`本章AI分 ${scoreText(run,chapter.chapterId)}`:'重复与水稿检测完成'} · ${new Date(run.createdAt).toLocaleString()}`:'待检测'}${version.versionId===chapter.activeVersionId?' · 当前版本':''}</small></div><div><button type="button" class="text-secondary" data-download-version="${escapeHtml(version.versionId)}" data-download-chapter="${escapeHtml(chapter.chapterId)}">下载章节</button>${run?`<button type="button" class="text-secondary" data-view-run="${escapeHtml(run.runId)}" data-view-chapter="${escapeHtml(chapter.chapterId)}">查看结果/报告</button>`:''}</div>`;block.append(row);}historyList.append(block);}}
  function syncMaterials(){
    const liveIds=new Set(chapters.map(chapter=>chapter.id));
    let changed=false;
    for(const work of history.works){
      const remaining=work.chapters.filter(chapter=>liveIds.has(chapter.chapterId));
      if(remaining.length===work.chapters.length)continue;
      changed=true;work.chapters=remaining;
      const savedIds=new Set(remaining.map(chapter=>chapter.chapterId));
      work.runs=work.runs.filter(run=>Object.keys(run.versionIds||{}).some(id=>savedIds.has(id)));
      work.batches=work.batches.filter(batch=>batch.proposals.some(item=>savedIds.has(item.chapterId)));
    }
    history.works=history.works.filter(work=>work.chapters.length);
    activeWork=workByTitle(history,getWorkTitle().trim())||history.works.find(work=>work.workId===activeWork?.workId)||null;
    if(changed)persist();
    renderHistory();
  }
  async function captureDetection({workTitle,detectedChapters,result,reportMeta,runId,isCurrent=()=>true}){
    const matchesMaterials=()=>isCurrent()&&getWorkTitle().trim()===workTitle&&detectedChapters.every(chapter=>chapters.some(live=>live.id===chapter.id&&live.title===chapter.title&&live.content===chapter.content&&live.version===chapter.version));
    if((!result?.aiRisk&&!result?.quality)||!matchesMaterials())return false;
    // 内容校验完成后再提交记录，避免异步期间删除的章节被重新写入。
    const previous=workByTitle(history,workTitle);
    const existingRun=runId&&previous?.runs.find(run=>run.runId===runId);
    if(existingRun){
      // 水稿或重试回包只补充同一次检测，不替换生成建议时持有的作品对象。
      existingRun.result=clone(result);existingRun.reportMeta=clone(reportMeta);
      await persist();renderHistory();return true;
    }
    const work=previous?clone(previous):{workId:globalThis.crypto?.randomUUID?.()||`work-${Date.now()}`,workTitle,chapters:[],runs:[],batches:[],updatedAt:null};
    const versionIds={};
    for(const chapter of detectedChapters){
      const {version}=await ensureVersion(work,chapter);
      if(!matchesMaterials())return false;
      versionIds[chapter.id]=version.versionId;
    }
    const run={runId:runId||globalThis.crypto?.randomUUID?.()||`run-${Date.now()}`,versionIds,result:clone(result),reportMeta:clone(reportMeta),createdAt:new Date().toISOString()};
    work.runs.push(run);work.updatedAt=run.createdAt;
    const index=history.works.findIndex(item=>item.workId===work.workId);
    if(index<0)history.works.push(work);else history.works[index]=work;
    activeWork=work;
    if(!panel.hasAttribute('data-merged'))panel.hidden=false;
    await persist();
    renderHistory();
    return true;
  }
  async function generate(){if(!canUseSuggestions()){message('正文已修改或正在检测，请先完成本次检测后生成建议。','is-warning');return;}const workTitle=getWorkTitle().trim();if(!workTitle){message('请先填写作品名称。','is-warning');return;}const selected=chapters.filter(item=>item.selected),work=getWork?getWork(workTitle):workByTitle(history,workTitle);if(!selected.length||!work){message(source==='quality'?'请先完成所选章节的重复与水稿检测。':'请先完成所选章节的AI检测。','is-warning');return;}const requestChapters=[];for(const chapter of selected){const saved=work.chapters.find(item=>item.chapterId===chapter.id),version=saved&&currentVersion(saved),run=version&&chapterRun(work,version.versionId);if(!version||version.versionNumber!==Number(chapter.version||1)||!run?.result?.[source==='quality'?'quality':'aiRisk']||await hashNovelContent(chapter.content||'')!==version.contentHash){message(`章节“${chapter.title}”正文或检测结果已变化，请先重新检测。`,'is-warning');return;}const scoped=selectNovelChapterResult(run.result[source==='quality'?'quality':'aiRisk'],chapter.id,{allowSingleChapter:Object.keys(run.versionIds||{}).length===1});if(!scoped){message(`章节“${chapter.title}”没有独立检测结果，请重新检测。`,'is-warning');return;}const fragments=source==='quality'?qualityRewriteFragments(chapter,scoped):(scoped.fragments||[]).filter(item=>['ai','suspected-ai'].includes(item.label));if(!fragments.length)continue;requestChapters.push({localId:chapter.id,title:chapter.title,version:version.versionNumber,content:version.content,contentHash:version.contentHash,fragments:fragments.map(item=>({fragmentId:item.fragmentId,start:item.start,end:item.end,text:item.text,label:item.label,...(item.guidance?{guidance:item.guidance}:{})}))});}if(!requestChapters.length){message(source==='quality'?'所选章节没有可优化的重复或水稿片段。':'所选章节没有AI或疑似AI片段可改写。','is-warning');return;}const generation=++requestGeneration,button=panel.querySelector('[data-rewrite-generate]');generating=true;button.disabled=true;activeBatch=null;sessions.clear();drafts.clearUndo();proposalFilter.value='all';renderProposals();message(source==='quality'?'正在生成水稿优化建议…':'正在生成小说化改写建议…');try{const response=await apiInvoke({action:'rewrite',...(source==='quality'?{source}:{}),work:{title:workTitle},chapters:requestChapters});if(generation!==requestGeneration)return;if(!canUseSuggestions())throw new Error('正文已修改，请重新检测后生成建议。');const parentByChapter=new Map(requestChapters.map(item=>{const saved=work.chapters.find(chapter=>chapter.chapterId===item.localId);return[item.localId,saved.versions.find(version=>version.versionNumber===item.version&&version.contentHash===item.contentHash)];}));if(requestChapters.some(item=>{const saved=work.chapters.find(chapter=>chapter.chapterId===item.localId);return saved.activeVersionId!==parentByChapter.get(item.localId)?.versionId;}))throw new Error('章节版本已经变化，请重新生成建议。');const proposals=response.proposals.map(item=>({...item,parentVersionId:parentByChapter.get(item.chapterId).versionId,decision:'pending',accepted:false}));const checked=[];for(const [chapterId] of new Map(requestChapters.map(item=>[item.localId,[]]))){const source=parentByChapter.get(chapterId).content;checked.push(...inspectRewriteProposals(source,proposals.filter(item=>item.chapterId===chapterId)));}activeBatch={batchId:globalThis.crypto?.randomUUID?.()||`batch-${Date.now()}`,workId:work.workId,proposals:checked,createdAt:new Date().toISOString(),notice:response.notice};work.batches.push(activeBatch);for(const [chapterId,parent] of parentByChapter)sessions.set(chapterId,createRewriteDraftSession(parent.content,checked.filter(item=>item.chapterId===chapterId),{maxLength:drafts?.maxLength}));await persist();renderProposals();message('建议已生成，请逐条核对。','is-success');}catch(error){if(generation===requestGeneration)message(error.message||'改写建议生成失败。','is-warning');}finally{if(generation===requestGeneration){generating=false;renderProposals();}}}
  function syncSessions(){
    let changed=false;
    for(const [chapterId,session] of sessions){
      const content=drafts?.content(chapterId);
      if(content!=null)session.sync(content);
      const values=new Map(session.values().map(item=>[item.proposalId,item]));
      for(const item of activeBatch?.proposals||[]){const value=values.get(item.proposalId);if(value){changed ||= item.decision!==value.decision||item.accepted!==value.accepted||Boolean(item.conflict)!==value.conflict;Object.assign(item,{decision:value.decision,accepted:value.accepted,conflict:value.conflict});}}
    }
    return changed;
  }
  drafts.registerHistory({capture:()=>({batch:activeBatch?.batchId,sessions:[...sessions].map(([id,session])=>[id,session.snapshot()])}),restore:value=>{if(value.batch!==activeBatch?.batchId)return;for(const [id,snapshot] of value.sessions)sessions.get(id)?.restore(snapshot);syncSessions();renderProposals();}});
  function setIgnored(predicate,ignored){
    if(!activeBatch||drafts?.busy()||generating)return;
    // 隐藏状态独立于接受/恢复状态，不改正文，也不占用正文撤销步骤。
    for(const item of activeBatch.proposals)if(predicate(item))item.ignored=ignored;
    if(!ignored)proposalFilter.value='all';
    renderProposals();persist();
    message(ignored?'已暂时隐藏该建议，可通过恢复隐藏建议重新显示。':'已恢复隐藏的建议。','is-success');
  }
  function locateProposal(id){
    if(!activeBatch||drafts?.busy()||generating)return;
    syncSessions();
    const item=activeBatch.proposals.find(item=>item.proposalId===id&&!item.ignored);
    const range=item&&sessions.get(item.chapterId)?.range(id);
    if(!range){message('对应文字已手动修改，请在左侧核对。','is-warning');return;}
    const scrollBox=panel.parentElement,previousScroll=scrollBox.scrollTop;
    onDraftApplied({chapterId:item.chapterId,...range});
    scrollBox.scrollTop=previousScroll;
  }
  function setDecision(predicate,decision,locate=false){
    if(!activeBatch||drafts?.busy()||generating)return;
    syncSessions();let conflicts=0,changed=false;const affected=[];
    const ignoredIds=new Set(activeBatch.proposals.filter(item=>item.ignored).map(item=>item.proposalId));
    const eligible=item=>predicate(item)&&(decision!=='accepted'||!ignoredIds.has(item.proposalId));
    const scrollBox=panel.parentElement,previousScroll=scrollBox.scrollTop;
    try{
      drafts.transaction(()=>{for(const [chapterId,session] of sessions){
        const ids=session.values().filter(eligible).map(item=>item.proposalId);
        const result=session.decide(eligible,decision);conflicts+=result.conflicts.length;
        if(result.content!==drafts.content(chapterId)){drafts.set(chapterId,result.content);changed=true;const range=ids.map(id=>session.range(id)).find(Boolean);if(range)affected.push({chapterId,...range});}
      }});
      if((decision==='accepted'&&proposalFilter.value!=='accepted')||(decision==='pending'&&proposalFilter.value==='accepted'))proposalFilter.value='all';
      syncSessions();renderProposals();persist();
      if(changed)onDraftApplied(locate?affected[0]:null);
      scrollBox.scrollTop=previousScroll;
      message(conflicts?`已同步可应用的建议；${conflicts} 条涉及手动编辑，已保留，请在左侧处理。`:decision==='accepted'?'已接受，修改已同步到左侧正文；点击开始检测可保存并复检。':decision==='pending'?'已恢复建议对应的原文，手动编辑已保留。':'正文已同步。',conflicts?'is-warning':'is-success');
    }catch(error){syncSessions();renderProposals();message(error.message,'is-warning');}
  }
  // 开始检测时才提交草稿为不可变版本；失败重试复用同一稿次。
  async function prepareDetection({workTitle,documents,isCurrent=()=>true,acceptedProposalIds={}}){
    const assertCurrent=()=>{if(!isCurrent())throw new Error('材料已变化，本次检测准备已取消。');};
    assertCurrent();
    syncSessions();
    const changed=documents.filter(doc=>chapters.find(chapter=>chapter.id===doc.id)?.content!==doc.content);
    if(!changed.length)return [];
    const work=ensureWork(workTitle),created=[];
    for(const doc of changed){
      const live=clone(chapters.find(chapter=>chapter.id===doc.id));
      if(!live)throw new Error('章节列表已变化，请重新选择章节检测。');
      const {saved,version:parent}=await ensureVersion(work,live);
      assertCurrent();
      const version=await createChapterVersion({chapterId:doc.id,title:live.title,content:doc.content,parentVersionId:parent.versionId,versionNumber:Math.max(...saved.versions.map(item=>item.versionNumber))+1,acceptedProposalIds:[...(sessions.get(doc.id)?.acceptedIds()||[]),...(acceptedProposalIds[doc.id]||[])]});
      assertCurrent();
      created.push({chapterId:doc.id,saved,version});
    }
    for(const {saved,version} of created){saved.versions.push(version);saved.activeVersionId=version.versionId;}
    if(activeBatch)activeBatch.applied=true;
    persist();renderHistory();
    return created.map(({chapterId,version})=>({chapterId,content:version.content,versionNumber:version.versionNumber,versionId:version.versionId}));
  }
  function showSnapshot(run,chapterId){
    if(!canOpenSnapshot()){message('当前正在检测或有未检测的编辑稿，请先完成检测或恢复本次送检原文，再查看历史结果。','is-warning');return;}
    requestGeneration++;generating=false;activeBatch=null;sessions.clear();renderProposals();
    const snapshot=clone(run);
    snapshot.selectedChapterId=chapterId;
    snapshot.sourceChapters=Object.entries(run.versionIds||{}).flatMap(([chapterId,versionId])=>{
      const saved=activeWork.chapters.find(item=>item.chapterId===chapterId),version=saved?.versions.find(item=>item.versionId===versionId);
      return version?[{id:chapterId,title:version.title,content:version.content,platform:saved.platform}]:[];
    });
    onShowSnapshot(snapshot);
  }
  proposalList.addEventListener('click',event=>{
    const restoreIgnored=event.target.closest('[data-restore-ignored-chapter]');
    if(restoreIgnored){setIgnored(item=>item.chapterId===restoreIgnored.dataset.restoreIgnoredChapter,false);return;}
    const restore=event.target.closest('[data-restore-chapter]');
    if(restore){setDecision(item=>item.chapterId===restore.dataset.restoreChapter&&item.accepted,'pending');return;}
    const chapterButton=event.target.closest('[data-accept-chapter]');
    if(chapterButton){setDecision(item=>item.chapterId===chapterButton.dataset.acceptChapter,'accepted',true);return;}
    const article=event.target.closest('[data-proposal-id]');
    if(!article)return;
    const id=article.dataset.proposalId;
    if(event.target.closest('[data-rewrite-locate]')){locateProposal(id);return;}
    if(event.target.closest('[data-rewrite-ignore]')){setIgnored(item=>item.proposalId===id,true);return;}
    const decision=event.target.closest('[data-rewrite-decision]');
    if(decision)setDecision(item=>item.proposalId===id,decision.dataset.rewriteDecision,true);
  });
  historyList.addEventListener('click',event=>{const download=event.target.closest('[data-download-version]');if(download&&activeWork){const chapter=activeWork.chapters.find(item=>item.chapterId===download.dataset.downloadChapter),version=chapter?.versions.find(item=>item.versionId===download.dataset.downloadVersion);if(version){const file=chapterTextDownload({workTitle:activeWork.workTitle,chapterTitle:chapter.title,versionNumber:version.versionNumber,content:version.content});message(`已下载：${saveBlob(file)}`,'is-success');}return;}const view=event.target.closest('[data-view-run]');if(view&&activeWork){const run=activeWork.runs.find(item=>item.runId===view.dataset.viewRun);if(run)showSnapshot(run,view.dataset.viewChapter);}});
  panel.querySelector('[data-rewrite-generate]').addEventListener('click',generate);
  panel.querySelector('[data-rewrite-accept-all]').addEventListener('click',()=>setDecision(()=>true,'accepted'));
  panel.querySelector('[data-rewrite-restore-ignored]').addEventListener('click',()=>setIgnored(()=>true,false));
  panel.querySelector('[data-rewrite-restore-all]').addEventListener('click',()=>setDecision(item=>item.accepted,'pending'));
  return {captureDetection,prepareDetection,syncMaterials,getWork:title=>workByTitle(history,title),persistHistory:persist,acceptedIds(){syncSessions();return Object.fromEntries([...sessions].map(([id,session])=>[id,session.acceptedIds()]));},refresh(){if(syncSessions())renderProposals();else updateAvailability();},invalidateSuggestions(){requestGeneration++;generating=false;activeBatch=null;sessions.clear();renderProposals();},async restore(){try{history=await store.load();activeWork=history.works.at(-1)||null;if(activeWork){if(!panel.hasAttribute('data-merged'))panel.hidden=false;activeBatch=activeWork.batches?.at(-1)||null;const restored=activeWork.chapters.map(saved=>{const version=currentVersion(saved);return{id:saved.chapterId,title:saved.title,content:version?.content||'',platform:saved.platform||'unknown',source:saved.source||null,file:null,version:version?.versionNumber||1,status:chapterRun(activeWork,version?.versionId)?'已检测':'待检测',selected:true};});onRestore({workTitle:activeWork.workTitle,chapters:restored});}renderProposals();renderHistory();}catch(error){message(`${error.message} 已忽略损坏的本地历史。`,'is-warning');history={schemaVersion:1,works:[],updatedAt:null};renderHistory();}},show(){if(activeWork&&!panel.hasAttribute('data-merged'))panel.hidden=false;}};
}
