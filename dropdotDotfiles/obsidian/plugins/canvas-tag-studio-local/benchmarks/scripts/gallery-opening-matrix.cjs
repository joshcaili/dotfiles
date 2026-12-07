// Run inside Obsidian: each fresh sample reloads the plugin and restores user
// gallery state. Optional baseline bundle is restored to the current bundle in
// finally, even if a sample fails. Never clears OS caches or changes settings.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname, '../..');
exports.run=async(app,options={})=>{
  const main=path.join(root,'main.js'),original=fs.readFileSync(main);
  const samples=[],runs=[];
  for(const file of ['./gallery-opening-reload.cjs','./gallery-opening-obsidian.cjs'])delete require.cache[require.resolve(file)];
  try {
    if(options.bundle)fs.copyFileSync(options.bundle,main);
    for(let session=0;session<(options.sessions??3);session++){
      for(const scenario of options.scenarios||['regular-search','regular-empty','House','School|Files'])for(const destination of options.destinations||['tab','current']){
        const reload=await require('./gallery-opening-reload.cjs').run(app,{deferRestore:true});
        let result;
        try { result=await require('./gallery-opening-obsidian.cjs').run(app,{count:1,scenarios:[scenario],destinations:[destination],session:`fresh-${session+1}`,queries:options.queries});
        }finally{await reload.restoreViews();}
        if(result.samples.some(sample=>sample.timeout||sample.invalidVisibility))throw new Error('Invalid or hidden-window sample; keep Obsidian visible and rerun this matrix');
        if(options.assertSingleStyle&&result.styleCopies!==1)throw new Error('Plugin stylesheet copies accumulated after reload');
        samples.push(...result.samples);runs.push({styleCopies:result.styleCopies,viewport:result.viewport,entries:result.entries,scenario,destination,session,pluginReadyMs:reload.pluginReadyMs,bundleSha256:result.bundleSha256});
        fs.writeFileSync(options.output,JSON.stringify({note:'One plugin reload before each opening; user plugin views temporarily parked and restored after measurement to avoid automatic cache warmup. OS caches retained. Actual Obsidian commands/rendering.',samples,runs},null,2)+'\n');
      }
    }
    return {samples:samples.length,output:options.output};
  }finally{
    if(options.bundle){fs.writeFileSync(main,original);await require('./gallery-opening-reload.cjs').run(app);}
  }
};

if(require.main===module)(async()=>{
  const {execFile}=require('node:child_process'),{promisify}=require('node:util');
  const options=JSON.parse(process.env.GALLERY_OPEN_OPTIONS||'{}');
  if(!options.output)throw new Error('Set GALLERY_OPEN_OPTIONS.output to a result path');
  const code=`(()=>{delete require('node:module')._cache[${JSON.stringify(__filename)}];return require(${JSON.stringify(__filename)}).run(app,${JSON.stringify(options)}).then(JSON.stringify).catch(error=>JSON.stringify({error:String(error),stack:error.stack}));})()`;
  const {stdout}=await promisify(execFile)('/opt/homebrew/bin/obsidian',['vault=SharedVault','eval',`code=${code}`],{timeout:600000,maxBuffer:4*1024*1024});
  const match=stdout.match(/=> (\{.*\})/s);if(!match)throw new Error(stdout);
  const result=JSON.parse(match[1]);if(result.error)throw new Error(result.error+'\n'+result.stack);
  console.log(JSON.stringify(result,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
