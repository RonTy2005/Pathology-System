const {app,BrowserWindow}=require('electron');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

async function main(){
  const root=path.resolve(__dirname,'../../LAB LMS page');let submitted=0;
  let status=200;
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/management/availability'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({available:true}));}
    if(url.pathname==='/api/management/session'&&req.method==='POST'){submitted++;req.resume();res.statusCode=status;res.setHeader('content-type','application/json');return res.end(JSON.stringify({authenticated:status===200}));}
    if(url.pathname==='/workspace/'){res.setHeader('content-type','text/html');return res.end('<h1>Workspace test</h1>');}
    const types={'/signin.html':'text/html','/signin.css':'text/css','/signin.js':'application/javascript'};
    if(!types[url.pathname]){res.statusCode=404;return res.end();}
    res.setHeader('content-type',types[url.pathname]);fs.createReadStream(path.join(root,url.pathname.slice(1))).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await app.whenReady();
  const win=new BrowserWindow({show:false,width:1100,height:800});
  try{
    await win.loadURL(`http://127.0.0.1:${server.address().port}/signin.html`);
    for(const width of [1100,390]){
      win.setSize(width,800);
      const state=await win.webContents.executeJavaScript(`(()=>{const input=document.getElementById('password'),button=document.getElementById('toggle-password');input.value='fixture';button.click();const first=input.type;button.click();const i=input.getBoundingClientRect(),b=button.getBoundingClientRect(),s=button.querySelector('svg').getBoundingClientRect();return {shown:first,hidden:input.type,overflow:document.documentElement.scrollWidth>innerWidth,eyeInside:b.left>=i.left&&b.right<=i.right&&b.top>=i.top&&b.bottom<=i.bottom,eyeSize:s.width<=24&&s.height<=24};})()`);
      assert.deepEqual(state,{shown:'text',hidden:'password',overflow:false,eyeInside:true,eyeSize:true});
      assert.equal(submitted,0,'eye button must not submit the form');
    }
    for(const [code,expected] of [[401,/online ID and password/],[429,/15 minutes/],[403,/blocked/],[503,/temporarily unavailable/]]){
      status=code;
      const failure=await win.webContents.executeJavaScript(`(async()=>{
        const form=document.getElementById('signin-form');
        form.elements.username.value='fixture';
        form.elements.password.value='fixture';
        form.requestSubmit();
        while(form.querySelector('button[type=submit]').disabled) await new Promise(resolve=>setTimeout(resolve,10));
        return [document.getElementById('signin-message').textContent,form.elements.password.value];
      })()`);
      assert.match(failure[0],expected);
      assert.equal(failure[1],'');
    }
    status=200;
    submitted=0;
    const navigation=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
    await win.webContents.executeJavaScript(`document.getElementById('username').value='fixture';document.getElementById('password').value='fixture';document.getElementById('signin-form').requestSubmit()`);
    await navigation;assert.match(win.webContents.getURL(),/\/workspace\/$/);assert.equal(submitted,1);
    console.log('Sign-in layout, password toggle and successful navigation passed.');
  }finally{win.destroy();await new Promise(resolve=>server.close(resolve));app.quit();}
}
main().catch(error=>{console.error(error);app.exit(1)});
