import {createServer} from 'node:http'
import {readFileSync,watch} from 'node:fs'
import {timingSafeEqual} from 'node:crypto'
import {join} from 'node:path'
import {config,save,text,hash,repository,status} from './storage.mjs'
import {Accounts,vault} from './accounts.mjs'
import {Backup} from './backup.mjs'
import {Hub,external} from './tools.mjs'

const supported=['2025-11-25','2025-06-18','2025-03-26']
export async function rpc(hub,request) {
  const {method,params={},id}=request
  const reply={jsonrpc:'2.0',id}
  if(method==='notifications/initialized'||method==='notifications/cancelled') return
  if(method==='initialize') return {...reply,result:{
    protocolVersion:supported.includes(params.protocolVersion)?params.protocolVersion:supported[0],
    capabilities:{tools:{}},serverInfo:{name:'Keld',version:'1.0.0'}}}
  if(method==='ping') return {...reply,result:{}}
  if(method==='tools/list') return {...reply,result:{tools:external}}
  if(method!=='tools/call') return {...reply,error:{code:-32601,message:'Method not found'}}
  try {
    if(!external.some(t=>t.name===params.name)) throw Error('Unknown tool')
    const result=await hub.tool(params.name,params.arguments)
    return {...reply,result:{content:[{type:'text',text:JSON.stringify(result)}]}}
  } catch(e) { return {...reply,result:{isError:true,content:[{type:'text',text:e.message}]}} }
}

async function action(hub,op,args) {
  const a=hub.accounts
  switch(op) {
    case 'status': return {...status(),...a.status(),...await hub.tool('agents'),head:await hub.repo('head')}
    case 'begin-chat': return a.beginChat()
    case 'finish-chat': await a.finishChat(args.link);return hub.catalog()
    case 'models': return hub.catalog()
    case 'pause': a.pause(args.paused===true);return true
    case 'client':
      if(a.client||!/^([A-Za-z0-9._-]{8,100})$/.test(args.id)) throw Error('Enter the public client ID from the GitHub App settings')
      save(join(config,'github-client-id'),args.id)
      a.client=args.id
      return true
    case 'begin-github': return a.beginGithub()
    case 'finish-github': await a.finishGithub();return hub.backup.list()
    case 'repositories': return hub.backup.list()
    case 'select': await hub.backup.select(args.name,args.allowPublic);return true
    case 'backup': hub.backup.start();return true
    default:
      if(!external.some(t=>t.name===op)) throw Error('Unknown operation')
      return hub.tool(op,args)
  }
}

export async function serve(dir,edition) {
  const digest=Buffer.from(hash(text(join(config,'key')).trim()))
  const repo=repository(join(dir,'engine'))
  const accounts=new Accounts(vault(),repo,text(join(config,'github-client-id')).trim())
  const backup=new Backup(accounts,repo)
  const hub=new Hub(repo,accounts,backup,join(dir,'analysis'))
  const head=await repo('head')
  if(!head.edition) throw Error('Missing Codebase head')
  const site=join(dir,'source/web/site')
  const files=new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/style.css',['style.css','text/css']]])
  const assets=new Map([...files].map(([path,[name,type]])=>[path,[readFileSync(join(site,name)),type]]))
  const server=createServer(async(req,res)=>{
    const send=(code,value,type='application/json')=>{
      res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Referrer-Policy':'no-referrer'})
      res.end(type==='application/json'?JSON.stringify(value):value)
    }
    try {
      if(req.method==='GET' && req.url==='/health/'+edition) return send(200,{edition})
      if(req.method==='GET' && assets.has(req.url)) return send(200,...assets.get(req.url))
      if(req.method!=='POST'||!['/api','/mcp','/events'].includes(req.url)) return send(404,{error:'Not found'})
      if(req.headers.origin && req.headers.origin!=='https://'+req.headers.host) return send(403,{error:'Origin mismatch'})
      const token=/^Bearer (.+)$/.exec(req.headers.authorization||'')?.[1]
      if(!token||!timingSafeEqual(digest,Buffer.from(hash(token)))) return send(401,{error:'Enter your Keld key.'})
      if(req.url==='/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
        res.write(': connected\n\n')
        const watches=['state/conversations','state','.'].map(dir=>watch(dir,(_,file)=>{
          if((dir==='state/conversations'&&file?.endsWith('.json'))||['good','deployment','upstream-status','backup-status'].includes(file))
            res.write('data: changed\n\n')
        }))
        res.on('close',()=>watches.forEach(w=>w.close()))
        return
      }
      let size=0
      const chunks=[]
      for await(const data of req) {
        size+=data.length
        if(size>4*1024*1024) return send(413,{error:'Request too large'})
        chunks.push(data)
      }
      const input=JSON.parse(Buffer.concat(chunks))
      if(req.url==='/mcp') {
        const response=await rpc(hub,input)
        return send(response?200:202,response)
      }
      send(200,{value:await action(hub,input.op,input.args||{})})
    } catch(e) { send(400,{error:e.message}) }
  })
  server.requestTimeout=30000
  await new Promise((ok,fail)=>server.once('error',fail).listen(18944,'127.0.0.1',ok))
  backup.start()
}
