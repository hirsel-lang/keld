import {createHash} from 'node:crypto'
import {save,safePath} from './storage.mjs'

const gitHash=data=>createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex')
const ref=r=>'/repos/'+r.name+'/git/ref/heads/'+r.branch.split('/').map(encodeURIComponent).join('/')
export class Backup {
  constructor(accounts,source,report=msg=>save('backup-status',msg)) {
    this.accounts=accounts
    this.source=source
    this.report=report
  }
  async list() {
    const get=async(path,key)=>{
      const all=[]
      for(let page=1;;page++) {
        const response=await this.accounts.github(path+'?per_page=100&page='+page)
        all.push(...response[key])
        if(response[key].length<100) return all
      }
    }
    const choices=[]
    for(const inst of await get('/user/installations','installations')) {
      for(const repo of await get('/user/installations/'+inst.id+'/repositories','repositories')) {
        if(repo.permissions?.push!==false && !repo.archived && repo.full_name.toLowerCase()!=='hirsel-lang/keld')
          choices.push({name:repo.full_name,branch:repo.default_branch,public:!repo.private})
      }
    }
    return choices
  }
  async select(name,allowPublic) {
    if(this.running) throw Error('A backup is running')
    const r=(await this.list()).find(item=>item.name===name)
    if(!r||r.public&&allowPublic!==true) throw Error('Choose an installed repository. Public repositories require explicit selection.')
    if(this.accounts.db.repository?.name===name) throw Error('Already selected. Remote changes cannot be overwritten.')
    const head=await this.accounts.github(ref(r)).catch(()=>{throw Error('Choose an initialized repository with a default branch. Create a README first.')})
    this.accounts.db.repository={...r,sha:head.object.sha,edition:0}
    this.accounts.store.commit()
    this.start()
  }
  start() {
    if(!this.accounts.db.repository) return
    this.dirty=true
    if(!this.running) this.running=this.drain().catch(e=>this.report('Backup stopped. '+e.message)).finally(()=>{this.running=null})
    return this.running
  }
  async drain() {
    const target=this.accounts.db.repository
    while(this.dirty) {
      this.dirty=false
      const pending=await this.source('history',{base:target.edition})
      for(const row of pending.reverse()) await this.push(target,row)
    }
  }
  async push(r,row) {
    const api=(path,body)=>this.accounts.github('/repos/'+r.name+'/git/'+path,body?'POST':'GET',body)
    const head=async()=>(await this.accounts.github(ref(r))).object.sha
    const current=await head()
    if(r.pending && current===r.pending.sha && row.edition===r.pending.edition) {
      this.record(r,current,row.edition)
      return
    }
    if(current!==r.sha) throw Error('Remote branch moved. Nothing overwritten.')
    if(!r.public && !(await this.accounts.github('/repos/'+r.name)).private) throw Error('Repository is now public. Backup stopped.')
    const files=await this.source('export',{expected:row.edition})
    const tree=[]
    const previous=new Set(r.blobs||[])
    for(const [path,content] of files) {
      const bytes=Buffer.from(content,'base64')
      const digest=gitHash(bytes)
      const entry={path:safePath(path),mode:'100644',type:'blob'}
      const plain=bytes.toString('utf8')
      if(!previous.has(digest)&&bytes.length<512000&&Buffer.from(plain).equals(bytes)) {
        tree.push({...entry,content:plain})
        continue
      }
      if(!previous.has(digest)) {
        const blob=await api('blobs',{encoding:'base64',content})
        if(blob.sha!==digest) throw Error('GitHub returned an unexpected blob ID')
        previous.add(digest)
      }
      tree.push({...entry,sha:digest})
    }
    const snapshot=await api('trees',{tree})
    const commit=await api('commits',{tree:snapshot.sha,parents:[r.sha],message:'Keld edition '+row.edition+'\n\n'+row.message})
    r.pending={sha:commit.sha,edition:row.edition,blobs:tree.map(b=>b.sha||gitHash(Buffer.from(b.content)))}
    this.accounts.store.commit()
    if(await head()!==r.sha) throw Error('Remote branch moved. Nothing overwritten.')
    await this.accounts.github(ref(r).replace('/git/ref/','/git/refs/'),'PATCH',{sha:commit.sha,force:false})
    this.record(r,commit.sha,row.edition)
  }
  record(r,sha,edition) {
    r.sha=sha
    r.edition=edition
    r.blobs=r.pending.blobs
    delete r.pending
    this.accounts.store.commit()
    this.report('Edition '+edition+' backed up to '+r.name+' at '+sha.slice(0,12))
  }
}
