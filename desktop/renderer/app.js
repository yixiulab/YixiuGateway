const API = 'http://127.0.0.1:3427';
let state = null;
let filter = 'all';
const $ = id => document.getElementById(id);
function toast(msg){ const t=$('toast'); t.textContent=msg; t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),3200); }
async function api(path, body){ const r=await fetch(API+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}); const j=await r.json().catch(()=>({})); if(!r.ok) throw new Error((j.error&&j.error.message)||('HTTP '+r.status)); return j; }
function fmt(n){ return Number(n||0).toLocaleString('zh-CN'); }
function esc(s){ return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
async function copyText(text){ await navigator.clipboard.writeText(text); toast('已复制'); }
async function load(){
  try{
    state = await api('/api/state');
    if($('versionText')) $('versionText').textContent='v'+(state.appVersion||'')+' · Windows 便携版';
    $('sideStatus').innerHTML='<span class="dot green"></span>API 正在监听';
    $('todayCalls').textContent=fmt(state.totals.todayCalls);
    $('successRate').textContent='成功率 '+state.totals.successRate+'%';
    $('todayTokens').textContent=fmt(state.totals.todayTokens);
    $('avgLatency').textContent=state.totals.avgLatency? (state.totals.avgLatency/1000).toFixed(1)+' 秒':'--';
    let totalKeys=0, okKeys=0;
    for(const p of state.providers){ totalKeys+=p.keys.length; okKeys+=p.keys.filter(k=>k.status.code==='ok').length; }
    $('okKeys').textContent=okKeys; $('keySummary').textContent='共 '+totalKeys+' 个 Key'; $('sideKeys').textContent='Key '+totalKeys+' 个 · 可用 '+okKeys+' 个';
    $('tunnelState').textContent=state.tunnel.status==='running'?'已生成':(state.tunnel.status==='starting'?'生成中':(state.tunnel.error||'未启动'));
    $('tunnelUrl').textContent=state.tunnel.url||'本地模式';
    $('externalUrl').textContent=state.tunnel.url? state.tunnel.url+'/v1':'尚未生成';
    $('externalAddr').textContent=state.tunnel.url? state.tunnel.url+'/v1':'尚未生成';
    $('tunnelBadge').textContent=state.tunnel.status==='running'?'运行中':(state.tunnel.status==='starting'?'生成中':'未启动');
    $('tunnelBadge').className='pill '+(state.tunnel.status==='running'?'green':(state.tunnel.status==='starting'?'yellow':'gray'));
    $('sheetUrl').value=state.sheetUrl||'';
    if(document.activeElement!==$('fixedUrlInput')) $('fixedUrlInput').value=state.fixedUrl||(state.tunnel.url?state.tunnel.url+'/v1':'');
    $('tokenState').textContent=state.gatewayToken||'尚未生成';
    $('requestSummary').textContent='今日 '+state.totals.todayCalls+' 次 · 成功 '+state.totals.todayOk+' 次';
    document.querySelectorAll('.modeBtn').forEach(b=>b.classList.toggle('active', b.dataset.mode===state.routingMode));
    if($('modeLabel')) $('modeLabel').textContent=state.routingMode==='balanced'?'智能均衡':'顺序模式';
    const modeText=state.routingMode==='balanced'?'智能均衡：按额度、健康和速度分摊，不逮着新 Key 一直跑。':'顺序模式：主力优先，失败才切换。';
    if($('modeDesc')) $('modeDesc').textContent=modeText;
    if($('modeDescKeys')) $('modeDescKeys').textContent=modeText;
    renderQuota(); renderProviders(); renderRecent(); renderHistory(); renderGlobalModels(); renderCompanyCards();
  }catch(e){ $('sideStatus').innerHTML='<span class="dot"></span>未连接'; toast('网关未连接：'+e.message); }
}
function renderQuota(){
  const wrap=$('quotaList'); if(!wrap) return; wrap.innerHTML='';
  const rank=id=>id==='nvidia'?0:id==='cohere'?1:id.startsWith('cloudflare')?2:3;
  const sorted=state.providers.slice().sort((a,b)=>rank(a.id)-rank(b.id));
  const cf=sorted.filter(p=>p.id.startsWith('cloudflare'));
  if(cf.length){
    const s=(state.quotaSummary&&state.quotaSummary.cloudflare)||{accounts:cf.length,used:0,total:cf.length*10000,remaining:cf.length*10000};
    const pct=s.total?Math.min(100,Math.round(s.used*100/s.total)):0;
    const sum=document.createElement('div'); sum.className='quota-card';
    sum.innerHTML=`<strong>Cloudflare 合计（${s.accounts} 个账号）</strong><div class="muted">今日 Neurons 估算 · 每账号 10,000/天</div><div style="font-size:22px;font-weight:800;margin-top:8px">${fmt(s.used)} / ${fmt(s.total)}</div><div class="muted">剩余约 ${fmt(s.remaining)} Neurons</div><div class="bar"><div class="fill ${pct>80?'warn':''}" style="width:${pct}%"></div></div>`;
    wrap.appendChild(sum);
  }
  for(const p of sorted){
    const q=p.quota||{}; const pct=q.percent==null?0:q.percent;
    const title=p.id.startsWith('cloudflare')?('Cloudflare 账号 · '+p.name):p.id==='nvidia'?('NVIDIA · '+p.keys.length+' 把 Key'):p.id==='cohere'?('Cohere · '+p.keys.length+' 把 Key'):p.name;
    const keyLines=p.keys.map(k=>`<div class="muted">${esc(k.label)}：${esc(k.status.label)} · 今日 ${fmt(k.today.calls)} 次${p.id==='cohere'?' · 本月 '+fmt(k.monthCalls)+' 次':''}</div>`).join('');
    const div=document.createElement('div'); div.className='quota-card';
    div.innerHTML=`<strong>${esc(title)}</strong><div class="muted">${esc(q.label)}</div><div style="font-size:22px;font-weight:800;margin-top:8px">${fmt(q.used)}${q.total? ' / '+fmt(q.total):''}</div><div class="muted">${esc(q.unit||'')}${q.remaining!=null?' · 剩余约 '+fmt(q.remaining):''}</div><div class="bar"><div class="fill ${pct>80?'warn':''}" style="width:${pct}%"></div></div><div class="muted" style="margin-top:8px">今日成功 ${fmt(p.today.ok)} · 失败 ${fmt(p.today.fail)}</div>${keyLines}`;
    wrap.appendChild(div);
  }
}
function renderCompanyCards(){
  const wrap=$('companyCards'); if(!wrap) return; wrap.innerHTML='';
  const groups=[]; const byKey={};
  for(const p of state.providers){
    const fam=p.id.startsWith('cloudflare')?'cloudflare':p.id;
    if(!byKey[fam]){ byKey[fam]={fam,name:fam==='cloudflare'?'Cloudflare':p.name,keys:0,calls:0,ok:false,items:[]}; groups.push(byKey[fam]); }
    const g=byKey[fam]; g.keys+=p.keys.length; g.calls+=(p.today.calls||0); if(p.keys.some(k=>k.status.code==='ok')) g.ok=true; for(const k of p.keys) g.items.push({pid:p.id,keyId:k.id,enabled:k.enabled});
  }
  const marks={nvidia:['N','nvidia'],cohere:['C','cohere'],cloudflare:['CF','cloudflare'],vertex:['V','vertex'],gemini:['G','gemini']};
  for(const g of groups){
    const m=marks[g.fam]||['G','gemini'];
    const d=document.createElement('div'); d.className='company-card';
    const on=g.items.some(x=>x.enabled);
    d.innerHTML=`<div class="company-head"><span class="brand-mark ${m[1]}">${m[0]}</span><strong>${esc(g.name)}</strong><span class="pill ${g.ok?'green':'gray'}"><span class="dot"></span>${g.ok?'已连接':'未连接'}</span></div><div class="company-stats"><div><span>Key 数量</span><strong>${fmt(g.keys)}</strong></div><div><span>今日调用</span><strong>${fmt(g.calls)}</strong></div></div><div class="company-switch"><span>${on?'已启动':'已停止'}</span><label class="switch"><input type="checkbox" ${on?'checked':''}><span class="slider"></span></label></div>`;
    d.querySelector('input').addEventListener('change', async e=>{ const v=e.target.checked; for(const it of g.items){ await api('/api/keys',{action:'toggle',providerId:it.pid,keyId:it.keyId,enabled:v}); } toast(g.name+(v?' 已启动':' 已停止')); load(); });
    wrap.appendChild(d);
  }
}
function renderProviders(){
  const wrap=$('providers'); wrap.innerHTML='';
  const display=[]; let cfGroup=null;
  for(const p of state.providers){
    if(p.id.startsWith('cloudflare')){
      if(!cfGroup){ cfGroup={id:'cloudflare-group',name:'Cloudflare',models:p.models.slice(),keys:[],today:{calls:0,tokens:0}}; display.push(cfGroup); }
      cfGroup.today.calls+=(p.today.calls||0); cfGroup.today.tokens+=(p.today.tokens||0);
      for(const k of p.keys) cfGroup.keys.push(Object.assign({},k,{_pid:p.id,_pname:p.name}));
    } else display.push(p);
  }
  for(const p of display){
    const div=document.createElement('div'); div.className='provider'; div.dataset.providerId=p.id;
    const pmk=p.id.startsWith('cloudflare')?['CF','cloudflare']:p.id==='nvidia'?['N','nvidia']:p.id==='cohere'?['C','cohere']:p.id==='vertex'?['V','vertex']:['G','gemini'];
    div.innerHTML=`<div class="provider-top"><div style="display:flex;gap:12px;align-items:flex-start"><span class="brand-mark ${pmk[1]}">${pmk[0]}</span><span class="dragHandle" draggable="true" title="按住拖动调整供应商顺序">☰</span><div><h3>${esc(p.name)}</h3><div class="models">${esc(p.models.join(' · '))}</div><div class="muted">今日 ${fmt(p.today.calls)} 次 · Tokens ${fmt(p.today.tokens)} · 顺序模式可拖动 Key 行调整先后</div></div></div><span class="pill ${p.keys.some(k=>k.status.code==='ok')?'green':'gray'}">${p.keys.length} 个 Key</span>${p.keys.length?'':'<button class="btn danger small delProvider">删除供应商</button>'}</div>`;
    const handle=div.querySelector('.dragHandle'); handle.addEventListener('dragstart', e=>{ div.classList.add('dragging'); e.dataTransfer.effectAllowed='move'; }); handle.addEventListener('dragend', async ()=>{ div.classList.remove('dragging'); await saveProviderOrder(wrap); }); div.addEventListener('dragover', e=>{ e.preventDefault(); const dragging=wrap.querySelector('.provider.dragging'); if(dragging&&dragging!==div){ const rect=div.getBoundingClientRect(); const after=(e.clientY-rect.top)>rect.height/2; wrap.insertBefore(dragging, after?div.nextSibling:div); } });
    const dp=div.querySelector('.delProvider'); if(dp) dp.addEventListener('click', async ()=>{ if(!confirm('删除这个供应商？')) return; await api('/api/keys',{action:'deleteProvider',providerId:p.id}); toast('供应商已删除'); load(); });
    const table=document.createElement('table');
    table.innerHTML='<thead><tr><th>Key</th><th>状态</th><th>今日</th><th>启用</th><th>操作</th></tr></thead>';
    const tbody=document.createElement('tbody');
    if(!p.keys.length){ tbody.innerHTML='<tr><td colspan="5" class="muted">还没有 Key，在下方添加，或从 Google 表格导入。</td></tr>'; }
    for(const k of p.keys){
      const pid=k._pid||p.id;
      const tr=document.createElement('tr'); tr.draggable=true; tr.dataset.keyId=k.id; tr.dataset.providerId=pid; tr.title='拖动调整顺序';
      tr.innerHTML=`<td><strong>${esc(k.label)}</strong><div class="muted mono">${esc(k.masked)} · ${esc(k.source)}${k._pname?' · '+esc(k._pname):''}</div></td><td><span class="pill ${k.status.color}"><span class="dot"></span>${esc(k.status.label)}</span><div class="muted">${esc(k.lastError||'')}</div></td><td>${fmt(k.today.calls)} 次<div class="muted">成功 ${fmt(k.today.ok)} · Tokens ${fmt(k.today.tokens)}</div></td><td><label class="switch"><input type="checkbox" ${k.enabled?'checked':''}><span class="slider"></span></label></td><td><button class="btn ghost small up">上移</button> <button class="btn ghost small down">下移</button> <button class="btn soft small test">测试</button> <button class="btn danger small del">删除</button></td>`;
      tr.querySelector('input').addEventListener('change', async e=>{ await api('/api/keys',{action:'toggle',providerId:pid,keyId:k.id,enabled:e.target.checked}); toast('已更新'); load(); });
      tr.querySelector('.up').addEventListener('click', async ()=>{ const prev=tr.previousElementSibling; if(prev&&prev.dataset.providerId===pid) tbody.insertBefore(tr,prev); await saveOrder(pid,tbody); });
      tr.querySelector('.down').addEventListener('click', async ()=>{ const next=tr.nextElementSibling; if(next&&next.dataset.providerId===pid) tbody.insertBefore(next,tr); await saveOrder(pid,tbody); });
      tr.addEventListener('dragstart', e=>{ tr.classList.add('dragging'); e.dataTransfer.effectAllowed='move'; });
      tr.addEventListener('dragend', async ()=>{ tr.classList.remove('dragging'); await saveOrder(pid,tbody); });
      tr.addEventListener('dragover', e=>{ e.preventDefault(); const dragging=tbody.querySelector('.dragging'); if(dragging&&dragging!==tr&&dragging.dataset.providerId===pid){ const rect=tr.getBoundingClientRect(); const after=(e.clientY-rect.top)>rect.height/2; tbody.insertBefore(dragging, after?tr.nextSibling:tr); } });
      tr.querySelector('.test').addEventListener('click', async ()=>{ toast('正在测试 '+k.label); try{ const r=await api('/api/keys/test',{providerId:pid,keyId:k.id}); toast(r.ok?'测试通过':'测试返回 '+r.status); }catch(e){ toast(e.message); } load(); });
      tr.querySelector('.del').addEventListener('click', async ()=>{ if(!confirm('删除这个 Key？')) return; await api('/api/keys',{action:'delete',providerId:pid,keyId:k.id}); toast('已删除'); load(); });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody); div.appendChild(table); wrap.appendChild(div);
  }
}
let globalModelsSignature='';
function renderGlobalModels(){
  const wrap=$('globalModels'); if(!wrap) return;
  const families=state.modelCatalog||[];
  const sig=JSON.stringify(families.map(f=>[f.key,f.providerIds,f.models,f.options.map(o=>o.id)]));
  if(sig===globalModelsSignature) return; globalModelsSignature=sig;
  wrap.innerHTML='';
  const marks={nvidia:['N','nvidia'],cohere:['C','cohere'],cloudflare:['CF','cloudflare'],vertex:['V','vertex'],gemini:['G','gemini']};
  for(const f of families){
    const div=document.createElement('div'); div.className='famCard';
    const mk=marks[f.key]||['G','gemini'];
    const current=(f.models&&f.models[0])||((f.options||[])[0]||{}).id||'';
    div.innerHTML=`<div class="famBrand"><span class="brand-mark ${mk[1]}">${mk[0]}</span><strong>${esc(f.label)}</strong></div><label class="famLabel">当前模型</label><select class="famSelect">${(f.options||[]).map(m=>`<option value="${esc(m.id)}" ${m.id===current?'selected':''}>${esc(m.id)}</option>`).join('')}</select>`;
    div.querySelector('.famSelect').addEventListener('change', async e=>{ const models=[e.target.value]; for(const pid of f.providerIds){ await api('/api/models/apply',{providerId:pid,models}); } toast(f.label+' 模型已切换'); globalModelsSignature=''; load(); });
    wrap.appendChild(div);
  }
}
async function saveProviderOrder(wrap){ const providerIds=[...wrap.querySelectorAll('.provider[data-provider-id]')].map(x=>x.dataset.providerId); await api('/api/providers/reorder',{providerIds}); toast('供应商顺序已保存'); }
async function saveOrder(providerId,tbody){ const keyIds=[...tbody.querySelectorAll('tr[data-key-id]')].map(x=>x.dataset.keyId); await api('/api/keys/reorder',{providerId,keyIds}); toast('顺序已保存'); }
let historyExpanded=false;
function renderHistory(){
  const wrap=$('history'); if(!wrap) return; wrap.innerHTML='';
  const rows=state.history||[];
  if(!rows.length){ wrap.innerHTML='<div><span>暂无历史</span><span>--</span></div>'; return; }
  const show=historyExpanded?rows:rows.slice(0,7);
  for(const h of show){
    const d=document.createElement('div');
    const rate=h.calls?Math.round(h.ok*100/h.calls):100;
    d.innerHTML=`<span>${esc(h.date)}<br><span class="muted">调用 ${fmt(h.calls)} · 成功 ${fmt(h.ok)} · 失败 ${fmt(h.fail)} · 成功率 ${rate}% · Tokens ${fmt(h.tokens)}</span></span><span class="pill ${h.calls?(rate>=90?'green':rate>=70?'yellow':'red'):'gray'}">${h.calls?rate+'%':'--'}</span>`;
    wrap.appendChild(d);
  }
  if(rows.length>7){
    const b=document.createElement('button'); b.className='btn soft'; b.style.marginTop='10px';
    b.textContent=historyExpanded?'收起，只看最近 7 天':'展开最近 30 天';
    b.addEventListener('click',()=>{ historyExpanded=!historyExpanded; renderHistory(); });
    wrap.appendChild(b);
  }
}
function renderRecent(){
  const wrap=$('recent'); wrap.innerHTML='';
  const rows=state.recent.filter(r=>filter==='all'||(filter==='ok'?r.ok:!r.ok));
  if(!rows.length){ wrap.innerHTML='<div><span>暂无请求</span><span>--</span></div>'; return; }
  for(const r of rows.slice(0,20)){
    const d=document.createElement('div');
    const when=r.ts?new Date(r.ts).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
    const detail=[when, r.latencyMs?('耗时 '+(r.latencyMs/1000).toFixed(1)+'s'):'', r.tokens?('Tokens '+fmt(r.tokens)):'', (!r.ok&&r.error)?esc(r.error):''].filter(Boolean).join(' · ');
    d.innerHTML=`<span>${esc(r.provider)} · ${esc(r.model)}<br><span class="muted">${detail}</span></span><span class="pill ${r.ok?'green':'red'}">${r.ok?'成功':'失败 '+(r.status||'网络')}</span>`;
    wrap.appendChild(d);
  }
}
document.querySelectorAll('.nav').forEach(b=>b.onclick=()=>{ document.querySelectorAll('.nav').forEach(x=>x.classList.remove('active')); b.classList.add('active'); $('pageTitle').textContent=b.textContent; document.getElementById(b.dataset.target).scrollIntoView({behavior:'smooth',block:'start'}); });
$('topTunnel').onclick=()=>document.getElementById('tunnel').scrollIntoView({behavior:'smooth'});
$('addFocus').onclick=()=>{ document.getElementById('overview').scrollIntoView({behavior:'smooth',block:'start'}); setTimeout(()=>$('newKey').focus(),350); };
$('refreshBtn').onclick=load;
document.querySelectorAll('.modeBtn').forEach(b=>b.onclick=async()=>{ await api('/api/routing',{mode:b.dataset.mode}); toast(b.dataset.mode==='balanced'?'已切换智能均衡':'已切换顺序模式'); load(); });

document.querySelectorAll('.filterBtn').forEach(b=>b.onclick=()=>{ filter=b.dataset.filter; document.querySelectorAll('.filterBtn').forEach(x=>x.classList.toggle('active',x===b)); renderRecent(); });
document.querySelectorAll('.copy').forEach(b=>b.onclick=()=>copyText($(b.dataset.copy).textContent));
$('copyModel').onclick=()=>copyText('group/free-eco');
$('addKeyBtn').onclick=async()=>{ const value=$('newKey').value.trim(); if(!value){ toast('请先粘贴 Key'); return; } $('addResult').textContent='正在识别这把 Key...'; try{ const r=await api('/api/keys',{action:'auto',value}); $('newKey').value=''; $('addResult').textContent=(r.imported?'已添加':'已更新')+'到 '+r.providerName+'。'; toast('Key 已保存'); load(); }catch(e){ $('addResult').textContent=e.message; toast(e.message); } };
$('newKey').addEventListener('keydown', e=>{ if(e.key==='Enter') $('addKeyBtn').click(); });
$('sheetBtn').onclick=async()=>{ const url=$('sheetUrl').value.trim(); if(!url){ toast('请粘贴表格链接'); return; } $('sheetResult').textContent='正在读取表格...'; try{ const r=await api('/api/sheet/import',{url}); $('sheetResult').textContent=`完成：新增 ${r.imported} 个，更新 ${r.updated} 个，跳过 ${r.skipped} 行。`+((r.details&&r.details.length)?' '+r.details.join('；'):''); toast('表格导入完成'); load(); }catch(e){ $('sheetResult').textContent=e.message; } };
$('namedStart').onclick=async()=>{ const hostname=$('namedHost').value.trim(); const token=$('namedToken').value.trim(); if(!hostname||!token){ toast('请填固定地址和 Tunnel 令牌'); return; } await api('/api/tunnel/named',{hostname,token}); toast('固定地址已保存并启动'); load(); };
$('tunnelStart').onclick=async()=>{ toast('正在生成外网地址，首次会下载隧道组件'); const r=await api('/api/tunnel/start',{}); if(r.tunnel&&r.tunnel.error) toast(r.tunnel.error); setTimeout(load,2500); };
$('tunnelReset').onclick=async()=>{ await api('/api/tunnel/reset',{}); toast('正在重置外网地址'); setTimeout(load,2500); };
$('tunnelStop').onclick=async()=>{ await api('/api/tunnel/stop',{}); toast('外网地址已停止'); load(); };
$('tokenReset').onclick=async()=>{ const r=await api('/api/token/reset',{}); $('tokenState').textContent=r.token; $('tokenBox').textContent='新令牌已生成，已显示在上面的网关令牌里。'; toast('令牌已重置'); load(); };
$('tokenCopy').onclick=()=>copyText($('tokenState').textContent);
$('tokenSave').onclick=async()=>{ const r=await api('/api/token/set',{token:$('tokenCustom').value.trim()}); $('tokenState').textContent=r.token; $('tokenCustom').value=''; $('tokenBox').textContent='令牌已保存并启用。'; toast('令牌已启用'); load(); };
$('copyAddr').onclick=async()=>{ const url=state&&state.tunnel.url?state.tunnel.url+'/v1':'http://127.0.0.1:3427/v1'; await copyText('接口地址：'+url+'\n模型：group/free-eco\nAPI Key：填网关令牌（外网必填，本地可空）'); };
$('fixedUrlEye').onclick=()=>{ const i=$('fixedUrlInput'); i.type=i.type==='password'?'text':'password'; $('fixedUrlEye').textContent=i.type==='password'?'显示':'隐藏'; };
$('fixedUrlSave').onclick=async()=>{ await api('/api/settings',{fixedUrl:$('fixedUrlInput').value.trim()}); toast('固定地址已保存'); load(); };
$('fixedUrlCopy').onclick=()=>copyText($('fixedUrlInput').value);
$('testAllBtn').onclick=async()=>{ if(!state) return; for(const p of state.providers){ for(const k of p.keys){ try{ await api('/api/keys/test',{providerId:p.id,keyId:k.id}); }catch(e){} } } toast('全部测试完成'); load(); };
async function checkUpdate(manual){ try{ const u=await api('/api/update/check'); if(u.hasUpdate){ $('updateBanner').style.display='block'; $('updateTitle').textContent='有新版本 v'+u.latest+'（当前 v'+u.current+'）'; $('updateNotes').textContent=u.notes||''; if(manual) toast('发现新版本 v'+u.latest); } else if(manual){ toast(u.error?('检查更新失败：'+u.error):'已是最新版本 v'+u.current); } }catch(e){ if(manual) toast('检查更新失败：'+e.message); } }
$('updateBtn').onclick=async()=>{ $('updateBtn').disabled=true; $('updateBtn').textContent='正在下载更新...'; try{ const r=await api('/api/update/apply',{}); if(r.updated){ toast('更新已下载，软件即将重启'); } else { toast('已是最新版本'); $('updateBanner').style.display='none'; } }catch(e){ toast(e.message); $('updateBtn').disabled=false; $('updateBtn').textContent='立即更新'; } };
function applyTheme(t){ document.body.classList.toggle('dark',t==='dark'); $('themeBtn').textContent=t==='dark'?'浅色':'深色'; try{localStorage.setItem('gateway-theme',t);}catch(e){} }
$('themeBtn').onclick=()=>applyTheme(document.body.classList.contains('dark')?'light':'dark');
try{ applyTheme(localStorage.getItem('gateway-theme')||'light'); }catch(e){}
$('checkUpdateBtn').onclick=()=>checkUpdate(true);
load(); setInterval(load,10000); checkUpdate(); setInterval(checkUpdate,300000);
