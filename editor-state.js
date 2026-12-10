// 编辑内容以数据为准；正文输入即时回写，渲染不再读取旧 DOM 覆盖新数据。
(() => {
  const collections = ['images', 'arrivalImages', 'finishImages', 'sopImages'];
  const metadata = ['projectName', 'siteLocation', 'constructionDate', 'archiveDate', 'archivePerson', 'templateType', 'reportTitle', 'pdfFilename', 'pdfFilenameTouched', 'documentId', 'clientLogoId'];
  // 编辑器能渲染的全部阶段。这是**第五处副本**（另外四处见 test-stage-parity.cjs 的文件头），
  // 必须与后端 stages.STAGE_KEYS 同序一致，由该测试守护。
  //
  // 【为什么原先这里是错的】
  // 这里原本写死 ['框架施工','玻扇施工','五金安装','离场自检']——P1 加吊装/售后、
  // P4 加两个 1 对 1 时都没跟着改。后果不是报错而是「静默拒绝」：师傅导出
  // 1 对 1 的工程包，换台设备导入会得到「工程模板不受支持」，且无从判断原因。
  const stageKeys = ['吊装施工', '框架施工', '框架1对1', '玻扇施工', '玻扇1对1', '五金安装', '离场自检', '售后保养'];
  const databases = new Map();
  async function database() {
    if (!databases.has('drafts')) databases.set('drafts', new Promise((resolve, reject) => {
      const request = indexedDB.open('sitelog-drafts-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts', { keyPath: 'key' });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    }).catch(error => { databases.delete('drafts'); throw error; }));
    return databases.get('drafts');
  }
  async function transaction(mode, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode);const req = action(tx.objectStore('drafts'));
      tx.oncomplete = () => resolve(req.result);tx.onerror = () => reject(tx.error);tx.onabort = () => reject(tx.error || Error('草稿保存被中止'));
    });
  }
  function localDate() { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  // 2026-11-10 业务要求：后续生成的施工归档不再带「归档合规说明」。
  // 代码侧已停止注入，但旧草稿 / 云端工程 / 工程包里可能仍存着这张卡片的 HTML。
  // 所有恢复路径（本机草稿、云端工程、工程包导入、撤销）都走 restoreSnapshot →
  // sanitizeReport，所以在这里剥掉，才能覆盖「打开旧工程继续整理再导出」的场景。
  function stripLegacyComplianceNote(html) {
    if (typeof document === 'undefined') return html;
    const holder = document.createElement('template');
    holder.innerHTML = html;
    holder.content.querySelectorAll('.pdf-compliance-note').forEach(node => node.remove());
    return holder.innerHTML;
  }
  function sanitizeReport(html) {
    const clean = DOMPurify.sanitize(html, { ADD_ATTR: ['contenteditable'], FORBID_TAGS: ['script','iframe','object','embed','form','input','button','style','link','meta','svg','math','video','audio','source'], FORBID_ATTR: ['srcset','src','href','style'], ALLOW_DATA_ATTR: true });
    return stripLegacyComplianceNote(clean);
  }
  function validateSnapshot(snapshot) {
    if (!snapshot || snapshot.format !== 'sitelog-project' || snapshot.schema !== 1 || typeof snapshot.report !== 'string' || !snapshot.meta) throw Error('不是受支持的施格归档工程包');
    if (!stageKeys.includes(snapshot.meta.templateType)) throw Error('工程模板不受支持：' + (snapshot.meta.templateType || '未指定'));
    for (const name of collections) {
      if (!Array.isArray(snapshot[name]) || snapshot[name].length > 300) throw Error('工程包照片数量无效');
      for (const img of snapshot[name]) {
        const videoOnly = name === 'images' && /^[a-f0-9]{64}$/.test(img?.nodeVideoId) && !img.dataUrl && !img.mediaId;
        if (img?.nodeVideoId && (name !== 'images' || !/^[a-f0-9]{64}$/.test(img.nodeVideoId))) throw Error('节点视频编号无效');
        if (!img || typeof img.id !== 'string' || !/^[\w-]{1,100}$/.test(img.id) || (!videoOnly && (typeof img.dataUrl !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(img.dataUrl)))) throw Error('工程包包含不支持的照片');
        for (const field of ['title','desc','category','stage','time']) if (img[field] != null && typeof img[field] !== 'string') throw Error('工程包文字格式无效');
        if (img.highlights && (!Array.isArray(img.highlights) || img.highlights.some(x => typeof x !== 'string'))) throw Error('工程包要点格式无效');
      }
    }
    // 按框分组（1 对 1 阶段）。缺省即老工程包，交给 normalizeFrames() 归入第一框。
    // 这里只做形状校验；引用完整性由后端的 checked_frames 兜底，前端不重复实现。
    if (snapshot.frames != null) {
      if (!Array.isArray(snapshot.frames) || snapshot.frames.length > 50) throw Error('工程包窗框列表无效');
      for (const frame of snapshot.frames) {
        if (!frame || typeof frame.id !== 'string' || !/^[\w-]{1,100}$/.test(frame.id)) throw Error('工程包窗框编号无效');
        if (frame.label != null && typeof frame.label !== 'string') throw Error('工程包窗号格式无效');
        for (const key of ['arrivalIds', 'nodeIds']) {
          if (frame[key] == null) continue;
          if (!Array.isArray(frame[key]) || frame[key].some(x => typeof x !== 'string')) throw Error('工程包窗框照片列表无效');
        }
      }
    }
    return snapshot;
  }
  // data URL 是内存中的照片，不能使用 fetch（生产 connect-src 仅允许同源网络请求）。
  function photoBlob(dataUrl) {
    if (typeof dataUrl !== 'string') throw Error('照片数据无法读取，请保留页面并导出工程包');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) throw Error('照片数据格式无效，请保留页面并导出工程包');
    const binary = atob(match[2]), bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: match[1] });
  }
  // ═══ 报告 CSS 的**唯一取值口径** ═══
  // 发布分享 / buildSharePayload / 导出 PDF / 导出可编辑 HTML / 导出工程包，
  // 共 5 处都要把「报告样式」当成文本塞进产物，全部走这一个函数。
  //
  // 【为什么不能只抓内联 <style>】
  // 这段 CSS 原先以内联 <style> 的形式住在 index.html 里，靠
  // `document.querySelectorAll('style')` 抓。2026-10-05 把它外置成 styles.css 之后，
  // 页面里一个内联 <style> 都不剩 → 抓到空串。**它不抛错、测试也不红**，
  // 表现是业主打开档案发现整页没有样式、只剩文字，而导出 PDF 同样中招。
  //
  // 【为什么读样式表而不是 fetch】
  // styles.css 与页面同源，`sheet.cssRules` 可以直接同步读到已解析的规则：
  // 不需要 await、不需要缓存、不会和「用户点了导出但请求还没回来」抢跑。
  // 更重要的是：它不再依赖「CSS 必须内联」这个隐含约束——以后再怎么挪文件，
  // 只要 <link> 还在，这里就取得到。
  //
  // 代价：CSSOM 序列化会去掉注释、把 #fef9c3 规范成 rgb(254, 249, 195)，
  // 文本与原始文件不完全逐字节相同，但规则集合等价。
  function reportCssText() {
    const sheet = [...document.styleSheets].find(s => /(^|\/)styles\.css(\?|#|$)/.test(s.href || ''));
    if (sheet) {
      try {
        const text = [...sheet.cssRules].map(rule => rule.cssText).join('\n');
        if (text.trim()) return text;
      } catch (error) {
        // 跨域样式表读 cssRules 会抛 SecurityError。styles.css 与页面同源，
        // 正常走不到这里；真走到了就退回下面的内联兜底，别让整个导出失败。
      }
    }
    // 兜底：万一 styles.css 的 <link> 被摘掉（例如离线打开导出的 .html），
    // 还能退回「内联 <style>」这套旧口径。
    return [...document.querySelectorAll('style')].map(s => s.textContent).join('\n');
  }
  window.sitelogEditor = { collections, metadata, stageKeys, localDate, sanitizeReport, validateSnapshot, transaction, photoBlob };
  // 5 处抓 CSS 的地方共用，必须挂在 window 上（app-main.js / project-client.js 都要用）。
  window.reportCssText = reportCssText;
  window.editorFeatures = {
    draftStatus: '登录后自动保存本机草稿', draftSavedAt: '', draftDirty: false, draftOwner: null, draftLoading: false,
    draftRevision: 0, draftConflict: false, draftRestored: false, draftTimer: null, draftWriting: false,
    activeTemplate: '框架施工', documentId: '', undoSnapshot: null, aiCandidate: null, aiCandidateId: null,
    aiPrevious: null, editorReady: false, backgroundSyncError: '',
    draftStorageKey:'',localDraftItems:[],draftHydrating:false,draftLastError:'',

    async initializeEditor() {
      if (this.editorReady) return;
      this.editorReady = true;
      const report = document.getElementById('report-content');
      report.addEventListener('input', event => {
        const block = event.target.closest('.node-block');
        if (block) {
          const id = block.dataset.imgId || block.dataset.arrivalId || block.dataset.finishId;
          const img = this.allPhotos().find(item => item.id === id);
          if (img) {
            img._manual = img._manual || {};
            if (event.target.closest('h3')) { img.title = event.target.closest('h3').innerText.trim(); img._manual.title = true; }
            else if (event.target.closest('.node-stage-text')) {
              img.stage = event.target.closest('.node-stage-text').innerText.trim();
              img._manual.stage = true;
            }
            else if (event.target.closest('.node-card-desc')) { img.desc = event.target.closest('.node-card-desc').innerText.trim(); img._manual.desc = true; }
            else { const edit = event.target.closest('[contenteditable]'); if (edit) { img.highlights = edit.innerText.split(/\n|✦/).map(x => x.trim()).filter(Boolean); img._manual.highlights = true; } }
          }
        }
        if(block){const id=block.dataset.imgId||block.dataset.arrivalId||block.dataset.finishId;const photo=this.allPhotos().find(p=>p.id===id);if(photo){photo.aiConfirmed=false;this.showToast('文字已修改，请同步核对标题、正文和工艺亮点后重新确认', 'info', 5000);}}
        this.markDraftDirty();
      });
      report.addEventListener('paste', event => {
        if (!event.target.closest('[contenteditable]')) return;
        event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
      });
      // frames 不是照片集合，但改动同样要落草稿（增删框、改窗号、把照片移到别的框）。
      for (const key of [...collections, ...metadata, 'frames']) this.$watch(key, () => this.markDraftDirty());
      window.addEventListener('beforeunload', event => { if (this.draftDirty || this.draftWriting || this.nodeVideoBusy) { event.preventDefault(); event.returnValue = ''; } });
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && this.draftDirty) this.saveLocalDraft(); });
      await this.activateDraftAccount();
    },
    allPhotos() { return collections.flatMap(key => this[key]); },
    hasWork() {
      return this.allPhotos().length > 0 || !!this.projectName || this.draftDirty;
    },
    markDraftDirty() {
      if (!this.editorReady || this.draftLoading || !this.draftOwner) return;
      this.draftDirty = true;
      if (this.draftConflict) return;
      this.draftStatus = '有更改，正在保存…';clearTimeout(this.draftTimer);
      this.draftTimer = setTimeout(() => this.saveLocalDraft(), 800);
    },
    draftKey() { if(!this.draftStorageKey)this.draftStorageKey='account:'+this.draftOwner+':project:'+crypto.randomUUID();return this.draftStorageKey; },
    // 合规版（?template=compliance）是**导出视图**，不是编辑模板。草稿里记下它是哪种模式，
    // 恢复时与当前入口不一致就丢弃：否则合规版正文会被当成阶段草稿恢复，普通入口
    // 打开就显示五段合规结构，而且 switchTemplate() 也切不回来（templateType 没变，
    // 重渲染被跳过）——2026-11-05 实测复现。
    draftMode() { return this.complianceMode ? 'compliance' : 'stage'; },
    // 老草稿没有 mode 字段，按阶段模板处理（合规版是 2026-11 才有的入口）。
    draftModeMatches(stored) { return ((stored && stored.mode) || 'stage') === this.draftMode(); },
    async listLocalDrafts(){const rows=await transaction('readonly',store=>store.getAll());this.localDraftItems=rows.filter(r=>r.snapshot&&r.key.startsWith('account:'+this.accountUser.id+':')||r.snapshot&&r.key==='account:'+this.accountUser.id).map(r=>({key:r.key,title:r.snapshot.meta.projectName||'未命名工程',savedAt:r.savedAt})).reverse()},
    async openLocalDraft(key){
      if(!this.accountUser||!(key.startsWith('account:'+this.accountUser.id+':')||key==='account:'+this.accountUser.id))return;
      if(this.draftDirty&&!await this.saveLocalDraft())return;
      const stored=await transaction('readonly',store=>store.get(key));if(!stored)return;
      if(!this.draftModeMatches(stored)){this.showToast('这份草稿属于'+(stored.mode==='compliance'?'合规版':'阶段模板')+'，请从对应入口打开','error');return;}
      const snapshot=stored.snapshot;for(const group of collections)for(const photo of snapshot[group])if(photo.blob){photo.dataUrl=await this.fileToDataUrl(photo.blob);delete photo.blob;}
      this.undoSnapshot=this.snapshot();await this.restoreSnapshot(snapshot);this.draftStorageKey=stored.key;this.draftRevision=stored.revision;this.draftConflict=false;this.draftStatus='已恢复本机草稿';this.projectPanel=false;
      await transaction('readwrite',store=>store.put({key:'active:'+this.draftOwner,activeKey:key}));
    },
    async activateDraftAccount() {
      if (!this.editorReady || !this.accountUser || this.showPassword || this.draftOwner === this.accountUser.id) return;
      const next = this.accountUser.id;
      if (this.draftOwner && this.draftOwner !== next) {
        if (this.draftDirty && !await this.saveLocalDraft()) { this.showLogin = true; this.showToast('上个账号的草稿尚未保存，请先导出工程包', 'error'); return; }
        await this.clearEditorForAccount();
      }
      this.draftHydrating=true;this.draftOwner = next;this.draftRevision = 0;this.draftConflict = false;
      try {
        const pointer=await transaction('readonly',store=>store.get('active:'+next));
        const stored = await transaction('readonly', store => store.get(pointer?.activeKey||'account:'+next));
        if (this.accountUser?.id !== next) return;
        if (stored && !this.draftModeMatches(stored)) {
          // 模式不一致：宁可让师傅看到空白模板，也不要把合规版五段正文塞进阶段编辑器。
          // 不设 draftStorageKey，后续保存会另起一份草稿，两份互不覆盖。
          this.draftStatus = '已跳过另一模板的本机草稿';
          this.showToast('检测到「' + (stored.mode === 'compliance' ? '合规版' : '阶段模板') + '」的本机草稿，与当前入口不一致，已跳过', 'info');
        } else if (stored) {
          const snapshot = stored.snapshot;
          for (const key of collections) for (const img of snapshot[key]) if (img.blob) {
            img.dataUrl = await this.fileToDataUrl(img.blob);delete img.blob;
          }
          this.draftStorageKey=stored.key;await this.restoreSnapshot(snapshot);this.draftRevision = stored.revision;
          this.draftSavedAt = stored.savedAt;this.draftRestored = true;
          this.draftStatus = '已恢复本机草稿';
        } else { this.draftStatus = '本机自动保存已就绪'; if (this.allPhotos().length || this.projectName) this.markDraftDirty(); }
      } catch (error) { this.draftStatus = '本机草稿不可用，请导出工程包留底';this.showToast(this.draftStatus, 'error'); } finally {this.draftHydrating=false;}
      if (this.draftRestored && this.pendingNodeVideo) await this.recoverNodeVideoUpload(true);
    },
    snapshot() {
      this.syncCoverMeta();
      if(this.syncFieldReport)this.syncFieldReport();
      const clone = document.getElementById('report-content').cloneNode(true);
      // 交互控件不能进档案：删除框的 ×、各上传区的 file input、移到其他框的下拉，
      // 以及「+ 增加一个框」整行（它是按钮 + 说明文字的组合）。业主看到的报告里不该有这些。
      clone.querySelectorAll('[data-public-exclude],button,input,select,details.debug-panel,.frame-add-row,.sop-upload-zone,.sop-grid-top-row,.frame-move-row').forEach(node => node.remove());
      for (const img of clone.querySelectorAll('img')) {
        const photo = this.allPhotos().find(p => p.dataUrl === img.getAttribute('src'));
        if (photo) { img.removeAttribute('src'); img.dataset.photoRef = photo.id; }
      }
      const result = { format: 'sitelog-project', schema: 1, nodeVideoSchema: 1, savedAt: new Date().toISOString(), meta: {}, report: clone.innerHTML };
      result.css = reportCssText();
      for (const key of metadata) result.meta[key] = this[key];
      for (const key of collections) result[key] = this[key].map(photo => {
        const { file, analyzing, _debug, ...rest } = photo;
        return JSON.parse(JSON.stringify({ ...rest, analyzing: false, filename: file?.name || photo.filename || '施工照片' }));
      });
      // 按框分组（1 对 1 阶段）。两层约束叠加，看着绕，缺一不可：
      //   ① 只有按框循环的阶段才有 frames 概念，其余阶段一律空数组。否则每次
      //      snapshot() 都要给「不存在的框」编一个新 id，两次调用结果不同；
      //   ② 用纯函数 sanitizeFrames() 而不是 this.normalizeFrames()：
      //      snapshot() 必须只读且可重入 —— saveCloudProject() 保存后会用
      //      canonical(cloudBody(this.snapshot())) 与保存前的 bodyKey 比对
      //      （project-client.js 的 unchanged()），两次结果不同即判
      //      「保存期间内容有修改」拒绝发布；而 this.normalizeFrames() 会回写
      //      this.frames，触发 Alpine $watch('frames') → markDraftDirty()，
      //      又与 saveLocalDraft() 形成「保存 → 标脏 → 再保存」的死循环。
      const sanitize = window.sitelogFrames && window.sitelogFrames.sanitizeFrames;
      const framed = this.isFramedTemplate && this.isFramedTemplate();
      result.frames = JSON.parse(JSON.stringify(sanitize && framed
        ? sanitize(this.frames, (this.arrivalImages || []).map(photo => photo.id),
                   (this.images || []).map(photo => photo.id))
        : []));
      if (this.projectSnapshotExtras) result.project = this.projectSnapshotExtras();
      if (this.cloudProjectId && this.acceptanceVideoId) result.acceptanceVideoId = this.acceptanceVideoId;
      if (this.fieldSnapshot) result.field = this.fieldSnapshot();
      if(this.legacyOrigin)result.origin={legacy:this.legacyOrigin};
      return result;
    },
    async restoreSnapshot(snapshot) {
      validateSnapshot(snapshot);this.draftLoading = true;this.legacyOrigin=snapshot.origin?.legacy||'';
      try {
        for (const key of metadata) if (['string','boolean'].includes(typeof snapshot.meta[key])) this[key] = snapshot.meta[key];
        this.addClientLogo = !!this.clientLogoId;
        for (const key of collections) this[key] = snapshot[key].map(photo => ({ ...photo, analyzing: false, file: { name: photo.filename || '施工照片' } }));
        // frames 必须深拷贝：快照对象还会被 undoSnapshot 复用，共享引用会让
        // 「撤销上次操作」把当前状态和还原目标一起改掉。缺省即老工程，交给
        // normalizeFrames() 把已有照片归入第一框。
        this.frames = JSON.parse(JSON.stringify(snapshot.frames || []));
        this.activeTemplate = this.templateType;
        this.reportHtml = sanitizeReport(snapshot.report);
        await this.$nextTick();
        for (const node of document.querySelectorAll('#report-content img[data-photo-ref]')) {
          const photo = this.allPhotos().find(p => p.id === node.dataset.photoRef);if (photo) node.src = photo.dataUrl;
        }
        if (this.restoreProjectExtras) this.restoreProjectExtras(snapshot.project);
        this.syncToReport();
        this.acceptanceVideoId = this.cloudProjectId && /^[a-f0-9]{64}$/.test(snapshot.acceptanceVideoId) ? snapshot.acceptanceVideoId : '';
        if (this.restoreField) this.restoreField(snapshot.field);
        if (this.syncFieldReport) this.syncFieldReport();
        await this.$nextTick();this.draftDirty = false;
      } finally { this.draftLoading = false; }
    },
    async saveLocalDraft(force = false) {
      clearTimeout(this.draftTimer);this.draftTimer = null;
      if (!this.draftOwner || this.draftLoading) return false;
      if (!this.draftDirty && this.draftRevision > 0) return true;
      if (this.draftWriting) { this.markDraftDirty();return false; }
      if (this.draftConflict && !force) return false;
      this.draftWriting = true;
      let success = false;
      try {
        const owner = this.draftOwner, key = this.draftKey(), snapshot = this.snapshot();
        this.draftDirty = false;
        for (const group of collections) for (const img of snapshot[group]) {
          if (img.nodeVideoId && !img.dataUrl) continue;
          img.blob = photoBlob(img.dataUrl);delete img.dataUrl;
        }
        const db = await database();
        const savedAt = new Date().toLocaleString('zh-CN', { hour12: false });
        const revision = await new Promise((resolve, reject) => {
          const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts'), request = store.get(key);
          let next;
          request.onsuccess = () => {
            if (!force && (request.result?.revision || 0) !== this.draftRevision) { tx.abort();return; }
            next = (request.result?.revision || 0) + 1;store.put({ key, snapshot, revision: next, savedAt, mode: this.draftMode() });store.put({key:'active:'+owner,activeKey:key});
          };
          tx.oncomplete = () => resolve(next);
          tx.onabort = () => reject(tx.error || Error('另一个窗口已修改草稿，请先导出当前工程包，再恢复最新草稿'));
          tx.onerror = () => reject(tx.error);
        });
        if (owner === this.draftOwner) { this.draftRevision = revision;this.draftSavedAt = savedAt;this.draftConflict = false;this.draftStatus = '本机已保存 · ' + savedAt; }
        this.draftLastError = '';success = true;
      } catch (error) {
        this.draftDirty = true;this.draftConflict = /另一个窗口/.test(error.message);
        this.draftStatus = this.draftConflict ? error.message
          : error.name === 'QuotaExceededError' ? '本机存储空间不足，请先导出工程包留底'
          : error.name === 'SecurityError' ? '浏览器未允许本机草稿存储，请先导出工程包留底'
          : '本机草稿未保存，请保留页面并导出工程包留底';
        // 同一次持续故障只提示一次；保留未保存标记，用户仍可保存或导出重试。
        if (this.draftLastError !== this.draftStatus) this.showToast(this.draftStatus, 'error');
        this.draftLastError = this.draftStatus;
      } finally { this.draftWriting = false; if (success && this.draftDirty) this.markDraftDirty(); }
      return success;
    },
    async exportProjectPackage() {
      const snapshot = this.snapshot();
      const hasNodeVideos = snapshot.images.some(node => node.nodeVideoId);
      if (hasNodeVideos) {
        if (!confirm('便携工程包只包含照片和正文。节点视频保存在原云端工程，纯视频节点不会随包导出。继续导出？')) return;
        const omitted = new Set(snapshot.images.filter(node => !node.dataUrl && node.nodeVideoId).map(node => node.id));
        snapshot.images = snapshot.images.filter(node => !omitted.has(node.id));
        snapshot.images.forEach(node => { delete node.nodeVideoId; });
        snapshot.frames.forEach(frame => { frame.nodeIds = frame.nodeIds.filter(id => !omitted.has(id)); });
        const fragment = document.createElement('template');
        fragment.innerHTML = snapshot.report;
        fragment.content.querySelectorAll('[data-img-id]').forEach(card => { if (omitted.has(card.dataset.imgId)) card.remove(); });
        fragment.content.querySelectorAll('[data-node-video-ref]').forEach(marker => marker.remove());
        snapshot.report = fragment.innerHTML;
      }
      delete snapshot.acceptanceVideoId; // 视频归属于原云工程，便携工程包只携带照片与正文。
      const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
      const anchor = document.createElement('a');anchor.href = URL.createObjectURL(blob);
      anchor.download = (this.projectName || '未命名工程').replace(/[\\/:*?"<>|]/g,'_') + '.sitelog.json';anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);this.showToast(this.acceptanceVideoId || hasNodeVideos ? '工程包已导出；视频请从原云端工程查看' : '工程包已导出，可在其他设备导入继续整理');
    },
    async importProjectPackage(event) {
      const file = event.target.files[0];event.target.value = '';if (!file) return;
      try {
        if (file.size > 150 * 1024 * 1024) throw Error('工程包超过 150MB，请分项目整理');
        const snapshot = validateSnapshot(JSON.parse(await file.text()));
        if (snapshot.images.some(node => node.nodeVideoId)) throw Error('节点视频只能从原云工程打开');
        delete snapshot.project;for(const group of collections)for(const photo of snapshot[group])delete photo.mediaId;
        if (this.hasWork() && !confirm('导入将替换当前页面内容。已保存草稿或导出当前工程包后再继续，是否导入？')) return;
        if(this.draftDirty&&!await this.saveLocalDraft())throw Error('当前草稿尚未保存，请先导出工程包');
        this.undoSnapshot = this.snapshot();await this.restoreSnapshot(snapshot);this.draftStorageKey='';this.draftRevision=0;this.draftConflict=false;this.markDraftDirty();
        this.showToast('工程包已导入，内容可继续编辑');
      } catch (error) { this.showToast('导入失败：' + error.message, 'error'); }
    },
    async clearEditorForAccount() {
      clearTimeout(this.draftTimer);this.draftLoading = true;
      for (const key of collections) this[key] = [];
      this.frames = [];
      this.legacyOrigin='';this.projectName = '';this.siteLocation = '';this.archivePerson = '';this.pdfFilename = '';this.documentId = '';
      this.draftOwner = null;this.undoSnapshot = null;this.aiCandidate = null;
      this.draftStorageKey='';this.draftRevision=0;this.draftConflict=false;this.draftLastError='';
      this.reportHtml = this.getTemplateHtml();await this.$nextTick();this.syncToReport();await this.$nextTick();
      this.draftLoading = false;this.draftDirty = false;
      if (this.resetProjectContext) this.resetProjectContext();
      if (this.restoreField) this.restoreField(null);
    },
    async undoLastAction() {
      if (!this.undoSnapshot) return;
      const target = this.undoSnapshot;this.undoSnapshot = this.snapshot();await this.restoreSnapshot(target);this.markDraftDirty();
    },
    proposeAI(img, result) {
      this.aiCandidateId = img.id;this.aiCandidate = Object.fromEntries(['title','desc','category','stage','highlights','uncertainties','aiConfirmed','_analyzed','aiError','aiSource'].filter(key=>result[key]!==undefined).map(key=>[key,result[key]]));
      img.aiBaseline={title:result.title,desc:result.desc,category:result.category,highlights:[...(result.highlights||[])],source:result.aiSource||{},capturedAt:new Date().toISOString()};this.markDraftDirty();
      this.aiPrevious = { title: img.title || '', desc: img.desc || '', highlights: [...(img.highlights || [])] };
    },
    acceptAICandidate() {
      const img = this.allPhotos().find(x => x.id === this.aiCandidateId);if (!img || !this.aiCandidate) return;
      this.undoSnapshot = this.snapshot();
      Object.assign(img, this.aiCandidate, { _manual: {}, aiConfirmed: false });
      this.aiCandidate = null;this.syncToReport();this.markDraftDirty();this.showToast('已采用新建议，可用“撤销上次操作”恢复');
    },
    keepManualText() { this.aiCandidate = null;this.showToast('已保留当前定稿，未覆盖人工内容'); },
  };
})();
