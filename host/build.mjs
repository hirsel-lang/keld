import {join} from 'node:path'
import {copyFileSync,renameSync,rmSync,existsSync,mkdtempSync} from 'node:fs'
import {run,root,config,text,hash,materialize} from '../web/server/storage.mjs'

const kit=join(root,'kit')
const compileKey=(files,part)=>hash(JSON.stringify(files.filter(([path])=>
  path.startsWith(part+'/') || ['hirsel.hdata','hirsel.lock','hirsel.rev','app.hirsel','vendor/keld.hpkg-set'].includes(path))))

async function compile(src,part,target,store) {
  const selector=text(join(config,'build-pool')).trim()
  const box=(await run(selector,[])).toString().trim()
  if(!/^[a-z0-9][a-z0-9.-]+$/.test(box)) throw Error('Invalid builder')
  const scratch='.cache/hirsel-scratch/keld-release-'+crypto.randomUUID()
  const ssh=cmd=>run('ssh',[box,cmd],{timeout:900000})
  const send=(dir,name)=>run('rsync',['-a',dir+'/',box+':'+scratch+'/'+name+'/'],{timeout:300000})
  await ssh('mkdir -p '+scratch)
  try {
    await send(src,'tree')
    await send(store,'packages')
    await send(kit,'kit')
    const entry=part==='engine'?'app.hirsel --member keld':'dev/analysis/cli'
    await ssh('cd '+scratch+'/tree && HIRSEL_MAX_JOBS=8 HIRSEL_CACHE_DIR=$HOME/.cache/hirsel ../kit/hirsel build '+entry+' --frozen --package-store ../packages -o .hirsel-build')
    await run('rsync',['-a',box+':'+scratch+'/tree/.hirsel-build'+(part==='engine'?'/keld/keld':''),target])
  } finally {
    await ssh('chmod -R u+w -- '+scratch+' && rm -r -- '+scratch).catch(()=>{})
  }
}

export async function build(files,target) {
  const staging=mkdtempSync('stage-')
  const src=join(staging,'source')
  const store=join(staging,'packages')
  try {
    materialize(src,files)
    if(text(join(src,'hirsel.rev')).trim()!==text(join(kit,'revision')).trim()) throw Error('Edition needs a different pinned compiler')
    for(const [path] of files) {
      if(/^web\/(server|site)\/.*\.m?js$/.test(path)) await run(process.execPath,['--check',join(src,path)])
    }
    await run(join(kit,'hirsel'),['vendor','import',src,'--archive',join(src,'vendor/keld.hpkg-set'),'--package-store',store],
      {cwd:root,env:{...process.env,HIRSEL_MAX_JOBS:'4'}})
    for(const [name,part] of [['engine','engine'],['analysis','dev/analysis']]) {
      const digest=compileKey(files,part)
      const binary=join(root,'objects',digest)
      if(!existsSync(binary)) {
        const output=join(staging,'compiled')
        await compile(src,part,output,store)
        renameSync(output,binary)
      }
      copyFileSync(binary,join(staging,name))
    }
    renameSync(staging,target)
  } finally { rmSync(staging,{recursive:true,force:true}) }
}

export function prime(files,dir) {
  for(const [name,part] of [['engine','engine'],['analysis','dev/analysis']])
    copyFileSync(join(dir,name),join('objects',compileKey(files,part)))
}
