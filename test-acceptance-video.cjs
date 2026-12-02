// 仅对同一共享工程下的两户模拟地址运行。已预置地址与二维码，使用独立的员工业主会话。
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const {TEST_BASE:base, TEST_VIDEO:file, TEST_USER:user, TEST_PASSWORD:password,
  TEST_ADDRESS_ID:first, TEST_OTHER_ADDRESS_ID:second, TEST_ADDRESS_LABEL:firstLabel,
  TEST_OTHER_ADDRESS_LABEL:secondLabel} = process.env;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || ![first,second].every(id=>/^[a-f0-9]{32}$/.test(id)) ||
    first===second || !file || !user || !password || !firstLabel || !secondLabel) {
  throw Error('需指定隔离回环实例、员工身份、合成视频及同工程两个不同模拟地址（ID 和标签）');
}

async function openAddress(page, label) {
  const back=page.getByRole('button',{name:'← 返回地址列表'});
  if (await back.isVisible()) await back.click();
  await page.locator('.addr-item',{hasText:label}).getByRole('button',{name:'管理',exact:true}).click();
  await page.waitForFunction(value=>Alpine.$data(document.body).addressDetail?.label===value,label);
  await back.waitFor({state:'visible'});
}

async function getOwnerState(context, id) {
  const root=base+'/api/share/address/'+id;
  const meta=await context.request.get(root);
  assert.equal(meta.status(),200);
  const media=await context.request.get(root+'/video',{headers:{Range:'bytes=0-31'}});
  const cover=await context.request.get(root+'/video-cover');
  return {visible:(await meta.json()).has_acceptance_video===true,media:media.status(),cover:cover.status()};
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROME});
  try {
    const staff=await browser.newContext(),owners=await browser.newContext(),page=await staff.newPage();
    await page.goto(base+'/sitelog/');
    await page.locator('#login-user').fill(user);
    await page.locator('#login-pass').fill(password);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await page.waitForFunction(()=>Boolean(Alpine.$data(document.body).draftOwner));
    assert.equal(await page.locator('#main-video-picker,#acceptance-video-file').count(),0);
    const qr=await owners.newPage();
    await qr.goto(base+'/a/'+first);
    assert.deepEqual(await getOwnerState(owners,first),{visible:false,media:404,cover:404});
    assert.deepEqual(await getOwnerState(owners,second),{visible:false,media:404,cover:404});
    await page.locator('button[title*="一址一码"]').click();
    await openAddress(page,secondLabel);
    assert.equal(await page.locator('#address-video-file').count(),0);
    await openAddress(page,firstLabel);
    await page.waitForFunction(()=>document.querySelector('#address-video-file')?.matches(':enabled'));
    await page.locator('#address-video-file').setInputFiles(file);
    await page.getByText('视频草稿已保存，可以预览。',{exact:true}).waitFor();
    const preview=page.locator('#address-video-preview');
    const src=await preview.getAttribute('src');
    assert.ok(src.startsWith('/api/share/addresses/'+first+'/video/'));
    assert.equal((await staff.request.get(base+src,{headers:{Range:'bytes=0-15'}})).status(),206);
    assert.deepEqual(await getOwnerState(owners,first),{visible:false,media:404,cover:404});
    await page.getByRole('button',{name:'发布到本户二维码'}).click();
    await page.getByText('已发布，业主可扫本户原二维码观看。',{exact:true}).waitFor();
    assert.deepEqual(await getOwnerState(owners,first),{visible:true,media:206,cover:200});
    assert.deepEqual(await getOwnerState(owners,second),{visible:false,media:404,cover:404});
    await qr.reload();
    const player=qr.locator('#address-video video');
    await player.evaluate(v=>{v.muted=true; return v.play()});
    await qr.waitForFunction(()=>document.querySelector('#address-video video')?.currentTime>0.15);
    await openAddress(page,secondLabel);
    assert.equal(await page.locator('#address-video-preview').count(),0);
    await openAddress(page,firstLabel);
    assert.equal(await preview.getAttribute('src'),src);
    await page.getByRole('button',{name:'从本户二维码撤下'}).click();
    await page.getByText('已从本户二维码撤下。',{exact:true}).waitFor();
    assert.deepEqual(await getOwnerState(owners,first),{visible:false,media:404,cover:404});
    await page.getByRole('button',{name:'发布到本户二维码'}).click();
    await page.getByText('已发布，业主可扫本户原二维码观看。',{exact:true}).waitFor();
    console.log(JSON.stringify({draftPrivate:true,publishedOnlyAt:first,otherAddressBlocked:true,revoked:true,republished:true}));
  } finally {await browser.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
