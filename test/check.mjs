import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Adapter, h, createResourceFetcher, ResourceTooLargeError } from '@deepseek-ai/cordis-plugin-im-core'
import { LarkBot, LarkApi } from '@deepseek-ai/cordis-plugin-im-adapter-lark'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'
const read = name => readFileSync(name,'utf8')
let file = '离线 sample.pdf'
let src = new URL(file, import.meta.url).href
const botId = 'lark:offline'
const chat = { key: botId + '|oc_test', bot: botId, ref: {id:'oc_test',type:'group'}, source:'test' }
const session = {key:'test', sessionId:'session', generation:0, chat:chat.key}
const quote = {key:botId+'|om_quote',chat,seq:1,content:h('message','sample'),text:'sample'}
const tables = {messages:[[quote.key,{message:quote}]],chats:[[chat.key,chat]],sessions:[[session.key,session]]}
const trace = [], apiCalls = []
const root = new Context()
const bundle = parse(read('node_modules/@deepseek-ai/dsh-im-bundle/cordis.patch.yml'))[0].insert
await root.plugin(Loader, {baseUrl:import.meta.url})
const loader = root.loader
async function load(row) {
  await loader.create(row)
  await loader.await()
  const entry = loader.resolve(row.id)
  assert.ok(entry.fiber, row.id)
  await entry.fiber.await()
  return entry.ctx
}
try {
  await root.plugin(Http)
  const httpCtx = await load(bundle.find(x=>x.id==='im-http'))
  const ctx = root.isolate("http",httpCtx[Context.isolate].http)
  await load(bundle.find(x=>x.id==='im-core'))
  ctx.on('http/fetch', async (url,init,config,next)=>{
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return Response.json({method:init.method})
    }
    if (url.href !== src && url.protocol !== 'data:') throw Error('blocked '+url.protocol)
    const response = await next()
    trace.push([init.method,response.status])
    return response
  },{prepend:true})
  for (const [name,service] of Object.entries({
    agents:{}, sessions:{}, sessionPersistence:{}, attachments:{},
    storageDomain:{open:()=>({table(name){
      const t = new Map(tables[name])
      t.put = t.set
      return t
    },close(){}})},
    systemPrompt:{section(){},tools(){}},
    workingDirectory:{ensure:()=>process.cwd()},
    fs:{
      resolve(path){assert.equal(path,file,'path denied');return {displayPath:file}},
      stat:()=>({type:'file',size:read(file).length}),
      processPath:()=>fileURLToPath(src),processPathFromHostPath:p=>p,fileUrl:()=>src
    }
  })) root.provide(name,service)
  await root.plugin(Tools)
  await root.plugin(Native)
  await load(bundle.find(x=>x.id==='im'))
  const grant = writable=>ctx.im.sources.provide({id:'test',bot:botId,writable})
  let revoke = grant(true)
  // Skip the WS constructor. Keep the Lark prototype, render pipeline and REST encoder.
  const bot = Reflect.construct(Adapter,[ctx,{appId:'offline'},{
    id:botId,platform:'feishu',adapter:'lark'
  }], LarkBot)
  bot.modeOrder = ["card","post"]
  bot.api = new LarkApi({
    baseUrl:'https://offline.invalid/', token:async ()=>'offline',
    http:async (url,{data,method})=>{
      assert.equal(method,'POST')
      const path = new URL(url).pathname
      apiCalls.push(path)
      if(path==='/im/v1/images'){
        assert.equal(data.get('image_type'),'message')
        assert.deepEqual(Buffer.from(await data.get('image').arrayBuffer()),readFileSync(file))
        return Response.json({code:0,data:{image_key:'fake-image'}})
      }
      if(path==='/im/v1/files'){
        assert.equal(data.get('file_name'),file)
        assert.deepEqual(Buffer.from(await data.get('file').arrayBuffer()),readFileSync(file))
        return Response.json({code:0,data:{file_key:'fake-key'}})
      }
      assert.ok(['/im/v1/messages','/im/v1/messages/om_quote/reply'].includes(path))
      return Response.json({code:0,data:{message_id:'fake-'+apiCalls.length}})
    }
  })
  let id = 0
  async function send(args={path:file}, callId=String(++id)) {
    const result = await root.tools.execute({agent:{id:'agent',session:{id:session.sessionId}},
      calls:[{name:'im_send_file',id:callId,arguments:JSON.stringify(args)}],
      signal:new AbortController().signal})

    const outcome=result.results[0].result
    return outcome.isError ? outcome : outcome.value
  }
  console.log('Node', process.version, 'in-memory transport only')
  const baseline=await send()
  console.log('baseline',baseline,trace,apiCalls)
  assert.equal(baseline.status,'failed')
  assert.deepEqual(trace,[['get',405]])
  assert.deepEqual(apiCalls,[])
  const pkg = 'node_modules/dsh-lark-file-405/'
  const manifest = JSON.parse(read(pkg + 'package.json'))
  const row = parse(read(pkg + manifest.dsh.bundle.patch))[0].insert[0]
  assert.equal(row.name, manifest.name)
  const loaded = await load(row)
  assert.ok(httpCtx[Context.isolate].http)
  assert.equal(loaded[Context.isolate].http, httpCtx[Context.isolate].http)
  const fixed=await send(undefined,'replay')
  console.log('enabled',fixed,trace,apiCalls)
  assert.equal(fixed.status,'confirmed')
  assert.deepEqual(trace.splice(0),[['get',405],['GET',200]])
  assert.deepEqual(apiCalls.splice(0),['/im/v1/files','/im/v1/messages'])
  assert.equal((await send(undefined,'replay')).status,'confirmed')
  assert.deepEqual(apiCalls,[])
  const pdf=file
  for(const ext of ['png','jpg','opus','mp4']){
    file='sample.'+ext
    src=new URL(file,import.meta.url).href
    const image=ext==='png'||ext==='jpg'
    for(const quoted of image?[false,true]:[false]){
      assert.equal((await send({path:file,chat:chat.key,...(quoted?{quote:'1'}:{})})).status,'confirmed')
      assert.deepEqual(trace.splice(0),[['GET',200]])
      assert.deepEqual(apiCalls.splice(0),[image?'/im/v1/images':'/im/v1/files',
        quoted?'/im/v1/messages/om_quote/reply':'/im/v1/messages'])
    }
  }
  file=pdf
  src=new URL(file,import.meta.url).href
  console.log('PASS PNG/JPG with and without quote, Opus, MP4')
  revoke()
  revoke = grant(false)
  const denied = await send()
  assert.equal(denied.code,'access')
  assert.match(denied.message,/read-only/)
  revoke()
  revoke = grant(true)
  const outside = await send({path:'../forbidden.pdf'})
  assert.equal(outside.isError,true)
  assert.match(JSON.stringify(outside),/path denied/)
  assert.deepEqual(trace,[])
  assert.deepEqual(apiCalls,[])
  console.log('PASS replay, read-only chat, rejected path')

  const raw = async (url, method) => (await ctx.http(url, {method})).status
  const signal = new AbortController().signal
  const readFile = () => createResourceFetcher(ctx)(src, signal)
  const refused = error => Http.Error.is(error) && error.response?.status === 405
  await assert.rejects(readFile(), refused)
  assert.equal((await ctx.http(src,{method:'GET'})).status,200)
  assert.equal(await raw(src,'POST'),405)
  assert.equal(await raw('data:text/plain,unchanged','get'),405)
  for (const scheme of ['http','https']) {
    const response = await ctx.http(scheme+'://offline.invalid/', {method:'get'})
    assert.equal((await response.json()).method,'get')
  }
  assert.deepEqual(trace.splice(0),[['get',405],['GET',200],['POST',405],['get',405]])
  console.log('PASS standalone reads, explicit GET, POST, data:, mock http(s)')

  // Synthetic nested events exercise the guards independently of the happy path.
  const exec = {name:'im_send_file', agent:{session:{id:'a'}},callId:'b'}
  const event = {
    options:{session:'a',operationId:createHash('sha256').update('a\0b').digest('hex')},
    final:true, chatInfo:chat, content:h('message',h('file',{src,name:file}))
  }
  function inside(body, overrides={}, name=exec.name) {
    return root.waterfall('tools/execute',{...exec,name},()=>
      ctx.waterfall('im/publish',{...event,...overrides},body))
  }
  await assert.rejects(inside(readFile,{chatInfo:{bot:'qq:offline'}}),refused)
  await assert.rejects(inside(readFile,{},'im_send'),refused)
  await assert.rejects(inside(readFile,{options:{session:'a',operationId:'other'}}),refused)
  await assert.rejects(inside(readFile,{content:h('message',h('file',{src:src+'.other'}))}),refused)
  await assert.rejects(inside(readFile,{content:h('message',h('a',{src}))}),refused)
  await assert.rejects(inside(readFile,{final:false}),refused)
  assert.deepEqual(trace.splice(0),Array.from({length:6},()=>['get',405]))
  const variants=['get','geT','gEt','gET','Get','GeT','GEt','GET']
  for(const method of [...variants,'POST','head','get ','GETX','ＧＥＴ']){
    const ok=variants.includes(method)
    const response=await inside(()=>ctx.http(src,{method,signal,responseType:r=>r}))
    assert.equal(response.status,ok?200:405,method)
    assert.deepEqual(trace.splice(0),[[ok?'GET':method,response.status]])
  }
  console.log('PASS all eight ASCII GET spellings and non-GET controls')
  await inside(async()=>{
    await assert.rejects(createResourceFetcher(root)(src,signal),refused)
    assert.equal(await raw(src,'get'),405)
    await assert.rejects(root.waterfall('tools/execute',{name:'other'},readFile),refused)
    const [local, unrelated] = await Promise.allSettled([readFile(),readFile()])
    assert.equal(local.status,'fulfilled')
    assert.equal(refused(unrelated.reason),true)
  })
  assert.equal(trace.filter(([,status])=>status===200).length,1)
  trace.length=0
  await assert.rejects(inside(()=>createResourceFetcher(ctx,{maxBytes:1})(src,signal)),
    error=>error instanceof ResourceTooLargeError)
  assert.deepEqual(trace.splice(0),[['GET',200]])
  console.log('PASS channel, tool, session operation, URL, media, scope, single-use, size cap')

  const [real] = await Promise.all([send(),assert.rejects(readFile(),refused)])
  assert.equal(real.status,'confirmed')
  assert.deepEqual(trace.splice(0).sort(),[['GET',200],['get',405]].sort())
  assert.deepEqual(apiCalls.splice(0),['/im/v1/files','/im/v1/messages'])
  console.log('PASS concurrent IM send and unrelated same-URL read')

  // Simulate the upstream method normalization before our hook. Freeze init
  // so even a redundant write of GET would fail. No dependency is edited.
  const undo = ctx.on('http/fetch',(url,init,config,next)=>{
    if(url.href===src) {
      init.method='GET'
      Object.freeze(init)
    }
    return next()
  },{prepend:true})
  assert.equal((await send()).status,'confirmed')
  assert.deepEqual(trace.splice(0),[['GET',200]])
  assert.deepEqual(apiCalls.splice(0),['/im/v1/files','/im/v1/messages'])
  undo()
  console.log('PASS normalized GET untouched (simulated fixed host)')

  // A policy listener still sees the original config and can refuse the file.
  const deny = ctx.on('http/fetch', async (url, init, config, next) =>
    url.href === src ? new Response(null,{status:403}) : next(), {prepend:true})
  await assert.rejects(inside(readFile), e=>e.response?.status===403)
  deny()
  const deferred = Promise.withResolvers()
  let late
  await inside(async()=> { late = deferred.promise.then(readFile) })
  deferred.resolve()
  await assert.rejects(late,refused)
  assert.deepEqual(trace.splice(0),[['get',405]])
  assert.deepEqual(apiCalls,[])
  console.log('PASS policy denial and expiry of detached work')

  loader.remove(row.id)
  await loader.await()
  assert.deepEqual(await send(),baseline)
  assert.deepEqual(trace,[['get',405]])
  assert.deepEqual(apiCalls,[])
  console.log('PASS unloaded via Loader, original 405 restored, mock calls 0')
} finally {
  await root.fiber.dispose()
}
