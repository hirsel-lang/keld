const $=id=>document.getElementById(id)
let password=sessionStorage.getItem('keld-password')||'',state={},page='agents',timer
function notice(e) {
  $('notice').textContent=e.message||String(e)
  $('notice').hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>$('notice').hidden=true,8500)
}
async function call(op,args={}) {
  const headers={'content-type':'application/json'}
  if(password) headers.authorization='Bearer '+btoa(String.fromCharCode(...new TextEncoder().encode(password)))
  const reply=await fetch('/api',{method:'POST',headers,body:JSON.stringify({op,args})})
  if(reply.status===401) {
    show('workspace',false)
    show('login',true)
    sessionStorage.removeItem('keld-password')
    $('unlock').elements.password.focus()
  }
  const result=await reply.json()
  if(!reply.ok) throw Error(result.error||'Request failed')
  return result.value
}
function on(id,fn) {
  const element=$(id)
  const form=element.tagName==='FORM'
  element.addEventListener(form?'submit':'click',async e=>{
    e.preventDefault()
    const control=form?element.querySelector('button'):element
    control.disabled=true
    $('notice').hidden=true
    try { await fn() } catch(e) { notice(e) } finally { control.disabled=false }
  })
}
function show(id,value) { $(id).hidden=!value }
function display(id,text) { $(id).textContent=text }
function options(id,values) {
  const previous=$(id).value
  $(id).replaceChildren(...values.map(v=>new Option(v,v)))
  if(values.includes(previous)) $(id).value=previous
}
async function refresh() {
  state=await call('status')
  display('live','Keld edition '+state.running+' · Hirsel '+state.hirsel.slice(0,11))
  display('tip','main · edition '+state.head.edition)
  display('release',state.deployment||'Waiting for first release')
  display('backup',state.backup||'No backup recorded')
  display('upstream',state.upstream||'No pending updates')
  display('chatStatus',state.chat?(state.paused?'Paused':'Connected'):'Connect a ChatGPT plan to run agents.')
  display('pause',state.paused?'Resume':'Pause')
  show('pause',state.chat)
  show('connect',!state.chat)
  show('choose',state.github)
  show('retry',!!state.repository)
  show('githubSettings',!state.githubConfigured)
  show('github',state.githubConfigured)
  display('githubStatus',state.repository?'Backing up to '+state.repository:state.github?'Connected. Choose an initialized repository.':'One source snapshot per landing.')
  options('agentsList',state.agents)
  options('models',state.models)
}
async function open() {
  await refresh()
  show('leave',state.password)
  if(state.password) sessionStorage.setItem('keld-password',password)
  else {password='';sessionStorage.removeItem('keld-password')}
  $('unlock').reset()
  show('workspace',true)
  show('login',false)
  await go(page)
}
on('unlock',async()=>{password=$('unlock').elements.password.value.trim();await open()})
on('leave',()=>{sessionStorage.removeItem('keld-password');location.reload()})
on('refresh',refresh)
async function go(next) {
  page=next
  for(const node of document.querySelectorAll('section')) node.hidden=node.id!==next
  for(const btn of document.querySelectorAll('[data-show]')) btn.classList.toggle('active',btn.dataset.show===next)
  if(next==='source') return tree()
  if(next==='agents') return conversation()
  await refresh()
}
for(const btn of document.querySelectorAll('[data-show]')) btn.onclick=()=>go(btn.dataset.show).catch(notice)
async function conversation() {
  const c=await call('conversation',{agent:$('agent').value})
  $('events').replaceChildren(...c.events.map(row=>{
    const article=document.createElement('article')
    article.className=row.role
    const label=document.createElement('b')
    label.textContent=row.role==='assistant'?$('agent').value:row.role
    article.append(label,document.createTextNode(row.text))
    return article
  }))
  $('plan').replaceChildren(...(c.plan?.plan||[]).map(row=>{
    const li=document.createElement('li')
    li.textContent=row.step+' · '+row.status
    return li
  }))
  display('send',c.running?'Working…':'Send')
  $('send').disabled=!!c.running
  if(state.chat&&!state.paused&&!state.models.length) {state.models=await call('models');options('models',state.models)}
  if(c.model&&[...$('models').options].some(o=>o.value===c.model)) $('models').value=c.model
}
on('load',conversation)
on('prompt',async()=>{
  await call('talk',{agent:$('agent').value,model:$('models').value,message:$('message').value})
  $('message').value=''
  await conversation()
})
async function readFile() {
  const data=await call('read_file',{path:$('files').value,rev:state.head.edition})
  display('file',data.text)
}
async function tree() {
  await refresh()
  const paths=await call('read_tree',{rev:state.head.edition})
  options('files',paths)
  if(paths.includes('README.md')) $('files').value='README.md'
  await readFile()
}
on('reload',tree)
$('files').onchange=()=>readFile().catch(notice)
on('edit',async()=>{
  const change='web-'+crypto.randomUUID()
  const start=await call('open_change',{name:change})
  if(start.edition!==state.head.edition) throw Error('Main moved. Refresh and check your patch.')
  const saved=await call('apply_patch',{change,expected:start.edition,patch:$('patch').value})
  if(saved.conflict) throw Error('Patch conflict '+saved.conflict)
  const landed=await call('land',{change,expected:saved.edition,message:$('summary').value})
  if(landed.conflict) throw Error('Merge conflict '+landed.conflict)
  display('landed','Landed edition '+landed.edition+'. See Deployments for activation.')
  $('edit').reset()
  await tree()
})
on('chat',async()=>{$('signin').href=await call('begin-chat');show('paste',true)})
on('paste',async()=>{
  const link=$('link').value
  $('link').value=''
  await call('finish-chat',{link})
  show('paste',false)
  await refresh()
  await go('agents')
})
on('pause',async()=>{await call('pause',{paused:!state.paused});await refresh()})
on('saveClient',async()=>{await call('client',{id:$('client').value.trim()});await refresh()})
on('github',async()=>{const r=await call('begin-github');display('code',r.code);show('device',true)})
function choices(items) {
  $('repos').replaceChildren(new Option('Choose a repository',''),...items.map(item=>{
    const option=new Option(item.name+(item.public?' (public)':''),item.name)
    return option
  }))
  show('repositories',true)
  show('device',false)
}
on('finish',async()=>choices(await call('finish-github')))
on('choose',async()=>choices(await call('repositories')))
on('repositories',async()=>{
  await call('select',{name:$('repos').value})
  show('repositories',false)
  await refresh()
})
on('retry',async()=>{await call('backup');await go('deployments')})
let following=false
setInterval(async()=>{
  if(following||$('workspace').hidden||document.hidden) return
  following=true
  try {
    if(page==='deployments') await refresh()
    if(page==='agents'&&$('send').disabled) await conversation()
  } catch(e) {notice(e)} finally {following=false}
},3000)
open().catch(e=>{if(password||$('login').hidden) notice(e)})
