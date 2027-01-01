import {join,dirname} from 'node:path'
import {mkdirSync,cpSync,copyFileSync,mkdtempSync,rmSync,readdirSync} from 'node:fs'
import {run,save,status,json,materialize} from './storage.mjs'

const str={type:'string'},num={type:'integer',minimum:1}
function tool(name,description,properties={},required=Object.keys(properties)) {
  return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}}
}
export const common=[
  tool('read_head','Read the current main edition.'),
  tool('read_tree','List paths in an edition. Omit rev for main.',{rev:num,after:str},[]),
  tool('read_file','Read an edition by inclusive line range, starting at line 1. Omit rev for main.',{path:str,rev:num,start:num,end:num},['path']),
  tool('open_change','Start an independent change on main. Use a unique name.',{name:str}),
  tool('read_change','Read the base and saved tip of a named change.',{name:str}),
  tool('land','Land this exact saved edition of a change on main. The updater deploys automatically.',{change:str,expected:num,message:str}),
  tool('deployment','Read the current live edition, build, upstream and backup results.'),
  tool('analyze','Inspect an immutable edition. Ask for Diagnostics, References, Definition, Dependents or Authority.',{
    rev:num,query:{enum:['Diagnostics','References','Definition','Dependents','Authority']},name:str,path:str,offset:{type:'integer',minimum:0}
  },['query'])
]
export const external=[...common,
  tool('apply_patch','Apply a Begin Patch block to an exact change tip.',{change:str,expected:num,patch:str}),
  tool('talk','Start an agent turn. Use a stable agent name to continue the conversation.',{agent:str,message:str,model:str},['agent','message']),
  tool('conversation','Read the conversation, plan and run state.',{agent:str}),
  tool('agents','List agents and available models.')
]
const definitions=common.map(({name,description,inputSchema})=>({name,about:description,input:JSON.stringify(inputSchema)}))
const validName=name=>{
  if(typeof name!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(name)) throw Error('Use letters, numbers, underscores or hyphens in names')
  return name
}
const positive=n=>{
  if(!Number.isSafeInteger(n)||n<1) throw Error('Expected a positive edition or line number')
  return n
}

async function analyze(repo,binary,a) {
  const operation=a.query
  const input=operation==='Diagnostics'?operation:{[operation]:operation==='Definition'?[a.path,String(a.offset)]:
    operation==='Dependents'?[a.name,true]:a.name}
  const cwd=mkdtempSync('state/analysis-')
  try {
    materialize(join(cwd,'source'),await repo('export',{expected:a.rev??0}))
    cpSync(join(dirname(binary),'packages'),join(cwd,'packages'),{recursive:true})
    cpSync('kit/core-packages',join(cwd,'toolchain/core-packages'),{recursive:true})
    mkdirSync(join(cwd,'toolchain/toolchain'))
    for(const name of ['std@1.capture','std@1.sha256']) copyFileSync('kit/toolchain/'+name,join(cwd,'toolchain/toolchain',name))
    const answer=JSON.parse(await run(binary,[],{cwd,input:JSON.stringify([input]),accept:[0,1,2],env:{},timeout:300000}))
    return JSON.stringify(answer).slice(0,32000)
  } finally { rmSync(cwd,{recursive:true,force:true}) }
}

export class Hub {
  constructor(repo,accounts,backup,analysis) {
    Object.assign(this,{repo,accounts,backup,analysis})
    this.busy=new Set()
    this.models=[]
    mkdirSync('state/conversations',{recursive:true,mode:0o700})
  }
  async catalog() {
    this.models=await this.accounts.infer('models')
    return this.models
  }
  session(agent) {
    const path='state/conversations/'+validName(agent)+'.json'
    const s=json(path,{agent,log:[],events:[],turn:0})
    if(s.running&&!this.busy.has(agent)) {
      s.running=false
      s.interrupted=true
      s.events.push({role:'error',text:'Turn interrupted. Inspect the saved tip and deployment before continuing. Nothing was retried.'})
      save(path,s)
    }
    const detail=status().deployment
    if(!this.busy.has(agent)&&s.landed&&detail.startsWith('Edition '+s.landed+' ')&&detail!==s.lastDeployment) {
      s.events.push({role:'deployment',text:detail})
      s.lastDeployment=detail
      save(path,s)
    }
    return {s,path}
  }
  async tool(name,a={},s=null) {
    const repo=this.repo
    const author=s?.agent||'owner'
    switch(name) {
      case 'agents': return {agents:readdirSync('state/conversations').filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)),models:this.models}
      case 'conversation': {
        const {s:row}=this.session(a.agent)
        return {running:row.running,events:row.events,plan:row.plan,model:row.model}
      }
      case 'talk': return this.talk(a)
      case 'deployment': return status()
      case 'analyze': return analyze(repo,this.analysis,a)
      case 'read_head': return repo('head')
      case 'read_tree': {
        const paths=await repo('tree',{expected:a.rev??0})
        return paths.filter(path=>!a.after||path>a.after).slice(0,250)
      }
      case 'read_file': {
        const text=await repo('file',{text:a.path,expected:a.rev??0})
        const first=positive(a.start??1),last=positive(a.end??first+199)
        if(last<first) throw Error('End precedes start')
        const lines=text.split('\n')
        return {start:first,total:lines.length,text:lines.slice(first-1,last).join('\n').slice(0,64000)}
      }
      case 'open_change': {
        const change=validName(a.name)
        const tip=await repo('open',{change,author})
        if(s) s.active={change,expected:tip.edition}
        return tip
      }
      case 'read_change': {
        const change=validName(a.name)
        const row=await repo('change',{change})
        if(s&&row.author===author) s.active={change,expected:row.tip.edition}
        return row
      }
      case 'apply_patch': {
        const working=s?s.active:a
        if(!working) throw Error('Open your own change first')
        const result=await repo('patch',{change:validName(working.change),expected:positive(working.expected),text:a.patch,author})
        if(s&&result.edition) s.active.expected=result.edition
        return result
      }
      case 'land': {
        const change=validName(a.change)
        if(s&&(s.active?.change!==change||s.active.expected!==a.expected)) throw Error('Read your change and land its saved tip')
        const landed=await repo('land',{change,expected:positive(a.expected),text:a.message,author})
        if(landed.edition) {
          if(s) { delete s.active; s.landed=landed.edition }
          this.backup.start()
        }
        return landed
      }
      case 'update_plan': {
        if(!s) throw Error('A plan belongs to a conversation')
        const reply=await repo('plan',{text:JSON.stringify(a)})
        s.plan=a
        return reply
      }
      default: throw Error('Unknown tool')
    }
  }
  async talk({agent,message,model}) {
    validName(agent)
    if(this.busy.has(agent)) throw Error('Agent already running')
    if(!message?.trim()) throw Error('Enter a message')
    const {s,path}=this.session(agent)
    this.busy.add(agent)
    try {
      if(!this.models.length) await this.catalog()
      const chosen=model||s.model||this.models[0]
      if(!this.models.includes(chosen)) throw Error('Choose a ChatGPT model that supports tools')
      if(s.interrupted||s.model&&s.model!==chosen) {
        s.log=s.events.filter(e=>e.role==='user'||e.role==='assistant').map(e=>({role:'user',text:e.role+': '+e.text,id:'',failed:false}))
        s.interrupted=false
      }
      s.model=chosen
      s.running=true
      s.turn++
      s.log.push({role:'user',text:message+'\n\nInstallation status\n'+JSON.stringify(status()),id:'',failed:false})
      s.events.push({role:'user',text:message})
      save(path,s)
    } catch(e) { this.busy.delete(agent); throw e }
    this.drive(s,path).catch(e=>{
      s.events.push({role:'error',text:e.message})
      s.interrupted=true
    }).finally(()=>{s.running=false;save(path,s);this.busy.delete(agent)})
    return {agent,turn:s.turn}
  }
  async drive(s,path) {
    for(let i=1;i<=64;i++) {
      const answer=await this.accounts.infer('generate',{slug:s.model,tools:definitions,history:s.log},
        {base:s.turn,expected:i,change:s.agent})
      s.log.push({role:'assistant',text:answer.wire,id:'',failed:false})
      if(answer.text) s.events.push({role:'assistant',text:answer.text})
      save(path,s)
      if(!answer.calls.length) return
      for(const call of answer.calls) {
        let text,failed=false
        try {
          if(!['update_plan','apply_patch',...common.map(t=>t.name)].includes(call.name)) throw Error('Unknown tool')
          text=JSON.stringify(await this.tool(call.name,JSON.parse(call.args),s))
        } catch(e) { failed=true;text=e.message }
        s.log.push({role:'tool',id:call.id,text,failed})
        s.events.push({role:failed?'error':'tool',text:call.name+' · '+text.slice(0,320)})
        save(path,s)
      }
    }
    throw Error('Turn reached 64 rounds. Check the saved changes.')
  }
}
