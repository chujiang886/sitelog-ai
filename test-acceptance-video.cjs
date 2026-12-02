// 已预置的回环测试工程；验证真正的员工界面与全新浏览器会话。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { TEST_BASE: base, TEST_PROJECT: title, TEST_VIDEO: video, TEST_USER: user, TEST_PASSWORD: password } = process.env;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !title || !video || !user || !password) {
  throw Error('请设置回环 TEST_BASE、模拟 TEST_PROJECT、TEST_VIDEO 与该实例的 TEST_USER、TEST_PASSWORD');
}

async function openWorkspace(browser) {
  const context = await browser.newContext({ viewport:{width:1280,height:900} });
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base + '/sitelog/');
  await page.locator('#login-user').fill(user);
  await page.locator('#login-pass').fill(password);
  await page.getByRole('button',{name:'登录', exact:true}).click();
  await page.waitForFunction(() => Boolean(Alpine.$data(document.body).draftOwner));
  const workspace = page.getByRole('button',{name:'项目工作区', exact:true});
  await workspace.click();
  await page.getByRole('button').filter({has:page.getByText(title,{exact:true})}).click();
  await page.waitForFunction(name => !Alpine.$data(document.body).projectPanel &&
    Alpine.$data(document.body).projectName === name, title);
  await workspace.click();
  return {context,page};
}

async function main() {
  const browser = await chromium.launch({headless:true, executablePath:process.env.TEST_CHROME});
  try {
    const first = await openWorkspace(browser);
    const uploaded = first.page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/video'));
    await first.page.locator('#acceptance-video-file').setInputFiles(video);
    const response = await uploaded;
    assert.ok(response.ok(), '视频上传应返回成功状态');
    await first.page.getByRole('dialog',{name:'项目工作区'}).getByText('验收视频已保存至云端草稿',{exact:true}).waitFor();
    const id = await first.page.evaluate(() => Alpine.$data(document.body).acceptanceVideoId);
    assert.match(id, /^[a-f0-9]{64}$/);
    const revision = await first.page.evaluate(() => Alpine.$data(document.body).cloudRevision);
    await first.context.close();

    const second = await openWorkspace(browser);
    const preview = second.page.locator('#acceptance-video-preview');
    assert.ok((await preview.getAttribute('src')).endsWith('/video/' + id));
    assert.equal(await second.page.evaluate(() => Alpine.$data(document.body).cloudRevision), revision);
    const range = await second.context.request.get(base + await preview.getAttribute('src'),
      {headers:{Range:'bytes=0-31'}});
    assert.equal(range.status(), 206);
    assert.equal((await range.body()).length, 32);
    await preview.evaluate(v => {v.muted=true; return v.play()});
    await second.page.waitForFunction(() => document.querySelector('#acceptance-video-preview').currentTime > 0);
    console.log(JSON.stringify({savedRevision:revision, reopenedInNewSession:true, rangeStatus:range.status(), playing:true}));
  } finally { await browser.close(); }
}
main().catch(e => {console.error(e.message); process.exitCode=1;});
