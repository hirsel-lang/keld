import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {Accounts} from '../web/server/accounts.mjs'
import {Backup} from '../web/server/backup.mjs'
import {Hub} from '../web/server/tools.mjs'
import {rpc} from '../web/server/server.mjs'
import {repository,materialize,inventory,run} from '../web/server/storage.mjs'
import {integrate,unpack} from '../host/manage.mjs'

test('a pasted code belongs to one verifier, issuer and account',async()=>{
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
  const client='oaiapp_fixture'
  const store={data:{host:'urn:uuid:fake'},commit(){}}
  let clock=1770000000000,attempt,count=0,overrides={}
  const encode=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
  const auth=new Accounts(store,null,'',async(url,{body}={})=>{
    if(url.endsWith('/jwks.json')) return {keys:[{kid:'k',...publicKey.export({format:'jwk'})}]}
    count++
    assert.equal(body.get('client_id'),client)
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),attempt.get('code_challenge'))
    const claims={iss:'https://auth.openai.com',aud:client,sub:'one',exp:clock/1000+60,nonce:attempt.get('nonce'),...overrides}
    const data=encode({alg:'RS256',kid:'k'})+'.'+encode(claims)
    return {access_token:'access',refresh_token:'refresh',token_type:'Bearer',scope:attempt.get('scope'),expires_in:3600,
      id_token:data+'.'+sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url')}
  },()=>clock)
  function start() {
    attempt=new URL(auth.beginChat()).searchParams
    return attempt.get('redirect_uri')+'?client_id='+client+'&code=code&state='+attempt.get('state')
  }
  await assert.rejects(auth.finishChat(start()+'bad'),/mismatch/)
  const expired=start()
  clock+=301000
  await assert.rejects(auth.finishChat(expired),/expired/)
  assert.equal(count,0)
  for(const wrong of [{nonce:'wrong'},{iss:'https://wrong.test'},{aud:'another'},{exp:1}]) {
    overrides=wrong
    await assert.rejects(auth.finishChat(start()),/identity/)
    assert.equal(store.data.chat,undefined)
  }
  overrides={}
  const valid=start()
  await auth.finishChat(valid)
  await assert.rejects(auth.finishChat(valid),/already used/)
  assert.equal(count,5)
  overrides={sub:'two'}
  await assert.rejects(auth.finishChat(start()),/changed/)
  assert.equal(attempt.get('client_id'),client)
  assert.equal(store.data.chat.subject,'one')
})

test('real editions, a stale writer, a three-way import, one-way backup and archive restore',async t=>{
  const original=process.cwd(),binary=resolve('.hirsel/install/engine')
  const dir=mkdtempSync(join(tmpdir(),'keld-source-'))
  process.chdir(dir)
  t.after(()=>{process.chdir(original);rmSync(dir,{recursive:true})})
  mkdirSync('state')
  mkdirSync('store')
  const initial=[['app.hirsel','QQo='],['mine','Ygo='],['raw','/w==']]
  materialize('seed',initial)
  writeFileSync('key','outside')
  const source=repository(binary)
  const base=await source('seed')
  const hub=new Hub(source,{}, {start(){}},'')
  const s={agent:'editor'}
  const patch='*** Begin Patch\n*** Update File: mine\n@@\n-b\n+local\n*** End Patch'
  await hub.tool('open_change',{name:'work'},s)
  const saved=await hub.tool('apply_patch',{patch},s)
  await assert.rejects(source('patch',{change:'work',expected:base.edition,text:'*** Begin Patch\n*** Add File: stray\n+oops\n*** End Patch'}),/Conflict/)
  assert.equal((await source('change',{change:'work'})).tip.edition,saved.edition)
  await hub.tool('land',{change:'work',expected:saved.edition,message:'Change mine'},s)
  const rpcResult=await rpc(hub,{id:5,method:'tools/call',params:{name:'read_file',arguments:{path:'mine',start:1,end:1}}})
  assert.equal(JSON.parse(rpcResult.result.content[0].text).text,'local')
  materialize('import',[['app.hirsel','Qg=='],initial[1],initial[2]])
  const upstream=await integrate(source,base,'abcde1234567',async edition=>{
    assert.equal(await source('file',{text:'mine',expected:edition}),'local\n')
    assert.equal(await source('file',{text:'app.hirsel',expected:edition}),'B')
  })
  const expected=[['app.hirsel','Qg=='],['mine','bG9jYWwK'],['raw','/w==']]
  assert.deepEqual(await source('export'),expected)
  const r={name:'test/save',branch:'main',edition:0,sha:'start'}
  const blobs=new Map(),trees=[],commits=[]
  let head='start'
  const backup=new Backup({db:{repository:r},store:{commit(){}},github:async(path,method,body)=>{
    if(path.endsWith('/ref/heads/main')) return {object:{sha:head}}
    if(path.endsWith('/blobs')) {
      const raw=Buffer.from(body.content,'base64')
      const sha=createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex')
      blobs.set(sha,body.content)
      return {sha}
    }
    if(path.endsWith('/trees')) {
      for(const row of body.tree) if(row.content!==undefined) {
        const data=Buffer.from(row.content)
        row.sha=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex')
        blobs.set(row.sha,data.toString('base64'))
      }
      return {sha:trees.push(body.tree)}
    }
    if(path.endsWith('/commits')) {
      assert.deepEqual(body.parents,[head])
      return {sha:String(commits.push(body))}
    }
    if(method==='PATCH') {
      assert.equal(body.force,false)
      head=body.sha
    }
    return {private:true}
  }},source,()=>{})
  await backup.start()
  assert.equal(commits.length,3)
  assert.equal(r.edition,upstream.landed)
  assert.deepEqual(trees.at(-1).map(row=>[row.path,blobs.get(row.sha)]),expected)
  head='unrelated'
  await assert.rejects(backup.push(r,{edition:42}),/moved/)
  assert.equal(commits.length,3)
  materialize('archive',expected)
  await run('tar',['-czf','backup.tgz','archive'],{cwd:dir})
  await unpack('backup.tgz','restored')
  assert.deepEqual(inventory('restored'),expected)
  process.chdir('restored')
  mkdirSync('state')
  mkdirSync('store')
  materialize('seed',inventory('.'))
  await source('seed')
  assert.deepEqual(await source('export'),expected)
})

test('rotating device tokens have one durable owner and an interrupted grant is never replayed',async()=>{
  let now=1000000,refreshes=0
  let durable
  const store={data:{},commit(){durable=structuredClone(this.data)}}
  const a=new Accounts(store,null,'fixture-client',async(url,{body})=>{
    if(url.endsWith('device/code')) return {device_code:'device',user_code:'TEST',expires_in:900,interval:5}
    assert.equal(body.has('client_secret'),false)
    if(body.has('device_code')) return {access_token:'one',refresh_token:'first',expires_in:28800,token_type:'bearer'}
    refreshes++
    assert.equal(durable.github.rotating,true)
    if(refreshes===2) throw Error('Lost reply')
    assert.equal(body.get('refresh_token'),'first')
    return {access_token:'two',refresh_token:'next',expires_in:28800,token_type:'bearer'}
  },()=>now)
  await a.beginGithub()
  now+=5000
  await a.finishGithub()
  now+=28800000
  assert.deepEqual(await Promise.all([a.token('github'),a.token('github')]),['two','two'])
  assert.equal(durable.github.refresh,'next')
  now+=28800000
  await assert.rejects(a.token('github'),/Lost reply/)
  await assert.rejects(a.token('github'),/Reconnect/)
  assert.equal(refreshes,2)
})
