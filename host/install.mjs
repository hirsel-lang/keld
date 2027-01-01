import {randomBytes} from 'node:crypto'
import {join,resolve} from 'node:path'
import {homedir} from 'node:os'
import {mkdirSync,cpSync,copyFileSync,chmodSync,existsSync,rmSync} from 'node:fs'

process.umask(0o077)
const [archive,kit,bin,pool,upstream]=process.argv.slice(2).map((arg,i)=>i===4?arg:resolve(arg))
if(!pool || upstream&&!/^[a-f0-9]{40}$/.test(upstream)) throw Error('Expected ARCHIVE KIT BINARIES BUILD-POOL [UPSTREAM-SHA]')
const base=join(homedir(),'.local/share/keld')
const config=join(homedir(),'.config/keld')
const units=join(homedir(),'.config/systemd/user')
if(existsSync(join(base,'store'))) throw Error('Use a fresh home. A Keld Store already exists.')
for(const path of [base,config,units]) mkdirSync(path,{recursive:true,mode:0o700})
process.chdir(base)
const {run,save,repository}=await import('../web/server/storage.mjs')
const {unpack}=await import('./manage.mjs')
const {prime}=await import('./build.mjs')
for(const name of ['key','vault']) if(!existsSync(join(config,name))) save(join(config,name),randomBytes(32).toString('hex')+'\n')
save(join(config,'build-pool'),pool)
if(!existsSync('kit')) await run('/usr/bin/cp',['-a','--reflink=auto',kit,'kit'])
if(!existsSync('node')) copyFileSync(process.execPath,'node')
for(const name of ['engine','updater']) {
  copyFileSync(join(bin,name),name)
  chmodSync(name,0o700)
}
for(const name of ['store','state','objects','packages','releases','web/server']) mkdirSync(name,{recursive:true})
cpSync(import.meta.dirname,'host',{recursive:true})
copyFileSync(join(import.meta.dirname,'../web/server/storage.mjs'),'web/server/storage.mjs')
await unpack(archive,'seed')
const source=repository(join(base,'engine'))
const head=await source('seed')
rmSync('seed',{recursive:true})
const files=await source('export',{expected:head.edition})
if(upstream) {
  prime(files,bin)
  save('upstream',{sha:upstream,edition:head.edition})
}
for(const name of ['keld.service','keld-update.service','keld-update.timer'])
  copyFileSync(join('host',name),join(units,name))
await run('/usr/bin/systemctl',['--user','daemon-reload'])
await run('/usr/bin/systemctl',['--user','start','keld-update.service'],{timeout:1500000})
await run('/usr/bin/systemctl',['--user','enable','keld.service'])
await run('/usr/bin/systemctl',['--user','enable','--now','keld-update.timer'])
console.log('Installed Keld edition '+head.edition+'. Key file '+join(config,'key'))
