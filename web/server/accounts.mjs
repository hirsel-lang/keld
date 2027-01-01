import {createPublicKey,verify,randomBytes,randomUUID,createHash,createCipheriv,createDecipheriv} from 'node:crypto'
import {join} from 'node:path'
import {config,save,text,hash} from './storage.mjs'

const issuer='https://auth.openai.com'
const endpoint=issuer+'/api/accounts/'
const resource='https://api.openai.com/v1'
const callback='http://127.0.0.1:41487/auth/callback'
const scopes='openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const device='https://github.com/login/'
const random=()=>randomBytes(32).toString('base64url')
const decode=s=>JSON.parse(Buffer.from(s,'base64url'))
const form=params=>({method:'POST',headers:{accept:'application/json'},body:new URLSearchParams(params)})
const blocked='Reconnect the account. Its previous refresh did not complete.'
export async function request(url,options={}) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000),...options})
  const body=await response.json().catch(()=>({}))
  if(!response.ok) {
    const code=typeof body.error==='string' && /^[a-z_]+$/.test(body.error)?' '+body.error:''
    throw Object.assign(Error(new URL(url).hostname+' returned HTTP '+response.status+code),{status:response.status})
  }
  return body
}

export function vault(dir=config) {
  const path=join(dir,'accounts')
  const key=Buffer.from(text(join(dir,'vault')).trim(),'hex')
  if(key.length!==32) throw Error('Accounts key missing')
  const raw=text(path)
  let data={host:'urn:uuid:'+randomUUID()}
  if(raw) {
    const {nonce,tag,body}=JSON.parse(raw)
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(nonce,'base64'))
    decipher.setAuthTag(Buffer.from(tag,'base64'))
    data=JSON.parse(Buffer.concat([decipher.update(Buffer.from(body,'base64')),decipher.final()]))
  }
  const commit=()=>{
    const nonce=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,nonce)
    const body=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final()])
    save(path,{nonce:nonce.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')})
  }
  if(!raw) commit()
  return {data,commit}
}

export function validateJWT(raw,jwks,client,nonce,now) {
  const parts=raw.split('.')
  if(parts.length!==3) throw Error('Invalid ChatGPT ID token')
  const [header,payload,signature]=parts
  const {alg,kid,crit}=decode(header)
  const keys=jwks.keys.filter(k=>k.kid===kid&&k.kty==='RSA'&&(!k.use||k.use==='sig')&&(!k.alg||k.alg===alg))
  if(alg!=='RS256'||!kid||crit||keys.length!==1||!verify('RSA-SHA256',Buffer.from(header+'.'+payload),
    createPublicKey({key:keys[0],format:'jwk'}),Buffer.from(signature,'base64url'))) throw Error('ChatGPT signature did not verify')
  const claims=decode(payload)
  const audience=[].concat(claims.aud)
  if(claims.iss!==issuer||!audience.includes(client)||((audience.length>1||claims.azp)&&claims.azp!==client)
    ||claims.nonce!==nonce||!Number.isFinite(claims.exp)||claims.exp*1000<=now||claims.nbf*1000>now
    ||typeof claims.sub!=='string'||!claims.sub) throw Error('Wrong ChatGPT identity, audience, issuer, nonce or expiry')
  return claims.sub
}

export class Accounts {
  constructor(store,engine,client,send=request,clock=Date.now) {
    this.store=store
    this.db=store.data
    this.engine=engine
    this.client=client
    this.send=send
    this.now=clock
    this.rotating={}
    if(Object.keys(this.db.claims||{}).length) {
      this.db.claims={}
      this.pause(true)
    }
  }
  status() {
    const {chat,github,paused,repository}=this.db
    return {chat:!!chat,paused:!!paused,github:!!github,githubConfigured:!!this.client,repository:repository?.name}
  }
  pause(value) {
    this.db.paused=value
    this.store.commit()
  }
  beginChat() {
    const prior=this.db.chat
    const a=this.chat={state:random(),nonce:random(),verifier:random(),until:this.now()+300000,client:prior?.client,subject:prior?.subject}
    const params=new URLSearchParams({
      ...(prior?{client_id:prior.client}:{client_id:'dynamic_agent_client',agent_name_hint:'Keld'}),
      ext_agent_host_id:this.db.host,response_type:'code',redirect_uri:callback,scope:scopes,resource,
      state:a.state,nonce:a.nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(a.verifier).digest('base64url')
    })
    return endpoint+'authorize?'+params
  }
  async finishChat(link) {
    const a=this.chat
    this.chat=null
    if(!a||this.now()>=a.until) throw Error('This link expired or was already used. Start again.')
    const u=new URL(link)
    const p=u.searchParams
    if(u.origin+u.pathname!==callback||u.hash||u.username||u.password||p.get('state')!==a.state
        ||['state','code','client_id','error'].some(k=>p.getAll(k).length>1)) throw Error('Callback address or state mismatch. Start again.')
    if(p.has('error')) throw Error('ChatGPT declined access. Authorize plan usage and try again.')
    const client=p.get('client_id')??a.client
    if(!/^oaiapp_[A-Za-z0-9_-]+$/.test(client)||a.client&&client!==a.client||!p.get('code')) throw Error('Missing authorization code or wrong issued client ID.')
    const tokens=await this.send(endpoint+'oauth/token',form({client_id:client,grant_type:'authorization_code',code:p.get('code'),
      code_verifier:a.verifier,redirect_uri:callback,resource}))
    const keys=await this.send(issuer+'/.well-known/jwks.json')
    const subject=validateJWT(tokens.id_token||'',keys,client,a.nonce,this.now())
    if(a.subject&&subject!==a.subject) throw Error('The ChatGPT account changed. Credentials were not replaced.')
    this.install('chat',tokens,{client,subject})
    this.pause(false)
  }
  install(kind,t,prior) {
    if(!t.access_token||!t.refresh_token||!(t.expires_in>0)||t.token_type?.toLowerCase()!=='bearer') throw Error('Missing expiring access or refresh token')
    const scope=t.scope??prior.scope
    if(kind==='chat'&&!scopes.split(' ').every(s=>scope?.split(' ').includes(s))) throw Error('ChatGPT did not grant plan use. Check workspace permissions.')
    this.db[kind]={...prior,scope,id:t.id_token??prior.id,rotating:false,access:t.access_token,refresh:t.refresh_token,until:this.now()+t.expires_in*1000}
    this.store.commit()
  }
  async token(kind) {
    if(this.rotating[kind]) return this.rotating[kind]
    const entry=this.db[kind]
    if(!entry) throw Error('Connect '+(kind==='chat'?'ChatGPT':'GitHub')+' in Accounts')
    if(entry.rotating) throw Error(blocked)
    if(entry.until>this.now()+120000) return entry.access
    entry.rotating=true
    this.store.commit()
    const refresh=async()=>{
      const t=await this.send(kind==='chat'?endpoint+'oauth/token':device+'oauth/access_token',
        form({client_id:entry.client,grant_type:'refresh_token',refresh_token:entry.refresh,...(kind==='chat'?{resource}:{})}))
      if(this.db[kind]!==entry) throw Error('Account changed while refreshing')
      this.install(kind,t,entry)
      return this.db[kind].access
    }
    this.rotating[kind]=refresh().finally(()=>delete this.rotating[kind])
    return this.rotating[kind]
  }
  async infer(op,payload={},session={}) {
    if(this.db.paused) throw Error('ChatGPT is paused')
    const token=await this.token('chat')
    if(this.db.paused) throw Error('ChatGPT is paused')
    if(op==='generate') {
      if(this.db.claims?.[session.change]) throw Error('Unresolved generation. Pause and resume ChatGPT to continue.')
      this.db.claims??={}
      this.db.claims[session.change]=[session.base,session.expected]
      this.store.commit()
    }
    try {
      const answer=await this.engine(op,{...session,author:hash(this.db.chat.client),
        text:JSON.stringify({slug:'',history:[],tools:[],...payload,token})})
      if(op==='generate') { delete this.db.claims[session.change]; this.store.commit() }
      return answer
    } catch(e) {
      if(op==='generate') {
        delete this.db.claims[session.change]
        if(!e.message.startsWith('ChatGPT 4')) this.pause(true)
        else this.store.commit()
      }
      throw e
    }
  }
  async beginGithub() {
    if(!this.client) throw Error('Set the GitHub App client ID first')
    const r=await this.send(device+'device/code',form({client_id:this.client}))
    if(!r.device_code||!r.user_code) throw Error('Enable Device Flow in GitHub App settings')
    this.device={code:r.device_code,interval:r.interval||5,until:this.now()+r.expires_in*1000,next:this.now()+(r.interval||5)*1000}
    return {code:r.user_code,url:'https://github.com/login/device'}
  }
  async finishGithub() {
    const d=this.device
    if(!d||this.now()>=d.until) throw Error('GitHub code expired. Start again.')
    if(this.now()<d.next) throw Error('Wait a few seconds before checking GitHub.')
    d.next=this.now()+d.interval*1000
    const t=await this.send(device+'oauth/access_token',form({client_id:this.client,device_code:d.code,grant_type:'urn:ietf:params:oauth:grant-type:device_code'}))
    if(t.error==='slow_down') { d.interval+=5; d.next=this.now()+d.interval*1000 }
    if(t.error) throw Error('GitHub authorization '+t.error)
    this.device=null
    this.install('github',t,{client:this.client})
  }
  async github(path,method='GET',body) {
    const token=await this.token('github')
    return this.send('https://api.github.com'+path,{method,headers:{
      authorization:'Bearer '+token,accept:'application/vnd.github+json','content-type':'application/json','user-agent':'Keld'
    },body:body&&JSON.stringify(body)})
  }
}
