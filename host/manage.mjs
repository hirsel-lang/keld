import {join,resolve} from 'node:path'
import {existsSync,renameSync,rmSync,mkdtempSync,writeFileSync} from 'node:fs'
import {run,root,repository,text,save,json,inventory} from '../web/server/storage.mjs'
import {build} from './build.mjs'

const source=repository(join(root,'engine'))
const report=message=>save('upstream-status',message)
const release=id=>join('releases',String(id))
async function prepare() {
  const {edition}=await source('head')
  if(text('attempted')===String(edition)) return
  save('candidate','')
  save('deployment','Building edition '+edition)
  try {
    if(!existsSync(release(edition))) await build(await source('export',{expected:edition}),release(edition))
    save('candidate',String(edition))
    save('attempted',String(edition))
  } catch(e) {
    save('deployment',('Edition '+edition+' build failed. '+e.message).slice(0,4800))
    save('attempted',String(edition))
    throw e
  }
}

export async function unpack(archive,dir) {
  const dest=mkdtempSync('unpack-')
  try {
    await run('/usr/bin/tar',['--extract','--file',resolve(archive),'--directory',dest,'--strip-components=1','--no-same-owner','--no-same-permissions'])
    const files=inventory(dest)
    if(!files.some(([path])=>path==='app.hirsel')) throw Error('Expected a Keld archive with one top-level folder')
    renameSync(dest,dir)
  } finally { rmSync(dest,{recursive:true,force:true}) }
}

export async function integrate(repo,previous,sha,compile) {
  const change='upstream-'+sha.slice(0,12)
  const opts={author:'upstream',change}
  const head=await repo('head')
  const start=await repo('open',{...opts,base:previous.edition})
  const incoming=await repo('import',{...opts,expected:start.edition})
  if(incoming.edition===previous.edition) return {edition:previous.edition,sha}
  const merged=await repo('rebase',{...opts,expected:incoming.edition})
  if(merged.conflict) throw Error('Conflict '+merged.conflict+' on '+change+'. Read incoming edition '+incoming.edition+' and main '+head.edition+' to resolve.')
  await compile(merged.edition)
  const landed=await repo('land',{...opts,expected:merged.edition,base:head.edition,text:'Import upstream '+sha})
  if(landed.conflict) throw Error('Conflict '+landed.conflict+' on '+change)
  return {edition:incoming.edition,sha,landed:landed.edition}
}

async function sync() {
  const previous=json('upstream')
  if(Number(text('next-sync'))>Date.now()) return
  save('next-sync',String(Date.now()+300000))
  const get=async url=>{
    const response=await fetch(url,{headers:{'user-agent':'Keld'},signal:AbortSignal.timeout(45000),redirect:'error'})
    if(!response.ok) throw Error('Upstream returned HTTP '+response.status)
    return response
  }
  const {sha}=await (await get('https://api.github.com/repos/hirsel-lang/keld/commits/main')).json()
  if(!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid upstream ID')
  if(sha===previous.sha||sha===text('pending-upstream')) return
  const body=await get('https://codeload.github.com/hirsel-lang/keld/tar.gz/'+sha)
  writeFileSync('incoming.tgz',Buffer.from(await body.arrayBuffer()))
  rmSync('import',{recursive:true,force:true})
  await unpack('incoming.tgz','import')
  save('pending-upstream',sha)
  const temp='merged-'+sha
  try {
    if(!previous.sha) {
      const change='restore-base-'+sha.slice(0,12)
      const start=await source('open',{change,author:'upstream'})
      const base=await source('import',{change,author:'upstream',expected:start.edition})
      save('upstream',{sha,edition:base.edition})
      save('pending-upstream','')
      report('Restored source preserved. Tracking future upstream changes from '+sha.slice(0,12))
      return
    }
    const next=await integrate(source,previous,sha,async edition=>build(await source('export',{expected:edition}),temp))
    if(next.landed && existsSync(temp)) renameSync(temp,release(next.landed))
    save('upstream',next)
    save('pending-upstream','')
    report('Imported '+sha.slice(0,12))
  } catch(e) { report('Change upstream-'+sha.slice(0,12)+' needs attention. '+e.message) }
  finally {
    rmSync('import',{recursive:true,force:true})
    rmSync('incoming.tgz',{force:true})
    rmSync(temp,{recursive:true,force:true})
  }
}
if(import.meta.main) {
  if(process.argv[2]==='build') await prepare()
  else if(process.argv[2]==='sync') await sync().catch(e=>report(e.message))
}
