// 仅用于独立的回环测试站，测试工程自动新建；原二维码属于测试夹具。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {TEST_BASE:base, TEST_USER:user, TEST_PASSWORD:password, TEST_ADDRESS_ID:aid, TEST_VIDEO:clip} = process.env;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !/^[a-f0-9]{32}$/.test(aid) || !user || !password || !clip)
  throw Error('需要本机模拟站、测试员工、模拟地址和视频');
(async()=>{
  const browser = await chromium.launch({executablePath:process.env.TEST_CHROME});
  try {
    const staff=await browser.newContext(), page=await staff.newPage(), owners=await browser.newContext();
    page.on('pageerror',e=>console.error(e.message));
    page.on('dialog',d=>d.accept());
    await page.goto(base+'/sitelog/');
    await page.locator('#login-user').fill(user);
    await page.locator('#login-pass').fill(password);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await page.waitForFunction(()=>Alpine.$data(document.body).draftOwner);
    await page.evaluate(async()=>{
      const editor=Alpine.$data(document.body);
      await editor.newLocalProject();
      editor.projectName='模拟挂扇视频归档';
    });
    await page.locator('select[x-model="templateType"]').selectOption('玻扇施工');
    const upload=page.locator('input[x-ref="fileInput"]');
    const png=new (require('pngjs').PNG)({width:16,height:16});png.data.fill(255);
    await upload.setInputFiles({name:'挂扇定位.png',mimeType:'image/png',buffer:require('pngjs').PNG.sync.write(png)});
    const card=page.locator('#report-content [data-img-id]').first();await card.waitFor();
    const id=await card.getAttribute('data-img-id');
    await card.evaluate((el,bytes)=>{
      const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],'挂扇.mov',{type:'video/quicktime'}));
      el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
    },fs.readFileSync(clip).toString('base64'));
    await page.waitForFunction(()=>{const a=Alpine.$data(document.body);return a.images[0]?.nodeVideoId&&!a.nodeVideoBusy&&!a.cloudBusy});
    const pid=await page.evaluate(()=>Alpine.$data(document.body).cloudProjectId);
    // 服务端保存成功，但响应在创建纯视频节点之前丢失。
    let uploadCompleted;
    const stored = new Promise(resolve => { uploadCompleted = resolve; });
    const route = '**/projects/*/node-video';
    await page.route(route, async request => {
      const response = await request.fetch();
      assert.equal(response.status(), 200);
      uploadCompleted(await response.json());
      await request.abort('connectionreset');
    });
    await upload.setInputFiles({
      name:'new-node.mp4', mimeType:'video/mp4',
      buffer:Buffer.concat([fs.readFileSync(clip),Buffer.from([0,0,0,12,102,114,101,101,0,0,0,1])]),
    });
    const receipt = await Promise.race([
      stored,
      new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('服务器未收到独立测试视频')),15000);timer.unref();})
    ]);
    await page.waitForFunction(()=>!Alpine.$data(document.body).nodeVideoBusy);
    assert.equal(await page.locator('#report-content [data-img-id]').count(),1);
    await page.unroute(route);
    await page.reload();
    await page.waitForFunction(()=>Alpine.$data(document.body).draftRestored);
    await page.waitForFunction(key=>{
      const editor=Alpine.$data(document.body);
      return !editor.nodeVideoBusy && !editor.pendingNodeVideo &&
        editor.images.length===2 && editor.images[1].nodeVideoId===key;
    },receipt.videoId);
    const pureId=await page.locator('#report-content [data-img-id]').nth(1).getAttribute('data-img-id');
    await page.reload();await page.waitForFunction(()=>Alpine.$data(document.body).draftRestored);
    await page.evaluate(pid=>Alpine.$data(document.body).openCloudProject(pid),pid);
    for (const nid of [id,pureId]) await page.locator('#report-content [data-img-id="'+nid+'"] video').waitFor();
    assert.equal(await page.locator('#report-content [data-img-id="'+pureId+'"] img').count(),0);
    await page.locator('[data-node-id="'+pureId+'"] [aria-label*="顺序"]').press('ArrowUp');
    const sid=await page.evaluate(async aid=>{
      const editor=Alpine.$data(document.body);
      const publication=await editor.publishCloudProject();
      await editor.accountJSON('/addresses/'+aid+'/attach',{stage_key:'玻扇施工',publication_id:publication.id,slot:0});
      return publication.id;
    },aid);
    const owner=await owners.newPage();await owner.goto(base+'/a/'+aid);
    await owner.locator('#stages button').filter({hasText:'玻扇'}).first().click();
    const docFrame=owner.frameLocator('iframe#doc');
    const nodeCards=docFrame.locator('.node-card');
    const purePlayer=nodeCards.nth(0).locator('video'),player=nodeCards.nth(1).locator('video');
    await player.waitFor();
    assert.equal(await purePlayer.getAttribute('src'),'/api/share/publication/'+sid+'/node-video/'+pureId);
    assert.equal(await player.getAttribute('src'),'/api/share/publication/'+sid+'/node-video/'+id);
    assert.equal(await nodeCards.nth(1).locator('img').count(),1);
    await player.evaluate(async v=>{v.muted=true;await v.play()});
    await player.evaluate(v=>new Promise((resolve,reject)=>{if(v.currentTime>0)return resolve();v.addEventListener('timeupdate',resolve,{once:true});setTimeout(()=>reject(Error('业主视频没有开始播放')),5000)}));
    console.log('通过：报告节点接收拖入视频、回执丢失后从本机草稿恢复纯视频格位、云端重开、排序、模拟地址原二维码定位与播放。');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
