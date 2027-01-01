import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {live,text,save,run} from '../web/server/storage.mjs'

try {
  save('startup-error','')
  const dir=live()
  const {serve}=await import(pathToFileURL(join(dir,'source/web/server/server.mjs')))
  await serve(dir,text('current'))
  await run('/usr/bin/systemd-notify',['--ready'])
} catch(e) {
  save('startup-error',String(e.message).slice(0,1200))
  process.exit(1)
}
