const {test}=require('node:test');const assert=require('node:assert/strict');
const net=require('node:net'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
test('a second server cannot initialize database or cloud workers when the port is occupied',async()=>{
  const blocker=net.createServer();await new Promise(resolve=>blocker.listen(0,'127.0.0.1',resolve));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'labshield-port-guard-'));
  try{
    const child=spawn(process.execPath,[path.resolve(__dirname,'../server.js')],{cwd:path.resolve(__dirname,'..'),env:{...process.env,PORT:String(blocker.address().port),HOST:'127.0.0.1',LAB_LMS_DATA_DIR:dir,LABSHIELD_CLOUD_SYNC:'0'},stdio:['ignore','pipe','pipe']});
    let errors='';child.stderr.on('data',data=>{errors+=data.toString()});
    const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('Duplicate server did not stop'));},10000);child.once('error',reject);child.once('exit',value=>{clearTimeout(timer);resolve(value)});});
    assert.notEqual(code,0);assert.match(errors,/EADDRINUSE/);assert.equal(fs.existsSync(path.join(dir,'lab-lms.db')),false);
  }finally{await new Promise(resolve=>blocker.close(resolve));fs.rmdirSync(dir);}
});
