import {createHash,randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,writeFileSync,renameSync,openSync,fsyncSync,closeSync,readdirSync,lstatSync} from 'node:fs'
import {join,dirname,resolve} from 'node:path'
import {homedir} from 'node:os'

export const root = process.cwd()
export const config = join(homedir(),'.config/keld')
export const hash = data => createHash('sha256').update(data).digest('hex')
function local(path) {
  return ['backup-status','startup-error'].includes(path)?join('state',path):path
}
export function text(path) {
  path=local(path)
  try { return readFileSync(path,'utf8') }
  catch(e) { if(e.code === 'ENOENT') return ''; throw e }
}
export function json(path, fallback = {}) {
  const value = text(path)
  return value ? JSON.parse(value) : fallback
}
export function save(path,data) {
  path=local(path)
  const temp=path+'.'+randomUUID()
  writeFileSync(temp,typeof data==='string'?data:JSON.stringify(data),{mode:0o600,flag:'wx',flush:true})
  renameSync(temp,path)
  const dir=openSync(dirname(path),'r')
  try { fsyncSync(dir) } finally { closeSync(dir) }
}

export function run(command,args,{cwd=process.cwd(),input='',timeout=150000,accept=[0],env=process.env}={}) {
  return new Promise((ok,fail)=>{
    const child=spawn(command,args,{cwd,env,timeout,stdio:['pipe','pipe','pipe']})
    const data=[],errors=[]
    child.stdout.on('data',b=>data.push(b))
    child.stderr.on('data',b=>errors.push(b))
    child.on('error',fail)
    child.stdin.on('error',()=>{})
    child.on('close',(code,signal)=>{
      if(accept.includes(code)) return ok(Buffer.concat(data))
      fail(new Error(Buffer.concat(errors).toString().slice(-4000).trim()||'Process failed '+(signal||code)))
    })
    child.stdin.end(input)
  })
}

export function repository(binary) {
  return async (op,options={})=>{
    const account=['models','generate','encode','plan'].includes(op)
    const input=JSON.stringify({op,text:'',change:'',expected:0,base:0,author:'owner',...options})
    const output=await run(account?binary:'/usr/bin/flock',account?[]:['-w','12','state/source.lock',binary],{input,env:{}})
    return JSON.parse(output)
  }
}

export function safePath(path) {
  if(typeof path!=='string'||path.includes('\\')||path.includes('\0')||path.split('/').some(part=>['','.','..','.git'].includes(part))) throw Error('Invalid source path')
  return path
}
export function materialize(dir,files) {
  mkdirSync(dir,{mode:0o700})
  for(const [path,data] of files) {
    const file=join(dir,safePath(path))
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    writeFileSync(file,Buffer.from(data,'base64'),{flag:'wx',mode:0o600})
  }
}
export function inventory(dir) {
  const files=[]
  for(const path of readdirSync(dir,{recursive:true}).sort()) {
    const info=lstatSync(join(dir,path))
    if(info.isDirectory()) continue
    if(!info.isFile() || info.nlink!==1) throw Error('Only regular source files can be imported')
    files.push([safePath(path),readFileSync(join(dir,path)).toString('base64')])
  }
  return files
}
export function status() {
  return {live:text('good'),deployment:text('deployment'),upstream:text('upstream-status'),backup:text('backup-status')}
}
export function live() {
  const edition=text('current')
  if(!/^[1-9]\d*$/.test(edition)) throw Error('No current release')
  return resolve('releases',edition)
}
