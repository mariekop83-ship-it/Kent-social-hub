/* Kent Social Hub — bottom-sheet pickers (vanilla JS, no dependencies).
 * 1) Native <select> → Kent-styled sheet with search. Opt in by id (server, country, upCountry, service, svc, plat, dom)
 *    or with data-sheet="country|server|service|platform|mail". The native select stays in the DOM, hidden, and keeps
 *    its .value and change/input events, so existing page scripts keep working.
 * 2) VaultSheet.pick({...}) opens the same sheet for any plain list (used by the Temp Email website field).
 */
(()=>{'use strict';
const SELECTOR='select#server,select#country,select#service,select#plat,select#svc,select#dom,select#upCountry,select[data-sheet]';
const KIND={
 country:{icon:'🌍',title:'Choose country',ph:'Search countries…',foot:'Countries are shown with their flags',sub:'Country selected',none:'Choose country'},
 server:{icon:'🖥️',title:'Choose server',ph:'Search servers…',foot:'Tap a server to select it',sub:'Server selected',none:'Choose server'},
 service:{icon:'📱',title:'Choose service',ph:'Search services…',foot:'Tap a service to select it',sub:'Service selected',none:'Choose service'},
 platform:{icon:'🌐',title:'Choose platform',ph:'Search platforms…',foot:'Tap a platform to select it',sub:'Platform selected',none:'Choose platform'},
 mail:{icon:'✉️',title:'Choose mail domain',ph:'Search domains…',foot:'Tap a domain to select it',sub:'Mail domain selected',none:'Choose mail domain'}
};
const ID_KIND={server:'server',country:'country',upCountry:'country',service:'service',svc:'service',plat:'platform',dom:'mail'};
const BRAND=[['whatsapp','🟢'],['telegram','✈️'],['facebook','🔵'],['instagram','📸'],['google','🔴'],['gmail','🔴'],['tiktok','🎵'],['youtube','▶️'],['discord','💬'],['snapchat','👻'],['linkedin','💼']];
const countryCodes={
'United States':'US','United States of America':'US','USA':'US','United Kingdom':'GB','UK':'GB','Nigeria':'NG','Canada':'CA','Australia':'AU','Germany':'DE','France':'FR','India':'IN','Pakistan':'PK','Indonesia':'ID','Brazil':'BR','Mexico':'MX','Spain':'ES','Italy':'IT','Netherlands':'NL','Turkey':'TR','Türkiye':'TR','South Africa':'ZA','Ghana':'GH','Kenya':'KE','Egypt':'EG','Japan':'JP','South Korea':'KR','Korea':'KR','China':'CN','Russia':'RU','Ukraine':'UA','Poland':'PL','Portugal':'PT','Sweden':'SE','Norway':'NO','Denmark':'DK','Finland':'FI','Switzerland':'CH','Belgium':'BE','Austria':'AT','Ireland':'IE','New Zealand':'NZ','Philippines':'PH','Vietnam':'VN','Thailand':'TH','Malaysia':'MY','Singapore':'SG','Argentina':'AR','Colombia':'CO','Chile':'CL','Peru':'PE','Morocco':'MA','Algeria':'DZ','Tunisia':'TN','Saudi Arabia':'SA','United Arab Emirates':'AE','UAE':'AE','Israel':'IL','Iraq':'IQ','Iran':'IR','Bangladesh':'BD','Nepal':'NP','Sri Lanka':'LK','Ethiopia':'ET','Tanzania':'TZ','Uganda':'UG','Cameroon':'CM','Senegal':'SN','Ivory Coast':'CI','Côte d’Ivoire':'CI','Cote dIvoire':'CI','Serbia':'RS','Romania':'RO','Greece':'GR','Czech Republic':'CZ','Czechia':'CZ','Hungary':'HU','Bulgaria':'BG','Croatia':'HR','Slovakia':'SK','Slovenia':'SI','Lithuania':'LT','Latvia':'LV','Estonia':'EE','Moldova':'MD','Kazakhstan':'KZ','Uzbekistan':'UZ','Afghanistan':'AF','Armenia':'AM','Azerbaijan':'AZ','Georgia':'GE','Hong Kong':'HK','Taiwan':'TW','Puerto Rico':'PR','Jamaica':'JM','Dominican Republic':'DO','Costa Rica':'CR','Panama':'PA','Uruguay':'UY','Venezuela':'VE','Paraguay':'PY','Bolivia':'BO','Ecuador':'EC','Guatemala':'GT','Honduras':'HN','El Salvador':'SV','Nicaragua':'NI','Iceland':'IS','Luxembourg':'LU','Cyprus':'CY','Qatar':'QA','Kuwait':'KW','Oman':'OM','Jordan':'JO','Lebanon':'LB','Yemen':'YE','Myanmar':'MM','Cambodia':'KH','Laos':'LA','Mongolia':'MN','Albania':'AL','North Macedonia':'MK','Bosnia and Herzegovina':'BA','Montenegro':'ME','Kosovo':'XK','Belarus':'BY','Kyrgyzstan':'KG','Tajikistan':'TJ','Turkmenistan':'TM','Libya':'LY','Sudan':'SD','Somalia':'SO','Rwanda':'RW','Zimbabwe':'ZW','Zambia':'ZM','Mozambique':'MZ','Angola':'AO','Botswana':'BW','Namibia':'NA','Madagascar':'MG','Mauritius':'MU','Seychelles':'SC','Malawi':'MW','Benin':'BJ','Togo':'TG','Burkina Faso':'BF','Niger':'NE','Mali':'ML','Guinea':'GN','Sierra Leone':'SL','Liberia':'LR','Gambia':'GM','Guinea-Bissau':'GW','Central African Republic':'CF','Chad':'TD','Gabon':'GA','Congo':'CG','Democratic Republic of the Congo':'CD','DR Congo':'CD','Equatorial Guinea':'GQ','Mauritania':'MR','Eritrea':'ER','Djibouti':'DJ','South Sudan':'SS','Lesotho':'LS','Eswatini':'SZ','Fiji':'FJ','Papua New Guinea':'PG','Samoa':'WS','Tonga':'TO','Vanuatu':'VU','Solomon Islands':'SB','Brunei':'BN','Timor-Leste':'TL'
};
const flag=code=>{code=String(code||'').trim().toUpperCase();if(!/^[A-Z]{2}$/.test(code)||code==='XX')return '🌐';return [...code].map(c=>String.fromCodePoint(127397+c.charCodeAt(0))).join('')};
function countryCode(opt){const raw=String(opt?.dataset?.code||opt?.dataset?.iso||opt?.value||'').trim();if(/^[A-Za-z]{2}$/.test(raw))return raw.toUpperCase();const name=String(opt?.textContent||raw).split(/[·|—-]/)[0].trim();return countryCodes[name]||countryCodes[raw]||''}
function kindOf(sel){const k=sel.dataset.sheet;if(k&&KIND[k])return k;return ID_KIND[sel.id]||'service'}
function brandIcon(text){const s=String(text||'').toLowerCase();for(const [k,i] of BRAND)if(s.includes(k))return i;if(/(^|\s)x(\s|$)/.test(s))return '𝕏';return '📱'}
function iconFor(kind,label,opt){
 if(kind==='country')return flag(countryCode(opt||{textContent:label}));
 if(kind==='server')return '🖥️';
 if(kind==='mail')return '✉️';
 if(kind==='platform'){const b=brandIcon(label);return b==='📱'?'🌐':b}
 return brandIcon(label);
}
function cleanText(o){return (o?.textContent||'').replace(/\s+/g,' ').trim()}
function mkIcon(icon,logo){const s=document.createElement('span');s.className='vs-ico';if(logo){const im=document.createElement('img');im.src=logo;im.alt='';im.loading='lazy';im.onerror=()=>{im.remove();s.textContent='📱'};s.appendChild(im)}else s.textContent=icon||'📱';return s}

/* ── trigger button shown in place of a native select ── */
const triggers=new Map();
function triggerView(sel){
 const k=kindOf(sel),K=KIND[k];const opt=sel.selectedOptions&&sel.selectedOptions[0];
 if(!opt||!opt.value)return {title:sel.dataset.sheetPlaceholder||K.none,sub:sel.disabled?'Choose the previous option first':'Tap to browse',icon:K.icon,logo:''};
 const label=cleanText(opt);
 return {title:label,sub:K.sub,icon:iconFor(k,label,opt),logo:opt.dataset.logo||''};
}
function updateTrigger(sel){
 const b=triggers.get(sel);if(!b)return;const v=triggerView(sel);
 b.disabled=sel.disabled;b.setAttribute('aria-expanded',String(!!(cur&&cur.sel===sel)));
 b.textContent='';const lab=document.createElement('span');lab.className='vs-lab';
 const t=document.createElement('b');t.textContent=v.title;const s=document.createElement('small');s.textContent=v.sub;lab.append(t,s);
 const ch=document.createElement('span');ch.className='vs-chev';ch.setAttribute('aria-hidden','true');ch.textContent='⌄';
 b.append(mkIcon(v.icon,v.logo),lab,ch);b.title=v.title;
}

/* ── sheet ── */
let ov=null,cur=null,lastFocus=null;
const fine=()=>{try{return !window.matchMedia('(pointer:coarse)').matches}catch(e){return true}};
function ensureSheet(){
 if(ov)return;
 ov=document.createElement('div');ov.className='vs-overlay';
 ov.innerHTML='<section class="vs-sheet" role="dialog" aria-modal="true" aria-labelledby="vsTitle"><div class="vs-grab"></div><div class="vs-head"><div class="vs-title" id="vsTitle"></div><button type="button" class="vs-close" aria-label="Close">×</button></div><input class="vs-search" type="search" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Search options"><div class="vs-meta"></div><div class="vs-list" role="listbox"></div><div class="vs-foot"></div></section>';
 document.body.appendChild(ov);
 ov.querySelector('.vs-close').addEventListener('click',()=>close());
 ov.addEventListener('click',e=>{if(e.target===ov)close()});
 const s=ov.querySelector('.vs-search');
 s.addEventListener('input',render);
 s.addEventListener('keydown',e=>{if(e.key==='Enter'){const f=ov.querySelector('.vs-list .vs-opt:not([disabled])');if(f){e.preventDefault();f.click()}}});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&cur)close()});
}
function openWith(src,sel){
 ensureSheet();cur={src,sel:sel||null};lastFocus=document.activeElement;
 const s=ov.querySelector('.vs-search');
 ov.querySelector('#vsTitle').textContent=src.title;
 s.value='';s.placeholder=src.placeholder||'Search…';
 ov.querySelector('.vs-foot').textContent=src.foot||'';
 ov.classList.add('vs-open');document.body.style.overflow='hidden';
 if(sel)updateTrigger(sel);
 render();
 if(fine())setTimeout(()=>{try{s.focus({preventScroll:true})}catch(e){}},80);
}
function close(){
 if(!ov||!cur)return;
 const old=cur;cur=null;ov.classList.remove('vs-open');document.body.style.overflow='';
 if(old.sel)updateTrigger(old.sel);
 if(lastFocus&&typeof lastFocus.focus==='function'){try{lastFocus.focus({preventScroll:true})}catch(e){}}
}
function choose(it){
 const src=cur.src;close();
 src.pick(it);
}
function render(){
 if(!cur)return;
 const q=ov.querySelector('.vs-search').value.trim().toLowerCase();
 const box=ov.querySelector('.vs-list'),meta=ov.querySelector('.vs-meta');
 const all=cur.src.items();const cv=String(cur.src.value()||'');
 const terms=q.split(/\s+/).filter(Boolean);
 const hit=all.filter(it=>!terms.length||terms.every(t=>(String(it.label)+' '+String(it.value)+' '+String(it.sub||'')).toLowerCase().includes(t)));
 const canCustom=!!(q&&cur.src.allowCustom&&/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(q)&&!all.some(it=>String(it.value).toLowerCase()===q));
 meta.textContent=`${hit.length} option${hit.length===1?'':'s'}`;
 box.innerHTML='';
 const frag=document.createDocumentFragment();
 if(canCustom){
  const b=document.createElement('button');b.type='button';b.className='vs-opt vs-custom';
  const lab=document.createElement('span');lab.className='vs-lab';
  const t=document.createElement('b');t.textContent=`Use "${q}"`;const s=document.createElement('small');s.textContent='Type your own website';lab.append(t,s);
  b.append(mkIcon('🔗',''),lab);
  b.addEventListener('click',()=>choose({value:q,label:q,custom:true}));
  frag.appendChild(b);
 }
 if(!hit.length&&!canCustom){box.innerHTML='<div class="vs-empty">No matches found. Try another search.</div>';return}
 for(const it of hit){
  const selected=String(it.value)===cv;
  const b=document.createElement('button');b.type='button';b.className='vs-opt'+(selected?' vs-sel':'');
  b.setAttribute('role','option');b.setAttribute('aria-selected',String(selected));
  const label=String(it.label||it.value);
  const lab=document.createElement('span');lab.className='vs-lab';
  const t=document.createElement('b');t.textContent=label;lab.appendChild(t);
  if(it.sub){const s=document.createElement('small');s.textContent=it.sub;lab.appendChild(s)}
  b.append(mkIcon(it.icon||iconFor(cur.src.kind||'service',label),it.logo||''),lab);
  if(selected){const c=document.createElement('span');c.className='vs-check';c.textContent='✓';b.appendChild(c)}
  b.addEventListener('click',()=>choose(it));
  frag.appendChild(b);
 }
 box.appendChild(frag);
}

/* native select source */
function selectSource(sel){
 const k=kindOf(sel),K=KIND[k];
 return {
  kind:k,title:sel.dataset.sheetTitle||K.title,placeholder:sel.dataset.sheetPlaceholder||K.ph,foot:K.foot,
  items:()=>[...sel.options].filter(o=>o.value&&!o.disabled&&!o.hidden).map(o=>{const label=cleanText(o);return {value:o.value,label,sub:k==='service'?'Tap to select':'',icon:iconFor(k,label,o),logo:o.dataset.logo||''}}),
  value:()=>sel.value,
  pick:it=>{sel.value=it.value;sel.dispatchEvent(new Event('change',{bubbles:true}));sel.dispatchEvent(new Event('input',{bubbles:true}))}
 };
}
function openSelect(sel){if(sel.disabled)return;openWith(selectSource(sel),sel)}

function enhance(sel){
 if(!sel||sel.dataset.vsReady)return;sel.dataset.vsReady='1';
 sel.classList.add('vs-native');
 const b=document.createElement('button');b.type='button';b.className='vs-trigger';b.setAttribute('aria-haspopup','dialog');
 b.addEventListener('click',()=>openSelect(sel));
 sel.insertAdjacentElement('afterend',b);triggers.set(sel,b);
 if(sel.id){const lb=document.querySelector('label[for="'+sel.id+'"]');if(lb)lb.addEventListener('click',e=>{e.preventDefault();b.click()})}
 sel.addEventListener('change',()=>updateTrigger(sel));
 new MutationObserver(()=>updateTrigger(sel)).observe(sel,{childList:true,subtree:true,attributes:true});
 // Keep the trigger in step when page scripts set select.value directly (no change event fires for that).
 const d=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');
 Object.defineProperty(sel,'value',{configurable:true,enumerable:true,get(){return d.get.call(this)},set(v){d.set.call(this,v);updateTrigger(this)}});
 updateTrigger(sel);
}

/* generic list picker: VaultSheet.pick({title, placeholder, foot, items:[{value,label,sub,icon,logo}], value, allowCustom, onPick(item)}) */
function pick(o){
 o=o||{};
 const kind=o.kind||'service';
 openWith({
  kind,title:o.title||'Choose an option',placeholder:o.placeholder,foot:o.foot||'Tap an option to select it',allowCustom:!!o.allowCustom,
  items:()=>(o.items||[]).map(x=>({value:String(x.value),label:String(x.label!=null?x.label:x.value),sub:x.sub||'',icon:x.icon||'',logo:x.logo||''})),
  value:()=>o.value||'',
  pick:it=>{if(typeof o.onPick==='function')o.onPick(it)}
 },null);
}

function injectStyle(){
 if(document.getElementById('vs-style'))return;
 const st=document.createElement('style');st.id='vs-style';
 st.textContent=`
.vs-native{display:none!important}
.vs-trigger{display:flex;align-items:center;gap:12px;width:100%;margin:0;min-height:58px;padding:10px 14px;border:1px solid #2A4590;border-radius:12px;background:#0F1F45;color:#F4F8FF;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
.vs-trigger:focus-visible,.vs-trigger:focus{outline:none;border-color:#1A64E6;box-shadow:0 0 0 3px rgba(45,200,255,.28)}
.vs-trigger:disabled{opacity:.55;cursor:not-allowed}
.vs-trigger .vs-lab{flex:1;min-width:0}
.vs-trigger .vs-lab b{display:block;font-size:17px;font-weight:600;color:#F4F8FF;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vs-trigger .vs-lab small{display:block;font-size:13px;color:#A8B9DE;margin-top:2px}
.vs-chev{flex:none;color:#2DC8FF;font-size:20px;line-height:1;padding:0 2px}
.vs-ico{flex:0 0 36px;width:36px;height:36px;border-radius:10px;background:#0A1633;border:1px solid #1D3366;display:grid;place-items:center;font-size:19px;line-height:1;overflow:hidden}
.vs-ico img{width:24px;height:24px;object-fit:contain;display:block}
.vs-overlay{position:fixed;inset:0;z-index:9000;display:none;align-items:flex-end;justify-content:center;background:rgba(2,6,15,.72);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
.vs-overlay.vs-open{display:flex}
.vs-sheet{width:100%;max-width:560px;max-height:82vh;max-height:82dvh;display:flex;flex-direction:column;padding:10px 16px calc(16px + env(safe-area-inset-bottom,0px));background:#0A1633;color:#F4F8FF;border:1px solid #1D3366;border-bottom:0;border-radius:20px 20px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.5);font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;animation:vsUp .22s ease-out}
@keyframes vsUp{from{transform:translateY(28px);opacity:.3}to{transform:none;opacity:1}}
@media(min-width:720px){.vs-overlay{align-items:center}.vs-sheet{border-radius:20px;border-bottom:1px solid #1D3366;padding-bottom:18px}}
.vs-grab{width:44px;height:5px;border-radius:99px;background:#2A4590;margin:0 auto 12px}
.vs-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.vs-title{font-size:20px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vs-close{flex:none;width:42px;height:42px;border-radius:10px;border:1px solid #2A4590;background:transparent;color:#F4F8FF;font-size:24px;line-height:1;cursor:pointer}
.vs-search{width:100%;margin:12px 0 6px;padding:13px 14px;border:1px solid #2A4590;border-radius:12px;background:#0F1F45;color:#F4F8FF;font:inherit;font-size:16px}
.vs-search::placeholder{color:#8DA2CF;opacity:1}
.vs-search:focus{outline:none;border-color:#1A64E6;box-shadow:0 0 0 3px rgba(45,200,255,.28)}
.vs-meta{font-size:13px;color:#A8B9DE;margin:2px 2px 8px}
.vs-list{flex:1 1 auto;min-height:120px;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:2px}
.vs-opt{display:flex;align-items:center;gap:12px;width:100%;margin:0 0 8px;padding:12px;border:1px solid #1D3366;border-radius:12px;background:#0F1F45;color:#F4F8FF;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
.vs-opt:hover,.vs-opt:focus-visible{border-color:#5FB4FF;outline:none}
.vs-opt.vs-sel{border-color:#2DC8FF;background:#12306B}
.vs-opt.vs-custom{border-style:dashed;border-color:#2A4590}
.vs-opt .vs-lab{flex:1;min-width:0}
.vs-opt .vs-lab b{display:block;font-size:16px;font-weight:600;color:#F4F8FF;word-break:break-word}
.vs-opt .vs-lab small{display:block;font-size:13px;color:#A8B9DE;margin-top:2px}
.vs-check{flex:none;color:#2DC8FF;font-weight:800;font-size:18px}
.vs-empty{padding:18px 4px;color:#A8B9DE;font-size:15px}
@media(max-width:719px){.vs-trigger{min-height:52px;padding:9px 12px}.vs-trigger .vs-lab b{font-size:16px}.vs-search{font-size:15px}}
`;
 document.head.appendChild(st);
}

function boot(){
 injectStyle();
 document.querySelectorAll(SELECTOR).forEach(enhance);
}
window.VaultSheet={pick,enhance,refresh:sel=>updateTrigger(sel),open:openSelect};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
